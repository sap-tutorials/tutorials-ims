let mod;
try { mod = await import('../../packages/core/anonymous-embedding-budget.js'); }
catch {
  try { mod = await import('@tutorials/core/anonymous-embedding-budget.js'); }
  catch { mod = await import('./_shared/core.bundle.mjs'); }
}
export const { reserveAnonymousEmbedding } = mod;
