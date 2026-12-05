let core;
try { core = await import('@tutorials/core/principal-policy.js'); }
catch { core = await import('./_shared/core.bundle.mjs'); }
export const principalPolicyMiddleware = core.principalPolicyMiddleware;
