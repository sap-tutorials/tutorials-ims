// srv/lib/staged-rules-vr-answers.js
//
// Workspace-first shim for `@tutorials/core/staged-rules-vr-answers.js`
// (#3420 / #3483). Resolves from `@tutorials/core` in local dev/unit tests and
// from the bundled `srv/lib/_shared/core.bundle.mjs` in CF production deployments
// (matching `srv/lib/rules-vr-serializer.js`).

let mod;
try {
  mod = await import('@tutorials/core/staged-rules-vr-answers.js');
} catch {
  mod = await import('./_shared/core.bundle.mjs');
}

export const {
  STAGED_ARTIFACT_KINDS,
  normalizeBareRepoName,
  assertStagingSlugRepoAllowed,
  loadStagedItems,
  loadStagedItemsForSlugs,
  loadStageMeta,
  loadStageMetaForSlugs,
  upsertStageMeta,
  listStagedSlugs,
  listStagedSlugRevs,
  replaceStagedItems,
  upsertStagedItem,
  deleteStagedItems,
  cleanupStageMetaIfEmpty,
  deleteAllStagedForSlugs,
} = mod;
