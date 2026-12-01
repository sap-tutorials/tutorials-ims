// Proof dispatch/session glue only. All network, lease, source, journal and proof
// operations are supplied explicitly; no default SDK credentials or live workflow.
import { randomUUID } from 'node:crypto';
import { CoordinationError } from './credential-coordinator.mjs';

const RUN = /^[1-9][0-9]{0,19}$/;
const STATUSES = new Set(['completed', 'queued', 'in_progress', 'waiting', 'pending', 'requested']);
const ACTIVE = [...STATUSES].filter(status => status !== 'completed');
const FILE = /^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/;
function check(ok, code = 'GITHUB_PROOF_FAILED') { if (!ok) throw new CoordinationError(code); }
function workflowPath(policy) { return policy.workflowRef.split('@')[0].slice(policy.repository.length + 1); }
function validateRun(run, policy, requestId, { completed = false } = {}) {
  check(run && String(run.id) === policy.runId && String(run.run_attempt) === policy.runAttempt
    && run.repository?.full_name?.toLowerCase() === policy.repository.toLowerCase()
    && String(run.repository?.id) === policy.repositoryId && String(run.repository?.owner?.id) === policy.ownerId
    && run.path?.split('@')[0] === workflowPath(policy) && run.head_sha === policy.sha
    && run.head_branch === policy.ref.slice('refs/heads/'.length) && run.event === 'workflow_dispatch'
    && run.display_title === `Credential coordination proof ${requestId}` && STATUSES.has(run.status)
    && (!completed || run.status === 'completed' && run.conclusion === 'success'), 'GITHUB_PROOF_FAILED');
}

export async function obtainGitHubCredentialProof({ receiver, client, manifest, runId, intent, context, github, sources,
  material, journal, assertLease, waitForRun, now = () => new Date() }) {
  check(receiver && client && [journal, assertLease, waitForRun, now].every(fn => typeof fn === 'function'));
  let ticket, timer, active = true;
  const control = new AbortController();
  const deadline = () => {
    const current = now();
    check(active && current instanceof Date && Number.isFinite(current.getTime())
      && (!ticket || current.getTime() < Date.parse(ticket.expiresAt)), 'GITHUB_PROOF_PENDING');
  };
  const guard = async () => {
    deadline();
    check(await assertLease() === true, 'GITHUB_LEASE_REQUIRED');
    check(client.scope?.repository === github.repository && client.scope.repositoryId === github.repositoryId && client.scope.ownerId === github.ownerId
      && sources.workflow === workflowPath(github) && sources.ref === github.ref && sources.sha === github.sha && github.workflowSha === sources.sha, 'GITHUB_SOURCE_DRIFT');
    await client.verifySources(sources);
    deadline();
  };
  try {
    await guard();
    ticket = await receiver.issue({ manifest, runId, intent, reference: context.expectedReference,
      github: { ...github, runId: null, runAttempt: null }, secret: material, requireAuthentication: true });
    deadline();
    const remaining = Date.parse(ticket.expiresAt) - now().getTime();
    check(remaining > 0 && remaining <= 300000, 'GITHUB_PROOF_PENDING');
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => { active = false; control.abort(); reject(new CoordinationError('GITHUB_PROOF_PENDING')); }, remaining);
    });
    const protocol = async () => {
      // Save only the public dispatch ticket before the request. A failed/lost reply
      // does not authorize a second dispatch with the same request ID.
      await journal({ phase: 'dispatch-requested', ticket });
      await guard();
      const dispatched = await client.dispatch(workflowPath(github), github.ref, ticket);
      deadline();
      check(RUN.test(dispatched.runId) && dispatched.runAttempt === '1', 'GITHUB_DISPATCH_UNCERTAIN');
      const policy = { ...github, runId: dispatched.runId, runAttempt: dispatched.runAttempt };
      validateRun(await client.run(dispatched.runId), policy, ticket.requestId);
      await guard();
      await receiver.bindRun(ticket.requestId, dispatched.runId, dispatched.runAttempt);
      deadline();
      await journal({ phase: 'dispatch-bound', ticket, runId: dispatched.runId, runAttempt: dispatched.runAttempt });
      deadline();
      const proof = receiver.wait(ticket.requestId);
      // Attach the failure handler immediately; expiry must not become an unhandled
      // rejection while the job monitor finishes.
      const protectedProof = proof.then(value => ({ value }), error => ({ error }));
      await waitForRun(dispatched.runId, { expiresAt: ticket.expiresAt, signal: control.signal });
      deadline();
      // The monitor is not authoritative evidence. Re-read through the scoped client.
      validateRun(await client.run(dispatched.runId), policy, ticket.requestId, { completed: true });
      const result = await protectedProof; check(!result.error, 'GITHUB_PROOF_FAILED');
      await guard();
      const receipt = result.value;
      check(receipt.runId === runId && receipt.manifestIdentity === context.manifestIdentity && receipt.intentId === intent.id
        && receipt.challenge === intent.challenge && receipt.reference === context.expectedReference && receipt.targetId === intent.targetId && receipt.operation === intent.operation);
      await journal({ phase: 'proof-verified', requestId: ticket.requestId, proofReference: receipt.proofReference });
      deadline();
      return receipt;
    };
    return await Promise.race([protocol(), expired]);
  } catch (error) {
    throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_PROOF_FAILED');
  } finally { active = false; clearTimeout(timer); control.abort(); }
}

export async function verifyStableGitHubDrain({ client, workflows, assertLease, assertAdmissionClosed, now = () => new Date(), saveTracked, priorTracked = [] }) {
  check(Array.isArray(workflows) && workflows.length > 0 && workflows.length <= 100 && workflows.every(path => FILE.test(path))
    && new Set(workflows).size === workflows.length && typeof assertLease === 'function' && typeof assertAdmissionClosed === 'function'
    && typeof saveTracked === 'function', 'GITHUB_DRAIN_UNKNOWN');
  const seen = new Set(priorTracked); check([...seen].every(id => typeof id === 'string' && RUN.test(id)), 'GITHUB_DRAIN_UNKNOWN');
  async function guard() {
    check(await assertLease() === true && await assertAdmissionClosed() === true, 'GITHUB_LEASE_REQUIRED');
  }
  async function snapshot() {
    await guard();
    const active = [];
    for (const path of workflows) {
      for (const status of ACTIVE) {
        const rows = await client.listRuns(path, status);
        check(Array.isArray(rows), 'GITHUB_DRAIN_UNKNOWN');
        for (const run of rows) {
          check(run.path?.split('@')[0] === path && run.status === status && RUN.test(String(run.id)), 'GITHUB_DRAIN_UNKNOWN');
          seen.add(String(run.id)); active.push(String(run.id));
        }
      }
    }
    await saveTracked([...seen].sort());
    for (const id of seen) {
      const run = await client.run(id);
      check(String(run.id) === id && workflows.includes(run.path?.split('@')[0]) && STATUSES.has(run.status), 'GITHUB_DRAIN_UNKNOWN');
      if (run.status !== 'completed') active.push(id);
    }
    await guard(); return [...new Set(active)];
  }
  try {
    check((await snapshot()).length === 0 && (await snapshot()).length === 0, 'GITHUB_PROOF_PENDING');
    const through = now(); check(through instanceof Date && Number.isFinite(through.getTime()), 'GITHUB_DRAIN_UNKNOWN');
    return { verified: true, proofReference: randomUUID(), trackedRunIds: [...seen].sort(), through: through.toISOString() };
  } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_DRAIN_UNKNOWN'); }
}
