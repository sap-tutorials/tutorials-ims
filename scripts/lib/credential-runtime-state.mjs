// Per-process cached state only; not wired into live resolvers/pools or HTTP.
// No default source, credential getter, provider rotation, fingerprint or storage.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { CoordinationError } from './credential-coordinator.mjs';
import { buildRuntimeCredentialProof } from './credential-runtime-verification.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'RUNTIME_SOURCE_CONFLICT') { if (!ok) throw new CoordinationError(code); }
function safe(error) { return new CoordinationError(error instanceof CoordinationError ? error.code : 'RUNTIME_PROOF_INVALID'); }
function source(value) {
  check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === 'material,version'
    && typeof value.version === 'string' && UUID.test(value.version) && typeof value.material === 'string' && value.material.length > 0 && Buffer.byteLength(value.material) <= 65536);
  return { version: value.version, material: value.material };
}
function same(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  try { return left.length === right.length && timingSafeEqual(left, right); }
  finally { left.fill(0); right.fill(0); }
}
export function createRuntimeCredentialState({ id, incarnation, readSource, authenticate, assertAdmission, drainPool, signResponse, now = () => new Date() } = {}) {
  check(typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(id) && typeof incarnation === 'string' && UUID.test(incarnation)
    && [readSource, authenticate, assertAdmission, drainPool, signResponse, now].every(fn => typeof fn === 'function'));
  let current = null, previous = [], poolEpoch = randomUUID(), poolVerified = false, mutating = false;
  async function guard(operation, version, ticket) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'RUNTIME_ADMISSION_LOST');
    check(await assertAdmission({ operation, id, incarnation, expectedSourceVersion: version, ...(ticket ? { ticket: structuredClone(ticket) } : {}) }) === true, 'RUNTIME_ADMISSION_LOST');
  }
  async function mutate(operation, expectedVersion) {
    check(typeof expectedVersion === 'string' && UUID.test(expectedVersion));
    check(!mutating, 'RUNTIME_STATE_BUSY'); mutating = true;
    try {
      await guard(operation, expectedVersion);
      const candidate = source(await readSource()); check(candidate.version === expectedVersion);
      check(await authenticate(candidate.material, { operation, version: candidate.version }) === true, 'RUNTIME_PROOF_MISMATCH');
      const latest = source(await readSource()); check(latest.version === candidate.version && same(latest.material, candidate.material));
      await guard(operation, expectedVersion);
      const final = source(await readSource()); check(final.version === candidate.version && same(final.material, candidate.material));
      if (current && current.version === candidate.version) { check(same(current.material, candidate.material)); return { reloaded: false }; }
      check(previous.length < 64);
      if (current) { previous.push(current); if (current.uses === 0) current.material = null; }
      current = { ...candidate, cacheEpoch: randomUUID(), uses: 0 }; poolVerified = false;
      return { reloaded: operation === 'reload' };
    } catch (error) { throw safe(error); } finally { mutating = false; }
  }
  async function use(entry, action) {
    entry.uses++;
    try { return await action(entry.material); }
    finally { entry.uses--; if (entry !== current && entry.uses === 0) entry.material = null; }
  }
  const api = {
    initialize: async ({ expectedSourceVersion } = {}) => { check(current === null, 'RUNTIME_SOURCE_CONFLICT'); return mutate('initialize', expectedSourceVersion); },
    reload: async ({ expectedSourceVersion } = {}) => { check(current, 'RUNTIME_STATE_UNINITIALIZED'); return mutate('reload', expectedSourceVersion); },
    snapshot() { check(current, 'RUNTIME_STATE_UNINITIALIZED'); return { id, incarnation, cacheEpoch: current.cacheEpoch, poolEpoch }; },
    status: () => ({ initialized: current !== null, mutating, currentUses: current?.uses ?? 0, previousUses: previous.reduce((sum, entry) => sum + entry.uses, 0), poolVerified }),
    isDrained: () => current !== null && !mutating && poolVerified && previous.length === 0,
    async withCredential(action) { check(current && typeof action === 'function', 'RUNTIME_STATE_UNINITIALIZED'); try { return await use(current, action); } catch (error) { throw safe(error); } },
    async drain() {
      check(current, 'RUNTIME_STATE_UNINITIALIZED'); check(!mutating, 'RUNTIME_STATE_BUSY'); mutating = true;
      try {
        await guard('drain', current.version);
        if (previous.some(entry => entry.uses > 0)) return { drained: false };
        const versions = previous.map(entry => entry.version), version = current.version;
        check(await drainPool({ id, incarnation, previousSourceVersions: versions, currentSourceVersion: version }) === true, 'RUNTIME_PROOF_MISMATCH');
        await guard('drain', version); check(current.version === version);
        previous = []; poolVerified = true; poolEpoch = randomUUID(); return { drained: true };
      } catch (error) { poolVerified = false; throw safe(error); } finally { mutating = false; }
    },
    async prove(ticket) {
      check(current, 'RUNTIME_STATE_UNINITIALIZED'); const entry = current, observed = api.snapshot();
      try {
        await guard('probe', entry.version, ticket);
        check(entry === current && JSON.stringify(observed) === JSON.stringify(api.snapshot()), 'RUNTIME_INSTANCE_DRIFT');
        return await use(entry, async material => {
          const body = await buildRuntimeCredentialProof({ ticket, observedInstance: observed, cachedMaterial: material,
            authenticate: value => authenticate(value, { operation: 'probe', version: entry.version }), isDrained: async () => entry === current && api.isDrained(), now });
          const token = await signResponse(body, structuredClone(ticket), observed);
          check(typeof token === 'string' && token.length > 0 && token.length <= 16384, 'RUNTIME_PROOF_INVALID');
          await guard('probe', entry.version, ticket);
          check(entry === current && JSON.stringify(observed) === JSON.stringify(api.snapshot()), 'RUNTIME_INSTANCE_DRIFT'); return { token, body };
        });
      } catch (error) { throw safe(error); }
    },
  };
  return api;
}
