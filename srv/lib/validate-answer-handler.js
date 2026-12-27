// srv/lib/validate-answer-handler.js
// Express handler factory for POST /api/validate-answer.
// Rate-limits per user (30/hour) and per (user, slug, step) (5/5 min).
// LLM caller and question-loader are injected at the call site (srv/server.js)
// so unit tests run without network or HANA, and the closure can never
// capture a stale null from a module-level variable.
//
// Mirrors srv/lib/code-check-handler.js (PR #205) — same windows, same
// in-memory Map<key, number[]> mechanism, same _resetRateLimitForTest()
// test export. Differences: smaller body cap (5 KB vs 20 KB) and an extra
// `questionId` body field.
//
// Auth: see the matching comment in code-check-handler.js — same bug (req.user
// vs cds.context.user) fixed here in lockstep (issue surfaced 2026-06-23).

import cds from '@sap/cds';
import { dispatchValidateAnswer } from './validate-answer-tool.js';

// ---------------------------------------------------------------------------
// Rate-limit configuration + state
// ---------------------------------------------------------------------------

const PER_USER_LIMIT = { count: 30, windowMs: 60 * 60 * 1000 };   // 30 / hour
const PER_STEP_LIMIT = { count: 5,  windowMs: 5  * 60 * 1000 };   // 5  / 5 min

const MAX_ANSWER_BYTES = 5_000;

// Error reasons returned BEFORE callModel is ever invoked — must not consume quota.
const PREFLIGHT_ERROR_REASONS = new Set([
  'disabled',
  'question_missing',
  'not_ai_graded',
  'wrong_question_type',
]);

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

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * Create the POST /api/validate-answer Express handler.
 *
 * Both deps MUST be provided — there are no module-level defaults.
 * Production wires real implementations at the call site (srv/server.js);
 * tests inject mocks. Passing neither throws at factory time so the
 * misconfiguration is caught at boot rather than on first request.
 *
 * @param {object} deps
 * @param {Function} deps.callModel         - LLM caller.
 * @param {Function} deps.loadQuestion      - Question loader: (slug, step, qid) → row|null.
 * @param {Function} [deps.loadGradingContext] - Grading-context loader: (slug) → string|null.
 * @returns {import('express').RequestHandler}
 */
export function makeValidateAnswerHandler(deps = {}) {
  const { callModel, loadQuestion, loadGradingContext } = deps;
  if (typeof callModel !== 'function') {
    throw new Error('makeValidateAnswerHandler requires deps.callModel to be a function');
  }
  if (typeof loadQuestion !== 'function') {
    throw new Error('makeValidateAnswerHandler requires deps.loadQuestion to be a function');
  }

  return async function validateAnswerHandler(req, res) {
    // ── 1. Auth guard (BEFORE body validation: don't reveal field names) ──
    // Read `cds.context.user` (canonical) with `req.user` fallback so unit
    // tests that inject a mock `req.user` keep passing without rewiring.
    const user = cds.context?.user || req.user;
    if (!user || !user.id || user.id === 'anonymous') {
      return res.status(401).json({ error: 'unauthenticated' });
    }

    // ── 2. Body validation ────────────────────────────────────────────────
    const { tutorialSlug, stepNumber, questionId, submittedAnswer, channel } = req.body || {};

    if (typeof tutorialSlug !== 'string' || !tutorialSlug) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof stepNumber !== 'number') {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof questionId !== 'string' || !questionId) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof submittedAnswer !== 'string' || !submittedAnswer) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (Buffer.byteLength(submittedAnswer, 'utf8') > MAX_ANSWER_BYTES) {
      return res.status(400).json({ error: 'too_long' });
    }

    // ── 3. Rate-limit checks ──────────────────────────────────────────────
    const now     = Date.now();
    const uid     = user.id;
    const stepKey = `${uid}|${tutorialSlug.toLowerCase()}|${stepNumber}`;

    if (overLimit(userCalls, uid, now, PER_USER_LIMIT)) {
      return rateLimitResponse(res, userCalls.get(uid), now, PER_USER_LIMIT);
    }
    if (overLimit(stepCalls, stepKey, now, PER_STEP_LIMIT)) {
      return rateLimitResponse(res, stepCalls.get(stepKey), now, PER_STEP_LIMIT);
    }

    // ── 4. Dispatch to core tool ─────────────────────────────────────────
    // [#3483] Only Tutorial.Author / Admin callers on QA preview may grade against
    // StagedRulesVrAnswers; Production learners always grade against live rows.
    // [#3614] Record quota usage whenever callModel is actually invoked (success
    // OR upstream/schema error), while sparing pre-flight non-LLM rejections.
    const preferStaged =
      channel === 'qa' && Boolean(user.is?.('Tutorial.Author') || user.is?.('Admin'));
    let modelInvoked = false;
    const countedCallModel = (...args) => {
      modelInvoked = true;
      return callModel(...args);
    };
    let verdict;
    try {
      verdict = await dispatchValidateAnswer(
        preferStaged
          ? { tutorialSlug, stepNumber, questionId, submittedAnswer, preferStaged: true }
          : { tutorialSlug, stepNumber, questionId, submittedAnswer },
        { user, callModel: countedCallModel, loadQuestion, loadGradingContext }
      );
    } catch (err) {
      if (modelInvoked) {
        record(userCalls, uid, now, PER_USER_LIMIT.windowMs);
        record(stepCalls, stepKey, now, PER_STEP_LIMIT.windowMs);
      }
      return res.status(500).json({ error: 'internal' });
    }

    // ── 5. Special error outcomes ─────────────────────────────────────────
    if (verdict.errorReason === 'disabled') {
      return res.status(503).json({ error: 'disabled' });
    }

    // ── 6. Rate-limit accounting: every LLM invocation counts (#3614) ─────
    if (modelInvoked || !PREFLIGHT_ERROR_REASONS.has(verdict.errorReason)) {
      record(userCalls, uid, now, PER_USER_LIMIT.windowMs);
      record(stepCalls, stepKey, now, PER_STEP_LIMIT.windowMs);
    }

    // ── 7. Success ────────────────────────────────────────────────────────
    return res.status(200).json(verdict);
  };
}
