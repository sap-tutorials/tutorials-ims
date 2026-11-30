import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { createCredentialResourceLeases } from '../../scripts/lib/credential-resource-leases.mjs';
import { createCredentialRunStore } from '../../scripts/lib/credential-run-store.mjs';
import { createCredentialProofJournalStore } from '../../scripts/lib/credential-proof-journal-store.mjs';
import { createCredentialLeaseSupervisor } from '../../scripts/lib/credential-lease-supervisor.mjs';
import { createCredentialQuiescenceProbe } from '../../scripts/lib/credential-quiescence-probe.mjs';
import { createCoordinatedRun } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
let memory, controlMemory;
beforeAll(async () => {
  memory = await cds.deploy('db/schema.cds').to('sqlite::memory:');
  controlMemory = await cds.connect.to({ kind: 'sqlite', credentials: { url: ':memory:' } });
  await cds.deploy('db/schema.cds').to(controlMemory);
});
afterAll(() => fetchSpy.mockRestore());
it('reads durable native state during release without recursively acquiring lease locks', async () => {
  const now = () => new Date('2026-11-30T12:00:00.000Z'), serviceGuid = randomUUID(), secretId = randomUUID(), runId = randomUUID(), actorId = randomUUID();
  const manifest = { version: 1, id: 'fixture-native-quiescence', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-org/fixture-repo/.github/workflows/proof.yml', destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: `${serviceGuid}/FIXTURE/Secrets/${secretId}`, alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const db = { tx: fn => memory.tx(fn) }, scope = { environment: 'dev', spaceGuid: randomUUID(), serviceGuid, bindingGuid: randomUUID(), databaseSchema: 'FIXTURE', secretId };
  let probe = async () => false;
  const leases = createCredentialResourceLeases({ manifest, runId, actorId, db: { tx: fn => controlMemory.tx(fn) }, now,
    controlScope: { environment: scope.environment, spaceGuid: scope.spaceGuid, serviceGuid: randomUUID(), bindingGuid: randomUUID(), databaseSchema: 'FIXTURE_CONTROL', controlId: randomUUID() }, verifyControlBinding: async () => true,
    authorizeRegistration: async () => true, authorizeAdmission: async () => true, authorizeRead: async () => true, assertQuiescent: context => probe(context) });
  await leases.register(); const lease = await leases.acquire();
  const supervisor = createCredentialLeaseSupervisor({ lease, getExecutionApproval: async () => undefined, now });
  const options = { manifest, runId, targetId: 'tracking', db, scope, now, verifyBinding: async () => true, assertOwnership: () => lease.assertOwned(), authorizeRead: async () => true };
  await memory.run(cds.ql.INSERT.into('com.sap.developers.ims.Secrets').entries({ ID: secretId, key: 'CONTENT_API_KEY' }));
  const runStore = createCredentialRunStore(options), state = createCoordinatedRun(manifest, runId, { old: randomUUID(), replacement: randomUUID() }, now());
  await runStore.save(state, 0);
  const journal = createCredentialProofJournalStore({ ...options, github: { repository: 'fixture-org/fixture-repo', repositoryId: '101', ownerId: '202', workflows: ['.github/workflows/proof.yml'] }, verifyGitHubScope: async () => true });
  await journal.initialize();
  probe = createCredentialQuiescenceProbe({ manifest, runId, identity: lease.identity, supervisor, runStore, proofJournals: [{ repository: 'fixture-org/fixture-repo', journal }], verifyNoOutstandingWork: async () => true });
  expect(await supervisor.run(async () => 'settled')).toBe('settled'); expect(await lease.release()).toEqual({ released: true });
  expect((await leases.read()).every(row => row.status === 'released')).toBe(true); expect(fetchSpy).not.toHaveBeenCalled();
}, 10000);
