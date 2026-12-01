// Prepared-key lifecycle only. No default CF client, issuance, environment lookup,
// operational registry or live authorization. All client/admission wiring is explicit.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { validateCredentials, probeCredentials } from '../credential-rotation.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OPERATIONS = ['provider-old', 'provider-new', 'provider-post-retire', 'retire-old', 'old-rejected', 'remove-unused-replacement', 'cleanup'];
function check(ok, code = 'AICORE_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function uuid(value) { return typeof value === 'string' && UUID.test(value); }
function same(left, right) {
  const a = Buffer.from(left), b = Buffer.from(right);
  try { return a.length === b.length && timingSafeEqual(a, b); }
  finally { a.fill(0); b.fill(0); }
}

export function createAiCoreLifecycleAdapter({ manifest, runId, references, client, readMaterial, assertAdmission, fetcher, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved), target = approved.provider;
  check(target.type === 'ai-core' && uuid(runId) && references && uuid(references.old) && uuid(references.replacement)
    && references.old !== references.replacement && client && client.scope && typeof readMaterial === 'function'
    && typeof assertAdmission === 'function' && typeof fetcher === 'function' && typeof now === 'function'
    && ['readSnapshot', 'deleteKey', 'isWorkQuiescent'].every(name => typeof client[name] === 'function'));
  const scope = structuredClone(client.scope), refs = structuredClone(references);
  check(Object.keys(scope).sort().join(',') === ['environment', 'spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid'].sort().join(',')
    && scope.environment === target.environment && scope.serviceGuid === target.resource
    && ['spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid'].every(name => uuid(scope[name]))
    && scope.oldKeyGuid !== scope.replacementKeyGuid);
  const tickets = new Set(), attempted = new Set();
  function guard(intent, context) {
    check(intent && context && OPERATIONS.includes(intent.operation) && intent.targetId === target.id
      && uuid(intent.id) && uuid(intent.challenge) && context.runId === runId && context.manifestIdentity === identity
      && typeof context.mayHaveExecuted === 'boolean' && context.writeVersion === null
      && context.expectedReference === (['provider-old', 'retire-old', 'old-rejected'].includes(intent.operation) ? refs.old : refs.replacement)
      && Object.keys(client.scope).length === Object.keys(scope).length && Object.keys(scope).every(name => client.scope[name] === scope[name]));
    check(!['provider-old', 'remove-unused-replacement', 'retire-old'].includes(intent.operation) || context.retiredAt === null);
    check(!['provider-post-retire', 'old-rejected', 'cleanup'].includes(intent.operation) || typeof context.retiredAt === 'string');
  }
  async function admission(intent, context) {
    guard(intent, context);
    let authorized;
    try { authorized = await assertAdmission({ runId, manifestIdentity: identity, operation: intent.operation, intentId: intent.id,
      challenge: intent.challenge, references: { ...refs }, ...scope }); }
    catch { throw new CoordinationError('AICORE_ADMISSION_LOST'); }
    check(authorized === true, 'AICORE_ADMISSION_LOST');
    guard(intent, context);
  }
  async function access(intent, context, action) {
    await admission(intent, context);
    const result = await action();
    await admission(intent, context);
    return result;
  }
  async function snapshot(intent, context) {
    // Trusted client MUST return a complete authorized/paginated native inventory,
    // never translate a direct 404/permission error into key absence.
    const value = await access(intent, context, () => client.readSnapshot());
    check(value && value.service?.guid === scope.serviceGuid && value.service.type === 'managed'
      && value.service.relationships?.space?.data?.guid === scope.spaceGuid && Array.isArray(value.keys));
    check(new Set(value.keys.map(key => key.guid)).size === value.keys.length);
    for (const key of value.keys) check(uuid(key.guid) && key.type === 'key'
      && key.relationships?.service_instance?.data?.guid === scope.serviceGuid);
    return value.keys;
  }
  async function credentials(intent, context) {
    const result = {};
    for (const role of ['old', 'replacement']) {
      const value = await access(intent, context, () => readMaterial(refs[role], { runId, manifestIdentity: identity,
        serviceGuid: scope.serviceGuid, keyGuid: scope[`${role}KeyGuid`], role }));
      check(value && value.keyGuid === scope[`${role}KeyGuid`] && value.serviceGuid === scope.serviceGuid, 'AICORE_MATERIAL_UNAVAILABLE');
      try { result[role] = validateCredentials(value.credentials); }
      catch { throw new CoordinationError('AICORE_MATERIAL_UNAVAILABLE'); }
    }
    check(result.old.url === result.replacement.url && result.old.api === result.replacement.api
      && !same(result.old.clientid, result.replacement.clientid) && !same(result.old.clientsecret, result.replacement.clientsecret), 'AICORE_MATERIAL_UNAVAILABLE');
    return result;
  }
  async function authenticate(intent, context, value, rejectionOnly = false) {
    try { return await access(intent, context, () => probeCredentials(value, { fetcher, rejectionOnly })); }
    catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'AICORE_AUTH_UNVERIFIED'); }
  }
  function receipt(intent, context) {
    const stamp = now(); check(stamp instanceof Date && Number.isFinite(stamp.getTime()));
    return { runId, manifestIdentity: identity, operation: intent.operation, targetId: target.id, intentId: intent.id,
      challenge: intent.challenge, reference: context.expectedReference, verifiedAt: stamp.toISOString(), proofReference: randomUUID(), verified: true };
  }
  async function inspect(intent, context) {
    guard(intent, context);
    const keys = await snapshot(intent, context), values = await credentials(intent, context);
    const old = keys.find(key => key.guid === scope.oldKeyGuid), replacement = keys.find(key => key.guid === scope.replacementKeyGuid);
    const ready = key => key?.last_operation?.state === 'succeeded';
    const stable = async () => {
      const current = await snapshot(intent, context);
      for (const guid of [scope.oldKeyGuid, scope.replacementKeyGuid]) {
        const before = keys.find(key => key.guid === guid), after = current.find(key => key.guid === guid);
        check(Boolean(before) === Boolean(after) && before?.last_operation?.state === after?.last_operation?.state);
      }
    };
    const rollback = intent.operation === 'remove-unused-replacement';
    const removal = rollback || ['retire-old', 'old-rejected', 'cleanup'].includes(intent.operation);
    if (!removal) {
      const role = intent.operation === 'provider-old' ? 'old' : 'replacement';
      check(ready(role === 'old' ? old : replacement));
      check((await authenticate(intent, context, values[role])).authenticated === true, 'AICORE_AUTH_UNVERIFIED');
      await stable();
      return { verified: true };
    }
    const survivor = rollback ? old : replacement, removed = rollback ? replacement : old;
    check(ready(survivor));
    check((await authenticate(intent, context, values[rollback ? 'old' : 'replacement'])).authenticated === true, 'AICORE_AUTH_UNVERIFIED');
    const auth = await authenticate(intent, context, values[rollback ? 'replacement' : 'old'], !removed);
    const verified = !removed && auth.authenticated === false;
    if (intent.operation === 'cleanup') {
      check(verified, 'AICORE_AUTH_UNVERIFIED');
      check(await access(intent, context, () => client.isWorkQuiescent()) === true, 'AICORE_WORK_UNSETTLED');
    }
    await stable();
    return { verified, removable: ready(removed) && auth.authenticated === true };
  }
  const ticket = intent => `${intent.id}/${intent.challenge}/${intent.operation}`;
  const mutates = intent => ['retire-old', 'remove-unused-replacement'].includes(intent.operation);
  return {
    async reconcile(intent, context) {
      try {
        const result = await inspect(intent, context);
        if (result.verified) {
          if (mutates(intent) && !context.mayHaveExecuted && !attempted.has(intent.id)) return { state: 'conflict' };
          return { state: 'applied', receipt: receipt(intent, context) };
        }
        // A present key cannot fence a delayed deletion. No retry/abort ticket on
        // resumed uncertain mutations, even when its old credentials still work.
        if (context.mayHaveExecuted || attempted.has(intent.id)) return { state: 'unknown' };
        if (!mutates(intent) || !result.removable) return { state: 'conflict' };
        tickets.add(ticket(intent));
        return { state: 'not-applied' };
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'AICORE_SCOPE_MISMATCH'); }
    },
    async execute(intent, context) {
      try {
        guard(intent, context);
        if (!mutates(intent)) {
          check((await inspect(intent, context)).verified, 'AICORE_AUTH_UNVERIFIED');
          return receipt(intent, context);
        }
        check(tickets.delete(ticket(intent)) && !attempted.has(intent.id), 'AICORE_DELETE_UNCERTAIN');
        check((await inspect(intent, context)).removable, 'AICORE_AUTH_UNVERIFIED');
        await admission(intent, context);
        attempted.add(intent.id);
        // Native UUID only; never delete by name, label or list-and-repick. A
        // managed deletion reply/job acceptance is NOT a retirement proof.
        await access(intent, context, () => client.deleteKey(intent.operation === 'retire-old' ? scope.oldKeyGuid : scope.replacementKeyGuid));
        check((await inspect(intent, context)).verified, 'AICORE_DELETE_UNCERTAIN');
        return receipt(intent, context);
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'AICORE_DELETE_UNCERTAIN'); }
    },
  };
}
