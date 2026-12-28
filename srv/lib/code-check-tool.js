// srv/lib/code-check-tool.js
// Core dispatch function for the AI code-check spike (issue #171).
// LLM caller and step-text loader are injected so unit tests run without
// network or HANA — see test/unit/code-check-tool.test.js.

import cds from '@sap/cds';
import {
  buildSystemPrompt,
  buildUserMessage,
  CHECK_CODE_OUTPUT_SCHEMA,
  redactReferenceLeaks,
} from './code-check-prompt.js';
import { tryGradeAbapCodeCheck } from './abap-codecheck-grader.js';

const LOG = cds.log('code-check');

// Regex to extract fenced code blocks from step markdown.
// Written with bare backticks — no escaping needed in JS source.
// Uses matchAll (NOT exec/match loops) per task spec.
const FENCED = /```([a-z0-9]*)\n([\s\S]*?)```/gi;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// All DB access in this module uses global CQL (INSERT.into, SELECT.one.from).
// To redirect to a named binding, use cds.connect's named-binding mechanism
// rather than passing a handle through the call chain.

/**
 * Persist an error row to CodeCheckSubmissions.
 * Called on every non-happy-path so we never lose telemetry.
 *
 * @param {object} ctx - { tutorialSlug, stepNumber, submittedCode, language, user, startedAt, extra }
 */
async function persistError(ctx) {
  const { CodeCheckSubmissions } = cds.entities('com.sap.developers.ims');
  const {
    tutorialSlug, stepNumber, submittedCode, language,
    user, startedAt, extra = {},
  } = ctx;

  const userId = (user && user.id && user.id !== 'anonymous') ? user.id : null;

  try {
    await INSERT.into(CodeCheckSubmissions).entries({
      ID: cds.utils.uuid(),
      user_ID: userId,
      tutorialSlug,
      stepNumber,
      submittedCode,
      language: language || null,
      verdict: 'error',
      latencyMs: Date.now() - startedAt,
      ...extra,
    });
  } catch (e) {
    // Persistence failure must not mask the original error path.
    LOG.error('Failed to persist error row', e);
  }
}

/**
 * Calls `fn` with the given args; returns `null` on any thrown error.
 * Used so a flaky loadStepText doesn't abort the dispatch.
 *
 * @param {Function} fn
 * @param {...*} args
 * @returns {Promise<*>}
 */
async function safeCall(fn, ...args) {
  try {
    return await fn(...args);
  } catch (e) {
    LOG.warn('safeCall swallowed error', e?.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------

/**
 * Dispatches an AI code-check for a single tutorial step submission.
 *
 * @param {object} input
 * @param {string}  input.tutorialSlug   - Tutorial slug (will be lowercased).
 * @param {number}  input.stepNumber     - 1-based step index.
 * @param {string}  input.submittedCode  - Learner's code.
 * @param {string} [input.language]      - Optional language hint override.
 *
 * @param {object}   deps
 * @param {object}  [deps.user]          - Authenticated user object `{ id }`.
 * @param {Function} deps.callModel      - `async ({ system, user, schema, language? }) => { verdict, promptTokens, completionTokens, modelName }`.
 * @param {Function} deps.loadStepText   - `async (slug, stepNumber) => string`.
 *
 * @returns {Promise<object>} Verdict object, always `{ verdict, ... }` or `{ verdict:'error', errorReason }`.
 */
export async function dispatchCheckCode(input, deps) {
  const startedAt = Date.now();

  // 1. Lowercase slug (project canonical convention)
  const tutorialSlug = (input.tutorialSlug || '').toLowerCase();
  const { stepNumber } = input;
  const submittedFiles = Array.isArray(input.submittedFiles) && input.submittedFiles.length > 0
    ? input.submittedFiles
    : null;
  const submittedCode = submittedFiles
    ? submittedFiles.map((f) => `// === File: ${f.path} ===\n${f.content}`).join('\n\n')
    : input.submittedCode;
  const language = input.language || undefined;

  const { user, callModel, loadStepText, loadGradingContext } = deps;

  // Base persistence context (reused across all error paths)
  const baseCtx = { tutorialSlug, stepNumber, submittedCode, language, user, startedAt };

  // 2. Read ChatSettings singleton (first row; there should only ever be one)
  const { ChatSettings } = cds.entities('com.sap.developers.ims');
  const settings = await SELECT.one.from(ChatSettings);

  if (!settings?.codeCheckEnabled) {
    await persistError({ ...baseCtx, extra: { errorReason: 'disabled' } });
    return { verdict: 'error', errorReason: 'disabled' };
  }

  // 2b. Load grading context if enabled (fail-open via safeCall).
  // Only loaded when the flag is on; null when off or loader returns nothing.
  const grounding = settings?.gradingContextEnabled
    ? await safeCall(deps?.loadGradingContext, tutorialSlug)
    : null;

  // 3. Look up Tutorial by slug, enforce lifecycle/pre-release access (#MED-03),
  // then load CodeCheckSpecs by (tutorial_ID, stepNumber)
  const { Tutorials, CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
  // slug-canonical: pre-canonicalized
  const tutorial = await SELECT.one.from(Tutorials).where({ slug: tutorialSlug });
  const tutStatus = tutorial?.status ?? tutorial?.STATUS;
  const tutVisibility = tutorial?.visibility ?? tutorial?.VISIBILITY;
  const tutorialAccessible = Boolean(
    tutorial &&
    (!tutStatus || tutStatus === 'ACTIVE') &&
    (tutVisibility !== 'ROLE_GATED' || user?.is?.('Tutorial.PreRelease') || user?.is?.('Admin'))
  );

  let spec = null;
  if (tutorialAccessible) {
    spec = await SELECT.one.from(CodeCheckSpecs).where({
      tutorial_ID: tutorial.ID,
      stepNumber,
    });
  }

  if (!spec) {
    await persistError({ ...baseCtx, extra: { errorReason: 'spec_missing' } });
    return { verdict: 'error', errorReason: 'spec_missing' };
  }

  // 3b. Author opt-in & expected files check (#3367)
  let expectedFiles;
  try {
    expectedFiles = spec.files ? JSON.parse(spec.files) : undefined;
  } catch { expectedFiles = undefined; }

  const isFileUploadAllowed =
    Boolean(spec.allowFileUpload) ||
    (Array.isArray(expectedFiles) && expectedFiles.length > 0);

  if (input.isFileUpload && !isFileUploadAllowed) {
    return {
      verdict: 'error',
      errorReason: 'file_upload_not_allowed',
    };
  }

  if (Array.isArray(expectedFiles) && expectedFiles.length > 0 && submittedFiles) {
    const submittedByLower = new Map();
    for (const f of submittedFiles) {
      const norm = String(f.path || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
      const base = norm.split('/').pop()?.toLowerCase() || '';
      submittedByLower.set(norm.toLowerCase(), true);
      if (base) submittedByLower.set(base, true);
    }

    const missingRequired = expectedFiles
      .filter((ef) => ef && ef.required !== false && typeof ef.path === 'string')
      .map((ef) => ef.path.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
      .filter((reqPath) => {
        const lower = reqPath.toLowerCase();
        const base = lower.split('/').pop() || '';
        return !submittedByLower.has(lower) && !submittedByLower.has(base);
      });

    if (missingRequired.length > 0) {
      return {
        verdict: 'error',
        errorReason: 'missing_required_files',
        missingFiles: missingRequired,
      };
    }
  }

  // 4. Load step text (null is acceptable if loader fails)
  const stepText = await safeCall(loadStepText, tutorialSlug, stepNumber, { user });

  // 5. Extract fenced code blocks from step text to use as tutorial samples
  let tutorialSamples;
  if (stepText) {
    const blocks = [];
    for (const m of stepText.matchAll(FENCED)) {
      blocks.push(m[2]); // capture group 2 = code body
    }
    tutorialSamples = blocks.length > 0 ? blocks.join('\n\n') : undefined;
  }

  let parsedHints;
  try {
    parsedHints = spec.hints ? JSON.parse(spec.hints) : undefined;
  } catch { parsedHints = undefined; }

  // 6a. Deterministic ABAP Cloud Gatekeeper + ABAP Unit WASM fast-path (0 LLM tokens, < 5 ms)
  const effectiveLang = language || spec.language || undefined;
  const abapGraded = tryGradeAbapCodeCheck({
    submittedCode,
    submittedFiles,
    language: effectiveLang,
    referenceSolution: spec.referenceSolution || undefined,
    hints: parsedHints,
  });

  let llmResult;
  if (abapGraded) {
    llmResult = {
      verdict: abapGraded.verdict,
      modelName: abapGraded.modelName,
      promptTokens: 0,
      completionTokens: 0,
    };
  } else {
    // 6b. Build prompts & call the LLM
    const system = buildSystemPrompt();
    const userMessage = buildUserMessage({
      goal: spec.goal,
      hints: parsedHints,
      stepText: stepText || undefined,
      tutorialSamples,
      referenceSolution: spec.referenceSolution || undefined,
      language: effectiveLang,
      submittedCode,
      submittedFiles: submittedFiles || undefined,
      gradingContext: grounding || undefined,
    });

    try {
      llmResult = await callModel({
        system,
        user: userMessage,
        schema: CHECK_CODE_OUTPUT_SCHEMA,
        language: effectiveLang,
      });
    } catch (e) {
      LOG.error('LLM call failed', e?.message);
      await persistError({ ...baseCtx, extra: { errorReason: 'upstream' } });
      return { verdict: 'error', errorReason: 'upstream' };
    }
  }

  // 8. Validate verdict shape
  const v = llmResult?.verdict;
  const validVerdicts = new Set(['pass', 'partial', 'fail']);
  const isValid =
    v &&
    validVerdicts.has(v.verdict) &&
    typeof v.summary === 'string' &&
    Array.isArray(v.correctAspects) &&
    Array.isArray(v.suggestions);

  if (!isValid) {
    LOG.warn('LLM returned malformed verdict', { tutorialSlug, stepNumber });
    // Token telemetry must still be recorded — those tokens were spent.
    await persistError({
      ...baseCtx,
      extra: {
        errorReason: 'schema',
        promptTokens: llmResult?.promptTokens ?? null,
        completionTokens: llmResult?.completionTokens ?? null,
        modelName: llmResult?.modelName ?? null,
      },
    });
    return { verdict: 'error', errorReason: 'schema' };
  }

  // 9. Apply reference-leak redaction
  const safe = redactReferenceLeaks(v, spec.referenceSolution || null);
  // redactReferenceLeaks() guarantees: same reference when nothing was redacted,
  // new object when redaction occurred (see srv/lib/code-check-prompt.js
  // `redactReferenceLeaks` JSDoc + the no-op fast-return path in that function).
  // If that contract ever changes, this identity check loses the warn signal —
  // switch to a field-by-field compare at that point.
  if (safe !== v) {
    // a new object means redaction happened.
    LOG.warn('Reference leak detected and redacted', { slug: tutorialSlug, stepNumber });
  }

  // 10. Persist the full row
  const { CodeCheckSubmissions } = cds.entities('com.sap.developers.ims');
  const userId = (user && user.id && user.id !== 'anonymous') ? user.id : null;

  await INSERT.into(CodeCheckSubmissions).entries({
    ID: cds.utils.uuid(),
    user_ID: userId,
    tutorialSlug,
    stepNumber,
    submittedCode,
    language: language || spec.language || null,
    verdict: safe.verdict,
    summary: safe.summary,
    suggestions: JSON.stringify(safe.suggestions),
    correctAspects: JSON.stringify(safe.correctAspects),
    modelName: llmResult.modelName ?? null,
    promptTokens: llmResult.promptTokens ?? null,
    completionTokens: llmResult.completionTokens ?? null,
    latencyMs: Date.now() - startedAt,
    errorReason: null,
  });

  // 11. Return ONLY the fixed schema fields (never pass through model-invented keys, #MED-03)
  const response = {
    verdict: safe.verdict,
    summary: safe.summary,
    suggestions: safe.suggestions,
    correctAspects: safe.correctAspects,
  };
  if (safe.hint !== undefined) response.hint = safe.hint;
  return response;
}
