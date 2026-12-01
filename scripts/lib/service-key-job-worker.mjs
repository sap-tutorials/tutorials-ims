// Private execution bridge. Admin requests never carry provider credentials and
// never invoke this worker in the public CAP request process.
import { createServiceKeyPreparationClient, ServiceKeyPreparationError } from './service-key-preparation.mjs';
import { createCredentialLeaseSupervisor } from './credential-lease-supervisor.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class ServiceKeyWorkerError extends Error {
  constructor(code) { super('Service-key worker operation failed; details withheld.'); this.code = code; }
}
function check(ok, code = 'JOB_CONTROL_UNAVAILABLE') { if (!ok) throw new ServiceKeyWorkerError(code); }

export function createServiceKeyWorkerControlClient({ baseUrl, tokenProvider, fetcher } = {}) {
  const base = new URL(baseUrl);
  check(base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash
    && base.pathname === '/credential-worker/' && typeof tokenProvider === 'function' && typeof fetcher === 'function');
  async function call(action, body) {
    try {
      const token = await tokenProvider(); check(typeof token === 'string' && token.length > 0 && !/\s/.test(token));
      const response = await fetcher(new URL(action, base), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) { try { await response.body?.cancel(); } catch {} throw new ServiceKeyWorkerError('JOB_CONTROL_UNAVAILABLE'); }
      const reader = response.body?.getReader(); check(reader); let bytes = 0, text = ''; const decoder = new TextDecoder();
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.byteLength; check(bytes <= 1024 * 1024); text += decoder.decode(value, { stream: true }); }
      } finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
      const data = JSON.parse(text + decoder.decode());
      return Object.hasOwn(data, 'value') ? data.value : data;
    } catch { throw new ServiceKeyWorkerError('JOB_CONTROL_UNAVAILABLE'); }
  }
  const args = job => ({ ID: job.ID, claimId: job.claimId });
  const get = job => call('getServiceKeyJob', args(job));
  return Object.freeze({
    register: target => call('registerServiceKeyTarget', target),
    claim: () => call('claimServiceKeyJob', {}), get,
    async reserveCreation(job) {
      // A lost acknowledgement never grants dispatch. Reading a reservation back
      // cannot prove this caller was the acknowledged first insertion.
      return (await call('reserveServiceKeyCreation', args(job)))?.reserved === true;
    },
    async record(job, event, fields = {}) {
      try { return await call('recordServiceKeyJob', { ...args(job), event, ...fields }); }
      catch (error) {
        // Exact fact read-back only, not a transform or another write. Never clear
        // a missing job GUID or turn a later different fact into a retry ticket.
        const current = await get(job);
        const expected = event === 'creation-accepted' ? { creationJobGuid: fields.jobGuid }
          : event === 'replacement-prepared' ? { replacementKeyGuid: fields.keyGuid, creationJobGuid: fields.jobGuid, proofReference: fields.proofReference }
          : ['blocked', 'failed'].includes(event) ? { status: current.creationReservedAt ? 'RECONCILIATION_REQUIRED' : event === 'blocked' ? 'BLOCKED' : 'FAILED', errorCode: fields.errorCode }
          : { status: { 'original-verified': 'ORIGINAL_VERIFIED', applying: 'APPLYING', 'cutover-verified': 'CUTOVER_VERIFIED' }[event] };
        check(current && current.ID === job.ID && current.claimId === job.claimId && current.claimedBy === job.claimedBy
          && Object.entries(expected).every(([key, value]) => value != null && current[key] === value));
        return current;
      }
    },
  });
}

export async function runServiceKeyWorkerOnce({ control, providerOptions, assertAdmission, acquireOwnership, createExecution, signal } = {}) {
  check(control && ['claim', 'record', 'reserveCreation'].every(name => typeof control[name] === 'function')
    && [providerOptions, assertAdmission, acquireOwnership, createExecution].every(fn => typeof fn === 'function'));
  if (signal?.aborted) return { stopped: true };
  let job = await control.claim(); if (!job) return { idle: true };
  let target;
  let failureCode = null;
  const businessError = error => {
    if (error instanceof CoordinationError) return error;
    failureCode = error instanceof ServiceKeyPreparationError || error instanceof ServiceKeyWorkerError ? error.code : 'EXECUTION_FAILED';
    return new CoordinationError('SERVICE_KEY_JOB_FAILED');
  };
  try {
    check(UUID.test(job.ID) && UUID.test(job.claimId) && typeof job.targetSnapshot === 'string'); target = JSON.parse(job.targetSnapshot);
    check(target.ID === job.targetId && target.version === job.targetVersion && target.environment === 'dev' && target.profile === 'aicore');
  } catch { throw new ServiceKeyWorkerError('JOB_CONTROL_UNAVAILABLE'); }
  const guard = async () => {
    check(!signal?.aborted, 'WORK_UNSETTLED');
    check(await assertAdmission({ job: structuredClone(job), target: structuredClone(target) }) === true, 'SCOPE_NOT_ADMITTED');
  };
  try {
    await guard();
    const ownership = await acquireOwnership(structuredClone(job), structuredClone(target));
    const supervisor = createCredentialLeaseSupervisor({ ...ownership, signal });
    return await supervisor.run(async session => {
      try {
        const run = async (action, seconds) => {
          const result = await session.runRequest(async () => {
            try { return { value: await action() }; } catch (error) { return { error }; }
          }, seconds ? { seconds } : {});
          if (Object.hasOwn(result, 'error')) throw businessError(result.error);
          return result.value;
        };
        const admitted = async () => { check(!session.signal.aborted, 'WORK_UNSETTLED'); await session.assertOwnership(); await guard(); };
        const options = await run(() => providerOptions(structuredClone(job), structuredClone(target)));
        check(options && ['fetcher', 'assertAccess', 'tokenProvider'].every(name => typeof options[name] === 'function'), 'EXECUTION_FAILED');
        const provider = createServiceKeyPreparationClient({ ...options, target,
          fetcher: async (url, request) => {
            await admitted(); const combined = AbortSignal.any([request.signal, session.signal, signal].filter(Boolean));
            return options.fetcher(url, { ...request, signal: combined });
          }, assertAccess: async context => { await admitted(); check(await options.assertAccess(context) === true, 'SCOPE_NOT_ADMITTED'); return true; } });
        await run(() => provider.verifyOriginal(), 600); await admitted();
        job = await run(() => control.record(job, 'original-verified'));
        const prepared = await run(() => provider.prepare(job.ID, {
          reserveCreation: async () => { await admitted(); return control.reserveCreation(job); },
          // Accepted native identity is a fact, not dispatch permission. Retain it
          // even if ownership was lost after HTTP; unknown work still blocks reuse.
          recordAccepted: async jobGuid => { job = await control.record(job, 'creation-accepted', { jobGuid }); }
        }), 600);
        await admitted(); job = await run(() => control.record(job, 'replacement-prepared', {
          jobGuid: prepared.creationJobGuid, keyGuid: prepared.replacementKeyGuid, proofReference: prepared.proofReference }));
        const execution = await run(() => createExecution(structuredClone(job), prepared));
        check(execution?.runId === job.ID && typeof execution.apply === 'function' && typeof execution.bindExecutionBoundary === 'function', 'EXECUTION_FAILED');
        execution.bindExecutionBoundary({ signal: AbortSignal.any([session.signal, signal].filter(Boolean)), assertAdmission: async () => { await admitted(); return true; } });
        await admitted(); job = await run(() => control.record(job, 'applying'));
        const result = await run(() => execution.apply(), 900); check(result.phase === 'cutover-verified', 'EXECUTION_FAILED');
        await admitted(); job = await run(() => control.record(job, 'cutover-verified'));
        return { ID: job.ID, status: job.status, replacementKeyGuid: job.replacementKeyGuid, retirementApproved: false };
      } catch (error) { throw businessError(error); }
    });
  } catch (error) {
    const code = error?.code === 'SERVICE_KEY_JOB_FAILED' ? failureCode
      : ['LEASE_SUPERVISION_LOST', 'LEASE_WORK_UNSETTLED'].includes(error?.code) ? 'WORK_UNSETTLED'
      : error instanceof ServiceKeyPreparationError || error instanceof ServiceKeyWorkerError ? error.code : 'EXECUTION_FAILED';
    const accepted = ['SCOPE_NOT_ADMITTED', 'SOURCE_CHANGED', 'QUOTA_UNVERIFIED', 'ORIGINAL_UNVERIFIED', 'CREATION_UNCERTAIN',
      'CREATION_JOB_FAILED', 'REPLACEMENT_UNVERIFIED', 'EXECUTION_FAILED', 'WORK_UNSETTLED'].includes(code) ? code : 'EXECUTION_FAILED';
    try { await control.record(job, accepted === 'SCOPE_NOT_ADMITTED' ? 'blocked' : 'failed', { errorCode: accepted }); } catch { /* Durable reservation/claim remains the recovery boundary. */ }
    throw new ServiceKeyWorkerError(accepted);
  }
}

// Run in the separately provisioned private worker, never AdminService.init().
// Only QUEUED requests are claimed; ambiguous/expired work is not auto-retried.
export async function startServiceKeyWorker({ host, signal, sleep = delay, pollMilliseconds = 5000, report = () => {} } = {}) {
  check(host && signal && typeof sleep === 'function' && typeof report === 'function'
    && Number.isInteger(pollMilliseconds) && pollMilliseconds >= 1000 && pollMilliseconds <= 60000);
  while (!signal.aborted) {
    try {
      const result = await runServiceKeyWorkerOnce({ ...host, signal });
      if (!result.idle && !result.stopped) report({ ID: result.ID, status: result.status });
    } catch { report({ errorCode: 'SERVICE_KEY_JOB_FAILED' }); }
    if (signal.aborted) break;
    try { await sleep(pollMilliseconds, undefined, { signal }); } catch { if (!signal.aborted) throw new ServiceKeyWorkerError('JOB_CONTROL_UNAVAILABLE'); }
  }
}
