import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAiCoreLifecycleAdapter } from '../../scripts/lib/credential-aicore-adapter.mjs';
import { createCoordinatedRun, executeCoordinatedStep, requiredEvidence, markCutoverVerified } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => vi.restoreAllMocks());
const NOW = new Date('2026-11-30T12:00:00.000Z');
function harness() {
  const manifest = JSON.parse(readFileSync('docs/developers/operations/examples/credential-composite.manifest.json', 'utf8'));
  const runId = randomUUID(), references = { old: randomUUID(), replacement: randomUUID() };
  const scope = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), replacementKeyGuid: randomUUID() };
  manifest.provider = { id: 'provider', type: 'ai-core', environment: 'dev', resource: scope.serviceGuid };
  const observation = { version: 1, observedAt: NOW.toISOString(), provider: manifest.provider,
    destinations: manifest.destinations, consumers: manifest.consumers, tracking: manifest.tracking, gaps: [] };
  const state = createCoordinatedRun(manifest, runId, references, NOW), keys = new Map(), active = new Map();
  const materials = new Map();
  for (const role of ['old', 'replacement']) {
    const keyGuid = scope[`${role}KeyGuid`];
    keys.set(keyGuid, { guid: keyGuid, type: 'key', relationships: { service_instance: { data: { guid: scope.serviceGuid } } }, last_operation: { state: 'succeeded' } });
    active.set(role, true);
    materials.set(references[role], { keyGuid, serviceGuid: scope.serviceGuid, credentials: {
      'credential-type': 'binding-secret', clientid: `fixture-${role}-client`, clientsecret: `fixture-${role}-private`,
      url: 'https://fictional.authentication.eu10.hana.ondemand.com', serviceurls: { AI_API_URL: 'https://api.ai.fictional.ml.hana.ondemand.com' },
    } });
  }
  const client = { scope, readSnapshot: vi.fn(async () => ({ service: { guid: scope.serviceGuid, type: 'managed', relationships: { space: { data: { guid: scope.spaceGuid } } } }, keys: structuredClone([...keys.values()]) })),
    deleteKey: vi.fn(async guid => { keys.delete(guid); active.set(guid === scope.oldKeyGuid ? 'old' : 'replacement', false); }), isWorkQuiescent: vi.fn(async () => true) };
  const fetcher = vi.fn(async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      expect(options.redirect).toBe('manual'); expect(options.body.get('grant_type')).toBe('client_credentials');
      const role = options.body.get('client_id') === 'fixture-old-client' ? 'old' : 'replacement';
      expect(options.body.get('client_secret')).toBe(`fixture-${role}-private`);
      return active.get(role) ? Response.json({ access_token: `fixture-${role}-token` }) : Response.json({ error: 'invalid_client' }, { status: 401 });
    }
    expect(url).toBe('https://api.ai.fictional.ml.hana.ondemand.com/v2/admin/resourceGroups');
    expect(options.headers.authorization).toMatch(/^Bearer fixture-(old|replacement)-token$/);
    return Response.json({ resources: [] });
  });
  const readMaterial = vi.fn(async ref => structuredClone(materials.get(ref))), assertAdmission = vi.fn(async () => true);
  const options = { manifest, runId, references, client, readMaterial, assertAdmission, fetcher, now: () => new Date(NOW) };
  const h = { manifest, observation, state, keys, active, materials, client, fetcher, readMaterial, assertAdmission, options, saved: [] };
  h.adapter = createAiCoreLifecycleAdapter(options);
  h.args = (operation = 'provider-new') => ({ intent: { id: randomUUID(), challenge: randomUUID(), operation, targetId: 'provider' },
    context: { runId, manifestIdentity: state.manifestIdentity, expectedReference: ['provider-old', 'retire-old', 'old-rejected'].includes(operation) ? references.old : references.replacement,
      cutoverAt: null, retiredAt: ['provider-post-retire', 'old-rejected', 'cleanup'].includes(operation) ? NOW.toISOString() : null, mayHaveExecuted: false, writeVersion: null } });
  h.run = (operation, extra = {}) => executeCoordinatedStep({ state, manifest, observation, operation, targetId: 'provider', adapter: h.adapter,
    save: value => h.saved.push(structuredClone(value)), assertOwnership: async () => true, now: () => new Date(NOW), ...extra });
  h.prove = stage => {
    for (const { operation, targetId } of requiredEvidence(manifest, stage)) {
      state.receipts = state.receipts.filter(r => r.operation !== operation || r.targetId !== targetId);
      state.receipts.push({ runId, manifestIdentity: state.manifestIdentity, operation, targetId, intentId: randomUUID(), challenge: randomUUID(),
        reference: operation.endsWith('-old') || operation === 'old-rejected' ? references.old : references.replacement,
        verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true });
    }
  };
  h.ready = () => { h.prove('cutover'); markCutoverVerified(state, manifest, { observation, now: NOW }); state.cutoverAt = new Date(NOW.getTime() - 1800000).toISOString(); state.createdAt = state.cutoverAt; };
  h.approval = () => ({ runId, manifestIdentity: state.manifestIdentity, reference: randomUUID(), approvedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 300000).toISOString() });
  return h;
}
describe('explicit prepared AI Core lifecycle adapter', () => {
  it('produces fresh metadata-only provider receipts through the coordinator and never uses ambient HTTP/CLI', async () => {
    const h = harness(); await h.run('provider-old'); await h.run('provider-new');
    expect(h.state.receipts).toHaveLength(2); expect(h.state.pending).toBeNull(); expect(h.client.deleteKey).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled(); expect(h.fetcher).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(h.saved)).not.toMatch(/fixture-(old|replacement)-(client|private|token)/);
    expect(h.assertAdmission.mock.calls[0][0]).toMatchObject({ runId: h.state.runId, serviceGuid: h.client.scope.serviceGuid, operation: 'provider-old' });
  });
  it.each(['fetcher', 'readMaterial', 'assertAdmission', 'client'])('requires explicit %s instead of discovering live access', name => {
    const h = harness(); expect(() => createAiCoreLifecycleAdapter({ ...h.options, [name]: undefined })).toThrow();
  });
  it.each(['service', 'space', 'key-kind', 'key-service', 'duplicates', 'pending-key'])('rejects %s native identity/state mismatch', async kind => {
    const h = harness(), initial = await h.client.readSnapshot();
    if (kind === 'service') initial.service.guid = randomUUID();
    if (kind === 'space') initial.service.relationships.space.data.guid = randomUUID();
    if (kind === 'key-kind') initial.keys[0].type = 'app';
    if (kind === 'key-service') initial.keys[0].relationships.service_instance.data.guid = randomUUID();
    if (kind === 'duplicates') initial.keys.push(initial.keys[0]);
    if (kind === 'pending-key') initial.keys[1].last_operation.state = 'in progress';
    h.client.readSnapshot.mockResolvedValue(initial);
    await expect(h.run('provider-new')).rejects.toMatchObject({ code: 'AICORE_SCOPE_MISMATCH' }); expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it.each(['reference', 'binding-kind', 'shared-client', 'shared-secret', 'foreign-host', 'missing-old'])('rejects %s material without logging it', async kind => {
    const h = harness(), old = h.materials.get(h.options.references.old), replacement = h.materials.get(h.options.references.replacement);
    if (kind === 'reference') replacement.keyGuid = randomUUID();
    if (kind === 'binding-kind') replacement.credentials['credential-type'] = 'instance-secret';
    if (kind === 'shared-client') replacement.credentials.clientid = old.credentials.clientid;
    if (kind === 'shared-secret') replacement.credentials.clientsecret = old.credentials.clientsecret;
    if (kind === 'foreign-host') replacement.credentials.url = 'https://untrusted.example.test';
    if (kind === 'missing-old') h.materials.delete(h.options.references.old);
    await expect(h.run('provider-new')).rejects.toMatchObject({ code: 'AICORE_MATERIAL_UNAVAILABLE' });
    expect(JSON.stringify(h.saved)).not.toContain('private'); expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it('blocks retirement until complete evidence, elapsed overlap and separate approval exist', async () => {
    const h = harness(); await expect(h.run('retire-old')).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' });
    h.ready(); await expect(h.run('retire-old')).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' });
    h.state.receipts = h.state.receipts.filter(r => r.targetId !== 'runtime/instance-1');
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' });
    expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it('deletes only the prepared old UUID, proves rejection and keeps the replacement usable', async () => {
    const h = harness(); h.ready(); await h.run('retire-old', { approval: h.approval() });
    expect(h.client.deleteKey).toHaveBeenCalledExactlyOnceWith(h.client.scope.oldKeyGuid);
    expect(h.state.retiredAt).toBe(NOW.toISOString()); await h.run('old-rejected'); await h.run('provider-post-retire');
    h.prove('completion'); await h.run('cleanup'); expect(h.state.phase).toBe('completed'); expect(h.active.get('replacement')).toBe(true);
  });
  it('requires quiescence for cleanup and never deletes the active replacement', async () => {
    const h = harness(); h.ready(); await h.run('retire-old', { approval: h.approval() }); h.prove('completion');
    h.client.isWorkQuiescent.mockResolvedValue(false);
    await expect(h.run('cleanup')).rejects.toMatchObject({ code: 'AICORE_WORK_UNSETTLED' }); expect(h.state.phase).toBe('recovery-required');
    expect(h.client.deleteKey).toHaveBeenCalledTimes(1); expect(h.active.get('replacement')).toBe(true);
  });
  it('preserves uncertain delete and refuses automatic retry or read-only abort, including after adapter restart', async () => {
    const h = harness(); h.ready(); h.client.deleteKey.mockRejectedValue(new Error('fixture-old-private'));
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    const pending = h.state.pending.id; h.adapter = createAiCoreLifecycleAdapter(h.options);
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    await expect(h.run('retire-old', { reconcileOnly: true })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.state.pending.id).toBe(pending); expect(h.client.deleteKey).toHaveBeenCalledTimes(1); expect(JSON.stringify(h.saved)).not.toContain('fixture-old-private');
  });
  it('settles a lost successful delete only with fresh absence/rejection/survivor proofs', async () => {
    const h = harness(); h.ready(); h.client.deleteKey.mockImplementation(async guid => { h.keys.delete(guid); h.active.set('old', false); throw new Error('reply lost'); });
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toThrow();
    h.adapter = createAiCoreLifecycleAdapter(h.options); await h.run('retire-old', { reconcileOnly: true });
    expect(h.state.retiredAt).toBe(NOW.toISOString()); expect(h.state.pending).toBeNull(); expect(h.client.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('does not treat async deletion acceptance or CF absence as invalid-client rejection', async () => {
    const h = harness(); h.ready(); h.client.deleteKey.mockImplementation(async guid => { h.keys.delete(guid); });
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    await expect(h.run('retire-old', { reconcileOnly: true })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.state.retiredAt).toBeNull(); expect(h.state.pending.mayHaveExecuted).toBe(true);
  });
  it.each([403, 429, 500])('does not turn token HTTP %s into rejection proof', async status => {
    const h = harness(); h.keys.delete(h.client.scope.oldKeyGuid);
    h.fetcher.mockImplementation(async () => Response.json({ error: 'invalid_client' }, { status }));
    await expect(h.run('provider-new')).rejects.toMatchObject({ code: 'AICORE_AUTH_UNVERIFIED' });
  });
  it('requires an actual read-only API success, not a token alone', async () => {
    const h = harness(), original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => url.endsWith('/oauth/token') ? original(url, options) : Response.json({}, { status: 403 }));
    await expect(h.run('provider-new')).rejects.toMatchObject({ code: 'AICORE_AUTH_UNVERIFIED' });
  });
  it.each(['forbidden', 'rate-limit', 'network', 'wrong-error', 'malformed'])('keeps %s old-client response unverified after deletion', async kind => {
    const h = harness(); h.ready(); await h.run('retire-old', { approval: h.approval() });
    const original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => {
      if (!url.endsWith('/oauth/token') || options.body.get('client_id') !== 'fixture-old-client') return original(url, options);
      if (kind === 'network') throw new Error('fixture-old-private');
      if (kind === 'malformed') return new Response('fixture-old-private', { status: 401 });
      return Response.json({ error: kind === 'wrong-error' ? 'access_denied' : 'invalid_client' }, { status: kind === 'forbidden' ? 403 : kind === 'rate-limit' ? 429 : 401 });
    });
    await expect(h.run('old-rejected')).rejects.toMatchObject({ code: 'AICORE_AUTH_UNVERIFIED' });
    expect(h.state.retiredAt).toBe(NOW.toISOString()); expect(h.state.phase).toBe('recovery-required'); expect(h.client.deleteKey).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.saved)).not.toContain('fixture-old-private');
  });
  it('preserves pending deletion when the surviving replacement cannot authenticate', async () => {
    const h = harness(); h.ready(); h.client.deleteKey.mockImplementation(async guid => { h.keys.delete(guid); h.active.set('old', false); h.active.set('replacement', false); });
    await expect(h.run('retire-old', { approval: h.approval() })).rejects.toMatchObject({ code: 'AICORE_AUTH_UNVERIFIED' });
    expect(h.state.retiredAt).toBeNull(); expect(h.state.pending.operation).toBe('retire-old'); expect(h.client.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('recovers an unsaved successful retirement receipt without issuing another deletion', async () => {
    const h = harness(); h.ready(); let fail = true;
    const save = value => { if (fail && value.retiredAt) throw new Error('metadata outage'); h.saved.push(structuredClone(value)); };
    await expect(h.run('retire-old', { approval: h.approval(), save })).rejects.toThrow();
    expect(h.state.pending.mayHaveExecuted).toBe(true); expect(h.state.retiredAt).toBeNull();
    fail = false; h.adapter = createAiCoreLifecycleAdapter(h.options); await h.run('retire-old', { reconcileOnly: true, save });
    expect(h.state.retiredAt).toBe(NOW.toISOString()); expect(h.client.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('blocks old/replacement key drift during authentication', async () => {
    const h = harness(), original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation(async (url, options) => { const result = await original(url, options); h.keys.delete(h.client.scope.replacementKeyGuid); return result; });
    await expect(h.run('provider-new')).rejects.toMatchObject({ code: 'AICORE_SCOPE_MISMATCH' });
  });
  it('fences admission lost before a side effect and rejects scope mutation', async () => {
    const h = harness(), { intent, context } = h.args('retire-old');
    expect(await h.adapter.reconcile(intent, context)).toEqual({ state: 'not-applied' });
    h.assertAdmission.mockResolvedValue(false);
    await expect(h.adapter.execute(intent, context)).rejects.toMatchObject({ code: 'AICORE_ADMISSION_LOST' }); expect(h.client.deleteKey).not.toHaveBeenCalled();
    h.client.scope.spaceGuid = randomUUID(); await expect(h.adapter.reconcile(intent, context)).rejects.toMatchObject({ code: 'AICORE_SCOPE_MISMATCH' });
  });
  it('rejects direct deletion without a current one-use reconciliation ticket', async () => {
    const h = harness(), { intent, context } = h.args('retire-old');
    await expect(h.adapter.execute(intent, context)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' }); expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it('removes unused replacement only after full rollback evidence and preserves the old key', async () => {
    const h = harness(); await expect(h.run('remove-unused-replacement')).rejects.toMatchObject({ code: 'ROLLBACK_NOT_READY' });
    h.prove('rollback'); await h.run('remove-unused-replacement');
    expect(h.client.deleteKey).toHaveBeenCalledExactlyOnceWith(h.client.scope.replacementKeyGuid); expect(h.active.get('old')).toBe(true); expect(h.state.phase).toBe('rolled-back');
  });
  it('keeps uncertain rollback cleanup pending and settles only fresh replacement rejection after restart', async () => {
    const h = harness(); h.prove('rollback'); h.client.deleteKey.mockRejectedValue(new Error('reply lost'));
    await expect(h.run('remove-unused-replacement')).rejects.toThrow(); h.adapter = createAiCoreLifecycleAdapter(h.options);
    await expect(h.run('remove-unused-replacement', { reconcileOnly: true })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    h.keys.delete(h.client.scope.replacementKeyGuid); h.active.set('replacement', false);
    await h.run('remove-unused-replacement', { reconcileOnly: true });
    expect(h.state.phase).toBe('rolled-back'); expect(h.active.get('old')).toBe(true); expect(h.client.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('blocks rollback after revocation and preserves forward recovery on missing rejection material', async () => {
    const h = harness(); h.ready(); await h.run('retire-old', { approval: h.approval() });
    await expect(h.run('remove-unused-replacement')).rejects.toMatchObject({ code: 'ROLLBACK_NOT_READY' });
    h.materials.delete(h.options.references.old);
    await expect(h.run('old-rejected')).rejects.toMatchObject({ code: 'AICORE_MATERIAL_UNAVAILABLE' }); expect(h.state.phase).toBe('recovery-required'); expect(h.active.get('replacement')).toBe(true);
  });
});
