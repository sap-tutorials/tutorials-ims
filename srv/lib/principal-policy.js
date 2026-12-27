let mod;
try { mod = await import(new URL('../../packages/core/principal-policy.js', import.meta.url).href); }
catch {
  try { mod = await import('@tutorials/core/principal-policy.js'); }
  catch { mod = await import('./_shared/core.bundle.mjs'); }
}
export const principalPolicyMiddleware = mod.principalPolicyMiddleware;
export const principalAuthMiddleware = mod.principalAuthMiddleware;
export const applyPrincipalPolicy = mod.applyPrincipalPolicy;
