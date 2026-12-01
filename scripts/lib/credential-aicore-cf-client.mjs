// Explicit native CF transport for prepared AI Core keys. No CLI/env auth, key
// creation, public request escape hatch, operational registration or retry/reset.
import { CoordinationError } from './credential-coordinator.mjs';
import { validateCredentials } from '../credential-rotation.mjs';
import { validateProviderJournalScope, validateProviderJournal } from './credential-provider-journal.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
function check(ok, code = 'AICORE_CF_INVALID_RESPONSE') { if (!ok) throw new CoordinationError(code); }
function uuid(value) { return typeof value === 'string' && UUID.test(value); }
function safeRuntime() {
  check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'AICORE_CF_UNSAFE_RUNTIME');
}
async function discard(response) { try { await response?.body?.cancel(); } catch { /* Already read/locked. */ } }
async function json(response) {
  check(response.body && typeof response.body.getReader === 'function');
  const reader = response.body.getReader(), decoder = new TextDecoder(); let text = '', bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      bytes += value.byteLength; check(bytes <= 1024 * 1024);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { try { await reader.cancel(); } catch { /* Cancellation is not a write fence. */ } reader.releaseLock(); }
}
function stamp(value) { check(typeof value === 'string' && DATE.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value.replace('Z', '.000Z')); return value; }

export function createAiCoreCfClient({ scope, cfApi, pins, tokenProvider, assertAccess, verifyExternalWork, fetcher, journal } = {}) {
  check(scope && Object.getPrototypeOf(scope) === Object.prototype
    && Object.keys(scope).sort().join(',') === ['environment', 'spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid'].sort().join(',')
    && ['dev', 'qa', 'prod'].includes(scope.environment) && ['spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid'].every(name => uuid(scope[name]))
    && scope.oldKeyGuid !== scope.replacementKeyGuid && pins && Object.getPrototypeOf(pins) === Object.prototype
    && Object.keys(pins).sort().join(',') === ['servicePlanGuid', 'serviceOfferingGuid', 'serviceBrokerGuid'].sort().join(',')
    && Object.values(pins).every(uuid) && typeof tokenProvider === 'function' && typeof assertAccess === 'function'
    && typeof verifyExternalWork === 'function' && typeof fetcher === 'function', 'AICORE_SCOPE_MISMATCH');
  let origin;
  try {
    const url = new URL(cfApi);
    check(url.protocol === 'https:' && /^api\.cf\.[a-z0-9-]+\.hana\.ondemand\.com$/.test(url.hostname)
      && !url.port && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'AICORE_SCOPE_MISMATCH');
    origin = url.origin;
  } catch { throw new CoordinationError('AICORE_SCOPE_MISMATCH'); }
  const bound = Object.freeze(structuredClone(scope)), native = Object.freeze(structuredClone(pins));
  const durable = journal === undefined ? null : validateProviderJournalScope(journal?.scope);
  if (durable) check(['read', 'reserveDeletion', 'recordJob'].every(name => typeof journal[name] === 'function') && durable.cfApi === origin
    && Object.keys(bound).every(name => durable.native[name] === bound[name]) && Object.keys(native).every(name => durable.pins[name] === native[name]), 'PROVIDER_JOURNAL_SCOPE_MISMATCH');
  const keysPath = '/v3/service_credential_bindings', jobs = new Map(), attempted = new Set();
  let active = 0, epoch = 0, uncertain = false, probing = false;
  const ownedKey = guid => check(guid === bound.oldKeyGuid || guid === bound.replacementKeyGuid, 'AICORE_SCOPE_MISMATCH');
  async function authorize(method, path) {
    safeRuntime();
    let allowed;
    try { allowed = await assertAccess({ method, path, cfApi: origin, scope: { ...bound }, pins: { ...native } }); }
    catch { throw new CoordinationError('AICORE_ADMISSION_LOST'); }
    check(allowed === true, 'AICORE_ADMISSION_LOST'); safeRuntime();
  }
  function jobPath(location) {
    check(typeof location === 'string');
    const url = new URL(location, origin);
    check(url.origin === origin && !url.username && !url.password && !url.search && !url.hash
      && /^\/v3\/jobs\/[a-f0-9-]{36}$/.test(url.pathname) && uuid(url.pathname.split('/').at(-1)));
    return url.pathname;
  }
  async function request(path, method = 'GET', keyGuid = null) {
    let response, dispatched = false, reserved = false;
    try {
      await authorize(method, path);
      let token;
      try { token = await tokenProvider(); } catch { throw new CoordinationError('AICORE_CF_AUTH_UNAVAILABLE'); }
      check(typeof token === 'string' && token.length > 0 && token.length <= 16384 && !/\s/.test(token), 'AICORE_CF_AUTH_UNAVAILABLE');
      await authorize(method, path);
      if (method === 'DELETE') {
        ownedKey(keyGuid); check(!uncertain && !attempted.has(keyGuid), 'AICORE_DELETE_UNCERTAIN');
        if (durable) {
          check(await journal.reserveDeletion(keyGuid) === true, 'AICORE_DELETE_UNCERTAIN'); reserved = true;
          await authorize(method, path); check(!uncertain && !attempted.has(keyGuid), 'AICORE_DELETE_UNCERTAIN');
        }
        attempted.add(keyGuid); dispatched = true;
      }
      response = await fetcher(new URL(path, origin), { method, redirect: 'manual', signal: AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
      if (method === 'DELETE') {
        // Managed-service 202 is acceptance only. Preserve the native job UUID;
        // never parse/persist a potentially credential-bearing response body.
        check(response.status === 202, 'AICORE_DELETE_UNCERTAIN');
        const path = jobPath(response.headers.get('location')), guid = path.split('/').at(-1);
        check(!jobs.has(guid)); jobs.set(guid, keyGuid);
        if (durable) await journal.recordJob(keyGuid, guid);
        await discard(response); await authorize(method, `${keysPath}/${keyGuid}`);
        return null;
      }
      check(response.status === 200, 'AICORE_CF_REQUEST_FAILED');
      const value = await json(response); await authorize(method, path); return value;
    } catch (error) {
      if (dispatched || reserved) uncertain = true;
      await discard(response);
      throw new CoordinationError(error instanceof CoordinationError ? error.code : dispatched ? 'AICORE_DELETE_UNCERTAIN' : 'AICORE_CF_REQUEST_FAILED');
    }
  }
  async function operation(action) { active++; epoch++; try { return await action(); } finally { active--; epoch++; } }
  async function service() {
    const value = await request(`/v3/service_instances/${bound.serviceGuid}`);
    check(value?.guid === bound.serviceGuid && value.type === 'managed' && value.last_operation?.state === 'succeeded'
      && value.relationships?.space?.data?.guid === bound.spaceGuid
      && value.relationships?.service_plan?.data?.guid === native.servicePlanGuid, 'AICORE_CF_SCOPE_DRIFT');
    const plan = await request(`/v3/service_plans/${native.servicePlanGuid}`);
    check(plan?.guid === native.servicePlanGuid && plan.relationships?.service_offering?.data?.guid === native.serviceOfferingGuid, 'AICORE_CF_SCOPE_DRIFT');
    const offering = await request(`/v3/service_offerings/${native.serviceOfferingGuid}`);
    check(offering?.guid === native.serviceOfferingGuid && offering.name === 'aicore'
      && offering.relationships?.service_broker?.data?.guid === native.serviceBrokerGuid, 'AICORE_CF_SCOPE_DRIFT');
    return { guid: value.guid, type: value.type, created_at: stamp(value.created_at), updated_at: stamp(value.updated_at),
      last_operation: { state: value.last_operation.state }, relationships: { space: { data: { guid: bound.spaceGuid } }, service_plan: { data: { guid: native.servicePlanGuid } } } };
  }
  const pagePath = page => `${keysPath}?${new URLSearchParams({ service_instance_guids: bound.serviceGuid, type: 'key', per_page: '200', page: String(page), order_by: 'created_at' })}`;
  async function inventory() {
    const rows = []; let total = null;
    for (let page = 1; page <= 10; page++) {
      const data = await request(pagePath(page));
      check(data && Array.isArray(data.resources) && data.resources.length <= 200 && Number.isSafeInteger(data.pagination?.total_results)
        && data.pagination.total_results >= 0 && data.pagination.total_results <= 2000
        && (total === null || total === data.pagination.total_results));
      total = data.pagination.total_results;
      for (const key of data.resources) {
        check(key && uuid(key.guid) && key.type === 'key' && key.relationships?.service_instance?.data?.guid === bound.serviceGuid
          && ['succeeded', 'in progress', 'failed'].includes(key.last_operation?.state), 'AICORE_CF_SCOPE_DRIFT');
        rows.push({ guid: key.guid, type: key.type, created_at: stamp(key.created_at), updated_at: stamp(key.updated_at),
          relationships: { service_instance: { data: { guid: bound.serviceGuid } } }, last_operation: { state: key.last_operation.state } });
      }
      check(rows.length <= total && new Set(rows.map(row => row.guid)).size === rows.length);
      if (rows.length === total) { check(data.pagination.next === null); return rows.sort((a, b) => a.guid.localeCompare(b.guid)); }
      check(data.resources.length > 0 && typeof data.pagination.next?.href === 'string');
      const next = new URL(data.pagination.next.href, origin), expected = new URL(pagePath(page + 1), origin);
      next.searchParams.sort(); expected.searchParams.sort();
      check(next.href === expected.href); // Validate but never follow arbitrary server links.
    }
    throw new CoordinationError('AICORE_CF_INVALID_RESPONSE');
  }
  async function snapshot() {
    const first = { service: await service(), keys: await inventory() }, second = { service: await service(), keys: await inventory() };
    check(JSON.stringify(first) === JSON.stringify(second), 'AICORE_CF_SCOPE_DRIFT'); return second;
  }
  async function jobsComplete() {
    for (const [guid] of jobs) {
      const job = await request(`/v3/jobs/${guid}`);
      check(job?.guid === guid && ['PROCESSING', 'POLLING', 'COMPLETE', 'FAILED'].includes(job.state) && Array.isArray(job.errors));
      if (job.state !== 'COMPLETE' || job.errors.length !== 0) return false;
    }
    return true;
  }
  async function hydrate() {
    if (!durable) return null;
    const value = validateProviderJournal(durable, await journal.read());
    for (const attempt of value.attempts) {
      if (attempt.jobGuid === null) return null;
      check(!jobs.has(attempt.jobGuid) || jobs.get(attempt.jobGuid) === attempt.keyGuid, 'PROVIDER_JOURNAL_CONFLICT'); jobs.set(attempt.jobGuid, attempt.keyGuid);
    }
    return value;
  }
  return Object.freeze({
    scope: bound,
    source: Object.freeze({ cfApi: origin, pins: native }),
    readSnapshot: () => operation(snapshot),
    async readKeyMaterial(keyGuid) {
      ownedKey(keyGuid);
      return operation(async () => {
        const before = await snapshot(), key = before.keys.find(row => row.guid === keyGuid);
        check(key?.last_operation.state === 'succeeded', 'AICORE_MATERIAL_UNAVAILABLE');
        const value = await request(`${keysPath}/${keyGuid}/details`);
        try { validateCredentials(value?.credentials); } catch { throw new CoordinationError('AICORE_MATERIAL_UNAVAILABLE'); }
        const after = await snapshot(); check(JSON.stringify(before) === JSON.stringify(after), 'AICORE_CF_SCOPE_DRIFT');
        const credential = value.credentials;
        return { keyGuid, serviceGuid: bound.serviceGuid, credentials: { 'credential-type': credential['credential-type'], clientid: credential.clientid,
          clientsecret: credential.clientsecret, url: credential.url, serviceurls: { AI_API_URL: credential.serviceurls.AI_API_URL } } };
      });
    },
    async deleteKey(keyGuid) {
      ownedKey(keyGuid);
      return operation(async () => {
        check(!uncertain && !attempted.has(keyGuid), 'AICORE_DELETE_UNCERTAIN');
        const current = await snapshot(); check(current.keys.find(row => row.guid === keyGuid)?.last_operation.state === 'succeeded', 'AICORE_CF_SCOPE_DRIFT');
        await request(`${keysPath}/${keyGuid}`, 'DELETE', keyGuid);
      });
    },
    async isWorkQuiescent() {
      if (active !== 0 || uncertain || probing) return false;
      probing = true;
      try {
        const observed = epoch;
        const before = await hydrate(); if (durable && before === null) return false;
        // Admission marker only; no collection GET /v3/jobs is sent. Native
        // requests below target only the exact remembered job UUIDs.
        await authorize('GET', '/v3/jobs');
        if (!await jobsComplete()) return false;
        let external;
        try { external = await verifyExternalWork({ cfApi: origin, scope: { ...bound }, pins: { ...native },
          jobs: [...jobs].map(([jobGuid, keyGuid]) => ({ jobGuid, keyGuid })) }); }
        catch { throw new CoordinationError('AICORE_WORK_UNSETTLED'); }
        if (external !== true || active !== 0 || uncertain || observed !== epoch) return false;
        if (!await jobsComplete()) return false;
        await authorize('GET', '/v3/jobs');
        if (durable && JSON.stringify(before) !== JSON.stringify(await hydrate())) return false;
        return active === 0 && !uncertain && observed === epoch;
      } finally { probing = false; }
    },
  });
}
