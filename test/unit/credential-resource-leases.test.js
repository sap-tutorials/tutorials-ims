import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createCredentialResourceLeases } from '../../scripts/lib/credential-resource-leases.mjs';
import { coordinationLeaseIds, coordinationLockIds } from '../../scripts/lib/credential-resource-identity.mjs';
import { createExecutionRenewalVerifier } from '../../scripts/lib/credential-execution-approval.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { SELECT, UPDATE, DELETE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationResourceLeases', NOW = new Date('2026-11-30T12:00:00.000Z');
let memory, pair, resolver;
beforeAll(async () => {
  memory = await cds.deploy('db/schema.cds').to('sqlite::memory:'); pair = await generateKeyPair('RS256');
  resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' }] });
});
afterAll(() => fetchSpy.mockRestore());
beforeEach(async () => { await memory.run(DELETE.from(TABLE)); });
function harness() {
  const manifest = { version: 1, id: 'fixture-leases', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-dev-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-org/fixture-repo/.github/workflows/proof.yml', destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-dev-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), actorId: randomUUID(), db: { tx: fn => memory.tx(fn) },
    controlScope: { controlId: randomUUID(), environment: 'dev', spaceGuid: randomUUID(), serviceGuid: randomUUID(), bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_CONTROL' },
    verifyControlBinding: vi.fn(async () => true), authorizeAdmission: vi.fn(async () => true), authorizeRegistration: vi.fn(async () => true),
    authorizeRead: vi.fn(async () => true), assertQuiescent: vi.fn(async () => true), clock: NOW };
  h.now = () => h.clock; h.leases = createCredentialResourceLeases(h); h.rows = () => memory.run(SELECT.from(TABLE)); return h;
}
function other(h, prod = false) {
  const manifest = structuredClone(h.manifest);
  if (prod) { manifest.id = 'fixture-prod'; manifest.provider.environment = 'prod'; manifest.provider.resource = 'fixture-prod-provider';
    manifest.destinations[0].environment = 'prod'; manifest.destinations[0].resource = 'FIXTURE-ORG/FIXTURE-REPO'; manifest.consumers[0].environment = 'prod';
    manifest.tracking[0].environment = 'prod'; manifest.tracking[0].resource = 'fixture-prod-tracking'; }
  return createCredentialResourceLeases({ ...h, manifest, runId: randomUUID(), actorId: randomUUID() });
}
describe('central database-backed physical resource ownership', () => {
  it('preserves existing lock identities and includes consumers without using environment as a namespace', () => {
    const h = harness(); expect(coordinationLeaseIds(h.manifest)).toEqual(expect.arrayContaining(coordinationLockIds(h.manifest)));
    expect(coordinationLeaseIds(h.manifest)).toHaveLength(4); expect(other(h, true).resourceIds.filter(id => h.leases.resourceIds.includes(id)).length).toBeGreaterThan(0);
  });
  it('requires explicit authority and registration before acquisition', async () => {
    const h = harness(); expect(() => createCredentialResourceLeases({ ...h, authorizeAdmission: undefined })).toThrow();
    await expect(h.leases.acquire()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_NOT_REGISTERED' }); expect(await h.rows()).toEqual([]);
    h.authorizeRegistration.mockResolvedValue(false); await expect(h.leases.register()).rejects.toThrow(); expect(await h.rows()).toEqual([]);
  });
  it('registers resource metadata idempotently without resetting held ownership', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire(); const before = await h.rows(); await h.leases.register();
    expect(await h.rows()).toEqual(before); expect(await lease.assertOwned()).toBe(true);
  });
  it('acquires the full set atomically with immutable actor/lease/epoch metadata', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire({ seconds: 60 });
    expect(Object.isFrozen(lease.identity)).toBe(true); expect(lease.identity.actorId).toBe(h.actorId); expect(lease.identity.leaseEpoch).toBe(1);
    expect((await h.rows()).every(row => row.status === 'held' && row.leaseId === lease.identity.leaseId && row.runId === h.runId)).toBe(true); expect(await lease.assertOwned()).toBe(true);
  });
  it('blocks a second executor and shared DEV/PROD scope without partial acquisition', async () => {
    const h = harness(), competing = other(h, true); await h.leases.register(); await competing.register(); await h.leases.acquire();
    await expect(competing.acquire()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_CONFLICT' });
    const unique = competing.resourceIds.filter(id => !h.leases.resourceIds.includes(id));
    expect((await h.rows()).filter(row => unique.includes(row.resourceId)).every(row => row.status === 'released')).toBe(true);
  });
  it('serializes simultaneous full-set acquisition to exactly one holder', async () => {
    const h = harness(); await h.leases.register(); const results = await Promise.allSettled([h.leases.acquire(), other(h).acquire()]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(new Set((await h.rows()).map(row => row.leaseId)).size).toBe(1);
  });
  it('does not adopt an existing holder even for the same actor/run', async () => {
    const h = harness(); await h.leases.register(); await h.leases.acquire();
    await expect(createCredentialResourceLeases(h).acquire()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_CONFLICT' });
  });
  it('renews an unexpired lease without changing identity/epoch', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire({ seconds: 60 }); h.clock = new Date(NOW.getTime() + 30000);
    expect(await lease.renew({ seconds: 120 })).toEqual({ identity: lease.identity, expiresAt: new Date(NOW.getTime() + 150000).toISOString() });
    expect(await lease.assertOwned()).toBe(true); expect((await h.rows()).every(row => row.leaseEpoch === 1)).toBe(true);
  });
  it('never transfers, renews or releases expired held rows automatically', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire({ seconds: 30 }); h.clock = new Date(NOW.getTime() + 30000);
    await expect(lease.assertOwned()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_EXPIRED' });
    await expect(lease.renew()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_EXPIRED' }); await expect(lease.release()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_EXPIRED' });
    await expect(other(h).acquire()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_FENCING_REQUIRED' }); expect((await h.leases.read()).every(row => row.fencingRequired)).toBe(true);
  });
  it('requires quiescence before release and preserves state on a failed second check', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire(); const before = await h.rows(); h.assertQuiescent.mockResolvedValue(false);
    await expect(lease.release()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_NOT_QUIESCENT' }); expect(await h.rows()).toEqual(before);
    h.assertQuiescent.mockResolvedValueOnce(true).mockResolvedValue(false); await expect(lease.release()).rejects.toThrow(); expect(await h.rows()).toEqual(before);
  });
  it('allows safe release and a new epoch, invalidating the old handle', async () => {
    const h = harness(); await h.leases.register(); const old = await h.leases.acquire(); await old.release();
    const next = await other(h).acquire(); expect(next.identity.leaseEpoch).toBe(2); await expect(old.assertOwned()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_CONFLICT' });
  });
  it('does not return ownership if expiry occurs during asynchronous admission checks', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire({ seconds: 30 }); let checks = 0;
    h.authorizeAdmission.mockImplementation(async () => { if (++checks === 3) h.clock = new Date(NOW.getTime() + 30000); return true; });
    await expect(lease.assertOwned()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_EXPIRED' });
  });
  it('rolls back a heartbeat whose original lease expires before commit', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire({ seconds: 30 }); const before = await h.rows(); let checks = 0;
    h.authorizeAdmission.mockImplementation(async () => { if (++checks === 3) h.clock = new Date(NOW.getTime() + 30000); return true; });
    await expect(lease.renew()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_EXPIRED' }); expect(await h.rows()).toEqual(before);
  });
  it.each(['after-write', 'silent-write', 'ownership'])('rolls back every resource on acquisition failure: %s', async bad => {
    const h = harness(); await h.leases.register(); const before = await h.rows(); let writes = 0, calls = 0;
    if (bad === 'ownership') h.authorizeAdmission.mockImplementation(async () => ++calls < 3);
    else h.db.tx = fn => memory.tx(tx => fn({ run: async query => { if (query.UPDATE && bad === 'silent-write') return 1;
      const result = await tx.run(query); if (query.UPDATE && bad === 'after-write' && ++writes === 2) throw new Error('fixture-private-material'); return result; } }));
    await expect(h.leases.acquire()).rejects.toThrow(); expect(await h.rows()).toEqual(before);
  });
  it('resolves an exact lost acquisition reply without rewriting or adopting another owner', async () => {
    const h = harness(); await h.leases.register(); let lost = true;
    h.db.tx = async fn => { const result = await memory.tx(fn); if (lost && result?.leaseId) { lost = false; throw new Error('fixture-private-material'); } return result; };
    const lease = await h.leases.acquire(); expect(await lease.assertOwned()).toBe(true); expect((await h.rows()).every(row => row.revision === 2)).toBe(true);
  });
  it('refuses a different control namespace for already registered physical resources', async () => {
    const h = harness(); await h.leases.register(); const wrong = createCredentialResourceLeases({ ...h, controlScope: { ...h.controlScope, controlId: randomUUID() } });
    await expect(wrong.register()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_SCOPE_MISMATCH' });
  });
  it('binds signed execution renewal to the native handle identity, not caller identity JSON', async () => {
    const h = harness(); h.manifest.approval.expiresAt = new Date(NOW.getTime() + 20000).toISOString(); h.leases = createCredentialResourceLeases(h);
    await h.leases.register(); const lease = await h.leases.acquire({ seconds: 120 }); h.clock = new Date(NOW.getTime() + 30000);
    const verify = createExecutionRenewalVerifier({ issuer: 'https://fixture-approval.example.test', audience: 'urn:fixture:lease', keyResolver: resolver, executionIdentity: lease.identity, now: h.now });
    const seconds = h.clock.getTime() / 1000;
    const token = await new SignJWT({ iss: 'https://fixture-approval.example.test', aud: 'urn:fixture:lease', sub: h.actorId, iat: seconds, nbf: seconds, exp: seconds + 60, jti: randomUUID(),
      purpose: 'renew-credential-execution', runId: h.runId, manifestIdentity: manifestIdentity(h.manifest), approvalReference: h.manifest.approval.reference, approvalOwner: h.manifest.owner,
      leaseId: lease.identity.leaseId, leaseEpoch: lease.identity.leaseEpoch }).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(pair.privateKey);
    const renewal = await verify(token, { manifest: h.manifest, runId: h.runId });
    await expect(lease.assertOwned()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(await lease.assertOwned({ executionApproval: { renewal, identity: { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 999 } } })).toBe(true);
    // The method uses its authenticated native identity, not that caller-supplied identity.
    const wrongIdentity = { ...lease.identity, leaseId: randomUUID(), leaseEpoch: 999 };
    const wrongVerifier = createExecutionRenewalVerifier({ issuer: 'https://fixture-approval.example.test', audience: 'urn:fixture:lease', keyResolver: resolver, executionIdentity: wrongIdentity, now: h.now });
    const wrongToken = await new SignJWT({ iss: 'https://fixture-approval.example.test', aud: 'urn:fixture:lease', sub: h.actorId, iat: seconds, nbf: seconds, exp: seconds + 60, jti: randomUUID(),
      purpose: 'renew-credential-execution', runId: h.runId, manifestIdentity: manifestIdentity(h.manifest), approvalReference: h.manifest.approval.reference, approvalOwner: h.manifest.owner,
      leaseId: wrongIdentity.leaseId, leaseEpoch: wrongIdentity.leaseEpoch }).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(pair.privateKey);
    const wrongRenewal = await wrongVerifier(wrongToken, { manifest: h.manifest, runId: h.runId });
    await expect(lease.assertOwned({ executionApproval: { renewal: wrongRenewal, identity: wrongIdentity } })).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    h.clock = new Date(NOW.getTime() + 120000); await expect(lease.renew({ executionApproval: { renewal } })).rejects.toThrow();
    expect(JSON.stringify(await h.rows())).not.toContain(token);
  });
  it('blocks unauthorized binding/read access and rejects corrupt ownership metadata', async () => {
    const h = harness(); await h.leases.register(); h.authorizeRead.mockResolvedValue(false); await expect(h.leases.read()).rejects.toThrow(); h.authorizeRead.mockResolvedValue(true);
    h.verifyControlBinding.mockResolvedValue(false); await expect(h.leases.acquire()).rejects.toThrow(); h.verifyControlBinding.mockResolvedValue(true);
    await memory.run(UPDATE(TABLE).with({ revision: 0 }).where({ resourceId: h.leases.resourceIds[0] })); await expect(h.leases.acquire()).rejects.toThrow();
  });
  it('supplies actual database ownership checks to the core without touching credentials', async () => {
    const h = harness(); await h.leases.register(); const lease = await h.leases.acquire(); const state = createCoordinatedRun(h.manifest, h.runId, { old: randomUUID(), replacement: randomUUID() }, NOW);
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    const effects = vi.fn(async (intent, context) => ({ runId: h.runId, manifestIdentity: state.manifestIdentity, operation: intent.operation, targetId: intent.targetId,
      intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference, verifiedAt: h.clock.toISOString(), proofReference: randomUUID(), verified: true }));
    const step = () => executeCoordinatedStep({ state, manifest: h.manifest, observation, operation: 'provider-old', targetId: 'provider',
      adapter: { reconcile: async () => ({ state: 'not-applied' }), execute: effects }, save: async () => {}, assertOwnership: () => lease.assertOwned(), now: h.now });
    await step(); await lease.release(); await expect(step()).rejects.toMatchObject({ code: 'RESOURCE_LEASE_CONFLICT' }); expect(effects).toHaveBeenCalledTimes(1); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('keeps the resource lease model private in the compiled Admin service', async () => {
    const model = await cds.load('srv/admin-service.cds'); expect(model.definitions.AdminService.kind).toBe('service');
    for (const [name, definition] of Object.entries(model.definitions).filter(([name]) => name.startsWith('AdminService.'))) {
      expect(name.endsWith('.CredentialRotationResourceLeases') || (definition.projection?.from ?? definition.query?.SELECT?.from)?.ref?.[0] === TABLE).toBe(false);
    }
  });
});
