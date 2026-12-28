// srv/lib/challenge-grade-handler.js
// Express handler factory for POST /api/challenge-grade (#2441).
// Rate-limits per user (30/hour) and per (user, slug, step) (5/5 min).
// LLM caller and answer-loader are injected at the call site (srv/server.js)
// so unit tests run without network or HANA.
//
// Mirrors srv/lib/validate-answer-handler.js — same rate-limit windows and
// in-memory Map mechanism. Differences: a `nodeId` body field (vs questionId)
// and the leaner challenge dispatch (no submissions telemetry).
//
// Auth: authenticated only (reject anonymous), same as /api/validate-answer.

import cds from '@sap/cds';
import { dispatchChallengeGrade } from './challenge-grade-tool.js';

const PER_USER_LIMIT = { count: 30, windowMs: 60 * 60 * 1000 };   // 30 / hour
const PER_STEP_LIMIT = { count: 5,  windowMs: 5  * 60 * 1000 };   // 5  / 5 min
const MAX_ANSWER_BYTES = 5_000;
const PREFLIGHT_ERROR_REASONS = new Set(['disabled', 'question_missing']);

const MAX_LIMITER_BUCKETS = 5000;
const userCalls = new Map();
const stepCalls = new Map();

/** Clear in-memory rate-limit state. Called by tests in beforeEach. */
export function _resetRateLimitForTest() {
  userCalls.clear();
  stepCalls.clear();
}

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
  const token = Symbol('cg-slot');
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

function rateLimitResponse(res, oldest, now, limit) {
  const retryAfterSec = Math.ceil((limit.windowMs - (now - (oldest ?? now))) / 1000);
  const safe = Math.max(1, retryAfterSec);
  res.setHeader('Retry-After', String(safe));
  return res.status(429).json({ error: 'rate_limited', retryAfter: safe });
}

/**
 * Create the POST /api/challenge-grade Express handler.
 * Both callModel and loadAnswer MUST be provided — no module-level defaults.
 * loadGradingContext is optional (fail-open when absent).
 *
 * @param {object} deps
 * @param {Function} deps.callModel  - LLM caller.
 * @param {Function} deps.loadAnswer - Answer loader: (slug, step, nodeId) → row|null.
 * @param {Function} [deps.loadGradingContext] - Grading-context loader: (slug) → string|null.
 * @returns {import('express').RequestHandler}
 */
export function makeChallengeGradeHandler(deps = {}) {
  const { callModel, loadAnswer, loadGradingContext } = deps;
  if (typeof callModel !== 'function') {
    throw new Error('makeChallengeGradeHandler requires deps.callModel to be a function');
  }
  if (typeof loadAnswer !== 'function') {
    throw new Error('makeChallengeGradeHandler requires deps.loadAnswer to be a function');
  }

  return async function challengeGradeHandler(req, res) {
    // 1. Auth guard (before body validation: don't reveal field names)
    const user = cds.context?.user || req.user;
    if (!user || !user.id || user.id === 'anonymous') {
      return res.status(401).json({ error: 'unauthenticated' });
    }

    // 2. Body validation
    const { tutorialSlug, stepNumber, nodeId, submittedAnswer } = req.body || {};
    if (typeof tutorialSlug !== 'string' || !tutorialSlug) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof stepNumber !== 'number') {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof nodeId !== 'string' || !nodeId) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (typeof submittedAnswer !== 'string' || !submittedAnswer) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (Buffer.byteLength(submittedAnswer, 'utf8') > MAX_ANSWER_BYTES) {
      return res.status(400).json({ error: 'too_long' });
    }

    // 3. Synchronous pre-work quota reservation (#NEW-02 / #MED-13)
    const now = Date.now();
    const uid = user.id;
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

    // 4. Dispatch to core tool (#3614: count every actual LLM invocation; #MED-03: pass user)
    let modelInvoked = false;
    const countedCallModel = (...args) => {
      modelInvoked = true;
      return callModel(...args);
    };
    let verdict;
    try {
      verdict = await dispatchChallengeGrade(
        { tutorialSlug, stepNumber, nodeId, submittedAnswer },
        { user, callModel: countedCallModel, loadAnswer, loadGradingContext }
      );
    } catch {
      if (!modelInvoked) refundReservation();
      return res.status(500).json({ error: 'internal' });
    }

    if (!modelInvoked && PREFLIGHT_ERROR_REASONS.has(verdict.errorReason)) {
      refundReservation();
    }

    // 5. Special error outcomes
    if (verdict.errorReason === 'disabled') {
      return res.status(503).json({ error: 'disabled' });
    }

    // 6. Success
    return res.status(200).json(verdict);
  };
}
