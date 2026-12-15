// srv/lib/rules-vr-serializer.js
//
// Workspace-first shim for `@tutorials/core/rules-vr-ops.js` (issue #1729).
// Resolves from `@tutorials/core` in local dev/unit tests and from the bundled
// `srv/lib/_shared/core.bundle.mjs` in CF production deployments.

let mod;
try {
  mod = await import('@tutorials/core/rules-vr-ops.js');
} catch {
  mod = await import('./_shared/core.bundle.mjs');
}

export const {
  STORED_IN_IMS_SENTINEL,
  extractStageRev,
  stripStageRev,
  stampStageRev,
  generateStageRev,
  canPromoteStagedSet,
  computeQuestionFingerprint,
  verifyAndResolveSentinelAnswers,
  sanitizeRulesVr,
  hydrateRulesVr,
  synthesizeRulesVrFromStored,
  executeHydrateRulesVr,
  executeSaveRulesVrAnswers,
} = mod;
