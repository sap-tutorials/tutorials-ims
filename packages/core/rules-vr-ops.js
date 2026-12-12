// packages/core/rules-vr-ops.js
//
// Core serializer, hydrator, and HANA persistence helpers for single-repo
// `rules.vr` files (#1729). Shared by BOTH `srv/author-service.js` and the
// isolated `srv-sage/author-sage-service.js` (via `@tutorials/core` /
// `core.bundle.mjs`).

import cds from '@sap/cds';

export const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

const NS = 'com.sap.developers.ims';
const VALIDATE_MARKER = /^\[VALIDATE_(\d+)\]\s*$/;
const VALIDATE_END_MARKER = /^\[VALIDATE_END_\d+\]\s*$/;
const ANY_TOP_MARKER = /^\[(VALIDATE_\d+|VALIDATE_END_\d+|AUTOAUTHOR_[^\]]+|GRADING_CONTEXT|CODECHECK_\d+|ASSERT_\d+|CHALLENGE_[^\]]+)\]\s*$/;
const REGEX_RULE_TYPES = new Set(['regex', 'regex-begins-with']);

function replaceMatchSection(rawBlock, newMatchBody) {
  return rawBlock.replace(
    /(###Match\s*\n)([\s\S]*?)(?=\n###|$)/,
    `$1${newMatchBody}`,
  );
}

function processValidateBlock(lines, stepNumber, ordinal, mode, storedAnswerMap) {
  const raw = lines.join('\n');
  const ruleMatch = raw.match(/###Rule\s*\n([\s\S]*?)(?=###|$)/);
  const questionMatch = raw.match(/###Question\s*\n([\s\S]*?)(?=###|$)/);
  const matchSection = raw.match(/###Match\s*\n([\s\S]*?)(?=###|$)/);
  const gradingMatch = raw.match(/###Grading\s*\n([\s\S]*?)(?=###|$)/);

  if (!questionMatch || !matchSection) {
    return { lines, extractedRule: null, extractedAiSpec: null };
  }

  const questionId = ordinal === 0 ? `validate-${stepNumber}` : `validate-${stepNumber}-${ordinal}`;
  const ruleType = (ruleMatch?.[1] ?? '').trim().toLowerCase();
  const questionText = questionMatch[1].trim();
  const matchContent = (matchSection?.[1] ?? '').trim();
  const gradingValue = gradingMatch?.[1]?.trim().toLowerCase();
  const aiGrading = gradingValue === 'ai-judged' || REGEX_RULE_TYPES.has(ruleType);
  const isMcq = ruleType === 'single-choice' || ruleType === 'multiple-choice';
  const choiceMode = isMcq ? (ruleType === 'multiple-choice' ? 'multiple' : 'single') : null;
  const key = `${stepNumber}:${questionId}`;

  if (mode === 'sanitize') {
    if (isMcq) {
      const options = [];
      const correctAnswers = [];
      const sanitizedMatchLines = [STORED_IN_IMS_SENTINEL];

      for (const l of matchContent.split('\n')) {
        const trimmed = l.trim();
        if (!trimmed || trimmed === STORED_IN_IMS_SENTINEL) continue;
        const correctMatch = trimmed.match(/^\[\s*x\s*\]\s*(.+)$/i);
        if (correctMatch) {
          const opt = correctMatch[1].trim();
          options.push(opt);
          correctAnswers.push(opt);
          sanitizedMatchLines.push(`[ ] ${opt}`);
          continue;
        }
        const incorrectMatch = trimmed.match(/^\[\s*\]\s*(.+)$/);
        if (incorrectMatch) {
          const opt = incorrectMatch[1].trim();
          options.push(opt);
          sanitizedMatchLines.push(`[ ] ${opt}`);
        }
      }

      const hasNewAnswer = correctAnswers.length > 0;
      const answerStr = hasNewAnswer ? correctAnswers.join('\n') : STORED_IN_IMS_SENTINEL;
      const rewritten = replaceMatchSection(raw, sanitizedMatchLines.join('\n'));

      return {
        lines: rewritten.split('\n'),
        extractedRule: {
          stepNumber,
          questionId,
          questionText,
          ruleType,
          questionType: 'MCQ',
          choiceMode,
          options: JSON.stringify(options),
          correctAnswer: aiGrading ? null : answerStr,
          aiGrading,
        },
        extractedAiSpec: aiGrading && hasNewAnswer
          ? {
              stepNumber,
              questionId,
              questionText,
              correctAnswer: answerStr,
              ruleType,
              aiGrading: true,
            }
          : null,
      };
    } else {
      const hasNewAnswer = matchContent.length > 0 && matchContent !== STORED_IN_IMS_SENTINEL;
      const answerStr = hasNewAnswer ? matchContent : STORED_IN_IMS_SENTINEL;
      const rewritten = replaceMatchSection(raw, STORED_IN_IMS_SENTINEL);

      return {
        lines: rewritten.split('\n'),
        extractedRule: {
          stepNumber,
          questionId,
          questionText,
          ruleType,
          questionType: 'TEXT',
          choiceMode: null,
          options: null,
          correctAnswer: aiGrading ? null : answerStr,
          aiGrading,
        },
        extractedAiSpec: aiGrading
          ? {
              stepNumber,
              questionId,
              questionText,
              correctAnswer: answerStr,
              ruleType,
              aiGrading: true,
            }
          : null,
      };
    }
  }

  // mode === 'hydrate'
  const storedAnswer = storedAnswerMap?.get(key);
  if (storedAnswer == null || storedAnswer === STORED_IN_IMS_SENTINEL) {
    return { lines, extractedRule: null, extractedAiSpec: null };
  }

  if (isMcq) {
    const correctSet = new Set(
      String(storedAnswer)
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const hydratedMatchLines = [];
    for (const l of matchContent.split('\n')) {
      const trimmed = l.trim();
      if (!trimmed || trimmed === STORED_IN_IMS_SENTINEL) continue;
      const optMatch = trimmed.match(/^\[\s*[x ]?\s*\]\s*(.+)$/i);
      if (optMatch) {
        const opt = optMatch[1].trim();
        const marker = correctSet.has(opt) ? '[x]' : '[ ]';
        hydratedMatchLines.push(`${marker} ${opt}`);
      } else {
        hydratedMatchLines.push(l);
      }
    }
    const rewritten = replaceMatchSection(raw, hydratedMatchLines.join('\n'));
    return { lines: rewritten.split('\n'), extractedRule: null, extractedAiSpec: null };
  } else {
    const rewritten = replaceMatchSection(raw, String(storedAnswer));
    return { lines: rewritten.split('\n'), extractedRule: null, extractedAiSpec: null };
  }
}

function transformRulesVr(content, mode, storedAnswerMap = null) {
  const inputLines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  const outLines = [];
  const extractedRules = [];
  const extractedAiSpecs = [];
  const ordinalByStep = new Map();

  let currentValidateStep = null;
  let blockLines = [];

  const flushValidate = () => {
    if (currentValidateStep === null) return;
    const ord = ordinalByStep.get(currentValidateStep) ?? 0;
    ordinalByStep.set(currentValidateStep, ord + 1);
    const res = processValidateBlock(
      blockLines,
      currentValidateStep,
      ord,
      mode,
      storedAnswerMap,
    );
    outLines.push(...res.lines);
    if (res.extractedRule) extractedRules.push(res.extractedRule);
    if (res.extractedAiSpec) extractedAiSpecs.push(res.extractedAiSpec);
    currentValidateStep = null;
    blockLines = [];
  };

  for (const line of inputLines) {
    const vMatch = line.match(VALIDATE_MARKER);
    if (vMatch) {
      const stepNum = parseInt(vMatch[1], 10);
      if (currentValidateStep === null) {
        currentValidateStep = stepNum;
        blockLines = [];
        outLines.push(line);
      } else if (currentValidateStep === stepNum && blockLines.some((l) => l.trim().startsWith('###'))) {
        flushValidate();
        outLines.push(line);
      } else {
        flushValidate();
        currentValidateStep = stepNum;
        blockLines = [];
        outLines.push(line);
      }
      continue;
    }

    if (VALIDATE_END_MARKER.test(line)) {
      flushValidate();
      outLines.push(line);
      continue;
    }

    if (ANY_TOP_MARKER.test(line)) {
      flushValidate();
      outLines.push(line);
      continue;
    }

    if (currentValidateStep !== null) {
      blockLines.push(line);
    } else {
      outLines.push(line);
    }
  }

  flushValidate();

  return {
    content: outLines.join('\n'),
    validationRules: extractedRules,
    validateAnswerSpecs: extractedAiSpecs,
  };
}

export function sanitizeRulesVr(rawRulesVr) {
  const { content: sanitizedContent, validationRules, validateAnswerSpecs } =
    transformRulesVr(rawRulesVr, 'sanitize');
  const hadCleartextAnswers =
    validationRules.some(
      (r) => r.correctAnswer && r.correctAnswer !== STORED_IN_IMS_SENTINEL,
    ) ||
    validateAnswerSpecs.some(
      (s) => s.correctAnswer && s.correctAnswer !== STORED_IN_IMS_SENTINEL,
    );
  return {
    sanitizedContent,
    validationRules,
    validateAnswerSpecs,
    hadCleartextAnswers,
  };
}

export function hydrateRulesVr(sanitizedRulesVr, storedAnswerByStepAndId) {
  return transformRulesVr(sanitizedRulesVr, 'hydrate', storedAnswerByStepAndId).content;
}

export function synthesizeRulesVrFromStored({
  validationRules = [],
  validateAnswerSpecs = [],
  gradingContext = null,
} = {}) {
  const aiAnswerByKey = new Map();
  for (const s of validateAnswerSpecs || []) {
    if (s.correctAnswer != null) {
      aiAnswerByKey.set(`${s.stepNumber}:${s.questionId}`, s.correctAnswer);
    }
  }

  const sortedRules = [...(validationRules || [])].sort(
    (a, b) => (a.stepNumber - b.stepNumber) || String(a.questionId).localeCompare(String(b.questionId)),
  );

  const blocks = [];
  if (typeof gradingContext === 'string' && gradingContext.trim()) {
    blocks.push(`[GRADING_CONTEXT]\n${gradingContext.trim()}`);
  }

  for (const r of sortedRules) {
    const key = `${r.stepNumber}:${r.questionId}`;
    const answer = r.aiGrading
      ? (aiAnswerByKey.get(key) ?? r.correctAnswer ?? '')
      : (r.correctAnswer ?? '');
    const ruleType =
      r.ruleType ||
      (r.questionType === 'MCQ'
        ? r.choiceMode === 'multiple'
          ? 'multiple-choice'
          : 'single-choice'
        : 'exact-match');
    const isMcq =
      r.questionType === 'MCQ' || ruleType === 'single-choice' || ruleType === 'multiple-choice';

    const lines = [`[VALIDATE_${r.stepNumber}]`, '###Rule', ruleType];
    if (r.aiGrading && !REGEX_RULE_TYPES.has(ruleType.toLowerCase())) {
      lines.push('###Grading', 'ai-judged');
    }
    lines.push('###Question', (r.questionText || '').trim(), '###Match');

    if (isMcq) {
      let opts = [];
      try {
        opts =
          typeof r.options === 'string'
            ? JSON.parse(r.options)
            : Array.isArray(r.options)
              ? r.options
              : [];
      } catch {
        opts = [];
      }
      const correctSet = new Set(
        String(answer)
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      for (const opt of opts) {
        const trimmedOpt = String(opt).trim();
        const marker = correctSet.has(trimmedOpt) ? '[x]' : '[ ]';
        lines.push(`${marker} ${trimmedOpt}`);
      }
    } else {
      lines.push(String(answer).trim());
    }

    lines.push(`[VALIDATE_${r.stepNumber}]`);
    blocks.push(lines.join('\n'));
  }

  return blocks.length > 0 ? blocks.join('\n\n') + '\n' : '';
}

/**
 * Shared DB-backed handler logic for `hydrateRulesVr(slug, rulesVrContent)`
 * used by both AuthorService and AuthorSageService.
 */
export async function executeHydrateRulesVr({ slug, rulesVrContent }) {
  const lcSlug = String(slug || '').trim().toLowerCase();
  const {
    Tutorials,
    TutorialValidationRules,
    ValidateAnswerSpecs,
    TutorialGradingContext,
  } = cds.entities(NS);
  const { SELECT } = cds.ql;

  const tut = await SELECT.one.from(Tutorials).columns('ID').where({ slug: lcSlug });
  if (!tut) {
    const err = new Error(`Tutorial '${lcSlug}' not found`);
    err.code = 404;
    throw err;
  }

  const [vrRows, aiRows, gcRow] = await Promise.all([
    SELECT.from(TutorialValidationRules)
      .columns(
        'stepNumber',
        'questionId',
        'questionText',
        'ruleType',
        'questionType',
        'choiceMode',
        'options',
        'correctAnswer',
        'aiGrading',
      )
      .where({ tutorial_ID: tut.ID }),
    SELECT.from(ValidateAnswerSpecs)
      .columns('stepNumber', 'questionId', 'correctAnswer')
      .where({ tutorial_ID: tut.ID }),
    TutorialGradingContext
      ? SELECT.one.from(TutorialGradingContext).columns('context').where({ tutorial_ID: tut.ID })
      : Promise.resolve(null),
  ]);

  const answerMap = new Map();
  for (const r of vrRows) {
    if (r.correctAnswer != null && r.correctAnswer !== STORED_IN_IMS_SENTINEL) {
      answerMap.set(`${r.stepNumber}:${r.questionId}`, r.correctAnswer);
    }
  }
  for (const s of aiRows) {
    if (s.correctAnswer != null && s.correctAnswer !== STORED_IN_IMS_SENTINEL) {
      answerMap.set(`${s.stepNumber}:${s.questionId}`, s.correctAnswer);
    }
  }

  const hydratedContent =
    typeof rulesVrContent === 'string' && rulesVrContent.trim().length > 0
      ? hydrateRulesVr(rulesVrContent, answerMap)
      : synthesizeRulesVrFromStored({
          validationRules: vrRows,
          validateAnswerSpecs: aiRows,
          gradingContext: gcRow?.context ?? null,
        });

  return {
    hydratedContent,
    foundRules: answerMap.size,
  };
}

/**
 * Shared DB-backed handler logic for `saveRulesVrAnswers(slug, rulesVrContent)`
 * used by both AuthorService and AuthorSageService.
 */
export async function executeSaveRulesVrAnswers({ slug, rulesVrContent }) {
  const lcSlug = String(slug || '').trim().toLowerCase();
  const { Tutorials, TutorialValidationRules, ValidateAnswerSpecs } = cds.entities(NS);
  const { SELECT, INSERT, DELETE } = cds.ql;

  const tut = await SELECT.one.from(Tutorials).columns('ID').where({ slug: lcSlug });
  if (!tut) {
    const err = new Error(`Tutorial '${lcSlug}' not found`);
    err.code = 404;
    throw err;
  }

  const {
    sanitizedContent,
    validationRules,
    validateAnswerSpecs,
    hadCleartextAnswers,
  } = sanitizeRulesVr(rulesVrContent);

  // Preserve existing @stored-in-ims answers in TutorialValidationRules
  const existingVrByKey = new Map();
  if (validationRules.some((r) => r.correctAnswer === STORED_IN_IMS_SENTINEL)) {
    const existingVr = await SELECT.from(TutorialValidationRules)
      .columns('stepNumber', 'questionId', 'correctAnswer')
      .where({ tutorial_ID: tut.ID });
    for (const row of existingVr) {
      if (row.correctAnswer != null) {
        existingVrByKey.set(`${row.stepNumber}:${row.questionId}`, row.correctAnswer);
      }
    }
  }

  // Preserve existing @stored-in-ims answers in ValidateAnswerSpecs
  const existingAiByKey = new Map();
  if (validateAnswerSpecs.some((s) => s.correctAnswer === STORED_IN_IMS_SENTINEL)) {
    const existingAi = await SELECT.from(ValidateAnswerSpecs)
      .columns('stepNumber', 'questionId', 'correctAnswer')
      .where({ tutorial_ID: tut.ID });
    for (const row of existingAi) {
      if (row.correctAnswer != null) {
        existingAiByKey.set(`${row.stepNumber}:${row.questionId}`, row.correctAnswer);
      }
    }
  }

  const vrEntries = validationRules.map((r) => {
    const qid = String(r.questionId).slice(0, 100);
    const key = `${r.stepNumber}:${qid}`;
    let correctAnswer = r.correctAnswer ?? null;
    if (correctAnswer === STORED_IN_IMS_SENTINEL) {
      correctAnswer = existingVrByKey.get(key) ?? null;
    }
    return {
      tutorial_ID: tut.ID,
      stepNumber: r.stepNumber,
      questionId: qid,
      questionText: (r.questionText || '').slice(0, 2000),
      ruleType: (r.ruleType || '').slice(0, 50),
      questionType: (r.questionType || '').slice(0, 20),
      choiceMode: r.choiceMode || null,
      options: r.options || null,
      correctAnswer,
      aiGrading: Boolean(r.aiGrading),
    };
  });

  const db = cds.db || (await cds.connect.to('db'));
  await db.run(DELETE.from(TutorialValidationRules).where({ tutorial_ID: tut.ID }));
  if (vrEntries.length > 0) {
    await db.run(INSERT.into(TutorialValidationRules).entries(vrEntries));
  }
  if (validateAnswerSpecs.length > 0) {
    await db.run(DELETE.from(ValidateAnswerSpecs).where({ tutorial_ID: tut.ID }));
    await db.run(
      INSERT.into(ValidateAnswerSpecs).entries(
        validateAnswerSpecs.map((s) => ({
          tutorial_ID: tut.ID,
          stepNumber: s.stepNumber,
          questionId: s.questionId,
          questionText: s.questionText,
          correctAnswer:
            s.correctAnswer === STORED_IN_IMS_SENTINEL
              ? (existingAiByKey.get(`${s.stepNumber}:${s.questionId}`) ?? s.correctAnswer)
              : s.correctAnswer,
          ruleType: s.ruleType,
          aiGrading: Boolean(s.aiGrading),
          videoContext: null,
        })),
      ),
    );
  }

  return {
    sanitizedContent,
    savedValidationRules: validationRules.length,
    savedAiSpecs: validateAnswerSpecs.length,
    hadCleartextAnswers,
  };
}
