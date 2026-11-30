import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createScopedGitHubClient } from '../../scripts/lib/credential-github-client.mjs';
import { createCredentialLeaseSupervisor } from '../../scripts/lib/credential-lease-supervisor.mjs';

vi.mock('node:child_process', () => ({ spawn: vi.fn(() => { throw new Error('External CLI disabled'); }), execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const REPO = 'fixture-org/fixture-repo', ALIAS = 'CONTENT_API_KEY', VALUE = 'fixture-private-material', UPDATED = '2026-11-30T12:00:00Z';
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  for (const name of ['GH_DEBUG', 'DEBUG', 'NODE_DEBUG']) vi.stubEnv(name, ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function harness(extra = {}) {
  const child = new EventEmitter(); child.stdin = new EventEmitter(); child.kill = vi.fn();
  const h = { child, lease: vi.fn(async () => true), exclusive: vi.fn(async () => true), flush: null };
  child.stdin.end = vi.fn((value, encoding, callback) => { h.flush = callback; queueMicrotask(() => callback()); });
  h.spawn = vi.fn(() => child);
  h.fetcher = vi.fn(async url => url.pathname === `/repos/${REPO}` ? Response.json({ id: 101, owner: { id: 202 }, full_name: REPO, fork: false })
    : Response.json({ name: ALIAS, updated_at: UPDATED }));
  h.client = createScopedGitHubClient({ repository: REPO, repositoryId: '101', ownerId: '202', tokenProvider: async () => 'fixture-explicit-auth',
    assertLease: h.lease, assertExclusiveWriter: h.exclusive, fetcher: h.fetcher, spawnProcess: h.spawn, ...extra });
  h.write = () => h.client.updateSecret(ALIAS, VALUE, { name: ALIAS, updatedAt: UPDATED }); return h;
}
describe('nonblocking scoped GitHub repository-secret process', () => {
  it('sends material only on stdin and ignores output without shell or inherited credentials', async () => {
    vi.stubEnv('UNRELATED_SECRET', 'fixture-unrelated'); vi.stubEnv('GH_ENTERPRISE_TOKEN', 'fixture-enterprise');
    const h = harness(), pending = h.write(); await vi.advanceTimersByTimeAsync(0);
    expect(h.client.isWriteQuiescent()).toBe(false);
    const [command, args, options] = h.spawn.mock.calls[0]; expect(command).toBe('gh'); expect(args).toEqual(['secret', 'set', ALIAS, '--repo', REPO]);
    expect(options).toMatchObject({ shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    expect(options.env).toMatchObject({ GH_HOST: 'github.com', GH_TOKEN: 'fixture-explicit-auth', GH_PROMPT_DISABLED: '1' });
    expect(options.env.UNRELATED_SECRET).toBeUndefined(); expect(options.env.GH_ENTERPRISE_TOKEN).toBeUndefined();
    expect(JSON.stringify(options)).not.toContain(VALUE); expect(JSON.stringify(args)).not.toContain(VALUE); expect(h.child.stdin.end.mock.calls[0].slice(0, 2)).toEqual([VALUE, 'utf8']);
    h.child.emit('close', 0, null); expect(await pending).toBeUndefined(); expect(h.client.isWriteQuiescent()).toBe(true); expect(h.child.kill).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('waits for both stdin flush and successful process close', async () => {
    const h = harness(); h.child.stdin.end.mockImplementation((value, encoding, callback) => { h.flush = callback; });
    let settled = false; const pending = h.write().then(() => { settled = true; }); await vi.advanceTimersByTimeAsync(0);
    h.child.emit('close', 0, null); await vi.advanceTimersByTimeAsync(0); expect(settled).toBe(false);
    h.flush(); await pending; expect(settled).toBe(true);
  });
  it.each(['spawn', 'process', 'stdin', 'flush', 'nonzero', 'signal'])('keeps %s failures uncertain and never exposes credential-bearing diagnostics', async failure => {
    const h = harness(); if (failure === 'spawn') h.spawn.mockImplementation(() => { throw new Error(VALUE); });
    if (failure === 'flush') h.child.stdin.end.mockImplementation((value, encoding, callback) => { h.flush = callback; });
    const pending = h.write(), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' }); await vi.advanceTimersByTimeAsync(0);
    if (failure === 'process') h.child.emit('error', new Error(VALUE));
    if (failure === 'stdin') h.child.stdin.emit('error', new Error(VALUE));
    if (failure === 'flush') h.flush(new Error(VALUE));
    if (failure === 'nonzero') h.child.emit('close', 1, null);
    if (failure === 'signal') h.child.emit('close', 0, 'SIGTERM');
    await rejected; expect(h.spawn).toHaveBeenCalledTimes(1);
    const error = await pending.catch(error => error); expect(error.message).not.toContain(VALUE); expect(error.cause).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });
  it('times out once, kills only the local process, and ignores late success/error', async () => {
    const h = harness(), pending = h.write(), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
    await vi.advanceTimersByTimeAsync(60000); await rejected; expect(h.child.kill).toHaveBeenCalledTimes(1);
    expect(h.client.isWriteQuiescent()).toBe(false);
    h.child.emit('close', 0, null); h.child.emit('error', new Error(VALUE)); h.child.stdin.emit('error', new Error(VALUE));
    expect(h.spawn).toHaveBeenCalledTimes(1); expect(h.child.kill).toHaveBeenCalledTimes(1); expect(h.client.isWriteQuiescent()).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });
  it('rechecks ownership after child success rather than claiming verified propagation', async () => {
    const h = harness(), pending = h.write(), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' });
    await vi.advanceTimersByTimeAsync(0); h.lease.mockResolvedValue(false); h.child.emit('close', 0, null); await rejected;
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });
  it('rejects drift/trailing newline or missing authority before process creation', async () => {
    const h = harness(); h.exclusive.mockResolvedValue(false); await expect(h.write()).rejects.toThrow(); expect(h.spawn).not.toHaveBeenCalled();
    h.exclusive.mockResolvedValue(true); await expect(h.client.updateSecret(ALIAS, `${VALUE}\n`, { name: ALIAS, updatedAt: UPDATED })).rejects.toThrow();
    await expect(h.client.updateSecret(ALIAS, VALUE, { name: ALIAS, updatedAt: 'older' })).rejects.toMatchObject({ code: 'GITHUB_CONFLICT' }); expect(h.spawn).not.toHaveBeenCalled();
  });
  it('allows lease heartbeats while an asynchronous child write is pending', async () => {
    const h = harness(), identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 };
    const lease = { identity, assertOwned: vi.fn(async () => true), renew: vi.fn(async ({ seconds }) => ({ identity, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() })) };
    const supervisor = createCredentialLeaseSupervisor({ lease, getExecutionApproval: async () => undefined, leaseSeconds: 30, heartbeatSeconds: 5, requestSeconds: 2 });
    const pending = supervisor.run(context => {
      const client = createScopedGitHubClient({ repository: REPO, repositoryId: '101', ownerId: '202', tokenProvider: async () => 'fixture-explicit-auth',
        assertLease: context.assertOwnership, assertExclusiveWriter: async () => true, fetcher: h.fetcher, spawnProcess: h.spawn });
      return client.updateSecret(ALIAS, VALUE, { name: ALIAS, updatedAt: UPDATED });
    });
    await vi.advanceTimersByTimeAsync(12000); expect(h.spawn).toHaveBeenCalledTimes(1); expect(lease.renew).toHaveBeenCalledTimes(3);
    h.child.emit('close', 0, null); await pending; expect(supervisor.isQuiescent()).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });
  it('does not allow a late child success to unfence failed supervision', async () => {
    const h = harness(), identity = { actorId: randomUUID(), leaseId: randomUUID(), leaseEpoch: 1 };
    const lease = { identity, assertOwned: vi.fn(async () => true), renew: vi.fn(async ({ seconds }) => ({ identity, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() })) };
    const supervisor = createCredentialLeaseSupervisor({ lease, getExecutionApproval: async () => undefined, leaseSeconds: 30, heartbeatSeconds: 5, requestSeconds: 2 });
    const pending = supervisor.run(context => {
      const client = createScopedGitHubClient({ repository: REPO, repositoryId: '101', ownerId: '202', tokenProvider: async () => 'fixture-explicit-auth',
        assertLease: context.assertOwnership, assertExclusiveWriter: async () => true, fetcher: h.fetcher, spawnProcess: h.spawn });
      return client.updateSecret(ALIAS, VALUE, { name: ALIAS, updatedAt: UPDATED });
    });
    const rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(0); lease.renew.mockRejectedValue(new Error(VALUE));
    await vi.advanceTimersByTimeAsync(5000); await rejected; expect(supervisor.status().actionPending).toBe(true);
    h.child.emit('close', 0, null); await vi.advanceTimersByTimeAsync(0); expect(supervisor.status().fenced).toBe(true); expect(supervisor.isQuiescent()).toBe(false);
  });
});
