// srv/lib/validate-answer-question-loader.js
import cds from '@sap/cds';
import { STAGED_ARTIFACT_KINDS, loadStagedItems, loadStageMeta } from './staged-rules-vr-answers.js';

const LOG = cds.log('validate-answer-loader');

/**
 * Resolve a single ValidateAnswerSpec by (slug, stepNumber, questionId).
 *
 * Two-step lookup: Tutorials.slug (lowercased) → tutorial_ID → ValidateAnswerSpecs
 * by composite key. Mirrors srv/lib/code-check-step-loader.js.
 *
 * Defensive: any thrown error is caught and logged. The dispatch function
 * (srv/lib/validate-answer-tool.js) treats null as "question_missing" — same
 * uniform handling for both real misses and unexpected DB errors.
 *
 * @param {string} slug          - Tutorial slug; will be lowercased internally.
 * @param {number} stepNumber    - 1-based step index.
 * @param {string} questionId    - Stable question id from rules.vr (e.g. 'validate-3').
 * @returns {Promise<{ questionId: string, question: string, correctAnswer: string, aiGrading: boolean, ruleType: string | null, videoContext: string | null } | null>}
 *          Dispatch-shaped object on hit, null on miss or any error. `ruleType`
 *          is the original rules.vr rule string (e.g. 'exact-match', 'regex',
 *          'multiple-choice'); used by the dispatch to reject AI-graded MCQs
 *          (#238). `videoContext` is the transcript excerpt for video-sourced
 *          quizzes (#2345), or null.
 */
export async function defaultLoadQuestion(slug, stepNumber, questionId, opts = {}) {
  try {
    if (typeof slug !== 'string' || !slug) return null;
    const lcSlug = slug.toLowerCase();

    // [#3483] On author-authenticated QA preview, prefer StagedRulesVrAnswers
    // (including intentionally empty staged sets when a PR removes all AI questions).
    if (opts?.preferStaged) {
      const [staged, stageMeta] = await Promise.all([
        loadStagedItems(cds.db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC),
        loadStageMeta(cds.db, lcSlug),
      ]);
      const hasStagedSet =
        staged.length > 0 ||
        Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC]);
      if (hasStagedSet) {
        const key = `${stepNumber}:${questionId}`;
        const hit = staged.find((it) => it.itemKey === key)?.payload;
        if (!hit) return null;
        return {
          questionId: hit.questionId,
          question: hit.questionText,
          correctAnswer: hit.correctAnswer,
          aiGrading: Boolean(hit.aiGrading),
          ruleType: hit.ruleType ?? null,
          videoContext: hit.videoContext ?? null,
        };
      }
    }

    const { Tutorials, ValidateAnswerSpecs } = cds.entities('com.sap.developers.ims');

    // Two-step lookup: first the Tutorial by slug, then the spec by FK.
    // Same pattern as srv/lib/code-check-step-loader.js.
    const tut = await SELECT.one.from(Tutorials).where({ slug: lcSlug });
    if (!tut) {
      // debug-level: misses are routine in production (typo'd questionId,
      // stale frontmatter, deferred publish). Real DB errors stay at warn.
      LOG.debug('defaultLoadQuestion: no Tutorials row for slug', slug);
      return null;
    }
    const effectiveUser = opts?.user ?? cds.context?.user;
    const tutStatus = tut.status ?? tut.STATUS;
    const tutVisibility = tut.visibility ?? tut.VISIBILITY;
    if (tutStatus && tutStatus !== 'ACTIVE') return null;
    if (
      tutVisibility === 'ROLE_GATED' &&
      !effectiveUser?.is?.('Tutorial.PreRelease') &&
      !effectiveUser?.is?.('Admin')
    ) {
      return null;
    }

    const spec = await SELECT.one.from(ValidateAnswerSpecs).where({
      tutorial_ID: tut.ID,
      stepNumber,
      questionId,
    });
    if (!spec) {
      LOG.debug('defaultLoadQuestion: no ValidateAnswerSpecs row', { slug, stepNumber, questionId });
      return null;
    }

    return {
      questionId: spec.questionId,
      question: spec.questionText,
      correctAnswer: spec.correctAnswer,
      aiGrading: Boolean(spec.aiGrading),
      // Original rules.vr rule type (e.g. 'exact-match', 'regex', 'multiple-choice').
      // Used by the dispatch to reject AI-graded MCQs (#238).
      ruleType: spec.ruleType ?? null,
      // [#2345] Transcript excerpt for video-sourced quizzes; null otherwise.
      videoContext: spec.videoContext ?? null,
    };
  } catch (err) {
    // Real DB error — keep at warn so it surfaces in production logs.
    LOG.warn('defaultLoadQuestion error', err instanceof Error ? err.message : String(err));
    return null;
  }
}
