// Controlled-runner proof receiver/prover primitives. No listener, workflow dispatch,
// management credentials, secret/env lookup, artifact writes or live registration.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS = `${ISSUER}/.well-known/jwks`;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{40}$/;
const NUMERIC = /^[1-9][0-9]{0,19}$/;
const REPO = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/;
const ERRORS = new Set(['PROOF_INVALID', 'PROOF_UNAUTHORIZED', 'PROOF_UNKNOWN', 'PROOF_EXPIRED', 'PROOF_REPLAY', 'PROOF_MISMATCH', 'PROOF_UNBOUND_RUN', 'PROOF_CAPACITY', 'PROOF_CLOSED', 'PROOF_TRANSPORT_FAILED']);
export class GitHubProofError extends Error {
  constructor(code) { super('Credential proof was not accepted; raw tokens, inputs and comparisons withheld.'); this.code = ERRORS.has(code) ? code : 'PROOF_INVALID'; }
}
function check(ok, code = 'PROOF_INVALID') { if (!ok) throw new GitHubProofError(code); }
function shape(value, fields) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...fields].sort().join(',')); }
function uuid(value) { check(typeof value === 'string' && UUID.test(value)); }
function safeRuntime() { check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'PROOF_UNAUTHORIZED'); }
function date(now) { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }
function origin(value) {
  let parsed; try { parsed = new URL(value); } catch { throw new GitHubProofError('PROOF_INVALID'); }
  check(parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && parsed.pathname === '/');
  return parsed.origin;
}
function policy(value) {
  shape(value, ['repository', 'repositoryId', 'ownerId', 'workflowRef', 'workflowSha', 'sha', 'ref', 'subject', 'runId', 'runAttempt', 'runnerEnvironment', 'environment', 'jobWorkflowRef', 'jobWorkflowSha']);
  check(typeof value.repository === 'string' && REPO.test(value.repository) && [value.repositoryId, value.ownerId].every(v => typeof v === 'string' && NUMERIC.test(v))
    && typeof value.workflowRef === 'string' && value.workflowRef.startsWith(`${value.repository}/.github/workflows/`)
    && typeof value.ref === 'string' && /^refs\/heads\/[A-Za-z0-9_./-]+$/.test(value.ref) && value.workflowRef.endsWith(`@${value.ref}`)
    && /^[A-Za-z0-9_-]+\.ya?ml@refs\/heads\/[A-Za-z0-9_./-]+$/.test(value.workflowRef.slice(`${value.repository}/.github/workflows/`.length))
    && typeof value.workflowSha === 'string' && SHA.test(value.workflowSha) && typeof value.sha === 'string' && SHA.test(value.sha) && typeof value.subject === 'string' && value.subject.length <= 1000
    && /^[A-Za-z0-9_./:@%-]+$/.test(value.subject) && ['github-hosted', 'self-hosted'].includes(value.runnerEnvironment));
  check(value.runId === null && value.runAttempt === null || typeof value.runId === 'string' && NUMERIC.test(value.runId) && typeof value.runAttempt === 'string' && NUMERIC.test(value.runAttempt));
  check(value.environment === null || typeof value.environment === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value.environment));
  check(value.jobWorkflowRef === null && value.jobWorkflowSha === null || typeof value.jobWorkflowRef === 'string' && value.jobWorkflowRef.length <= 500 && SHA.test(value.jobWorkflowSha));
  return structuredClone(value);
}
function message(ticket, authenticated) {
  return JSON.stringify(['tutorials-credential-proof/v1', ticket.requestId, ticket.audience, ticket.runId, ticket.manifestIdentity,
    ticket.operation, ticket.targetId, ticket.intentId, ticket.challenge, ticket.reference, ticket.nonce, ticket.expiresAt, ticket.requireAuthentication, authenticated]);
}
function ticketShape(ticket) {
  shape(ticket, ['version', 'requestId', 'audience', 'runId', 'manifestIdentity', 'operation', 'targetId', 'intentId', 'challenge', 'reference', 'nonce', 'expiresAt', 'requireAuthentication']);
  check(ticket.version === 1); [ticket.requestId, ticket.runId, ticket.intentId, ticket.challenge, ticket.reference].forEach(uuid);
  check(typeof ticket.manifestIdentity === 'string' && /^[a-f0-9]{64}$/.test(ticket.manifestIdentity)
    && typeof ticket.nonce === 'string' && /^[A-Za-z0-9_-]{43}$/.test(ticket.nonce)
    && typeof ticket.requireAuthentication === 'boolean' && typeof ticket.operation === 'string' && typeof ticket.targetId === 'string'
    && typeof ticket.expiresAt === 'string' && Number.isFinite(Date.parse(ticket.expiresAt)));
  let url; try { url = new URL(ticket.audience); } catch { throw new GitHubProofError('PROOF_INVALID'); }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    && url.pathname === `/credential-proofs/${ticket.requestId}`);
}
export function validateGitHubProofTicket(ticket) { ticketShape(ticket); return structuredClone(ticket); }
async function bodyText(request) {
  const reader = request.body?.getReader(); check(reader); const parts = []; let size = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; check(size <= 8192); parts.push(value); }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(parts, size).toString('utf8');
}
function comparison(ticket, secret, authenticated) {
  check(typeof secret === 'string' && secret.length > 0 && Buffer.byteLength(secret, 'utf8') <= 65536);
  const key = Buffer.from(secret, 'utf8');
  try { return createHmac('sha256', key).update(message(ticket, authenticated)).digest(); } finally { key.fill(0); }
}

export function createGitHubOIDCVerifier({ keyResolver = createRemoteJWKSet(new URL(JWKS)), now = () => new Date() } = {}) {
  return async (token, audience, expected) => {
    try {
      safeRuntime(); policy(expected);
      check(typeof token === 'string' && token.length <= 16384, 'PROOF_UNAUTHORIZED');
      const header = decodeProtectedHeader(token);
      check(header.alg === 'RS256' && header.typ === 'JWT' && typeof header.kid === 'string' && header.kid.length > 0 && header.kid.length <= 128 && !header.jku && !header.jwk && !header.x5u, 'PROOF_UNAUTHORIZED');
      const current = date(now);
      const { payload } = await jwtVerify(token, keyResolver, { issuer: ISSUER, audience, subject: expected.subject,
        algorithms: ['RS256'], typ: 'JWT', currentDate: current, clockTolerance: 5, maxTokenAge: '5m', requiredClaims: ['exp', 'iat', 'nbf', 'jti'] });
      const seconds = Math.floor(date(now).getTime() / 1000);
      check([payload.exp, payload.iat, payload.nbf].every(Number.isSafeInteger) && payload.exp > seconds && payload.iat <= seconds + 5
        && payload.exp > payload.iat && payload.nbf < payload.exp && payload.exp - payload.iat <= 300 && typeof payload.jti === 'string' && payload.jti.length > 0 && payload.jti.length <= 128, 'PROOF_UNAUTHORIZED');
      const claims = { repository: expected.repository, repository_id: expected.repositoryId, repository_owner_id: expected.ownerId,
        workflow_ref: expected.workflowRef, workflow_sha: expected.workflowSha, sha: expected.sha, ref: expected.ref,
        run_id: expected.runId, run_attempt: expected.runAttempt, runner_environment: expected.runnerEnvironment,
        event_name: 'workflow_dispatch', ref_type: 'branch' };
      check(payload.aud === audience && Object.entries(claims).every(([key, value]) => payload[key] === value) && !payload.head_ref && !payload.base_ref, 'PROOF_UNAUTHORIZED');
      for (const [key, value] of [['environment', expected.environment], ['job_workflow_ref', expected.jobWorkflowRef], ['job_workflow_sha', expected.jobWorkflowSha]]) {
        check(value === null ? payload[key] == null || payload[key] === '' : payload[key] === value, 'PROOF_UNAUTHORIZED');
      }
      return true;
    } catch { throw new GitHubProofError('PROOF_UNAUTHORIZED'); }
  };
}

export function createGitHubProofReceiver({ receiverOrigin, authorize, verifier = createGitHubOIDCVerifier(), now = () => new Date(), ttlSeconds = 120, capacity = 100 } = {}) {
  const base = origin(receiverOrigin);
  check(typeof authorize === 'function' && typeof verifier === 'function' && Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0 && ttlSeconds <= 300
    && Number.isSafeInteger(capacity) && capacity > 0 && capacity <= 1000);
  const entries = new Map(); let closed = false;
  function erase(id, code) {
    const entry = entries.get(id); if (!entry) return;
    clearTimeout(entry.timer); entry.expected?.forEach(value => value.digest.fill(0)); entry.expected = null;
    entry.waiter?.reject(new GitHubProofError(code)); entries.delete(id);
  }
  function get(id) {
    uuid(id); check(!closed, 'PROOF_CLOSED');
    const entry = entries.get(id); check(entry, 'PROOF_UNKNOWN');
    if (date(now).getTime() >= Date.parse(entry.ticket.expiresAt)) { erase(id, 'PROOF_EXPIRED'); throw new GitHubProofError('PROOF_EXPIRED'); }
    return entry;
  }
  async function admitted(entry, action) {
    try { check(await authorize(structuredClone(entry.ticket), structuredClone(entry.policy), action) === true, 'PROOF_UNAUTHORIZED'); }
    catch { throw new GitHubProofError('PROOF_UNAUTHORIZED'); }
  }
  const api = {
    async issue({ manifest, runId, intent, reference, github, secret, requireAuthentication }) {
      safeRuntime(); check(!closed, 'PROOF_CLOSED');
      for (const [id, entry] of entries) if (date(now).getTime() >= Date.parse(entry.ticket.expiresAt)) erase(id, 'PROOF_EXPIRED');
      check(entries.size < capacity, 'PROOF_CAPACITY');
      const m = validateManifest(manifest), expected = policy(github);
      uuid(runId); uuid(reference); uuid(intent?.id); uuid(intent?.challenge); check(typeof requireAuthentication === 'boolean');
      const store = m.destinations.find(target => target.id === intent.targetId && target.type === 'github-repository-secret');
      const consumer = m.consumers.find(target => target.type === 'ci-workflow' && target.instances.some(instance => `${target.id}/${instance}` === intent.targetId));
      check(store && ['destination-new', 'destination-old', 'destination-post-retire'].includes(intent.operation) && store.resource.toLowerCase() === expected.repository.toLowerCase()
        || consumer && ['consumer-new', 'consumer-old', 'consumer-post-retire'].includes(intent.operation) && consumer.resource === expected.workflowRef.split('@')[0]);
      check(!consumer || requireAuthentication === true);
      const requestId = randomUUID(), ticket = { version: 1, requestId, audience: `${base}/credential-proofs/${requestId}`, runId, manifestIdentity: manifestIdentity(m),
        operation: intent.operation, targetId: intent.targetId, intentId: intent.id, challenge: intent.challenge, reference,
        nonce: randomBytes(32).toString('base64url'), expiresAt: new Date(date(now).getTime() + ttlSeconds * 1000).toISOString(), requireAuthentication };
      const entry = { ticket, policy: expected, expected: null, receipt: null, waiter: null, verifying: false, timer: null };
      await admitted(entry, 'issue');
      check(!closed, 'PROOF_CLOSED'); check(entries.size < capacity, 'PROOF_CAPACITY');
      const remaining = Date.parse(ticket.expiresAt) - date(now).getTime(); check(remaining > 0, 'PROOF_EXPIRED');
      entry.expected = (requireAuthentication ? [true] : [false, true]).map(authenticated => ({ authenticated, digest: comparison(ticket, secret, authenticated) }));
      entry.timer = setTimeout(() => erase(requestId, 'PROOF_EXPIRED'), remaining); entry.timer.unref?.();
      entries.set(requestId, entry); return structuredClone(ticket);
    },
    async bindRun(requestId, runId, runAttempt) {
      const entry = get(requestId); check(entry.policy.runId === null && typeof runId === 'string' && NUMERIC.test(runId) && typeof runAttempt === 'string' && NUMERIC.test(runAttempt), 'PROOF_UNBOUND_RUN');
      const next = { ...entry.policy, runId, runAttempt };
      await admitted({ ticket: entry.ticket, policy: next }, 'bind-run');
      check(get(requestId) === entry && entry.policy.runId === null, 'PROOF_UNBOUND_RUN'); entry.policy = next;
    },
    async submit(requestId, token, body) {
      let received;
      try {
        safeRuntime(); const entry = get(requestId);
        check(!entry.receipt && !entry.verifying, 'PROOF_REPLAY'); check(entry.policy.runId !== null, 'PROOF_UNBOUND_RUN');
        shape(body, ['version', 'requestId', 'comparison', 'authenticated']);
        check(body.version === 1 && body.requestId === requestId && typeof body.authenticated === 'boolean'
          && typeof body.comparison === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.comparison));
        check(await verifier(token, entry.ticket.audience, entry.policy) === true, 'PROOF_UNAUTHORIZED'); await admitted(entry, 'submit');
        // Recheck after asynchronous authentication so simultaneous submissions cannot
        // consume one nonce twice or accept an expired/replaced entry.
        check(get(requestId) === entry && !entry.verifying && !entry.receipt, 'PROOF_REPLAY'); entry.verifying = true;
        received = Buffer.from(body.comparison, 'base64url');
        const expected = entry.expected.find(value => value.authenticated === body.authenticated)?.digest;
        const matched = expected && received.length === 32 && received.toString('base64url') === body.comparison && timingSafeEqual(received, expected)
          && (!entry.ticket.requireAuthentication || body.authenticated === true);
        entry.expected.forEach(value => value.digest.fill(0)); entry.expected = null;
        if (!matched) { erase(requestId, 'PROOF_MISMATCH'); throw new GitHubProofError('PROOF_MISMATCH'); }
        const t = entry.ticket;
        entry.receipt = { runId: t.runId, manifestIdentity: t.manifestIdentity, operation: t.operation, targetId: t.targetId,
          intentId: t.intentId, challenge: t.challenge, reference: t.reference, verifiedAt: date(now).toISOString(), proofReference: randomUUID(), verified: true };
        entry.waiter?.resolve(structuredClone(entry.receipt)); entry.waiter = null;
        return { accepted: true, requestId };
      } catch (error) { throw new GitHubProofError(error instanceof GitHubProofError ? error.code : 'PROOF_INVALID'); }
      finally { received?.fill(0); }
    },
    wait(requestId) {
      const entry = get(requestId); if (entry.receipt) return Promise.resolve(structuredClone(entry.receipt));
      check(!entry.waiter, 'PROOF_REPLAY'); return new Promise((resolve, reject) => { entry.waiter = { resolve, reject }; });
    },
    async handle(request) {
      try {
        const url = new URL(request.url), match = url.pathname.match(/^\/credential-proofs\/([a-f0-9-]{36})$/i);
        check(request.method === 'POST' && url.origin === base && !url.search && !url.hash && match, 'PROOF_INVALID');
        const authorization = request.headers.get('authorization'); check(authorization?.startsWith('Bearer '), 'PROOF_UNAUTHORIZED');
        const declared = request.headers.get('content-length'); check(!declared || /^\d+$/.test(declared) && Number(declared) <= 8192);
        check(/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? ''));
        const text = await bodyText(request);
        await api.submit(match[1], authorization.slice(7), JSON.parse(text));
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      } catch (error) {
        const safe = new GitHubProofError(error instanceof GitHubProofError ? error.code : 'PROOF_INVALID');
        return Response.json({ error: safe.code }, { status: safe.code === 'PROOF_UNAUTHORIZED' ? 401 : 409, headers: { 'cache-control': 'no-store' } });
      }
    },
    close() { closed = true; for (const id of entries.keys()) erase(id, 'PROOF_CLOSED'); },
  };
  return api;
}

export async function buildGitHubCredentialProof({ ticket, secret, probe, now = () => new Date() }) {
  safeRuntime(); ticketShape(ticket); check(date(now).getTime() < Date.parse(ticket.expiresAt), 'PROOF_EXPIRED');
  check(typeof secret === 'string' && secret.length > 0 && Buffer.byteLength(secret, 'utf8') <= 65536);
  try {
    check(!ticket.requireAuthentication || typeof probe === 'function');
    const authenticated = typeof probe === 'function' ? await probe(secret, structuredClone(ticket)) === true : false;
    const digest = comparison(ticket, secret, authenticated);
    try { return { version: 1, requestId: ticket.requestId, comparison: digest.toString('base64url'), authenticated }; }
    finally { digest.fill(0); }
  } catch (error) { throw new GitHubProofError(error instanceof GitHubProofError ? error.code : 'PROOF_INVALID'); }
}

export async function sendGitHubCredentialProof({ ticket, secret, probe, receiverOrigin, getToken, fetcher = fetch, now = () => new Date() }) {
  try {
    safeRuntime(); ticketShape(ticket); check(new URL(ticket.audience).origin === origin(receiverOrigin) && typeof getToken === 'function');
    const body = await buildGitHubCredentialProof({ ticket, secret, probe, now });
    const token = await getToken(ticket.audience); check(typeof token === 'string' && token.length > 0 && token.length <= 16384);
    const response = await fetcher(ticket.audience, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await response.body?.cancel(); check(response.status === 204, 'PROOF_TRANSPORT_FAILED');
    return { sent: true, requestId: ticket.requestId };
  } catch (error) { throw new GitHubProofError(error instanceof GitHubProofError ? error.code : 'PROOF_TRANSPORT_FAILED'); }
}
