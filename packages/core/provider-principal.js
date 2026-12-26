import { XsuaaToken, IdentityServiceToken } from '@sap/xssec';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// C (contingent/contractor) and D numbers occur in SAP-ID data alongside I/P/S numbers.
export const SAP_ID = /^[CIDPS][0-9]{5,12}$/;
const HUMAN_GRANTS = new Set([
  'authorization_code', 'refresh_token', 'user_token',
  'urn:ietf:params:oauth:grant-type:jwt-bearer',
]);

export const PRIVILEGED_PRINCIPAL_ROLES = Object.freeze([
  'Admin', 'SuperAdmin', 'ContentAuthor', 'Tutorial.Author', 'KnowledgeGraph.Admin',
  'PersonalDataManagerUser', 'DataRetentionManagerUser', 'ConsolidationScope', 'MobileApp',
]);
export const MANAGED_PRINCIPAL_ROLES = Object.freeze([
  ...PRIVILEGED_PRINCIPAL_ROLES, 'Tutorial.PreRelease',
]);

export class PrincipalPolicyError extends Error {
  constructor(status = 403, code = 'VERIFIED_IDENTITY_REQUIRED') {
    super(status === 503 ? 'Identity verification unavailable.' : 'Verified identity required.');
    this.name = 'PrincipalPolicyError';
    this.status = status;
    this.code = code;
  }
}

export function principalMode(env = process.env) {
  const mode = env.PROVIDER_PRINCIPAL_MODE || 'legacy';
  if (!['legacy', 'capture', 'strict'].includes(mode)) throw new PrincipalPolicyError(503);
  return mode;
}

function canonicalUuid(value) {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

function bounded(value, maximum) {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && value.trim() === value;
}

function validIssuer(value) {
  if (!bounded(value, 512)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

/** Called after CAP authentication with its SDK-created security context. */
export function verifiedPrincipalFromUser(user) {
  const token = user?.authInfo?.token;
  if (!user || user._is_anonymous || user._is_privileged || user.is?.('system-user')) return null;
  let kind, origin, zoneId, principalId;
  if (token instanceof XsuaaToken) {
    const payload = token.getPayload();
    if (!HUMAN_GRANTS.has(payload.grant_type) || !bounded(payload.user_id || payload.user_name, 255)) return null;
    kind = 'xsuaa';
    origin = payload.origin;
    zoneId = token.getZoneId();
    principalId = origin === 'sap.default' && typeof payload.user_uuid === 'string' && SAP_ID.test(payload.user_uuid)
      ? payload.user_uuid : canonicalUuid(payload.user_uuid);
  } else if (token instanceof IdentityServiceToken) {
    const payload = token.getPayload();
    if (token.idType === 'app' || ['client_credentials', 'client_x509'].includes(payload.grant_type)) return null;
    kind = 'ias';
    // An IAS claim named origin cannot establish SAP-default provenance.
    origin = 'ias';
    zoneId = token.appTid;
    principalId = canonicalUuid(payload.user_uuid) || canonicalUuid(token.scimId) || (token.idType === 'user' ? canonicalUuid(payload.sub) : null);
  } else return null;
  if (!validIssuer(token.issuer) || !bounded(zoneId, 64) || !bounded(origin, 255) || !principalId) return null;
  return Object.freeze({ kind, issuer: token.issuer, zoneId, origin, principalId });
}

export function hasSdkIdentity(user) {
  const token = user?.authInfo?.token;
  return token instanceof XsuaaToken || token instanceof IdentityServiceToken;
}

/** Client-credential / app tokens: SDK identities that carry no human principal. */
function isMachineToken(user) {
  const token = user?.authInfo?.token;
  if (!hasSdkIdentity(user)) return false;
  const payload = token.getPayload?.() || {};
  return ['client_credentials', 'client_x509'].includes(payload.grant_type) || token.idType === 'app';
}

/** SDK-authenticated human (not a technical client). Legacy-mode role policy applies to these. */
export function isHumanProviderToken(user) {
  return hasSdkIdentity(user) && !isMachineToken(user);
}

/**
 * Legacy-mode (no DB grant tables) privileged-role enforcement: a human provider
 * token may hold a PRIVILEGED_PRINCIPAL_ROLE only when its verified principal is
 * `origin === 'sap.default'` with an SAP ID. Strips the roles in place otherwise.
 * Returns the list of stripped roles. Technical clients and non-SDK users
 * (basic tech users, local mocked auth) are untouched.
 */
export function enforceSapDefaultPrivilegedRoles(user) {
  if (!user || user._is_anonymous || user._is_privileged || user.is?.('system-user')) return [];
  if (!isHumanProviderToken(user)) return [];
  let principal = null;
  try { principal = verifiedPrincipalFromUser(user); } catch { /* fail closed below */ }
  if (isSapDefaultPrincipal(principal)) return [];
  const stripped = PRIVILEGED_PRINCIPAL_ROLES.filter(role => user.roles?.[role]);
  if (stripped.length) {
    user.roles = { ...user.roles };
    for (const role of stripped) delete user.roles[role];
  }
  return stripped;
}

export function isSapDefaultPrincipal(principal) {
  return !!principal && principal.kind === 'xsuaa' && principal.origin === 'sap.default'
    && SAP_ID.test(principal.principalId);
}

export function principalKey(principal) {
  return JSON.stringify([principal.issuer, principal.zoneId, principal.origin, principal.principalId]);
}

export function observedPrincipalRoles(user) {
  if (!(user?.authInfo?.token instanceof XsuaaToken) || typeof user.authInfo.checkLocalScope !== 'function') return [];
  return MANAGED_PRINCIPAL_ROLES.filter(role => user.authInfo.checkLocalScope(role));
}

export function principalMayHoldRole(principal, role) {
  return !!principal && ['xsuaa', 'ias'].includes(principal.kind) && validIssuer(principal.issuer)
    && bounded(principal.zoneId, 64) && bounded(principal.origin, 255)
    && (canonicalUuid(principal.principalId) || isSapDefaultPrincipal(principal))
    && MANAGED_PRINCIPAL_ROLES.includes(role)
    && (role === 'Tutorial.PreRelease' || isSapDefaultPrincipal(principal));
}
