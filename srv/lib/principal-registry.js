let mod;
try { mod = await import('@tutorials/core/principal-registry.js'); }
catch { mod = await import('./_shared/core.bundle.mjs'); }
export const ensurePrincipalUser = mod.ensurePrincipalUser;
export const erasePrincipalAuthority = mod.erasePrincipalAuthority;
export const activePrincipalRoles = mod.activePrincipalRoles;
export const requestPrincipalBinding = mod.requestPrincipalBinding;
export const pinServerPrincipal = mod.pinServerPrincipal;
