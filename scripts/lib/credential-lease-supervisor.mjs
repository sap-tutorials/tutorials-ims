// Internal lease supervision only. No runner startup, timer until run(), default
// authority, provider call, release/transfer or serialization of action payloads.
import { CoordinationError } from './credential-coordinator.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'LEASE_SUPERVISION_LOST') { if (!ok) throw new CoordinationError(code); }
function safe(error) { return new CoordinationError(error instanceof CoordinationError ? error.code : 'LEASE_SUPERVISION_LOST'); }
export function createCredentialLeaseSupervisor({ lease, getExecutionApproval, leaseSeconds = 120, heartbeatSeconds = 30, requestSeconds = 10, now = () => new Date(), signal } = {}) {
  check(lease && typeof lease.renew === 'function' && typeof lease.assertOwned === 'function' && lease.identity
    && [lease.identity.actorId, lease.identity.leaseId].every(value => typeof value === 'string' && UUID.test(value)) && Number.isInteger(lease.identity.leaseEpoch) && lease.identity.leaseEpoch > 0
    && typeof getExecutionApproval === 'function' && typeof now === 'function' && Number.isInteger(leaseSeconds) && leaseSeconds >= 30 && leaseSeconds <= 300
    && Number.isInteger(heartbeatSeconds) && heartbeatSeconds >= 1 && heartbeatSeconds <= leaseSeconds / 3
    && Number.isInteger(requestSeconds) && requestSeconds >= 1 && requestSeconds <= heartbeatSeconds);
  const identity = Object.freeze({ ...lease.identity });
  let busy = false, fenced = false, calls = 0, work = 0, actionPending = false, session = null;
  function time() { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value.getTime(); }
  function fail(error = new CoordinationError('LEASE_SUPERVISION_LOST')) {
    fenced = true;
    if (session) { session.controller.abort(); session.reject(safe(error)); }
  }
  async function bounded(fn, deadline = time() + requestSeconds * 1000) {
    check(!fenced); calls++;
    const pending = Promise.resolve().then(fn).then(value => { calls--; return { value }; }, error => { calls--; return { error }; });
    let timer;
    const expired = new Promise(resolve => { timer = setTimeout(() => resolve({ error: new CoordinationError('LEASE_SUPERVISION_LOST'), expired: true }), Math.max(0, deadline - time())); });
    try {
      const result = await Promise.race([pending, expired]);
      if (result.expired) fail(result.error);
      if (result.error) throw safe(result.error);
      if (fenced || time() >= deadline) { fail(); throw new CoordinationError('LEASE_SUPERVISION_LOST'); } return result.value;
    } finally { clearTimeout(timer); }
  }
  function confirm(value, current) {
    check(current.active && !fenced && session === current && value?.identity
      && Object.entries(identity).every(([key, expected]) => value.identity[key] === expected));
    const deadline = Date.parse(value.expiresAt);
    check(Number.isFinite(deadline) && deadline > time() && deadline <= time() + leaseSeconds * 1000 && (current.deadline === Infinity || deadline >= current.deadline));
    current.deadline = deadline; clearTimeout(current.expiry);
    current.expiry = setTimeout(() => fail(), Math.max(0, deadline - time()));
  }
  async function renew(current) {
    const value = await bounded(async () => {
      const executionApproval = await getExecutionApproval();
      check(!fenced && current.active && session === current && !current.controller.signal.aborted);
      return lease.renew({ seconds: leaseSeconds, executionApproval });
    }, Math.min(time() + requestSeconds * 1000, current.deadline));
    confirm(value, current);
  }
  function pulse(current) {
    if (!current.active || current.ending || fenced) return;
    current.pulse = renew(current).then(() => {
      if (current.active && !current.ending && !fenced) current.heartbeat = setTimeout(() => pulse(current), heartbeatSeconds * 1000);
    }, error => fail(error));
  }
  const api = {
    identity,
    isQuiescent: () => !busy && !fenced && !actionPending && calls === 0 && work === 0,
    status: () => ({ busy, fenced, actionPending, pendingCalls: calls, pendingWork: work }),
    async assertOwnership() {
      try {
        check(!fenced);
        const value = await bounded(async () => {
          const executionApproval = await getExecutionApproval(); check(!fenced);
          return lease.assertOwned({ executionApproval });
        }, Math.min(time() + requestSeconds * 1000, session?.deadline ?? Infinity));
        check(value === true && !fenced); return true;
      } catch (error) { fail(error); throw safe(error); }
    },
    async run(action) {
      check(typeof action === 'function'); check(!busy, 'LEASE_ACTION_BUSY'); check(!fenced && !actionPending && calls === 0 && work === 0, 'LEASE_WORK_UNSETTLED');
      check(!signal?.aborted, 'LEASE_WORK_UNSETTLED');
      busy = true;
      const current = { active: true, started: false, ending: false, controller: new AbortController(), deadline: Infinity, heartbeat: null, expiry: null, pulse: null, reject: null };
      const failure = new Promise((_, reject) => { current.reject = reject; });
      // Attach immediately: initial renew can fail before the action race starts.
      const protectedFailure = failure.then(() => null, error => ({ error }));
      session = current;
      const parentAborted = () => fail(new CoordinationError('LEASE_WORK_UNSETTLED'));
      signal?.addEventListener('abort', parentAborted, { once: true });
      if (signal?.aborted) parentAborted();
      try {
        await renew(current); await api.assertOwnership();
        current.started = true;
        current.heartbeat = setTimeout(() => pulse(current), heartbeatSeconds * 1000);
        actionPending = true;
        const result = Promise.resolve().then(() => action({ signal: current.controller.signal, assertOwnership: api.assertOwnership,
          runRequest: (fn, { seconds = requestSeconds } = {}) => {
            check(typeof fn === 'function' && Number.isInteger(seconds) && seconds >= 1 && seconds <= 900
              && current.active && !current.ending && !current.controller.signal.aborted, 'LEASE_WORK_UNSETTLED');
            work++;
            const request = Promise.resolve().then(async () => {
              await api.assertOwnership();
              check(current.active && !current.ending && !current.controller.signal.aborted && !fenced, 'LEASE_WORK_UNSETTLED');
              return fn(current.controller.signal);
            }).then(value => { work--; return { value }; }, error => { work--; return { error }; });
            // Long proof/drain operations still heartbeat and are fenced by the
            // live session expiry timer. Do not freeze their deadline to the first
            // lease expiry when successful renewals extend it during the operation.
            const deadline = seconds > requestSeconds ? time() + seconds * 1000 : Math.min(time() + seconds * 1000, current.deadline);
            const result = bounded(() => request, deadline).then(outcome => {
              if (outcome.error) throw safe(outcome.error); return outcome.value;
            });
            result.catch(() => {}); return result;
          } })).then(value => { actionPending = false; return { value }; }, error => { actionPending = false; return { error }; });
        const outcome = await Promise.race([result, protectedFailure]);
        check(outcome); current.ending = true; clearTimeout(current.heartbeat);
        if (work > 0) { fail(new CoordinationError('LEASE_WORK_UNSETTLED')); throw new CoordinationError('LEASE_WORK_UNSETTLED'); }
        if (current.pulse) await Promise.race([current.pulse, protectedFailure]);
        check(!fenced); await api.assertOwnership();
        if (outcome.error) throw safe(outcome.error); return outcome.value;
      } catch (error) { if (!current.started || error instanceof CoordinationError && ['LEASE_SUPERVISION_LOST', 'LEASE_WORK_UNSETTLED'].includes(error.code)) fail(error); throw safe(error); }
      finally { signal?.removeEventListener('abort', parentAborted); current.active = false; current.controller.abort(); clearTimeout(current.heartbeat); clearTimeout(current.expiry); busy = false; session = null; }
    },
  };
  return api;
}
