namespace com.sap.developers.ims;

using { cuid, managed } from '@sap/cds/common';
using { com.sap.developers.ims.Users } from './schema';
using { com.sap.developers.ims.Concepts } from './knowledge-graph';

/**
 * Joule Memory — Individual Developer Profile Memory (issue #3476).
 *
 * Scoped categories keep system-prompt injection compact, readable, and
 * deterministically rankable when a developer's active set exceeds the
 * per-turn token budget.
 */
type MemoryCategory : String(32) enum {
  tech_stack;
  environment_tooling;
  response_preferences;
  learning_goals;
};

type MemorySource : String(16) enum {
  chat_explicit;
  chat_implicit;
  manual;
  mcp;
};

type MemoryStatus : String(16) enum {
  ACTIVE;
  DELETED;
};

/**
 * Per-developer Joule Memory preferences. Kept separate from
 * UserLearningPreferences because DeveloperService.setLearningPreferences
 * uses PUT-style semantics that null omitted fields.
 *
 * Implicit background capture is strictly OPT-IN (`autoCaptureEnabled`
 * defaults to false). Explicit "Joule, remember..." commands work whenever
 * `memoryEnabled` is true (default) and platform `ChatSettings.memoryEnabled`
 * is true.
 */
entity DeveloperMemorySettings : managed {
  key user           : Association to Users not null;
  memoryEnabled      : Boolean default true;
  autoCaptureEnabled : Boolean default false;
}

/**
 * Atomic, third-person developer facts bound strictly to an individual
 * developer's Users row (`user_ID`).
 *
 * Soft-deleted rows (`status = 'DELETED'`) replace `normalizedHash` with
 * their own `ID` so re-adding the same fact never collides with the unique
 * index while preserving 1-click inline Undo for recent chat deletions.
 */
@assert.unique.userCategoryNorm: [user, category, normalizedHash]
entity DeveloperMemories : cuid, managed {
  user             : Association to Users @mandatory;
  category         : MemoryCategory @mandatory @assert.range;
  content          : String(240) @mandatory;
  normalizedHash   : String(64) @mandatory;
  source           : MemorySource default 'manual' @assert.range;
  status           : MemoryStatus default 'ACTIVE' @assert.range;
  previousContent  : String(240);
  previousCategory : MemoryCategory;
  revision         : Integer default 1;
  lastConfirmedAt  : Timestamp @cds.on.insert: $now;
  deletedAt        : Timestamp;
  concept          : Association to Concepts;
}
