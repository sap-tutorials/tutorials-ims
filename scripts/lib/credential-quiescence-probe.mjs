// Read-only release witness. Abort/local idleness alone is never a release proof.
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { validateCoordinatedRun, CoordinationError } from './credential-coordinator.mjs';
import { validateGitHubRunJournalState } from './credential-github-run-journal.mjs';
import { coordinationLeaseIds } from './credential-resource-identity.mjs';
import { validateProviderJournal } from './credential-provider-journal.mjs';

function check(ok) { if (!ok) throw new CoordinationError('RESOURCE_LEASE_NOT_QUIESCENT'); }
export function createCredentialQuiescenceProbe({ manifest, runId, identity, supervisor, runStore, proofJournals, providerJournal, verifyNoOutstandingWork } = {}) {
  const approved = validateManifest(manifest), hash = manifestIdentity(approved);
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  check(supervisor && typeof supervisor.isQuiescent === 'function' && supervisor.identity
    && runStore && typeof runStore.load === 'function' && Array.isArray(proofJournals) && typeof verifyNoOutstandingWork === 'function'
    && typeof runId === 'string' && uuid.test(runId) && identity && Object.keys(identity).sort().join(',') === 'actorId,leaseEpoch,leaseId'
    && [identity.actorId, identity.leaseId].every(value => typeof value === 'string' && uuid.test(value)) && Number.isInteger(identity.leaseEpoch) && identity.leaseEpoch > 0);
  check(proofJournals.every(item => item && typeof item.repository === 'string'));
  const executor = structuredClone(identity), repositories = [...new Set(approved.destinations.filter(item => item.type === 'github-repository-secret').map(item => item.resource.toLowerCase()))].sort();
  check(proofJournals.length === repositories.length && new Set(proofJournals.map(item => item.repository.toLowerCase())).size === repositories.length
    && proofJournals.every(item => repositories.includes(item.repository.toLowerCase()) && item.journal
      && ['read', 'update', 'initialize'].every(method => typeof item.journal[method] === 'function')
      && item.journal.scope?.runId === runId && item.journal.scope.manifestIdentity === hash));
  check(Object.entries(executor).every(([key, value]) => supervisor.identity[key] === value));
  const journals = [...proofJournals];
  if (approved.provider.type === 'ai-core') check(providerJournal && typeof providerJournal.read === 'function'
    && providerJournal.scope?.runId === runId && providerJournal.scope.manifestIdentity === hash
    && providerJournal.scope.native?.serviceGuid === approved.provider.resource && providerJournal.scope.native.environment === approved.provider.environment);
  async function snapshot() {
    const run = await runStore.load();
    check(run?.state && Number.isInteger(run.revision) && run.revision > 0);
    const state = validateCoordinatedRun(run.state, approved);
    check(state.runId === runId && state.manifestIdentity === hash && state.pending === null);
    const proof = [];
    for (const item of journals) {
      // Use the native read-only storage interface, not the logical journal's
      // lease-acquiring read, to avoid re-locking lease rows during release.
      const value = validateGitHubRunJournalState(item.journal.scope, await item.journal.read(item.journal.scope));
      check(value.pendingRequestIds.length === 0); proof.push(value);
    }
    const provider = approved.provider.type === 'ai-core' ? validateProviderJournal(providerJournal.scope, await providerJournal.read()) : null;
    if (provider) check(provider.attempts.every(item => item.jobGuid !== null)
      && Object.keys(state.references).every(name => provider.scope.references[name] === state.references[name]));
    return { revision: run.revision, state, proof, provider };
  }
  return async context => {
    try {
      check(context?.action === 'release' && context.runId === runId && context.manifestIdentity === hash && context.identity
        && context.actorId === executor.actorId && Object.entries(executor).every(([key, value]) => context.identity[key] === value)
        && Array.isArray(context.resourceIds) && JSON.stringify([...context.resourceIds].sort()) === JSON.stringify(coordinationLeaseIds(approved)));
      // The native release call already holds/verifies lease-row ownership.
      check(supervisor.isQuiescent());
      const before = await snapshot();
      check(await verifyNoOutstandingWork({ runId, manifestIdentity: hash, identity: structuredClone(executor),
        trackedRunIds: [...new Set(before.proof.flatMap(item => item.trackedRunIds))].sort(),
        ...(before.provider ? { providerAttempts: structuredClone(before.provider.attempts) } : {}) }) === true);
      const after = await snapshot();
      check(JSON.stringify(before) === JSON.stringify(after) && supervisor.isQuiescent()); return true;
    } catch { return false; }
  };
}
