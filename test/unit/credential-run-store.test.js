import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { createCredentialRunStore } from '../../scripts/lib/credential-run-store.mjs';
import { createCoordinatedRun, executeCoordinatedStep, requiredEvidence } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationRuns', SECRETS = 'com.sap.developers.ims.Secrets';
const NOW = new Date('2026-11-30T12:00:00.000Z');
let memory;
beforeAll(async () => { memory = await cds.deploy('db/schema.cds').to('sqlite::memory:'); });
afterAll(() => fetchSpy.mockRestore());
beforeEach(async () => { await memory.run(DELETE.from(TABLE)); await memory.run(DELETE.from(SECRETS)); });
async function harness() {
  const serviceGuid = randomUUID(), secretId = randomUUID();
  const manifest = { version: 1, id: 'fixture-run-store', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-workflow', destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE_SCHEMA/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), targetId: 'tracking', db: { tx: fn => memory.tx(fn) }, clock: NOW,
    scope: { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId },
    verifyBinding: vi.fn(async () => true), assertOwnership: vi.fn(async () => true), authorizeRead: vi.fn(async () => true) };
  h.now = () => h.clock; h.state = createCoordinatedRun(manifest, h.runId, { old: randomUUID(), replacement: randomUUID() }, NOW);
  await memory.run(INSERT.into(SECRETS).entries({ ID: secretId, key: 'CONTENT_API_KEY', rotationOwner: 'original@example.test', lastRotatedAt: '2026-11-20T12:00:00.000Z' }));
  h.store = createCredentialRunStore(h); h.row = () => memory.run(SELECT.one.from(TABLE).where({ runId: h.runId }));
  h.secret = () => memory.run(SELECT.one.from(SECRETS).where({ ID: secretId }));
  h.receipt = (item, extra = {}) => ({ ...item, runId: h.runId, manifestIdentity: h.state.manifestIdentity, intentId: randomUUID(), challenge: randomUUID(),
    reference: item.operation.endsWith('-old') || ['old-rejected', 'retire-old'].includes(item.operation) ? h.state.references.old : h.state.references.replacement,
    verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true, ...extra });
  return h;
}
function completed(h) {
  const value = structuredClone(h.state); value.cutoverAt = NOW.toISOString(); value.retiredAt = NOW.toISOString(); value.phase = 'completed';
  value.receipts = [...requiredEvidence(h.manifest, 'cutover'), { operation: 'retire-old', targetId: 'provider' }, ...requiredEvidence(h.manifest, 'completion')].map(item => h.receipt(item));
  return value;
}
describe('explicit CAP whole-run checkpoint/status store', () => {
  it('reports absent state without creating rows or claiming operational readiness', async () => {
    const h = await harness(); expect(await h.store.load()).toEqual({ revision: 0, state: null });
    expect(await h.store.status()).toMatchObject({ phase: 'not-recorded', revision: 0, completionRecorded: false, operationalReady: false }); expect(await h.row()).toBeUndefined();
  });
  it('stores a new strict checkpoint/manifest without stamping Secrets', async () => {
    const h = await harness(), before = await h.secret(); expect(await h.store.save(h.state, 0)).toEqual({ revision: 1, state: h.state });
    expect(await h.secret()).toEqual(before); expect(await h.store.load()).toEqual({ revision: 1, state: h.state });
    const row = await h.row(); expect(JSON.parse(row.manifest).id).toBe(h.manifest.id); expect(row.phase).toBe('prepared');
    expect(JSON.stringify(row)).not.toContain('fixture-private-material');
  });
  it('preserves pending intent and conditional version through a client restart', async () => {
    const h = await harness(); await h.store.save(h.state, 0);
    h.state.pending = { id: randomUUID(), challenge: randomUUID(), operation: 'provider-old', targetId: 'provider', startedAt: NOW.toISOString(), mayHaveExecuted: true, writeVersion: null };
    h.state.phase = 'reconciliation-required'; await h.store.save(h.state, 1);
    const restored = await createCredentialRunStore(h).load(); expect(restored.revision).toBe(2); expect(restored.state.pending).toEqual(h.state.pending);
    expect(await h.store.status()).toMatchObject({ phase: 'reconciliation-required', completionRecorded: false, pending: { operation: 'provider-old', mayHaveExecuted: true } });
  });
  it('rejects stale different checkpoints instead of overwriting a newer writer', async () => {
    const h = await harness(); await h.store.save(h.state, 0); const next = { ...h.state, phase: 'reconciliation-required' }; await h.store.save(next, 1);
    await expect(h.store.save({ ...h.state, phase: 'rolling-back', direction: 'rollback' }, 1)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    expect((await h.store.load()).state.phase).toBe('reconciliation-required');
  });
  it('reconciles an exact lost-write retry without incrementing or replaying it', async () => {
    const h = await harness(); await h.store.save(h.state, 0); const next = { ...h.state, phase: 'reconciliation-required' };
    let lost = true; h.db.tx = async fn => { const result = await memory.tx(fn); if (result.revision === 2 && lost) { lost = false; throw new Error('fixture-private-material'); } return result; };
    await expect(h.store.save(next, 1)).rejects.toMatchObject({ code: 'RUN_STORE_UNAVAILABLE' });
    expect(await h.store.save(next, 1)).toEqual({ revision: 2, state: next }); expect((await h.row()).revision).toBe(2);
  });
  it('does not rewrite an identical current checkpoint', async () => {
    const h = await harness(); await h.store.save(h.state, 0); const row = await h.row();
    expect(await h.store.save(h.state, 1)).toEqual({ revision: 1, state: h.state }); expect(await h.row()).toEqual(row);
  });
  it('accepts equivalent manifest collection order without changing approved scope identity', async () => {
    const h = await harness();
    h.manifest.destinations.push({ id: 'other', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/other-repo', alias: 'CONTENT_API_KEY' });
    h.manifest.consumers.push({ id: 'other-ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-other-workflow', destinations: ['other'], instances: ['workflow'] });
    h.state = createCoordinatedRun(h.manifest, h.runId, h.state.references, NOW); h.store = createCredentialRunStore(h); await h.store.save(h.state, 0);
    const reordered = structuredClone(h.manifest); reordered.destinations.reverse(); reordered.consumers.reverse();
    expect(await createCredentialRunStore({ ...h, manifest: reordered }).load()).toEqual({ revision: 1, state: h.state });
  });
  it('requires full completion evidence and does not bootstrap a completed historical run', async () => {
    const h = await harness(); await expect(h.store.save(completed(h), 0)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    await h.store.save(h.state, 0); await expect(h.store.save({ ...h.state, phase: 'completed' }, 1)).rejects.toThrow();
    expect((await h.store.status()).completionRecorded).toBe(false);
  });
  it('reports strictly validated completed metadata while keeping operationalReady false', async () => {
    const h = await harness(); await h.store.save(h.state, 0); const value = completed(h); await h.store.save(value, 1);
    expect(await h.store.status()).toMatchObject({ phase: 'completed', completionRecorded: true, operationalReady: false, retiredAt: NOW.toISOString() });
    await expect(h.store.save({ ...value, phase: 'recovery-required' }, 2)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
  });
  it('never loses the irreversible retirement marker or its proof on a later save', async () => {
    const h = await harness(); await h.store.save(h.state, 0); const retired = completed(h); retired.phase = 'retiring'; await h.store.save(retired, 1);
    const cleared = { ...retired, retiredAt: null, receipts: retired.receipts.filter(receipt => receipt.operation !== 'retire-old') };
    await expect(h.store.save(cleared, 2)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    const changed = structuredClone(retired); changed.receipts.find(receipt => receipt.operation === 'retire-old').proofReference = randomUUID();
    await expect(h.store.save(changed, 2)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    expect((await h.store.load()).state.retiredAt).toBe(NOW.toISOString());
  });
  it('keeps rollback direction and immutable provider references', async () => {
    const h = await harness(); await h.store.save(h.state, 0); await h.store.save({ ...h.state, phase: 'rolling-back', direction: 'rollback' }, 1);
    await expect(h.store.save({ ...h.state, direction: 'forward' }, 2)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    await expect(h.store.save({ ...h.state, direction: 'rollback', references: { ...h.state.references, replacement: randomUUID() } }, 2)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
  });
  it('permits separately authorized historical reads after approval expiry, but not writes', async () => {
    const h = await harness(); await h.store.save(h.state, 0); h.clock = new Date('2026-12-02T12:00:00Z'); h.assertOwnership.mockResolvedValue(false);
    expect((await h.store.load()).state).toEqual(h.state); await expect(h.store.save({ ...h.state, phase: 'reconciliation-required' }, 1)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    h.authorizeRead.mockResolvedValue(false); await expect(h.store.status()).rejects.toMatchObject({ code: 'RUN_STORE_READ_DENIED' });
  });
  it('blocks missing/wrong binding or ownership and scope before database access', async () => {
    const h = await harness(); expect(() => createCredentialRunStore({ ...h, authorizeRead: undefined })).toThrow();
    expect(() => createCredentialRunStore({ ...h, scope: { ...h.scope, environment: 'prod' } })).toThrow();
    h.db.tx = vi.fn(); h.verifyBinding.mockResolvedValue(false); await expect(h.store.load()).rejects.toMatchObject({ code: 'RUN_STORE_SCOPE_MISMATCH' }); expect(h.db.tx).not.toHaveBeenCalled();
    h.verifyBinding.mockResolvedValue(true); h.assertOwnership.mockResolvedValue(false); await expect(h.store.save(h.state, 0)).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' }); expect(h.db.tx).not.toHaveBeenCalled();
  });
  it('refuses writes if the exact tracking anchor disappears', async () => {
    const h = await harness(); await memory.run(DELETE.from(SECRETS).where({ ID: h.scope.secretId }));
    await expect(h.store.save(h.state, 0)).rejects.toMatchObject({ code: 'RUN_STORE_SCOPE_MISMATCH' }); expect(await h.row()).toBeUndefined();
  });
  it.each(['phase', 'scope', 'json', 'manifest', 'revision'])('rejects corrupted/wrong-scope stored data: %s', async bad => {
    const h = await harness(); await h.store.save(h.state, 0);
    const data = bad === 'phase' ? { phase: 'completed' } : bad === 'scope' ? { bindingGuid: randomUUID() } : bad === 'json' ? { checkpoint: 'fixture-private-material' }
      : bad === 'manifest' ? { manifest: JSON.stringify({ ...h.manifest, secret: 'fixture-private-material' }) } : { revision: 0 };
    await memory.run(UPDATE(TABLE).with(data).where({ runId: h.runId }));
    const error = await h.store.status().then(() => null, error => error);
    expect(error).not.toBeNull(); expect(error.message).not.toContain('fixture-private-material'); expect(error.cause).toBeUndefined();
  });
  it('rejects extra secret/fingerprint fields and future evidence without persisting it', async () => {
    const h = await harness(); await expect(h.store.save({ ...h.state, fingerprint: 'a'.repeat(64) }, 0)).rejects.toThrow();
    const future = { ...h.state, receipts: [h.receipt({ operation: 'provider-old', targetId: 'provider' }, { verifiedAt: '2026-12-02T12:00:00.000Z' })] };
    await expect(h.store.save(future, 0)).rejects.toThrow(); expect(await h.row()).toBeUndefined();
  });
  it.each(['insert', 'silent-update', 'after-update', 'ownership'])('rolls back failed or unverified checkpoint writes: %s', async failure => {
    const h = await harness(); if (failure !== 'insert') await h.store.save(h.state, 0);
    const before = await h.row(); let guards = 0;
    if (failure === 'ownership') h.assertOwnership.mockImplementation(async () => ++guards < 4);
    else h.db.tx = fn => memory.tx(tx => fn({ run: async query => {
      if (query.INSERT && failure === 'insert') throw new Error('fixture-private-material');
      if (query.UPDATE && failure === 'silent-update') return 1;
      const result = await tx.run(query); if (query.UPDATE && failure === 'after-update') throw new Error('fixture-private-material'); return result;
    } }));
    await expect(h.store.save(failure === 'insert' ? h.state : { ...h.state, phase: 'reconciliation-required' }, failure === 'insert' ? 0 : 1)).rejects.toThrow();
    expect(await h.row()).toEqual(before);
  });
  it('remains private in the compiled Admin service model', async () => {
    const model = await cds.load('srv/admin-service.cds'); expect(model.definitions.AdminService.kind).toBe('service');
    for (const [name, definition] of Object.entries(model.definitions).filter(([name]) => name.startsWith('AdminService.'))) {
      expect(name.endsWith('.CredentialRotationRuns') || (definition.projection?.from ?? definition.query?.SELECT?.from)?.ref?.[0] === TABLE).toBe(false);
    }
  });
  it('persists actual core intent/receipt transitions with revision ownership', async () => {
    const h = await harness(); let version = (await h.store.save(h.state, 0)).revision;
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    const adapter = { reconcile: async () => ({ state: 'not-applied' }), execute: async (intent, context) => ({ ...h.receipt({ operation: intent.operation, targetId: intent.targetId }), intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference }) };
    await executeCoordinatedStep({ state: h.state, manifest: h.manifest, observation, operation: 'provider-old', targetId: 'provider', adapter,
      save: async value => { version = (await h.store.save(value, version)).revision; }, assertOwnership: h.assertOwnership, now: h.now });
    const restored = await createCredentialRunStore(h).load(); expect(restored.revision).toBe(4); expect(restored.state.pending).toBeNull(); expect(restored.state.receipts).toHaveLength(1);
    expect(restored.state.receipts[0].reference).toBe(h.state.references.old); expect((await h.store.status()).completionRecorded).toBe(false); expect(fetchSpy).not.toHaveBeenCalled();
  });
});
