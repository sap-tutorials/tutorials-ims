import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createCredentialLeaseSupervisor } from '../../scripts/lib/credential-lease-supervisor.mjs';
import { createCredentialQuiescenceProbe } from '../../scripts/lib/credential-quiescence-probe.mjs';
import { coordinationLeaseIds } from '../../scripts/lib/credential-resource-identity.mjs';
import { createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const NOW = new Date('2026-11-30T12:00:00.000Z');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function harness() {
  const identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 };
  const lease = { identity, renew: vi.fn(async ({ seconds }) => ({ identity, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() })), assertOwned: vi.fn(async () => true), release: vi.fn() };
  const supervisor = createCredentialLeaseSupervisor({ lease, getExecutionApproval: async () => undefined, leaseSeconds: 30, heartbeatSeconds: 5, requestSeconds: 2 });
  return { lease, supervisor, identity };
}
describe('controlled lease supervision', () => {
  it('starts no timers until execution and cleans up after settled work', async () => {
    const h = harness(); expect(vi.getTimerCount()).toBe(0); expect(await h.supervisor.run(async () => 42)).toBe(42);
    expect(vi.getTimerCount()).toBe(0); expect(h.supervisor.isQuiescent()).toBe(true); expect(h.lease.release).not.toHaveBeenCalled();
  });
  it('fences immediately when its parent aborts and retains an ignored in-flight request', async () => {
    const h = harness(), parent = new AbortController(); let finish;
    const supervisor = createCredentialLeaseSupervisor({ lease: h.lease, getExecutionApproval: async () => undefined,
      leaseSeconds: 30, heartbeatSeconds: 5, requestSeconds: 2, signal: parent.signal });
    const pending = supervisor.run(context => context.runRequest(() => new Promise(resolve => { finish = resolve; }), { seconds: 60 }));
    const rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' }); await vi.advanceTimersByTimeAsync(0); parent.abort(); await rejected;
    expect(supervisor.status()).toMatchObject({ fenced: true, pendingWork: 1 }); const renewals = h.lease.renew.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000); expect(h.lease.renew).toHaveBeenCalledTimes(renewals);
    finish(true); await vi.advanceTimersByTimeAsync(0); expect(supervisor.isQuiescent()).toBe(false); expect(h.lease.release).not.toHaveBeenCalled();
  });
  it('heartbeats nonblocking long work without allowing overlapping actions', async () => {
    const h = harness(); let release;
    const pending = h.supervisor.run(() => new Promise(resolve => { release = resolve; })); await vi.advanceTimersByTimeAsync(0);
    await expect(h.supervisor.run(async () => {})).rejects.toMatchObject({ code: 'LEASE_ACTION_BUSY' });
    await vi.advanceTimersByTimeAsync(35000); expect(h.supervisor.status().fenced).toBe(false); expect(h.lease.renew).toHaveBeenCalledTimes(8);
    release('done'); expect(await pending).toBe('done'); expect(vi.getTimerCount()).toBe(0);
  });
  it('supervises a bounded long proof beyond the initial lease expiry while renewing ownership', async () => {
    const h = harness(); let finish;
    const pending = h.supervisor.run(context => context.runRequest(() => new Promise(resolve => { finish = resolve; }), { seconds: 60 }));
    await vi.advanceTimersByTimeAsync(35000);
    expect(h.supervisor.status().fenced).toBe(false); expect(h.lease.renew.mock.calls.length).toBeGreaterThan(6);
    finish(true); expect(await pending).toBe(true); expect(h.supervisor.isQuiescent()).toBe(true);
  });
  it('retains a timed-out long proof as unsettled rather than allowing a second execution', async () => {
    const h = harness(); let finish;
    const pending = h.supervisor.run(context => context.runRequest(() => new Promise(resolve => { finish = resolve; }), { seconds: 10 }));
    const rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
    await vi.advanceTimersByTimeAsync(10000); await rejected;
    expect(h.supervisor.status().pendingWork).toBe(1); finish(true); await vi.advanceTimersByTimeAsync(0);
    expect(h.supervisor.status().fenced).toBe(true); await expect(h.supervisor.run(async () => {})).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
  });
  it('fences a failed heartbeat without claiming an aborted action has settled', async () => {
    const h = harness(); h.lease.renew.mockResolvedValueOnce({ identity: h.identity, expiresAt: new Date(NOW.getTime() + 30000).toISOString() }).mockRejectedValue(new Error('fixture-private-material'));
    let release, signal; const pending = h.supervisor.run(context => { signal = context.signal; return new Promise(resolve => { release = resolve; }); });
    const rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_SUPERVISION_LOST' }); await vi.advanceTimersByTimeAsync(5000); await rejected;
    expect(signal.aborted).toBe(true); expect(h.supervisor.status().actionPending).toBe(true); expect(h.supervisor.isQuiescent()).toBe(false);
    release('late'); await vi.advanceTimersByTimeAsync(0); expect(h.supervisor.status().actionPending).toBe(false); expect(h.supervisor.isQuiescent()).toBe(false);
    await expect(h.supervisor.run(async () => {})).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' }); expect(h.lease.release).not.toHaveBeenCalled();
  });
  it('bounds a hung heartbeat and retains its unresolved native call', async () => {
    const h = harness(); let late;
    h.lease.renew.mockResolvedValueOnce({ identity: h.identity, expiresAt: new Date(NOW.getTime() + 30000).toISOString() }).mockImplementation(() => new Promise(resolve => { late = resolve; }));
    const pending = h.supervisor.run(() => new Promise(() => {})), rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_SUPERVISION_LOST' });
    await vi.advanceTimersByTimeAsync(7000); await rejected; expect(h.supervisor.status().pendingCalls).toBe(1);
    late({ identity: h.identity, expiresAt: new Date(Date.now() + 30000).toISOString() }); await vi.advanceTimersByTimeAsync(0);
    expect(h.supervisor.status().fenced).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });
  it('never starts work after initial ownership or renewal fails', async () => {
    const h = harness(), action = vi.fn(); h.lease.assertOwned.mockResolvedValue(false);
    await expect(h.supervisor.run(action)).rejects.toThrow(); expect(action).not.toHaveBeenCalled(); expect(h.supervisor.isQuiescent()).toBe(false);
    const hung = harness(); hung.lease.renew.mockImplementation(() => new Promise(() => {}));
    const pending = hung.supervisor.run(action), rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(2000); await rejected; expect(action).not.toHaveBeenCalled();
  });
  it('rejects changed identity or malformed renewal expiry', async () => {
    const h = harness(); h.lease.renew.mockResolvedValue({ identity: { ...h.identity, leaseEpoch: 2 }, expiresAt: new Date(NOW.getTime() + 30000).toISOString() });
    await expect(h.supervisor.run(async () => {})).rejects.toThrow();
    const bad = harness(); bad.lease.renew.mockResolvedValue({ identity: bad.identity, expiresAt: 'invalid' }); await expect(bad.supervisor.run(async () => {})).rejects.toThrow();
  });
  it('does not permit heartbeat overlap while a renewal is still running', async () => {
    const h = harness(); let finish;
    h.lease.renew.mockResolvedValueOnce({ identity: h.identity, expiresAt: new Date(NOW.getTime() + 30000).toISOString() }).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = h.supervisor.run(() => new Promise(() => {})), rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(7000); await rejected; expect(h.lease.renew).toHaveBeenCalledTimes(2);
    finish({ identity: h.identity, expiresAt: new Date(Date.now() + 30000).toISOString() }); await vi.advanceTimersByTimeAsync(10000); expect(h.lease.renew).toHaveBeenCalledTimes(2);
  });
  it('tracks registered requests and fences fire-and-forget work rather than releasing', async () => {
    const h = harness(), write = vi.fn(async () => 'late');
    await expect(h.supervisor.run(context => { context.runRequest(write); return 'not-awaited'; })).rejects.toMatchObject({ code: 'LEASE_WORK_UNSETTLED' });
    await vi.advanceTimersByTimeAsync(0); expect(write).not.toHaveBeenCalled(); expect(h.supervisor.isQuiescent()).toBe(false);
  });
  it('keeps timed-out requests unsettled even when the outer action rejects', async () => {
    const h = harness(); let finish;
    const pending = h.supervisor.run(context => context.runRequest(() => new Promise(resolve => { finish = resolve; }))), rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(2000); await rejected; expect(h.supervisor.status().pendingWork).toBe(1); expect(h.supervisor.isQuiescent()).toBe(false);
    finish('late write'); await vi.advanceTimersByTimeAsync(0); expect(h.supervisor.status().pendingWork).toBe(0); expect(h.supervisor.status().fenced).toBe(true);
  });
  it('sanitizes raw action/native errors and preserves trusted core failure codes', async () => {
    const h = harness(); const error = await h.supervisor.run(async () => { throw new Error('fixture-private-material'); }).then(() => null, error => error);
    expect(error).not.toBeNull(); expect(error.message).not.toContain('fixture-private-material'); expect(error.cause).toBeUndefined();
  });
});
function probeHarness() {
  const h = harness();
  h.runId = randomUUID(); h.manifest = { version: 1, id: 'fixture-quiescence', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-workflow', destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }], continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  h.state = createCoordinatedRun(h.manifest, h.runId, { old: randomUUID(), replacement: randomUUID() }, NOW); h.revision = 1;
  const scope = { runId: h.runId, manifestIdentity: h.state.manifestIdentity, repositoryId: '101', ownerId: '202', workflows: ['.github/workflows/proof.yml'] };
  h.journalState = { version: 1, scope, pendingRequestIds: [], bindings: [], trackedRunIds: [] };
  h.runStore = { load: vi.fn(async () => ({ revision: h.revision, state: structuredClone(h.state) })) };
  h.journal = { scope, read: vi.fn(async () => structuredClone(h.journalState)), update: vi.fn(), initialize: vi.fn() };
  h.verifyNoOutstandingWork = vi.fn(async () => true); h.proofJournals = [{ repository: 'fixture-org/fixture-repo', journal: h.journal }];
  h.context = { action: 'release', runId: h.runId, actorId: h.identity.actorId, identity: h.identity, manifestIdentity: h.state.manifestIdentity, resourceIds: coordinationLeaseIds(h.manifest) };
  h.probe = createCredentialQuiescenceProbe(h); return h;
}
describe('durable release/quiescence witness', () => {
  it('requires stable durable state, all journal scopes and actual outstanding-work verification', async () => {
    const h = probeHarness(); expect(await h.probe(h.context)).toBe(true);
    expect(h.runStore.load).toHaveBeenCalledTimes(2); expect(h.journal.read).toHaveBeenCalledWith(h.journal.scope);
    expect(h.lease.assertOwned).not.toHaveBeenCalled(); // Native release owns those locks already.
    h.verifyNoOutstandingWork.mockResolvedValue(false); expect(await h.probe(h.context)).toBe(false);
  });
  it('refuses missing/uncertain core state and unresolved dispatches', async () => {
    const h = probeHarness(); h.runStore.load.mockResolvedValueOnce({ revision: 0, state: null }); expect(await h.probe(h.context)).toBe(false);
    h.state.pending = { id: randomUUID(), challenge: randomUUID(), operation: 'provider-old', targetId: 'provider', startedAt: NOW.toISOString(), mayHaveExecuted: true, writeVersion: null };
    expect(await h.probe(h.context)).toBe(false); h.state.pending = null; h.journalState.pendingRequestIds = [randomUUID()]; expect(await h.probe(h.context)).toBe(false);
  });
  it('rejects changed revision or proof-run set during the quiescence check', async () => {
    const h = probeHarness(); h.verifyNoOutstandingWork.mockImplementation(async () => { h.revision++; return true; }); expect(await h.probe(h.context)).toBe(false);
    h.verifyNoOutstandingWork.mockImplementation(async () => { h.journalState.trackedRunIds.push('303'); return true; }); expect(await h.probe(h.context)).toBe(false);
  });
  it('does not confuse abort/local quiet with settled/fenced execution', async () => {
    const h = probeHarness(); const pending = h.supervisor.run(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(0); expect(await h.probe(h.context)).toBe(false);
    h.lease.renew.mockRejectedValue(new Error('fixture-private-material')); const rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(5000); await rejected;
    expect(await h.probe(h.context)).toBe(false);
  });
  it('rejects incomplete repository coverage, wrong identity/resource set and private errors', async () => {
    const h = probeHarness(); expect(() => createCredentialQuiescenceProbe({ ...h, proofJournals: [] })).toThrow();
    expect(await h.probe({ ...h.context, identity: { ...h.identity, leaseEpoch: 2 } })).toBe(false); expect(await h.probe({ ...h.context, resourceIds: [] })).toBe(false);
    h.runStore.load.mockRejectedValue(new Error('fixture-private-material')); expect(await h.probe(h.context)).toBe(false);
  });
  it('keeps an actual core intent pending when a supervised request times out', async () => {
    const h = probeHarness(); let finish;
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    const saved = [];
    const pending = h.supervisor.run(context => executeCoordinatedStep({ state: h.state, manifest: h.manifest, observation, operation: 'provider-old', targetId: 'provider',
      adapter: { reconcile: async () => ({ state: 'not-applied' }), execute: async () => context.runRequest(() => new Promise(resolve => { finish = resolve; })) },
      save: async state => saved.push(structuredClone(state)), assertOwnership: context.assertOwnership, now: () => new Date() }));
    const rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(2000); await rejected;
    expect(h.state.pending.mayHaveExecuted).toBe(true); expect(h.state.phase).toBe('reconciliation-required'); expect(await h.probe(h.context)).toBe(false);
    finish({}); await vi.advanceTimersByTimeAsync(0); expect(h.state.pending).not.toBeNull(); expect(JSON.stringify(saved)).not.toContain('fixture-private-material');
  });
});
