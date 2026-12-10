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
const MAX_FILENAME_LENGTH = 255;

const STRICT_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const BLOCKED_FILENAME_RE =
  /(?:^|[\\/])(?:\.env(?:\..+)?|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

// Maps: key → sorted array of timestamps (oldest first)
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
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Trim expired timestamps from the window, then check whether the bucket is
 * already at or over the limit.  Does NOT record a new call.
 */
function overLimit(map, key, now, limit) {
  const arr = map.get(key) || [];
  // Evict timestamps outside the window
  while (arr.length && now - arr[0] > limit.windowMs) arr.shift();
  map.set(key, arr);
  return arr.length >= limit.count;
}

/**
 * Record a successful call for rate-limit accounting.
 */
function record(map, key, now, windowMs) {
  const arr = map.get(key) || [];
  arr.push(now);
  // Keep the array tidy so it doesn't grow forever
  while (arr.length > 1 && now - arr[0] > windowMs) arr.shift();
  map.set(key, arr);
}

/**
 * Build the 429 response with Retry-After header.
 */
function rateLimitResponse(res, arr, now, limit) {
  const oldest = arr[0] ?? now;
  const retryAfterSec = Math.ceil((limit.windowMs - (now - oldest)) / 1000);
  const safe = Math.max(1, retryAfterSec);
  res.setHeader('Retry-After', String(safe));
  return res.status(429).json({ error: 'rate_limited', retryAfter: safe });
}

/**
 * Check whether a filename is safe and not a credential/key artifact.
 *
 * @param {string} fileName
 * @returns {boolean}
 */
export function isAllowedSubmissionFileName(fileName) {
  if (typeof fileName !== 'string') return false;
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.length > MAX_FILENAME_LENGTH) return false;
  if (trimmed.includes('\0')) return false;
  if (BLOCKED_FILENAME_RE.test(trimmed)) return false;
  return true;
}

/**
 * Reconstruct and validate the submission byte buffer from either
 * `submittedCode` (paste mode) or `file: { fileName, contentBase64 }` (file mode).
 *
 * Returns either:
 *   - `{ ok: true, buffer: Buffer, isFileUpload: boolean, fileName: string|null }`
 *   - `{ ok: false, status: 400, error: 'invalid_body' | 'invalid_file' | 'too_long' }`
 */
function extractAndValidateSubmissionBytes(body) {
  const hasCode = body?.submittedCode !== undefined && body?.submittedCode !== null;
  const hasFile = body?.file !== undefined && body?.file !== null;

  // Must supply exactly one of submittedCode or file
  if ((hasCode && hasFile) || (!hasCode && !hasFile)) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }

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
    return { ok: true, buffer, isFileUpload: false, fileName: null };
  }

  // File mode: `{ fileName: string, contentBase64: string }`
  const { file } = body;
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }

  const { fileName, contentBase64 } = file;
  if (!isAllowedSubmissionFileName(fileName)) {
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

  // Validate fatal UTF-8 decoding and non-empty text
  let decodedPreview;
  try {
    decodedPreview = utf8FatalDecoder.decode(buffer);
  } catch {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  if (!decodedPreview.replace(/^\uFEFF/, '').trim()) {
    return { ok: false, status: 400, error: 'invalid_file' };
  }

  return {
    ok: true,
    buffer,
    isFileUpload: true,
    fileName: fileName.trim(),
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
    // Read `cds.context.user` (canonical) with `req.user` fallback so unit
    // tests that inject a mock `req.user` keep passing without rewiring.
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

    const extracted = extractAndValidateSubmissionBytes(body);
    if (!extracted.ok) {
      return res.status(extracted.status).json({ error: extracted.error });
    }

    // ── 3. Rate-limit checks (BEFORE outbound scan or LLM calls) ──────────
    const now      = Date.now();
    const uid      = user.id;
    const stepKey  = `${uid}|${tutorialSlug.toLowerCase()}|${stepNumber}`;

    if (overLimit(userCalls, uid, now, PER_USER_LIMIT)) {
      return rateLimitResponse(res, userCalls.get(uid), now, PER_USER_LIMIT);
    }
    if (overLimit(stepCalls, stepKey, now, PER_STEP_LIMIT)) {
      return rateLimitResponse(res, stepCalls.get(stepKey), now, PER_STEP_LIMIT);
    }

    // ── 4. Fail-closed BTP Malware Scanning gate ──────────────────────────
    // Only an explicit `status === 'clean'` verdict proceeds. Any malware,
    // encrypted content, or scanner unavailability halts before AI grading
    // and before any persistence to CodeCheckSubmissions.
    let scanOutcome;
    try {
      scanOutcome = await scanSubmission(extracted.buffer, {
        fileName: extracted.fileName,
        isFileUpload: extracted.isFileUpload,
      });
    } catch {
      return res.status(503).json({ error: 'scan_unavailable' });
    }

    if (!scanOutcome || scanOutcome.status !== 'clean') {
      if (scanOutcome?.status === 'malware_detected') {
        return res.status(422).json({ error: 'malware_detected' });
      }
      if (scanOutcome?.status === 'encrypted_content') {
        return res.status(422).json({ error: 'encrypted_content' });
      }
      return res.status(503).json({ error: 'scan_unavailable' });
    }

    // ── 5. Decode UTF-8 text from the exact scanned Buffer (byte-identity) ─
    let submittedCode;
    try {
      submittedCode = utf8FatalDecoder.decode(extracted.buffer).replace(/^\uFEFF/, '');
    } catch {
      return res.status(400).json({ error: 'invalid_file' });
    }

    // ── 6. Dispatch to core AI code-check tool ───────────────────────────
    let verdict;
    try {
      verdict = await dispatchCheckCode(
        { tutorialSlug, stepNumber, submittedCode, language },
        { user, callModel, loadStepText, loadGradingContext }
      );
    } catch {
      return res.status(500).json({ error: 'internal' });
    }

    // ── 7. Special error outcomes ─────────────────────────────────────────
    if (verdict.errorReason === 'disabled') {
      return res.status(503).json({ error: 'disabled' });
    }

    // ── 8. Rate-limit accounting: only on non-error outcomes ──────────────
    // Transient upstream errors do NOT count against the user's quota.
    if (verdict.verdict !== 'error') {
      record(userCalls, uid, now, PER_USER_LIMIT.windowMs);
      record(stepCalls, stepKey, now, PER_STEP_LIMIT.windowMs);
    }

    // ── 9. Success ────────────────────────────────────────────────────────
    return res.status(200).json(verdict);
  };
}
