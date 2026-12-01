import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import cds from '@sap/cds';
import { randomUUID, generateKeyPairSync, sign, verify } from 'node:crypto';
import { createPreparedCoordinatedExecution, createCoordinatedExecution } from '../../scripts/lib/credential-coordinated-execution.mjs';
import { createCredentialProviderJournalStore } from '../../scripts/lib/credential-provider-journal-store.mjs';
import { buildRuntimeCredentialProof } from '../../scripts/lib/credential-runtime-verification.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { CoordinationError } from '../../scripts/lib/credential-coordinator.mjs';
import { main as runCommand } from '../../scripts/credential-coordinated-rotation.mjs';
import { SignJWT, createLocalJWKSet } from 'jose';
import { createGitHubOIDCVerifier, createGitHubProofReceiver, buildGitHubCredentialProof } from '../../scripts/lib/credential-github-proof.mjs';
import { createGitHubRunJournal } from '../../scripts/lib/credential-github-run-journal.mjs';
import { createCredentialProofJournalStore } from '../../scripts/lib/credential-proof-journal-store.mjs';
import { createExecutionRenewalVerifier } from '../../scripts/lib/credential-execution-approval.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, INSERT, DELETE } = cds.ql;
const NS = 'com.sap.developers.ims.', SECRETS = NS + 'Secrets', RUNS = NS + 'CredentialRotationRuns';
const TABLES = ['CredentialRotationProviderJournals', 'CredentialRotationProofJournals', 'CredentialRotationTracking', 'CredentialRotationRuns', 'Secrets'];
const NOW = Date.parse('2026-11-30T12:00:00.000Z'), BEFORE = '2026-11-20T12:00:00.000Z';
let receivers = [];
beforeAll(async () => { cds.db = await cds.deploy('db/schema.cds').to('sqlite::memory:'); });
afterAll(() => { fetchSpy.mockRestore(); });
beforeEach(async () => { for (const table of TABLES) await cds.db.run(DELETE.from(NS + table)); });
afterEach(() => { receivers.forEach(value => value.close()); receivers = []; });

async function harness({ github = false, approvalSeconds = 86400 } = {}) {
  const h = { runId: randomUUID(), references: { old: randomUUID(), replacement: randomUUID() }, clock: NOW,
    writes: [0, 0], values: [], etags: [randomUUID(), randomUUID()], accepted: true, failAfterWrite: false };
  h.now = () => new Date(h.clock);
  const providerScope = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), replacementKeyGuid: randomUUID() };
  const scope = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId: randomUUID() };
  const stores = [0, 1].map(() => ({ environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), bindingGuid: randomUUID(), namespace: 'tutorials' }));
  h.manifest = { version: 1, id: 'fixture-execution', revision: 1, key: 'AI_AUTHOR_AICORE_SERVICE_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-only', approvedAt: new Date(NOW - 3600000).toISOString(), expiresAt: new Date(NOW + approvalSeconds * 1000).toISOString() },
    provider: { id: 'provider', type: 'ai-core', environment: 'dev', resource: providerScope.serviceGuid },
    destinations: stores.map((value, index) => ({ id: `store-${index}`, type: 'credstore', environment: 'dev', resource: `${value.serviceGuid}/tutorials`, alias: 'AI_AUTHOR_AICORE_SERVICE_KEY' })),
    consumers: [{ id: 'runtime', type: 'runtime-app', environment: 'dev', resource: randomUUID(), destinations: ['store-0', 'store-1'], instances: ['instance-0', 'instance-1'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${scope.serviceGuid}/${scope.databaseSchema}/Secrets/${scope.secretId}`, alias: 'AI_AUTHOR_AICORE_SERVICE_KEY' }],
    continuity: { minimumOverlapSeconds: 30, drain: 'instance-reload' } };
  const REPO = 'fixture-org/execution', FILE = '.github/workflows/proof.yml', SHA = 'a'.repeat(40);
  if (github) {
    h.manifest.destinations.push({ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: REPO, alias: h.manifest.key });
    h.manifest.consumers.push({ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `${REPO}/${FILE}`, destinations: ['github'], instances: ['workflow'] });
    h.manifest.continuity.drain = 'stable-ci-queue';
  }
  const common = { manifest: h.manifest, runId: h.runId, references: h.references, now: h.now };
  const db = { tx: fn => cds.db.tx(fn) }, owns = vi.fn(async () => true);
  const admission = { db, scope, verifyBinding: vi.fn(async () => true), assertOwnership: owns, authorizeRead: vi.fn(async () => true), targetId: 'tracking' };
  const identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 };
  h.lease = { identity, assertOwned: owns, renew: vi.fn(async ({ seconds }) => ({ identity, expiresAt: new Date(h.clock + seconds * 1000).toISOString() })), release: vi.fn() };
  h.providerJournal = createCredentialProviderJournalStore({ ...admission, ...common, executionApproval: () => h.currentApproval, verifyProviderScope: async () => true, provider: { runId: h.runId, manifestIdentity: manifestIdentity(h.manifest),
    cfApi: 'https://api.cf.eu10-005.hana.ondemand.com', native: providerScope,
    pins: { servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID() }, references: h.references } });
  const keys = new Map(), active = { old: true, replacement: true }, material = new Map();
  for (const role of ['old', 'replacement']) {
    keys.set(providerScope[`${role}KeyGuid`], { guid: providerScope[`${role}KeyGuid`], type: 'key', relationships: { service_instance: { data: { guid: providerScope.serviceGuid } } }, last_operation: { state: 'succeeded' } });
    material.set(h.references[role], { keyGuid: providerScope[`${role}KeyGuid`], serviceGuid: providerScope.serviceGuid, credentials: {
      'credential-type': 'binding-secret', clientid: `fixture-${role}-client`, clientsecret: `fixture-${role}-private`, url: 'https://fictional.authentication.eu10.hana.ondemand.com',
      serviceurls: { AI_API_URL: 'https://api.ai.fictional.ml.hana.ondemand.com' } } });
  }
  h.value = reference => JSON.stringify(material.get(reference).credentials);
  h.values = [h.value(h.references.old), h.value(h.references.old)]; h.cached = [h.values[0], h.values[0]];
  h.active = active;
  const providerClient = { scope: providerScope,
    readSnapshot: async () => ({ service: { guid: providerScope.serviceGuid, type: 'managed', relationships: { space: { data: { guid: providerScope.spaceGuid } } } }, keys: structuredClone([...keys.values()]) }),
    deleteKey: vi.fn(async key => {
      if (!await h.providerJournal.reserveDeletion(key)) throw new CoordinationError('AICORE_DELETE_UNCERTAIN');
      keys.delete(key); active[key === providerScope.oldKeyGuid ? 'old' : 'replacement'] = false;
      await h.providerJournal.recordJob(key, randomUUID());
    }), isWorkQuiescent: async () => (await h.providerJournal.read()).attempts.every(item => item.jobGuid !== null) };
  h.providerClient = providerClient;
  h.providerFetch = vi.fn(async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      const role = options.body.get('client_id') === 'fixture-old-client' ? 'old' : 'replacement';
      expect(options.body.get('client_secret')).toBe(`fixture-${role}-private`);
      return active[role] ? Response.json({ access_token: `fixture-${role}-access` }) : Response.json({ error: 'invalid_client' }, { status: 401 });
    }
    return Response.json({ resources: [] });
  });
  h.clients = stores.map((value, index) => ({ scope: value,
    read: async () => ({ value: h.values[index], etag: `"${h.etags[index]}"`, attributes: {} }),
    update: vi.fn(async (_alias, value, version) => {
      expect(version).toBe(`"${h.etags[index]}"`);
      const row = await cds.db.run(SELECT.one.from(RUNS).where({ runId: h.runId }));
      expect(JSON.parse(row.checkpoint).pending).toMatchObject({ targetId: `store-${index}`, mayHaveExecuted: true });
      h.values[index] = value; h.etags[index] = randomUUID(); h.writes[index]++;
      if (h.failAfterWrite) { h.failAfterWrite = false; throw new Error('fixture-private-lost-reply'); }
    }) }));
  const keypair = generateKeyPairSync('ed25519');
  h.instances = [0, 1].map(index => ({ id: `instance-${index}`, incarnation: randomUUID(), cacheEpoch: randomUUID(), poolEpoch: randomUUID() }));
  h.probe = vi.fn(async ticket => {
    const index = h.instances.findIndex(item => item.id === ticket.instance.id);
    const body = await buildRuntimeCredentialProof({ ticket, observedInstance: h.instances[index], cachedMaterial: h.cached[index],
      authenticate: async () => Object.keys(active).some(role => active[role] && h.cached[index] === h.value(h.references[role])), isDrained: async () => true, now: h.now });
    return { body, token: sign(null, Buffer.from(JSON.stringify(body)), keypair.privateKey).toString('base64url') };
  });
  h.authorizeAction = vi.fn(async () => h.accepted);
  h.readObservation = vi.fn(async () => ({ version: 1, observedAt: h.now().toISOString(), provider: h.manifest.provider,
    destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] }));
  h.options = { ...common, lease: h.lease, readObservation: h.readObservation, authorizeAction: h.authorizeAction,
    initialize: async () => h.providerJournal.initialize(), supervision: { requestSeconds: 5, heartbeatSeconds: 10 },
    bindings: { runStore: admission, tracking: { tracking: { ...admission, readProviderMetadata: async reference => ({ reference, expiresAt: null, verifiedAt: h.now().toISOString(), proofReference: randomUUID() }) } },
      provider: { client: providerClient, readMaterial: async ref => structuredClone(material.get(ref)), assertAdmission: async () => true, fetcher: h.providerFetch },
      destinations: Object.fromEntries(h.clients.map((client, index) => [`store-${index}`, { client, readMaterial: async ref => h.value(ref) }])),
      consumers: { runtime: { client: { verifyScope: async () => true, readInstances: async () => structuredClone(h.instances), probe: h.probe },
        readMaterial: async ref => h.value(ref), verifyAuthenticatedResponse: async ({ token, body }) => verify(null, Buffer.from(JSON.stringify(body)), keypair.publicKey, Buffer.from(token, 'base64url')) } } } };
  if (github) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const resolver = createLocalJWKSet({ keys: [{ ...pair.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }] });
    const receiver = createGitHubProofReceiver({ receiverOrigin: 'https://fixture-runner.example.test', authorize: async () => true,
      verifier: createGitHubOIDCVerifier({ keyResolver: resolver, now: h.now }), now: h.now }); receivers.push(receiver);
    const pins = { repository: REPO, repositoryId: '101', ownerId: '202', workflowRef: `${REPO}/${FILE}@refs/heads/DEV`, workflowSha: SHA, sha: SHA, ref: 'refs/heads/DEV',
      subject: `repo:${REPO}:ref:refs/heads/DEV`, runId: null, runAttempt: null, runnerEnvironment: 'github-hosted', environment: null, jobWorkflowRef: null, jobWorkflowSha: null };
    h.proofStore = createCredentialProofJournalStore({ ...admission, ...common, executionApproval: () => h.currentApproval, github: { repository: REPO, repositoryId: '101', ownerId: '202', workflows: [FILE] }, verifyGitHubScope: async () => true });
    h.runJournal = createGitHubRunJournal({ scope: h.proofStore.scope, storage: h.proofStore, assertLease: owns, journal: async () => {} });
    const jobs = new Map(); let count = 303; h.githubValue = h.value(h.references.old); h.githubUpdatedAt = BEFORE; h.githubWrites = 0;
    const githubClient = { scope: { repository: REPO, repositoryId: '101', ownerId: '202' }, verifySources: async () => {},
      secretMetadata: async () => ({ name: h.manifest.key, updatedAt: h.githubUpdatedAt }), listRuns: async () => [],
      updateSecret: async (_alias, value) => { h.githubValue = value; h.githubUpdatedAt = h.now().toISOString(); h.githubWrites++; if (h.githubUncertain) throw new Error('fixture-private-github-response-lost'); },
      dispatch: async (_file, _ref, ticket) => { const id = String(count++); jobs.set(id, { ticket, complete: false, conclusion: null }); return { runId: id, runAttempt: '1' }; },
      run: async id => ({ id: Number(id), run_attempt: 1, repository: { full_name: REPO, id: 101, owner: { id: 202 } }, path: FILE, head_sha: SHA, head_branch: 'DEV', event: 'workflow_dispatch',
        display_title: `Credential coordination proof ${jobs.get(id).ticket.requestId}`, status: jobs.get(id).complete ? 'completed' : 'queued', conclusion: jobs.get(id).conclusion }) };
    const waitForRun = async id => {
      const job = jobs.get(id), ticket = job.ticket;
      const token = await new SignJWT({ repository: REPO, repository_id: '101', repository_owner_id: '202', workflow_ref: pins.workflowRef, workflow_sha: SHA, sha: SHA, ref: pins.ref,
        run_id: id, run_attempt: '1', runner_environment: 'github-hosted', event_name: 'workflow_dispatch', ref_type: 'branch', iss: 'https://token.actions.githubusercontent.com',
        aud: ticket.audience, sub: pins.subject, iat: Math.floor(h.clock / 1000), nbf: Math.floor(h.clock / 1000) - 5, exp: Math.floor(h.clock / 1000) + 240, jti: randomUUID() })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(pair.privateKey);
      const body = await buildGitHubCredentialProof({ ticket, secret: h.githubValue, probe: async () => Object.keys(active).some(role => active[role] && h.githubValue === h.value(h.references[role])), now: h.now });
      try { await receiver.submit(ticket.requestId, token, body); job.conclusion = 'success'; }
      catch (error) { job.conclusion = 'failure'; throw error; }
      finally { job.complete = true; }
    };
    const binding = { client: githubClient, receiver, github: pins, sources: { workflow: FILE, ref: pins.ref, sha: SHA, files: { [FILE]: SHA } },
      readMaterial: async ref => h.value(ref), runJournal: h.runJournal, journal: async () => {}, assertLease: owns,
      assertExclusiveWriter: async () => true, assertAdmissionClosed: async () => true, waitForRun };
    h.options.bindings.destinations.github = binding; h.options.bindings.consumers.ci = binding;
    h.options.initialize = async () => { await h.providerJournal.initialize(); await h.proofStore.initialize(); };
  }
  await cds.db.run(INSERT.into(SECRETS).entries({ ID: scope.secretId, key: h.manifest.key, kind: 'service-key', lastRotatedAt: BEFORE, rotationOwner: 'original@example.test' }));
  h.create = () => createPreparedCoordinatedExecution(h.options); h.execution = h.create();
  h.reload = () => { h.cached = [...h.values]; for (const instance of h.instances) { instance.cacheEpoch = randomUUID(); instance.poolEpoch = randomUUID(); } };
  h.secret = () => cds.db.run(SELECT.one.from(SECRETS).where({ ID: scope.secretId }));
  h.approval = () => ({ runId: h.runId, manifestIdentity: manifestIdentity(h.manifest), reference: randomUUID(), approvedAt: h.now().toISOString(), expiresAt: new Date(h.clock + 300000).toISOString() });
  h.command = action => runCommand([`--${action}`, h.runId], { createExecution: async () => h.execution, getRetirementApproval: async () => h.approval() });
  h.cutover = async () => {
    await expect(h.command('apply')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    h.reload(); h.execution = h.create(); return h.command('resume');
  };
  return h;
}

describe('coordinated native-adapter execution', () => {
  it('propagates every destination, blocks on real cached material, resumes, reconciles metadata and retires with post-checks', async () => {
    const h = await harness(); await h.cutover();
    expect(h.writes).toEqual([1, 1]); expect((await h.secret()).lastRotatedAt).toBe(h.now().toISOString());
    expect((await h.execution.status()).state.phase).toBe('cutover-verified'); expect(h.active.old).toBe(true);
    h.clock += 30001; const result = await h.command('retire');
    expect(result).toMatchObject({ phase: 'completed', completionRecorded: true, operationalReady: false });
    expect(h.active).toEqual({ old: false, replacement: true }); expect(h.providerClient.deleteKey).toHaveBeenCalledTimes(1);
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
    expect((await h.providerJournal.read()).attempts).toHaveLength(1); expect(h.lease.release).not.toHaveBeenCalled();
    const status = await h.execution.status(); expect(status.revision).toBeGreaterThan(20);
    expect(JSON.stringify(status)).not.toContain('fixture-old-private'); expect(JSON.stringify(status)).not.toContain('fixture-replacement-private');
  });
  it('settles a committed store write after runner reconstruction without repeating it', async () => {
    const h = await harness(); h.failAfterWrite = true;
    await expect(h.execution.apply()).rejects.toThrow(); expect(h.writes).toEqual([1, 0]);
    expect((await h.execution.status()).state.pending.targetId).toBe('store-0');
    h.execution = h.create(); await expect(h.execution.resume()).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    expect(h.writes).toEqual([1, 1]); h.reload(); h.execution = h.create(); await h.execution.resume();
    expect(h.writes).toEqual([1, 1]); expect(h.active.old).toBe(true);
  });
  it('keeps tracking unchanged until both runtime peers prove replacement and prevents premature retirement', async () => {
    const h = await harness(); await expect(h.execution.apply()).rejects.toThrow();
    h.cached[0] = h.values[0]; h.execution = h.create(); await expect(h.execution.resume()).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    expect((await h.secret()).lastRotatedAt).toBe(BEFORE); expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
  });
  it('revalidates stale destinations at retirement without repairing them', async () => {
    const h = await harness(); await h.cutover(); h.clock += 30001; h.values[1] = h.value(h.references.old);
    await expect(h.execution.retire(h.approval())).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.writes).toEqual([1, 1]); expect(h.active.old).toBe(true); expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
  });
  it('requires separate retirement approval and elapsed overlap', async () => {
    const h = await harness(); await h.cutover();
    expect((await h.execution.retire()).blockers.map(item => item.code)).toContain('RETIREMENT_APPROVAL_REQUIRED');
    expect((await h.execution.retire(h.approval())).blockers.map(item => item.code)).toContain('OVERLAP_NOT_ELAPSED');
    expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
  });
  it('denies unaccepted execution before writing a run or accessing adapters', async () => {
    const h = await harness(); h.accepted = false;
    await expect(h.execution.apply()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.writes).toEqual([0, 0]); expect(h.providerFetch).not.toHaveBeenCalled();
    expect(await cds.db.run(SELECT.one.from(RUNS).where({ runId: h.runId }))).toBeUndefined();
  });
  it('checks scope again during propagation and stops remaining writes after drift', async () => {
    const h = await harness(); const update = h.clients[0].update.getMockImplementation();
    h.clients[0].update.mockImplementation(async (...args) => { await update(...args); h.manifest.consumers[0].instances.push('unapproved-instance'); });
    await expect(h.execution.apply()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.writes).toEqual([1, 0]); expect(h.active.old).toBe(true);
  });
  it('refuses unsupported or missing adapter bindings before execution', async () => {
    const h = await harness(); delete h.options.bindings.destinations['store-1'];
    expect(h.create).toThrow(); expect(h.writes).toEqual([0, 0]);
    expect(() => createCoordinatedExecution({ ...h.options, adapters: {}, runStore: { load: vi.fn(), save: vi.fn() }, getExecutionApproval: async () => undefined })).toThrow();
  });
  it('rolls every destination back, verifies restored peers and tracking before removing the unused replacement', async () => {
    const h = await harness(); await h.cutover();
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    expect(h.values).toEqual([h.value(h.references.old), h.value(h.references.old)]); expect(h.active.replacement).toBe(true);
    expect((await h.secret()).lastRotatedAt).not.toBe(BEFORE);
    h.reload(); h.execution = h.create(); const result = await h.command('resume');
    expect(result.phase).toBe('rolled-back'); expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
    expect((await h.secret()).rotationOwner).toBe('original@example.test');
    expect(h.active).toEqual({ old: true, replacement: false }); expect(h.writes).toEqual([2, 2]);
    expect(h.providerClient.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('keeps irreversible retirement during a failed final check and resumes forward without deleting either key again', async () => {
    const h = await harness(); await h.cutover(); h.clock += 30001;
    const probe = h.probe.getMockImplementation(); let fail = true;
    h.probe.mockImplementation(async ticket => {
      if (!h.active.old && fail) { fail = false; throw new Error('fixture-private-final-failure'); }
      return probe(ticket);
    });
    await expect(h.command('retire')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_INVALID' });
    expect((await h.execution.status()).state).toMatchObject({ phase: 'recovery-required', retiredAt: h.now().toISOString() });
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
    h.execution = h.create(); expect((await h.command('resume')).phase).toBe('completed');
    expect(h.active).toEqual({ old: false, replacement: true }); expect(h.providerClient.deleteKey).toHaveBeenCalledTimes(1);
  });
  it('settles a lost native checkpoint acknowledgement by exact read-back, not by repeating the store write', async () => {
    const h = await harness(); let lose = true;
    h.options.bindings.runStore = { ...h.options.bindings.runStore, db: { tx: async fn => {
      let committed = false;
      const result = await cds.db.tx(tx => fn({ run: async query => {
        if (query.UPDATE?.entity?.ref?.[0] === RUNS && JSON.parse(query.UPDATE.data.checkpoint).receipts.some(item => item.operation === 'destination-new')) committed = true;
        return tx.run(query);
      } }));
      if (committed && lose) { lose = false; throw new Error('fixture-private-save-response-lost'); }
      return result;
    } } };
    h.execution = h.create(); await expect(h.command('apply')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    expect(lose).toBe(false); expect(h.writes).toEqual([1, 1]);
    h.reload(); h.execution = h.create(); expect((await h.command('resume')).phase).toBe('cutover-verified');
    expect(h.writes).toEqual([1, 1]);
  });
  it('fences a suspended native operation after heartbeat loss and prevents its late continuation from starting writes', async () => {
    const h = await harness(); let finish, began, nativeSignal;
    const started = new Promise(resolve => { began = resolve; });
    h.providerFetch.mockImplementationOnce((_url, options) => new Promise(resolve => { nativeSignal = options.signal; finish = resolve; began(); }));
    vi.useFakeTimers();
    try {
      const pending = h.command('apply'), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      await started; h.lease.renew.mockRejectedValue(new Error('fixture-private-heartbeat-failure'));
      await vi.advanceTimersByTimeAsync(10000); await rejected;
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true });
      expect(nativeSignal.aborted).toBe(true);
      finish(Response.json({ access_token: 'fixture-old-access' })); await vi.advanceTimersByTimeAsync(0);
      expect(h.writes).toEqual([0, 0]); expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
      await expect(h.command('resume')).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
    } finally { vi.useRealTimers(); }
  });
  it('does not permit concurrent commands on the same runner while an adapter is pending', async () => {
    const h = await harness(); let finish, began;
    const started = new Promise(resolve => { began = resolve; });
    h.providerFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; began(); }));
    const pending = h.command('apply'), failedCache = expect(pending).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    await started; await expect(h.command('resume')).rejects.toMatchObject({ code: 'LEASE_ACTION_BUSY' });
    finish(Response.json({ access_token: 'fixture-old-access' })); await failedCache; expect(h.writes).toEqual([1, 1]);
  });
  it('inherits a worker boundary and cannot renew or start later writes after that worker aborts', async () => {
    const h = await harness(), parent = new AbortController(); let finish, began;
    const started = new Promise(resolve => { began = resolve; });
    h.execution.bindExecutionBoundary({ signal: parent.signal, assertAdmission: async () => true });
    h.providerFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; began(); }));
    vi.useFakeTimers();
    try {
      const pending = h.command('apply'), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      await started; parent.abort(); await rejected; const renewed = h.lease.renew.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000); expect(h.lease.renew).toHaveBeenCalledTimes(renewed);
      finish(Response.json({ access_token: 'fixture-old-access' })); await vi.advanceTimersByTimeAsync(0);
      expect(h.writes).toEqual([0, 0]); expect(h.execution.supervisionStatus().fenced).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('keeps the standalone command unregistered and rejects caller-selected bypass flags before host access', async () => {
    const createExecution = vi.fn();
    await expect(runCommand(['--apply', randomUUID()])).rejects.toMatchObject({ code: 'COORDINATED_RUNNER_NOT_REGISTERED' });
    await expect(runCommand(['--apply', randomUUID(), '--force'], { createExecution })).rejects.toMatchObject({ code: 'INVALID_COORDINATION_STAGE' });
    expect(createExecution).not.toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('drives Credential Store, GitHub signed consumer proofs/drain, both runtime peers, native tracking/journals and provider retirement together', async () => {
    const h = await harness({ github: true }); await h.cutover();
    expect(h.githubWrites).toBe(1); expect(h.githubValue).toBe(h.value(h.references.replacement));
    h.clock += 30001; expect((await h.command('retire')).phase).toBe('completed');
    const history = await h.proofStore.read(h.proofStore.scope);
    expect(history.pendingRequestIds).toEqual([]); expect(history.trackedRunIds.length).toBeGreaterThan(3);
    expect(JSON.stringify(history)).not.toContain('fixture-replacement-private');
    expect(h.active).toEqual({ old: false, replacement: true }); expect(h.writes).toEqual([1, 1]); expect(h.githubWrites).toBe(1);
  });
  it('resumes an uncertain committed GitHub update using a fresh signed consumer proof without rewriting it', async () => {
    const h = await harness({ github: true }); h.githubUncertain = true;
    await expect(h.command('apply')).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
    expect(h.githubWrites).toBe(1); h.githubUncertain = false; h.reload(); h.execution = h.create();
    expect((await h.command('resume')).phase).toBe('cutover-verified'); expect(h.githubWrites).toBe(1); expect(h.active.old).toBe(true);
  });
  it('rolls back a partial cutover without first loading replacement into a stale runtime', async () => {
    const h = await harness(); await expect(h.command('apply')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    expect(h.cached).toEqual([h.value(h.references.old), h.value(h.references.old)]);
    expect((await h.command('rollback')).phase).toBe('rolled-back');
    expect(h.writes).toEqual([2, 2]); expect((await h.secret()).lastRotatedAt).toBe(BEFORE);
    expect(h.active).toEqual({ old: true, replacement: false });
  });
  it('recognizes terminal success immediately when resuming the final rollback deletion receipt', async () => {
    const h = await harness(); await h.cutover();
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); h.reload();
    let fail = true;
    h.options.bindings.runStore = { ...h.options.bindings.runStore, db: { tx: fn => cds.db.tx(tx => fn({ run: query => {
      if (fail && query.UPDATE?.entity?.ref?.[0] === RUNS && JSON.parse(query.UPDATE.data.checkpoint).phase === 'rolled-back') {
        fail = false; throw new Error('fixture-private-final-save-failed');
      }
      return tx.run(query);
    } })) } };
    h.execution = h.create(); await expect(h.command('resume')).rejects.toMatchObject({ code: 'RUN_STORE_UNAVAILABLE' });
    expect((await h.execution.status()).state.pending.operation).toBe('remove-unused-replacement');
    h.execution = h.create(); expect((await h.command('resume')).phase).toBe('rolled-back');
    expect(h.providerClient.deleteKey).toHaveBeenCalledTimes(1); expect(h.active.old).toBe(true);
  });
  it('keeps an abort-ignoring native probe registered after adapter-local proof expiry and forbids another session', async () => {
    const h = await harness(); let finish, began, nativeSignal;
    const started = new Promise(resolve => { began = resolve; });
    h.probe.mockImplementationOnce((_ticket, options) => new Promise(resolve => { nativeSignal = options.signal; finish = resolve; began(); }));
    vi.useFakeTimers(); vi.setSystemTime(NOW); Object.defineProperty(h, 'clock', { get: () => Date.now() });
    try {
      const pending = h.command('apply'), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      await started; await vi.advanceTimersByTimeAsync(120001); await rejected;
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 1 });
      expect(nativeSignal.aborted).toBe(true);
      await expect(h.command('resume')).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      finish({ body: {}, token: 'fixture-late-invalid-proof' }); await vi.advanceTimersByTimeAsync(0);
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 0 }); expect(h.writes).toEqual([1, 1]);
      expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('delivers successive branded approval renewals to native stores, journals and proofs across expiry during a step', async () => {
    const h = await harness({ github: true, approvalSeconds: 1 });
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const resolver = createLocalJWKSet({ keys: [{ ...pair.publicKey.export({ format: 'jwk' }), kid: 'renewal', alg: 'RS256', use: 'sig' }] });
    const authority = createExecutionRenewalVerifier({ issuer: 'https://fixture-authority.example.test', audience: 'fixture-execution',
      keyResolver: resolver, executionIdentity: h.lease.identity, now: h.now });
    let issued = 0;
    h.options.getExecutionApproval = async () => {
      if (h.clock < NOW + 1000) return undefined;
      if (!h.currentApproval || Date.parse(h.currentApproval.renewal.expiresAt) <= h.clock) {
        const seconds = Math.floor(h.clock / 1000);
        const token = await new SignJWT({ iss: 'https://fixture-authority.example.test', aud: 'fixture-execution', sub: h.lease.identity.actorId,
          iat: seconds, nbf: seconds, exp: seconds + 5, jti: randomUUID(), purpose: 'renew-credential-execution', runId: h.runId,
          manifestIdentity: manifestIdentity(h.manifest), approvalReference: h.manifest.approval.reference, approvalOwner: h.manifest.owner,
          leaseId: h.lease.identity.leaseId, leaseEpoch: h.lease.identity.leaseEpoch })
          .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'renewal' }).sign(pair.privateKey);
        h.currentApproval = { renewal: await authority(token, { manifest: h.manifest, runId: h.runId }), identity: h.lease.identity }; issued++;
      }
      return h.currentApproval;
    };
    const fetcher = h.providerFetch.getMockImplementation(), update = h.clients[0].update.getMockImplementation();
    h.providerFetch.mockImplementationOnce(async (...args) => { h.clock += 2000; return fetcher(...args); });
    h.clients[0].update.mockImplementationOnce(async (...args) => { await update(...args); h.clock += 8000; });
    h.execution = h.create(); await h.cutover(); h.clock += 30001;
    expect((await h.command('retire')).phase).toBe('completed'); expect(issued).toBeGreaterThanOrEqual(3);
    expect(h.githubWrites).toBe(1); expect(h.active).toEqual({ old: false, replacement: true });
  });
  it('never retries or abandons an uncertain GitHub write merely because a fresh proof still observes original', async () => {
    const h = await harness({ github: true });
    h.options.bindings.destinations.github.client.updateSecret = async () => { h.githubWrites++; throw new Error('fixture-private-uncertain-update'); };
    h.execution = h.create(); await expect(h.command('apply')).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
    await expect(h.command('resume')).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.githubWrites).toBe(1); expect((await h.execution.status()).state.pending).toMatchObject({ targetId: 'github', mayHaveExecuted: true });
    expect(h.active).toEqual({ old: true, replacement: true }); expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
  });
  it('preserves an unrelated destination value during rollback instead of overwriting it', async () => {
    const h = await harness(); await h.cutover(); h.values[0] = 'fixture-unrelated-private-value';
    await expect(h.command('rollback')).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.values[0]).toBe('fixture-unrelated-private-value'); expect(h.writes).toEqual([1, 1]);
    expect(h.providerClient.deleteKey).not.toHaveBeenCalled();
  });
  it('finishes a resumed pending cleanup without rerunning terminal operations', async () => {
    const h = await harness(); await h.cutover(); h.clock += 30001; let fail = true;
    h.options.bindings.runStore = { ...h.options.bindings.runStore, db: { tx: fn => cds.db.tx(tx => fn({ run: query => {
      if (fail && query.UPDATE?.entity?.ref?.[0] === RUNS && JSON.parse(query.UPDATE.data.checkpoint).phase === 'completed') {
        fail = false; throw new Error('fixture-private-completion-save-failed');
      }
      return tx.run(query);
    } })) } };
    h.execution = h.create(); await expect(h.command('retire')).rejects.toMatchObject({ code: 'RUN_STORE_UNAVAILABLE' });
    expect((await h.execution.status()).state.pending.operation).toBe('cleanup');
    h.execution = h.create(); expect((await h.command('resume')).phase).toBe('completed');
    expect(h.providerClient.deleteKey).toHaveBeenCalledTimes(1); expect(h.active.replacement).toBe(true);
  });
  it('tracks a hung authentication verifier beyond local proof expiry instead of treating its late result as settled', async () => {
    const h = await harness(); let finish, began;
    const started = new Promise(resolve => { began = resolve; });
    h.options.bindings.consumers.runtime.verifyAuthenticatedResponse = () => new Promise(resolve => { finish = resolve; began(); });
    h.execution = h.create(); vi.useFakeTimers(); vi.setSystemTime(NOW); Object.defineProperty(h, 'clock', { get: () => Date.now() });
    try {
      const pending = h.command('apply'), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      await started; await vi.advanceTimersByTimeAsync(120001); await rejected;
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 1 });
      await expect(h.command('resume')).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      finish(true); await vi.advanceTimersByTimeAsync(0);
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 0 }); expect(h.active.old).toBe(true);
      expect((await h.execution.status()).state.receipts.some(item => item.operation === 'consumer-new')).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('tracks delayed GitHub journal persistence after proof expiry and never dispatches its late request', async () => {
    const h = await harness({ github: true }); let finish, began;
    const started = new Promise(resolve => { began = resolve; }), record = h.runJournal.record;
    h.runJournal.record = async value => { if (value.phase === 'dispatch-requested') await new Promise(resolve => { finish = resolve; began(); }); return record(value); };
    const dispatch = vi.fn(h.options.bindings.destinations.github.client.dispatch); h.options.bindings.destinations.github.client.dispatch = dispatch;
    h.execution = h.create(); vi.useFakeTimers(); vi.setSystemTime(NOW); Object.defineProperty(h, 'clock', { get: () => Date.now() });
    try {
      const pending = h.command('apply'), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      await started; await vi.advanceTimersByTimeAsync(120001); await rejected;
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 1 });
      await expect(h.command('resume')).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
      finish(); await vi.advanceTimersByTimeAsync(0);
      expect(h.execution.supervisionStatus()).toMatchObject({ fenced: true, pendingWork: 0 });
      expect(dispatch).not.toHaveBeenCalled(); expect(h.githubWrites).toBe(0); expect(h.active.old).toBe(true);
      expect((await h.proofStore.read(h.proofStore.scope)).pendingRequestIds).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});
