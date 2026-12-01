import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { createCredentialProviderJournalStore } from '../../scripts/lib/credential-provider-journal-store.mjs';
import { validateProviderJournal } from '../../scripts/lib/credential-provider-journal.mjs';
import { createCredentialRunStore } from '../../scripts/lib/credential-run-store.mjs';
import { createCoordinatedRun, requiredEvidence } from '../../scripts/lib/credential-coordinator.mjs';
import { createAiCoreCfClient } from '../../scripts/lib/credential-aicore-cf-client.mjs';
import { createCredentialQuiescenceProbe } from '../../scripts/lib/credential-quiescence-probe.mjs';
import { coordinationLeaseIds } from '../../scripts/lib/credential-resource-identity.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationProviderJournals', PARENT = 'com.sap.developers.ims.CredentialRotationRuns', SECRETS = 'com.sap.developers.ims.Secrets';
const CF = 'https://api.cf.eu10-005.hana.ondemand.com', NOW = new Date('2026-11-30T12:00:00.000Z');
let memory;
beforeAll(async () => { memory = await cds.deploy('db/schema.cds').to('sqlite::memory:'); });
afterAll(() => fetchSpy.mockRestore());
beforeEach(async () => { await memory.run(DELETE.from(TABLE)); await memory.run(DELETE.from(PARENT)); await memory.run(DELETE.from(SECRETS)); });
async function harness({ parent = true, initialize = true } = {}) {
  const runId = randomUUID(), secretId = randomUUID(), serviceGuid = randomUUID();
  const native = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), replacementKeyGuid: randomUUID() };
  const pins = { servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID() };
  const manifest = { version: 1, id: 'fixture-provider-journal', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'ai-core', environment: 'dev', resource: native.serviceGuid },
    destinations: [{ id: 'store', type: 'credstore', environment: 'dev', resource: 'fixture-credstore/tutorials', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'runtime', type: 'runtime-app', environment: 'dev', resource: 'fixture-runtime', destinations: ['store'], instances: ['instance-0'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE_SCHEMA/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' } };
  const state = createCoordinatedRun(manifest, runId, { old: randomUUID(), replacement: randomUUID() }, NOW);
  const h = { runId, targetId: 'tracking', manifest, state, revision: 0, clock: NOW, db: { tx: fn => memory.tx(fn) },
    scope: { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId },
    provider: { runId, manifestIdentity: state.manifestIdentity, cfApi: CF, native, pins, references: state.references },
    verifyBinding: vi.fn(async () => true), verifyProviderScope: vi.fn(async () => true), assertOwnership: vi.fn(async () => true), authorizeRead: vi.fn(async () => true) };
  h.now = () => h.clock; h.parent = createCredentialRunStore(h); h.store = createCredentialProviderJournalStore(h);
  await memory.run(INSERT.into(SECRETS).entries({ ID: secretId, key: 'CONTENT_API_KEY', lastRotatedAt: '2026-11-20T12:00:00.000Z' }));
  h.persist = async () => { h.revision = (await h.parent.save(h.state, h.revision)).revision; };
  if (parent) await h.persist(); if (parent && initialize) await h.store.initialize();
  h.stage = async (role = 'old') => {
    h.state.direction = role === 'old' ? 'forward' : 'rollback'; h.state.phase = role === 'old' ? 'prepared' : 'rolling-back';
    h.state.pending = { id: randomUUID(), challenge: randomUUID(), targetId: 'provider', operation: role === 'old' ? 'retire-old' : 'remove-unused-replacement', startedAt: NOW.toISOString(), mayHaveExecuted: true, writeVersion: null };
    await h.persist(); return native[`${role}KeyGuid`];
  };
  h.row = () => memory.run(SELECT.one.from(TABLE).where({ runId }));
  h.terminal = (rollback = false) => {
    const value = structuredClone(state), operation = rollback ? 'remove-unused-replacement' : 'retire-old';
    value.pending = null; value.direction = rollback ? 'rollback' : 'forward'; value.phase = rollback ? 'rolled-back' : 'completed';
    value.cutoverAt = rollback ? null : NOW.toISOString(); value.retiredAt = rollback ? null : NOW.toISOString();
    const items = rollback ? requiredEvidence(manifest, 'rollback') : [...requiredEvidence(manifest, 'cutover'), ...requiredEvidence(manifest, 'completion')];
    value.receipts = [...items, { operation, targetId: 'provider' }].map(item => ({ ...item, runId, manifestIdentity: state.manifestIdentity,
      intentId: item.operation === operation ? state.pending.id : randomUUID(), challenge: randomUUID(), verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true,
      reference: item.operation.endsWith('-old') || ['old-rejected', 'retire-old'].includes(item.operation) ? state.references.old : state.references.replacement }));
    return value;
  };
  h.client = () => {
    const present = new Set([native.oldKeyGuid, native.replacementKeyGuid]), jobs = new Map();
    const fetcher = vi.fn(async (input, options) => {
      const url = new URL(input), time = '2026-11-30T12:00:00Z';
      expect(url.origin).toBe(CF); expect(options.headers.authorization).toBe('Bearer fixture-private-cf-token');
      if (url.pathname.startsWith('/v3/service_instances/')) return Response.json({ guid: native.serviceGuid, type: 'managed', created_at: time, updated_at: time, last_operation: { state: 'succeeded' },
        relationships: { space: { data: { guid: native.spaceGuid } }, service_plan: { data: { guid: pins.servicePlanGuid } } } });
      if (url.pathname.startsWith('/v3/service_plans/')) return Response.json({ guid: pins.servicePlanGuid, relationships: { service_offering: { data: { guid: pins.serviceOfferingGuid } } } });
      if (url.pathname.startsWith('/v3/service_offerings/')) return Response.json({ guid: pins.serviceOfferingGuid, name: 'aicore', relationships: { service_broker: { data: { guid: pins.serviceBrokerGuid } } } });
      if (url.pathname === '/v3/service_credential_bindings') return Response.json({ pagination: { total_results: present.size, next: null }, resources: [...present].map(guid => ({ guid, type: 'key', created_at: time, updated_at: time, last_operation: { state: 'succeeded' }, relationships: { service_instance: { data: { guid: native.serviceGuid } } } })) });
      if (url.pathname.startsWith('/v3/jobs/')) return Response.json(jobs.get(url.pathname.split('/').at(-1)));
      if (options.method === 'DELETE') {
        expect((await h.store.read()).attempts.some(item => item.keyGuid === url.pathname.split('/').at(-1) && item.jobGuid === null)).toBe(true);
        present.delete(url.pathname.split('/').at(-1)); const jobGuid = randomUUID(); jobs.set(jobGuid, { guid: jobGuid, state: 'POLLING', errors: [] });
        return new Response(null, { status: 202, headers: { location: `${CF}/v3/jobs/${jobGuid}` } });
      }
      throw new Error('Unexpected native fixture path');
    });
    const options = { scope: native, pins, cfApi: CF, journal: h.store, tokenProvider: async () => 'fixture-private-cf-token', assertAccess: async () => true, verifyExternalWork: vi.fn(async () => true), fetcher };
    return { client: createAiCoreCfClient(options), options, fetcher, jobs };
  };
  return h;
}
describe('native provider deletion journal and recovery gates', () => {
  it('requires a persisted parent and separate initialization, never recreating started history', async () => {
    const missing = await harness({ parent: false }); await expect(missing.store.initialize()).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_PARENT_REQUIRED' });
    await missing.persist(); await expect(missing.store.read()).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_NOT_INITIALIZED' });
    await missing.stage(); await expect(missing.store.initialize()).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_CONFLICT' });
  });
  it('initializes once and never resets reservations or changes credential tracking', async () => {
    const h = await harness(), before = await memory.run(SELECT.one.from(SECRETS)); const key = await h.stage(); await h.store.reserveDeletion(key);
    expect((await h.store.initialize()).attempts).toHaveLength(1); expect(await memory.run(SELECT.one.from(SECRETS))).toEqual(before); expect((await h.row()).revision).toBe(2);
  });
  it('atomically grants exactly one reservation, including concurrent executors and restart', async () => {
    const h = await harness(), key = await h.stage(); const results = await Promise.all([h.store.reserveDeletion(key), createCredentialProviderJournalStore(h).reserveDeletion(key)]);
    expect(results.sort()).toEqual([false, true]); expect(await createCredentialProviderJournalStore(h).reserveDeletion(key)).toBe(false); expect((await h.store.read()).attempts).toHaveLength(1);
  });
  it('records only exact pending intent/native key/job identity and retains immutable history', async () => {
    const h = await harness(), key = await h.stage(), job = randomUUID(); await h.store.reserveDeletion(key); await h.store.recordJob(key, job);
    const before = await h.row(); await h.store.recordJob(key, job); expect(await h.row()).toEqual(before);
    await expect(h.store.recordJob(key, randomUUID())).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_CONFLICT' });
    await h.stage(); await expect(h.store.reserveDeletion(key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_CONFLICT' }); expect(h.store.reset).toBeUndefined();
  });
  it.each(['no-intent', 'not-dispatched', 'foreign-key', 'wrong-target', 'wrong-direction'])('blocks %s reservation before writing', async bad => {
    const h = await harness(), key = await h.stage();
    if (bad === 'no-intent') h.state.pending = null;
    if (bad === 'not-dispatched') h.state.pending.mayHaveExecuted = false;
    if (bad === 'wrong-target') h.state.pending = { ...h.state.pending, operation: 'destination-new', targetId: 'store' };
    if (bad === 'wrong-direction') { h.state.direction = 'rollback'; h.state.phase = 'rolling-back'; }
    await h.persist(); await expect(h.store.reserveDeletion(bad === 'foreign-key' ? randomUUID() : key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_CONFLICT' }); expect((await h.store.read()).attempts).toHaveLength(0);
  });
  it.each(['token', 'hash', 'unknown-field', 'foreign-job', 'duplicate', 'old-rebound'])('rejects %s metadata without storing private payloads', async bad => {
    const h = await harness(), key = await h.stage(); await h.store.reserveDeletion(key); const value = await h.store.read();
    if (bad === 'token') value.token = 'fixture-private-material';
    if (bad === 'hash') value.attempts[0].fingerprint = 'fixture-private-material';
    if (bad === 'unknown-field') value.scope.native.credentials = 'fixture-private-material';
    if (bad === 'foreign-job') value.attempts[0].jobGuid = 'fixture-private-material';
    if (bad === 'duplicate') value.attempts.push(value.attempts[0]);
    if (bad === 'old-rebound') value.scope.references.old = randomUUID();
    expect(() => validateProviderJournal(h.store.scope, value)).toThrow(); expect((await h.row()).journal).not.toContain('fixture-private-material');
  });
  it('never grants dispatch after a committed but lost reservation reply', async () => {
    const h = await harness(), key = await h.stage(); let lost = true;
    h.db.tx = async fn => { const value = await memory.tx(fn); if (lost && value === true) { lost = false; throw new Error('fixture-private-material'); } return value; };
    await expect(h.store.reserveDeletion(key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_UNAVAILABLE' });
    expect(await h.store.reserveDeletion(key)).toBe(false); expect((await h.store.read()).attempts[0].jobGuid).toBeNull();
  });
  it('settles an exact committed job write by read-back without another mutation', async () => {
    const h = await harness(), key = await h.stage(), job = randomUUID(); await h.store.reserveDeletion(key); let lost = true;
    h.db.tx = async fn => { const value = await memory.tx(fn); if (lost && value?.attempts?.[0]?.jobGuid === job) { lost = false; throw new Error('fixture-private-material'); } return value; };
    expect((await h.store.recordJob(key, job)).attempts[0].jobGuid).toBe(job); expect((await h.row()).revision).toBe(3);
  });
  it('does not overwrite changed job identity while reconciling a lost store reply', async () => {
    const h = await harness(), key = await h.stage(), job = randomUUID(), other = randomUUID(); await h.store.reserveDeletion(key); let lost = true;
    h.db.tx = async fn => { const value = await memory.tx(fn); if (lost && value?.attempts?.[0]?.jobGuid === job) {
      lost = false; const row = await h.row(), body = JSON.parse(row.journal); body.attempts[0].jobGuid = other;
      await memory.run(UPDATE(TABLE).with({ revision: row.revision + 1, journal: JSON.stringify(body) }).where({ runId: h.runId })); throw new Error('lost');
    } return value; };
    await expect(h.store.recordJob(key, job)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_UNAVAILABLE' }); expect((await h.store.read()).attempts[0].jobGuid).toBe(other);
  });
  it('rolls back failed write/read-back and sanitizes failures', async () => {
    const h = await harness(), key = await h.stage(), before = await h.row();
    h.db.tx = fn => memory.tx(tx => fn({ run: async query => query.UPDATE ? 1 : tx.run(query) }));
    await expect(h.store.reserveDeletion(key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_UNAVAILABLE' }); expect(await h.row()).toEqual(before);
  });
  it('requires native scope/binding/write ownership but allows independently authorized read after expiry', async () => {
    const h = await harness(); h.verifyProviderScope.mockResolvedValue(false); await expect(h.store.read()).rejects.toThrow();
    h.verifyProviderScope.mockResolvedValue(true); const key = await h.stage(); h.assertOwnership.mockResolvedValue(false);
    await expect(h.store.reserveDeletion(key)).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' }); expect((await h.store.read()).attempts).toHaveLength(0);
    h.clock = new Date('2026-12-03T12:00:00.000Z'); expect((await h.store.read()).attempts).toHaveLength(0);
    h.authorizeRead.mockResolvedValue(false); await expect(h.store.read()).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_READ_DENIED' });
  });
  it('blocks malformed DB/native scope or reference drift', async () => {
    const h = await harness(); expect(() => createCredentialProviderJournalStore({ ...h, scope: { ...h.scope, bindingGuid: 'private' } })).toThrow();
    expect(() => createCredentialProviderJournalStore({ ...h, provider: { ...h.provider, native: { ...h.provider.native, serviceGuid: randomUUID() } } })).toThrow();
    const changed = createCredentialProviderJournalStore({ ...h, provider: { ...h.provider, references: { ...h.provider.references, old: randomUUID() } } });
    await expect(changed.read()).rejects.toThrow();
  });
  it.each(['before-run', 'future'])('rejects %s provider-attempt chronology', async bad => {
    const h = await harness(), key = await h.stage(); await h.store.reserveDeletion(key); const row = await h.row(), body = JSON.parse(row.journal);
    body.attempts[0].startedAt = bad === 'before-run' ? '2026-11-29T12:00:00.000Z' : '2026-12-01T12:00:00.000Z';
    await memory.run(UPDATE(TABLE).with({ journal: JSON.stringify(body) }).where({ runId: h.runId }));
    await expect(h.store.read()).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_SCOPE_MISMATCH' });
  });
  it.each([false, true])('blocks terminal recording with unresolved provider work (rollback=%s), without erasing retirement facts', async rollback => {
    const h = await harness(), key = await h.stage(rollback ? 'replacement' : 'old'); await h.store.reserveDeletion(key); const terminal = h.terminal(rollback);
    await expect(h.parent.save(terminal, h.revision)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    if (!rollback) { const fact = { ...terminal, phase: 'retiring', receipts: terminal.receipts.filter(item => item.operation !== 'cleanup') }; expect((await h.parent.save(fact, h.revision)).state.retiredAt).toBe(NOW.toISOString()); }
  });
  it.each([false, true])('requires a matching accepted attempt before terminal recording (rollback=%s)', async rollback => {
    const h = await harness(), key = await h.stage(rollback ? 'replacement' : 'old'), terminal = h.terminal(rollback);
    await expect(h.parent.save(terminal, h.revision)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    await h.store.reserveDeletion(key); await h.store.recordJob(key, randomUUID()); expect((await h.parent.save(terminal, h.revision)).state.phase).toBe(rollback ? 'rolled-back' : 'completed');
  });
  it('persists before native DELETE and reloads earlier jobs after client/store restart without retry', async () => {
    const h = await harness(), key = await h.stage(), native = h.client(); await native.client.deleteKey(key);
    expect((await h.store.read()).attempts[0].jobGuid).toBe([...native.jobs.keys()][0]); expect(await native.client.isWorkQuiescent()).toBe(false);
    const resumed = createAiCoreCfClient({ ...native.options, journal: createCredentialProviderJournalStore(h) });
    expect(await resumed.isWorkQuiescent()).toBe(false); [...native.jobs.values()][0].state = 'COMPLETE'; expect(await resumed.isWorkQuiescent()).toBe(true);
    await expect(resumed.deleteKey(key)).rejects.toThrow(); expect(native.fetcher.mock.calls.filter(([, opts]) => opts.method === 'DELETE')).toHaveLength(1);
  });
  it('a missing native reply survives restart and cannot be cleared by an external true assertion', async () => {
    const h = await harness(), key = await h.stage(), native = h.client(), original = native.fetcher.getMockImplementation();
    native.fetcher.mockImplementation(async (url, opts) => { if (opts.method === 'DELETE') throw new Error('fixture-private-cf-token'); return original(url, opts); });
    await expect(native.client.deleteKey(key)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    const resumed = createAiCoreCfClient({ ...native.options, journal: createCredentialProviderJournalStore(h) });
    expect(await resumed.isWorkQuiescent()).toBe(false); await expect(resumed.deleteKey(key)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    expect(native.fetcher.mock.calls.filter(([, opts]) => opts.method === 'DELETE')).toHaveLength(1); expect((await h.row()).journal).not.toContain('fixture-private-cf-token');
  });
  it('a lost durable reservation reply prevents native dispatch and retry after restart', async () => {
    const h = await harness(), key = await h.stage(), native = h.client(); let lost = true;
    h.db.tx = async fn => { const result = await memory.tx(fn); if (lost && result === true) { lost = false; throw new Error('lost'); } return result; };
    await expect(native.client.deleteKey(key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_UNAVAILABLE' });
    const resumed = createAiCoreCfClient({ ...native.options, journal: createCredentialProviderJournalStore(h) });
    expect(await resumed.isWorkQuiescent()).toBe(false); await expect(resumed.deleteKey(key)).rejects.toMatchObject({ code: 'AICORE_DELETE_UNCERTAIN' });
    expect(native.fetcher.mock.calls.filter(([, opts]) => opts.method === 'DELETE')).toHaveLength(0);
  });
  it('failed durable job persistence preserves unknown work despite a known local accepted job', async () => {
    const h = await harness(), key = await h.stage(), native = h.client(), original = native.fetcher.getMockImplementation();
    native.fetcher.mockImplementation(async (url, opts) => { const response = await original(url, opts); if (opts.method === 'DELETE') h.verifyBinding.mockResolvedValue(false); return response; });
    await expect(native.client.deleteKey(key)).rejects.toMatchObject({ code: 'PROVIDER_JOURNAL_SCOPE_MISMATCH' }); h.verifyBinding.mockResolvedValue(true);
    expect((await h.store.read()).attempts[0].jobGuid).toBeNull(); [...native.jobs.values()][0].state = 'COMPLETE';
    expect(await createAiCoreCfClient({ ...native.options, journal: createCredentialProviderJournalStore(h) }).isWorkQuiescent()).toBe(false);
  });
  it('release witness reads native provider history without reacquiring ownership and requires external job verification', async () => {
    const h = await harness(), key = await h.stage(); await h.store.reserveDeletion(key);
    const identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 }, supervisor = { identity, isQuiescent: () => true };
    h.state.pending = null; await h.persist();
    const external = vi.fn(async () => true), probe = createCredentialQuiescenceProbe({ manifest: h.manifest, runId: h.runId, identity, supervisor, runStore: h.parent, proofJournals: [], providerJournal: h.store, verifyNoOutstandingWork: external });
    const context = { action: 'release', runId: h.runId, manifestIdentity: h.state.manifestIdentity, identity, actorId: identity.actorId, resourceIds: coordinationLeaseIds(h.manifest) };
    expect(await probe(context)).toBe(false); expect(external).not.toHaveBeenCalled();
    const row = await h.row(), body = JSON.parse(row.journal), job = randomUUID(); body.attempts[0].jobGuid = job; // Fixture representing separately admitted native acceptance.
    await memory.run(UPDATE(TABLE).with({ journal: JSON.stringify(body), revision: row.revision + 1 }).where({ runId: h.runId }));
    h.assertOwnership.mockResolvedValue(false); expect(await probe(context)).toBe(true); expect(external.mock.calls[0][0].providerAttempts[0].jobGuid).toBe(job);
    external.mockResolvedValue(false); expect(await probe(context)).toBe(false);
  });
  it('does not fetch ambient credentials and never exposes provider journals through a service', async () => {
    const h = await harness(); expect((await h.store.read()).scope.runId).toBe(h.runId); expect(fetchSpy).not.toHaveBeenCalled();
    const model = await cds.load('db/credential-rotation.cds'); expect(Object.values(model.definitions).some(value => value.kind === 'service')).toBe(false);
  });
});
