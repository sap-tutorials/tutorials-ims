// Local checkpoint serialization only. Distributed provider/store ownership remains
// the mandatory assertOwnership adapter contract; this is not a remote lease.
import { createHash } from 'node:crypto';
import { stateStore, RotationError } from '../credential-rotation.mjs';
import { validateManifest } from './credential-manifest.mjs';
import { CoordinationError, validateCoordinatedRun } from './credential-coordinator.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function lockId(kind, resource, alias = null) {
  // Public resource metadata only, not a credential-derived fingerprint.
  const hex = createHash('sha256').update(JSON.stringify([kind, resource, alias])).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function coordinationLockIds(manifest) {
  const m = validateManifest(manifest);
  const result = [lockId(`provider:${m.provider.type}`, m.provider.resource)];
  for (const target of [...m.destinations, ...m.tracking]) {
    // Logical DEV/PROD labels do not separate a shared repository/store location.
    // Discovery must provide canonical concrete locators, not unresolved aliases.
    const resource = target.type.startsWith('github-') ? target.resource.toLowerCase() : target.resource;
    result.push(lockId(target.type, resource, target.alias));
  }
  return [...new Set(result)].sort();
}
export function createCoordinatedStore(manifest, directory) {
  if (typeof directory !== 'string' || !directory.trim()) throw new CoordinationError('INVALID_COORDINATION_CHECKPOINT');
  const approved = validateManifest(manifest);
  const store = stateStore(directory, (value, runId) => {
    const checked = validateCoordinatedRun(value, approved);
    if (checked.runId !== runId) throw new CoordinationError('INVALID_COORDINATION_CHECKPOINT');
    return checked;
  });
  return {
    read: runId => store.read(runId),
    save: state => store.save(validateCoordinatedRun(state, approved)),
    async withLocks(runId, action) {
      if (typeof runId !== 'string' || !UUID.test(runId) || typeof action !== 'function') throw new CoordinationError('INVALID_COORDINATION_CHECKPOINT');
      const ids = [...new Set([...coordinationLockIds(approved), runId])].sort();
      const acquire = index => index === ids.length ? action() : store.locked(ids[index], () => acquire(index + 1));
      try { return await acquire(0); }
      catch (error) {
        throw new CoordinationError(error instanceof CoordinationError ? error.code
          : error instanceof RotationError && error.code === 'RUN_LOCKED' ? 'RUN_LOCKED' : 'COORDINATION_STEP_FAILED');
      }
    },
  };
}
