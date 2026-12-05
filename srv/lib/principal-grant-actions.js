import cds from '@sap/cds';
let core;
try { core = await import('@tutorials/core/principal-registry.js'); }
catch { core = await import('./_shared/core.bundle.mjs'); }
let policy;
try { policy = await import('@tutorials/core/provider-principal.js'); }
catch { policy = await import('./_shared/core.bundle.mjs'); }

export async function handlePrincipalGrant(req, revoke = false) {
  const actor = policy.verifiedPrincipalFromUser(req.user);
  if (!policy.isSapDefaultPrincipal(actor) || !req.user.is('Admin') || !policy.observedPrincipalRoles(req.user).includes('Admin')) {
    return req.reject(403, 'SAP-default administrator approval required.');
  }
  const { principalId, role, reason, expiresAt } = req.data;
  if (!policy.MANAGED_PRINCIPAL_ROLES.includes(role)) return req.reject(400, 'Unsupported role.');
  if (!revoke && (typeof reason !== 'string' || !reason.trim() || reason.length > 500)) return req.reject(400, 'Approval reason required.');
  const expiry = Date.parse(expiresAt);
  if (!revoke && (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 365 * 86400000)) {
    return req.reject(400, 'Choose a future expiry within 365 days.');
  }
  const approval = await core.ensurePrincipalUser(req.user);
  const { VerifiedPrincipals, PrincipalRoleGrants } = cds.entities('com.sap.developers.ims');
  const db = await cds.connect.to('db');
  const execute = async tx => {
    const target = await tx.run(cds.ql.SELECT.one.from(VerifiedPrincipals).where({ ID: principalId }).forUpdate());
    if (!target || target.revokedAt || !policy.principalMayHoldRole(target, role)) return req.reject(403, 'Principal cannot hold this role.');
    const where = { principal_ID: target.ID, role };
    const existing = await tx.run(cds.ql.SELECT.one.from(PrincipalRoleGrants).where(where));
    const now = new Date().toISOString();
    if (revoke) {
      if (existing) await tx.run(cds.ql.UPDATE(PrincipalRoleGrants).set({ revokedAt: now, modifiedBy: approval.binding.ID }).where(where));
    } else {
      const values = { approvedAt: now, approvedBy: approval.binding.ID, reason: reason.trim(), expiresAt: new Date(expiry).toISOString(), revokedAt: null, modifiedBy: approval.binding.ID };
      if (existing) await tx.run(cds.ql.UPDATE(PrincipalRoleGrants).set(values).where(where));
      else await tx.run(cds.ql.INSERT.into(PrincipalRoleGrants).entries({ ID: cds.utils.uuid(), ...where, ...values, createdBy: approval.binding.ID }));
    }
    return { ok: true };
  };
  return cds.context?.tx ? execute(db.tx(cds.context)) : db.tx(execute);
}
