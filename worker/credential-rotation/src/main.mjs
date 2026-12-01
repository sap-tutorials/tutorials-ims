import { loadProfile, executionBlockers } from './config.mjs';
import { WorkerHostError } from './errors.mjs';
import { pathToFileURL } from 'node:url';

// No HTTP listener and no arbitrary host-module/plugin loading. A failed admission
// exits nonzero BEFORE importing execution adapters or accessing private bindings.
export async function main(args = process.argv.slice(2)) {
  const profile = await loadProfile();
  if (args.length === 1 && args[0] === '--check-config') {
    return { profileValid: true, executionReady: false, blockers: executionBlockers() };
  }
  if (args.length === 1 && args[0] === '--preflight') {
    const { discoverPrivateResources } = await import('./discovery.mjs');
    return { ...await discoverPrivateResources(profile), blockers: executionBlockers() };
  }
  if (args.length !== 0) throw new WorkerHostError('ARGUMENT_INVALID');
  // Do not instantiate startServiceKeyWorker with dummy lease/authority callbacks.
  // The real host composition remains blocked by the missing authority contract.
  throw new WorkerHostError('SCOPE_AUTHORITY_CONTRACT_UNAVAILABLE');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({ executionReady: false,
      errorCode: error instanceof WorkerHostError ? error.code : 'WORKER_STARTUP_BLOCKED' }));
    process.exitCode = 1;
  });
}
