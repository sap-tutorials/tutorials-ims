// srv/lib/check-validation-rule-handler.js
//
// Anonymous server-side deterministic quiz validator (#1729).
// Mounted at POST /content/validate-rule (covered by approuter's anonymous
// `^/content/(.*)$` route).
//
// Evaluates non-AI validation questions (`single-choice`, `multiple-choice`,
// `exact-match`, `alpha-only`) against `TutorialValidationRules` in HANA
// without shipping `correctAnswer` / `correctAnswers` in the public HTML
// `<script id="tutorial-data">`.
//
// Contract:
//   Request body:
//     {
//       tutorialSlug: string,
//       stepNumber: number,
//       answers: Record<string, string | string[]>
//     }
//   Response (200 OK):
//     {
//       correct: boolean,
//       perQuestion: Array<{ id: string, correct: boolean }>
//     }

import cds from '@sap/cds';
import { STAGED_ARTIFACT_KINDS, loadStagedItems, loadStageMeta } from './staged-rules-vr-answers.js';

const NS = 'com.sap.developers.ims';
const MAX_QUESTIONS_PER_CHECK = 25;
const MAX_ANSWER_LENGTH = 5_000;

function stripNonAlphanumeric(s) {
  return String(s || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/**
 * Deterministically evaluate a single submitted answer against a
 * TutorialValidationRules row.
 *
 * @param {object} rule - Row from TutorialValidationRules
 * @param {string | string[] | undefined} rawSubmitted
 * @returns {boolean}
 */
export function evaluateDeterministicRule(rule, rawSubmitted) {
  if (!rule || rule.aiGrading) return false;
  const correctRaw = rule.correctAnswer ?? '';
  if (!correctRaw) return false;

  const isMcq =
    rule.questionType === 'MCQ' ||
    rule.ruleType === 'single-choice' ||
    rule.ruleType === 'multiple-choice';
  const isMultiSelect =
    rule.choiceMode === 'multiple' || rule.ruleType === 'multiple-choice';

  if (isMcq && isMultiSelect) {
    const submittedList = Array.isArray(rawSubmitted)
      ? rawSubmitted
      : typeof rawSubmitted === 'string' && rawSubmitted
        ? [rawSubmitted]
        : [];
    const submittedSet = new Set(
      submittedList.map((s) => String(s).trim()).filter(Boolean),
    );
    const correctSet = new Set(
      String(correctRaw)
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return (
      correctSet.size > 0 &&
      submittedSet.size === correctSet.size &&
      [...correctSet].every((c) => submittedSet.has(c))
    );
  }

  const submitted = (
    Array.isArray(rawSubmitted)
      ? String(rawSubmitted[0] ?? '')
      : String(rawSubmitted ?? '')
  ).trim();
  const correct = String(correctRaw).trim();

  if (isMcq) {
    return submitted === correct;
  }

  if ((rule.ruleType || '').toLowerCase() === 'alpha-only') {
    const subAlpha = stripNonAlphanumeric(submitted);
    const corAlpha = stripNonAlphanumeric(correct);
    return corAlpha.length > 0 && subAlpha === corAlpha;
  }

  return submitted.toLowerCase() === correct.toLowerCase();
}

/**
 * Core, unit-testable function to check a map of answers for a (slug, stepNumber).
 *
 * [#3483] When `preferStaged` is true (author-authenticated QA preview via
 * `POST /author/validate-rule-qa`), pending `StagedRulesVrAnswers` rows take
 * precedence over live `TutorialValidationRules` so authors can verify PR quiz
 * changes on `/tutorials-qa/<slug>` while Production learners keep grading
 * against untouched live rows.
 */
export async function checkValidationRulesForStep(
  db,
  { tutorialSlug, stepNumber, answers, preferStaged = false },
) {
  const { Tutorials, TutorialValidationRules } = cds.entities(NS);
  const lcSlug = String(tutorialSlug || '').trim().toLowerCase();

  let rows = null;
  if (preferStaged) {
    const [staged, stageMeta] = await Promise.all([
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE),
      loadStageMeta(db, lcSlug),
    ]);
    const hasStagedSet =
      staged.length > 0 ||
      Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.VALIDATION_RULE]);
    if (hasStagedSet) {
      rows = staged
        .filter((it) => it.stepNumber === stepNumber && it.payload)
        .map((it) => it.payload);
    }
  }

  if (rows === null) {
    const tut = await db.run(
      SELECT.one.from(Tutorials).columns('ID').where({ slug: lcSlug }),
    );
    if (!tut) {
      // [#3420] Fall back to staged validation rules so /tutorials-qa/<new-slug>
      // can grade quizzes on brand-new single-repo tutorials before first publish.
      const staged = await loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE);
      if (staged.length === 0) {
        return { ok: false, reason: 'tutorial_not_found' };
      }
      rows = staged
        .filter((it) => it.stepNumber === stepNumber && it.payload)
        .map((it) => it.payload);
    } else {
      rows = await db.run(
        SELECT.from(TutorialValidationRules)
          .columns(
            'questionId',
            'ruleType',
            'questionType',
            'choiceMode',
            'correctAnswer',
            'aiGrading',
          )
          .where({ tutorial_ID: tut.ID, stepNumber }),
      );
    }
  }

  const ruleByQid = new Map();
  for (const r of rows) {
    ruleByQid.set(r.questionId, r);
  }

  const answerEntries = Object.entries(answers || {}).slice(0, MAX_QUESTIONS_PER_CHECK);
  const perQuestion = [];

  for (const [qid, submitted] of answerEntries) {
    const rule = ruleByQid.get(qid);
    if (!rule) {
      perQuestion.push({ id: qid, correct: false });
      continue;
    }
    const correct = evaluateDeterministicRule(rule, submitted);
    perQuestion.push({ id: qid, correct });
  }

  const allCorrect = perQuestion.length > 0 && perQuestion.every((r) => r.correct);
  return {
    ok: true,
    correct: allCorrect,
    perQuestion,
  };
}

async function handleValidateRuleRequest(req, res, { preferStaged = false } = {}) {
  try {
    const { tutorialSlug, stepNumber, answers } = req.body || {};
    if (
      typeof tutorialSlug !== 'string' ||
      !tutorialSlug.trim() ||
      typeof stepNumber !== 'number' ||
      !Number.isInteger(stepNumber) ||
      stepNumber < 1 ||
      !answers ||
      typeof answers !== 'object' ||
      Array.isArray(answers)
    ) {
      return res.status(400).json({ error: 'invalid_body' });
    }

    const keys = Object.keys(answers);
    if (keys.length === 0 || keys.length > MAX_QUESTIONS_PER_CHECK) {
      return res.status(400).json({ error: 'invalid_body' });
    }

    for (const k of keys) {
      const val = answers[k];
      if (typeof val === 'string') {
        if (val.length > MAX_ANSWER_LENGTH) {
          return res.status(400).json({ error: 'too_long' });
        }
      } else if (Array.isArray(val)) {
        if (val.length > 50 || val.some((item) => typeof item !== 'string' || item.length > MAX_ANSWER_LENGTH)) {
          return res.status(400).json({ error: 'invalid_body' });
        }
      } else if (val != null) {
        return res.status(400).json({ error: 'invalid_body' });
      }
    }

    let entities;
    try {
      entities = cds.entities(NS);
    } catch {
      entities = null;
    }
    if (!entities || !entities.TutorialValidationRules) {
      return res.status(503).json({ error: 'entity_not_in_model' });
    }

    const db = cds.db || (await cds.connect.to('db'));
    const result = await checkValidationRulesForStep(db, {
      tutorialSlug,
      stepNumber,
      answers,
      preferStaged,
    });
    if (!result.ok) {
      return res.status(404).json({ error: result.reason });
    }
    return res.status(200).json({
      correct: result.correct,
      perQuestion: result.perQuestion,
    });
  } catch (err) {
    cds.log('validate-rule').error('checkValidationRuleHandler failed', err?.message ?? err);
    return res.status(500).json({ error: 'internal' });
  }
}

/**
 * Express handler for anonymous Production POST /content/validate-rule.
 */
export async function checkValidationRuleHandler(req, res) {
  return handleValidateRuleRequest(req, res, { preferStaged: false });
}

/**
 * [#3483] Author-gated Express handler for POST /author/validate-rule-qa.
 * Prefers `StagedRulesVrAnswers` over live `TutorialValidationRules` so
 * `/tutorials-qa/<slug>` grades PR draft answers without affecting Production.
 */
export async function checkValidationRuleQaHandler(req, res) {
  const user = cds.context?.user || req.user;
  if (!user || !user.id || user.id === 'anonymous') {
    return res.status(401).json({ error: 'unauthenticated' });
  }
  if (!user.is?.('Tutorial.Author') && !user.is?.('Admin')) {
    return res.status(403).json({ error: 'forbidden' });
  }
  return handleValidateRuleRequest(req, res, { preferStaged: true });
}
