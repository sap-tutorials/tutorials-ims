// Dedicated approval-renewal verifier, not an issuer or operational-use switch.
// Explicit trusted key source/issuer/actor identity only; tokens stay in memory.
import { decodeProtectedHeader, jwtVerify } from 'jose';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const grants = new WeakMap();
export class ExecutionApprovalError extends Error {
  constructor() { super('Execution approval renewal was not accepted; token and raw input withheld.'); this.code = 'EXECUTION_RENEWAL_INVALID'; }
}
function check(ok) { if (!ok) throw new ExecutionApprovalError(); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function identity(value) {
  shape(value, ['actorId', 'leaseId', 'leaseEpoch']);
  check([value.actorId, value.leaseId].every(item => typeof item === 'string' && UUID.test(item)) && Number.isSafeInteger(value.leaseEpoch) && value.leaseEpoch > 0);
  return structuredClone(value);
}
function safeRuntime() { check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'); }
function date(now) { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }

export function createExecutionRenewalVerifier({ issuer, audience, keyResolver, executionIdentity, now = () => new Date() } = {}) {
  let url; try { url = new URL(issuer); } catch { throw new ExecutionApprovalError(); }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    && typeof audience === 'string' && /^[A-Za-z0-9_:/.-]{1,256}$/.test(audience) && typeof keyResolver === 'function' && typeof now === 'function');
  const pinned = identity(executionIdentity);
  return async (token, context = {}) => {
    try {
      const { manifest, runId } = context;
      safeRuntime(); const approved = validateManifest(manifest); check(typeof runId === 'string' && UUID.test(runId));
      check(typeof token === 'string' && token.length > 0 && token.length <= 16384);
      const header = decodeProtectedHeader(token);
      check(header.alg === 'RS256' && header.typ === 'JWT' && typeof header.kid === 'string' && header.kid.length > 0 && header.kid.length <= 128
        && !header.jku && !header.jwk && !header.x5u && !header.x5c);
      const { payload } = await jwtVerify(token, keyResolver, { issuer, audience, subject: pinned.actorId, algorithms: ['RS256'], typ: 'JWT',
        currentDate: date(now), clockTolerance: 0, maxTokenAge: '5m', requiredClaims: ['iat', 'nbf', 'exp', 'jti'] });
      shape(payload, ['iss', 'aud', 'sub', 'iat', 'nbf', 'exp', 'jti', 'purpose', 'runId', 'manifestIdentity', 'approvalReference', 'approvalOwner', 'leaseId', 'leaseEpoch']);
      const seconds = Math.floor(date(now).getTime() / 1000);
      check(payload.aud === audience && payload.purpose === 'renew-credential-execution' && payload.runId === runId
        && payload.manifestIdentity === manifestIdentity(approved) && payload.approvalReference === approved.approval.reference && payload.approvalOwner === approved.owner
        && payload.leaseId === pinned.leaseId && payload.leaseEpoch === pinned.leaseEpoch
        && [payload.iat, payload.nbf, payload.exp].every(Number.isSafeInteger) && payload.nbf <= payload.iat && payload.iat <= seconds
        && payload.exp > seconds && payload.exp > payload.iat && payload.exp - payload.iat <= 300 && UUID.test(payload.jti)
        && Date.parse(approved.approval.approvedAt) <= date(now).getTime());
      const metadata = Object.freeze({ renewalReference: payload.jti, runId, manifestIdentity: payload.manifestIdentity, approvalReference: payload.approvalReference,
        actorId: pinned.actorId, leaseId: pinned.leaseId, leaseEpoch: pinned.leaseEpoch, issuedAt: new Date(payload.iat * 1000).toISOString(), expiresAt: new Date(payload.exp * 1000).toISOString() });
      grants.set(metadata, metadata); return metadata;
    } catch { throw new ExecutionApprovalError(); }
  };
}

export function hasCurrentExecutionApproval(manifest, runId, executionApproval, now = new Date()) {
  try {
    const approved = validateManifest(manifest); check(now instanceof Date && Number.isFinite(now.getTime()));
    if (Date.parse(approved.approval.approvedAt) > now.getTime()) return false;
    if (now.getTime() < Date.parse(approved.approval.expiresAt)) return true;
    // Controlled execution can supply a synchronous getter for its latest verified
    // capability. The returned grant must retain its original WeakMap identity;
    // JSON/clones/promises never become authorization through this indirection.
    if (typeof executionApproval === 'function') executionApproval = executionApproval();
    shape(executionApproval, ['renewal', 'identity']); const current = identity(executionApproval.identity);
    const grant = grants.get(executionApproval.renewal);
    return Boolean(grant && grant.runId === runId && grant.manifestIdentity === manifestIdentity(approved) && grant.approvalReference === approved.approval.reference
      && grant.actorId === current.actorId && grant.leaseId === current.leaseId && grant.leaseEpoch === current.leaseEpoch
      && Date.parse(grant.issuedAt) <= now.getTime() && now.getTime() < Date.parse(grant.expiresAt));
  } catch { return false; }
}
