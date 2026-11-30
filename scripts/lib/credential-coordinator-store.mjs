// Local checkpoint serialization only. Distributed provider/store ownership remains
// the mandatory assertOwnership adapter contract; this is not a remote lease.
import { stateStore, RotationError } from '../credential-rotation.mjs';
import { validateManifest } from './credential-manifest.mjs';
import { CoordinationError, validateCoordinatedRun } from './credential-coordinator.mjs';
export { coordinationLockIds } from './credential-resource-identity.mjs';
import { coordinationLockIds } from './credential-resource-identity.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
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
