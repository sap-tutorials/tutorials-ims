'use strict';

const { target } = require('./boundary.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAP_ID = /^[IPS][0-9]{5,12}$/;
const roles = Object.freeze(['end-user', 'author', 'admin']);
const routes = Object.freeze({ '/verified': 'end-user', '/author-check': 'author', '/admin-check': 'admin' });
const issuer = target.uaaUrl + '/oauth/token';

function reject() { throw new Error('Canary authorization configuration rejected.'); }
function canonicalPrincipalId(value, origin) {
  if (typeof value !== 'string') return null;
  if (UUID.test(value)) return value.toLowerCase();
  // The validated SAP-default user_uuid claim can contain a SAP ID.
  // Alternative providers must continue to supply canonical UUID identities.
  if (origin === 'sap.default' && SAP_ID.test(value)) return value;
  return null;
}
function key(principal) {
  return JSON.stringify([principal.issuer, principal.zoneId, principal.origin, principal.principalId]);
}

// This function is called only with the result of xssec validation. Email,
// user_name and the native shadow-user subject are never authorization keys.
function principalFromContext(context) {
  const p = context?.token?.payload;
  const principalId = canonicalPrincipalId(p?.user_uuid, p?.origin);
  if (!p || p.iss !== issuer || p.zid !== target.subaccountId ||
      !['sap.default', 'sap.custom'].includes(p.origin) ||
      !['authorization_code', 'refresh_token'].includes(p.grant_type) ||
      !principalId ||
      typeof p.user_id !== 'string' || !p.user_id ||
      typeof context.checkLocalScope !== 'function' || !context.checkLocalScope('CanaryAccess')) return null;
  return Object.freeze({ issuer, zoneId: p.zid, origin: p.origin, principalId });
}

function readGrants(raw, now = Date.now()) {
  if (raw === undefined) return new Map();
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) reject();
  let config;
  try { config = JSON.parse(raw); } catch { reject(); }
  if (!config || Object.keys(config).sort().join(',') !== 'grants,version' ||
      config.version !== 1 || !Array.isArray(config.grants) || config.grants.length > 20) reject();
  const grants = new Map();
  for (const g of config.grants) {
    if (!g || Object.keys(g).sort().join(',') !== 'expiresAt,issuer,origin,principalId,roles,zoneId' ||
        g.issuer !== issuer || g.zoneId !== target.subaccountId ||
        !['sap.default', 'sap.custom'].includes(g.origin) ||
        typeof g.principalId !== 'string' || canonicalPrincipalId(g.principalId, g.origin) !== g.principalId ||
        !Array.isArray(g.roles) || g.roles.length < 1 || g.roles.length > roles.length ||
        new Set(g.roles).size !== g.roles.length || g.roles.some(role => !roles.includes(role)) ||
        (g.origin !== 'sap.default' && g.roles.some(role => role !== 'end-user')) ||
        typeof g.expiresAt !== 'string' || !g.expiresAt.endsWith('Z')) reject();
    const expiresAt = Date.parse(g.expiresAt);
    if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== g.expiresAt
        || expiresAt > now + 24 * 60 * 60 * 1000 || grants.has(key(g))) reject();
    grants.set(key(g), { roles: new Set(g.roles), expiresAt });
  }
  return grants;
}

function permits(principal, role, grants, now = Date.now()) {
  if (!principal || !roles.includes(role) || (role !== 'end-user' && principal.origin !== 'sap.default')) return false;
  const grant = grants.get(key(principal));
  return Boolean(grant && grant.expiresAt > now && grant.roles.has(role));
}

module.exports = { roles, routes, issuer, key, canonicalPrincipalId, principalFromContext, readGrants, permits };
