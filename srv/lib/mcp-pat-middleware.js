// Express middleware: recognizes Bearer pat_... tokens and installs a
// synthetic req.user before @cap-js/mcp dispatches. Mounted under URL
// prefix /mcp-pat/ only — a stray Bearer header on other routes is
// never misinterpreted.
//
// Phase 2 — issue #1105.

import cds from '@sap/cds';
import crypto from 'node:crypto';
import * as metrics from './metrics.js';
import { resolveAdminGrant } from './admin-grant.js';
import { activePrincipalRoles, pinServerPrincipal } from './principal-registry.js';

const LOG = cds.log('mcp-pat');
const NS = 'com.sap.developers.ims';

// Authentication rereads security state. Retain fleet-cache invalidation for
// entries produced by previous versions during a rolling deployment.
let _cachePromise;
function cache() {
  if (!_cachePromise) _cachePromise = cds.connect.to('caching');
  return _cachePromise;
}
function patTag(patId) { return 'pat-id:' + patId; }

/** Purge every cached entry for the PAT with the given ID.
 *  Called from `handleRevokePAT` to close the 60s TTL revocation gap.
 *  Now a single tag delete (fleet-wide on shared stores) instead of an
 *  in-process entry walk. Fail-open: a fault is logged; entries then expire
 *  via TTL. Async — the caller awaits. */
export async function invalidateCacheByPatId(patId) {
  try {
    const c = await cache();
    await c.deleteByTag(patTag(patId));
  } catch (err) {
    LOG.warn(`cache invalidate failed for ${patId}, relying on TTL: ${err.message}`);
  }
}

/** Test seam: reset the memoized connection so a test booting a fresh cds
 *  runtime doesn't reuse a stale service handle. */
export function _resetConnection() {
  _cachePromise = undefined;
}

function respond401(res, err = 'invalid_token') {
  res.setHeader('WWW-Authenticate', `Bearer error="${err}"`);
  return res.status(401).json({ error: err });
}

function installSyntheticUser(req, cached) {
  const scopes = Array.isArray(cached.scopes) ? cached.scopes : [];
  const scopeRoles = new Set();
  // Scope → pseudo-role mapping (Phase 2 #1105, security-review fix).
  // Write handlers (complete_step, reset_tutorial_progress on Task 12) MUST
  // gate on 'pat-write' via @requires. Read handlers stay at
  // @requires: 'authenticated-user' — every PAT that reaches this line has
  // already passed the 'authenticated-user' predicate via the shared
  // `role === 'authenticated-user'` branch below.
  if (scopes.includes('read')) scopeRoles.add('pat-read');
  if (scopes.includes('write')) scopeRoles.add('pat-write');

  req.user = new cds.User({
    id: cached.userId,
    roles: [...scopeRoles, ...(cached.roles || [])],
    // Pin the resolved Users.ID where the shared resolvers look for it.
    // resolveDbUser (resolve-db-user.js) and resolveDbUserId (user-progress.js)
    // both fast-path on `user.attr.dbUserId`; a PAT carries no iss/sub/email
    // token payload and migrated users often have a NULL sapId, so without this
    // pin resolution falls through to `WHERE sapId = <email>` and misses —
    // yielding 401 "unable to resolve user" on strict MCP tools and silent []
    // on lenient reads even though the PAT already knows the exact Users row (#2630).
    attr: { ...(cached.attr ?? {}), dbUserId: cached.userId },
    tokenSource: 'pat',
    authInfo: { token: { userId: cached.sapId } },
    _dbUserId: cached.userId,
    _patId: cached.patId,
    _patScopes: scopes
  });
  if (cached.binding) req._verifiedPatBinding = { binding: cached.binding, owner: cached.owner, roles: cached.roles };
}

async function computeRoles(scopes, dbUserId) {
  if (Array.isArray(scopes) && scopes.includes('admin') && await resolveAdminGrant(dbUserId)) {
    return ['Admin', 'Tutorial.API'];
  }
  return [];
}

async function lookupPAT(hashHex) {
  const { PATs, Users, VerifiedPrincipals } = cds.entities(NS);
  const [row] = await SELECT.from(PATs).where({ hashHex });
  if (!row) return null;
  const [user] = await SELECT.from(Users).where({ ID: row.user_ID });
  if (!user) return null;
  if (user.anonymizedAt) return null;
  const managed = ['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE);
  let binding, roles;
  if (managed) {
    if (!row.principal_ID || !VerifiedPrincipals) return null;
    binding = await SELECT.one.from(VerifiedPrincipals).where({ ID: row.principal_ID });
    if (!binding || binding.user_ID !== row.user_ID || binding.revokedAt != null) return null;
    const approvals = await activePrincipalRoles(binding);
    roles = (row.scopes || []).includes('admin') && approvals.has('Admin') ? ['Admin', 'Tutorial.API'] : [];
  } else roles = await computeRoles(row.scopes ?? [], row.user_ID);
  return {
    patId: row.ID,
    userId: row.user_ID,
    email: user.email,
    sapId: user.sapId ?? null,
    scopes: row.scopes ?? [],
    expiresAt: row.expiresAt ? new Date(row.expiresAt).getTime() : null,
    revokedAt: row.revokedAt ? new Date(row.revokedAt).getTime() : null,
    roles,
    binding, owner: user,
    attr: { email: user.email, displayName: user.displayName }
  };
}

function isValid(entry) {
  if (!entry) return false;
  if (entry.revokedAt) return false;
  if (entry.expiresAt && entry.expiresAt <= Date.now()) return false;
  return true;
}

/** Fire-and-forget lastUsedAt bump. Swallow errors. */
function bumpLastUsed(patId) {
  const { PATs } = cds.entities(NS);
  UPDATE(PATs).set({ lastUsedAt: new Date() }).where({ ID: patId })
    .then(() => {}, (err) => LOG.warn(`bumpLastUsed failed for ${patId}:`, err.message));
}

export async function patMiddleware(req, res, next) {
  const authz = req.headers?.authorization;
  if (!authz || !authz.startsWith('Bearer pat_')) return next();

  const token = authz.slice('Bearer '.length);
  const hashHex = crypto.createHash('sha256').update(token).digest('hex');

  // Security state is never served from the 60s metadata cache. This also
  // closes revocation after erasure when fleet cache invalidation fails.
  let entry;
  try { entry = await lookupPAT(hashHex); }
  catch { return respond401(res); }

  if (!isValid(entry)) {
    const outcome = !entry ? 'miss' : entry.revokedAt ? 'revoked' : 'expired';
    metrics.counter(`mcp.pat.auth.${outcome}`);
    return respond401(res);
  }
  metrics.counter('mcp.pat.auth.hit');
  installSyntheticUser(req, entry);
  // Strip the Bearer pat_ header so CAP's downstream xsuaa/ias auth strategy
  // does NOT try to JWT-parse the PAT. jwt-auth / xssec do
  // `if (!req.headers.authorization) return next()` (verified in
  // @sap/cds/lib/srv/middlewares/auth/jwt-auth.js:31) — so with the header
  // gone they no-op WITHOUT overwriting the user. Without this strip the
  // strategy threw InvalidJwtError ("invalid base64") → 401, discarding the
  // synthetic user (Phase 2 #1105 — deployed xsuaa path; local mocked-auth
  // never JWT-parsed, so this was invisible until the live PAT probe).
  //
  // The synthetic user rides on `req.user`; `pinPatUserToContext` (registered
  // after CAP's `auth` middleware in server.js) copies it onto cds.context.user
  // inside the per-request ALS scope, where @cap-js/mcp's checkAuthorization
  // reads it (auth.js: `const user = cds.context?.user`). We CANNOT set
  // cds.context.user here — this bootstrap/root-scope middleware runs before
  // CAP's context() establishes the per-request ALS context.
  delete req.headers.authorization;
  bumpLastUsed(entry.patId);
  return next();
}

/**
 * Post-auth middleware: copy the PAT synthetic user from req.user onto
 * cds.context.user inside CAP's per-request ALS scope. Registered via
 * cds.middlewares.add(..., { after: 'auth' }) in server.js so it runs AFTER
 * context() has established cds.context and auth() has (harmlessly) no-op'd on
 * the stripped header. Only acts on PAT requests (tokenSource==='pat'); a
 * no-op for every other request. See patMiddleware above (Phase 2 #1105).
 */
export function pinPatUserToContext(req, _res, next) {
  if (req.user?.tokenSource === 'pat' && cds.context) {
    cds.context.user = req.user;
    if (req._verifiedPatBinding) {
      const { binding, owner, roles } = req._verifiedPatBinding;
      pinServerPrincipal(req.user, binding, owner, roles);
    }
  }
  next();
}

export const __test = {
  buildCached: async (row) => {
    const roles = await computeRoles(row.scopes ?? [], row.user_ID);
    return { ...row, roles };
  },
};

export default patMiddleware;
