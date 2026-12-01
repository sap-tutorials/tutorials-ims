import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import cds from '@sap/cds';

const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
vi.stubEnv('VCAP_SERVICES', '{}');
// Registered first so CAP's later afterAll shuts its server/queues down before
// restoring network and binding state (Vitest afterAll hooks unwind in reverse).
afterAll(() => { network.mockRestore(); vi.unstubAllEnvs(); });
cds.test('serve', '--project', '.', '--in-memory');
const ADMIN = { id: 'admin@example.test', roles: ['Admin'] };
const WORKER = { id: 'worker', roles: ['system-user', 'CredentialRotationWorker'] };
const NS = 'com.sap.developers.ims.', TARGETS = NS + 'ServiceKeyRotationTargets', JOBS = NS + 'ServiceKeyRotationJobs';
const { SELECT, DELETE } = cds.ql;
beforeEach(async () => { await DELETE.from(JOBS); await DELETE.from(TARGETS); network.mockClear(); });
const metadata = () => ({ ID: randomUUID(), cfApi: 'https://api.cf.eu10-005.hana.ondemand.com', version: 1, environment: 'dev', profile: 'aicore',
  orgGuid: randomUUID(), spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID(),
  serviceName: 'fixture-aicore', keyName: 'fixture-original' });
async function call(service, user, event, data = {}) { const srv = await cds.connect.to(service); return srv.tx({ user }, tx => tx.send({ event, data })); }
const register = target => call('CredentialWorkerService', WORKER, 'registerServiceKeyTarget', target);
const enqueue = targetId => call('AdminService', ADMIN, 'requestServiceKeyRotation', { targetId });
const claim = (user = WORKER) => call('CredentialWorkerService', user, 'claimServiceKeyJob');
const record = (job, event, fields = {}, user = WORKER) => call('CredentialWorkerService', user, 'recordServiceKeyJob', { ID: job.ID, claimId: job.claimId, event, ...fields });

describe('Admin service-key requests and private worker claims', () => {
  it('enqueues a metadata-only job and exposes safe Admin status without running the provider', async () => {
    const target = metadata(); await register(target); const request = await enqueue(target.ID);
    expect(request.status).toBe('QUEUED'); const row = await SELECT.one.from(JOBS).where({ ID: request.ID });
    expect(row.requestedBy).toBe(ADMIN.id); expect(JSON.parse(row.targetSnapshot)).toEqual(target);
    const admin = await cds.connect.to('AdminService'); const publicRow = await admin.tx({ user: ADMIN }, tx => tx.read('ServiceKeyRotationJobs', request.ID));
    expect(publicRow.status).toBe('QUEUED'); expect(publicRow).not.toHaveProperty('targetSnapshot'); expect(publicRow).not.toHaveProperty('claimId');
    expect(network).not.toHaveBeenCalled();
  });
  it('restricts requesting to Admin and claiming to a technical worker with the dedicated role', async () => {
    const target = metadata(); await register(target);
    await expect(call('AdminService', { id: 'ordinary', roles: [] }, 'requestServiceKeyRotation', { targetId: target.ID })).rejects.toMatchObject({ code: 403 });
    for (const user of [ADMIN, { id: 'machine', roles: ['system-user'] }, { id: 'named', roles: ['CredentialRotationWorker'] }]) {
      await expect(claim(user)).rejects.toMatchObject({ code: 403 });
    }
    expect(await SELECT.from(JOBS)).toEqual([]); expect(network).not.toHaveBeenCalled();
  });
  it('prevents Admin CRUD from registering targets or inventing job status', async () => {
    const admin = await cds.connect.to('AdminService');
    await expect(admin.tx({ user: ADMIN }, tx => tx.create('ServiceKeyRotationTargets').entries(metadata()))).rejects.toMatchObject({ code: 405 });
    await expect(admin.tx({ user: ADMIN }, tx => tx.create('ServiceKeyRotationJobs').entries({ ID: randomUUID(), status: 'CUTOVER_VERIFIED' }))).rejects.toMatchObject({ code: 405 });
    const worker = await cds.connect.to('CredentialWorkerService'); expect(Object.keys(worker.entities)).toEqual([]);
  });
  it('atomically allows only one active request and one worker claim', async () => {
    const target = metadata(); await register(target);
    const requested = await Promise.allSettled([enqueue(target.ID), enqueue(target.ID)]);
    expect(requested.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    const claimed = await Promise.all([claim(), claim({ ...WORKER, id: 'other-worker' })]);
    expect(claimed.filter(Boolean)).toHaveLength(1); expect((await SELECT.from(JOBS))).toHaveLength(1);
  });
  it('enforces physical-target uniqueness even for concurrent registrations with different IDs', async () => {
    const original = metadata(), other = { ...original, ID: randomUUID() };
    const results = await Promise.allSettled([register(original), register(other)]);
    expect(results.filter(value => value.status === 'fulfilled')).toHaveLength(1); expect(await SELECT.from(TARGETS)).toHaveLength(1);
  });
  it('does not grant creation twice and binds accepted jobs immutably to the original worker', async () => {
    const target = metadata(); await register(target); await enqueue(target.ID); let job = await claim();
    job = await record(job, 'original-verified');
    const reserve = () => call('CredentialWorkerService', WORKER, 'reserveServiceKeyCreation', { ID: job.ID, claimId: job.claimId });
    expect((await reserve()).reserved).toBe(true); expect((await reserve()).reserved).toBe(false);
    const jobGuid = randomUUID(); job = await record(job, 'creation-accepted', { jobGuid });
    await expect(record(job, 'creation-accepted', { jobGuid: randomUUID() })).rejects.toMatchObject({ code: 409 });
    await expect(record(job, 'creation-accepted', { jobGuid }, { ...WORKER, id: 'other-worker' })).rejects.toMatchObject({ code: 403 });
    const current = await SELECT.one.from(JOBS).where({ ID: job.ID }); expect(current.creationJobGuid).toBe(jobGuid);
  });
  it('retains an unknown creation reservation and late accepted job identity without making it retryable', async () => {
    const target = metadata(); await register(target); await enqueue(target.ID); let job = await claim();
    job = await record(job, 'original-verified'); await call('CredentialWorkerService', WORKER, 'reserveServiceKeyCreation', { ID: job.ID, claimId: job.claimId });
    job = await record(job, 'failed', { errorCode: 'CREATION_UNCERTAIN' }); expect(job.status).toBe('RECONCILIATION_REQUIRED');
    const jobGuid = randomUUID(); job = await record(job, 'creation-accepted', { jobGuid }); expect(job.status).toBe('RECONCILIATION_REQUIRED');
    expect(job.creationJobGuid).toBe(jobGuid);
    await expect(record(job, 'replacement-prepared', { jobGuid, keyGuid: randomUUID(), proofReference: randomUUID() })).rejects.toMatchObject({ code: 409 });
    await expect(enqueue(target.ID)).rejects.toMatchObject({ code: 409 });
  });
  it('rejects unregistered, unsupported, duplicate and credential-bearing target definitions', async () => {
    await expect(enqueue(randomUUID())).rejects.toMatchObject({ code: 404 });
    const target = metadata(); await register(target);
    await expect(register({ ...target, ID: randomUUID() })).rejects.toMatchObject({ code: 409 });
    await expect(register({ ...metadata(), environment: 'prod' })).rejects.toMatchObject({ code: 400 });
    await expect(register({ ...metadata(), cfApi: 'https://user:private@api.cf.eu10-005.hana.ondemand.com' })).rejects.toMatchObject({ code: 400 });
  });
  it('refuses a cutover claim without the matching durable coordinated run', async () => {
    const target = metadata(); await register(target); await enqueue(target.ID); let job = await claim();
    job = await record(job, 'original-verified'); await call('CredentialWorkerService', WORKER, 'reserveServiceKeyCreation', { ID: job.ID, claimId: job.claimId });
    const jobGuid = randomUUID(); job = await record(job, 'creation-accepted', { jobGuid });
    job = await record(job, 'replacement-prepared', { jobGuid, keyGuid: randomUUID(), proofReference: randomUUID() });
    job = await record(job, 'applying'); await expect(record(job, 'cutover-verified')).rejects.toMatchObject({ code: 409 });
    expect((await SELECT.one.from(JOBS).where({ ID: job.ID })).status).toBe('APPLYING');
  });
});
