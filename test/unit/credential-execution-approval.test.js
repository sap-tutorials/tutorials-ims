import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import cds from '@sap/cds';
import { createExecutionRenewalVerifier, hasCurrentExecutionApproval } from '../../scripts/lib/credential-execution-approval.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { createCoordinatedRun, executeCoordinatedStep, retirementReadiness } from '../../scripts/lib/credential-coordinator.mjs';
import { createCredentialRunStore } from '../../scripts/lib/credential-run-store.mjs';
import { createCredentialTrackingClient } from '../../scripts/lib/credential-tracking-client.mjs';
import { createCredentialProofJournalStore } from '../../scripts/lib/credential-proof-journal-store.mjs';
import { createGitHubRepositorySecretAdapter } from '../../scripts/lib/credential-github-adapter.mjs';
import { createGitHubConsumerAdapter } from '../../scripts/lib/credential-github-consumer.mjs';
import { obtainGitHubCredentialProof } from '../../scripts/lib/credential-github-dispatch.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
vi.mock('../../scripts/lib/credential-github-dispatch.mjs', async importOriginal => ({ ...await importOriginal(), obtainGitHubCredentialProof: vi.fn() }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
const { INSERT, SELECT, DELETE } = cds.ql;
const ISSUER = 'https://fixture-approval.example.test', AUDIENCE = 'urn:fixture:credential-execution';
const NOW = new Date('2026-11-30T12:00:00.000Z'), FILE = '.github/workflows/proof.yml';
let pair, otherPair, resolver, memory;
beforeAll(async () => {
  pair = await generateKeyPair('RS256'); otherPair = await generateKeyPair('RS256');
  resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' }] });
  memory = await cds.deploy('db/schema.cds').to('sqlite::memory:');
});
afterAll(() => { fetchSpy.mockRestore(); vi.unstubAllEnvs(); });
beforeEach(async () => {
  vi.clearAllMocks();
  for (const name of ['DEBUG', 'NODE_DEBUG']) vi.stubEnv(name, ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  for (const name of ['CredentialRotationProofJournals', 'CredentialRotationRuns', 'CredentialRotationTracking', 'Secrets']) await memory.run(DELETE.from(`com.sap.developers.ims.${name}`));
});
function harness() {
  const secretId = randomUUID(), serviceGuid = randomUUID();
  const manifest = { version: 1, id: 'fixture-renewal', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-original-approval', approvedAt: '2026-11-30T09:00:00.000Z', expiresAt: '2026-11-30T10:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `fixture-org/fixture-repo/${FILE}`, destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE_SCHEMA/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), clock: NOW, executionIdentity: { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 },
    scope: { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_SCHEMA', secretId },
    targetId: 'tracking', db: { tx: fn => memory.tx(fn) }, assertOwnership: vi.fn(async () => true), verifyBinding: vi.fn(async () => true), authorizeRead: vi.fn(async () => true) };
  h.now = () => h.clock;
  h.state = createCoordinatedRun(manifest, h.runId, { old: randomUUID(), replacement: randomUUID() }, new Date('2026-11-30T09:30:00.000Z'));
  h.verify = createExecutionRenewalVerifier({ issuer: ISSUER, audience: AUDIENCE, keyResolver: resolver, executionIdentity: h.executionIdentity, now: h.now });
  h.token = async (changes = {}, key = pair.privateKey, header = {}) => {
    const seconds = Math.floor(h.clock.getTime() / 1000);
    return new SignJWT({ iss: ISSUER, aud: AUDIENCE, sub: h.executionIdentity.actorId, iat: seconds, nbf: seconds, exp: seconds + 120, jti: randomUUID(),
      purpose: 'renew-credential-execution', runId: h.runId, manifestIdentity: manifestIdentity(manifest), approvalReference: manifest.approval.reference,
      approvalOwner: manifest.owner, leaseId: h.executionIdentity.leaseId, leaseEpoch: h.executionIdentity.leaseEpoch, ...changes })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture', ...header }).sign(key);
  };
  h.renew = async () => { h.rawToken = await h.token(); const renewal = await h.verify(h.rawToken, { manifest, runId: h.runId });
    h.executionApproval = { renewal, identity: structuredClone(h.executionIdentity) }; return h.executionApproval; };
  h.observation = { version: 1, observedAt: NOW.toISOString(), provider: manifest.provider, destinations: manifest.destinations, consumers: manifest.consumers, tracking: manifest.tracking, gaps: [] };
  return h;
}
describe('authenticated frozen-scope execution approval renewal', () => {
  it('uses a signed, memory-branded grant without changing manifest identity or storing the token', async () => {
    const h = harness(), before = JSON.stringify(h.manifest), id = manifestIdentity(h.manifest); await h.renew();
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, h.executionApproval, NOW)).toBe(true);
    expect(JSON.stringify(h.manifest)).toBe(before); expect(manifestIdentity(h.manifest)).toBe(id);
    expect(Object.isFrozen(h.executionApproval.renewal)).toBe(true); expect(JSON.stringify(h.executionApproval)).not.toContain(h.rawToken); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('rejects a copied/deserialized grant and arbitrary approval JSON', async () => {
    const h = harness(); await h.renew();
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, JSON.parse(JSON.stringify(h.executionApproval)), NOW)).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, { renewal: { expiresAt: '2099-01-01' }, identity: h.executionIdentity }, NOW)).toBe(false);
  });
  it('rechecks the latest synchronous capability without accepting cloned, async or throwing getters', async () => {
    const h = harness(); await h.renew(); const current = () => h.executionApproval;
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, current, h.clock)).toBe(true);
    h.clock = new Date(NOW.getTime() + 120000); expect(hasCurrentExecutionApproval(h.manifest, h.runId, current, h.clock)).toBe(false);
    await h.renew(); expect(hasCurrentExecutionApproval(h.manifest, h.runId, current, h.clock)).toBe(true);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, () => structuredClone(h.executionApproval), h.clock)).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, async () => h.executionApproval, h.clock)).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, () => { throw new Error('fixture-private'); }, h.clock)).toBe(false);
  });
  it.each([{ iss: 'https://other.example.test' }, { aud: 'other-audience' }, { sub: randomUUID() }, { runId: randomUUID() },
    { manifestIdentity: 'a'.repeat(64) }, { approvalReference: 'other-approval' }, { approvalOwner: 'other@example.test' }, { leaseId: randomUUID() },
    { leaseEpoch: 2 }, { purpose: 'retire-old' }, { force: true }, { secret: 'fixture-private-material' }])('rejects wrong identity/scope/permission %j', async changes => {
    const h = harness(); await expect(h.verify(await h.token(changes), { manifest: h.manifest, runId: h.runId })).rejects.toMatchObject({ code: 'EXECUTION_RENEWAL_INVALID' });
  });
  it('rejects forged signatures and token-provided key sources', async () => {
    const h = harness(); await expect(h.verify(await h.token({}, otherPair.privateKey), { manifest: h.manifest, runId: h.runId })).rejects.toThrow();
    await expect(h.verify(await h.token({}, pair.privateKey, { jku: 'https://other.example.test/keys' }), { manifest: h.manifest, runId: h.runId })).rejects.toThrow();
  });
  it('rejects expired, future and overlong authorization windows', async () => {
    const h = harness(), seconds = NOW.getTime() / 1000;
    for (const changes of [{ exp: seconds - 1 }, { iat: seconds + 30, nbf: seconds + 30 }, { exp: seconds + 301 }]) {
      await expect(h.verify(await h.token(changes), { manifest: h.manifest, runId: h.runId })).rejects.toThrow();
    }
  });
  it('rechecks token time after asynchronous key resolution and each later approval check', async () => {
    const h = harness(), token = await h.token();
    const delayed = createExecutionRenewalVerifier({ issuer: ISSUER, audience: AUDIENCE, executionIdentity: h.executionIdentity, now: h.now,
      keyResolver: async (...args) => { h.clock = new Date(NOW.getTime() + 121000); return resolver(...args); } });
    await expect(delayed(token, { manifest: h.manifest, runId: h.runId })).rejects.toThrow();
    h.clock = NOW; await h.renew(); h.clock = new Date(NOW.getTime() + 120000);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, h.executionApproval, h.clock)).toBe(false);
  });
  it('rejects changed manifest, run or lease identity without a new authenticated grant', async () => {
    const h = harness(); await h.renew(); const changed = { ...h.manifest, revision: 2 };
    expect(hasCurrentExecutionApproval(changed, h.runId, h.executionApproval, NOW)).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, randomUUID(), h.executionApproval, NOW)).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, { ...h.executionApproval, identity: { ...h.executionIdentity, leaseEpoch: 2 } }, NOW)).toBe(false);
  });
  it('preserves original in-window approval behavior and blocks premature approval', () => {
    const h = harness(); expect(hasCurrentExecutionApproval(h.manifest, h.runId, undefined, new Date('2026-11-30T09:30:00.000Z'))).toBe(true);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, undefined, new Date('2026-11-30T08:00:00.000Z'))).toBe(false);
    expect(hasCurrentExecutionApproval(h.manifest, h.runId, undefined, NOW)).toBe(false);
  });
  it('rejects missing authority configuration and unsafe tracing with private errors', async () => {
    expect(() => createExecutionRenewalVerifier()).toThrow(); const h = harness(); vi.stubEnv('DEBUG', 'sql');
    await expect(h.verify(await h.token(), { manifest: h.manifest, runId: h.runId })).rejects.toThrow();
    vi.stubEnv('DEBUG', ''); const error = await h.verify('fixture-private-material', {}).then(() => null, error => error);
    expect(error).not.toBeNull(); expect(error.message).not.toContain('fixture-private-material'); expect(error.cause).toBeUndefined();
  });
  it('allows the core to resume without granting missing ownership, mapping or retirement approval', async () => {
    const h = harness(); await h.renew(); const saved = [], effects = vi.fn(async (intent, context) => ({ runId: h.runId, manifestIdentity: h.state.manifestIdentity,
      operation: intent.operation, targetId: intent.targetId, intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference,
      verifiedAt: h.clock.toISOString(), proofReference: randomUUID(), verified: true }));
    const step = extra => executeCoordinatedStep({ state: h.state, manifest: h.manifest, observation: h.observation, operation: 'provider-old', targetId: 'provider',
      adapter: { reconcile: async () => ({ state: 'not-applied' }), execute: effects }, save: async state => saved.push(structuredClone(state)),
      assertOwnership: h.assertOwnership, executionApproval: h.executionApproval, now: h.now, ...extra });
    await step(); expect(effects).toHaveBeenCalledTimes(1); expect(JSON.stringify(saved)).not.toContain(h.rawToken); expect(JSON.stringify(saved)).not.toContain('executionApproval');
    h.assertOwnership.mockResolvedValue(false); await expect(step()).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' });
    h.assertOwnership.mockResolvedValue(true); h.observation.gaps = ['unmapped-consumer']; await expect(step()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(retirementReadiness(h.state, h.manifest, { observation: h.observation, executionApproval: h.executionApproval, now: NOW }).blockers.some(item => item.code === 'RETIREMENT_APPROVAL_REQUIRED')).toBe(true);
    expect(effects).toHaveBeenCalledTimes(1);
  });
  it('preserves pending uncertainty if a renewal expires during a core step', async () => {
    const h = harness(); await h.renew();
    await expect(executeCoordinatedStep({ state: h.state, manifest: h.manifest, observation: h.observation, operation: 'provider-old', targetId: 'provider',
      adapter: { reconcile: async () => ({ state: 'not-applied' }), execute: async () => { h.clock = new Date(NOW.getTime() + 121000); return {}; } },
      save: async () => {}, assertOwnership: h.assertOwnership, executionApproval: h.executionApproval, now: h.now })).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.state.pending.mayHaveExecuted).toBe(true); expect(h.state.phase).toBe('reconciliation-required');
  });
  it('uses the same renewal contract in native run/tracking/proof-journal stores without changing persisted approval', async () => {
    const h = harness(); await h.renew(); await memory.run(INSERT.into('com.sap.developers.ims.Secrets').entries({ ID: h.scope.secretId, key: 'CONTENT_API_KEY', lastRotatedAt: null }));
    const run = createCredentialRunStore({ ...h, executionApproval: h.executionApproval }); await run.save(h.state, 0);
    const tracking = createCredentialTrackingClient({ ...h, references: h.state.references, executionApproval: h.executionApproval,
      readProviderMetadata: async reference => ({ reference, expiresAt: null, verifiedAt: NOW.toISOString(), proofReference: randomUUID() }) });
    expect(await tracking.prepare()).toEqual({ recorded: true });
    const proof = createCredentialProofJournalStore({ ...h, executionApproval: h.executionApproval,
      github: { repository: 'fixture-org/fixture-repo', repositoryId: '101', ownerId: '202', workflows: [FILE] }, verifyGitHubScope: async () => true });
    expect((await proof.initialize()).pendingRequestIds).toEqual([]);
    const row = await memory.run(SELECT.one.from('com.sap.developers.ims.CredentialRotationRuns').where({ runId: h.runId }));
    expect(JSON.parse(row.manifest).approval.expiresAt).toBe('2026-11-30T10:00:00.000Z'); expect(JSON.stringify(row)).not.toContain(h.rawToken);
    h.clock = new Date(NOW.getTime() + 120000); await expect(tracking.prepare()).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
  });
  it('applies renewal to GitHub destination/consumer guards without bypassing exclusive ownership', async () => {
    const h = harness(); await h.renew(); const sha = 'a'.repeat(40);
    const client = { scope: { repository: 'fixture-org/fixture-repo', repositoryId: '101', ownerId: '202' },
      secretMetadata: vi.fn(async () => ({ name: 'CONTENT_API_KEY', updatedAt: '2026-11-30T09:00:00Z' })), verifySources: vi.fn(async () => {}),
      updateSecret: vi.fn(), dispatch: vi.fn(), run: vi.fn() };
    const runJournal = { scope: { runId: h.runId, manifestIdentity: h.state.manifestIdentity, repositoryId: '101', ownerId: '202', workflows: [FILE] }, read: vi.fn(), record: vi.fn(), track: vi.fn() };
    const exclusive = vi.fn(async () => true), options = { manifest: h.manifest, runId: h.runId, references: h.state.references, client,
      receiver: { issue: vi.fn(), bindRun: vi.fn(), wait: vi.fn() }, github: { ...client.scope, workflowRef: `${client.scope.repository}/${FILE}@refs/heads/DEV`, ref: 'refs/heads/DEV', sha, workflowSha: sha },
      sources: { workflow: FILE, ref: 'refs/heads/DEV', sha, files: { [FILE]: sha } }, runJournal, readMaterial: async reference => reference === h.state.references.old ? 'fixture-old-material' : 'fixture-private-material',
      journal: vi.fn(), assertLease: h.assertOwnership, assertExclusiveWriter: exclusive, assertAdmissionClosed: async () => true, waitForRun: vi.fn(),
      executionApproval: h.executionApproval, now: h.now };
    obtainGitHubCredentialProof.mockImplementation(async ({ intent, context }) => ({ runId: h.runId, manifestIdentity: h.state.manifestIdentity,
      operation: intent.operation, targetId: intent.targetId, intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference,
      verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true }));
    const destination = createGitHubRepositorySecretAdapter({ ...options, targetId: 'github' }), consumer = createGitHubConsumerAdapter({ ...options, consumerId: 'ci' });
    const intent = { id: randomUUID(), challenge: randomUUID(), operation: 'destination-new', targetId: 'github' }, context = { runId: h.runId, manifestIdentity: h.state.manifestIdentity, expectedReference: h.state.references.replacement, retiredAt: null };
    expect(await destination.reconcile(intent, context)).toMatchObject({ state: 'applied' });
    expect(await consumer.reconcile({ ...intent, operation: 'consumer-new', targetId: 'ci/workflow' }, context)).toMatchObject({ state: 'applied' });
    exclusive.mockResolvedValue(false); await expect(destination.reconcile(intent, context)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' });
    expect(client.updateSecret).not.toHaveBeenCalled(); expect(obtainGitHubCredentialProof).toHaveBeenCalledTimes(2);
    exclusive.mockResolvedValue(true); h.clock = new Date(NOW.getTime() + 120000);
    await expect(consumer.reconcile({ ...intent, operation: 'consumer-new', targetId: 'ci/workflow' }, context)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
  });
});
