import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parse as parseYaml } from 'yaml';
import { RotationError } from '../credential-rotation.mjs';
import { CI_REPO, CI_SECRET, PROOF_WORKFLOW, UUID_PATTERN, HEX_PATTERN } from '../credential-rotation-ci-proof.mjs';

export const CI_CONSUMERS = Object.freeze([
  '.github/workflows/rebuild-content.yml',
  '.github/workflows/rebuild-content-qa.yml',
  '.github/workflows/mcp-ux-weekly.yml',
]);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const VERIFIER_FILES = [PROOF_WORKFLOW, 'scripts/credential-rotation-ci-proof.mjs', 'scripts/credential-rotation.mjs',
  'scripts/lib/credential-rotation-ai-author.mjs', 'scripts/lib/credential-rotation-github.mjs'];
const PREFIX = `/repos/${CI_REPO}`;
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[1-9][0-9]*$/;
function fail(code, message) { throw new RotationError(code, message); }

export function runGh(args, input, execute = execFileSync) {
  const env = { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' };
  delete env.GH_DEBUG;
  try {
    return execute('gh', args, { input, env, encoding: 'utf8', timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch { fail('GH_CLI_FAILED', 'GitHub CLI failed; raw output and input withheld.'); }
}

export function validateConsumerSources(files) {
  const consumers = [];
  for (const [path, contents] of Object.entries(files)) {
    let workflow;
    try { workflow = parseYaml(contents); } catch { fail('INVALID_WORKFLOW', 'Could not parse workflow source; contents withheld.'); }
    const strings = [];
    const walk = value => {
      if (typeof value === 'string') strings.push(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(workflow);
    let usesCiSecret = false;
    for (const value of strings) {
      for (const expression of githubExpressions(value)) {
        const remaining = expression.replace(/\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\2\s*\])/gi, (_match, dot, _quote, bracket) => {
          if ((dot ?? bracket).toUpperCase() === CI_SECRET) usesCiSecret = true;
          return '';
        });
        if (/\bsecrets\b/i.test(remaining)) fail('INDIRECT_SECRET_ACCESS', 'Indirect secret access requires review; refusing an incomplete consumer inventory.');
      }
    }
    for (const job of Object.values(workflow?.jobs ?? {})) {
      if (job.uses && job.secrets) fail('INDIRECT_SECRET_ACCESS', 'Reusable workflow secret forwarding requires review.');
    }
    if (!usesCiSecret) continue;
    if (![...CI_CONSUMERS, PROOF_WORKFLOW].includes(path)) fail('UNKNOWN_CI_CONSUMER', 'An unreviewed workflow consumes the shared AI Core secret.');
    for (const job of Object.values(workflow.jobs ?? {})) {
      if (job.environment || job.uses || job.secrets) fail('CI_SCOPE_CHANGED', 'Consumer environment/reusable-workflow scope requires review before rotation.');
    }
    consumers.push(path);
  }
  if (JSON.stringify(consumers.sort()) !== JSON.stringify([...CI_CONSUMERS, PROOF_WORKFLOW].sort())) {
    fail('CI_SCOPE_CHANGED', 'Expected exactly the three reviewed consumers and the dedicated verifier.');
  }
  return consumers;
}

export function githubExpressions(value) {
  const expressions = [];
  let cursor = 0;
  while ((cursor = value.indexOf('${{', cursor)) !== -1) {
    const start = cursor + 3;
    let quote = null, end = -1;
    for (let i = start; i < value.length; i++) {
      const character = value[i];
      if (quote) {
        if (character === quote && value[i + 1] === quote) { i++; continue; }
        if (quote === '"' && character === '\\') { i++; continue; }
        if (character === quote) quote = null;
      } else if (character === "'" || character === '"') quote = character;
      else if (character === '}' && value[i + 1] === '}') { end = i; break; }
    }
    if (end === -1) fail('INVALID_WORKFLOW_EXPRESSION', 'Unterminated workflow expression; refusing incomplete secret inventory.');
    expressions.push(value.slice(start, end)); cursor = end + 2;
  }
  return expressions;
}

export function validateProof(proof, ref, { identityOnly = false } = {}) {
  const fields = ['version', 'repository', 'requestId', 'challenge', 'runId', 'sha', 'fingerprint', 'authenticated', 'tokenStatus', 'apiStatus', 'failureCode'];
  if (!proof || Object.keys(proof).sort().join(',') !== fields.sort().join(',')
    || proof.version !== 1 || proof.repository !== CI_REPO || proof.requestId !== ref.requestId
    || proof.challenge !== ref.challenge || proof.runId !== ref.runId || proof.sha !== ref.sha
    || !HEX_PATTERN.test(proof.fingerprint) || typeof proof.authenticated !== 'boolean'
    || proof.authenticated && (proof.tokenStatus !== 200 || proof.apiStatus !== 200 || proof.failureCode !== null)
    || !proof.authenticated && (![null, 400, 401].includes(proof.tokenStatus) || proof.apiStatus !== null
      || typeof proof.failureCode !== 'string' || !/^[A-Z_]{3,40}$/.test(proof.failureCode))) {
    fail('INVALID_CI_PROOF', 'CI proof is missing, mismatched, or unsuccessful; raw data withheld.');
  }
  if (!identityOnly && !proof.authenticated) fail('CI_AUTH_NOT_VERIFIED', 'CI credential identity matched, but authentication/read-only access did not pass.');
  return proof;
}

export function createGithubClient({ gh = runGh, fetcher = fetch, sleep = delay, root = ROOT } = {}) {
  let token;
  async function request(path, { method = 'GET', body, missing = false } = {}) {
    const url = new URL(path, 'https://api.github.com');
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith(`${PREFIX}/`)) fail('UNTRUSTED_GH_URL', 'Rejected GitHub API URL.');
    token ??= gh(['auth', 'token', '--hostname', 'github.com']);
    if (!token || /\s/.test(token)) fail('GH_AUTH_FAILED', 'GitHub did not supply an authentication token.');
    let response;
    try {
      response = await fetcher(url, { method, redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { fail('GH_NETWORK_FAILED', 'GitHub request failed or timed out; raw details withheld.'); }
    if (missing && response.status === 404) return null;
    if (!response.ok) fail('GH_REQUEST_FAILED', `GitHub request returned HTTP ${response.status}; body withheld.`);
    if (response.status === 204) return null;
    try { return await response.json(); } catch { fail('INVALID_GH_RESPONSE', 'Expected GitHub JSON response; body withheld.'); }
  }
  async function contents(path, sha) {
    if (!SHA.test(sha)) fail('INVALID_CI_REF', 'Invalid trusted source revision.');
    const file = await request(`${PREFIX}/contents/${path}?ref=${sha}`);
    if (file?.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string' || !SHA.test(file.sha)) {
      fail('INVALID_GH_RESPONSE', 'GitHub source content is unavailable.');
    }
    return { sha: file.sha, text: Buffer.from(file.content, 'base64').toString('utf8') };
  }
  async function assertVerifierSource(sha) {
    for (const path of VERIFIER_FILES) {
      const remote = await contents(path, sha);
      const local = readFileSync(join(root, path), 'utf8');
      if (remote.text.replace(/\r\n/g, '\n') !== local.replace(/\r\n/g, '\n')) {
        fail('VERIFIER_SOURCE_MISMATCH', 'Published verifier source differs from the local reviewed source. Merge the reviewed change and refresh the checkout first.');
      }
    }
  }
  async function preflight() {
    const workflow = await request(`${PREFIX}/actions/workflows/credential-rotation-verify.yml`, { missing: true });
    if (!workflow || workflow.state !== 'active' || workflow.path !== PROOF_WORKFLOW) {
      fail('VERIFIER_NOT_PUBLISHED', 'Merge the reviewed read-only verifier workflow into main before real CI rotation. No credential changed.');
    }
    const ref = await request(`${PREFIX}/git/ref/heads/main`);
    const sha = ref.object?.sha;
    if (!SHA.test(sha)) fail('INVALID_CI_REF', 'Cannot determine the trusted main revision.');
    await assertVerifierSource(sha);
    // Require the existing repository secret: do not accidentally shadow an org secret.
    if (!await request(`${PREFIX}/actions/secrets/${CI_SECRET}`, { missing: true })) {
      fail('CI_SECRET_SCOPE_UNKNOWN', 'Expected an existing repository-scoped AI Core secret; org-only scope requires separate approval.');
    }
    const entries = await request(`${PREFIX}/contents/.github/workflows?ref=${sha}`);
    if (!Array.isArray(entries)) fail('INVALID_GH_RESPONSE', 'Workflow inventory is unavailable.');
    const sources = await Promise.all(entries.filter(f => /\.ya?ml$/.test(f.path)).map(async f => [f.path, await contents(f.path, sha)]));
    const consumerPaths = validateConsumerSources(Object.fromEntries(sources.map(([path, file]) => [path, file.text])));
    return { sha, snapshot: Object.fromEntries(sources.filter(([path]) => consumerPaths.includes(path)).map(([path, file]) => [path, file.sha])) };
  }
  async function validateRun(run, ref) {
    if (!run || String(run.id) !== ref.runId || run.head_sha !== ref.sha || run.head_branch !== 'main'
      || run.path?.split('@')[0] !== PROOF_WORKFLOW || run.event !== 'workflow_dispatch' || run.run_attempt !== 1
      || run.repository?.full_name !== CI_REPO || run.status !== 'completed' || run.conclusion !== 'success') {
      fail('UNTRUSTED_CI_RUN', 'Verification run identity, revision, attempt, or conclusion did not match.');
    }
    await assertVerifierSource(ref.sha);
  }
  async function readProof(ref, options) {
    if (!RUN_ID.test(ref.runId) || !UUID_PATTERN.test(ref.requestId) || !HEX_PATTERN.test(ref.challenge) || !SHA.test(ref.sha)) {
      fail('INVALID_CI_PROOF', 'Invalid verification reference.');
    }
    await validateRun(await request(`${PREFIX}/actions/runs/${ref.runId}`), ref);
    const directory = join(root, '.credential-rotation');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) fail('INVALID_CHECKPOINT', 'Proof directory must not be a symlink.');
    const temporary = mkdtempSync(join(directory, 'proof-'));
    try {
      gh(['run', 'download', ref.runId, '--repo', CI_REPO, '--name', `credential-proof-${ref.requestId}`, '--dir', temporary]);
      const file = join(temporary, 'proof.json');
      if (readdirSync(temporary).join(',') !== 'proof.json' || !lstatSync(file).isFile() || lstatSync(file).size > 16_384) {
        fail('INVALID_CI_PROOF', 'Expected one bounded metadata proof file.');
      }
      let proof;
      try { proof = JSON.parse(readFileSync(file, 'utf8')); } catch { fail('INVALID_CI_PROOF', 'Invalid proof JSON; contents withheld.'); }
      return validateProof(proof, ref, options);
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  }
  async function prove(ref, saveRef, options) {
    async function dispatch() {
      ref.dispatched = true;
      ref.dispatchAttempts += 1;
      ref.acknowledged = false;
      saveRef(ref); // Record intent before dispatch; never blindly dispatch another matching job.
      try {
        await request(`${PREFIX}/actions/workflows/credential-rotation-verify.yml/dispatches`, {
          method: 'POST', body: { ref: 'main', inputs: { request_id: ref.requestId, challenge: ref.challenge } },
        });
        ref.acknowledged = true; saveRef(ref);
      } catch (error) {
        if (!(error instanceof RotationError) || error.code !== 'GH_NETWORK_FAILED') throw error;
        // A lost acknowledgment may still have queued this read-only job; look for it first.
      }
    }
    if (!ref.dispatched) await dispatch();
    for (let attempt = 0; attempt < 150; attempt++) {
      if (!ref.runId) {
        const runs = await request(`${PREFIX}/actions/workflows/credential-rotation-verify.yml/runs?event=workflow_dispatch&per_page=100`);
        if (!Array.isArray(runs.workflow_runs)) fail('INVALID_GH_RESPONSE', 'Verification run inventory is unavailable.');
        const matches = runs.workflow_runs.filter(run => run.display_title === `AI Core credential proof ${ref.requestId}`
          && run.head_sha === ref.sha && run.head_branch === 'main' && run.run_attempt === 1);
        // An unacknowledged read-only retry may duplicate a job. Select a matching
        // immutable run and still validate its source, artifact, and expected fingerprint.
        if (matches.length) { ref.runId = String(matches.sort((a, b) => a.id - b.id)[0].id); saveRef(ref); }
        if (!ref.runId && attempt === 30 && !ref.acknowledged && ref.dispatchAttempts < 2) await dispatch();
      }
      if (ref.runId) {
        const run = await request(`${PREFIX}/actions/runs/${ref.runId}`);
        if (run.status === 'completed') {
          if (run.conclusion !== 'success') fail('CI_VERIFICATION_FAILED', 'Read-only verification job did not succeed; inspect its redacted logs.');
          return readProof(ref, options);
        }
      }
      await sleep(2000);
    }
    if (!ref.runId && !ref.acknowledged) fail('CI_DISPATCH_UNCERTAIN', 'No read-only verification run was found after bounded retry; resume creates a fresh proof request. No secret mutation was authorized by this proof.');
    fail('CI_VERIFICATION_PENDING', 'Read-only verification is still pending; resume this run rather than starting another cutover.');
  }
  async function activeConsumers() {
    const active = [];
    // GitHub's hard workflow limit is 35 days including waiting/approval. Use 36
    // days of all-status history, frozen by creation time, not racing status filters.
    const end = Math.floor(Date.now() / 1000) - 1;
    const start = end - 36 * 86_400;
    const iso = seconds => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
    let queries = 0;
    async function range(path, from, to) {
      const parameters = new URLSearchParams({ created: `${iso(from)}..${iso(to)}`, per_page: '100', page: '1' });
      const base = `${PREFIX}/actions/workflows/${path.split('/').at(-1)}/runs?${parameters}`;
      const first = await request(base);
      if (++queries > 2000 || !Array.isArray(first.workflow_runs) || !Number.isInteger(first.total_count) || first.total_count < 0) fail('DRAIN_UNKNOWN', 'Consumer run inventory is unavailable.');
      // Filtered searches expose at most 1,000 results; partition time instead of truncating.
      if (first.total_count > 1000) {
        if (to <= from) fail('DRAIN_UNKNOWN', 'Too many runs in one second to prove complete inventory.');
        const middle = Math.floor((from + to) / 2);
        await range(path, from, middle); await range(path, middle + 1, to); return;
      }
      let rows = first.workflow_runs;
      for (let page = 2; rows.length < first.total_count; page++) {
        parameters.set('page', String(page));
        const result = await request(`${PREFIX}/actions/workflows/${path.split('/').at(-1)}/runs?${parameters}`);
        if (++queries > 2000 || !Array.isArray(result.workflow_runs) || !result.workflow_runs.length || result.total_count !== first.total_count) fail('DRAIN_UNKNOWN', 'Consumer run pagination changed or is incomplete; refusing retirement.');
        rows = [...rows, ...result.workflow_runs];
      }
      if (rows.length !== first.total_count || new Set(rows.map(run => run.id)).size !== rows.length) fail('DRAIN_UNKNOWN', 'Consumer inventory is inconsistent.');
      for (const run of rows) {
        if (run.path?.split('@')[0] !== path || !['completed', 'queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status)) fail('DRAIN_UNKNOWN', 'Unexpected consumer run identity or status.');
        if (run.status !== 'completed') active.push(run);
      }
    }
    for (const path of CI_CONSUMERS) await range(path, start, end);
    return [...new Map(active.map(run => [String(run.id), { id: String(run.id), path: run.path.split('@')[0], status: run.status, attempt: run.run_attempt }])).values()];
  }
  async function trackedConsumers(ids) {
    const active = [];
    for (const id of ids) {
      if (!RUN_ID.test(id)) fail('DRAIN_UNKNOWN', 'Invalid tracked run identifier.');
      const run = await request(`${PREFIX}/actions/runs/${id}`);
      if (String(run.id) !== id || run.repository?.full_name !== CI_REPO || !CI_CONSUMERS.includes(run.path?.split('@')[0])) fail('DRAIN_UNKNOWN', 'Tracked consumer run no longer matches the reviewed scope.');
      if (run.status !== 'completed') active.push({ id, path: run.path.split('@')[0], status: run.status });
    }
    return active;
  }
  return { request, preflight, prove, readProof, activeConsumers, trackedConsumers,
    updateSecret(credentials) {
      // gh locally encrypts stdin. Never use --body, command arguments, env, or disk for this value.
      gh(['secret', 'set', CI_SECRET, '--repo', CI_REPO], JSON.stringify(credentials));
    },
  };
}
