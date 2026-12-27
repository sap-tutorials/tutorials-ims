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

const MAX_LIMITER_BUCKETS = 5000;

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
// Internal helpers (#NEW-02 / #MED-13: synchronous pre-work reservation)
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
  const token = Symbol('va-slot');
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

    // ── 3. Synchronous pre-work quota reservation (#NEW-02 / #MED-13) ─────
    const now     = Date.now();
    const uid     = user.id;
    const stepKey = `${uid}|${tutorialSlug.toLowerCase().slice(0, 160)}|${stepNumber}`;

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

    // ── 4. Dispatch to core tool ─────────────────────────────────────────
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
    } catch {
      if (!modelInvoked) refundReservation();
      return res.status(500).json({ error: 'internal' });
    }

    if (!modelInvoked && PREFLIGHT_ERROR_REASONS.has(verdict.errorReason)) {
      refundReservation();
    }

    // ── 5. Special error outcomes ─────────────────────────────────────────
    if (verdict.errorReason === 'disabled') {
      return res.status(503).json({ error: 'disabled' });
    }

    // ── 6. Success ────────────────────────────────────────────────────────
    return res.status(200).json(verdict);
  };
}
