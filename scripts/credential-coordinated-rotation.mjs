#!/usr/bin/env node
// Entry point for an approved controlled host. No default workstation bindings,
// user-selected plugin, unsigned approval file or legacy rotation fallback.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoordinationError } from './lib/credential-coordinator.mjs';

export function parseCoordinatedArgs(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  if (args.length !== 2 || !['--apply', '--resume', '--retire', '--rollback', '--status'].includes(args[0])
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(args[1])) throw new CoordinationError('INVALID_COORDINATION_STAGE');
  return { action: args[0].slice(2), runId: args[1] };
}

export async function main(args = process.argv.slice(2), { createExecution, getRetirementApproval } = {}) {
  const options = parseCoordinatedArgs(args);
  if (options.help) return { usage: 'credential-coordinated-rotation --apply|--resume|--retire|--rollback|--status <run-id>',
    note: 'Requires an independently registered controlled host, accepted complete scope and authenticated operator authority. No default live bindings.' };
  if (typeof createExecution !== 'function') throw new CoordinationError('COORDINATED_RUNNER_NOT_REGISTERED');
  try {
    const execution = await createExecution(options.runId);
    if (!execution || execution.runId !== options.runId || typeof execution[options.action] !== 'function') throw new CoordinationError('RUN_STORE_SCOPE_MISMATCH');
    if (options.action === 'retire' && typeof getRetirementApproval !== 'function') throw new CoordinationError('RETIREMENT_NOT_READY');
    const approval = ['resume', 'retire'].includes(options.action) && getRetirementApproval
      ? await getRetirementApproval({ runId: options.runId, manifestIdentity: execution.manifestIdentity }) : undefined;
    return await execution[options.action](approval);
  } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'COORDINATION_STEP_FAILED'); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(result => console.log(JSON.stringify(result)), error => {
    console.error(JSON.stringify({ code: error instanceof CoordinationError ? error.code : 'COORDINATION_STEP_FAILED' })); process.exitCode = 1;
  });
}
