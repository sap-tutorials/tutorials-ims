// Workspace-first: full surface in local dev; bundle fallback at CF deploy.
let mod;
try { mod = await import('@tutorials/core/sage-version.js'); }
catch { mod = await import('./_shared/core.bundle.mjs'); }
let md;
try { md = await import('@tutorials/core/markdown.js'); }
catch { md = await import('./_shared/core.bundle.mjs'); }

export const SAGE_VERSION_RE = mod.SAGE_VERSION_RE;
export const DEFAULT_SAGE_WEB_DOWNLOAD_URL = mod.DEFAULT_SAGE_WEB_DOWNLOAD_URL;
export const normalizeSageVersion = mod.normalizeSageVersion;
export const tryNormalizeSageVersion = mod.tryNormalizeSageVersion;
export const compareSemver = mod.compareSemver;
export const evaluateSageVersion = mod.evaluateSageVersion;
export const isClientBelowMinRequired = mod.isClientBelowMinRequired;
export const createSageVersionGateMiddleware = mod.createSageVersionGateMiddleware;
export const renderMarkdown = md.renderMarkdown;
