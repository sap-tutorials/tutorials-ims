// srv/lib/validate-answer-spec-publish.js
// Handler for POST /content/validate-answer-specs (issue #209).
//
// Bearer auth is delegated to `contentAuthMiddleware` from
// srv/lib/content-store.js — same shape as /content/code-check-specs and
// /content/publish: 503 "Content API not configured" when CONTENT_API_KEY
// is unset, 401 on missing Bearer header, 403 on wrong key, with
// timing-safe comparison. This handler runs ONLY after auth has succeeded.
//
// Accepts a single payload `{ slug, specs: [...] }` and REPLACES every
// ValidateAnswerSpecs row for that tutorial slug atomically inside cds.tx().
// Mirrors the slug-keyed REPLACE shape of /content/publish — publishing
// slug A never touches slug B's rows. Mirrors srv/lib/code-check-spec-publish.js
// for validation idioms and lowercased-slug lookup, but uses REPLACE (not
// carry-forward upsert) because the rules.vr authoring source is the only
// source of truth for a tutorial's validate-answer specs and a missing
// question on a re-publish means the author removed it.

import cds from '@sap/cds';

const LOG = cds.log('validate-answer-publish');
const MAX_FIELD_BYTES = 10_000;
const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

export async function publishValidateAnswerSpecs(req, res) {
  const { slug, specs, gradingContext } = req.body || {};
  if (typeof slug !== 'string' || !slug || !Array.isArray(specs)) {
    return res.status(400).json({ error: 'invalid_body' });
  }

  // [#3090] Byte-cap for gradingContext — same limit as individual spec fields.
  // Absent/null/empty strings are allowed (they trigger DELETE only, no INSERT).
  if (typeof gradingContext === 'string' && gradingContext.length > 0) {
    if (Buffer.byteLength(gradingContext, 'utf8') > MAX_FIELD_BYTES) {
      return res.status(400).json({ error: 'too_long' });
    }
  }

  // Fail-fast spec-shape validation BEFORE any DB write.
  for (const s of specs) {
    if (!s
        || typeof s.stepNumber !== 'number'
        || typeof s.questionId !== 'string' || !s.questionId
        || typeof s.questionText !== 'string'
        || typeof s.correctAnswer !== 'string'
        || typeof s.ruleType !== 'string') {
      return res.status(400).json({ error: 'invalid_spec' });
    }
    if (Buffer.byteLength(s.correctAnswer, 'utf8') > MAX_FIELD_BYTES
        || Buffer.byteLength(s.questionText, 'utf8') > MAX_FIELD_BYTES) {
      return res.status(400).json({ error: 'too_long' });
    }
    // [#2345] videoContext is optional; when present it must be a string
    // within the field cap. Absent → step-sourced quiz, no context.
    if (s.videoContext != null) {
      if (typeof s.videoContext !== 'string') {
        return res.status(400).json({ error: 'invalid_spec' });
      }
      if (Buffer.byteLength(s.videoContext, 'utf8') > MAX_FIELD_BYTES) {
        return res.status(400).json({ error: 'too_long' });
      }
    }
  }

  // Duplicate-key guard: the DB primary key is (tutorial_ID, stepNumber,
  // questionId). Two specs in one payload sharing the same
  // (stepNumber, questionId) would collide on INSERT and blow up the whole
  // tx as an opaque 500. Reject up front with a precise 400 instead. This
  // is a real footgun: hand-authored questions all get questionId
  // `validate-${stepNumber}` (scripts/parsers/rules.ts), so two hand-authored
  // questions in one step collide; AI-authored ones use the disambiguated
  // `validate-${stepNumber}-ai-${idx}` shape and don't.
  const seenKeys = new Set();
  for (const s of specs) {
    const dupKey = `${s.stepNumber} ${s.questionId}`;
    if (seenKeys.has(dupKey)) {
      return res.status(400).json({
        error: 'duplicate_spec_key',
        stepNumber: s.stepNumber,
        questionId: s.questionId,
      });
    }
    seenKeys.add(dupKey);
  }

  const lcSlug = slug.toLowerCase();
  const { Tutorials, ValidateAnswerSpecs, TutorialGradingContext } = cds.entities('com.sap.developers.ims');

  // Entity-resolution guard (#1375): this handler hardcodes the prod
  // namespace `com.sap.developers.ims`. If it is ever mounted in an app whose
  // CDS model does NOT load that namespace (e.g. srv-qa, which loads only
  // `com.sap.developers.ims.qa` and has no ValidateAnswerSpecs entity), these
  // resolve to `undefined` and the first SELECT/INSERT throws deep inside
  // cds.tx() — surfacing as an opaque 500 {error:internal}. Fail fast with a
  // precise, log-visible reason instead. srv-qa no longer registers this
  // route (see srv-qa/server.js), so in practice this only fires if a future
  // caller reintroduces the mismatch.
  //
  // [#3090] TutorialGradingContext is also in the prod namespace. On srv-qa
  // (or any future restricted model), it may resolve to `undefined` — in that
  // case we skip the grading-context write but do NOT fail the whole publish.
  // The grading-context write is a best-effort side-channel; the core
  // ValidateAnswerSpecs REPLACE must still succeed.
  if (!Tutorials || !ValidateAnswerSpecs) {
    LOG.error('validate-answer-spec-publish: entities unresolved', {
      namespace: 'com.sap.developers.ims',
      hasTutorials: Boolean(Tutorials),
      hasValidateAnswerSpecs: Boolean(ValidateAnswerSpecs),
    });
    return res.status(500).json({ error: 'entity_not_in_model' });
  }

  try {
    await cds.tx(async () => {
      const tut = await SELECT.one.from(Tutorials).where({ slug: lcSlug });
      if (!tut) {
        const err = new Error('tutorial_not_found');
        err.status = 404;
        throw err;
      }
      // [#1729] Preserve existing correctAnswer when incoming spec carries @stored-in-ims
      // (sanitized public rules.vr where the answer was stripped at PR merge time).
      const existingByKey = new Map();
      if (specs.some(s => typeof s.correctAnswer === 'string' && s.correctAnswer.trim() === STORED_IN_IMS_SENTINEL)) {
        const existingRows = await SELECT.from(ValidateAnswerSpecs)
          .columns('stepNumber', 'questionId', 'correctAnswer')
          .where({ tutorial_ID: tut.ID });
        for (const r of existingRows) {
          if (r.correctAnswer != null) {
            existingByKey.set(`${r.stepNumber}:${r.questionId}`, r.correctAnswer);
          }
        }
      }

      // REPLACE semantics: drop slug's existing rows, insert the new set.
      // Atomic — if INSERT fails, the DELETE rolls back.
      await DELETE.from(ValidateAnswerSpecs).where({ tutorial_ID: tut.ID });
      if (specs.length) {
        await INSERT.into(ValidateAnswerSpecs).entries(
          specs.map(s => {
            const isSentinel = typeof s.correctAnswer === 'string' && s.correctAnswer.trim() === STORED_IN_IMS_SENTINEL;
            const resolvedAnswer = isSentinel
              ? (existingByKey.get(`${s.stepNumber}:${s.questionId}`) ?? s.correctAnswer)
              : s.correctAnswer;
            return {
              tutorial_ID: tut.ID,
              stepNumber: s.stepNumber,
              questionId: s.questionId,
              questionText: s.questionText,
              correctAnswer: resolvedAnswer,
              ruleType: s.ruleType,
              aiGrading: Boolean(s.aiGrading),
              videoContext: s.videoContext ?? null,  // [#2345] null for step-sourced quizzes
            };
          })
        );
      }

      // [#3090] REPLACE the grading context row for this slug (inside the same
      // tx so the whole publish is atomic). On srv-qa (TutorialGradingContext
      // entity absent), skip without throwing — the main publish must succeed.
      if (TutorialGradingContext) {
        await DELETE.from(TutorialGradingContext).where({ tutorial_ID: tut.ID });
        if (typeof gradingContext === 'string' && gradingContext.length > 0) {
          await INSERT.into(TutorialGradingContext).entries({
            tutorial_ID: tut.ID,
            context: gradingContext,
          });
        }
      }
    });
    LOG.info('validate-answer-spec-publish', { slug: lcSlug, count: specs.length });
    return res.status(200).json({ ok: true, count: specs.length });
  } catch (err) {
    if (err && err.status === 404) {
      return res.status(404).json({ error: 'tutorial_not_found' });
    }
    // Coarse-but-useful reason (#1375): the full stack still goes to the app
    // log via LOG.error, but the response body now carries a short reason so
    // the publish CLI's non-fatal warning line is diagnosable without
    // cf-logs access. `reason` is derived from the error's own code/message —
    // never the raw stack (no PII / no SQL text leak).
    const reason =
      (err && (err.code || err.name)) ? String(err.code || err.name) : 'unknown';
    LOG.error('validate-answer-spec-publish failed', err);
    return res.status(500).json({ error: 'internal', reason });
  }
}

/**
 * @deprecated since #242 — use the exported `publishValidateAnswerSpecs`
 * with `contentAuthMiddleware` from srv/lib/content-store.js. The factory
 * shape is preserved for back-compat with any external caller, but new
 * code should not use it.
 */
export function makeValidateAnswerSpecPublishHandler(deps = {}) {
  const apiKey = deps.apiKey;
  if (typeof apiKey !== 'string' || !apiKey) {
    throw new Error('makeValidateAnswerSpecPublishHandler requires deps.apiKey');
  }
  // Wrapper that performs the legacy auth check inline. Kept for back-compat.
  return async function legacyAuthHandler(req, res) {
    const auth = req.get('authorization') || '';
    const expected = `Bearer ${apiKey}`;
    // Constant-time equality check via Buffer comparison
    const a = Buffer.from(auth, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) {
      return res.status(401).json({ error: 'unauthenticated' });
    }
    const { timingSafeEqual } = await import('node:crypto');
    if (!timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'unauthenticated' });
    }
    return publishValidateAnswerSpecs(req, res);
  };
}
