// Private-worker AI Core key issuance. Only registered/pinned managed instances;
// no CLI authentication, key deletion, automatic creation retry or public material.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateCredentials, probeCredentials } from '../credential-rotation.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const LABEL = 'tutorials.sap.com/rotation-run', ROLE = 'tutorials.sap.com/rotation-role';
const CODES = new Set(['SOURCE_CHANGED', 'QUOTA_UNVERIFIED', 'ORIGINAL_UNVERIFIED', 'CREATION_UNCERTAIN', 'CREATION_JOB_FAILED', 'REPLACEMENT_UNVERIFIED', 'SCOPE_NOT_ADMITTED']);
export class ServiceKeyPreparationError extends Error {
  constructor(code) { super('Service-key preparation failed; native details withheld.'); this.code = CODES.has(code) ? code : 'SOURCE_CHANGED'; }
}
function check(ok, code = 'SOURCE_CHANGED') { if (!ok) throw new ServiceKeyPreparationError(code); }
function distinct(a, b) { const x = Buffer.from(a), y = Buffer.from(b); try { return x.length !== y.length || !timingSafeEqual(x, y); } finally { x.fill(0); y.fill(0); } }
async function json(response) {
  const reader = response.body?.getReader(); check(reader); let size = 0, text = ''; const decoder = new TextDecoder();
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; check(size <= 1024 * 1024); text += decoder.decode(value, { stream: true }); }
    return JSON.parse(text + decoder.decode());
  } finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
}

export function createServiceKeyPreparationClient({ target, cfApi, tokenProvider, assertAccess, fetcher, sleep = delay,
  now = () => new Date(), waitSeconds = 120 } = {}) {
  check(target?.environment === 'dev' && target.profile === 'aicore'
    && ['ID', 'orgGuid', 'spaceGuid', 'serviceGuid', 'oldKeyGuid', 'servicePlanGuid', 'serviceOfferingGuid', 'serviceBrokerGuid'].every(field => UUID.test(target[field]))
    && [tokenProvider, assertAccess, fetcher, sleep, now].every(fn => typeof fn === 'function') && Number.isInteger(waitSeconds) && waitSeconds > 0 && waitSeconds <= 600);
  const pinned = structuredClone(target), origin = new URL(cfApi);
  check(origin.protocol === 'https:' && /^api\.cf\.[a-z0-9-]+\.hana\.ondemand\.com$/.test(origin.hostname)
    && !origin.port && !origin.username && !origin.password && !origin.search && !origin.hash && origin.pathname === '/' && origin.origin === pinned.cfApi);
  let creationAttempted = false;
  const guard = async (method, path) => {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'SCOPE_NOT_ADMITTED');
    check(await assertAccess({ method, path, cfApi: origin.origin, target: structuredClone(pinned) }) === true, 'SCOPE_NOT_ADMITTED');
  };
  const providerFetch = async (url, options) => {
    await guard(options?.method ?? 'GET', '/provider-authentication');
    const response = await fetcher(url, options); await guard(options?.method ?? 'GET', '/provider-authentication'); return response;
  };
  const request = async (path, method = 'GET', body) => {
    await guard(method, path);
    const token = await tokenProvider({ method, path }); check(typeof token === 'string' && token.length > 0 && token.length < 16384 && !/\s/.test(token), 'SCOPE_NOT_ADMITTED');
    await guard(method, path);
    return fetcher(new URL(path, origin), { method, redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  };
  const get = async path => {
    const response = await request(path);
    if (response.status !== 200) { try { await response.body?.cancel(); } catch {} throw new ServiceKeyPreparationError('SOURCE_CHANGED'); }
    const data = await json(response); await guard('GET', path); return data;
  };
  async function list(path, params) {
    const rows = []; let total;
    for (let page = 1; page <= 10; page++) {
      const query = new URLSearchParams({ ...params, per_page: '200', page: String(page) });
      const data = await get(`${path}?${query}`);
      check(Array.isArray(data.resources) && Number.isInteger(data.pagination?.total_results)
        && data.pagination.total_results >= 0 && data.pagination.total_results <= 2000 && (total === undefined || total === data.pagination.total_results));
      total = data.pagination.total_results; rows.push(...data.resources); check(rows.length <= total);
      if (rows.length === total) { check(data.pagination.next === null); return rows; }
      check(data.resources.length > 0);
      const expected = new URL(`${path}?${new URLSearchParams({ ...params, per_page: '200', page: String(page + 1) })}`, origin);
      const next = new URL(data.pagination.next?.href, origin); next.searchParams.sort(); expected.searchParams.sort(); check(next.href === expected.href);
    }
    throw new ServiceKeyPreparationError('SOURCE_CHANGED');
  }
  async function source() {
    const space = await get(`/v3/spaces/${pinned.spaceGuid}`);
    check(space.guid === pinned.spaceGuid && space.name === 'dev' && space.relationships?.organization?.data?.guid === pinned.orgGuid);
    const instance = await get(`/v3/service_instances/${pinned.serviceGuid}`), plan = await get(`/v3/service_plans/${pinned.servicePlanGuid}`), offering = await get(`/v3/service_offerings/${pinned.serviceOfferingGuid}`);
    check(instance.guid === pinned.serviceGuid && instance.name === pinned.serviceName && instance.type === 'managed' && instance.last_operation?.state === 'succeeded'
      && instance.relationships?.space?.data?.guid === pinned.spaceGuid && instance.relationships?.service_plan?.data?.guid === pinned.servicePlanGuid
      && plan.guid === pinned.servicePlanGuid && plan.relationships?.service_offering?.data?.guid === pinned.serviceOfferingGuid
      && offering.guid === pinned.serviceOfferingGuid && offering.name === 'aicore' && offering.relationships?.service_broker?.data?.guid === pinned.serviceBrokerGuid);
    const keys = await list('/v3/service_credential_bindings', { service_instance_guids: pinned.serviceGuid, type: 'key', order_by: 'created_at' });
    check(new Set(keys.map(key => key.guid)).size === keys.length);
    return keys.map(key => {
      check(UUID.test(key.guid) && key.type === 'key' && key.relationships?.service_instance?.data?.guid === pinned.serviceGuid);
      return { guid: key.guid, name: key.name, state: key.last_operation?.state, updatedAt: key.updated_at,
        runId: key.metadata?.labels?.[LABEL] ?? null, role: key.metadata?.labels?.[ROLE] ?? null };
    }).sort((a, b) => a.guid.localeCompare(b.guid));
  }
  async function snapshot() { const first = await source(), second = await source(); check(JSON.stringify(first) === JSON.stringify(second)); return second; }
  async function material(guid) {
    const before = await snapshot(); check(before.some(key => key.guid === guid && key.state === 'succeeded'));
    const data = await get(`/v3/service_credential_bindings/${guid}/details`);
    let value;
    try { value = validateCredentials(data.credentials); }
    catch { throw new ServiceKeyPreparationError(guid === pinned.oldKeyGuid ? 'ORIGINAL_UNVERIFIED' : 'REPLACEMENT_UNVERIFIED'); }
    check(JSON.stringify(before) === JSON.stringify(await snapshot())); return value;
  }
  async function original() {
    const keys = await snapshot(); check(keys.some(key => key.guid === pinned.oldKeyGuid && key.name === pinned.keyName && key.state === 'succeeded'), 'ORIGINAL_UNVERIFIED');
    const value = await material(pinned.oldKeyGuid); check((await probeCredentials(value, { fetcher: providerFetch })).authenticated === true, 'ORIGINAL_UNVERIFIED');
  }
  async function quota() {
    try {
      const org = await get(`/v3/organizations/${pinned.orgGuid}`), space = await get(`/v3/spaces/${pinned.spaceGuid}`);
      check(org.guid === pinned.orgGuid && space.guid === pinned.spaceGuid && space.relationships?.organization?.data?.guid === org.guid, 'QUOTA_UNVERIFIED');
      const spaces = await list('/v3/spaces', { organization_guids: org.guid });
      check(spaces.some(value => value.guid === space.guid) && spaces.every(value => UUID.test(value.guid) && value.relationships?.organization?.data?.guid === org.guid), 'QUOTA_UNVERIFIED');
      const instances = await list('/v3/service_instances', { space_guids: spaces.map(value => value.guid).join(',') });
      const spaceIds = new Set(spaces.map(value => value.guid));
      check(instances.some(value => value.guid === pinned.serviceGuid) && instances.every(value => UUID.test(value.guid)
        && spaceIds.has(value.relationships?.space?.data?.guid)), 'QUOTA_UNVERIFIED');
      const keys = await list('/v3/service_credential_bindings', { type: 'key', service_instance_guids: instances.map(value => value.guid).join(',') });
      const instanceIds = new Set(instances.map(value => value.guid));
      check(new Set(keys.map(value => value.guid)).size === keys.length && keys.every(value => UUID.test(value.guid)
        && value.type === 'key' && instanceIds.has(value.relationships?.service_instance?.data?.guid)), 'QUOTA_UNVERIFIED');
      const checkLimit = async (guid, path, count) => {
        check(UUID.test(guid), 'QUOTA_UNVERIFIED'); const quota = await get(`${path}/${guid}`), limit = quota.services?.total_service_keys;
        check(quota.guid === guid && (limit === null || Number.isInteger(limit) && count + 1 <= limit), 'QUOTA_UNVERIFIED');
        return quota;
      };
      await checkLimit(org.relationships?.quota?.data?.guid, '/v3/organization_quotas', keys.length);
      const spaceQuota = space.relationships?.quota?.data?.guid;
      if (spaceQuota) {
        const quota = await get(`/v3/space_quotas/${spaceQuota}`);
        check(quota.guid === spaceQuota && quota.relationships?.organization?.data?.guid === org.guid && Array.isArray(quota.relationships?.spaces?.data), 'QUOTA_UNVERIFIED');
        const assigned = new Set(quota.relationships.spaces.data.map(value => value.guid));
        check(assigned.has(space.guid) && [...assigned].every(guid => UUID.test(guid) && spaceIds.has(guid)), 'QUOTA_UNVERIFIED');
        const ids = new Set(instances.filter(value => assigned.has(value.relationships?.space?.data?.guid)).map(value => value.guid));
        const count = keys.filter(key => ids.has(key.relationships?.service_instance?.data?.guid)).length, limit = quota.services?.total_service_keys;
        check(limit === null || Number.isInteger(limit) && count + 1 <= limit, 'QUOTA_UNVERIFIED');
      }
      // Visible counts are not a reservation; CF still enforces quota at POST.
    } catch { throw new ServiceKeyPreparationError('QUOTA_UNVERIFIED'); }
  }
  const protect = action => async (...args) => {
    try { return await action(...args); }
    catch (error) { throw new ServiceKeyPreparationError(error instanceof ServiceKeyPreparationError ? error.code : 'SOURCE_CHANGED'); }
  };
  return Object.freeze({
    verifyOriginal: protect(original),
    prepare: protect(async (ID, { reserveCreation, recordAccepted }) => {
      check(UUID.test(ID) && typeof reserveCreation === 'function' && typeof recordAccepted === 'function');
      const name = `service-key-rotation-${ID}`;
      check(!creationAttempted, 'CREATION_UNCERTAIN'); await original(); await quota();
      const before = await snapshot();
      check(before.some(key => key.guid === pinned.oldKeyGuid && key.name === pinned.keyName && key.state === 'succeeded'), 'ORIGINAL_UNVERIFIED');
      check(!before.some(key => key.name === name || key.runId === ID), 'CREATION_UNCERTAIN');
      try { check(await reserveCreation() === true, 'CREATION_UNCERTAIN'); }
      catch { throw new ServiceKeyPreparationError('CREATION_UNCERTAIN'); }
      creationAttempted = true;
      let jobGuid, response;
      try {
        response = await request('/v3/service_credential_bindings', 'POST', { type: 'key', name,
          relationships: { service_instance: { data: { guid: pinned.serviceGuid } } }, metadata: { labels: { [LABEL]: ID, [ROLE]: 'replacement' } } });
        check(response.status === 202, 'CREATION_UNCERTAIN');
        const location = new URL(response.headers.get('location'), origin);
        check(location.origin === origin.origin && !location.search && !location.hash && !location.username && !location.password
          && /^\/v3\/jobs\/[a-f0-9-]{36}$/.test(location.pathname), 'CREATION_UNCERTAIN'); jobGuid = location.pathname.split('/').at(-1);
        check(UUID.test(jobGuid), 'CREATION_UNCERTAIN'); await recordAccepted(jobGuid);
        try { await response.body?.cancel(); } catch { /* Job identity is retained; cancellation is not fencing. */ }
      } catch { try { await response?.body?.cancel(); } catch {} throw new ServiceKeyPreparationError('CREATION_UNCERTAIN'); }
      const deadline = now().getTime() + waitSeconds * 1000;
      for (;;) {
        const job = await get(`/v3/jobs/${jobGuid}`); check(job.guid === jobGuid && Array.isArray(job.errors), 'CREATION_JOB_FAILED');
        check(job.state !== 'FAILED' && job.errors.length === 0, 'CREATION_JOB_FAILED');
        if (job.state === 'COMPLETE') break;
        check(['PROCESSING', 'POLLING'].includes(job.state) && now().getTime() < deadline, 'CREATION_UNCERTAIN'); await sleep(2000);
      }
      const keys = await snapshot(), created = keys.filter(key => key.name === name && key.runId === ID && key.role === 'replacement');
      check(created.length === 1 && created[0].guid !== pinned.oldKeyGuid && created[0].state === 'succeeded', 'REPLACEMENT_UNVERIFIED');
      const old = await material(pinned.oldKeyGuid), replacement = await material(created[0].guid);
      check(old.url === replacement.url && old.api === replacement.api && distinct(old.clientid, replacement.clientid) && distinct(old.clientsecret, replacement.clientsecret), 'REPLACEMENT_UNVERIFIED');
      check((await probeCredentials(old, { fetcher: providerFetch })).authenticated === true
        && (await probeCredentials(replacement, { fetcher: providerFetch })).authenticated === true, 'REPLACEMENT_UNVERIFIED');
      await snapshot(); await guard('GET', `/v3/jobs/${jobGuid}`);
      return { creationJobGuid: jobGuid, replacementKeyGuid: created[0].guid, proofReference: randomUUID() };
    }),
  });
}
