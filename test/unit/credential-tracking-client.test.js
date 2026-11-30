import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { createCredentialTrackingClient } from '../../scripts/lib/credential-tracking-client.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { createCoordinatedRun, executeCoordinatedStep, requiredEvidence, markCutoverVerified } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
// Install isolation before any CAP setup. Deploy only the domain model to an
// explicit SQLite memory fixture; do not boot backend services/schedulers.
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
const SECRETS = 'com.sap.developers.ims.Secrets', HISTORY = 'com.sap.developers.ims.CredentialRotationTracking';
const NOW = new Date('2026-11-30T11:00:00.000Z'), BEFORE = '2026-11-20T10:00:00.000Z';
beforeAll(async () => { cds.db = await cds.deploy('db/schema.cds').to('sqlite::memory:'); });
afterAll(() => { fetchSpy.mockRestore(); });
beforeEach(async () => { await cds.db.run(DELETE.from(HISTORY)); await cds.db.run(DELETE.from(SECRETS)); });
async function harness() {
  const secretId = randomUUID(), serviceGuid = randomUUID();
  const manifest = { version: 1, id: 'fixture-tracking', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-workflow', destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE_SCHEMA/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), references: { old: randomUUID(), replacement: randomUUID() }, targetId: 'tracking',
    scope: { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId },
    db: { tx: fn => cds.db.tx(fn) }, verifyBinding: vi.fn(async () => true), assertOwnership: vi.fn(async () => true), clock: NOW };
  h.now = () => h.clock;
  h.readProviderMetadata = vi.fn(async reference => ({ reference, expiresAt: '2026-12-29', verifiedAt: h.clock.toISOString(), proofReference: randomUUID() }));
  h.intent = { id: randomUUID(), challenge: randomUUID(), operation: 'tracking-new', targetId: 'tracking' };
  h.context = { runId: h.runId, manifestIdentity: manifestIdentity(manifest), expectedReference: h.references.replacement, cutoverAt: NOW.toISOString(), retiredAt: null, mayHaveExecuted: false };
  await cds.db.run(INSERT.into(SECRETS).entries({ ID: secretId, key: 'CONTENT_API_KEY', description: 'fixture descriptive metadata', kind: 'api-key',
    rotationOwner: 'previous@example.test', expiresAt: '2026-12-05', lastRotatedAt: BEFORE }));
  h.secret = () => cds.db.run(SELECT.one.from(SECRETS).where({ ID: secretId }));
  h.record = () => cds.db.run(SELECT.one.from(HISTORY).where({ runId: h.runId, targetId: 'tracking' }));
  h.client = createCredentialTrackingClient(h); return h;
}
describe('explicit CAP tracking metadata and durable before-history', () => {
  it('captures an immutable baseline without stamping rotation or touching other rows', async () => {
    const h = await harness(); const before = await h.secret();
    expect(await h.client.prepare()).toEqual({ recorded: true }); expect(await h.secret()).toEqual(before);
    expect(await h.record()).toMatchObject({ stage: 'baseline-recorded', beforeLastRotatedAt: BEFORE, beforeRotationOwner: 'previous@example.test', beforeExpiresAt: '2026-12-05', receipts: '[]' });
    await h.client.prepare(); expect(await h.record()).toMatchObject({ beforeLastRotatedAt: BEFORE });
  });
  it('requires an existing baseline and never snapshots a newer version on resume', async () => {
    const h = await harness(); await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'TRACKING_BASELINE_REQUIRED' });
    await h.client.prepare(); await cds.db.run(UPDATE(SECRETS).with({ rotationOwner: 'other@example.test' }).where({ ID: h.scope.secretId }));
    expect(await h.client.reconcile(h.intent, h.context)).toEqual({ state: 'conflict' });
    await expect(h.client.prepare()).rejects.toMatchObject({ code: 'TRACKING_CONFLICT' }); expect((await h.record()).beforeRotationOwner).toBe('previous@example.test');
  });
  it('atomically stamps verified cutover, owner and known expiry with a scoped receipt', async () => {
    const h = await harness(); await h.client.prepare(); expect(await h.client.reconcile(h.intent, h.context)).toEqual({ state: 'not-applied' });
    const receipt = await h.client.execute(h.intent, h.context);
    expect(receipt).toMatchObject({ runId: h.runId, manifestIdentity: h.context.manifestIdentity, reference: h.references.replacement, intentId: h.intent.id, challenge: h.intent.challenge, verified: true });
    expect(await h.secret()).toMatchObject({ lastRotatedAt: NOW.toISOString(), rotationOwner: 'owner@example.test', expiresAt: '2026-12-29', description: 'fixture descriptive metadata', kind: 'api-key' });
    const record = await h.record(); expect(record.stage).toBe('cutover-reconciled'); expect(JSON.parse(record.receipts)).toHaveLength(1);
    expect(record.beforeLastRotatedAt).toBe(BEFORE); expect(record.beforeExpiresAt).toBe('2026-12-05');
  });
  it('represents unknown replacement expiry as unknown, not the old credential expiry', async () => {
    const h = await harness(); h.readProviderMetadata.mockImplementation(async reference => ({ reference, expiresAt: null, verifiedAt: NOW.toISOString(), proofReference: randomUUID() }));
    await h.client.prepare(); await h.client.execute(h.intent, h.context); expect((await h.secret()).expiresAt).toBeNull();
  });
  it('reconciles a prior successful write with a fresh challenge without writing again', async () => {
    const h = await harness(); await h.client.prepare(); await h.client.execute(h.intent, h.context);
    const before = await h.record(); h.intent.challenge = randomUUID(); h.clock = new Date(NOW.getTime() + 1000);
    expect(await h.client.reconcile(h.intent, { ...h.context, mayHaveExecuted: true })).toMatchObject({ state: 'applied', receipt: { challenge: h.intent.challenge, verifiedAt: h.clock.toISOString() } });
    expect(await h.record()).toEqual(before);
  });
  it('does not overwrite unrelated metadata edits after cutover or during rollback', async () => {
    const h = await harness(); await h.client.prepare(); await h.client.execute(h.intent, h.context);
    await cds.db.run(UPDATE(SECRETS).with({ rotationOwner: 'concurrent@example.test' }).where({ ID: h.scope.secretId }));
    h.intent.operation = 'tracking-old'; h.context.expectedReference = h.references.old;
    expect(await h.client.reconcile(h.intent, h.context)).toEqual({ state: 'conflict' });
    await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'TRACKING_CONFLICT' });
    expect((await h.secret()).rotationOwner).toBe('concurrent@example.test');
  });
  it('restores original history fields from the durable baseline after client restart', async () => {
    const h = await harness(); await h.client.prepare(); await h.client.execute(h.intent, h.context);
    h.client = createCredentialTrackingClient(h); h.intent.operation = 'tracking-old'; h.context.expectedReference = h.references.old;
    expect(await h.client.execute(h.intent, h.context)).toMatchObject({ operation: 'tracking-old', reference: h.references.old });
    expect(await h.secret()).toMatchObject({ lastRotatedAt: BEFORE, rotationOwner: 'previous@example.test', expiresAt: '2026-12-05' });
    const record = await h.record(); expect(record.stage).toBe('original-restored'); expect(JSON.parse(record.receipts)).toHaveLength(2);
  });
  it('preserves genuinely unknown original owner/history/expiry on rollback', async () => {
    const h = await harness(); await cds.db.run(UPDATE(SECRETS).with({ lastRotatedAt: null, rotationOwner: null, expiresAt: null }).where({ ID: h.scope.secretId }));
    await h.client.prepare(); await h.client.execute(h.intent, h.context); h.intent.operation = 'tracking-old'; h.context.expectedReference = h.references.old;
    await h.client.execute(h.intent, h.context); expect(await h.secret()).toMatchObject({ lastRotatedAt: null, rotationOwner: null, expiresAt: null });
  });
  it('marks only target reconciliation after retirement, never whole-run completion', async () => {
    const h = await harness(); await h.client.prepare(); await h.client.execute(h.intent, h.context);
    h.intent.operation = 'tracking-complete'; h.context.retiredAt = NOW.toISOString();
    expect(await h.client.execute(h.intent, h.context)).toMatchObject({ operation: 'tracking-complete', reference: h.references.replacement });
    expect((await h.record()).stage).toBe('post-retirement-reconciled'); expect((await h.secret()).lastRotatedAt).toBe(NOW.toISOString());
    h.intent.operation = 'tracking-old'; h.context.expectedReference = h.references.old;
    await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
  });
  it('refuses stamp before verified cutover or final reconciliation before retirement', async () => {
    const h = await harness(); await h.client.prepare(); await expect(h.client.execute(h.intent, { ...h.context, cutoverAt: null })).rejects.toThrow();
    h.intent.operation = 'tracking-complete'; await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'RETIREMENT_NOT_VERIFIED' });
    expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
  });
  it.each(['reference', 'expired', 'extra'])('rejects unsupported/stale provider metadata: %s', async bad => {
    const h = await harness(); await h.client.prepare();
    h.readProviderMetadata.mockImplementation(async reference => ({ reference: bad === 'reference' ? h.references.old : reference, expiresAt: null,
      verifiedAt: bad === 'expired' ? BEFORE : NOW.toISOString(), proofReference: randomUUID(), ...(bad === 'extra' ? { value: 'fixture-private-material' } : {}) }));
    await expect(h.client.execute(h.intent, h.context)).rejects.toThrow(); expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
  });
  it('blocks wrong/missing physical binding verification and ownership before database access', async () => {
    const h = await harness(); expect(() => createCredentialTrackingClient({ ...h, verifyBinding: undefined })).toThrow();
    h.db.tx = vi.fn(); h.verifyBinding.mockResolvedValue(false);
    await expect(h.client.prepare()).rejects.toMatchObject({ code: 'TRACKING_SCOPE_MISMATCH' }); expect(h.db.tx).not.toHaveBeenCalled();
    h.verifyBinding.mockResolvedValue(true); h.assertOwnership.mockResolvedValue(false);
    await expect(h.client.prepare()).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' }); expect(h.db.tx).not.toHaveBeenCalled();
  });
  it('rejects cross-environment/alias/resource scope and expired approval', async () => {
    const h = await harness(); expect(() => createCredentialTrackingClient({ ...h, scope: { ...h.scope, environment: 'prod' } })).toThrow();
    expect(() => createCredentialTrackingClient({ ...h, scope: { ...h.scope, databaseSchema: 'OTHER_SCHEMA' } })).toThrow();
    h.clock = new Date('2026-12-02T11:00:00Z'); await expect(h.client.prepare()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' }); expect(await h.record()).toBeUndefined();
  });
  it('preserves unrelated aliases and rejects ambiguous duplicate selected aliases', async () => {
    const h = await harness(), other = randomUUID(); await cds.db.run(INSERT.into(SECRETS).entries({ ID: other, key: 'REBUILD_API_KEY', lastRotatedAt: BEFORE }));
    const before = await cds.db.run(SELECT.one.from(SECRETS).where({ ID: other }));
    await h.client.prepare(); await h.client.execute(h.intent, h.context); expect(await cds.db.run(SELECT.one.from(SECRETS).where({ ID: other }))).toEqual(before);
    // The deployed model's field-level @assert.unique is not a substitute for
    // explicit duplicate detection in an injected database/client fixture.
    h.db.tx = fn => cds.db.tx(tx => fn({ run: async query => query.SELECT?.columns?.length === 1 ? [{ ID: h.scope.secretId }, { ID: other }] : tx.run(query) }));
    await expect(h.client.prepare()).rejects.toMatchObject({ code: 'TRACKING_CONFLICT' });
  });
  it.each(['after-secret', 'history', 'silent-update', 'silent-history'])('rolls back both metadata/history on injected transaction failure: %s', async failure => {
    const h = await harness(); await h.client.prepare(); const before = await h.secret();
    h.db.tx = fn => cds.db.tx(tx => fn({ run: async query => {
      const entity = query.UPDATE?.entity?.ref?.[0];
      if (entity === SECRETS && failure === 'silent-update') return 1;
      if (entity === HISTORY && failure === 'silent-history') return 1;
      if (entity === HISTORY && failure === 'history') throw new Error('fixture-private-material');
      const result = await tx.run(query); if (entity === SECRETS && failure === 'after-secret') throw new Error('fixture-private-material'); return result;
    } }));
    await expect(h.client.execute(h.intent, h.context)).rejects.toThrow();
    expect(await h.secret()).toEqual(before); expect((await h.record()).stage).toBe('baseline-recorded'); expect((await h.record()).receipts).toBe('[]');
  });
  it('sanitizes errors and rejects credential-bearing receipt history', async () => {
    const h = await harness(); await h.client.prepare();
    await cds.db.run(UPDATE(HISTORY).with({ receipts: JSON.stringify([{ secret: 'fixture-private-material' }]) }).where({ runId: h.runId }));
    try { await h.client.execute(h.intent, h.context); } catch (error) { expect(error.message).not.toContain('fixture-private-material'); expect(error.cause).toBeUndefined(); }
    expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
  });
  it('rolls back metadata/history when ownership is lost before transaction commit', async () => {
    const h = await harness(); await h.client.prepare(); const before = await h.secret(); let checks = 0;
    h.assertOwnership.mockImplementation(async () => ++checks < 4);
    await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' });
    expect(await h.secret()).toEqual(before); expect((await h.record()).stage).toBe('baseline-recorded'); expect((await h.record()).receipts).toBe('[]');
  });
  it('does not expose private history through the compiled Admin service model', async () => {
    const model = await cds.load('srv/admin-service.cds');
    expect(model.definitions.AdminService.kind).toBe('service');
    for (const [name, definition] of Object.entries(model.definitions).filter(([name]) => name.startsWith('AdminService.'))) {
      const source = definition.query?.SELECT?.from ?? definition.projection?.from;
      expect(name.endsWith('.CredentialRotationTracking') || source?.ref?.[0] === HISTORY).toBe(false);
    }
  });
  it('refuses to restamp a different cutover time during post-retirement reconciliation', async () => {
    const h = await harness(); await h.client.prepare(); await h.client.execute(h.intent, h.context); h.intent.operation = 'tracking-complete';
    h.context.retiredAt = NOW.toISOString(); h.context.cutoverAt = BEFORE;
    expect(await h.client.reconcile(h.intent, h.context)).toEqual({ state: 'conflict' });
    await expect(h.client.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'TRACKING_CONFLICT' }); expect((await h.secret()).lastRotatedAt).toBe(NOW.toISOString());
  });
  it('rejects a fabricated history stage without its matching durable metadata proof', async () => {
    const h = await harness(); await h.client.prepare(); await cds.db.run(UPDATE(HISTORY).with({ stage: 'cutover-reconciled' }).where({ runId: h.runId }));
    await expect(h.client.reconcile(h.intent, h.context)).rejects.toThrow(); expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
  });
  it('reconciles an actual core pending intent after a committed transaction loses its reply', async () => {
    const h = await harness(); await h.client.prepare(); const state = createCoordinatedRun(h.manifest, h.runId, h.references, NOW), saved = [];
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    for (const item of requiredEvidence(h.manifest, 'cutover').filter(item => item.operation !== 'tracking-new')) {
      state.receipts.push({ ...item, runId: h.runId, manifestIdentity: state.manifestIdentity, intentId: randomUUID(), challenge: randomUUID(),
        reference: item.operation.endsWith('-old') ? h.references.old : h.references.replacement, verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true });
    }
    markCutoverVerified(state, h.manifest, { observation, now: NOW });
    let loseReply = true;
    h.db.tx = async fn => { const result = await cds.db.tx(fn); if (result.verified && loseReply) { loseReply = false; throw new Error('fixture-private-material'); } return result; };
    const step = () => executeCoordinatedStep({ state, manifest: h.manifest, observation, operation: 'tracking-new', targetId: 'tracking', adapter: h.client,
      save: async value => saved.push(structuredClone(value)), assertOwnership: h.assertOwnership, now: h.now });
    await expect(step()).rejects.toMatchObject({ code: 'TRACKING_DATABASE_UNAVAILABLE' }); expect(state.pending).not.toBeNull(); expect(state.phase).toBe('reconciliation-required');
    expect((await h.secret()).lastRotatedAt).toBe(NOW.toISOString()); expect((await h.record()).stage).toBe('cutover-reconciled');
    await step(); expect(state.pending).toBeNull(); expect(JSON.parse((await h.record()).receipts)).toHaveLength(1);
    expect(state.phase).not.toBe('completed'); expect(JSON.stringify(saved)).not.toContain('fixture-private-material'); expect(fetchSpy).not.toHaveBeenCalled();
  });
});
