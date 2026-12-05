let mod;
try { mod = await import('@tutorials/content/media-access.js'); }
catch { mod = await import('./_shared/content.bundle.mjs'); }
export const mediaAccess = mod.mediaAccess;
