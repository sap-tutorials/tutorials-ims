// srv/lib/sage-release-store.js
//
// Issue #3344: Storage helper for SAGE VS Code extension (.vsix) releases.
// Metadata lives on `com.sap.developers.ims.SageReleases`; binary .vsix bytes
// are stored in Object Store (S3 in hybrid/prod, SQLite in unit tests) via
// `attachment-store.cjs` (`TutorialAssets` + `@cap-js/attachments`).

import cds from '@sap/cds';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const attachmentStore = require('./attachment-store.cjs');

export const MAX_SAGE_VSIX_BYTES = 35 * 1024 * 1024; // 35 MB decoded cap
const SAGE_TUTORIAL_SLUG = 'sage-getting-started';
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Normalize a version string (e.g. "v2.0.8" -> "2.0.8").
 * Throws with code='BAD_VERSION' if invalid.
 */
export function normalizeSageVersion(raw) {
  const cleaned = String(raw || '').trim().replace(/^[vV]/, '');
  if (!cleaned || !VERSION_RE.test(cleaned)) {
    const err = new Error('Version must be a valid semantic version (e.g. 2.0.8)');
    err.code = 'BAD_VERSION';
    throw err;
  }
  return cleaned;
}

/**
 * Sanitize and validate a .vsix filename.
 */
export function sanitizeVsixFilename(filename, version) {
  const fallback = `sage-tutorial-extension-${version}.vsix`;
  const base = String(filename || fallback)
    .split(/[\\/]/)
    .pop()
    .replace(/["\r\n<>:|?*]/g, '')
    .trim();
  const resolved = base || fallback;
  if (!resolved.toLowerCase().endsWith('.vsix')) {
    const err = new Error('Uploaded file must have a .vsix extension');
    err.code = 'BAD_FILENAME';
    throw err;
  }
  return resolved;
}

export function buildSageSourceUrl(version, filename) {
  return `https://developers.sap.com/sage-releases/${encodeURIComponent(version)}/${encodeURIComponent(filename)}`;
}

/**
 * Decode a JSON base64 upload payload ({ fileBase64, filename, mimeType }) into a Buffer.
 */
export function decodeVsixBase64Upload(body, { maxBytes = MAX_SAGE_VSIX_BYTES } = {}) {
  const rawB64 = body?.fileBase64 ?? body?.vsixBase64 ?? body?.photoBase64;
  if (!rawB64 || typeof rawB64 !== 'string') {
    const err = new Error("Missing 'fileBase64' field in upload body");
    err.code = 'MISSING_FIELD';
    throw err;
  }
  const b64 = rawB64.startsWith('data:')
    ? rawB64.slice(rawB64.indexOf(',') + 1)
    : rawB64;
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0) {
    const err = new Error('Uploaded .vsix file is empty or invalid base64');
    err.code = 'EMPTY_FILE';
    throw err;
  }
  if (maxBytes && buffer.length > maxBytes) {
    const err = new Error(`Uploaded .vsix file exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
    err.code = 'TOO_LARGE';
    throw err;
  }
  return {
    buffer,
    filename: typeof body?.filename === 'string' ? body.filename : undefined,
    mimeType: 'application/octet-stream',
  };
}

/**
 * Persist a .vsix binary in attachment-store and update the SageReleases row.
 */
export async function uploadSageReleaseAsset({ releaseId, buffer, filename }) {
  if (!releaseId) {
    const err = new Error('releaseId is required');
    err.code = 'MISSING_ID';
    throw err;
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('Non-empty buffer is required');
    err.code = 'EMPTY_FILE';
    throw err;
  }
  if (buffer.length > MAX_SAGE_VSIX_BYTES) {
    const err = new Error(`Uploaded .vsix file exceeds maximum size (${Math.round(MAX_SAGE_VSIX_BYTES / (1024 * 1024))} MB)`);
    err.code = 'TOO_LARGE';
    throw err;
  }

  const db = await cds.connect.to('db');
  const { SageReleases } = cds.entities('com.sap.developers.ims');
  const row = await db.run(SELECT.one.from(SageReleases).where({ ID: releaseId }));
  if (!row) {
    const err = new Error(`No SAGE release found with ID '${releaseId}'`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const safeFilename = sanitizeVsixFilename(filename || row.filename, row.version);
  const sourceUrl = buildSageSourceUrl(row.version, safeFilename);
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const mimeType = 'application/octet-stream';

  if (row.sourceUrl && row.sourceUrl !== sourceUrl) {
    await attachmentStore.remove(row.sourceUrl);
  }

  await attachmentStore.put(sourceUrl, {
    buffer,
    mimeType,
    contentHash,
    slug: SAGE_TUTORIAL_SLUG,
    channel: 'prod',
    filename: safeFilename,
    byteSize: buffer.length,
  });

  const now = new Date().toISOString();
  const updates = {
    filename: safeFilename,
    mimeType,
    byteSize: buffer.length,
    contentHash,
    sourceUrl,
    hasAsset: true,
    publishedAt: row.publishedAt || now,
  };

  await db.run(UPDATE(SageReleases).set(updates).where({ ID: releaseId }));

  return {
    ID: releaseId,
    version: row.version,
    ...updates,
  };
}

/**
 * Retrieve the readable stream for a SageReleases row from attachment-store.
 */
export async function getSageReleaseStream(row) {
  if (!row || !row.hasAsset || !row.sourceUrl) return null;
  return attachmentStore.getStream(row.sourceUrl);
}

/**
 * Remove the stored .vsix binary from attachment-store when a release is deleted.
 */
export async function removeSageReleaseAsset(sourceUrl) {
  if (!sourceUrl) return;
  await attachmentStore.remove(sourceUrl);
}
