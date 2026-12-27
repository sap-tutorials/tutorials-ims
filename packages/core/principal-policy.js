import cds from '@sap/cds';
import { principalMode, verifiedPrincipalFromUser, hasSdkIdentity, enforceSapDefaultPrivilegedRoles, MANAGED_PRINCIPAL_ROLES, observedPrincipalRoles, PrincipalPolicyError } from './provider-principal.js';
import { ensurePrincipalUser, activePrincipalRoles, requestPrincipalBinding } from './principal-registry.js';
import { pinResolvedUser } from './resolve-db-user.js';

export async function applyPrincipalPolicy(user, { mode = principalMode(), database, registration = false } = {}) {
  if (mode === 'legacy' || !user || user._is_anonymous || user._is_privileged || user.is?.('system-user')) return null;
  const trusted = requestPrincipalBinding(user);
  if (!hasSdkIdentity(user) && !trusted) return null;
  // CAP attributes can originate in IdP claims. Clear them before establishing
  // any trusted row scope; never accept an IdP-provided owner or SAP ID.
  user.attr = { ...user.attr };
  delete user.attr.dbUserId;
  delete user.attr.sapId;
  const native = observedPrincipalRoles(user);
  user.roles = { ...user.roles };
  for (const role of MANAGED_PRINCIPAL_ROLES) delete user.roles[role];
  if (trusted) {
    const approvals = await activePrincipalRoles(trusted.binding, { runner: database });
    for (const role of (trusted.credentialRoles || native)) if (approvals.has(role)) user.roles[role] = 1;
    user.attr.dbUserId = trusted.owner.ID;
    if (trusted.owner.sapId) user.attr.sapId = trusted.owner.sapId;
    return trusted;
  }
  const principal = verifiedPrincipalFromUser(user);
  if (!principal) {
    if (hasSdkIdentity(user)) throw new PrincipalPolicyError();
    // Explicit basic-tech and mocked local authentication are separate from
    // provider human authentication, and retain their existing gates.
    return null;
  }
  let result;
  try { result = await ensurePrincipalUser(user, { database }); }
  catch (error) {
    if (registration && error.code === 'FRESH_REGISTRATION_REQUIRED') return null;
    throw error;
  }
  user.attr.dbUserId = result.owner.ID;
  if (result.owner.sapId) user.attr.sapId = result.owner.sapId;
  // Capture records identities and native scopes without granting application
  // authority. Both capture and strict require explicit, current approvals.
  const approvals = await activePrincipalRoles(result.binding, { runner: database });
  for (const role of native) if (approvals.has(role)) user.roles[role] = 1;
  return result;
}

export function principalPolicyMiddleware(req, res, next) {
  const user = cds.context?.user;
  // Anonymous/unavailable auth contexts carry no provider identity to pin.
  // Continue synchronously; the route's existing authentication gate denies
  // protected access. This also preserves degraded A2A middleware behavior.
  if (!user || user._is_anonymous) return next();
  const mode = principalMode();
  if (mode === 'legacy' && user && !user._is_anonymous && user.tokenSource !== 'pat') {
    user.attr = { ...user.attr };
    delete user.attr.dbUserId;
    delete user.attr.sapId;
    // No DB grant tables in legacy mode, but privileged roles still require a
    // verified sap.default principal (#3306).
    enforceSapDefaultPrivilegedRoles(user);
  }
  const policy = mode === 'legacy'
    ? pinResolvedUser(user).then(async () => {
        // [#MED-09] Revalidate AdminGrants on live human logins in legacy mode:
        // revoke surviving delegation immediately if the caller no longer holds
        // Admin, or refresh the short-lived grant if an existing grant is present.
        if (hasSdkIdentity(user) && user.attr?.dbUserId) {
          try {
            const { AdminGrants } = cds.entities('com.sap.developers.ims') || {};
            if (AdminGrants) {
              const db = await cds.connect.to('db');
              if (!user.is?.('Admin')) {
                await db.run(cds.ql.DELETE.from(AdminGrants).where({ user_ID: user.attr.dbUserId }));
              } else {
                const [existingGrant] = await db.run(cds.ql.SELECT.from(AdminGrants).columns('ID').where({ user_ID: user.attr.dbUserId }));
                if (existingGrant) {
                  const maxDays = Math.max(1, Number(process.env.ADMIN_PAT_GRANT_MAX_DAYS) || 1);
                  const expiresAt = new Date(Date.now() + maxDays * 864e5).toISOString();
                  await db.run(cds.ql.UPDATE(AdminGrants).set({ expiresAt }).where({ user_ID: user.attr.dbUserId }));
                }
              }
            }
          } catch { /* non-fatal in partial models */ }
        }
      })
    : applyPrincipalPolicy(user, { mode, registration: req.method === 'POST' && (req.path || '').endsWith('/api/registerFreshIdentity') });
  return policy
    .then(() => { if (cds.context?.user) req.user = cds.context.user; next(); })
    .catch(error => {
      const status = error instanceof PrincipalPolicyError ? error.status : 503;
      res.status(status).json({ error: { code: error instanceof PrincipalPolicyError ? error.code : 'IDENTITY_UNAVAILABLE', message: 'Identity verification required.' } });
    });
}

/** Also used by Express routes that construct CAP auth outside its adapters. */
export function principalAuthMiddleware() {
  const auth = cds.middlewares?.auth?.();
  if (!auth) return (_req, res) => res.status(503).json({ error: 'Authentication unavailable.' });
  return (req, res, next) => auth(req, res, error => error ? next(error) : principalPolicyMiddleware(req, res, next));
}
