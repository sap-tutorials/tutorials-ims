import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGithubClient, CI_CONSUMERS } from '../../scripts/lib/credential-rotation-github.mjs';
import { CI_REPO, PROOF_WORKFLOW } from '../../scripts/credential-rotation-ci-proof.mjs';

const SHA = 'a'.repeat(40);
const REQUEST = '11111111-1111-4111-8111-111111111111';
const files = [PROOF_WORKFLOW, 'scripts/credential-rotation-ci-proof.mjs', 'scripts/credential-rotation.mjs',
  'scripts/lib/credential-rotation-ai-author.mjs', 'scripts/lib/credential-rotation-github.mjs'];
const makeRef = () => ({ requestId: REQUEST, challenge: 'b'.repeat(64), runId: null, sha: SHA, dispatched: false, acknowledged: false, dispatchAttempts: 0 });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ci-proof-test-'));
  for (const path of files) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), readFileSync(path)); }
  const ref = makeRef();
  const run = () => ({ id: 123, head_sha: SHA, head_branch: 'main', path: PROOF_WORKFLOW, event: 'workflow_dispatch', run_attempt: 1,
    repository: { full_name: CI_REPO }, status: 'completed', conclusion: 'success', display_title: `AI Core credential proof ${REQUEST}` });
  const proof = () => ({ version: 1, repository: CI_REPO, requestId: REQUEST, challenge: ref.challenge, runId: '123', sha: SHA,
    fingerprint: 'c'.repeat(64), authenticated: true, tokenStatus: 200, apiStatus: 200, failureCode: null });
  const gh = vi.fn(args => {
    if (args[0] === 'auth') return 'test-only-token';
    if (args[0] === 'run') writeFileSync(join(args[args.indexOf('--dir') + 1], 'proof.json'), JSON.stringify(proof()));
    return '';
  });
  const source = path => Response.json({ type: 'file', encoding: 'base64', sha: 'd'.repeat(40), content: readFileSync(join(root, path)).toString('base64') });
  const fetcher = vi.fn(async (url, options = {}) => {
    const u = new URL(url);
    if (options.method === 'POST') return new Response(null, { status: 204 });
    if (u.pathname.endsWith('/credential-rotation-verify.yml/runs')) return Response.json({ total_count: 1, workflow_runs: [run()] });
    if (u.pathname.endsWith('/actions/runs/123')) return Response.json(run());
    if (u.pathname.includes('/contents/')) return source(u.pathname.split('/contents/')[1]);
    throw new Error('Unexpected fixture request');
  });
  const client = createGithubClient({ gh, fetcher, sleep: async () => {}, root });
  return { root, ref, run, proof, gh, source, fetcher, client, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('GitHub proof attribution and artifacts', () => {
  it('downloads only the selected immutable run artifact and checks exact local verifier source', async () => {
    const h = fixture();
    try {
      const result = await h.client.prove(h.ref, () => {});
      expect(result.runId).toBe('123'); expect(h.ref.acknowledged).toBe(true);
      expect(h.gh.mock.calls.find(([args]) => args[0] === 'run')[0]).toEqual(expect.arrayContaining(['123', '--name', `credential-proof-${REQUEST}`, '--repo', CI_REPO]));
      expect(h.fetcher.mock.calls.every(([, options]) => options.redirect === 'manual')).toBe(true);
    } finally { h.cleanup(); }
  });
  it.each([{ run_attempt: 2 }, { head_sha: 'f'.repeat(40) }, { head_branch: 'untrusted' }, { path: '.github/workflows/other.yml' }])('refuses mismatched run %j before downloading', async changes => {
    const h = fixture();
    try {
      h.ref.runId = '123';
      h.fetcher.mockImplementation(async url => new URL(url).pathname.endsWith('/actions/runs/123') ? Response.json({ ...h.run(), ...changes }) : h.source(PROOF_WORKFLOW));
      await expect(h.client.readProof(h.ref)).rejects.toThrow(/run identity/);
      expect(h.gh.mock.calls.some(([args]) => args[0] === 'run')).toBe(false);
    } finally { h.cleanup(); }
  });
  it('refuses verifier source mismatch before downloading', async () => {
    const h = fixture();
    try {
      h.ref.runId = '123';
      const original = h.fetcher.getMockImplementation();
      h.fetcher.mockImplementation((url, options) => new URL(url).pathname.includes('/contents/')
        ? Response.json({ type: 'file', encoding: 'base64', sha: SHA, content: Buffer.from('unreviewed code').toString('base64') }) : original(url, options));
      await expect(h.client.readProof(h.ref)).rejects.toThrow(/differs from the local/);
      expect(h.gh.mock.calls.some(([args]) => args[0] === 'run')).toBe(false);
    } finally { h.cleanup(); }
  });
  it.each(['oversized', 'extra', 'malformed'])('rejects %s artifact without reflecting content', async kind => {
    const h = fixture();
    try {
      h.ref.runId = '123';
      const original = h.gh.getMockImplementation();
      h.gh.mockImplementation(args => {
        const result = original(args);
        if (args[0] === 'run') {
          const dir = args[args.indexOf('--dir') + 1];
          if (kind === 'extra') writeFileSync(join(dir, 'extra.json'), '{}');
          else writeFileSync(join(dir, 'proof.json'), kind === 'oversized' ? 'x'.repeat(17_000) : 'sensitive-test-marker');
        }
        return result;
      });
      await expect(h.client.readProof(h.ref)).rejects.toThrow(/(bounded metadata|contents withheld)/);
    } finally { h.cleanup(); }
  });
  it.skipIf(process.platform === 'win32')('rejects an artifact symlink', async () => {
    const h = fixture();
    try {
      h.ref.runId = '123';
      h.gh.mockImplementation(args => {
        if (args[0] === 'auth') return 'test-only-token';
        if (args[0] === 'run') symlinkSync(join(h.root, 'scripts/credential-rotation.mjs'), join(args[args.indexOf('--dir') + 1], 'proof.json'));
        return '';
      });
      await expect(h.client.readProof(h.ref)).rejects.toThrow(/bounded metadata/);
    } finally { h.cleanup(); }
  });
});

describe('ambiguous read-only workflow dispatch', () => {
  it('finds an accepted-but-unacknowledged job without another dispatch', async () => {
    const h = fixture();
    try {
      const original = h.fetcher.getMockImplementation();
      h.fetcher.mockImplementation((url, options) => { if (options.method === 'POST') throw new Error('Lost acknowledgment'); return original(url, options); });
      await h.client.prove(h.ref, () => {});
      expect(h.ref.runId).toBe('123');
      expect(h.fetcher.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
    } finally { h.cleanup(); }
  });
  it('safely retries an unaccepted read-only dispatch, without any secret write', async () => {
    const h = fixture();
    try {
      let dispatched = 0;
      const original = h.fetcher.getMockImplementation();
      h.fetcher.mockImplementation((url, options) => {
        if (options.method === 'POST' && ++dispatched === 1) throw new Error('Never accepted');
        if (new URL(url).pathname.endsWith('/credential-rotation-verify.yml/runs') && dispatched === 1) return Response.json({ total_count: 0, workflow_runs: [] });
        return original(url, options);
      });
      await h.client.prove(h.ref, () => {});
      expect(h.ref.dispatchAttempts).toBe(2); expect(h.ref.runId).toBe('123');
      expect(h.fetcher.mock.calls.filter(([, options]) => options.method === 'POST').every(([url]) => new URL(url).pathname.endsWith('/dispatches'))).toBe(true);
    } finally { h.cleanup(); }
  });
});

describe('consistent consumer run tracking', () => {
  it('queries all statuses in frozen creation ranges and rechecks individual run IDs', async () => {
    const fetcher = vi.fn(async url => {
      const u = new URL(url);
      expect(u.searchParams.has('status')).toBe(false);
      if (u.pathname.endsWith('/actions/runs/77')) return Response.json({ id: 77, repository: { full_name: CI_REPO }, path: CI_CONSUMERS[0], status: 'in_progress' });
      const path = CI_CONSUMERS.find(path => u.pathname.includes(path.split('/').at(-1)));
      return Response.json({ total_count: path === CI_CONSUMERS[0] ? 1 : 0, workflow_runs: path === CI_CONSUMERS[0] ? [{ id: 77, path, status: 'waiting', run_attempt: 1 }] : [] });
    });
    const client = createGithubClient({ gh: () => 'test-only-token', fetcher });
    expect(await client.activeConsumers()).toEqual([{ id: '77', path: CI_CONSUMERS[0], status: 'waiting', attempt: 1 }]);
    expect(await client.trackedConsumers(['77'])).toEqual([{ id: '77', path: CI_CONSUMERS[0], status: 'in_progress' }]);
    expect(fetcher.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/runs')).every(([url]) => new URL(url).searchParams.get('created').includes('..'))).toBe(true);
  });
  it('partitions searches exceeding GitHub’s 1,000-result cap instead of truncating', async () => {
    const counts = new Map();
    const fetcher = vi.fn(async url => {
      const u = new URL(url); const file = u.pathname.split('/').at(-2);
      const n = (counts.get(file) ?? 0) + 1; counts.set(file, n);
      if (n === 1) return Response.json({ total_count: 1001, workflow_runs: [] });
      return Response.json({ total_count: 0, workflow_runs: [] });
    });
    const client = createGithubClient({ gh: () => 'test-only-token', fetcher });
    expect(await client.activeConsumers()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(9);
    expect([...counts.values()]).toEqual([3, 3, 3]);
  });
});
