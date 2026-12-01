import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { createLocalJWKSet, SignJWT } from 'jose';
import { serviceKeyCfFixture } from '../fixtures/service-key-cf.mjs';
import { createServiceKeyWorkerControlClient, runServiceKeyWorkerOnce, startServiceKeyWorker } from '../../scripts/lib/service-key-job-worker.mjs';
import { createPreparedCoordinatedExecution } from '../../scripts/lib/credential-coordinated-execution.mjs';
import { createAiCoreCfClient } from '../../scripts/lib/credential-aicore-cf-client.mjs';
import { createCredentialProofJournalStore } from '../../scripts/lib/credential-proof-journal-store.mjs';
import { createGitHubRunJournal } from '../../scripts/lib/credential-github-run-journal.mjs';
import { createGitHubProofReceiver, createGitHubOIDCVerifier, buildGitHubCredentialProof } from '../../scripts/lib/credential-github-proof.mjs';
import { validateCredentials, probeCredentials } from '../../scripts/credential-rotation.mjs';

const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); vi.stubEnv('VCAP_SERVICES', '{}');
let receivers = [];
afterAll(() => { receivers.forEach(receiver => receiver.close()); network.mockRestore(); vi.unstubAllEnvs(); });
cds.test('serve', '--project', '.', '--in-memory');
const ADMIN = { id: 'admin@example.test', roles: ['Admin'] }, WORKER = { id: 'worker', roles: ['system-user', 'CredentialRotationWorker'] };
const NS = 'com.sap.developers.ims.', { SELECT, INSERT, DELETE } = cds.ql;
beforeEach(async () => { for (const name of ['ServiceKeyRotationJobs', 'ServiceKeyRotationTargets', 'CredentialRotationProofJournals', 'CredentialRotationProviderJournals', 'CredentialRotationTracking', 'CredentialRotationRuns', 'Secrets']) await DELETE.from(NS + name); });
async function invoke(service, user, event, data = {}) { const srv = await cds.connect.to(service); return srv.tx({ user }, tx => tx.send({ event, data })); }

async function fixture() {
  const h = serviceKeyCfFixture(); h.optionsCF = h.options; h.admitted = true; h.loseReservation = false; h.loseAccepted = false; h.acceptedWrites = 0;
  h.control = createServiceKeyWorkerControlClient({ baseUrl: 'https://fixture-control.example.test/credential-worker/', tokenProvider: async () => 'fixture-control-token',
    fetcher: async (url, options) => {
      expect(options.headers.authorization).toBe('Bearer fixture-control-token');
      const event = new URL(url).pathname.split('/').at(-1), data = JSON.parse(options.body);
      const result = await invoke('CredentialWorkerService', WORKER, event, data);
      if (event === 'reserveServiceKeyCreation' && result.reserved) { h.reserved = true; if (h.loseReservation) throw new Error('fixture-private-reservation-reply-lost'); }
      if (event === 'recordServiceKeyJob' && data.event === 'creation-accepted') {
        h.accepted.push(data.jobGuid); h.acceptedWrites++; if (h.loseAccepted) { h.loseAccepted = false; throw new Error('fixture-private-job-write-reply-lost'); }
      }
      return Response.json(result == null ? { value: null } : result);
    } });
  await h.control.register(h.target);
  const request = await invoke('AdminService', ADMIN, 'requestServiceKeyRotation', { targetId: h.target.ID }); h.ID = request.ID;
  h.identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 };
  h.lease = { identity: h.identity, assertOwned: vi.fn(async () => true), renew: vi.fn(async ({ seconds }) => ({ identity: h.identity, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() })), release: vi.fn() };
  h.scope = { environment: 'dev', spaceGuid: h.target.spaceGuid, serviceGuid: randomUUID(), bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId: randomUUID() };
  await INSERT.into(NS + 'Secrets').entries({ ID: h.scope.secretId, key: 'AI_AUTHOR_AICORE_SERVICE_KEY', kind: 'service-key' });
  h.options = { control: h.control, assertAdmission: async () => h.admitted,
    acquireOwnership: async () => ({ lease: h.lease, getExecutionApproval: async () => undefined }),
    providerOptions: async () => h.optionsCF,
    createExecution: async (job, prepared) => execution(h, job, prepared) };
  return h;
}

async function execution(h, job, prepared) {
  const repo = 'fixture-org/key-rotation', file = '.github/workflows/proof.yml', sha = 'a'.repeat(40), alias = 'AI_AUTHOR_AICORE_SERVICE_KEY';
  const references = { old: h.target.oldKeyGuid, replacement: prepared.replacementKeyGuid };
  const manifest = { version: 1, id: 'fixture-admin-job', revision: 1, key: alias, owner: ADMIN.id,
    approval: { reference: job.ID, approvedAt: job.createdAt, expiresAt: new Date(Date.parse(job.createdAt) + 3600000).toISOString() },
    provider: { id: 'provider', type: 'ai-core', environment: 'dev', resource: h.target.serviceGuid },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: repo, alias }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `${repo}/${file}`, destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${h.scope.serviceGuid}/${h.scope.databaseSchema}/Secrets/${h.scope.secretId}`, alias }],
    continuity: { minimumOverlapSeconds: 30, drain: 'stable-ci-queue' } };
  const pins = { servicePlanGuid: h.target.servicePlanGuid, serviceOfferingGuid: h.target.serviceOfferingGuid, serviceBrokerGuid: h.target.serviceBrokerGuid };
  const native = createAiCoreCfClient({ scope: { environment: 'dev', spaceGuid: h.target.spaceGuid, serviceGuid: h.target.serviceGuid, oldKeyGuid: references.old, replacementKeyGuid: references.replacement },
    pins, cfApi: h.target.cfApi, tokenProvider: async () => 'fixture-cf-token', assertAccess: async () => true, verifyExternalWork: async () => true, fetcher: h.fetcher });
  const admission = { db: { tx: callback => cds.db.tx(callback) }, scope: h.scope, targetId: 'tracking', verifyBinding: async () => true, authorizeRead: async () => true, assertOwnership: async () => true };
  const storage = createCredentialProofJournalStore({ ...admission, manifest, runId: job.ID, github: { repository: repo, repositoryId: '101', ownerId: '202', workflows: [file] }, verifyGitHubScope: async () => true });
  const journal = createGitHubRunJournal({ scope: storage.scope, storage, assertLease: async () => true, journal: async () => {} });
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const resolver = createLocalJWKSet({ keys: [{ ...pair.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }] });
  const receiver = createGitHubProofReceiver({ receiverOrigin: 'https://fixture-worker.example.test', authorize: async () => true, verifier: createGitHubOIDCVerifier({ keyResolver: resolver }) }); receivers.push(receiver);
  const github = { repository: repo, repositoryId: '101', ownerId: '202', workflowRef: `${repo}/${file}@refs/heads/DEV`, workflowSha: sha, sha, ref: 'refs/heads/DEV',
    subject: `repo:${repo}:ref:refs/heads/DEV`, runId: null, runAttempt: null, runnerEnvironment: 'github-hosted', environment: null, jobWorkflowRef: null, jobWorkflowSha: null };
  let stored = JSON.stringify(h.credentials('old')), updatedAt = new Date().toISOString(), count = 303; const jobs = new Map();
  const client = { scope: { repository: repo, repositoryId: '101', ownerId: '202' }, verifySources: async () => {}, listRuns: async () => [],
    secretMetadata: async () => ({ name: alias, updatedAt }), updateSecret: async (_alias, value) => { stored = value; updatedAt = new Date().toISOString(); },
    dispatch: async (_file, _ref, ticket) => { const id = String(count++); jobs.set(id, { ticket, completed: false, conclusion: null }); return { runId: id, runAttempt: '1' }; },
    run: async id => ({ id: Number(id), run_attempt: 1, repository: { full_name: repo, id: 101, owner: { id: 202 } }, path: file, head_sha: sha, head_branch: 'DEV', event: 'workflow_dispatch',
      display_title: `Credential coordination proof ${jobs.get(id).ticket.requestId}`, status: jobs.get(id).completed ? 'completed' : 'queued', conclusion: jobs.get(id).conclusion }) };
  const binding = { client, receiver, github, sources: { workflow: file, ref: github.ref, sha, files: { [file]: sha } }, runJournal: journal, journal: async () => {},
    assertLease: async () => true, assertExclusiveWriter: async () => true, assertAdmissionClosed: async () => true,
    readMaterial: async ref => JSON.stringify(h.credentials(ref === references.old ? 'old' : 'new')),
    waitForRun: async id => {
      const entry = jobs.get(id), ticket = entry.ticket, seconds = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ repository: repo, repository_id: '101', repository_owner_id: '202', workflow_ref: github.workflowRef, workflow_sha: sha, sha, ref: github.ref,
        run_id: id, run_attempt: '1', runner_environment: 'github-hosted', event_name: 'workflow_dispatch', ref_type: 'branch', iss: 'https://token.actions.githubusercontent.com',
        aud: ticket.audience, sub: github.subject, iat: seconds, nbf: seconds - 5, exp: seconds + 240, jti: randomUUID() }).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(pair.privateKey);
      const body = await buildGitHubCredentialProof({ ticket, secret: stored,
        probe: async () => (await probeCredentials(validateCredentials(JSON.parse(stored)), { fetcher: h.fetcher })).authenticated });
      try { await receiver.submit(ticket.requestId, token, body); entry.conclusion = 'success'; } catch (error) { entry.conclusion = 'failure'; throw error; } finally { entry.completed = true; }
    } };
  return createPreparedCoordinatedExecution({ manifest, runId: job.ID, references, lease: h.lease, authorizeAction: async () => true,
    readObservation: async () => ({ version: 1, observedAt: new Date().toISOString(), provider: manifest.provider, destinations: manifest.destinations, consumers: manifest.consumers, tracking: manifest.tracking, gaps: [] }),
    initialize: async () => storage.initialize(),
    bindings: { runStore: admission, tracking: { tracking: { ...admission, readProviderMetadata: async reference => ({ reference, expiresAt: null, verifiedAt: new Date().toISOString(), proofReference: randomUUID() }) } },
      provider: { client: native, assertAdmission: async () => true, readMaterial: async ref => native.readKeyMaterial(ref), fetcher: h.fetcher },
      destinations: { github: binding }, consumers: { ci: binding } } });
}

describe('Admin request → privileged worker → native preparation → coordinated cutover', () => {
  it('uses real control/issuance/coordinator components and records cutover without retiring the original', async () => {
    const h = await fixture(); const result = await runServiceKeyWorkerOnce(h.options);
    expect(result).toMatchObject({ ID: h.ID, status: 'CUTOVER_VERIFIED', replacementKeyGuid: h.newGuid, retirementApproved: false });
    expect(h.posts).toBe(1); expect(h.keys.has(h.target.oldKeyGuid)).toBe(true); expect(h.lease.release).not.toHaveBeenCalled();
    const job = await SELECT.one.from(NS + 'ServiceKeyRotationJobs').where({ ID: h.ID }); expect(job.creationJobGuid).toBe(h.jobGuid);
    const run = await SELECT.one.from(NS + 'CredentialRotationRuns').where({ runId: h.ID }); expect(run.phase).toBe('cutover-verified');
    expect(JSON.stringify(job)).not.toContain('fixture-original-private'); expect(JSON.stringify(job)).not.toContain('fixture-new-private');
  });
  it('does not create a key when the requested scope is not admitted', async () => {
    const h = await fixture(); h.admitted = false;
    await expect(runServiceKeyWorkerOnce(h.options)).rejects.toMatchObject({ code: 'SCOPE_NOT_ADMITTED' });
    expect(h.posts).toBe(0); expect((await SELECT.one.from(NS + 'ServiceKeyRotationJobs').where({ ID: h.ID })).status).toBe('BLOCKED');
  });
  it('does not dispatch after a lost reservation acknowledgement', async () => {
    const h = await fixture(); h.loseReservation = true;
    await expect(runServiceKeyWorkerOnce(h.options)).rejects.toMatchObject({ code: 'CREATION_UNCERTAIN' }); expect(h.posts).toBe(0);
    const job = await SELECT.one.from(NS + 'ServiceKeyRotationJobs').where({ ID: h.ID }); expect(job.status).toBe('RECONCILIATION_REQUIRED'); expect(job.creationReservedAt).toBeTruthy();
  });
  it('retains a lost creation reply as unresolved without exposing native private error text', async () => {
    const h = await fixture(); h.losePost = true;
    const error = await runServiceKeyWorkerOnce(h.options).catch(error => error); expect(error.code).toBe('CREATION_UNCERTAIN'); expect(error.message).not.toContain('private');
    const job = await SELECT.one.from(NS + 'ServiceKeyRotationJobs').where({ ID: h.ID }); expect(job.status).toBe('RECONCILIATION_REQUIRED'); expect(job.creationJobGuid).toBeNull(); expect(h.posts).toBe(1);
  });
  it('settles an accepted-job metadata write by exact read-back without another write or key creation', async () => {
    const h = await fixture(); h.loseAccepted = true;
    expect((await runServiceKeyWorkerOnce(h.options)).status).toBe('CUTOVER_VERIFIED');
    expect(h.acceptedWrites).toBe(1); expect(h.posts).toBe(1);
  });
  it('runs the private queue consumer until stopped without touching provider state when idle', async () => {
    const controller = new AbortController(), report = vi.fn(), scope = vi.fn();
    const host = { control: { claim: vi.fn(async () => null), record: vi.fn(), reserveCreation: vi.fn() },
      providerOptions: scope, assertAdmission: scope, acquireOwnership: scope, createExecution: scope };
    await startServiceKeyWorker({ host, signal: controller.signal, report, sleep: async () => { controller.abort(); } });
    expect(host.control.claim).toHaveBeenCalledTimes(1); expect(scope).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
  });
});
