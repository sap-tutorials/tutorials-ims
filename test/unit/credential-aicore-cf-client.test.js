import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAiCoreCfClient } from '../../scripts/lib/credential-aicore-cf-client.mjs';
import { createAiCoreLifecycleAdapter } from '../../scripts/lib/credential-aicore-adapter.mjs';
import { createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const CF = 'https://api.cf.eu10-005.hana.ondemand.com', STAMP = '2026-11-30T12:00:00Z', NOW = new Date(STAMP);
function harness() {
  const scope = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), replacementKeyGuid: randomUUID() };
  const pins = { servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID() };
  const service = { guid: scope.serviceGuid, type: 'managed', created_at: STAMP, updated_at: STAMP, last_operation: { state: 'succeeded' },
    relationships: { space: { data: { guid: scope.spaceGuid } }, service_plan: { data: { guid: pins.servicePlanGuid } } }, metadata: { annotations: { private: 'fixture-not-for-receipts' } } };
  const plan = { guid: pins.servicePlanGuid, relationships: { service_offering: { data: { guid: pins.serviceOfferingGuid } } } };
  const offering = { guid: pins.serviceOfferingGuid, name: 'aicore', relationships: { service_broker: { data: { guid: pins.serviceBrokerGuid } } } };
  const keys = new Map(), materials = new Map(), jobs = new Map(), active = new Map();
  const key = guid => ({ guid, type: 'key', created_at: STAMP, updated_at: STAMP, last_operation: { state: 'succeeded' },
    relationships: { service_instance: { data: { guid: scope.serviceGuid } } }, metadata: { annotations: { private: 'fixture-not-for-receipts' } } });
  for (const role of ['old', 'replacement']) {
    const guid = scope[`${role}KeyGuid`]; keys.set(guid, key(guid)); active.set(role, true);
    materials.set(guid, { 'credential-type': 'binding-secret', clientid: `fixture-${role}-client`, clientsecret: `fixture-${role}-private`,
      url: 'https://fictional.authentication.eu10.hana.ondemand.com', serviceurls: { AI_API_URL: 'https://api.ai.fictional.ml.hana.ondemand.com' }, unwanted: 'fixture-unrelated-private' });
  }
  const h = { scope, pins, service, plan, offering, keys, key, materials, jobs, active };
  h.page = page => {
    const all = [...keys.values()], resources = structuredClone(all.slice((page - 1) * 200, page * 200));
    const path = `/v3/service_credential_bindings?${new URLSearchParams({ service_instance_guids: scope.serviceGuid, type: 'key', per_page: '200', page: String(page + 1), order_by: 'created_at' })}`;
    return { resources, pagination: { total_results: all.length, next: page * 200 < all.length ? { href: `${CF}${path}` } : null } };
  };
  h.fetcher = vi.fn(async (input, options) => {
    const url = new URL(input); expect(url.origin).toBe(CF); expect(options.headers.authorization).toBe('Bearer fixture-cf-private-token'); expect(options.redirect).toBe('manual');
    expect(options.signal).toBeInstanceOf(AbortSignal);
    if (url.pathname === `/v3/service_instances/${scope.serviceGuid}`) return Response.json(service);
    if (url.pathname === `/v3/service_plans/${pins.servicePlanGuid}`) return Response.json(plan);
    if (url.pathname === `/v3/service_offerings/${pins.serviceOfferingGuid}`) return Response.json(offering);
    if (url.pathname === '/v3/service_credential_bindings') {
      expect(url.searchParams.get('type')).toBe('key'); expect(url.searchParams.get('service_instance_guids')).toBe(scope.serviceGuid);
      return Response.json(h.page(Number(url.searchParams.get('page'))));
    }
    const guid = url.pathname.split('/')[3];
    if (url.pathname.startsWith('/v3/jobs/')) return jobs.has(guid) ? Response.json(jobs.get(guid)) : Response.json({}, { status: 404 });
    if (options.method === 'DELETE') {
      const jobGuid = randomUUID(); jobs.set(jobGuid, { guid: jobGuid, state: 'COMPLETE', errors: [] }); keys.delete(guid);
      active.set(guid === scope.oldKeyGuid ? 'old' : 'replacement', false);
      return new Response(null, { status: 202, headers: { location: `${CF}/v3/jobs/${jobGuid}` } });
    }
    if (url.pathname.endsWith('/details')) return materials.has(guid) ? Response.json({ credentials: materials.get(guid), unrelated: 'fixture-unrelated-private' }) : Response.json({}, { status: 404 });
    throw new Error('Unexpected native path');
  });
  h.options = { scope, cfApi: CF, pins, tokenProvider: vi.fn(async () => 'fixture-cf-private-token'), assertAccess: vi.fn(async () => true), verifyExternalWork: vi.fn(async () => true), fetcher: h.fetcher };
  h.client = createAiCoreCfClient(h.options);
  h.deleted = () => h.fetcher.mock.calls.filter(([, options]) => options.method === 'DELETE');
  h.adapter = () => {
    const manifest = JSON.parse(readFileSync('docs/developers/operations/examples/credential-composite.manifest.json', 'utf8'));
    manifest.provider = { id: 'provider', type: 'ai-core', environment: 'dev', resource: scope.serviceGuid };
    const references = { old: randomUUID(), replacement: randomUUID() }, runId = randomUUID(), retained = new Map();
    for (const role of ['old', 'replacement']) retained.set(references[role], { keyGuid: scope[`${role}KeyGuid`], serviceGuid: scope.serviceGuid, credentials: structuredClone(materials.get(scope[`${role}KeyGuid`])) });
    const readMaterial = async reference => {
      const value = retained.get(reference);
      return keys.has(value.keyGuid) ? h.client.readKeyMaterial(value.keyGuid) : structuredClone(value); // Mock approved transient recovery, never persisted.
    };
    const fetcher = async (url, options) => {
      if (url.endsWith('/oauth/token')) {
        const role = options.body.get('client_id') === 'fixture-old-client' ? 'old' : 'replacement';
        return active.get(role) ? Response.json({ access_token: 'fixture-api-private-token' }) : Response.json({ error: 'invalid_client' }, { status: 401 });
      }
      return Response.json({ resources: [] });
    };
    const adapterOptions = { manifest, runId, references, client: h.client, readMaterial, fetcher, assertAdmission: async () => true, now: () => NOW };
    const adapter = createAiCoreLifecycleAdapter(adapterOptions);
    const args = operation => ({ intent: { id: randomUUID(), challenge: randomUUID(), operation, targetId: 'provider' },
      context: { runId, manifestIdentity: manifestIdentity(manifest), expectedReference: ['provider-old', 'retire-old', 'old-rejected'].includes(operation) ? references.old : references.replacement,
        mayHaveExecuted: false, writeVersion: null, cutoverAt: null, retiredAt: ['old-rejected', 'provider-post-retire', 'cleanup'].includes(operation) ? NOW.toISOString() : null } });
    return { adapter, adapterOptions, args, manifest, references, runId };
  };
  return h;
}
describe('explicit asynchronous native AI Core CF client', () => {
  it('returns stable projected native scope and complete key inventory, with no ambient CLI/HTTP', async () => {
    const h = harness(), value = await h.client.readSnapshot();
    expect(value.keys).toHaveLength(2); expect(value.service.guid).toBe(h.scope.serviceGuid); expect(Object.isFrozen(h.client.scope)).toBe(true);
    expect(JSON.stringify(value)).not.toContain('fixture-not-for-receipts'); expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(h.fetcher).toHaveBeenCalledTimes(8); expect(h.options.assertAccess).toHaveBeenCalledTimes(24);
  });
  it.each(['fetcher', 'tokenProvider', 'assertAccess', 'verifyExternalWork'])('requires explicit %s', name => {
    const h = harness(); expect(() => createAiCoreCfClient({ ...h.options, [name]: undefined })).toThrow();
  });
  it.each(['http://api.cf.eu10-005.hana.ondemand.com', 'https://untrusted.example.test', `${CF}:444`, `${CF}/other`, `${CF}?debug=1`, 'https://user:private@api.cf.eu10-005.hana.ondemand.com'])('rejects unsafe API location %s before auth', cfApi => {
    const h = harness(); expect(() => createAiCoreCfClient({ ...h.options, cfApi })).toThrow(); expect(h.options.tokenProvider).not.toHaveBeenCalled();
  });
  it.each(['service', 'space', 'plan', 'offering', 'broker', 'name', 'unmanaged', 'pending'])('rejects %s drift in pinned native service chain', async kind => {
    const h = harness();
    if (kind === 'service') h.service.guid = randomUUID();
    if (kind === 'space') h.service.relationships.space.data.guid = randomUUID();
    if (kind === 'plan') h.service.relationships.service_plan.data.guid = randomUUID();
    if (kind === 'offering') h.plan.relationships.service_offering.data.guid = randomUUID();
    if (kind === 'broker') h.offering.relationships.service_broker.data.guid = randomUUID();
    if (kind === 'name') h.offering.name = 'other';
    if (kind === 'unmanaged') h.service.type = 'user-provided';
    if (kind === 'pending') h.service.last_operation.state = 'in progress';
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_CF_SCOPE_DRIFT' });
  });
  it('checks every pagination page twice without broadening service/type filters', async () => {
    const h = harness(); for (let i = 0; i < 199; i++) { const guid = randomUUID(); h.keys.set(guid, h.key(guid)); }
    expect((await h.client.readSnapshot()).keys).toHaveLength(201);
    expect(h.fetcher.mock.calls.filter(([url]) => url.pathname === '/v3/service_credential_bindings')).toHaveLength(4);
  });
  it.each(['foreign-next', 'widened-next', 'duplicates', 'foreign-key', 'app-binding', 'incomplete', 'drift', 'date'])('rejects %s inventory instead of claiming absence/completeness', async kind => {
    const h = harness(), page = h.page; let reads = 0;
    h.page = number => {
      const value = page(number); reads++;
      if (kind === 'foreign-next' || kind === 'widened-next') { value.pagination.total_results = 201; value.pagination.next = { href: kind === 'foreign-next' ? 'https://untrusted.example.test/v3/service_credential_bindings' : `${CF}/v3/service_credential_bindings?page=2&type=app` }; }
      if (kind === 'duplicates') { value.resources[1] = value.resources[0]; }
      if (kind === 'foreign-key') value.resources[0].relationships.service_instance.data.guid = randomUUID();
      if (kind === 'app-binding') value.resources[0].type = 'app';
      if (kind === 'incomplete') { value.pagination.total_results = 3; value.pagination.next = null; }
      if (kind === 'drift' && reads === 2) { value.resources.pop(); value.pagination.total_results--; }
      if (kind === 'date') value.resources[0].created_at = '2026-02-31T12:00:00Z';
      return value;
    };
    await expect(h.client.readSnapshot()).rejects.toThrow(); expect(h.deleted()).toHaveLength(0);
  });
  it.each([401, 403, 404, 302, 500])('never maps HTTP %s to key absence or follows redirects', async status => {
    const h = harness(); h.fetcher.mockResolvedValue(Response.json({ private: 'fixture-cf-private-token' }, { status, headers: { location: 'https://untrusted.example.test' } }));
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_CF_REQUEST_FAILED' }); expect(h.fetcher).toHaveBeenCalledTimes(1);
  });
  it('returns details only for exact owned native keys and excludes unrelated credential fields', async () => {
    const h = harness(), value = await h.client.readKeyMaterial(h.scope.oldKeyGuid);
    expect(value).toMatchObject({ keyGuid: h.scope.oldKeyGuid, serviceGuid: h.scope.serviceGuid, credentials: { clientsecret: 'fixture-old-private' } });
    expect(value.credentials.unwanted).toBeUndefined(); expect(value.unrelated).toBeUndefined();
    const count = h.fetcher.mock.calls.length; await expect(h.client.readKeyMaterial(randomUUID())).rejects.toThrow(); expect(h.fetcher).toHaveBeenCalledTimes(count);
  });
  it('blocks disappearing/changing key material during details reads', async () => {
    const h = harness(), fetcher = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => { const response = await fetcher(url, options); if (url.pathname.endsWith('/details')) h.keys.delete(h.scope.oldKeyGuid); return response; });
    await expect(h.client.readKeyMaterial(h.scope.oldKeyGuid)).rejects.toMatchObject({ code: 'AICORE_CF_SCOPE_DRIFT' });
  });
  it('accepts only exact managed deletion jobs and requires terminal/external quiescence', async () => {
    const h = harness(); await h.client.deleteKey(h.scope.oldKeyGuid); expect(h.deleted()).toHaveLength(1);
    const job = [...h.jobs.values()][0]; job.state = 'POLLING'; expect(await h.client.isWorkQuiescent()).toBe(false);
    job.state = 'PROCESSING'; expect(await h.client.isWorkQuiescent()).toBe(false);
    job.state = 'FAILED'; expect(await h.client.isWorkQuiescent()).toBe(false);
    job.state = 'COMPLETE'; h.options.verifyExternalWork.mockResolvedValue(false); expect(await h.client.isWorkQuiescent()).toBe(false);
    h.options.verifyExternalWork.mockResolvedValue(true); expect(await h.client.isWorkQuiescent()).toBe(true);
    expect(h.options.verifyExternalWork.mock.calls.at(-1)[0].jobs).toEqual([{ keyGuid: h.scope.oldKeyGuid, jobGuid: job.guid }]);
    await expect(h.client.deleteKey(h.scope.oldKeyGuid)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' }); expect(h.deleted()).toHaveLength(1);
  });
  it.each(['lost-reply', 'foreign-job', 'missing-job', 'synchronous-reply', 'admission-after'])('latches %s deletion uncertainty without retry/reset', async kind => {
    const h = harness(), fetcher = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => {
      if (options.method !== 'DELETE') return fetcher(url, options);
      if (kind === 'lost-reply') throw new Error('fixture-cf-private-token');
      if (kind === 'admission-after') { const response = await fetcher(url, options); h.options.assertAccess.mockResolvedValue(false); return response; }
      return new Response(null, { status: kind === 'synchronous-reply' ? 204 : 202,
        headers: kind === 'missing-job' ? {} : { location: `https://untrusted.example.test/v3/jobs/${randomUUID()}` } });
    });
    await expect(h.client.deleteKey(h.scope.oldKeyGuid)).rejects.toThrow(); expect(await h.client.isWorkQuiescent()).toBe(false);
    await expect(h.client.deleteKey(h.scope.oldKeyGuid)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    expect(h.deleted()).toHaveLength(1); expect(h.client.reset).toBeUndefined();
  });
  it('counts a delayed deletion as local work and detects new activity during the external witness', async () => {
    const h = harness(), fetcher = h.fetcher.getMockImplementation(); let resolve, started;
    const began = new Promise(done => { started = done; });
    h.fetcher.mockImplementation(async (url, options) => options.method !== 'DELETE' ? fetcher(url, options) : new Promise(done => { resolve = async () => done(await fetcher(url, options)); started(); }));
    const pending = h.client.deleteKey(h.scope.oldKeyGuid); await began; expect(await h.client.isWorkQuiescent()).toBe(false);
    await resolve(); await pending;
    h.options.verifyExternalWork.mockImplementation(async () => { await h.client.readSnapshot(); return true; });
    expect(await h.client.isWorkQuiescent()).toBe(false);
  });
  it('rechecks the uncertainty fence after delayed admission, before a different key can dispatch', async () => {
    const h = harness(), fetcher = h.fetcher.getMockImplementation(); let release, started, waiting = false;
    const began = new Promise(done => { started = done; });
    h.options.assertAccess.mockImplementation(async ({ method, path }) => {
      if (method === 'DELETE' && path.endsWith(h.scope.replacementKeyGuid) && !waiting) { waiting = true; await new Promise(done => { release = done; started(); }); }
      return true;
    });
    h.fetcher.mockImplementation(async (url, options) => { if (options.method === 'DELETE') throw new Error('lost reply'); return fetcher(url, options); });
    const second = h.client.deleteKey(h.scope.replacementKeyGuid); await began;
    await expect(h.client.deleteKey(h.scope.oldKeyGuid)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    release(); await expect(second).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    expect(h.deleted()).toHaveLength(1); expect(await h.client.isWorkQuiescent()).toBe(false);
  });
  it('keeps a delayed witness exclusive and does not certify an unreadable or mismatched job', async () => {
    const h = harness(); let resolve, started;
    const began = new Promise(done => { started = done; });
    h.options.verifyExternalWork.mockImplementation(() => new Promise(done => { resolve = done; started(); }));
    const witness = h.client.isWorkQuiescent(); await began;
    expect(await h.client.isWorkQuiescent()).toBe(false); resolve(true); expect(await witness).toBe(true);
    h.options.verifyExternalWork.mockResolvedValue(true); await h.client.deleteKey(h.scope.oldKeyGuid);
    const job = [...h.jobs.values()][0]; job.guid = randomUUID();
    await expect(h.client.isWorkQuiescent()).rejects.toMatchObject({ code: 'AICORE_CF_INVALID_RESPONSE' });
    h.jobs.clear(); await expect(h.client.isWorkQuiescent()).rejects.toMatchObject({ code: 'AICORE_CF_REQUEST_FAILED' });
  });
  it('bounds streamed native responses and never includes an oversized body in errors', async () => {
    const h = harness(); h.fetcher.mockResolvedValue(Response.json({ private: 'fixture-cf-private-token', padding: 'x'.repeat(1024 * 1024) }));
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_CF_INVALID_RESPONSE' });
  });
  it('requires external work verification even in a newly constructed client with no remembered jobs', async () => {
    const h = harness(); h.options.verifyExternalWork.mockResolvedValue(false);
    expect(await h.client.isWorkQuiescent()).toBe(false); expect(h.options.verifyExternalWork).toHaveBeenCalledExactlyOnceWith({ cfApi: CF, scope: h.scope, pins: h.pins, jobs: [] });
  });
  it('sanitizes errors and rejects unsafe debug/TLS runtime before reading tokens', async () => {
    const h = harness(); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_CF_UNSAFE_RUNTIME' }); expect(h.options.tokenProvider).not.toHaveBeenCalled();
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1'); h.options.tokenProvider.mockRejectedValue(new Error('fixture-cf-private-token'));
    try { await h.client.readSnapshot(); } catch (error) { expect(error.message).not.toContain('fixture-cf-private-token'); expect(error.cause).toBeUndefined(); }
  });
  it('rejects missing authority and malformed bearer tokens before HTTP', async () => {
    const h = harness(); h.options.assertAccess.mockResolvedValue(false);
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_ADMISSION_LOST' }); expect(h.fetcher).not.toHaveBeenCalled();
    h.options.assertAccess.mockResolvedValue(true); h.options.tokenProvider.mockResolvedValue('private\nheader');
    await expect(h.client.readSnapshot()).rejects.toMatchObject({ code: 'AICORE_CF_AUTH_UNAVAILABLE' }); expect(h.fetcher).not.toHaveBeenCalled();
  });
  it('keeps 202/job completion separate from lifecycle authentication/rejection and core receipts', async () => {
    const h = harness(), { adapter, args, manifest, references, runId } = h.adapter();
    const state = createCoordinatedRun(manifest, runId, references, NOW), observation = { version: 1, observedAt: NOW.toISOString(), provider: manifest.provider,
      destinations: manifest.destinations, consumers: manifest.consumers, tracking: manifest.tracking, gaps: [] }, saved = [];
    await executeCoordinatedStep({ state, manifest, observation, operation: 'provider-new', targetId: 'provider', adapter, save: value => saved.push(value), assertOwnership: async () => true, now: () => NOW });
    expect(state.receipts).toHaveLength(1); expect(JSON.stringify(saved)).not.toMatch(/fixture-(cf|old|replacement|api)-(private|client)/);
    const { intent, context } = args('retire-old'); expect(await adapter.reconcile(intent, context)).toEqual({ state: 'not-applied' });
    const receipt = await adapter.execute(intent, context); expect(receipt.verified).toBe(true); expect(h.deleted()).toHaveLength(1);
    const cleanup = args('cleanup'); [...h.jobs.values()][0].state = 'POLLING';
    await expect(adapter.reconcile(cleanup.intent, cleanup.context)).rejects.toMatchObject({ code: 'AICORE_WORK_UNSETTLED' });
    [...h.jobs.values()][0].state = 'COMPLETE'; expect((await adapter.reconcile(cleanup.intent, cleanup.context)).state).toBe('applied');
  });
  it('settles lost native deletion without retry but keeps cleanup fenced until reviewed restart/external recovery', async () => {
    const h = harness(), { adapter, adapterOptions, args } = h.adapter(), original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => { const result = await original(url, options); if (options.method === 'DELETE') throw new Error('reply lost'); return result; });
    const { intent, context } = args('retire-old'); expect(await adapter.reconcile(intent, context)).toEqual({ state: 'not-applied' });
    await expect(adapter.execute(intent, context)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    context.mayHaveExecuted = true; intent.challenge = randomUUID();
    expect((await adapter.reconcile(intent, context)).state).toBe('applied'); expect(h.deleted()).toHaveLength(1);
    const cleanup = args('cleanup'); await expect(adapter.reconcile(cleanup.intent, cleanup.context)).rejects.toMatchObject({ code: 'AICORE_WORK_UNSETTLED' });
    // Fake same-run recovery with unchanged references/native map and retained
    // transient material; no durable/live recovery authority is represented.
    h.client = createAiCoreCfClient(h.options); const resumed = createAiCoreLifecycleAdapter({ ...adapterOptions, client: h.client });
    h.options.verifyExternalWork.mockResolvedValue(false);
    await expect(resumed.reconcile(cleanup.intent, cleanup.context)).rejects.toMatchObject({ code: 'AICORE_WORK_UNSETTLED' });
    h.options.verifyExternalWork.mockResolvedValue(true);
    expect((await resumed.reconcile(cleanup.intent, cleanup.context)).state).toBe('applied'); expect(h.deleted()).toHaveLength(1);
  });
});
