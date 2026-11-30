// One reviewed workflow scope per CI consumer. No store writer, job-slot inference,
// operational registration, default auth or live admission management.
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { obtainGitHubCredentialProof, verifyStableGitHubDrain } from './credential-github-dispatch.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'GITHUB_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
export function createGitHubConsumerAdapter({ manifest, runId, references, consumerId, client, receiver, github, sources,
  readMaterial, runJournal, assertLease, assertExclusiveWriter, assertAdmissionClosed, waitForRun, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved);
  const consumer = approved.consumers.find(target => target.id === consumerId && target.type === 'ci-workflow');
  check(consumer && consumer.instances.length === 1 && consumer.destinations.length === 1 && approved.continuity.drain === 'stable-ci-queue'
    && UUID.test(runId) && references && UUID.test(references.old) && UUID.test(references.replacement) && references.old !== references.replacement
    && client && receiver && runJournal && ['read', 'record', 'track'].every(method => typeof runJournal[method] === 'function')
    && [readMaterial, assertLease, assertExclusiveWriter, assertAdmissionClosed, waitForRun, now].every(fn => typeof fn === 'function'));
  const target = approved.destinations.find(item => item.id === consumer.destinations[0] && item.type === 'github-repository-secret');
  const refs = structuredClone(references), pins = structuredClone(github), source = structuredClone(sources);
  const workflows = Object.keys(source.files).filter(path => path.startsWith('.github/workflows/')).sort();
  check(target && target.resource === pins.repository && consumer.resource === `${pins.repository}/${source.workflow}`
    && client.scope?.repository === pins.repository && client.scope.repositoryId === pins.repositoryId && client.scope.ownerId === pins.ownerId
    && pins.workflowRef === `${consumer.resource}@${source.ref}` && pins.sha === source.sha && pins.workflowSha === source.sha
    && runJournal.scope?.runId === runId && runJournal.scope.manifestIdentity === identity
    && runJournal.scope.repositoryId === pins.repositoryId && runJournal.scope.ownerId === pins.ownerId
    && JSON.stringify(runJournal.scope.workflows) === JSON.stringify(workflows));
  async function guard(intent, context) {
    const current = now();
    check(current instanceof Date && Number.isFinite(current.getTime()) && Date.parse(approved.approval.approvedAt) <= current.getTime()
      && current.getTime() < Date.parse(approved.approval.expiresAt), 'COORDINATION_SCOPE_NOT_CURRENT');
    check(intent && context && UUID.test(intent.id) && UUID.test(intent.challenge) && context.runId === runId && context.manifestIdentity === identity
      && context.expectedReference === (intent.operation.endsWith('-old') ? refs.old : refs.replacement)
      && (['consumer-new', 'consumer-old', 'consumer-post-retire'].includes(intent.operation) && intent.targetId === `${consumerId}/${consumer.instances[0]}`
        || ['drain-new', 'drain-old'].includes(intent.operation) && intent.targetId === consumerId));
    check(!intent.operation.endsWith('-old') || context.retiredAt == null, 'FORWARD_RECOVERY_REQUIRED');
    check(intent.operation !== 'consumer-post-retire' || context.retiredAt != null, 'RETIREMENT_NOT_VERIFIED');
    check(client.scope.repository === pins.repository && client.scope.repositoryId === pins.repositoryId && client.scope.ownerId === pins.ownerId);
    check(await assertLease() === true && await assertExclusiveWriter() === true && await assertAdmissionClosed() === true, 'GITHUB_LEASE_REQUIRED');
    await client.verifySources(source);
    check(now().getTime() < Date.parse(approved.approval.expiresAt), 'COORDINATION_SCOPE_NOT_CURRENT');
  }
  async function verify(intent, context) {
    await guard(intent, context);
    if (intent.operation.startsWith('consumer-')) {
      const material = await readMaterial(context.expectedReference);
      check(typeof material === 'string' && material.length > 0 && Buffer.byteLength(material) <= 65536);
      const before = await client.secretMetadata(target.alias);
      const receipt = await obtainGitHubCredentialProof({ receiver, client, manifest: approved, runId, intent, context, github: pins,
        sources: source, material, journal: runJournal.record, assertLease, waitForRun, now });
      await guard(intent, context);
      const after = await client.secretMetadata(target.alias);
      check(before.name === target.alias && after.name === before.name && after.updatedAt === before.updatedAt, 'GITHUB_CONFLICT');
      return receipt;
    }
    const history = await runJournal.read();
    check(history.pendingRequestIds.length === 0, 'GITHUB_DISPATCH_UNCERTAIN');
    const result = await verifyStableGitHubDrain({ client, workflows, assertLease, assertAdmissionClosed, now,
      priorTracked: history.trackedRunIds, saveTracked: runJournal.track });
    await guard(intent, context);
    // A dispatch journal update racing the scan invalidates an otherwise empty queue.
    const final = await runJournal.read();
    check(final.pendingRequestIds.length === 0, 'GITHUB_DISPATCH_UNCERTAIN');
    check(JSON.stringify([...final.trackedRunIds].sort()) === JSON.stringify([...result.trackedRunIds].sort()), 'GITHUB_PROOF_PENDING');
    return { runId, manifestIdentity: identity, operation: intent.operation, targetId: intent.targetId, intentId: intent.id,
      challenge: intent.challenge, reference: context.expectedReference, verifiedAt: result.through, proofReference: result.proofReference, verified: true };
  }
  return {
    async reconcile(intent, context) {
      try { return { state: 'applied', receipt: await verify(intent, context) }; }
      catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_PROOF_FAILED'); }
    },
    async execute(intent, context) {
      try { return await verify(intent, context); }
      catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_PROOF_FAILED'); }
    },
  };
}
