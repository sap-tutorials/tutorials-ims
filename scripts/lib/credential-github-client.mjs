// Explicit repository-bound GitHub client. No auth keyring/env lookup, artifacts,
// generic public request method, default repository, secret delete or live registration.
import * as childProcess from 'node:child_process';
import { CoordinationError } from './credential-coordinator.mjs';
import { validateGitHubProofTicket } from './credential-github-proof.mjs';

const REPO = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
const FILE = /^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/;
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
function check(ok, code = 'GITHUB_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function safeRuntime() { check(!process.env.GH_DEBUG && !process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'GITHUB_UNSAFE_RUNTIME'); }
async function discard(response) { try { await response?.body?.cancel(); } catch { /* Body already consumed. */ } }
export function createScopedGitHubClient({ repository, repositoryId, ownerId, tokenProvider, assertLease, assertExclusiveWriter, fetcher = fetch, cli, spawnProcess } = {}) {
  check(typeof repository === 'string' && REPO.test(repository) && typeof repositoryId === 'string' && RUN.test(repositoryId)
    && typeof ownerId === 'string' && RUN.test(ownerId) && typeof tokenProvider === 'function' && typeof assertLease === 'function');
  check(cli === undefined || typeof cli === 'function'); check(spawnProcess === undefined || typeof spawnProcess === 'function');
  const prefix = `/repos/${repository}`;
  let activeWrites = 0;
  async function writeSecret(alias, value, env) {
    const args = ['secret', 'set', alias, '--repo', repository];
    if (cli) {
      // Explicit injected test/runner transport; it must be nonblocking in an
      // admitted supervised runner. No synchronous production default remains.
      activeWrites++;
      try { await cli('gh', args, { input: value, encoding: 'utf8', timeout: 60000, stdio: ['pipe', 'ignore', 'ignore'], env }); }
      finally { activeWrites--; }
      return;
    }
    await new Promise((resolve, reject) => {
      let child, timer, settled = false, flushed = false, closed = false, exited = false;
      const finish = failed => {
        if (settled) return;
        if (!failed && (!flushed || !closed)) return;
        settled = true; clearTimeout(timer);
        if (failed) { try { child?.kill(); } catch { /* Local termination is not an external-write fence. */ } reject(new CoordinationError('GITHUB_UPDATE_UNCERTAIN')); }
        else resolve();
      };
      try {
        child = (spawnProcess ?? childProcess.spawn)('gh', args, { env, shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        activeWrites++;
        timer = setTimeout(() => finish(true), 60000);
        child.on('error', () => finish(true));
        child.on('close', (code, signal) => {
          if (!exited) { exited = true; activeWrites--; }
          if (code !== 0 || signal) finish(true); else { closed = true; finish(false); }
        });
        check(child.stdin && typeof child.stdin.end === 'function', 'GITHUB_UPDATE_UNCERTAIN');
        child.stdin.on('error', () => finish(true));
        child.stdin.end(value, 'utf8', error => { if (error) finish(true); else { flushed = true; finish(false); } });
      } catch { finish(true); }
    });
  }
  async function guard() {
    safeRuntime();
    try { check(await assertLease() === true, 'GITHUB_LEASE_REQUIRED'); }
    catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_LEASE_REQUIRED'); }
  }
  async function token() { const value = await tokenProvider(); check(typeof value === 'string' && value.length > 0 && !/\s/.test(value), 'GITHUB_AUTH_UNAVAILABLE'); return value; }
  async function request(path, { method = 'GET', body, missing = false } = {}) {
    let response;
    try {
      await guard();
      const url = new URL(path, 'https://api.github.com');
      check(url.origin === 'https://api.github.com' && (url.pathname.startsWith(`${prefix}/`) || url.pathname === prefix), 'GITHUB_SCOPE_MISMATCH');
      const auth = await token(); await guard();
      response = await fetcher(url, { method, redirect: 'manual', signal: AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${auth}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'X-GitHub-Api-Version': '2026-03-10' },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      await guard();
      if (missing && response.status === 404) { await discard(response); return null; }
      check(response.ok, 'GITHUB_REQUEST_FAILED');
      if (response.status === 204) { await discard(response); return null; }
      const text = await response.text(); check(Buffer.byteLength(text) <= 2 * 1024 * 1024, 'GITHUB_INVALID_RESPONSE');
      await guard();
      return JSON.parse(text);
    } catch (error) { await discard(response); throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_REQUEST_UNCERTAIN'); }
  }
  async function verifyRepository() {
    const repo = await request(prefix);
    check(String(repo.id) === repositoryId && String(repo.owner?.id) === ownerId && repo.full_name?.toLowerCase() === repository.toLowerCase() && repo.fork === false, 'GITHUB_SCOPE_MISMATCH');
  }
  const api = {
    scope: Object.freeze({ repository, repositoryId, ownerId }),
    // Local process idleness only, not proof that an uncertain remote write stopped.
    isWriteQuiescent: () => activeWrites === 0,
    async secretMetadata(alias) {
      check(typeof alias === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/.test(alias));
      await verifyRepository();
      const value = await request(`${prefix}/actions/secrets/${alias}`, { missing: true });
      check(value?.name === alias && typeof value.updated_at === 'string' && Number.isFinite(Date.parse(value.updated_at)), 'GITHUB_SECRET_MISSING');
      return { name: alias, updatedAt: value.updated_at };
    },
    async verifySources({ ref, sha, files, workflow }) {
      check(typeof ref === 'string' && /^refs\/heads\/[A-Za-z0-9_./-]+$/.test(ref) && SHA.test(sha) && FILE.test(workflow)
        && files && Object.getPrototypeOf(files) === Object.prototype && Object.keys(files).length > 0 && Object.keys(files).length <= 200);
      await verifyRepository();
      const current = await request(`${prefix}/git/ref/heads/${ref.slice('refs/heads/'.length)}`);
      check(current.object?.sha === sha, 'GITHUB_SOURCE_DRIFT');
      const active = await request(`${prefix}/actions/workflows/${workflow.split('/').at(-1)}`);
      check(active.path === workflow && active.state === 'active', 'GITHUB_SOURCE_DRIFT');
      const directory = await request(`${prefix}/contents/.github/workflows?ref=${sha}`);
      check(Array.isArray(directory) && directory.every(file => typeof file.path === 'string'
        && (!/\.ya?ml$/.test(file.path) || file.type === 'file')), 'GITHUB_INVALID_RESPONSE');
      const actualPaths = directory.filter(file => file.type === 'file' && /\.ya?ml$/.test(file.path)).map(file => file.path).sort();
      const expectedPaths = Object.keys(files).filter(path => path.startsWith('.github/workflows/')).sort();
      check(JSON.stringify(actualPaths) === JSON.stringify(expectedPaths), 'GITHUB_SOURCE_DRIFT');
      for (const [path, expected] of Object.entries(files)) {
        check(/^(?:\.github\/workflows|scripts)\/[A-Za-z0-9_./-]+$/.test(path) && !path.split('/').includes('..') && SHA.test(expected));
        const file = await request(`${prefix}/contents/${path}?ref=${sha}`);
        check(file.type === 'file' && file.sha === expected, 'GITHUB_SOURCE_DRIFT');
      }
      check(Object.hasOwn(files, workflow), 'GITHUB_SOURCE_DRIFT');
      // Detect a moving branch during the multi-request source inspection.
      const final = await request(`${prefix}/git/ref/heads/${ref.slice('refs/heads/'.length)}`);
      check(final.object?.sha === sha, 'GITHUB_SOURCE_DRIFT');
    },
    async dispatch(workflow, ref, ticket) {
      check(FILE.test(workflow) && /^refs\/heads\/[A-Za-z0-9_./-]+$/.test(ref) && ticket?.requestId);
      const checked = validateGitHubProofTicket(ticket);
      const result = await request(`${prefix}/actions/workflows/${workflow.split('/').at(-1)}/dispatches`, { method: 'POST', body: {
        ref: ref.slice('refs/heads/'.length), inputs: { request_id: checked.requestId, ticket: JSON.stringify(checked) },
      } });
      check(result && RUN.test(String(result.workflow_run_id)), 'GITHUB_DISPATCH_UNCERTAIN');
      return { runId: String(result.workflow_run_id), runAttempt: '1' };
    },
    async run(runId) {
      check(typeof runId === 'string' && RUN.test(runId));
      const result = await request(`${prefix}/actions/runs/${runId}`);
      check(String(result.id) === runId && String(result.repository?.id) === repositoryId && String(result.repository?.owner?.id) === ownerId
        && result.repository?.full_name?.toLowerCase() === repository.toLowerCase(), 'GITHUB_INVALID_RESPONSE');
      return result;
    },
    async listRuns(workflow, status) {
      check(FILE.test(workflow) && ACTIVE.includes(status));
      await verifyRepository();
      const rows = []; let total = null;
      for (let page = 1; page <= 10; page++) {
        // No created-time cutoff: old, newly queued and rerun jobs all count.
        const query = new URLSearchParams({ status, per_page: '100', page: String(page) });
        const result = await request(`${prefix}/actions/workflows/${workflow.split('/').at(-1)}/runs?${query}`);
        check(Array.isArray(result.workflow_runs) && Number.isInteger(result.total_count) && result.total_count >= 0 && result.total_count <= 1000
          && (total === null || total === result.total_count), 'GITHUB_DRAIN_UNKNOWN');
        total = result.total_count; rows.push(...result.workflow_runs);
        if (rows.length === total) break;
        check(result.workflow_runs.length > 0, 'GITHUB_DRAIN_UNKNOWN');
      }
      check(rows.length === total && new Set(rows.map(run => String(run.id))).size === rows.length, 'GITHUB_DRAIN_UNKNOWN');
      return rows;
    },
    async updateSecret(alias, value, expectedMetadata) {
      // gh trims trailing CR/LF from stdin. Reject rather than silently change
      // the credential; multiline values ending in a newline need a REST writer.
      check(typeof alias === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/.test(alias) && typeof value === 'string' && value.length > 0
        && Buffer.byteLength(value) <= 65536 && !/[\r\n]$/.test(value));
      check(typeof assertExclusiveWriter === 'function', 'GITHUB_LEASE_REQUIRED');
      try {
        await guard(); check(await assertExclusiveWriter() === true, 'GITHUB_LEASE_REQUIRED');
        const current = await api.secretMetadata(alias);
        check(expectedMetadata?.name === alias && expectedMetadata.updatedAt === current.updatedAt, 'GITHUB_CONFLICT');
        const auth = await token();
        await guard(); check(await assertExclusiveWriter() === true, 'GITHUB_LEASE_REQUIRED');
        const env = { GH_HOST: 'github.com', GH_TOKEN: auth, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' };
        for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) if (process.env[key]) env[key] = process.env[key];
        // Existing CLI's sealed-box path, with explicit auth. The value is stdin,
        // never --body, shell interpolation, environment, disk or returned output.
        await writeSecret(alias, value, env);
        await guard(); check(await assertExclusiveWriter() === true, 'GITHUB_LEASE_REQUIRED');
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_UPDATE_UNCERTAIN'); }
    },
  };
  return api;
}
