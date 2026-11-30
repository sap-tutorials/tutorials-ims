// Password-value adapter for explicitly bound clients. No SDK defaults, env lookup,
// provider provisioning, key deletion, raw-value receipts or operational registration.
import { timingSafeEqual } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError } from './credential-coordinator.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ETAG = /^"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"$/i;
function check(ok, code = 'CREDSTORE_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function sameValue(a, b) {
  const left = Buffer.from(a, 'utf8'), right = Buffer.from(b, 'utf8');
  try { return left.length === right.length && timingSafeEqual(left, right); }
  finally { left.fill(0); right.fill(0); }
}
function sameAttributes(left = {}, right = {}) {
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])];
  return keys.every(key => left[key] === right[key]);
}

export function createCredentialStoreAdapter({ manifest, runId, references, targetId, client, readMaterial, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved);
  const target = approved.destinations.find(item => item.id === targetId && item.type === 'credstore');
  check(target && typeof runId === 'string' && UUID.test(runId) && references && typeof references.old === 'string' && typeof references.replacement === 'string'
    && UUID.test(references.old) && UUID.test(references.replacement)
    && references.old !== references.replacement && client && typeof client.read === 'function' && typeof client.update === 'function'
    && typeof readMaterial === 'function' && typeof now === 'function');
  const refs = structuredClone(references);
  check(client.scope && Object.getPrototypeOf(client.scope) === Object.prototype
    && Object.keys(client.scope).sort().join(',') === ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'namespace'].sort().join(',')
    && client.scope.environment === target.environment && typeof client.scope.namespace === 'string'
    && target.resource === `${client.scope.serviceGuid}/${client.scope.namespace}`);
  const scope = structuredClone(client.scope);
  function guard(intent, context) {
    check(intent && context && intent.targetId === targetId && ['destination-new', 'destination-old', 'destination-post-retire'].includes(intent.operation)
      && typeof intent.id === 'string' && UUID.test(intent.id) && typeof intent.challenge === 'string' && UUID.test(intent.challenge)
      && context.runId === runId && context.manifestIdentity === identity
      && context.expectedReference === (intent.operation === 'destination-old' ? refs.old : refs.replacement)
      && JSON.stringify(client.scope) === JSON.stringify(scope));
    check(intent.operation !== 'destination-old' || context.retiredAt == null);
  }
  async function materials(replacementOnly) {
    if (replacementOnly) {
      const replacement = await readMaterial(refs.replacement);
      check(typeof replacement === 'string' && replacement.length > 0 && replacement.length <= 4096, 'CREDSTORE_MATERIAL_UNAVAILABLE');
      return { old: null, replacement };
    }
    const [old, replacement] = await Promise.all([readMaterial(refs.old), readMaterial(refs.replacement)]);
    check([old, replacement].every(value => typeof value === 'string' && value.length > 0 && value.length <= 4096)
      && !sameValue(old, replacement), 'CREDSTORE_MATERIAL_UNAVAILABLE');
    return { old, replacement };
  }
  function receipt(intent, context, record) {
    check(record && ETAG.test(record.etag), 'CREDSTORE_INVALID_RESPONSE');
    const observedAt = now(); check(observedAt instanceof Date && Number.isFinite(observedAt.getTime()));
    return { runId, manifestIdentity: identity, operation: intent.operation, targetId, intentId: intent.id,
      challenge: intent.challenge, reference: context.expectedReference, verifiedAt: observedAt.toISOString(),
      proofReference: record.etag.slice(1, -1).toLowerCase(), verified: true };
  }
  async function inspect(intent, context) {
    guard(intent, context);
    const values = await materials(intent.operation === 'destination-post-retire' || context.retiredAt != null);
    const current = await client.read(target.alias);
    check(current === null || typeof current.value === 'string' && ETAG.test(current.etag), 'CREDSTORE_INVALID_RESPONSE');
    const expected = intent.operation === 'destination-old' ? values.old : values.replacement;
    const other = intent.operation === 'destination-old' ? values.replacement : values.old;
    return { values, current, expected, matches: current !== null && sameValue(current.value, expected), other: other !== null && current !== null && sameValue(current.value, other) };
  }
  return {
    async reconcile(intent, context) {
      try {
        const { current, matches, other } = await inspect(intent, context);
        if (matches) {
          // A version that supposedly did not change cannot attest a value-changing
          // conditional update; retain uncertainty instead of inventing success.
          if (context.mayHaveExecuted && context.writeVersion?.etag === current.etag) return { state: 'unknown' };
          return { state: 'applied', receipt: receipt(intent, context, current) };
        }
        if (!other || intent.operation === 'destination-post-retire') return { state: 'conflict' };
        const version = { kind: 'credstore-etag', etag: current.etag };
        if (context.writeVersion && context.writeVersion.etag !== current.etag) return { state: 'conflict' };
        if (context.mayHaveExecuted && context.writeVersion) return { state: 'retry-conditional', writeVersion: version };
        // This adapter cannot issue a write without the core's durable version.
        // Missing version therefore means no update was sent by this adapter.
        return { state: 'not-applied', writeVersion: version };
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'CREDSTORE_TRANSPORT_FAILED'); }
    },
    async execute(intent, context) {
      try {
        const { current, matches, other, expected } = await inspect(intent, context);
        if (matches) return receipt(intent, context, current);
        check(intent.operation !== 'destination-post-retire' && other && context.writeVersion?.kind === 'credstore-etag'
          && context.writeVersion.etag === current.etag, 'CREDSTORE_PRECONDITION_FAILED');
        await client.update(target.alias, expected, context.writeVersion.etag, current.attributes);
        const verified = await client.read(target.alias);
        check(verified && typeof verified.value === 'string' && sameValue(verified.value, expected) && verified.etag !== context.writeVersion.etag
          && sameAttributes(current.attributes, verified.attributes), 'CREDSTORE_UPDATE_UNVERIFIED');
        return receipt(intent, context, verified);
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'CREDSTORE_TRANSPORT_FAILED'); }
    },
  };
}
