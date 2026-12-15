// packages/core/rules-vr-ops.js
//
// Core serializer, hydrator, and HANA persistence helpers for single-repo
// `rules.vr` files (#1729). Shared by BOTH `srv/author-service.js` and the
// isolated `srv-sage/author-sage-service.js` (via `@tutorials/core` /
// `core.bundle.mjs`).

import { createHash } from 'node:crypto';
import cds from '@sap/cds';
import {
  STAGED_ARTIFACT_KINDS,
  loadStagedItems,
  replaceStagedItems,
} from './staged-rules-vr-answers.js';

export const STORED_IN_IMS_SENTINEL = '@stored-in-ims';

function normalizeTextForFingerprint(s) {
  return String(s ?? '').slice(0, 2000).trim().replace(/\s+/g, ' ');
}

function normalizeOptionsForFingerprint(options) {
  if (!options) return [];
  let parsed = options;
  if (typeof options === 'string') {
    const trimmed = options.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [normalizeTextForFingerprint(trimmed)];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((o) => normalizeTextForFingerprint(o));
}

/**
 * [#3422] Canonical content fingerprint over normalized `(ruleType, questionText, options)`.
 * Computed identically from incoming rules/specs and stored DB rows (`TutorialValidationRules`
 * or `ValidateAnswerSpecs`) with zero schema backfill required.
 */
export function computeQuestionFingerprint({ ruleType, questionText, options } = {}) {
  const canonical = [
    normalizeTextForFingerprint(ruleType).toLowerCase(),
    normalizeTextForFingerprint(questionText),
    normalizeOptionsForFingerprint(options),
  ];
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function isSentinelValue(val) {
  return typeof val === 'string' && val.trim() === STORED_IN_IMS_SENTINEL;
}

/**
 * [#3422] Verify `@stored-in-ims` sentinels against stored rows by content fingerprint,
 * and detect `[VALIDATE_N]` step-number or question-order changes.
 *
 * @param {Array} incomingItems - Incoming rules or AI specs (`{ stepNumber, questionId, ruleType, questionText, options?, correctAnswer }`)
 * @param {Array} storedRows - Existing stored rows (`{ stepNumber, questionId, ruleType, questionText, options?, correctAnswer }`)
 * @returns {{
 *   ok: boolean,
 *   resolvedAnswerByKey: Map<string, string>,
 *   mismatches: Array<object>,
 *   orderChanged: boolean,
 *   orderChangeSummary: string | null,
 * }}
 */
export function verifyAndResolveSentinelAnswers(
  incomingItems = [],
  storedRows = [],
  fallbackRows = [],
) {
  const storedByKey = new Map();
  const storedKeysByFingerprint = new Map();
  const storedOrderedKeys = [];

  const fallbackByKey = new Map();
  for (const row of fallbackRows || []) {
    const qid = String(row.questionId ?? '').slice(0, 100);
    const key = `${row.stepNumber}:${qid}`;
    if (row.correctAnswer == null || isSentinelValue(row.correctAnswer)) continue;
    fallbackByKey.set(key, { row, fingerprint: computeQuestionFingerprint(row) });
  }

  const sortedStored = [...(storedRows || [])].sort(
    (a, b) =>
      (a.stepNumber ?? 0) - (b.stepNumber ?? 0) ||
      String(a.questionId ?? '').localeCompare(String(b.questionId ?? '')),
  );

  for (const row of sortedStored) {
    const qid = String(row.questionId ?? '').slice(0, 100);
    const key = `${row.stepNumber}:${qid}`;
    storedOrderedKeys.push(key);
    if (row.correctAnswer == null || isSentinelValue(row.correctAnswer)) continue;
    const fp = computeQuestionFingerprint(row);
    storedByKey.set(key, { row, fingerprint: fp });
    if (!storedKeysByFingerprint.has(fp)) storedKeysByFingerprint.set(fp, []);
    storedKeysByFingerprint.get(fp).push(key);
  }

  const sortedIncoming = [...(incomingItems || [])].sort(
    (a, b) =>
      (a.stepNumber ?? 0) - (b.stepNumber ?? 0) ||
      String(a.questionId ?? '').localeCompare(String(b.questionId ?? '')),
  );
  const incomingOrderedKeys = sortedIncoming.map(
    (it) => `${it.stepNumber}:${String(it.questionId ?? '').slice(0, 100)}`,
  );

  const movedDescriptions = [];
  for (const it of sortedIncoming) {
    const qid = String(it.questionId ?? '').slice(0, 100);
    const key = `${it.stepNumber}:${qid}`;
    const fp = computeQuestionFingerprint(it);
    const priorKeys = storedKeysByFingerprint.get(fp) || [];
    if (priorKeys.length > 0 && !priorKeys.includes(key)) {
      movedDescriptions.push(`${priorKeys[0]} -> ${key}`);
    }
  }

  const keysChanged =
    storedOrderedKeys.length > 0 &&
    storedOrderedKeys.join(',') !== incomingOrderedKeys.join(',');
  const orderChanged = movedDescriptions.length > 0 || keysChanged;
  const orderChangeSummary = orderChanged
    ? movedDescriptions.length > 0
      ? `Moved question position(s): ${movedDescriptions.join(', ')}`
      : `Stored question keys [${storedOrderedKeys.join(', ')}] changed to [${incomingOrderedKeys.join(', ')}]`
    : null;

  const resolvedAnswerByKey = new Map();
  const mismatches = [];

  for (const it of incomingItems || []) {
    if (!isSentinelValue(it?.correctAnswer)) continue;
    const qid = String(it.questionId ?? '').slice(0, 100);
    const key = `${it.stepNumber}:${qid}`;
    const incomingFp = computeQuestionFingerprint(it);
    const stored = storedByKey.get(key);
    const movedFrom = (storedKeysByFingerprint.get(incomingFp) || []).find((k) => k !== key) ?? null;

    if (stored && stored.fingerprint === incomingFp) {
      resolvedAnswerByKey.set(key, stored.row.correctAnswer);
      continue;
    }

    // [#3483] If a staged draft modified wording/options and the author later reverted
    // `rules.vr` back to the exact live Production question wording, fall back to the
    // live row whose normalized fingerprint matches verbatim.
    const fb = fallbackByKey.get(key);
    if (fb && fb.fingerprint === incomingFp) {
      resolvedAnswerByKey.set(key, fb.row.correctAnswer);
      continue;
    }

    if (!stored) {
      mismatches.push({
        stepNumber: it.stepNumber,
        questionId: qid,
        reason: movedFrom ? 'step_or_order_changed' : 'missing_stored_answer',
        movedFrom,
        detail: movedFrom
          ? `Question '${qid}' (step ${it.stepNumber}) moved from '${movedFrom}' while still using @stored-in-ims. Re-mark [x] or provide the cleartext ###Match answer (or save via SAGE) to bind the answer to its new step/position.`
          : `No stored answer found in HANA for '${qid}' (step ${it.stepNumber}). Mark [x] or provide the cleartext ###Match answer.`,
      });
      continue;
    }

    mismatches.push({
      stepNumber: it.stepNumber,
      questionId: qid,
      reason: movedFrom ? 'reordered_question' : 'question_or_options_changed',
      movedFrom,
      detail: movedFrom
        ? `Question '${qid}' (step ${it.stepNumber}) was reordered from '${movedFrom}' while still using @stored-in-ims. Re-mark [x] or provide the cleartext ###Match answer (or save via SAGE) for all moved questions.`
        : `Question text or options changed for '${qid}' (step ${it.stepNumber}) while ###Match still uses @stored-in-ims. Re-mark [x] or provide the cleartext ###Match answer (or edit via SAGE) so the stored answer cannot mismatch.`,
    });
  }

  return {
    ok: mismatches.length === 0,
    resolvedAnswerByKey,
    mismatches,
    orderChanged,
    orderChangeSummary,
  };
}

const NS = 'com.sap.developers.ims';
const VALIDATE_MARKER = /^\[VALIDATE_(\d+)\]\s*$/;
const VALIDATE_END_MARKER = /^\[VALIDATE_END_\d+\]\s*$/;
const CODECHECK_MARKER = /^\[CODECHECK_(\d+)\]\s*$/;
const CODECHECK_END_MARKER = /^\[CODECHECK_END_\d+\]\s*$/;
const ANY_TOP_MARKER = /^\[(VALIDATE_\d+|VALIDATE_END_\d+|AUTOAUTHOR_[^\]]+|GRADING_CONTEXT|CODECHECK_\d+|CODECHECK_END_\d+|ASSERT_\d+|CHALLENGE_[^\]]+)\]\s*$/;
const REGEX_RULE_TYPES = new Set(['regex', 'regex-begins-with']);
const MAX_CODECHECK_FILES = 5;

function replaceMatchSection(rawBlock, newMatchBody) {
  return rawBlock.replace(
    /(###Match\s*\n)([\s\S]*?)(?=\n###|$)/,
    `$1${newMatchBody}`,
  );
}

function replaceReferenceSolutionSection(rawBlock, newRefBody) {
  return rawBlock.replace(
    /(###ReferenceSolution[^\n]*\n)([\s\S]*?)(?=\n###|$)/,
    (_, header, existingBody) => {
      const trailingNewline = existingBody.endsWith('\n') ? '\n' : '';
      return `${header}${newRefBody}${trailingNewline}`;
    },
  );
}

function extractSection(raw, name) {
  const re = new RegExp(`###${name}[^\\n]*\\n([\\s\\S]*?)(?=\\n###|$)`);
  const m = raw.match(re);
  return m ? m[1].trim() : '';
}

function normalizeRelativeCodeCheckPath(rawPath) {
  const normalized = String(rawPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    return null;
  }
  return normalized;
}

function parseCodeCheckFilesSection(rawFiles) {
  if (!rawFiles) return undefined;
  const seen = new Set();
  const out = [];
  for (const line of rawFiles.split('\n')) {
    const cleaned = line.replace(/^[-*]\s*/, '').trim();
    if (!cleaned) continue;
    let isOptional = false;
    let pathPart = cleaned;
    const optMatch = cleaned.match(/^(.*?)\s*\(\s*(optional|required)\s*\)\s*$/i);
    if (optMatch) {
      pathPart = optMatch[1].trim();
      isOptional = optMatch[2].toLowerCase() === 'optional';
    } else if (cleaned.endsWith('?')) {
      pathPart = cleaned.slice(0, -1).trim();
      isOptional = true;
    }
    const safePath = normalizeRelativeCodeCheckPath(pathPart);
    if (!safePath) continue;
    const lowerKey = safePath.toLowerCase();
    if (seen.has(lowerKey)) continue;
    seen.add(lowerKey);
    out.push({ path: safePath, required: !isOptional });
    if (out.length >= MAX_CODECHECK_FILES) break;
  }
  return out.length > 0 ? out : undefined;
}

function parseCodeCheckAllowUpload(raw, hasFiles) {
  if (hasFiles) return true;
  const allowSection = extractSection(raw, 'AllowFileUpload') || extractSection(raw, 'FileUpload');
  if (!allowSection) return false;
  const normalized = allowSection.trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === '1' || normalized === 'enabled';
}

function processCodeCheckBlock(lines, stepNumber, mode, storedAnswerMap, storedCodeCheckByStep) {
  const raw = lines.join('\n');
  const goal = extractSection(raw, 'Goal');
  if (!goal) {
    return { lines, extractedCodeCheckSpec: null };
  }

  const language = extractSection(raw, 'Language') || null;
  const hintsRaw = extractSection(raw, 'Hints');
  const hints = hintsRaw
    ? hintsRaw
        .split('\n')
        .map((l) => l.replace(/^[-*]\s*/, '').trim())
        .filter(Boolean)
    : null;
  const files = parseCodeCheckFilesSection(extractSection(raw, 'Files')) ?? null;
  const allowFileUpload = parseCodeCheckAllowUpload(raw, Boolean(files && files.length > 0));
  const hasRefSection = /###ReferenceSolution[^\n]*\n/.test(raw);
  const refContent = hasRefSection ? extractSection(raw, 'ReferenceSolution') : '';

  if (mode === 'sanitize') {
    if (!hasRefSection || !refContent) {
      return {
        lines,
        extractedCodeCheckSpec: {
          stepNumber,
          goal,
          language,
          hints: hints && hints.length > 0 ? hints : null,
          allowFileUpload,
          files,
          referenceSolution: null,
        },
      };
    }

    const hasNewRef = refContent !== STORED_IN_IMS_SENTINEL;
    const refOut = hasNewRef ? refContent : STORED_IN_IMS_SENTINEL;
    const rewritten = replaceReferenceSolutionSection(raw, STORED_IN_IMS_SENTINEL);
    return {
      lines: rewritten.split('\n'),
      extractedCodeCheckSpec: {
        stepNumber,
        goal,
        language,
        hints: hints && hints.length > 0 ? hints : null,
        allowFileUpload,
        files,
        referenceSolution: refOut,
      },
    };
  }

  // mode === 'hydrate'
  const storedRef =
    storedCodeCheckByStep?.get(stepNumber) ??
    storedAnswerMap?.get(`codecheck:${stepNumber}`);
  if (!hasRefSection || storedRef == null || storedRef === STORED_IN_IMS_SENTINEL) {
    return { lines, extractedCodeCheckSpec: null };
  }
  const rewritten = replaceReferenceSolutionSection(raw, String(storedRef).trim());
  return { lines: rewritten.split('\n'), extractedCodeCheckSpec: null };
}

function processValidateBlock(lines, stepNumber, ordinal, mode, storedAnswerMap) {
  const raw = lines.join('\n');
  const ruleMatch = raw.match(/###Rule\s*\n([\s\S]*?)(?=\n\s*###|$)/);
  const questionMatch = raw.match(/###Question\s*\n([\s\S]*?)(?=\n\s*###|$)/);
  const matchSection = raw.match(/###Match\s*\n([\s\S]*?)(?=\n\s*###|$)/);
  const gradingMatch = raw.match(/###Grading\s*\n([\s\S]*?)(?=\n\s*###|$)/);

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

function transformRulesVr(content, mode, storedAnswerMap = null, storedCodeCheckByStep = null) {
  const inputLines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  const outLines = [];
  const extractedRules = [];
  const extractedAiSpecs = [];
  const extractedCodeCheckSpecs = [];
  const ordinalByStep = new Map();

  let currentValidateStep = null;
  let currentCodeCheckStep = null;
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

  const flushCodeCheck = () => {
    if (currentCodeCheckStep === null) return;
    const res = processCodeCheckBlock(
      blockLines,
      currentCodeCheckStep,
      mode,
      storedAnswerMap,
      storedCodeCheckByStep,
    );
    outLines.push(...res.lines);
    if (res.extractedCodeCheckSpec) extractedCodeCheckSpecs.push(res.extractedCodeCheckSpec);
    currentCodeCheckStep = null;
    blockLines = [];
  };

  for (const line of inputLines) {
    const vMatch = line.match(VALIDATE_MARKER);
    if (vMatch) {
      const stepNum = parseInt(vMatch[1], 10);
      flushCodeCheck();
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

    const ccMatch = line.match(CODECHECK_MARKER);
    if (ccMatch) {
      const stepNum = parseInt(ccMatch[1], 10);
      flushValidate();
      if (currentCodeCheckStep === null) {
        currentCodeCheckStep = stepNum;
        blockLines = [];
        outLines.push(line);
      } else if (currentCodeCheckStep === stepNum && blockLines.some((l) => l.trim().startsWith('###'))) {
        flushCodeCheck();
        outLines.push(line);
      } else {
        flushCodeCheck();
        currentCodeCheckStep = stepNum;
        blockLines = [];
        outLines.push(line);
      }
      continue;
    }

    if (VALIDATE_END_MARKER.test(line) || CODECHECK_END_MARKER.test(line)) {
      flushValidate();
      flushCodeCheck();
      outLines.push(line);
      continue;
    }

    if (ANY_TOP_MARKER.test(line)) {
      flushValidate();
      flushCodeCheck();
      outLines.push(line);
      continue;
    }

    if (currentValidateStep !== null || currentCodeCheckStep !== null) {
      blockLines.push(line);
    } else {
      outLines.push(line);
    }
  }

  flushValidate();
  flushCodeCheck();

  return {
    content: outLines.join('\n'),
    validationRules: extractedRules,
    validateAnswerSpecs: extractedAiSpecs,
    codeCheckSpecs: extractedCodeCheckSpecs,
  };
}

export function sanitizeRulesVr(rawRulesVr) {
  const {
    content: sanitizedContent,
    validationRules,
    validateAnswerSpecs,
    codeCheckSpecs,
  } = transformRulesVr(rawRulesVr, 'sanitize');
  const hadCleartextAnswers =
    validationRules.some(
      (r) => r.correctAnswer && r.correctAnswer !== STORED_IN_IMS_SENTINEL,
    ) ||
    validateAnswerSpecs.some(
      (s) => s.correctAnswer && s.correctAnswer !== STORED_IN_IMS_SENTINEL,
    ) ||
    codeCheckSpecs.some(
      (c) => c.referenceSolution && c.referenceSolution !== STORED_IN_IMS_SENTINEL,
    );
  return {
    sanitizedContent,
    validationRules,
    validateAnswerSpecs,
    codeCheckSpecs,
    hadCleartextAnswers,
  };
}

export function hydrateRulesVr(
  sanitizedRulesVr,
  storedAnswerByStepAndId,
  storedCodeCheckByStep = null,
) {
  return transformRulesVr(
    sanitizedRulesVr,
    'hydrate',
    storedAnswerByStepAndId,
    storedCodeCheckByStep,
  ).content;
}

export function synthesizeRulesVrFromStored({
  validationRules = [],
  validateAnswerSpecs = [],
  codeCheckSpecs = [],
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

  const sortedCodeChecks = [...(codeCheckSpecs || [])].sort(
    (a, b) => (a.stepNumber ?? 0) - (b.stepNumber ?? 0),
  );
  for (const cc of sortedCodeChecks) {
    const lines = [`[CODECHECK_${cc.stepNumber}]`, '###Goal', String(cc.goal || '').trim()];
    if (cc.language) {
      lines.push('###Language', String(cc.language).trim());
    }
    let filesList = [];
    try {
      filesList =
        typeof cc.files === 'string'
          ? JSON.parse(cc.files)
          : Array.isArray(cc.files)
            ? cc.files
            : [];
    } catch {
      filesList = [];
    }
    if (cc.allowFileUpload && filesList.length === 0) {
      lines.push('###AllowFileUpload', 'true');
    }
    if (filesList.length > 0) {
      lines.push('###Files');
      for (const f of filesList) {
        if (!f?.path) continue;
        lines.push(`- ${f.path}${f.required === false ? ' (optional)' : ''}`);
      }
    }
    let hintsList = [];
    try {
      hintsList =
        typeof cc.hints === 'string'
          ? JSON.parse(cc.hints)
          : Array.isArray(cc.hints)
            ? cc.hints
            : [];
    } catch {
      hintsList = [];
    }
    if (hintsList.length > 0) {
      lines.push('###Hints');
      for (const h of hintsList) {
        lines.push(`- ${String(h).trim()}`);
      }
    }
    if (cc.referenceSolution && cc.referenceSolution !== STORED_IN_IMS_SENTINEL) {
      lines.push('###ReferenceSolution', String(cc.referenceSolution).trim());
    }
    blocks.push(lines.join('\n'));
  }

  return blocks.length > 0 ? blocks.join('\n\n') + '\n' : '';
}

/**
 * Shared DB-backed handler logic for `hydrateRulesVr(slug, rulesVrContent)`
 * used by both AuthorService and AuthorSageService.
 *
 * [#3483] Overlays pending `StagedRulesVrAnswers` rows on top of live
 * Production rows so SAGE always shows the author's latest unsquashed edits
 * while Production grading remains untouched until PR merge + publish.
 */
export async function executeHydrateRulesVr({ slug, rulesVrContent }) {
  const lcSlug = String(slug || '').trim().toLowerCase();
  const {
    Tutorials,
    TutorialValidationRules,
    ValidateAnswerSpecs,
    CodeCheckSpecs,
    TutorialGradingContext,
  } = cds.entities(NS);
  const { SELECT } = cds.ql;
  const db = cds.db || (await cds.connect.to('db'));

  const tut = await SELECT.one.from(Tutorials).columns('ID').where({ slug: lcSlug });
  if (!tut) {
    const err = new Error(`Tutorial '${lcSlug}' not found`);
    err.code = 404;
    throw err;
  }

  const [vrRows, aiRows, ccRows, gcRow, stagedVr, stagedAi, stagedCc, stagedGc] =
    await Promise.all([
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
        .columns('stepNumber', 'questionId', 'questionText', 'correctAnswer', 'ruleType', 'aiGrading')
        .where({ tutorial_ID: tut.ID }),
      CodeCheckSpecs
        ? SELECT.from(CodeCheckSpecs)
            .columns(
              'stepNumber',
              'goal',
              'language',
              'hints',
              'allowFileUpload',
              'files',
              'referenceSolution',
            )
            .where({ tutorial_ID: tut.ID })
        : Promise.resolve([]),
      TutorialGradingContext
        ? SELECT.one.from(TutorialGradingContext).columns('context').where({ tutorial_ID: tut.ID })
        : Promise.resolve(null),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.GRADING_CONTEXT),
    ]);

  const effectiveVrRows =
    stagedVr.length > 0 ? stagedVr.map((it) => it.payload).filter(Boolean) : vrRows;
  const effectiveAiRows =
    stagedAi.length > 0 ? stagedAi.map((it) => it.payload).filter(Boolean) : aiRows;
  const effectiveCcRows = (() => {
    if (stagedCc.length === 0) return ccRows;
    const byStep = new Map();
    for (const c of ccRows) byStep.set(c.stepNumber, c);
    for (const st of stagedCc) {
      if (st.payload) byStep.set(st.payload.stepNumber ?? st.stepNumber, st.payload);
    }
    return [...byStep.values()];
  })();
  const effectiveGc =
    stagedGc.length > 0 ? (stagedGc[0]?.payload?.context ?? null) : (gcRow?.context ?? null);

  // Build answer maps with live rows as baseline and staged rows overlaid on top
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
  for (const st of stagedVr) {
    const r = st.payload;
    if (r && r.correctAnswer != null && r.correctAnswer !== STORED_IN_IMS_SENTINEL) {
      answerMap.set(`${r.stepNumber}:${r.questionId}`, r.correctAnswer);
    }
  }
  for (const st of stagedAi) {
    const s = st.payload;
    if (s && s.correctAnswer != null && s.correctAnswer !== STORED_IN_IMS_SENTINEL) {
      answerMap.set(`${s.stepNumber}:${s.questionId}`, s.correctAnswer);
    }
  }

  const codeCheckMap = new Map();
  for (const cc of ccRows) {
    if (cc.referenceSolution != null && cc.referenceSolution !== STORED_IN_IMS_SENTINEL) {
      codeCheckMap.set(cc.stepNumber, cc.referenceSolution);
    }
  }
  for (const st of stagedCc) {
    const cc = st.payload;
    if (cc && cc.referenceSolution != null && cc.referenceSolution !== STORED_IN_IMS_SENTINEL) {
      codeCheckMap.set(cc.stepNumber ?? st.stepNumber, cc.referenceSolution);
    }
  }

  const hydratedContent =
    typeof rulesVrContent === 'string' && rulesVrContent.trim().length > 0
      ? hydrateRulesVr(rulesVrContent, answerMap, codeCheckMap)
      : synthesizeRulesVrFromStored({
          validationRules: effectiveVrRows,
          validateAnswerSpecs: effectiveAiRows,
          codeCheckSpecs: effectiveCcRows,
          gradingContext: effectiveGc,
        });

  return {
    hydratedContent,
    foundRules: answerMap.size + codeCheckMap.size,
  };
}

/**
 * Shared DB-backed handler logic for `saveRulesVrAnswers(slug, rulesVrContent)`
 * used by both AuthorService and AuthorSageService.
 *
 * [#3483] Writes exclusively to `StagedRulesVrAnswers` so SAGE Studio saves,
 * manual editor syncs, and QA PR commits NEVER mutate live Production grading
 * tables (`TutorialValidationRules`, `ValidateAnswerSpecs`, `CodeCheckSpecs`).
 * Staged answers are promoted into live tables only on Production content publish
 * after the PR merges to `main`.
 */
export async function executeSaveRulesVrAnswers({ slug, rulesVrContent }) {
  const lcSlug = String(slug || '').trim().toLowerCase();
  const { Tutorials, TutorialValidationRules, ValidateAnswerSpecs, CodeCheckSpecs } =
    cds.entities(NS);
  const { SELECT } = cds.ql;
  const db = cds.db || (await cds.connect.to('db'));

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
    codeCheckSpecs,
    hadCleartextAnswers,
  } = sanitizeRulesVr(rulesVrContent);

  // [#3422 / #3483] Preserve existing @stored-in-ims answers in TutorialValidationRules
  // (preferring previously staged PR edits over live Production rows) only when
  // the normalized question+options fingerprint matches.
  let resolvedVrByKey = new Map();
  if (validationRules.some((r) => r.correctAnswer === STORED_IN_IMS_SENTINEL)) {
    const [existingVr, stagedVr] = await Promise.all([
      SELECT.from(TutorialValidationRules)
        .columns('stepNumber', 'questionId', 'ruleType', 'questionText', 'options', 'correctAnswer', 'aiGrading')
        .where({ tutorial_ID: tut.ID }),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE),
    ]);
    const liveNonAi = existingVr.filter((r) => !r.aiGrading);
    const combinedByKey = new Map();
    for (const row of liveNonAi) {
      combinedByKey.set(`${row.stepNumber}:${row.questionId}`, row);
    }
    for (const st of stagedVr) {
      if (st.payload && !st.payload.aiGrading) {
        combinedByKey.set(st.itemKey, st.payload);
      }
    }
    const vrCheck = verifyAndResolveSentinelAnswers(
      validationRules.filter((r) => !r.aiGrading),
      [...combinedByKey.values()],
      liveNonAi,
    );
    if (!vrCheck.ok) {
      const err = new Error(vrCheck.mismatches.map((m) => m.detail).join(' '));
      err.code = 409;
      err.mismatches = vrCheck.mismatches;
      throw err;
    }
    resolvedVrByKey = vrCheck.resolvedAnswerByKey;
  }

  // [#3422 / #3483] Preserve existing @stored-in-ims answers in ValidateAnswerSpecs
  // (staged overlaid on live) only when the normalized question fingerprint matches.
  let resolvedAiByKey = new Map();
  if (validateAnswerSpecs.some((s) => s.correctAnswer === STORED_IN_IMS_SENTINEL)) {
    const [existingAi, stagedAi] = await Promise.all([
      SELECT.from(ValidateAnswerSpecs)
        .columns('stepNumber', 'questionId', 'ruleType', 'questionText', 'correctAnswer')
        .where({ tutorial_ID: tut.ID }),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC),
    ]);
    const combinedAiByKey = new Map();
    for (const row of existingAi) {
      combinedAiByKey.set(`${row.stepNumber}:${row.questionId}`, row);
    }
    for (const st of stagedAi) {
      if (st.payload) {
        combinedAiByKey.set(st.itemKey, st.payload);
      }
    }
    const aiCheck = verifyAndResolveSentinelAnswers(
      validateAnswerSpecs,
      [...combinedAiByKey.values()],
      existingAi,
    );
    if (!aiCheck.ok) {
      const err = new Error(aiCheck.mismatches.map((m) => m.detail).join(' '));
      err.code = 409;
      err.mismatches = aiCheck.mismatches;
      throw err;
    }
    resolvedAiByKey = aiCheck.resolvedAnswerByKey;
  }

  // Preserve existing @stored-in-ims referenceSolution in CodeCheckSpecs (staged first, then live) (#3421 / #3483)
  const existingCcRefByStep = new Map();
  if (
    CodeCheckSpecs &&
    codeCheckSpecs.some((c) => c.referenceSolution === STORED_IN_IMS_SENTINEL)
  ) {
    const [existingCc, stagedCc] = await Promise.all([
      SELECT.from(CodeCheckSpecs)
        .columns('stepNumber', 'referenceSolution')
        .where({ tutorial_ID: tut.ID }),
      loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC),
    ]);
    for (const row of existingCc) {
      if (row.referenceSolution != null && row.referenceSolution !== STORED_IN_IMS_SENTINEL) {
        existingCcRefByStep.set(row.stepNumber, row.referenceSolution);
      }
    }
    for (const st of stagedCc) {
      const ref = st.payload?.referenceSolution;
      if (ref != null && ref !== STORED_IN_IMS_SENTINEL) {
        existingCcRefByStep.set(st.payload.stepNumber ?? st.stepNumber, ref);
      }
    }
  }

  const stagedVrItems = validationRules.map((r) => {
    const qid = String(r.questionId).slice(0, 100);
    const key = `${r.stepNumber}:${qid}`;
    let correctAnswer = r.correctAnswer ?? null;
    if (correctAnswer === STORED_IN_IMS_SENTINEL) {
      correctAnswer = resolvedVrByKey.get(key) ?? null;
    }
    return {
      itemKey: key,
      stepNumber: r.stepNumber,
      payload: {
        stepNumber: r.stepNumber,
        questionId: qid,
        questionText: (r.questionText || '').slice(0, 2000),
        ruleType: (r.ruleType || '').slice(0, 50),
        questionType: (r.questionType || '').slice(0, 20),
        choiceMode: r.choiceMode || null,
        options: r.options || null,
        correctAnswer,
        aiGrading: Boolean(r.aiGrading),
      },
    };
  });

  const stagedAiItems = validateAnswerSpecs.map((s) => {
    const itemKey = `${s.stepNumber}:${s.questionId}`;
    return {
      itemKey,
      stepNumber: s.stepNumber,
      payload: {
        stepNumber: s.stepNumber,
        questionId: s.questionId,
        questionText: s.questionText,
        correctAnswer:
          s.correctAnswer === STORED_IN_IMS_SENTINEL
            ? resolvedAiByKey.get(itemKey)
            : s.correctAnswer,
        ruleType: s.ruleType,
        aiGrading: Boolean(s.aiGrading),
        videoContext: null,
      },
    };
  });

  const stagedCcItems = codeCheckSpecs.map((c) => {
    const resolvedRef =
      c.referenceSolution === STORED_IN_IMS_SENTINEL
        ? (existingCcRefByStep.get(c.stepNumber) ?? null)
        : (c.referenceSolution || null);
    return {
      itemKey: String(c.stepNumber),
      stepNumber: c.stepNumber,
      payload: {
        stepNumber: c.stepNumber,
        goal: c.goal,
        language: c.language || null,
        hints: Array.isArray(c.hints) ? c.hints : null,
        allowFileUpload: Boolean(
          c.allowFileUpload || (Array.isArray(c.files) && c.files.length > 0),
        ),
        files: Array.isArray(c.files) ? c.files : null,
        referenceSolution: resolvedRef,
      },
    };
  });

  // Run against `db` (ambient CAP request transaction when invoked from OData
  // AuthorService/AuthorSageService — avoids nested root `cds.tx()` SQLite lock
  // contention inside an already-open action transaction).
  await replaceStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE, stagedVrItems);
  if (stagedAiItems.length > 0) {
    await replaceStagedItems(
      db,
      lcSlug,
      STAGED_ARTIFACT_KINDS.VALIDATE_ANSWER_SPEC,
      stagedAiItems,
    );
  }
  if (CodeCheckSpecs && stagedCcItems.length > 0) {
    await replaceStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.CODECHECK_SPEC, stagedCcItems);
  }

  return {
    sanitizedContent,
    savedValidationRules: validationRules.length,
    savedAiSpecs: validateAnswerSpecs.length,
    hadCleartextAnswers,
  };
}
