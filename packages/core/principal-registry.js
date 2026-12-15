import cds from '@sap/cds';
import { getNextLegacyId } from './legacy-id.js';
import { principalFingerprints } from './principal-fingerprint.js';
import { PrincipalPolicyError, verifiedPrincipalFromUser, isSapDefaultPrincipal, observedPrincipalRoles, MANAGED_PRINCIPAL_ROLES, principalMayHoldRole } from './provider-principal.js';

const NAMESPACE = 'com.sap.developers.ims';
const requestBindings = new WeakMap();

function entities() {
  const model = cds.entities(NAMESPACE);
  if (!model.Users || !model.VerifiedPrincipals || !model.PrincipalRoleGrants || !model.PrincipalErasureDecisions) throw new PrincipalPolicyError(503);
  return model;
}

async function erasureDecision(tx, principal, fingerprints) {
  const { PrincipalErasureDecisions } = entities();
  const versions = await tx.run(cds.ql.SELECT.distinct.from(PrincipalErasureDecisions).columns('keyId'));
  if (versions.some(row => !fingerprints.some(key => key.keyId === row.keyId))) throw new PrincipalPolicyError(503);
  let latest = null;
  const candidates = isSapDefaultPrincipal(principal)
    ? [...fingerprints, ...await principalFingerprints(sapOwnerMarker(principal.principalId))] : fingerprints;
  for (const { keyId, fingerprint } of candidates) {
    const row = await tx.run(cds.ql.SELECT.one.from(PrincipalErasureDecisions).where({ keyId, fingerprint }));
    if (row && (!latest || Date.parse(row.erasedAt) > Date.parse(latest.erasedAt))) latest = row;
  }
  return latest;
}

function sapOwnerMarker(sapId) {
  return { issuer: 'urn:granite:migrated-sap-owner', zoneId: '*', origin: 'sap.default', principalId: sapId };
}

function requireFreshToken(user, decision) {
  if (!decision) return;
  const issuedAt = user.authInfo?.token?.getPayload()?.iat;
  if (!Number.isFinite(issuedAt) || issuedAt * 1000 <= Date.parse(decision.erasedAt)) throw new PrincipalPolicyError(403, 'FRESH_LOGIN_REQUIRED');
}

function identityWhere(principal) {
  const { issuer, zoneId, origin, principalId } = principal;
  return { issuer, zoneId, origin, principalId };
}

function validateBinding(binding, principal) {
  if (binding.kind !== principal.kind) throw new PrincipalPolicyError(503);
  if (binding.revokedAt != null) throw new PrincipalPolicyError();
}

function stringClaim(value, maximum = 255) {
  return typeof value === 'string' && value.length <= maximum ? value.trim() || null : null;
}

function profileFromUser(user) {
  const payload = user.authInfo.token.getPayload();
  const firstName = stringClaim(payload.given_name || user.attr?.givenName || user.attr?.given_name);
  const lastName = stringClaim(payload.family_name || user.attr?.familyName || user.attr?.family_name);
  return {
    email: stringClaim(payload.email || user.attr?.email), firstName, lastName,
    displayName: stringClaim(payload.name) || stringClaim([firstName, lastName].filter(Boolean).join(' ')),
  };
}

function rolesArray(value) {
  if (Array.isArray(value)) return value.filter(role => MANAGED_PRINCIPAL_ROLES.includes(role));
  if (typeof value === 'string') {
    try { return rolesArray(JSON.parse(value)); } catch { return []; }
  }
  return [];
}

export function isPrincipalUniqueViolation(error) {
  return Number(error?.code) === 301 || error?.code === 'ENTITY_ALREADY_EXISTS'
    || ['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY'].includes(error?.code)
    || /unique constraint|unique violation|duplicate key/i.test(String(error?.message || ''));
}

function remember(user, result) {
  const context = cds.context;
  if (context) requestBindings.set(user, { context: context.http?.req || context.context || context, result });
  return result;
}

export function requestPrincipalBinding(user) {
  const entry = user && requestBindings.get(user);
  const context = cds.context;
  return entry && entry.context === (context?.http?.req || context?.context || context) ? entry.result : null;
}

// PAT middleware uses this only after validating the token and its stored binding.
export function pinServerPrincipal(user, binding, owner, roles = []) {
  return remember(user, { principal: binding, binding, owner, credentialRoles: roles });
}

/** Read the verified binding. Native subject, names and email never select an owner. */
export async function findPrincipalUser(user, runner) {
  const principal = verifiedPrincipalFromUser(user);
  if (!principal) return null;
  const { Users, VerifiedPrincipals } = entities();
  const db = runner || cds.db || await cds.connect.to('db');
  const binding = await db.run(cds.ql.SELECT.one.from(VerifiedPrincipals).where(identityWhere(principal)));
  const decision = await erasureDecision(db, principal, await principalFingerprints(principal));
  requireFreshToken(user, decision);
  if (decision && !binding) throw new PrincipalPolicyError(403, 'FRESH_REGISTRATION_REQUIRED');
  if (!binding) return null;
  validateBinding(binding, principal);
  const owner = await db.run(cds.ql.SELECT.one.from(Users).where({ ID: binding.user_ID }));
  if (!owner) throw new PrincipalPolicyError(503);
  if (owner.anonymizedAt) throw new PrincipalPolicyError();
  return remember(user, { principal, binding, owner });
}

async function ensureInTransaction(tx, user, principal, now, fingerprints, explicitRegistration) {
  const { Users, VerifiedPrincipals } = entities();
  const timestamp = new Date(now).toISOString();
  let binding = await tx.run(cds.ql.SELECT.one.from(VerifiedPrincipals).where(identityWhere(principal)).forUpdate());
  const decision = await erasureDecision(tx, principal, fingerprints);
  requireFreshToken(user, decision);
  if (decision && !binding && !explicitRegistration) throw new PrincipalPolicyError(403, 'FRESH_REGISTRATION_REQUIRED');
  let owner;
  const observed = observedPrincipalRoles(user);
  if (binding) {
    validateBinding(binding, principal);
    owner = await tx.run(cds.ql.SELECT.one.from(Users).where({ ID: binding.user_ID }));
    if (!owner) throw new PrincipalPolicyError(503);
    if (owner.anonymizedAt) throw new PrincipalPolicyError();
    const previous = rolesArray(binding.observedRoles);
    const roles = [...new Set([...previous, ...observed])].sort();
    if (!Number.isFinite(Date.parse(binding.lastSeenAt)) || now - Date.parse(binding.lastSeenAt) >= 60000 || roles.length !== previous.length || !binding.lastSeenAt) {
      await tx.run(cds.ql.UPDATE(VerifiedPrincipals).set({ lastSeenAt: timestamp, observedRoles: roles, modifiedBy: owner.ID }).where({ ID: binding.ID }));
      binding = { ...binding, lastSeenAt: timestamp, observedRoles: roles };
    }
  } else {
    // Only a signed SAP-default SAP ID may attach to a migrated owner.
    // Alternative principals always start independent until explicitly linked.
    if (!decision && isSapDefaultPrincipal(principal)) {
      owner = await tx.run(cds.ql.SELECT.one.from(Users).where({ sapId: principal.principalId }));
    }
    if (!owner) {
      const ID = cds.utils.uuid();
      owner = {
        ID, uuid: cds.utils.uuid(), sapId: isSapDefaultPrincipal(principal) ? principal.principalId : null,
        legacyId: await getNextLegacyId('Users', tx), ...profileFromUser(user), createdBy: ID, modifiedBy: ID,
      };
      await tx.run(cds.ql.INSERT.into(Users).entries(owner));
    }
    binding = {
      ID: cds.utils.uuid(), user_ID: owner.ID, ...principal, firstSeenAt: timestamp, lastSeenAt: timestamp,
      observedRoles: observed, revokedAt: null, createdBy: owner.ID, modifiedBy: owner.ID,
    };
    await tx.run(cds.ql.INSERT.into(VerifiedPrincipals).entries(binding));
  }
  return { principal, binding, owner };
}

/** Owner creation and binding insertion commit or roll back together. */
export async function ensurePrincipalUser(user, { database, now = Date.now(), explicitRegistration = false } = {}) {
  const principal = verifiedPrincipalFromUser(user);
  if (!principal) throw new PrincipalPolicyError();
  const db = database || cds.db || await cds.connect.to('db');
  const fingerprints = await principalFingerprints(principal);
  const ambient = db.context ? db : cds.context?.tx ? db.tx(cds.context) : null;
  if (ambient) {
    // A request transaction owns its rollback. A uniqueness failure must
    // abort it; only the pre-authorization independent path retries below.
    return remember(user, await ensureInTransaction(ambient, user, principal, now, fingerprints, explicitRegistration));
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await db.tx(tx => ensureInTransaction(tx, user, principal, now, fingerprints, explicitRegistration));
      return remember(user, result);
    } catch (error) {
      // The losing transaction has rolled back its candidate owner. A fresh
      // transaction reads the winning binding instead of returning that owner.
      if (attempt === 1 || !isPrincipalUniqueViolation(error)) throw error;
    }
  }
}

/** Called within the erasure transaction BEFORE replacing/deleting the owner. */
export async function erasePrincipalAuthority(ownerId, tx, { now = Date.now() } = {}) {
  const { Users, VerifiedPrincipals, PrincipalRoleGrants, PrincipalErasureDecisions } = entities();
  const owner = await tx.run(cds.ql.SELECT.one.from(Users).where({ ID: ownerId }).forUpdate());
  if (!owner) throw new PrincipalPolicyError();
  const bindings = await tx.run(cds.ql.SELECT.from(VerifiedPrincipals).where({ user_ID: ownerId }).forUpdate());
  const markers = [...bindings];
  if (/^[CIDPS][0-9]{5,12}$/.test(owner.sapId || '')) markers.push(sapOwnerMarker(owner.sapId));
  for (const binding of markers) {
    const fingerprints = await principalFingerprints(binding);
    await erasureDecision(tx, binding, fingerprints);
    const { keyId, fingerprint } = fingerprints.find(key => key.active);
    const existing = await tx.run(cds.ql.SELECT.one.from(PrincipalErasureDecisions).where({ keyId, fingerprint }));
    const erasedAt = new Date(now).toISOString();
    if (existing) await tx.run(cds.ql.UPDATE(PrincipalErasureDecisions).set({ erasedAt }).where({ ID: existing.ID }));
    else await tx.run(cds.ql.INSERT.into(PrincipalErasureDecisions).entries({ ID: cds.utils.uuid(), keyId, fingerprint, erasedAt }));
    if (binding.ID) await tx.run(cds.ql.DELETE.from(PrincipalRoleGrants).where({ principal_ID: binding.ID }));
  }
  await tx.run(cds.ql.DELETE.from(VerifiedPrincipals).where({ user_ID: ownerId }));
}

/** Always read current authority; request identity pins do not cache grants. */
export async function activePrincipalRoles(binding, { runner, now = Date.now() } = {}) {
  const { VerifiedPrincipals, PrincipalRoleGrants } = entities();
  const db = runner || cds.db || await cds.connect.to('db');
  const current = await db.run(cds.ql.SELECT.one.from(VerifiedPrincipals).where({ ID: binding.ID }));
  if (!current || current.revokedAt != null) return new Set();
  const rows = await db.run(cds.ql.SELECT.from(PrincipalRoleGrants).where({ principal_ID: current.ID, revokedAt: null }));
  return new Set(rows.filter(row => principalMayHoldRole(current, row.role)
    && (row.expiresAt == null || (Number.isFinite(Date.parse(row.expiresAt)) && Date.parse(row.expiresAt) > now))).map(row => row.role));
}
