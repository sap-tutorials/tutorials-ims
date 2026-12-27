// Workspace-first shim — full surface in local dev; bundle fallback at CF deploy.
let mod;
try { mod = await import('@tutorials/kg/kg-explore-data.js'); }
catch { mod = await import('./_shared/kg.bundle.mjs'); }
export const SHORT_BY_TYPE = mod.SHORT_BY_TYPE;
export const parseEntityIri = mod.parseEntityIri;
export const buildExplorePayload = mod.buildExplorePayload;
export const _setNativeExploreParserLoaderForTest = mod._setNativeExploreParserLoaderForTest;
export const _isNativeExploreParserActiveForTest = mod._isNativeExploreParserActiveForTest;
