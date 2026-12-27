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
import {
  verifyAndResolveSentinelAnswers,
  canPromoteStagedSet,
} from './rules-vr-serializer.js';
import {
  STAGED_ARTIFACT_KINDS,
  assertStagingSlugRepoAllowed,
  loadStagedItems,
  loadStageMeta,
  upsertStageMeta,
  replaceStagedItems,
  deleteStagedItems,
  cleanupStageMetaIfEmpty,
} from './staged-rules-vr-answers.js';

const LOG = cds.log('validate-answer-publish');
const MAX_FIELD_BYTES = 10_000;
const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

function isStoredSentinel(val) {
  return typeof val === 'string' && val.trim() === STORED_IN_IMS_SENTINEL;
}

export async function publishValidateAnswerSpecs(req, res) {
  const { slug, specs, gradingContext, stageIfMissing, stageOnly, stageRev, dryRun } = req.body || {};
  if (typeof slug !== 'string' || !slug || !Array.isArray(specs)) {
    return res.status(400).json({ error: 'invalid_body' });
  }
  if (req.contentAuth?.role === 'staging' && !Boolean(stageOnly)) {
    return res.status(403).json({ error: 'staging_key_requires_stage_only' });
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
    let wasStaged = false;
    let orderChanged = false;
    let orderChangeSummary = null;
    await cds.tx(async (tx) => {
      const repoCheck = await assertStagingSlugRepoAllowed(tx, lcSlug, req.contentAuth);
      if (!repoCheck.ok) {
        const err = new Error(repoCheck.error);
        err.status = repoCheck.status || 403;
        err.body = { ok: false, error: repoCheck.error, slug: lcSlug };
        throw err;
      }
      const tut = await SELECT.one.from(Tutorials).where({ slug: lcSlug });
      if (!tut && !stageIfMissing && !stageOnly) {
        const err = new Error('tutorial_not_found');
        err.status = 404;
        throw err;
      }

      const [existingRows, stagedRows, stageMeta] = await Promise.all([
        tut
          ? SELECT.from(ValidateAnswerSpecs)
              .columns('stepNumber', 'questionId', 'ruleType', 'questionText', 'correctAnswer')
              .where({ tutorial_ID: tut.ID })
          : Promise.resolve([]),
        loadStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC),
        loadStageMeta(tx, lcSlug),
      ]);
      const stagedPayloads = stagedRows.map((st) => st.payload).filter(Boolean);
      const hasStagedSet =
        stagedRows.length > 0 ||
        Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC]);
      const storedStageRev =
        stageMeta?.stageRev ||
        stagedRows.find((s) => typeof s.payload?.stageRev === 'string')?.payload?.stageRev ||
        null;

      // [#3420 / #3483] Stage-only (or unpublished slug with stageIfMissing):
      // write exclusively to StagedRulesVrAnswers — never mutate live Production rows.
      if (stageOnly || !tut) {
        const primaryRows = hasStagedSet ? stagedPayloads : existingRows;
        const fallbackRows = hasStagedSet ? existingRows : [];
        const check = verifyAndResolveSentinelAnswers(specs, primaryRows, fallbackRows);
        orderChanged = check.orderChanged;
        orderChangeSummary = check.orderChangeSummary;
        if (!check.ok) {
          const err = new Error('answer_fingerprint_mismatch');
          err.status = 409;
          err.body = {
            ok: false,
            error: 'answer_fingerprint_mismatch',
            slug: lcSlug,
            orderChanged: check.orderChanged,
            orderChangeSummary: check.orderChangeSummary,
            mismatches: check.mismatches,
            detail: check.mismatches.map((m) => m.detail).join(' '),
          };
          throw err;
        }
        wasStaged = true;
        if (dryRun) return;

        const cleanStageRev =
          typeof stageRev === 'string' && stageRev.trim() ? stageRev.trim().toLowerCase() : null;
        const stagedSpecs = specs.map((s) => {
          const itemKey = `${s.stepNumber}:${s.questionId}`;
          const resolvedAnswer = isStoredSentinel(s.correctAnswer)
            ? check.resolvedAnswerByKey.get(itemKey)
            : s.correctAnswer;
          return {
            itemKey,
            stepNumber: s.stepNumber,
            payload: {
              ...(cleanStageRev ? { stageRev: cleanStageRev } : {}),
              stepNumber: s.stepNumber,
              questionId: s.questionId,
              questionText: s.questionText,
              correctAnswer: resolvedAnswer,
              ruleType: s.ruleType,
              aiGrading: Boolean(s.aiGrading),
              videoContext: s.videoContext ?? null,
            },
          };
        });
        await replaceStagedItems(
          tx,
          lcSlug,
          STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC,
          stagedSpecs,
        );
        const kindsToRecord = { [STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC]: true };
        if (gradingContext !== undefined) {
          const gcItems =
            typeof gradingContext === 'string' && gradingContext.length > 0
              ? [{ itemKey: 'context', stepNumber: null, payload: { context: gradingContext } }]
              : [];
          await replaceStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.GRADING_CONTEXT, gcItems);
          kindsToRecord[STAGED_ARTIFACT_KINDS.GRADING_CONTEXT] = true;
        }
        if (cleanStageRev || stageOnly || repoCheck.sourceRepo) {
          await upsertStageMeta(tx, lcSlug, {
            stageRev: cleanStageRev,
            sourceRepo: repoCheck.sourceRepo,
            stagedKinds: kindsToRecord,
          });
        }
        return;
      }

      // [#3483] Production publish: promote StagedRulesVrAnswers ONLY when the merged
      // `main` sidecar carries the matching stageRev (or first publish of a brand-new slug).
      const shouldPromoteStaged =
        hasStagedSet &&
        canPromoteStagedSet({
          incomingStageRev: stageRev,
          stagedRev: storedStageRev,
          hasLiveRows: existingRows.length > 0,
        });
      const primaryRows = shouldPromoteStaged ? stagedPayloads : existingRows;
      const fallbackRows = shouldPromoteStaged ? existingRows : [];
      const check = verifyAndResolveSentinelAnswers(specs, primaryRows, fallbackRows);
      orderChanged = check.orderChanged;
      orderChangeSummary = check.orderChangeSummary;
      if (!check.ok) {
        const err = new Error('answer_fingerprint_mismatch');
        err.status = 409;
        err.body = {
          ok: false,
          error: 'answer_fingerprint_mismatch',
          slug: lcSlug,
          orderChanged: check.orderChanged,
          orderChangeSummary: check.orderChangeSummary,
          mismatches: check.mismatches,
          detail: check.mismatches.map((m) => m.detail).join(' '),
        };
        throw err;
      }

      if (dryRun) return;

      // REPLACE semantics: drop slug's existing rows, insert the new set.
      // Atomic — if INSERT fails, the DELETE rolls back.
      await DELETE.from(ValidateAnswerSpecs).where({ tutorial_ID: tut.ID });
      if (specs.length) {
        await INSERT.into(ValidateAnswerSpecs).entries(
          specs.map((s) => {
            const isSentinel = isStoredSentinel(s.correctAnswer);
            const resolvedAnswer = isSentinel
              ? check.resolvedAnswerByKey.get(`${s.stepNumber}:${s.questionId}`)
              : s.correctAnswer;
            return {
              tutorial_ID: tut.ID,
              stepNumber: s.stepNumber,
              questionId: s.questionId,
              questionText: s.questionText,
              correctAnswer: resolvedAnswer,
              ruleType: s.ruleType,
              aiGrading: Boolean(s.aiGrading),
              videoContext: s.videoContext ?? null, // [#2345] null for step-sourced quizzes
            };
          }),
        );
      }
      if (shouldPromoteStaged) {
        await deleteStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC);
      }

      // [#3090 / #3483] REPLACE the grading context row for this slug (inside the same
      // tx so the whole publish is atomic). Only promote staged GRADING_CONTEXT when
      // stageRev matches (never from an unrelated open PR!).
      if (TutorialGradingContext) {
        const stagedGc = await loadStagedItems(
          tx,
          lcSlug,
          STAGED_ARTIFACT_KINDS.GRADING_CONTEXT,
        );
        const canPromoteGc =
          (stagedGc.length > 0 ||
            Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.GRADING_CONTEXT])) &&
          canPromoteStagedSet({
            incomingStageRev: stageRev,
            stagedRev: storedStageRev,
            hasLiveRows: existingRows.length > 0,
          });
        let effectiveGradingContext = gradingContext;
        if (effectiveGradingContext === undefined && canPromoteGc && stagedGc[0]?.payload?.context) {
          effectiveGradingContext = stagedGc[0].payload.context;
        }
        await DELETE.from(TutorialGradingContext).where({ tutorial_ID: tut.ID });
        if (typeof effectiveGradingContext === 'string' && effectiveGradingContext.length > 0) {
          await INSERT.into(TutorialGradingContext).entries({
            tutorial_ID: tut.ID,
            context: effectiveGradingContext,
          });
        }
        if (canPromoteGc || shouldPromoteStaged) {
          await deleteStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.GRADING_CONTEXT);
        }
      }
      if (shouldPromoteStaged) {
        await cleanupStageMetaIfEmpty(tx, lcSlug);
      }
    });
    LOG.info('validate-answer-spec-publish', {
      slug: lcSlug,
      count: specs.length,
      staged: wasStaged,
      dryRun: Boolean(dryRun),
    });
    if (dryRun) {
      return res.status(200).json({
        ok: true,
        dryRun: true,
        staged: wasStaged,
        count: specs.length,
        orderChanged,
        orderChangeSummary,
      });
    }
    return res.status(200).json(
      stageIfMissing || stageOnly
        ? {
            ok: true,
            staged: wasStaged,
            count: specs.length,
            ...(orderChanged ? { orderChanged, orderChangeSummary } : {}),
          }
        : { ok: true, count: specs.length },
    );
  } catch (err) {
    if (err && err.status === 403 && err.body) {
      return res.status(403).json(err.body);
    }
    if (err && err.status === 404) {
      return res.status(404).json({ error: 'tutorial_not_found' });
    }
    if (err && err.status === 409 && err.body) {
      return res.status(409).json(err.body);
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
