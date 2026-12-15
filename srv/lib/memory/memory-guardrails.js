// srv/lib/memory/memory-guardrails.js
//
// Workspace-first shim for `@tutorials/core/memory-guardrails.js` (#3476).
// Resolves from @tutorials/core in local dev/unit tests and from the bundled
// `srv/lib/_shared/core.bundle.mjs` in CF production deployments.

let mod;
try {
  mod = await import('@tutorials/core/memory-guardrails.js');
} catch {
  mod = await import('../_shared/core.bundle.mjs');
}

export const {
  MEMORY_CATEGORIES,
  MEMORY_CATEGORY_LABELS,
  MEMORY_SOURCES,
  MIN_MEMORY_LENGTH,
  MAX_MEMORY_LENGTH,
  DUPLICATE_JACCARD_THRESHOLD,
  sanitizeMemoryText,
  validateMemoryContent,
  normalizeMemoryTokens,
  computeMemoryHash,
  tokenJaccardSimilarity,
} = mod;
