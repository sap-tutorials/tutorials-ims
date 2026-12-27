// srv/lib/code-check-handler.js
// Express handler factory for POST /api/codecheck.
// Rate-limits per user (30/hour) and per (user, slug, step) (5/5 min).
// LLM caller, step-loader, and optional malware-scanner are injected at the
// call site (srv/server.js) so unit tests run without network or HANA, and the
// closure can never capture a stale null from a module-level variable.
//
// Auth: read `cds.context.user`, NOT `req.user`. The CAP June 2024 release
// note (https://cap.cloud.sap/docs/releases/2024/jun24) clarifies that
// `express.Request.user` is an internal of certain auth strategies and not
// public API. The XSUAA JWT strategy used in DEV/PROD only populates
// `cds.context.user`; it never sets `req.user`. The mocked basic-auth
// strategy used by `cds watch` and unit tests sets both, which is why the
// `req.user` shape silently worked locally and 401'd on every real deploy
// (issue surfaced 2026-06-23). Falls back to `req.user` if `cds.context` is
// unset so existing unit tests that inject `mockReq({ user })` keep working.

import { TextDecoder } from 'node:util';
import cds from '@sap/cds';
import { dispatchCheckCode } from './code-check-tool.js';
import { defaultScanSubmission } from './malware-scanner.js';

// ---------------------------------------------------------------------------
// Rate-limit + validation configuration
// ---------------------------------------------------------------------------

const PER_USER_LIMIT = { count: 30, windowMs: 60 * 60 * 1000 };   // 30 / hour
const PER_STEP_LIMIT = { count: 5,  windowMs: 5  * 60 * 1000 };   // 5  / 5 min

export const MAX_CODE_BYTES = 20_000;
export const MAX_SUBMISSION_FILES = 5;
const MAX_FILENAME_LENGTH = 255;

const STRICT_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const BLOCKED_FILENAME_RE =
  /(?:^|[\\/])(?:\.env(?:\..+)?|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

const MAX_LIMITER_BUCKETS = 5000;
const PREFLIGHT_ERROR_REASONS = new Set([
  'disabled',
  'spec_missing',
  'file_upload_not_allowed',
  'missing_required_files',
]);

// Maps: key → sorted array of { ts, token } (oldest first)
const userCalls = new Map();
const stepCalls = new Map();

/**
 * Clear in-memory rate-limit state. Called by tests in beforeEach.
 */
export function _resetRateLimitForTest() {
  userCalls.clear();
  stepCalls.clear();
}

// ---------------------------------------------------------------------------
// Internal helpers (#NEW-02 / #MED-13 / #G-04: synchronous pre-work reservation
// with bounded bucket maps and zero empty-bucket retention)
// ---------------------------------------------------------------------------

function pruneBucket(map, key, now, windowMs) {
  const arr = map.get(key);
  if (!arr) return null;
  while (arr.length && now - arr[0].ts > windowMs) arr.shift();
  if (arr.length === 0) {
    map.delete(key);
    return null;
  }
  return arr;
}

function sweepMap(map, now, windowMs) {
  for (const k of map.keys()) {
    pruneBucket(map, k, now, windowMs);
  }
}

function tryReserve(map, key, now, limit) {
  let arr = pruneBucket(map, key, now, limit.windowMs);
  if (!arr && map.size >= MAX_LIMITER_BUCKETS) {
    sweepMap(map, now, limit.windowMs);
    if (map.size >= MAX_LIMITER_BUCKETS) {
      return { ok: false, oldest: now };
    }
  }
  if (arr && arr.length >= limit.count) {
    return { ok: false, oldest: arr[0]?.ts ?? now };
  }
  const token = Symbol('cc-slot');
  if (!arr) {
    arr = [];
    map.set(key, arr);
  }
  arr.push({ ts: now, token });
  return { ok: true, token };
}

function releaseSlot(map, key, token) {
  const arr = map.get(key);
  if (!arr) return;
  const idx = arr.findIndex((e) => e.token === token);
  if (idx >= 0) arr.splice(idx, 1);
  if (arr.length === 0) map.delete(key);
}

/**
 * Build the 429 response with Retry-After header.
 */
function rateLimitResponse(res, oldest, now, limit) {
  const retryAfterSec = Math.ceil((limit.windowMs - (now - (oldest ?? now))) / 1000);
  const safe = Math.max(1, retryAfterSec);
  res.setHeader('Retry-After', String(safe));
  return res.status(429).json({ error: 'rate_limited', retryAfter: safe });
}

/**
 * Normalize and validate a relative submission file path (rejects traversal,
 * leading slashes, NUL bytes, and credential/key filenames).
 *
 * @param {string} rawPath
 * @returns {string|null}
 */
export function normalizeSubmissionFilePath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!trimmed || trimmed.length > MAX_FILENAME_LENGTH) return null;
  if (trimmed.includes('\0') || trimmed.startsWith('/') || trimmed.includes('..')) return null;
  if (/^[a-zA-Z]:/.test(trimmed)) return null;
  if (BLOCKED_FILENAME_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Check whether a filename is safe and not a credential/key artifact.
 *
 * @param {string} fileName
 * @returns {boolean}
 */
export function isAllowedSubmissionFileName(fileName) {
  return normalizeSubmissionFilePath(fileName) !== null;
}

/**
 * Decode and validate a single Base64 file buffer.
 */
function decodeBase64FileEntry(rawPath, contentBase64) {
  const safePath = normalizeSubmissionFilePath(rawPath);
  if (!safePath) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }
  if (typeof contentBase64 !== 'string') {
    return { ok: false, status: 400, error: 'invalid_body' };
  }

  const normalizedB64 = contentBase64.replace(/\s+/g, '');
  if (!normalizedB64 || normalizedB64.length % 4 !== 0 || !STRICT_BASE64_RE.test(normalizedB64)) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  const buffer = Buffer.from(normalizedB64, 'base64');
  if (buffer.byteLength === 0) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }
  if (buffer.byteLength > MAX_CODE_BYTES) {
    return { ok: false, status: 400, error: 'too_long' };
  }
  if (buffer.includes(0x00)) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  let decodedPreview;
  try {
    decodedPreview = utf8FatalDecoder.decode(buffer);
  } catch {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  if (!decodedPreview.replace(/^\uFEFF/, '').trim()) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  return { ok: true, path: safePath, buffer };
}

/**
 * Reconstruct and validate the submission byte buffer(s) from exactly ONE of:
 *   1. `submittedCode` (paste mode)
 *   2. `file: { fileName, contentBase64 }` (single-file mode)
 *   3. `files: Array<{ path | fileName, contentBase64 }>` (multi-file mode, 1..5 files)
 *
 * Returns either:
 *   - `{ ok: true, isFileUpload: boolean, entries: Array<{ path: string|null, buffer: Buffer }>, isMultiFile: boolean }`
 *   - `{ ok: false, status: 400, error: 'invalid_body' | 'invalid_file' | 'too_long' | 'too_many_files' }`
 */
function extractAndValidateSubmissionEntries(body) {
  const hasCode  = body?.submittedCode !== undefined && body?.submittedCode !== null;
  const hasFile  = body?.file !== undefined && body?.file !== null;
  const hasFiles = body?.files !== undefined && body?.files !== null;

  const modeCount = Number(hasCode) + Number(hasFile) + Number(hasFiles);
  if (modeCount !== 1) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }

  // Mode 1: Paste code
  if (hasCode) {
    if (typeof body.submittedCode !== 'string' || !body.submittedCode.trim()) {
      return { ok: false, status: 400, error: 'invalid_body' };
    }
    const buffer = Buffer.from(body.submittedCode, 'utf8');
    if (buffer.byteLength > MAX_CODE_BYTES) {
      return { ok: false, status: 400, error: 'too_long' };
    }
    if (buffer.includes(0x00)) {
      return { ok: false, status: 400, error: 'invalid_file' };
    }
    return {
      ok: true,
      isFileUpload: false,
      isMultiFile: false,
      entries: [{ path: null, buffer }],
    };
  }

  // Mode 2: Single file (`file: { fileName, contentBase64 }`)
  if (hasFile) {
    const { file } = body;
    if (!file || typeof file !== 'object' || Array.isArray(file)) {
      return { ok: false, status: 400, error: 'invalid_body' };
    }
    const rawName = file.fileName ?? file.path;
    const decoded = decodeBase64FileEntry(rawName, file.contentBase64);
    if (!decoded.ok) return decoded;
    return {
      ok: true,
      isFileUpload: true,
      isMultiFile: false,
      entries: [{ path: decoded.path, buffer: decoded.buffer }],
    };
  }

  // Mode 3: Multiple files (`files: Array<{ path | fileName, contentBase64 }>`)
  const { files } = body;
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }
  if (files.length > MAX_SUBMISSION_FILES) {
    return { ok: false, status: 400, error: 'too_many_files' };
  }

  const seenPaths = new Set();
  const entries = [];
  let totalBytes = 0;

  for (const item of files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, status: 400, error: 'invalid_body' };
    }
    const rawPath = item.path ?? item.fileName;
    const decoded = decodeBase64FileEntry(rawPath, item.contentBase64);
    if (!decoded.ok) return decoded;

    const lowerPath = decoded.path.toLowerCase();
    if (seenPaths.has(lowerPath)) {
      return { ok: false, status: 400, error: 'invalid_file' };
    }
    seenPaths.add(lowerPath);

    totalBytes += decoded.buffer.byteLength;
    if (totalBytes > MAX_CODE_BYTES) {
      return { ok: false, status: 400, error: 'too_long' };
    }

    entries.push({ path: decoded.path, buffer: decoded.buffer });
  }

  return {
    ok: true,
    isFileUpload: true,
    isMultiFile: true,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * Create the POST /api/codecheck Express handler.
 *
 * Both `callModel` and `loadStepText` MUST be provided — there are no module-level defaults.
 * `loadGradingContext` is optional; when provided it is forwarded to `dispatchCheckCode`
 * which gates on `ChatSettings.gradingContextEnabled` before invoking it.
 * `scanSubmission` defaults to `defaultScanSubmission` (BTP Malware Scanning Service gate).
 *
 * @param {object} deps
 * @param {Function} deps.callModel             - LLM caller.
 * @param {Function} deps.loadStepText          - Step-text loader.
 * @param {Function} [deps.loadGradingContext]   - Grading-context loader: (slug) → string|null.
 * @param {Function} [deps.scanSubmission]       - Malware scanner: (buffer, meta) → Promise<{status}>.
 * @returns {import('express').RequestHandler}
 */
export function makeCodeCheckHandler(deps = {}) {
  const {
    callModel,
    loadStepText,
    loadGradingContext,
    scanSubmission = defaultScanSubmission,
  } = deps;
  if (typeof callModel !== 'function') {
    throw new Error('makeCodeCheckHandler requires deps.callModel to be a function');
  }
  if (typeof loadStepText !== 'function') {
    throw new Error('makeCodeCheckHandler requires deps.loadStepText to be a function');
  }

  return async function codeCheckHandler(req, res) {
    // ── 1. Auth guard (BEFORE body validation: don't reveal field names) ──
    const user = cds.context?.user || req.user;
    if (!user || !user.id || user.id === 'anonymous') {
      return res.status(401).json({ error: 'unauthenticated' });
    }

    // ── 2. Body validation & byte reconstruction ──────────────────────────
    const body = req.body || {};
    const { tutorialSlug, stepNumber, language } = body;

    if (typeof tutorialSlug !== 'string' || !tutorialSlug) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof stepNumber !== 'number') {
      return res.status(400).json({ error: 'invalid_body' });
    }

    const extracted = extractAndValidateSubmissionEntries(body);
    if (!extracted.ok) {
      return res.status(extracted.status).json({ error: extracted.error });
    }

    // ── 3. Synchronous pre-work quota reservation (#NEW-02 / #MED-13 / #G-04)
    const now      = Date.now();
    const uid      = user.id;
    const stepKey  = `${uid}|${tutorialSlug.toLowerCase().slice(0, 160)}|${stepNumber}`;

    const userSlot = tryReserve(userCalls, uid, now, PER_USER_LIMIT);
    if (!userSlot.ok) {
      return rateLimitResponse(res, userSlot.oldest, now, PER_USER_LIMIT);
    }
    const stepSlot = tryReserve(stepCalls, stepKey, now, PER_STEP_LIMIT);
    if (!stepSlot.ok) {
      releaseSlot(userCalls, uid, userSlot.token);
      return rateLimitResponse(res, stepSlot.oldest, now, PER_STEP_LIMIT);
    }
    const refundReservation = () => {
      releaseSlot(userCalls, uid, userSlot.token);
      releaseSlot(stepCalls, stepKey, stepSlot.token);
    };

    // ── 4. Fail-closed BTP Malware Scanning gate (every entry scanned) ────
    // Only an explicit `status === 'clean'` verdict on EVERY entry proceeds.
    for (const entry of extracted.entries) {
      let scanOutcome;
      try {
        scanOutcome = await scanSubmission(entry.buffer, {
          fileName: entry.path,
          isFileUpload: extracted.isFileUpload,
        });
      } catch {
        refundReservation();
        return res.status(503).json({ error: 'scan_unavailable' });
      }

      if (!scanOutcome || scanOutcome.status !== 'clean') {
        refundReservation();
        if (scanOutcome?.status === 'malware_detected') {
          return res.status(422).json({ error: 'malware_detected' });
        }
        if (scanOutcome?.status === 'encrypted_content') {
          return res.status(422).json({ error: 'encrypted_content' });
        }
        return res.status(503).json({ error: 'scan_unavailable' });
      }
    }

    // ── 5. Decode UTF-8 text from the exact scanned Buffer(s) ─────────────
    let submittedCode;
    let submittedFiles;
    try {
      if (extracted.isMultiFile) {
        submittedFiles = extracted.entries.map((entry) => ({
          path: entry.path,
          content: utf8FatalDecoder.decode(entry.buffer).replace(/^\uFEFF/, ''),
        }));
        submittedCode = submittedFiles
          .map((f) => `// === File: ${f.path} ===\n${f.content}`)
          .join('\n\n');
      } else {
        submittedCode = utf8FatalDecoder
          .decode(extracted.entries[0].buffer)
          .replace(/^\uFEFF/, '');
      }
    } catch {
      refundReservation();
      return res.status(400).json({ error: 'invalid_file' });
    }

    // ── 6. Dispatch to core AI code-check tool ───────────────────────────
    let modelInvoked = false;
    const countedCallModel = (...args) => {
      modelInvoked = true;
      return callModel(...args);
    };
    let verdict;
    try {
      verdict = await dispatchCheckCode(
        {
          tutorialSlug,
          stepNumber,
          submittedCode,
          submittedFiles,
          isFileUpload: extracted.isFileUpload,
          language,
        },
        { user, callModel: countedCallModel, loadStepText, loadGradingContext }
      );
    } catch {
      if (!modelInvoked) refundReservation();
      return res.status(500).json({ error: 'internal' });
    }

    // Preserve existing contract: completed error verdicts (incl. upstream/preflight)
    // refund the slot once finished, while concurrent in-flight calls remain capped (#NEW-02).
    if (verdict.verdict === 'error') {
      refundReservation();
    }

    // ── 7. Special error outcomes ─────────────────────────────────────────
    if (verdict.errorReason === 'disabled') {
      return res.status(503).json({ error: 'disabled' });
    }
    if (verdict.errorReason === 'file_upload_not_allowed') {
      return res.status(400).json({ error: 'file_upload_not_allowed' });
    }
    if (verdict.errorReason === 'missing_required_files') {
      return res.status(400).json({
        error: 'missing_required_files',
        missingFiles: verdict.missingFiles || [],
      });
    }

    // ── 8. Success ────────────────────────────────────────────────────────
    return res.status(200).json(verdict);
  };
}
