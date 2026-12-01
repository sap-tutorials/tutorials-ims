import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAiCoreMaterialSession } from '../../scripts/lib/credential-aicore-material-session.mjs';
import { createAiCoreLifecycleAdapter } from '../../scripts/lib/credential-aicore-adapter.mjs';
import { CoordinationError, createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const sessions = new Set(), NOW = new Date('2026-11-30T12:00:00.000Z');
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { for (const session of sessions) session.close(); sessions.clear(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });
function harness() {
  const manifest = JSON.parse(readFileSync('docs/developers/operations/examples/credential-composite.manifest.json', 'utf8'));
  const native = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), replacementKeyGuid: randomUUID() };
  manifest.provider = { id: 'provider', type: 'ai-core', environment: 'dev', resource: native.serviceGuid };
  const runId = randomUUID(), state = createCoordinatedRun(manifest, runId, { old: randomUUID(), replacement: randomUUID() }, NOW);
  const scope = { runId, manifestIdentity: state.manifestIdentity, cfApi: 'https://api.cf.eu10-005.hana.ondemand.com', native,
    pins: { servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID() }, references: state.references };
  const identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 }, records = new Map(), active = new Map();
  for (const role of ['old', 'replacement']) {
    const keyGuid = native[`${role}KeyGuid`]; active.set(role, true); records.set(keyGuid, { keyGuid, serviceGuid: native.serviceGuid, credentials: {
      'credential-type': 'binding-secret', clientid: `fixture-${role}-client`, clientsecret: `fixture-${role}-private`, url: 'https://fictional.authentication.eu10.hana.ondemand.com',
      serviceurls: { AI_API_URL: 'https://api.ai.fictional.ml.hana.ondemand.com' }, unwanted: 'fixture-unrelated-private' } });
  }
  const journalState = { version: 1, scope, attempts: [] }, journal = { scope, read: vi.fn(async () => structuredClone(journalState)) };
  const client = { scope: native, source: { cfApi: scope.cfApi, pins: scope.pins },
    readSnapshot: vi.fn(async () => ({ service: { guid: native.serviceGuid, type: 'managed', relationships: { space: { data: { guid: native.spaceGuid } } } },
      keys: [...records.keys()].map(guid => ({ guid, type: 'key', last_operation: { state: 'succeeded' }, relationships: { service_instance: { data: { guid: native.serviceGuid } } } })) })),
    readKeyMaterial: vi.fn(async key => { if (!records.has(key)) throw new CoordinationError('AICORE_MATERIAL_UNAVAILABLE'); return structuredClone(records.get(key)); }),
    deleteKey: vi.fn(async key => { records.delete(key); active.set(key === native.oldKeyGuid ? 'old' : 'replacement', false); }), isWorkQuiescent: vi.fn(async () => true) };
  const fetcher = vi.fn(async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      const role = options.body.get('client_id') === 'fixture-old-client' ? 'old' : 'replacement';
      return active.get(role) ? Response.json({ access_token: `fixture-${role}-token` }) : Response.json({ error: 'invalid_client' }, { status: 401 });
    }
    expect(url).toBe('https://api.ai.fictional.ml.hana.ondemand.com/v2/admin/resourceGroups'); return Response.json({ resources: [] });
  });
  const h = { manifest, state, scope, identity, records, active, journalState, journal, client, fetcher, clock: NOW, assertAdmission: vi.fn(async () => true) };
  h.options = { manifest, journal, client, identity, assertAdmission: h.assertAdmission, fetcher, retentionSeconds: 3600, now: () => h.clock };
  h.create = options => { const value = createAiCoreMaterialSession({ ...h.options, ...options }); sessions.add(value); return value; };
  h.session = h.create(); h.args = operation => ({ intent: { id: randomUUID(), challenge: randomUUID(), operation, targetId: 'provider' },
    context: { runId, manifestIdentity: state.manifestIdentity, expectedReference: ['provider-old', 'retire-old', 'old-rejected'].includes(operation) ? state.references.old : state.references.replacement,
      mayHaveExecuted: false, writeVersion: null, cutoverAt: null, retiredAt: ['old-rejected', 'provider-post-retire', 'cleanup'].includes(operation) ? NOW.toISOString() : null } });
  h.adapter = () => createAiCoreLifecycleAdapter({ manifest, runId, references: state.references, client, readMaterial: h.session.readMaterial, assertAdmission: async () => true, fetcher, now: () => h.clock });
  return h;
}
describe('bounded in-memory prepared AI Core material custody', () => {
  it('warms exact native references once with authentication and returns metadata-only status', async () => {
    const h = harness(), value = await h.session.warmUp(); expect(value).toMatchObject({ phase: 'ready', busy: false, retainedReferences: 2, operationalReady: false });
    expect(h.client.readKeyMaterial.mock.calls.map(([key]) => key)).toEqual([h.scope.native.oldKeyGuid, h.scope.native.replacementKeyGuid]);
    expect(h.fetcher).toHaveBeenCalledTimes(4); expect(JSON.stringify(value)).not.toMatch(/fixture-(old|replacement)-(client|private|token)/);
    expect(JSON.stringify(h.session)).toBe('{}'); await h.session.warmUp(); expect(h.client.readKeyMaterial).toHaveBeenCalledTimes(2);
    expect(h.assertAdmission.mock.calls[0][0]).toMatchObject({ identity: h.identity, scope: h.scope, action: 'warm' }); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each(['journal', 'client', 'identity', 'assertAdmission', 'fetcher', 'retentionSeconds'])('requires explicit %s', name => {
    const h = harness(); expect(() => h.create({ [name]: undefined })).toThrow(); expect(h.client.readKeyMaterial).not.toHaveBeenCalled();
  });
  it('rejects out-of-bound retention instead of extending material lifetime', () => {
    const h = harness(); for (const value of [0, 59, 21601, Infinity]) expect(() => h.create({ retentionSeconds: value })).toThrow();
  });
  it('returns defensive private copies and no unrelated credential fields', async () => {
    const h = harness(); await h.session.warmUp(); const value = await h.session.readMaterial(h.state.references.old);
    expect(value.credentials.clientsecret).toBe('fixture-old-private'); expect(value.credentials.unwanted).toBeUndefined(); value.credentials.clientsecret = 'changed';
    expect((await h.session.readMaterial(h.state.references.old)).credentials.clientsecret).toBe('fixture-old-private');
    expect(h.session.export).toBeUndefined(); expect(h.session.import).toBeUndefined(); expect(h.session.reset).toBeUndefined();
  });
  it('denies unknown references and cross-run expected mapping before admission/material access', async () => {
    const h = harness(); await h.session.warmUp(); h.assertAdmission.mockClear();
    await expect(h.session.readMaterial(randomUUID())).rejects.toMatchObject({ code: 'AICORE_SCOPE_MISMATCH' });
    await expect(h.session.readMaterial(h.state.references.old, { runId: randomUUID(), manifestIdentity: h.state.manifestIdentity,
      keyGuid: h.scope.native.oldKeyGuid, serviceGuid: h.scope.native.serviceGuid, role: 'old' })).rejects.toMatchObject({ code: 'AICORE_SCOPE_MISMATCH' });
    expect(h.assertAdmission).not.toHaveBeenCalled(); expect(h.session.status().retainedReferences).toBe(2);
  });
  it.each(['key', 'binding-kind', 'shared-client', 'shared-secret', 'oversized'])('rejects %s material without partial warm-up', async bad => {
    const h = harness(), old = h.records.get(h.scope.native.oldKeyGuid), replacement = h.records.get(h.scope.native.replacementKeyGuid);
    if (bad === 'key') replacement.keyGuid = randomUUID();
    if (bad === 'binding-kind') replacement.credentials['credential-type'] = 'instance-secret';
    if (bad === 'shared-client') replacement.credentials.clientid = old.credentials.clientid;
    if (bad === 'shared-secret') replacement.credentials.clientsecret = old.credentials.clientsecret;
    if (bad === 'oversized') replacement.credentials.clientsecret = 'x'.repeat(65536);
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_UNAVAILABLE' }); expect(h.session.status()).toMatchObject({ phase: 'cold', retainedReferences: 0 });
    await expect(h.session.readMaterial(h.state.references.old)).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_UNAVAILABLE' });
  });
  it('preserves a cold session on source/auth failure and never grants material from one passing key', async () => {
    const h = harness(); h.active.set('replacement', false);
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_AUTH_UNVERIFIED' }); expect(h.session.status().retainedReferences).toBe(0);
    h.active.set('replacement', true); h.client.readKeyMaterial.mockRejectedValueOnce(new Error('fixture-old-private'));
    try { await h.session.warmUp(); } catch (error) { expect(error.message).not.toContain('fixture-old-private'); expect(error.cause).toBeUndefined(); }
    expect(h.session.status().retainedReferences).toBe(0); await h.session.warmUp(); expect(h.session.status().phase).toBe('ready');
  });
  it('refuses fresh warm-up after deletion reservation while keeping an already-warmed original', async () => {
    const h = harness(); await h.session.warmUp(); h.journalState.attempts.push({ intentId: randomUUID(), operation: 'retire-old', keyGuid: h.scope.native.oldKeyGuid, startedAt: NOW.toISOString(), jobGuid: null });
    await expect(h.create().warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_UNAVAILABLE' });
    expect((await h.session.readMaterial(h.state.references.old)).credentials.clientsecret).toBe('fixture-old-private');
  });
  it('fences source/journal drift during warm-up rather than committing inconsistent identity', async () => {
    const h = harness(), read = h.client.readSnapshot.getMockImplementation(); let count = 0;
    h.client.readSnapshot.mockImplementation(async () => { const result = await read(); if (++count === 2) result.keys.pop(); return result; });
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_CONFLICT' }); expect(h.session.status()).toMatchObject({ phase: 'fenced', retainedReferences: 0 });
  });
  it('requires the actual native transport API origin/pins rather than matching UUID labels alone', async () => {
    const h = harness(); h.client.source.cfApi = 'https://api.cf.us10.hana.ondemand.com';
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_CONFLICT' }); expect(h.client.readKeyMaterial).not.toHaveBeenCalled();
  });
  it('fences changed journal scope after warming without returning retained values', async () => {
    const h = harness(); await h.session.warmUp(); const reference = h.state.references.old; h.journal.scope.references.old = randomUUID();
    await expect(h.session.readMaterial(reference)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_SCOPE_MISMATCH' });
    expect(h.session.status()).toMatchObject({ phase: 'fenced', retainedReferences: 0 });
  });
  it('denies admission loss without dropping the original copy or adopting a new actor', async () => {
    const h = harness(); await h.session.warmUp(); h.assertAdmission.mockResolvedValue(false);
    await expect(h.session.readMaterial(h.state.references.old)).rejects.toMatchObject({ code: 'AICORE_ADMISSION_LOST' });
    expect(h.session.status().retainedReferences).toBe(2); h.identity.leaseEpoch = 2; h.assertAdmission.mockResolvedValue(true);
    await h.session.readMaterial(h.state.references.old); expect(h.assertAdmission.mock.calls.at(-1)[0].identity.leaseEpoch).toBe(1);
  });
  it('expires idle buffers on a bounded timer and refuses renewal/re-warm', async () => {
    vi.useFakeTimers(); const h = harness(); await h.session.warmUp(); vi.advanceTimersByTime(3600000);
    expect(h.session.status()).toMatchObject({ phase: 'expired', retainedReferences: 0 });
    await expect(h.session.readMaterial(h.state.references.old)).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_EXPIRED' });
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_EXPIRED' });
  });
  it('does not send the API request when expiry occurs during token authentication', async () => {
    vi.useFakeTimers(); const h = harness(); let resolve, started; const began = new Promise(done => { started = done; });
    h.fetcher.mockImplementationOnce(() => new Promise(done => { resolve = done; started(); }));
    const warming = h.session.warmUp(); await began; vi.advanceTimersByTime(3600000);
    resolve(Response.json({ access_token: 'fixture-old-token' }));
    await expect(warming).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_EXPIRED' });
    expect(h.fetcher).toHaveBeenCalledTimes(1); expect(h.session.status()).toMatchObject({ phase: 'expired', retainedReferences: 0, busy: false });
  });
  it('expires by wall-clock checks and fences clock rollback instead of extending retention', async () => {
    const h = harness(); await h.session.warmUp(); h.clock = new Date(NOW.getTime() + 3600000);
    await expect(h.session.readMaterial(h.state.references.old)).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_EXPIRED' }); expect(h.session.status().retainedReferences).toBe(0);
    const second = harness(); await second.session.warmUp(); second.clock = new Date(NOW.getTime() - 1);
    await expect(second.session.readMaterial(second.state.references.old)).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_CONFLICT' }); expect(second.session.status().retainedReferences).toBe(0);
  });
  it('tracks late warm-up after close and never repopulates the closed cache', async () => {
    const h = harness(); let resolve, started; const began = new Promise(done => { started = done; });
    h.client.readKeyMaterial.mockImplementationOnce(() => new Promise(done => { resolve = done; started(); }));
    const warming = h.session.warmUp(); await began; await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_BUSY' });
    expect(h.session.close()).toMatchObject({ phase: 'closed', busy: true, retainedReferences: 0 }); resolve(structuredClone(h.records.get(h.scope.native.oldKeyGuid)));
    await expect(warming).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_CLOSED' }); expect(h.session.status()).toMatchObject({ phase: 'closed', busy: false, retainedReferences: 0 });
  });
  it('does not return a private clone when close occurs during the final read admission check', async () => {
    const h = harness(); await h.session.warmUp(); let count = 0, resolve, started; const began = new Promise(done => { started = done; });
    h.assertAdmission.mockImplementation(async () => { if (++count === 2) return new Promise(done => { resolve = done; started(); }); return true; });
    const reading = h.session.readMaterial(h.state.references.old); await began; expect(h.session.close()).toMatchObject({ phase: 'closed', busy: true, pendingReads: 1 });
    resolve(true); await expect(reading).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_CLOSED' }); expect(h.session.status()).toMatchObject({ busy: false, pendingReads: 0 });
  });
  it('rejects debug/TLS-unsafe reads before native credential access', async () => {
    const h = harness(); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    await expect(h.session.warmUp()).rejects.toMatchObject({ code: 'AICORE_CF_UNSAFE_RUNTIME' }); expect(h.client.readKeyMaterial).not.toHaveBeenCalled();
  });
  it('supports actual cached old-client rejection through the lifecycle adapter but blocks a new session after deletion', async () => {
    const h = harness(); await h.session.warmUp(); const adapter = h.adapter(), { intent, context } = h.args('retire-old');
    expect(await adapter.reconcile(intent, context)).toEqual({ state: 'not-applied' }); expect((await adapter.execute(intent, context)).verified).toBe(true);
    const rejection = h.args('old-rejected'); expect((await adapter.reconcile(rejection.intent, rejection.context)).state).toBe('applied');
    await expect(h.create().warmUp()).rejects.toMatchObject({ code: 'AICORE_MATERIAL_UNAVAILABLE' }); expect(h.active.get('replacement')).toBe(true);
  });
  it('preserves core provider gates and secret-free receipts with the retained material reader', async () => {
    const h = harness(), observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations,
      consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] }, saved = [];
    const run = operation => executeCoordinatedStep({ state: h.state, manifest: h.manifest, observation, operation, targetId: 'provider', adapter: h.adapter(),
      save: value => saved.push(structuredClone(value)), assertOwnership: async () => true, now: () => h.clock });
    await expect(run('provider-old')).rejects.toMatchObject({ code: 'AICORE_MATERIAL_SESSION_UNAVAILABLE' }); await h.session.warmUp(); await run('provider-old');
    expect(h.state.pending).toBeNull(); expect(h.state.receipts).toHaveLength(1); expect(JSON.stringify(saved)).not.toMatch(/fixture-(old|replacement)-(private|client|token)/);
    await expect(run('retire-old')).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' }); expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
});
