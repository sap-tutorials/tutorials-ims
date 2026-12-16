namespace com.sap.developers.ims;

using { cuid, managed } from '@sap/cds/common';

/**
 * WYSIWYG Homepage & Content Shelves Editor persistence model (#3474).
 *
 * Stores the 8 portal gateway workspaces ('home' + 7 'verb-*' hubs), immutable
 * layout revisions (SEED / DRAFT_SAVE / PUBLISHED / SCHEDULED_PUBLISH /
 * AUTO_UNPUBLISH / ROLLBACK), and hashed one-time-display stakeholder preview
 * tokens.
 *
 * All entities carry `@cds.autoexpose: false` and intentionally omit
 * `@odata.draft.enabled` to preserve the 46/46 native draft cascade invariant
 * (`test/draft-cascade-build.test.js`). Access goes strictly through explicit
 * RPC actions and functions on `AdminService`.
 */

@cds.autoexpose: false
@assert.unique.pageSlug: [pageSlug]
entity HomepageLayoutWorkspaces : cuid, managed {
  pageSlug                 : String(40)  @mandatory;
  title                    : String(120);
  status                   : String(20)  default 'DRAFT_ONLY';  // DRAFT_ONLY | PUBLISHED | SCHEDULED
  draftRevision            : Integer     default 1;
  draftLayoutJson          : LargeString;
  draftContentHash         : String(64);
  draftUpdatedBy           : String(255);
  draftUpdatedAt           : Timestamp;
  publishedRevisionNumber  : Integer;
  publishedAt              : Timestamp;
  publishedBy              : String(255);
  scheduledRevisionNumber  : Integer;
  scheduledPublishAt       : Timestamp;
  scheduledUnpublishAt     : Timestamp;
  revertToRevisionNumber   : Integer;
  scheduledBy              : String(255);
  isSystemSeeded           : Boolean     default false;

  revisions                : Composition of many HomepageLayoutRevisions on revisions.workspace = $self;
  previewLinks             : Composition of many HomepagePreviewLinks    on previewLinks.workspace = $self;
}

@cds.autoexpose: false
@assert.unique.workspaceRevision: [workspace, revisionNumber]
entity HomepageLayoutRevisions : cuid, managed {
  workspace                : Association to HomepageLayoutWorkspaces @assert.notNull;
  revisionNumber           : Integer     @mandatory;
  kind                     : String(30)  @mandatory;            // SEED | DRAFT_SAVE | PUBLISHED | SCHEDULED_PUBLISH | AUTO_UNPUBLISH | ROLLBACK
  layoutJson               : LargeString;
  contentHash              : String(64);
  commitMessage            : String(500);
  sectionCount             : Integer;
}

@cds.autoexpose: false
@assert.unique.tokenHash: [tokenHash]
entity HomepagePreviewLinks : cuid, managed {
  workspace                : Association to HomepageLayoutWorkspaces @assert.notNull;
  revisionNumber           : Integer;                           // null => live working draft
  tokenHash                : String(64)  @mandatory;            // SHA-256 hex of 32-byte random base64url token
  tokenPrefix              : String(12);
  label                    : String(120);
  expiresAt                : Timestamp   @mandatory;
  revokedAt                : Timestamp;
  revokedBy                : String(255);
}
