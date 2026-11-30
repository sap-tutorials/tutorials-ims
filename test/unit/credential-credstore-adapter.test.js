import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createCredentialStoreAdapter } from '../../scripts/lib/credential-credstore-adapter.mjs';
import { CoordinationError, createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled in adapter tests'); }) }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled in adapter tests')); });
afterEach(() => { vi.restoreAllMocks(); });
const RUN = '11111111-1111-4111-8111-111111111111', OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = new Date('2026-11-30T10:00:00.000Z');
const OLD_VALUE = 'fixture-old-private-value', NEW_VALUE = 'fixture-new-private-value';
function harness() {
  const scope = { environment: 'dev', spaceGuid: RUN, serviceGuid: '22222222-2222-4222-8222-222222222222', bindingGuid: '33333333-3333-4333-8333-333333333333', namespace: 'tutorials' };
  const manifest = {
    version: 1, id: 'fixture', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T09:00:00.000Z', expiresAt: '2026-12-01T09:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'store', type: 'credstore', environment: 'dev', resource: `${scope.serviceGuid}/tutorials`, alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'consumer', type: 'runtime-app', environment: 'dev', resource: 'fixture-runtime', destinations: ['store'], instances: ['fixture-instance'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' },
  };
  const observation = { version: 1, observedAt: NOW.toISOString(), provider: structuredClone(manifest.provider), destinations: structuredClone(manifest.destinations), consumers: structuredClone(manifest.consumers), tracking: structuredClone(manifest.tracking), gaps: [] };
  const h = { scope, manifest, observation, value: OLD_VALUE, etag: `"${randomUUID()}"`, attributes: { username: 'fixture-user', metadata: 'fixture-metadata' }, writes: 0, saved: [] };
  h.state = createCoordinatedRun(manifest, RUN, { old: OLD, replacement: NEW }, NOW);
  for (const [operation, reference] of [['provider-old', OLD], ['provider-new', NEW]]) h.state.receipts.push({ runId: RUN, manifestIdentity: manifestIdentity(manifest), operation, targetId: 'provider', intentId: randomUUID(), challenge: randomUUID(), reference, verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true });
  h.cas = (value, etag, attrs) => {
    if (etag !== h.etag) throw new CoordinationError('CREDSTORE_PRECONDITION_FAILED');
    h.value = value; h.etag = `"${randomUUID()}"`; h.attributes = structuredClone(attrs); h.writes++;
  };
  h.client = { scope, read: vi.fn(async () => ({ value: h.value, etag: h.etag, attributes: structuredClone(h.attributes) })),
    update: vi.fn(async (_alias, value, etag, attrs) => h.cas(value, etag, attrs)) };
  h.readMaterial = vi.fn(async ref => ref === OLD ? OLD_VALUE : NEW_VALUE);
  h.adapter = createCredentialStoreAdapter({ manifest, runId: RUN, references: h.state.references, targetId: 'store', client: h.client, readMaterial: h.readMaterial, now: () => NOW });
  h.run = extra => executeCoordinatedStep({ state: h.state, manifest, observation, operation: 'destination-new', targetId: 'store', adapter: h.adapter,
    save: value => { h.saved.push(structuredClone(value)); }, assertOwnership: async () => true, now: () => NOW, ...extra });
  return h;
}

describe('bound Credential Store adapter', () => {
  it('records version before conditional update, verifies read-back and emits no private values or hashes', async () => {
    const h = harness(), original = h.etag;
    h.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => {
      expect(h.saved.at(-1).pending).toMatchObject({ mayHaveExecuted: true, writeVersion: { kind: 'credstore-etag', etag: original } });
      h.cas(value, etag, attrs);
    });
    await h.run();
    expect(h.value).toBe(NEW_VALUE); expect(h.attributes).toEqual({ username: 'fixture-user', metadata: 'fixture-metadata' });
    expect(h.writes).toBe(1); expect(h.state.pending).toBeNull();
    expect(JSON.stringify(h.saved)).not.toContain(OLD_VALUE); expect(JSON.stringify(h.saved)).not.toContain(NEW_VALUE);
  });
  it('does not create a missing alias or silently provision it', async () => {
    const h = harness(); h.client.read.mockResolvedValue(null);
    await expect(h.run()).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.client.update).not.toHaveBeenCalled();
  });
  it('does not write when current value belongs to neither reference', async () => {
    const h = harness(); h.value = 'fixture-unrelated-private-value';
    await expect(h.run()).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.client.update).not.toHaveBeenCalled();
  });
  it('rejects duplicate reference material and sanitizes resolver errors', async () => {
    const h = harness(); h.readMaterial.mockResolvedValue(OLD_VALUE);
    await expect(h.run()).rejects.toMatchObject({ code: 'CREDSTORE_MATERIAL_UNAVAILABLE' });
    expect(h.client.read).not.toHaveBeenCalled();
    const second = harness(); second.readMaterial.mockRejectedValue(new Error(NEW_VALUE));
    try { await second.run(); } catch (error) { expect(JSON.stringify(error)).not.toContain(NEW_VALUE); }
  });
  it('rejects wrong environment/namespace/resource binding before reading any material', () => {
    const h = harness(); h.client.scope = { ...h.scope, environment: 'prod' };
    expect(() => createCredentialStoreAdapter({ manifest: h.manifest, runId: RUN, references: h.state.references, targetId: 'store', client: h.client, readMaterial: h.readMaterial })).toThrow();
    expect(h.client.read).not.toHaveBeenCalled(); expect(h.readMaterial).not.toHaveBeenCalled();
  });
  it('detects binding drift after construction and rejects unrelated concurrent writes between GET and POST', async () => {
    const h = harness(); h.client.scope = { ...h.scope, namespace: 'other' };
    await expect(h.run()).rejects.toMatchObject({ code: 'CREDSTORE_SCOPE_MISMATCH' }); expect(h.client.read).not.toHaveBeenCalled();
    const second = harness(); second.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => {
      second.value = 'fixture-concurrent-value'; second.etag = `"${randomUUID()}"`; second.cas(value, etag, attrs);
    });
    await expect(second.run()).rejects.toMatchObject({ code: 'CREDSTORE_PRECONDITION_FAILED' });
    expect(second.value).toBe('fixture-concurrent-value'); expect(second.writes).toBe(0);
  });
  it('rejects stale version after the second read without sending an update', async () => {
    const h = harness(); let reads = 0;
    h.client.read.mockImplementation(async () => { if (++reads === 2) h.etag = `"${randomUUID()}"`; return { value: h.value, etag: h.etag, attributes: h.attributes }; });
    await expect(h.run()).rejects.toMatchObject({ code: 'CREDSTORE_PRECONDITION_FAILED' }); expect(h.client.update).not.toHaveBeenCalled();
  });
  it('recovers a lost successful update response without issuing another write', async () => {
    const h = harness(); h.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => { h.cas(value, etag, attrs); throw new Error('fixture-lost-response'); });
    await expect(h.run()).rejects.toThrow(); const id = h.state.pending.id;
    h.state = structuredClone(h.saved.at(-1)); await h.run();
    expect(h.client.update).toHaveBeenCalledTimes(1); expect(h.state.pending).toBeNull();
    expect(h.state.receipts.find(r => r.operation === 'destination-new').intentId).toBe(id);
  });
  it('does not report success when read-back value/attributes fail to persist', async () => {
    const h = harness(); h.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => { h.cas(value, etag, attrs); h.attributes = {}; });
    await expect(h.run()).rejects.toMatchObject({ code: 'CREDSTORE_UPDATE_UNVERIFIED' });
    expect(h.state.pending).not.toBeNull();
    const second = harness(); second.client.update.mockResolvedValueOnce(undefined);
    await expect(second.run()).rejects.toMatchObject({ code: 'CREDSTORE_UPDATE_UNVERIFIED' });
    expect(second.state.pending).not.toBeNull();
  });
  it.each(['original', 'retry'])('conditional retry has at most one commit when the %s request wins', async winner => {
    const h = harness(); let late;
    h.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => { late = () => h.cas(value, etag, attrs); throw new Error('fixture-unknown-response'); });
    await expect(h.run()).rejects.toThrow();
    await expect(h.run({ reconcileOnly: true })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.client.update).toHaveBeenCalledTimes(1); expect(h.state.pending).not.toBeNull();
    if (winner === 'original') {
      h.client.update.mockImplementationOnce(async (_alias, value, etag, attrs) => { late(); h.cas(value, etag, attrs); });
      await expect(h.run()).rejects.toMatchObject({ code: 'CREDSTORE_PRECONDITION_FAILED' }); await h.run({ reconcileOnly: true });
    } else {
      await h.run(); expect(late).toThrow('Coordination cannot proceed');
    }
    expect(h.value).toBe(NEW_VALUE); expect(h.writes).toBe(1); expect(h.state.pending).toBeNull();
  });
  it('restores the original value conditionally and does not require revoked old material for post-retirement verification', async () => {
    const h = harness(); await h.run();
    await h.run({ operation: 'destination-old' }); expect(h.value).toBe(OLD_VALUE);
    const post = harness(); post.value = NEW_VALUE; post.readMaterial.mockImplementation(async ref => { if (ref === OLD) throw new Error('old material unavailable'); return NEW_VALUE; });
    const intent = { id: randomUUID(), challenge: randomUUID(), operation: 'destination-post-retire', targetId: 'store' };
    const result = await post.adapter.reconcile(intent, { runId: RUN, manifestIdentity: post.state.manifestIdentity, expectedReference: NEW, retiredAt: NOW.toISOString(), mayHaveExecuted: false, writeVersion: null });
    expect(result.state).toBe('applied'); expect(post.readMaterial).toHaveBeenCalledTimes(1); expect(post.client.update).not.toHaveBeenCalled();
  });
});
