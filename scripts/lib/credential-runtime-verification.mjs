// Read-only runtime verification protocol. No listener, environment/credential
// lookup, reload/restart, provider mutation or operational registration.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';
import { CoordinationError } from './credential-coordinator.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'RUNTIME_PROOF_INVALID') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function instance(value) {
  shape(value, ['id', 'incarnation', 'cacheEpoch', 'poolEpoch']);
  check(typeof value.id === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value.id)
    && [value.incarnation, value.cacheEpoch, value.poolEpoch].every(item => typeof item === 'string' && UUID.test(item)));
  return Object.fromEntries(['id', 'incarnation', 'cacheEpoch', 'poolEpoch'].map(key => [key, value[key]]));
}
function date(now) { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }
function safeRuntime() { check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'); }
function ticketShape(ticket) {
  shape(ticket, ['version', 'requestId', 'runId', 'manifestIdentity', 'intentId', 'challenge', 'operation', 'targetId', 'reference', 'nonce', 'expiresAt', 'instance']);
  check(ticket.version === 1 && [ticket.requestId, ticket.runId, ticket.intentId, ticket.challenge, ticket.reference].every(item => typeof item === 'string' && UUID.test(item))
    && /^[a-f0-9]{64}$/.test(ticket.manifestIdentity) && /^[A-Za-z0-9_-]{43}$/.test(ticket.nonce) && Number.isFinite(Date.parse(ticket.expiresAt))
    && ['consumer-new', 'consumer-old', 'consumer-post-retire', 'drain-new', 'drain-old'].includes(ticket.operation)
    && typeof ticket.targetId === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}(?:\/[a-z0-9][a-z0-9._-]{0,95})?$/.test(ticket.targetId));
  instance(ticket.instance);
}
function comparison(ticket, observed, key, authenticated, drained) {
  return createHmac('sha256', key).update(JSON.stringify(['credential-runtime-proof/v1', ticket.requestId, ticket.runId, ticket.manifestIdentity,
    ticket.intentId, ticket.challenge, ticket.operation, ticket.targetId, ticket.reference, ticket.nonce, ticket.expiresAt,
    observed.id, observed.incarnation, observed.cacheEpoch, observed.poolEpoch, authenticated, drained])).digest();
}
export async function buildRuntimeCredentialProof({ ticket, observedInstance, cachedMaterial, authenticate, isDrained, now = () => new Date() } = {}) {
  try {
    safeRuntime(); ticketShape(ticket); const observed = instance(observedInstance);
    check(date(now).getTime() < Date.parse(ticket.expiresAt), 'RUNTIME_PROOF_EXPIRED');
    check(typeof cachedMaterial === 'string' && cachedMaterial.length > 0 && Buffer.byteLength(cachedMaterial) <= 65536 && typeof authenticate === 'function' && typeof isDrained === 'function');
    const authenticated = await authenticate(cachedMaterial, structuredClone(ticket)) === true, drained = await isDrained(structuredClone(ticket)) === true;
    check(date(now).getTime() < Date.parse(ticket.expiresAt), 'RUNTIME_PROOF_EXPIRED');
    const key = Buffer.from(cachedMaterial), digest = comparison(ticket, observed, key, authenticated, drained);
    try { return { version: 1, requestId: ticket.requestId, instance: observed, authenticated, drained, comparison: digest.toString('base64url') }; }
    finally { key.fill(0); digest.fill(0); }
  } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUNTIME_PROOF_INVALID'); }
}
export function createRuntimeProofSession({ manifest, runId, intent, reference, expectedInstance, expectedMaterial, verifyAuthenticatedResponse, ttlSeconds = 120, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), observed = instance(expectedInstance);
  const consumer = approved.consumers.find(item => item.type === 'runtime-app' && item.instances.includes(observed.id)
    && (intent?.targetId === `${item.id}/${observed.id}` || intent?.targetId === item.id));
  check(consumer && ['consumer-new', 'consumer-old', 'consumer-post-retire', 'drain-new', 'drain-old'].includes(intent.operation)
    && (intent.operation.startsWith('drain-') ? intent.targetId === consumer.id : intent.targetId === `${consumer.id}/${observed.id}`)
    && [runId, reference, intent.id, intent.challenge].every(item => typeof item === 'string' && UUID.test(item))
    && typeof expectedMaterial === 'string' && expectedMaterial.length > 0 && Buffer.byteLength(expectedMaterial) <= 65536
    && typeof verifyAuthenticatedResponse === 'function' && Number.isInteger(ttlSeconds) && ttlSeconds > 0 && ttlSeconds <= 300, 'RUNTIME_SCOPE_MISMATCH');
  const ticket = { version: 1, requestId: randomUUID(), runId, manifestIdentity: manifestIdentity(approved), intentId: intent.id, challenge: intent.challenge,
    operation: intent.operation, targetId: intent.targetId, reference, nonce: randomBytes(32).toString('base64url'),
    expiresAt: new Date(date(now).getTime() + ttlSeconds * 1000).toISOString(), instance: observed };
  let key = Buffer.from(expectedMaterial), consumed = false;
  function close() { key?.fill(0); key = null; consumed = true; clearTimeout(timer); }
  const timer = setTimeout(close, ttlSeconds * 1000); timer.unref?.();
  return {
    ticket: Object.freeze({ ...ticket, instance: Object.freeze({ ...observed }) }),
    close,
    async accept(response) {
      let expected, received;
      try {
        safeRuntime(); check(!consumed && key && date(now).getTime() < Date.parse(ticket.expiresAt), 'RUNTIME_PROOF_EXPIRED');
        shape(response, ['token', 'body']); check(typeof response.token === 'string' && response.token.length > 0 && response.token.length <= 16384);
        const body = structuredClone(response.body); shape(body, ['version', 'requestId', 'instance', 'authenticated', 'drained', 'comparison']); body.instance = instance(body.instance);
        check(body.version === 1 && body.requestId === ticket.requestId && typeof body.authenticated === 'boolean' && typeof body.drained === 'boolean'
          && typeof body.comparison === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.comparison));
        check(await verifyAuthenticatedResponse({ token: response.token, body, ticket: structuredClone(ticket), expectedInstance: structuredClone(observed) }) === true);
        check(!consumed && key && date(now).getTime() < Date.parse(ticket.expiresAt), 'RUNTIME_PROOF_EXPIRED');
        consumed = true; received = Buffer.from(body.comparison, 'base64url'); expected = comparison(ticket, body.instance, key, body.authenticated, body.drained);
        check(JSON.stringify(body.instance) === JSON.stringify(observed) && body.authenticated === true && (!intent.operation.startsWith('drain-') || body.drained === true)
          && received.length === expected.length && received.toString('base64url') === body.comparison && timingSafeEqual(received, expected), 'RUNTIME_PROOF_MISMATCH');
        return { runId, manifestIdentity: ticket.manifestIdentity, operation: intent.operation, targetId: intent.targetId, intentId: intent.id,
          challenge: intent.challenge, reference, verifiedAt: date(now).toISOString(), proofReference: randomUUID(), verified: true };
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUNTIME_PROOF_INVALID'); }
      finally { expected?.fill(0); received?.fill(0); if (consumed) close(); }
    },
  };
}

export function createRuntimeVerificationAdapter({ manifest, runId, references, consumerId, client, readMaterial, verifyAuthenticatedResponse,
  assertOwnership, executionApproval, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), hash = manifestIdentity(approved), consumer = approved.consumers.find(item => item.id === consumerId && item.type === 'runtime-app');
  check(consumer && typeof runId === 'string' && UUID.test(runId) && references && UUID.test(references.old) && UUID.test(references.replacement) && references.old !== references.replacement
    && client && ['verifyScope', 'readInstances', 'probe'].every(method => typeof client[method] === 'function')
    && [readMaterial, verifyAuthenticatedResponse, assertOwnership, now].every(fn => typeof fn === 'function'), 'RUNTIME_SCOPE_MISMATCH');
  const refs = structuredClone(references), scope = { environment: consumer.environment, resource: consumer.resource };
  async function guard(intent, context) {
    check(intent && context && context.runId === runId && context.manifestIdentity === hash && [intent.id, intent.challenge].every(item => UUID.test(item))
      && ['consumer-new', 'consumer-old', 'consumer-post-retire', 'drain-new', 'drain-old'].includes(intent.operation)
      && context.expectedReference === (intent.operation.endsWith('-old') ? refs.old : refs.replacement)
      && (intent.operation.startsWith('drain-') ? intent.targetId === consumerId : consumer.instances.some(id => intent.targetId === `${consumerId}/${id}`)), 'RUNTIME_SCOPE_MISMATCH');
    check(!intent.operation.endsWith('-old') || context.retiredAt == null, 'FORWARD_RECOVERY_REQUIRED');
    check(intent.operation !== 'consumer-post-retire' || context.retiredAt != null, 'RETIREMENT_NOT_VERIFIED');
    check(hasCurrentExecutionApproval(approved, runId, executionApproval, date(now)), 'COORDINATION_SCOPE_NOT_CURRENT');
    check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
    check(await client.verifyScope(structuredClone(scope)) === true, 'RUNTIME_SCOPE_MISMATCH');
    check(hasCurrentExecutionApproval(approved, runId, executionApproval, date(now)), 'COORDINATION_SCOPE_NOT_CURRENT');
  }
  async function snapshot() {
    const values = await client.readInstances(); check(Array.isArray(values) && values.length === consumer.instances.length, 'RUNTIME_INSTANCE_DRIFT');
    const result = values.map(instance).sort((a, b) => a.id.localeCompare(b.id));
    check(new Set(result.map(value => value.id)).size === result.length && result.every(value => consumer.instances.includes(value.id)), 'RUNTIME_INSTANCE_DRIFT'); return result;
  }
  async function verify(intent, context) {
    await guard(intent, context); const before = await snapshot(), material = await readMaterial(context.expectedReference);
    const selected = intent.operation.startsWith('drain-') ? before : before.filter(value => intent.targetId === `${consumerId}/${value.id}`);
    let receipt;
    for (const observed of selected) {
      const session = createRuntimeProofSession({ manifest: approved, runId, intent, reference: context.expectedReference, expectedInstance: observed, expectedMaterial: material, verifyAuthenticatedResponse, now });
      const control = new AbortController(); let timer;
      try {
        await guard(intent, context);
        const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new CoordinationError('RUNTIME_PROOF_EXPIRED')), Math.max(0, Date.parse(session.ticket.expiresAt) - date(now).getTime())); });
        const proof = client.probe(structuredClone(session.ticket), { signal: control.signal, reload: false }).then(response => session.accept(response));
        receipt = await Promise.race([proof, expired]); await guard(intent, context);
      } finally { control.abort(); clearTimeout(timer); session.close(); }
    }
    check(JSON.stringify(before) === JSON.stringify(await snapshot()), 'RUNTIME_INSTANCE_DRIFT'); await guard(intent, context);
    if (intent.operation.startsWith('drain-')) receipt = { ...receipt, proofReference: randomUUID(), verifiedAt: date(now).toISOString() };
    return receipt;
  }
  return {
    async reconcile(intent, context) { try { return { state: 'applied', receipt: await verify(intent, context) }; } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUNTIME_PROOF_INVALID'); } },
    async execute(intent, context) { try { return await verify(intent, context); } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUNTIME_PROOF_INVALID'); } },
  };
}
