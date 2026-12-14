namespace com.sap.developers.ims;

using { cuid, managed } from '@sap/cds/common';

// Issue #3344: SAGE VS Code extension release versions maintained via the
// Admin UI (/admin-ui/#sageReleases) and served for download to authenticated
// authors on /api-docs/sage/.
//
// Binary .vsix bytes are persisted in the Object Store (S3 in hybrid/prod,
// SQLite in unit tests) via attachment-store.cjs (TutorialAssets +
// @cap-js/attachments), keyed by `sourceUrl`.
@assert.unique.version: [version]
entity SageReleases : cuid, managed {
  version      : String(64) @mandatory;
  title        : String(255);
  releaseNotes : LargeString;
  isLatest     : Boolean default false;
  isRequired   : Boolean default false;
  publishedAt  : Timestamp;
  filename     : String(255);
  mimeType     : String(128) default 'application/octet-stream';
  byteSize     : Integer64;
  contentHash  : String(64);
  sourceUrl    : String(1024);
  hasAsset     : Boolean default false;
}
