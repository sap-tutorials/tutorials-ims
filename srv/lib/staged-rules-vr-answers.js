// srv/lib/staged-rules-vr-answers.js
//
// Thin re-export shim over `@tutorials/core/staged-rules-vr-answers.js`
// (#3420 / #3483) so both `srv/` and `srv-sage/` share the exact same helpers.

export {
  STAGED_ARTIFACT_KINDS,
  loadStagedItems,
  loadStagedItemsForSlugs,
  listStagedSlugs,
  replaceStagedItems,
  upsertStagedItem,
  deleteStagedItems,
  deleteAllStagedForSlugs,
} from '../../packages/core/staged-rules-vr-answers.js';
