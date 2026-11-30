import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createScopedGitHubClient } from '../../scripts/lib/credential-github-client.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const REPO = 'fixture-org/fixture-repo', SHA = 'a'.repeat(40), FILE = '.github/workflows/proof.yml';
const META = { name: 'CONTENT_API_KEY', updated_at: '2026-11-30T11:00:00Z' };
beforeEach(() => {
  for (const key of ['GH_DEBUG', 'DEBUG', 'NODE_DEBUG']) vi.stubEnv(key, '');
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function harness(extra = {}) {
  const h = { lease: vi.fn(async () => true), writer: vi.fn(async () => true), cli: vi.fn(),
    repository: { id: 101, owner: { id: 202 }, full_name: REPO, fork: false },
    sources: { ref: 'refs/heads/DEV', sha: SHA, workflow: FILE, files: { [FILE]: 'b'.repeat(40), 'scripts/proof.mjs': 'c'.repeat(40) } } };
  h.transport = vi.fn(async url => {
    const path = url.pathname.replace(`/repos/${REPO}`, '');
    if (!path) return Response.json(h.repository);
    if (path.startsWith('/git/ref/')) return Response.json({ object: { sha: SHA } });
    if (path === '/actions/workflows/proof.yml') return Response.json({ path: FILE, state: 'active' });
    if (path === '/contents/.github/workflows') return Response.json([{ path: FILE, type: 'file' }]);
    if (path.startsWith('/contents/')) return Response.json({ type: 'file', sha: h.sources.files[path.slice('/contents/'.length)] });
    if (path.startsWith('/actions/secrets/')) return Response.json(META);
    if (path.endsWith('/dispatches')) return Response.json({ workflow_run_id: 303 });
    if (path === '/actions/runs/303') return Response.json({ id: 303, repository: h.repository });
    if (path.endsWith('/runs')) return Response.json({ total_count: 0, workflow_runs: [] });
    throw new Error('Unexpected mock path');
  });
  h.client = createScopedGitHubClient({ repository: REPO, repositoryId: '101', ownerId: '202', tokenProvider: async () => 'fixture-explicit-auth',
    assertLease: h.lease, assertExclusiveWriter: h.writer, fetcher: h.transport, cli: h.cli, ...extra });
  return h;
}
function ticket() {
  const requestId = randomUUID();
  return { version: 1, requestId, audience: `https://fixture.example.test/credential-proofs/${requestId}`, runId: randomUUID(), manifestIdentity: 'd'.repeat(64),
    operation: 'destination-new', targetId: 'github', intentId: randomUUID(), challenge: randomUUID(), reference: randomUUID(),
    nonce: 'A'.repeat(43), expiresAt: '2026-11-30T11:02:00.000Z', requireAuthentication: true };
}
describe('explicit repository GitHub client', () => {
  it('requires explicit credentials and ownership without invoking defaults', () => {
    expect(() => createScopedGitHubClient()).toThrow(); expect(execFileSync).not.toHaveBeenCalled();
  });
  it('pins public API host, version, token and redirect handling', async () => {
    const h = harness(); expect(await h.client.secretMetadata(META.name)).toEqual({ name: META.name, updatedAt: META.updated_at });
    for (const [url, options] of h.transport.mock.calls) {
      expect(url.origin).toBe('https://api.github.com'); expect(options.redirect).toBe('manual');
      expect(options.headers).toMatchObject({ authorization: 'Bearer fixture-explicit-auth', 'X-GitHub-Api-Version': '2026-03-10' });
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([{ id: 999 }, { owner: { id: 999 } }, { fork: true }, { full_name: 'other/repo' }])('rejects repository drift %j', async change => {
    const h = harness(); Object.assign(h.repository, change);
    await expect(h.client.secretMetadata(META.name)).rejects.toMatchObject({ code: 'GITHUB_SCOPE_MISMATCH' }); expect(h.cli).not.toHaveBeenCalled();
  });
  it('requires exact source files and rechecks the branch after inspection', async () => {
    const h = harness(); await h.client.verifySources(h.sources);
    expect(h.transport.mock.calls.filter(([url]) => url.pathname.includes('/git/ref/'))).toHaveLength(2);
  });
  it('rejects a newly introduced unreviewed workflow', async () => {
    const h = harness(), normal = h.transport.getMockImplementation();
    h.transport.mockImplementation(url => url.pathname.endsWith('/contents/.github/workflows')
      ? Response.json([{ path: FILE, type: 'file' }, { path: '.github/workflows/unknown.yml', type: 'file' }]) : normal(url));
    await expect(h.client.verifySources(h.sources)).rejects.toMatchObject({ code: 'GITHUB_SOURCE_DRIFT' });
  });
  it('rejects branch movement during source checks', async () => {
    const h = harness(), normal = h.transport.getMockImplementation(); let refs = 0;
    h.transport.mockImplementation(url => url.pathname.includes('/git/ref/') && ++refs === 2 ? Response.json({ object: { sha: 'e'.repeat(40) } }) : normal(url));
    await expect(h.client.verifySources(h.sources)).rejects.toMatchObject({ code: 'GITHUB_SOURCE_DRIFT' });
  });
  it('uses the returned dispatch run ID, with only a validated public ticket', async () => {
    const h = harness(), t = ticket(); expect(await h.client.dispatch(FILE, 'refs/heads/DEV', t)).toEqual({ runId: '303', runAttempt: '1' });
    expect(JSON.parse(h.transport.mock.calls[0][1].body)).toEqual({ ref: 'DEV', inputs: { request_id: t.requestId, ticket: JSON.stringify(t) } });
    await expect(h.client.dispatch(FILE, 'refs/heads/DEV', { ...t, secret: 'fixture-private' })).rejects.toThrow();
    expect(h.transport).toHaveBeenCalledTimes(1);
  });
  it('keeps a legacy empty dispatch acknowledgement uncertain', async () => {
    const h = harness({ fetcher: async () => new Response(null, { status: 204 }) });
    await expect(h.client.dispatch(FILE, 'refs/heads/DEV', ticket())).rejects.toMatchObject({ code: 'GITHUB_DISPATCH_UNCERTAIN' });
  });
  it('never follows redirects or reveals raw transport errors', async () => {
    const h = harness({ fetcher: async () => new Response('fixture-private', { status: 302, headers: { location: 'https://other.example.test' } }) });
    await expect(h.client.secretMetadata(META.name)).rejects.toMatchObject({ code: 'GITHUB_REQUEST_FAILED' });
    const bad = harness({ fetcher: async () => { throw new Error('fixture-private'); } });
    try { await bad.client.secretMetadata(META.name); } catch (error) { expect(error.message).not.toContain('fixture-private'); expect(error.cause).toBeUndefined(); }
  });
  it('blocks missing/lost leases before any request', async () => {
    const h = harness(); h.lease.mockResolvedValue(false);
    await expect(h.client.secretMetadata(META.name)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' }); expect(h.transport).not.toHaveBeenCalled();
  });
  it('blocks debugging even with explicit auth', async () => {
    const h = harness(); vi.stubEnv('GH_DEBUG', 'api');
    await expect(h.client.secretMetadata(META.name)).rejects.toMatchObject({ code: 'GITHUB_UNSAFE_RUNTIME' }); expect(h.transport).not.toHaveBeenCalled();
  });
  it('writes only stdin with explicit auth, no inherited credentials or credential output', async () => {
    vi.stubEnv('GH_ENTERPRISE_TOKEN', 'fixture-other-auth'); vi.stubEnv('UNRELATED_SECRET', 'fixture-other-secret');
    const h = harness(), expected = { name: META.name, updatedAt: META.updated_at };
    expect(await h.client.updateSecret(META.name, 'fixture-private-material', expected)).toBeUndefined();
    const [command, args, options] = h.cli.mock.calls[0];
    expect(command).toBe('gh'); expect(args).toEqual(['secret', 'set', META.name, '--repo', REPO]);
    expect(options.input).toBe('fixture-private-material'); expect(options.env.GH_TOKEN).toBe('fixture-explicit-auth');
    expect(options.env.GH_ENTERPRISE_TOKEN).toBeUndefined(); expect(options.env.UNRELATED_SECRET).toBeUndefined();
    expect(JSON.stringify(args)).not.toContain('fixture-private-material'); expect(h.writer).toHaveBeenCalledTimes(3);
  });
  it.each(['writer', 'metadata', 'missing'])('blocks unsafe writes: %s', async failure => {
    const h = harness(failure === 'missing' ? { assertExclusiveWriter: undefined } : {});
    if (failure === 'writer') h.writer.mockResolvedValue(false);
    await expect(h.client.updateSecret(META.name, 'fixture-private-material', { name: META.name, updatedAt: failure === 'metadata' ? 'old' : META.updated_at })).rejects.toThrow();
    expect(h.cli).not.toHaveBeenCalled();
  });
  it('leaves CLI failure uncertain without including stdin/stderr in errors', async () => {
    const h = harness(); h.cli.mockImplementation(() => { throw new Error('fixture-private-material'); });
    await expect(h.client.updateSecret(META.name, 'fixture-private-material', { name: META.name, updatedAt: META.updated_at })).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
  });
  it('rejects trailing newline material rather than letting gh trim it', async () => {
    const h = harness(); await expect(h.client.updateSecret(META.name, 'fixture-private\n', { name: META.name, updatedAt: META.updated_at })).rejects.toThrow();
    expect(h.cli).not.toHaveBeenCalled(); expect(h.transport).not.toHaveBeenCalled();
  });
  it('lists every active status without a time cutoff', async () => {
    const h = harness(); expect(await h.client.listRuns(FILE, 'queued')).toEqual([]);
    const url = h.transport.mock.calls.at(-1)[0]; expect(url.searchParams.get('status')).toBe('queued'); expect(url.searchParams.has('created')).toBe(false);
  });
  it.each(['overflow', 'drift', 'duplicate', 'empty'])('fails closed for incomplete pagination: %s', async failure => {
    let page = 0;
    const h = harness({ fetcher: async url => {
      if (!url.pathname.endsWith('/runs')) return Response.json({ id: 101, owner: { id: 202 }, full_name: REPO, fork: false });
      page++;
      return Response.json({ total_count: failure === 'overflow' ? 1001 : failure === 'drift' && page > 1 ? 3 : 2,
        workflow_runs: failure === 'empty' ? [] : failure === 'duplicate' ? [{ id: 1 }, { id: 1 }] : [{ id: page }] });
    } });
    await expect(h.client.listRuns(FILE, 'queued')).rejects.toMatchObject({ code: 'GITHUB_DRAIN_UNKNOWN' });
  });
});
