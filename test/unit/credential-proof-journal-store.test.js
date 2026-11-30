import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { createCredentialProofJournalStore } from '../../scripts/lib/credential-proof-journal-store.mjs';
import { createGitHubRunJournal } from '../../scripts/lib/credential-github-run-journal.mjs';
import { createCredentialRunStore } from '../../scripts/lib/credential-run-store.mjs';
import { createCoordinatedRun, requiredEvidence } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationProofJournals', PARENT = 'com.sap.developers.ims.CredentialRotationRuns', SECRETS = 'com.sap.developers.ims.Secrets';
const FILE = '.github/workflows/proof.yml', NOW = new Date('2026-11-30T12:00:00.000Z');
let memory;
beforeAll(async () => { memory = await cds.deploy('db/schema.cds').to('sqlite::memory:'); });
afterAll(() => fetchSpy.mockRestore());
beforeEach(async () => { await memory.run(DELETE.from(TABLE)); await memory.run(DELETE.from(PARENT)); await memory.run(DELETE.from(SECRETS)); });
async function harness({ parent = true } = {}) {
  const secretId = randomUUID(), serviceGuid = randomUUID();
  const manifest = { version: 1, id: 'fixture-proof-store', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `fixture-org/fixture-repo/${FILE}`, destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE_SCHEMA/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), targetId: 'tracking', db: { tx: fn => memory.tx(fn) },
    scope: { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId },
    github: { repository: 'fixture-org/fixture-repo', repositoryId: '101', ownerId: '202', workflows: [FILE] },
    verifyBinding: vi.fn(async () => true), verifyGitHubScope: vi.fn(async () => true), assertOwnership: vi.fn(async () => true),
    authorizeRead: vi.fn(async () => true), events: vi.fn(async () => {}), clock: NOW };
  h.now = () => h.clock; h.state = createCoordinatedRun(manifest, h.runId, { old: randomUUID(), replacement: randomUUID() }, NOW);
  await memory.run(INSERT.into(SECRETS).entries({ ID: secretId, key: 'CONTENT_API_KEY', lastRotatedAt: '2026-11-20T12:00:00.000Z' }));
  h.parent = createCredentialRunStore(h); if (parent) await h.parent.save(h.state, 0);
  h.store = createCredentialProofJournalStore(h);
  h.journal = createGitHubRunJournal({ scope: h.store.scope, storage: h.store, assertLease: h.assertOwnership, journal: h.events });
  h.row = () => memory.run(SELECT.one.from(TABLE).where({ runId: h.runId }));
  h.ticket = () => { const requestId = randomUUID(); return { version: 1, requestId, audience: `https://fixture.example.test/credential-proofs/${requestId}`,
    runId: h.runId, manifestIdentity: h.state.manifestIdentity, operation: 'destination-new', targetId: 'github', intentId: randomUUID(), challenge: randomUUID(),
    reference: h.state.references.replacement, nonce: 'A'.repeat(43), expiresAt: '2026-11-30T12:05:00.000Z', requireAuthentication: true }; };
  return h;
}
function completed(h) {
  const state = structuredClone(h.state); state.cutoverAt = NOW.toISOString(); state.retiredAt = NOW.toISOString(); state.phase = 'completed';
  state.receipts = [...requiredEvidence(h.manifest, 'cutover'), { operation: 'retire-old', targetId: 'provider' }, ...requiredEvidence(h.manifest, 'completion')].map(item => ({ ...item,
    runId: h.runId, manifestIdentity: state.manifestIdentity, intentId: randomUUID(), challenge: randomUUID(), verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true,
    reference: item.operation.endsWith('-old') || ['retire-old', 'old-rejected'].includes(item.operation) ? state.references.old : state.references.replacement }));
  return state;
}
describe('atomic native-DB GitHub proof-journal storage', () => {
  it('requires explicit initialization and a persisted parent; never fills missing storage implicitly', async () => {
    const missing = await harness({ parent: false }); await expect(missing.store.initialize()).rejects.toMatchObject({ code: 'PROOF_JOURNAL_PARENT_REQUIRED' }); expect(await missing.row()).toBeUndefined();
    const h = missing; await h.parent.save(h.state, 0); await expect(h.store.read(h.store.scope)).rejects.toMatchObject({ code: 'PROOF_JOURNAL_NOT_INITIALIZED' });
    await expect(h.store.update(h.store.scope, state => state)).rejects.toMatchObject({ code: 'PROOF_JOURNAL_NOT_INITIALIZED' });
  });
  it('initializes once without changing Secrets and does not reset existing pending state', async () => {
    const h = await harness(), before = await memory.run(SELECT.one.from(SECRETS).where({ ID: h.scope.secretId })); await h.store.initialize();
    const ticket = h.ticket(); await h.journal.record({ phase: 'dispatch-requested', ticket });
    expect((await h.store.initialize()).pendingRequestIds).toEqual([ticket.requestId]); expect((await h.row()).revision).toBe(2);
    expect(await memory.run(SELECT.one.from(SECRETS).where({ ID: h.scope.secretId }))).toEqual(before);
  });
  it('refuses to recreate missing journal history after a run has started', async () => {
    const h = await harness(); h.state.pending = { id: randomUUID(), challenge: randomUUID(), operation: 'provider-old', targetId: 'provider', startedAt: NOW.toISOString(), mayHaveExecuted: false, writeVersion: null };
    await h.parent.save(h.state, 1); await expect(h.store.initialize()).rejects.toMatchObject({ code: 'PROOF_JOURNAL_CONFLICT' }); expect(await h.row()).toBeUndefined();
  });
  it('persists requested/bound runs through logical journal and storage restart', async () => {
    const h = await harness(); await h.store.initialize(); const ticket = h.ticket();
    await h.journal.record({ phase: 'dispatch-requested', ticket }); await h.journal.record({ phase: 'dispatch-bound', ticket, runId: '303', runAttempt: '1' }); await h.journal.track(['404']);
    const restored = await createCredentialProofJournalStore(h).read(h.store.scope);
    expect(restored).toMatchObject({ pendingRequestIds: [], bindings: [{ requestId: ticket.requestId, runId: '303', runAttempt: '1' }], trackedRunIds: ['303', '404'] });
    const data = (await h.row()).journal; expect(data).not.toContain(ticket.nonce); expect(data).not.toContain('comparison'); expect(data).not.toContain('fixture-private-material');
  });
  it('applies each transform to the latest state instead of a stale read snapshot', async () => {
    const h = await harness(); await h.store.initialize(); const stale = await h.store.read(h.store.scope), ticket = h.ticket();
    await h.journal.record({ phase: 'dispatch-requested', ticket }); await h.journal.track(['303']);
    await expect(h.store.update(h.store.scope, () => stale)).rejects.toMatchObject({ code: 'PROOF_JOURNAL_CONFLICT' });
    expect(await h.store.read(h.store.scope)).toMatchObject({ pendingRequestIds: [ticket.requestId], trackedRunIds: ['303'] });
  });
  it('serializes concurrent metadata transforms without losing either request', async () => {
    const h = await harness(); await h.store.initialize(); const first = randomUUID(), second = randomUUID();
    await Promise.all([first, second].map(id => h.store.update(h.store.scope, state => ({ ...state, pendingRequestIds: [...state.pendingRequestIds, id] }))));
    expect((await h.store.read(h.store.scope)).pendingRequestIds.sort()).toEqual([first, second].sort()); expect((await h.row()).revision).toBe(3);
  });
  it.each(['pending', 'tracked', 'binding', 'invented-binding'])('refuses erasing or fabricating durable proof history: %s', async bad => {
    const h = await harness(); await h.store.initialize(); const ticket = h.ticket(); await h.journal.record({ phase: 'dispatch-requested', ticket });
    if (bad !== 'pending') await h.journal.record({ phase: 'dispatch-bound', ticket, runId: '303', runAttempt: '1' });
    const before = await h.row();
    await expect(h.store.update(h.store.scope, state => {
      if (bad === 'pending') state.pendingRequestIds = [];
      if (bad === 'tracked') { state.trackedRunIds = []; state.bindings = []; }
      if (bad === 'binding') state.bindings = [];
      if (bad === 'invented-binding') { state.bindings.push({ requestId: randomUUID(), runId: '404', runAttempt: '1' }); state.trackedRunIds.push('404'); }
      return state;
    })).rejects.toMatchObject({ code: 'PROOF_JOURNAL_CONFLICT' }); expect(await h.row()).toEqual(before);
  });
  it('rejects secret-bearing and asynchronous transforms without persistence', async () => {
    const h = await harness(); await h.store.initialize(); const before = await h.row();
    await expect(h.store.update(h.store.scope, state => ({ ...state, token: 'fixture-private-material' }))).rejects.toThrow();
    await expect(h.store.update(h.store.scope, async state => state)).rejects.toThrow(); expect(await h.row()).toEqual(before);
  });
  it('settles a committed-but-lost update by exact read-back without re-running its transform', async () => {
    const h = await harness(); await h.store.initialize(); let lost = true;
    h.db.tx = async fn => { const result = await memory.tx(fn); if (lost && result.pendingRequestIds?.length) { lost = false; throw new Error('fixture-private-material'); } return result; };
    const requestId = randomUUID(), transform = vi.fn(state => ({ ...state, pendingRequestIds: [...state.pendingRequestIds, requestId] }));
    expect((await h.store.update(h.store.scope, transform)).pendingRequestIds).toEqual([requestId]); expect(transform).toHaveBeenCalledTimes(1); expect((await h.row()).revision).toBe(2);
  });
  it('does not overwrite an intervening update while resolving a lost reply', async () => {
    const h = await harness(); await h.store.initialize(); let lost = true;
    h.db.tx = async fn => { const result = await memory.tx(fn); if (lost && result.pendingRequestIds?.length) {
      lost = false; const row = await h.row(), state = JSON.parse(row.journal); state.trackedRunIds.push('404');
      await memory.run(UPDATE(TABLE).with({ journal: JSON.stringify(state), revision: row.revision + 1 }).where({ runId: h.runId })); throw new Error('fixture-private-material');
    } return result; };
    const id = randomUUID(), transform = vi.fn(state => ({ ...state, pendingRequestIds: [id] }));
    await expect(h.store.update(h.store.scope, transform)).rejects.toMatchObject({ code: 'PROOF_JOURNAL_UNAVAILABLE' }); expect(transform).toHaveBeenCalledTimes(1);
    expect(await h.store.read(h.store.scope)).toMatchObject({ pendingRequestIds: [id], trackedRunIds: ['404'] });
  });
  it.each(['after-update', 'silent-update', 'ownership'])('rolls back failed/unverified writes and never claims success: %s', async bad => {
    const h = await harness(); await h.store.initialize(); const before = await h.row(); let calls = 0;
    if (bad === 'ownership') h.assertOwnership.mockImplementation(async () => ++calls < 3);
    else h.db.tx = fn => memory.tx(tx => fn({ run: async query => { if (query.UPDATE && bad === 'silent-update') return 1;
      const result = await tx.run(query); if (query.UPDATE && bad === 'after-update') throw new Error('fixture-private-material'); return result; } }));
    await expect(h.store.update(h.store.scope, state => ({ ...state, trackedRunIds: ['303'] }))).rejects.toThrow(); expect(await h.row()).toEqual(before);
  });
  it('blocks mutation without binding, repository policy or ownership verification', async () => {
    const h = await harness(); expect(() => createCredentialProofJournalStore({ ...h, verifyGitHubScope: undefined })).toThrow();
    h.verifyGitHubScope.mockResolvedValue(false); h.db.tx = vi.fn(); await expect(h.store.initialize()).rejects.toMatchObject({ code: 'PROOF_JOURNAL_SCOPE_MISMATCH' }); expect(h.db.tx).not.toHaveBeenCalled();
    h.verifyGitHubScope.mockResolvedValue(true); h.verifyBinding.mockResolvedValue(false); await expect(h.store.initialize()).rejects.toThrow(); expect(h.db.tx).not.toHaveBeenCalled();
  });
  it('rejects cross-repository scope and corrupted parent/journal data', async () => {
    const h = await harness(); await h.store.initialize(); await expect(h.store.read({ ...h.store.scope, repositoryId: '999' })).rejects.toThrow();
    await memory.run(UPDATE(TABLE).with({ journal: JSON.stringify({ secret: 'fixture-private-material' }) }).where({ runId: h.runId }));
    const error = await h.store.read(h.store.scope).then(() => null, error => error); expect(error).not.toBeNull(); expect(error.message).not.toContain('fixture-private-material');
    await memory.run(UPDATE(PARENT).with({ checkpoint: 'fixture-private-material' }).where({ runId: h.runId })); await expect(h.store.read(h.store.scope)).rejects.toThrow();
  });
  it('allows authorized historical reads after expiry while denying writes and unauthorized reads', async () => {
    const h = await harness(); await h.store.initialize(); h.clock = new Date('2026-12-02T12:00:00Z'); h.assertOwnership.mockResolvedValue(false);
    expect((await h.store.read(h.store.scope)).version).toBe(1); await expect(h.store.update(h.store.scope, state => state)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    h.authorizeRead.mockResolvedValue(false); await expect(h.store.read(h.store.scope)).rejects.toMatchObject({ code: 'PROOF_JOURNAL_READ_DENIED' });
  });
  it('blocks completion with an unresolved dispatch but preserves an irreversible retirement fact', async () => {
    const h = await harness(); await h.store.initialize(); const ticket = h.ticket(); await h.journal.record({ phase: 'dispatch-requested', ticket });
    const final = completed(h); await expect(h.parent.save(final, 1)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    final.phase = 'recovery-required'; await h.parent.save(final, 1); expect((await h.parent.load()).state.retiredAt).toBe(NOW.toISOString());
    await h.journal.record({ phase: 'dispatch-bound', ticket, runId: '303', runAttempt: '1' }); final.phase = 'completed'; await h.parent.save(final, 2);
    await expect(h.journal.track(['404'])).rejects.toMatchObject({ code: 'PROOF_JOURNAL_CONFLICT' }); expect((await h.store.read(h.store.scope)).trackedRunIds).toEqual(['303']);
  });
  it('keeps the journal model private in the compiled Admin service', async () => {
    const model = await cds.load('srv/admin-service.cds'); expect(model.definitions.AdminService.kind).toBe('service');
    for (const [name, definition] of Object.entries(model.definitions).filter(([name]) => name.startsWith('AdminService.'))) {
      expect(name.endsWith('.CredentialRotationProofJournals') || (definition.projection?.from ?? definition.query?.SELECT?.from)?.ref?.[0] === TABLE).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
