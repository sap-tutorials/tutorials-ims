// Internal, explicit-scope repository-secret adapter. Not registered with the CLI
// or Admin. Write-only GitHub state is proved by an authenticated dispatched job,
// never a timestamp, artifact download or persisted credential fingerprint.
import { timingSafeEqual } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { obtainGitHubCredentialProof } from './credential-github-dispatch.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'GITHUB_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function different(left, right) {
  const a = Buffer.from(left), b = Buffer.from(right);
  try { return a.length !== b.length || !timingSafeEqual(a, b); }
  finally { a.fill(0); b.fill(0); }
}
export function createGitHubRepositorySecretAdapter({ manifest, runId, references, targetId, client, readMaterial,
  receiver, github, sources, journal, runJournal, assertLease, assertExclusiveWriter, assertAdmissionClosed, waitForRun, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved);
  const target = approved.destinations.find(item => item.id === targetId && item.type === 'github-repository-secret');
  check(target && UUID.test(runId) && references && UUID.test(references.old) && UUID.test(references.replacement) && references.old !== references.replacement
    && client && ['secretMetadata', 'verifySources', 'updateSecret', 'dispatch', 'run'].every(method => typeof client[method] === 'function')
    && receiver && ['issue', 'bindRun', 'wait'].every(method => typeof receiver[method] === 'function')
    && runJournal && typeof runJournal.record === 'function'
    && [readMaterial, journal, assertLease, assertExclusiveWriter, assertAdmissionClosed, waitForRun, now].every(fn => typeof fn === 'function'));
  const refs = structuredClone(references), pins = structuredClone(github), source = structuredClone(sources);
  const workflows = Object.keys(source.files).filter(path => path.startsWith('.github/workflows/')).sort();
  check(client.scope?.repository === target.resource && pins.repository === target.resource
    && client.scope.repositoryId === pins.repositoryId && client.scope.ownerId === pins.ownerId
    && pins.workflowRef === `${target.resource}/${source.workflow}@${source.ref}` && pins.sha === source.sha && pins.workflowSha === source.sha
    && runJournal.scope?.runId === runId && runJournal.scope.manifestIdentity === identity
    && runJournal.scope.repositoryId === pins.repositoryId && runJournal.scope.ownerId === pins.ownerId
    && JSON.stringify(runJournal.scope.workflows) === JSON.stringify(workflows));
  function approvalCurrent() {
    const current = now();
    check(current instanceof Date && Number.isFinite(current.getTime()) && Date.parse(approved.approval.approvedAt) <= current.getTime()
      && Date.parse(approved.approval.expiresAt) > current.getTime(), 'COORDINATION_SCOPE_NOT_CURRENT');
  }
  async function guard(intent, context) {
    approvalCurrent();
    check(intent && context && intent.targetId === targetId && ['destination-new', 'destination-old', 'destination-post-retire'].includes(intent.operation)
      && UUID.test(intent.id) && UUID.test(intent.challenge) && context.runId === runId && context.manifestIdentity === identity
      && context.expectedReference === (intent.operation === 'destination-old' ? refs.old : refs.replacement)
      && client.scope.repository === target.resource && client.scope.repositoryId === pins.repositoryId && client.scope.ownerId === pins.ownerId);
    check(intent.operation !== 'destination-old' || context.retiredAt == null, 'FORWARD_RECOVERY_REQUIRED');
    check(await assertLease() === true && await assertExclusiveWriter() === true && await assertAdmissionClosed() === true, 'GITHUB_LEASE_REQUIRED');
    await client.verifySources(source);
    approvalCurrent();
  }
  async function values(context) {
    const expected = await readMaterial(context.expectedReference);
    check(typeof expected === 'string' && expected.length > 0 && Buffer.byteLength(expected) <= 65536 && !/[\r\n]$/.test(expected));
    const otherReference = context.expectedReference === refs.old ? refs.replacement : refs.old;
    if (context.retiredAt != null) return { expected, other: null, otherReference };
    const other = await readMaterial(otherReference);
    check(typeof other === 'string' && other.length > 0 && Buffer.byteLength(other) <= 65536 && !/[\r\n]$/.test(other) && different(expected, other));
    return { expected, other, otherReference };
  }
  async function prove(intent, context, material) {
    return obtainGitHubCredentialProof({ receiver, client, manifest: approved, runId, intent, context, github: pins, sources: source,
      material, journal: runJournal.record, assertLease, waitForRun, now });
  }
  async function inspect(intent, context) {
    await guard(intent, context);
    const material = await values(context), before = await client.secretMetadata(target.alias);
    let receipt = null, other = false;
    try { receipt = await prove(intent, context, material.expected); }
    catch (error) {
      // A negative/missing callback alone cannot identify the stored value. Only
      // another complete authenticated proof can establish the alternate value.
      if (!(error instanceof CoordinationError) || error.code !== 'GITHUB_PROOF_FAILED') throw error;
      if (material.other !== null) {
        try { await prove(intent, { ...context, expectedReference: material.otherReference }, material.other); other = true; }
        catch (second) { if (!(second instanceof CoordinationError) || second.code !== 'GITHUB_PROOF_FAILED') throw second; }
      }
    }
    await guard(intent, context);
    const after = await client.secretMetadata(target.alias);
    check(before.name === target.alias && after.name === before.name && after.updatedAt === before.updatedAt, 'GITHUB_CONFLICT');
    return { receipt, other, material, metadata: after };
  }
  return {
    async reconcile(intent, context) {
      try {
        const current = await inspect(intent, context);
        if (current.receipt) return { state: 'applied', receipt: current.receipt };
        // GitHub has no CAS/fence for an uncertain write. Even an old-value proof
        // cannot rule out a still-in-flight write; never authorize a blind retry.
        if (context.mayHaveExecuted || !current.other || intent.operation === 'destination-post-retire') return { state: 'unknown' };
        return { state: 'not-applied' };
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_PROOF_FAILED'); }
    },
    async execute(intent, context) {
      try {
        const current = await inspect(intent, context);
        if (current.receipt) return current.receipt;
        check(current.other && intent.operation !== 'destination-post-retire' && !context.mayHaveExecuted, 'GITHUB_CONFLICT');
        await journal({ phase: 'secret-write-requested', runId, manifestIdentity: identity, intentId: intent.id, challenge: intent.challenge,
          targetId, reference: context.expectedReference, name: current.metadata.name, updatedAt: current.metadata.updatedAt });
        await guard(intent, context);
        await client.updateSecret(target.alias, current.material.expected, current.metadata);
        const verified = await inspect(intent, context);
        check(verified.receipt, 'GITHUB_PROOF_FAILED');
        return verified.receipt;
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_UPDATE_UNCERTAIN'); }
    },
  };
}
