// srv/lib/rules-vr-serializer.js
//
// Bidirectional sanitizer and hydrator for single-repo `rules.vr` files (#1729).
//
// 1. `sanitizeRulesVr(rawContent)`:
//    Replaces secret answers in a `rules.vr` string so the file can be safely
//    committed to a public repository:
//      - For MCQ (`single-choice` / `multiple-choice`): converts `[x]` / `[X]`
//        markers to `[ ]` and prepends `@stored-in-ims` inside `###Match` so
//        the parser knows an answer exists in HANA.
//      - For text/regex/ai-judged (`[VALIDATE_N]`): replaces the `###Match`
//        body with `@stored-in-ims`.
//      - For `[CODECHECK_N]`: strips `###ReferenceSolution` from the public file.
//    Also returns the extracted answers (`validationRules` and `validateAnswerSpecs`)
//    so the PR bot or SAGE can push them to HANA before committing the sanitized file.
//
// 2. `hydrateRulesVr(sanitizedContent, storedRules)`:
//    Reconstructs the author-editable `rules.vr` with `[x]` and `###Match`
//    values restored from `TutorialValidationRules` / `ValidateAnswerSpecs` in HANA.

export const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

const VALIDATE_MARKER = /^\[VALIDATE_(\d+)\]\s*$/;
const VALIDATE_END_MARKER = /^\[VALIDATE_END_\d+\]\s*$/;
const ANY_TOP_MARKER = /^\[(VALIDATE_\d+|VALIDATE_END_\d+|AUTOAUTHOR_[^\]]+|GRADING_CONTEXT|CODECHECK_\d+|ASSERT_\d+|CHALLENGE_[^\]]+)\]\s*$/;
const REGEX_RULE_TYPES = new Set(['regex', 'regex-begins-with']);

/**
 * Sanitize a single `[VALIDATE_N]` block's lines and extract its answer metadata.
 */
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
      // Text / regex / ai-judged block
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

function replaceMatchSection(rawBlock, newMatchBody) {
  return rawBlock.replace(
    /(###Match\s*\n)([\s\S]*?)(?=\n###|$)/,
    `$1${newMatchBody}`,
  );
}

/**
 * Walk a `rules.vr` file in either 'sanitize' or 'hydrate' mode.
 */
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
        // Closing `[VALIDATE_N]` marker for the current block
        flushValidate();
        outLines.push(line);
      } else {
        // Consecutive `[VALIDATE_M]` start marker without closing tag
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

/**
 * Sanitize a `rules.vr` string for public Git storage and extract its answers.
 *
 * @param {string} rawRulesVr
 * @returns {{ sanitizedContent: string, validationRules: Array<object>, validateAnswerSpecs: Array<object>, hadCleartextAnswers: boolean }}
 */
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

/**
 * Hydrate a sanitized `rules.vr` string with stored answers from HANA.
 *
 * @param {string} sanitizedRulesVr
 * @param {Map<string, string>} storedAnswerByStepAndId - Map keyed by `${stepNumber}:${questionId}`
 * @returns {string}
 */
export function hydrateRulesVr(sanitizedRulesVr, storedAnswerByStepAndId) {
  return transformRulesVr(sanitizedRulesVr, 'hydrate', storedAnswerByStepAndId).content;
}

/**
 * Synthesize a complete hydrated `rules.vr` string from stored
 * `TutorialValidationRules` + `ValidateAnswerSpecs` + `TutorialGradingContext`
 * rows when no `rules.vr` template string is passed by the caller (#1729).
 *
 * @param {object} params
 * @param {Array<object>} [params.validationRules]
 * @param {Array<object>} [params.validateAnswerSpecs]
 * @param {string|null}   [params.gradingContext]
 * @returns {string}
 */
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
    const ruleType = r.ruleType || (r.questionType === 'MCQ' ? (r.choiceMode === 'multiple' ? 'multiple-choice' : 'single-choice') : 'exact-match');
    const isMcq = r.questionType === 'MCQ' || ruleType === 'single-choice' || ruleType === 'multiple-choice';

    const lines = [
      `[VALIDATE_${r.stepNumber}]`,
      '###Rule',
      ruleType,
    ];
    if (r.aiGrading && !REGEX_RULE_TYPES.has(ruleType.toLowerCase())) {
      lines.push('###Grading', 'ai-judged');
    }
    lines.push('###Question', (r.questionText || '').trim(), '###Match');

    if (isMcq) {
      let opts = [];
      try {
        opts = typeof r.options === 'string' ? JSON.parse(r.options) : (Array.isArray(r.options) ? r.options : []);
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
