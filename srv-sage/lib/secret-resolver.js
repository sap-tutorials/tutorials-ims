// Workspace-first shim: resolves @tutorials/core secret-resolver in local dev;
// falls back to the CF deploy bundle at srv-sage/lib/_shared/core.bundle.mjs.
// Mirrors srv-qa/lib/secret-resolver.js.
let mod;
try { mod = await import('@tutorials/core/secret-resolver.js'); }
catch { mod = await import('./_shared/core.bundle.mjs'); }
export const resolveSecret = mod.resolveSecret;
