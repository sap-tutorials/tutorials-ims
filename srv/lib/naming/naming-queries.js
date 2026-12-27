// srv/lib/naming/naming-queries.js
//
// Workspace-first shim for `@tutorials/core/naming-queries.js` (issue #3384).
// Resolves from @tutorials/core in local dev/unit tests and from the bundled
// `srv/lib/_shared/core.bundle.mjs` in CF production deployments.

let mod;
try {
  mod = await import('../../../packages/core/naming-queries.js');
} catch {
  try { mod = await import('@tutorials/core/naming-queries.js'); }
  catch { mod = await import('../_shared/core.bundle.mjs'); }
}

export const {
  projectPublicNamingEntry,
  projectAuthorNamingEntry,
  invalidateNamingBundleCache,
  _setTestNamingEmbedClient,
  buildNamingBundle,
  lookupNamingTerms,
  expandQueryWithNaming,
  computeProtectedMarkdownRanges,
  auditMarkdownNaming,
} = mod;
