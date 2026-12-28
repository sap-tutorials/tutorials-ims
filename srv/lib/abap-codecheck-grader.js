// srv/lib/abap-codecheck-grader.js
//
// Deterministic, zero-LLM `[CODECHECK_N]` ABAP Cloud & ABAP Unit grader powered by
// `abap-cloud-wasm` (fuel-capped pure-Rust bytecode VM, zero network / zero eval).
//
// Activation rules:
// 1. Only runs when `language` is `abap` or `abap-cloud`.
// 2. Always runs the ABAP Cloud Gatekeeper (`checkWorkspaceJson`) first — if the
//    learner submitted syntax errors or forbidden classic R/3 statements (`WRITE`,
//    `MOVE`, `REPORT`, `PERFORM`, `TABLES`), returns an immediate deterministic
//    `fail` verdict with Clean-Core remediation guidance (saving 100% of LLM tokens).
// 3. When `referenceSolution` contains one or more `FOR TESTING` ABAP Unit test
//    classes (`CLASS <ltcl_*> DEFINITION ... FOR TESTING ... ENDCLASS`), extracts
//    those hidden author test classes, runs `runWorkspaceJson({ runUnitTests: true })`,
//    and converts the exact `cl_abap_unit_assert` results into `{ verdict, summary,
//    correctAspects, suggestions }` in < 5 ms!
// 4. If `referenceSolution` has no `FOR TESTING` class and the learner's code passes
//    ABAP Cloud syntax/Gatekeeper checks, returns `null` so `code-check-tool.js`
//    falls through cleanly to the standard AI grader.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let cachedWasm = null;
function getAbapWasm() {
  if (!cachedWasm) {
    cachedWasm = require('./abap-wasm/abap_cloud_wasm.js');
  }
  return cachedWasm;
}

const ABAP_LANGS = new Set(['abap', 'abap-cloud', 'abapcloud']);

export function isAbapLanguage(lang) {
  return typeof lang === 'string' && ABAP_LANGS.has(lang.trim().toLowerCase());
}

/**
 * Extract all `FOR TESTING` local/global test classes (both DEFINITION and matching
 * IMPLEMENTATION) from `referenceSolution` Markdown or raw ABAP text so authors can
 * include either a standalone test suite or a full reference solution + test suite
 * inside `###ReferenceSolution` without colliding with the learner's class name.
 */
export function extractAbapUnitTestSuite(referenceSolution) {
  if (typeof referenceSolution !== 'string' || !referenceSolution.trim()) {
    return null;
  }

  // Unwrap optional ```abap ... ``` markdown fences
  let text = referenceSolution.replace(/\r\n?/g, '\n');
  const fencedBlocks = [];
  const fenceRe = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g;
  for (const m of text.matchAll(fenceRe)) {
    fencedBlocks.push(m[1]);
  }
  if (fencedBlocks.length > 0) {
    text = fencedBlocks.join('\n\n');
  }

  // Find `CLASS <name> DEFINITION ... FOR TESTING ... ENDCLASS.`
  const defRe =
    /\bCLASS\s+([A-Za-z0-9_/]+)\s+DEFINITION\b[^.]*\bFOR\s+TESTING\b[\s\S]*?\bENDCLASS\s*\./gi;
  const testClassNames = [];
  const chunks = [];

  for (const dm of text.matchAll(defRe)) {
    const clsName = dm[1];
    testClassNames.push(clsName);
    chunks.push(dm[0]);

    const escaped = clsName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const implRe = new RegExp(
      `\\bCLASS\\s+${escaped}\\s+IMPLEMENTATION\\b[\\s\\S]*?\\bENDCLASS\\s*\\.`,
      'i',
    );
    const im = text.match(implRe);
    if (im) {
      chunks.push(im[0]);
    }
  }

  if (testClassNames.length === 0) {
    return null;
  }

  return chunks.join('\n\n') + '\n';
}

function buildWorkspaceFiles({ submittedCode, submittedFiles }) {
  if (Array.isArray(submittedFiles) && submittedFiles.length > 0) {
    return submittedFiles.map((f, idx) => ({
      name: String(f.path || `submission_${idx + 1}.abap`).split('/').pop(),
      content: String(f.content || ''),
    }));
  }
  return [
    {
      name: 'zcl_submission.clas.abap',
      content: String(submittedCode || ''),
    },
  ];
}

/**
 * Attempt deterministic ABAP Cloud Gatekeeper + ABAP Unit WASM grading.
 * Returns `{ verdict, modelName }` when handled deterministically, or `null` to
 * delegate to the AI grader.
 */
export function tryGradeAbapCodeCheck({
  submittedCode,
  submittedFiles,
  language,
  referenceSolution,
  hints,
}) {
  if (!isAbapLanguage(language)) {
    return null;
  }

  const wasm = getAbapWasm();
  const learnerFiles = buildWorkspaceFiles({ submittedCode, submittedFiles });

  // Step 1: ABAP Cloud Gatekeeper & syntax check on learner's own files first!
  const checkRes = JSON.parse(
    wasm.checkWorkspaceJson(JSON.stringify({ files: learnerFiles })),
  );
  const errors = (checkRes.diagnostics || []).filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    const suggestions = errors.slice(0, 5).map((d) => {
      const fixHint = d.quickFix ? ` Suggested Cloud replacement: \`${d.quickFix.replacement}\`` : '';
      return `Line ${d.loc?.line ?? 1} (${d.code}): ${d.message}${fixHint}`;
    });
    return {
      modelName: 'abap-cloud-wasm',
      verdict: {
        verdict: 'fail',
        summary: `Your ABAP submission has ${errors.length} ABAP Cloud syntax or Clean-Core error(s).`,
        correctAspects: [],
        suggestions,
        ...(Array.isArray(hints) && hints[0] ? { hint: hints[0] } : {}),
      },
    };
  }

  // Step 2: Check for author-supplied `FOR TESTING` ABAP Unit suite in `referenceSolution`
  const hiddenTestSource = extractAbapUnitTestSuite(referenceSolution);
  if (!hiddenTestSource) {
    // Learner code is valid ABAP Cloud, and no deterministic ABAP Unit suite is defined -> let AI grade!
    return null;
  }

  const gradingFiles = [
    ...learnerFiles,
    {
      name: 'ltcl_ims_grader.clas.abap',
      content: hiddenTestSource,
    },
  ];

  const runRes = JSON.parse(
    wasm.runWorkspaceJson(
      JSON.stringify({
        files: gradingFiles,
        runUnitTests: true,
        maxFuel: 150000,
      }),
    ),
  );

  const combinedErrors = (runRes.diagnostics || []).filter((d) => d.severity === 'error');
  if (combinedErrors.length > 0) {
    return {
      modelName: 'abap-cloud-wasm',
      verdict: {
        verdict: 'fail',
        summary:
          'Your ABAP code compiled on its own, but did not match the class/method signature expected by the step verification tests.',
        correctAspects: ['Valid ABAP Cloud syntax (Clean-Core compliant)'],
        suggestions: combinedErrors
          .slice(0, 4)
          .map((d) => `${d.code}: ${d.message}`),
        ...(Array.isArray(hints) && hints[0] ? { hint: hints[0] } : {}),
      },
    };
  }

  const exec = runRes.execution || {};
  if (exec.runtimeError) {
    return {
      modelName: 'abap-cloud-wasm',
      verdict: {
        verdict: 'fail',
        summary: `Runtime exception \`${exec.runtimeError.exceptionClass}\` occurred during verification: ${exec.runtimeError.message}`,
        correctAspects: ['Valid ABAP Cloud syntax (Clean-Core compliant)'],
        suggestions: [
          `Check line ${exec.runtimeError.loc?.line ?? 1} for unhandled \`${exec.runtimeError.exceptionClass}\`.`,
        ],
        ...(Array.isArray(hints) && hints[0] ? { hint: hints[0] } : {}),
      },
    };
  }

  const unitTests = Array.isArray(exec.unitTests) ? exec.unitTests : [];
  if (unitTests.length === 0) {
    return null;
  }

  const passedTests = unitTests.filter((u) => u.passed);
  const failedTests = unitTests.filter((u) => !u.passed);

  const correctAspects = [
    'Valid ABAP Cloud (`abap_for_cloud_development`) syntax',
    ...passedTests.map((u) => `Passed ABAP Unit check \`${u.methodName.toLowerCase()}\``),
  ];

  const suggestions = failedTests.map((u) => {
    const msg = u.failureMessage ? `: ${u.failureMessage}` : '';
    return `ABAP Unit check \`${u.methodName.toLowerCase()}\` failed${msg}`;
  });

  if (failedTests.length === 0) {
    return {
      modelName: 'abap-cloud-wasm',
      verdict: {
        verdict: 'pass',
        summary: `All ${passedTests.length}/${unitTests.length} ABAP Unit verification checks passed!`,
        correctAspects,
        suggestions: [],
      },
    };
  }

  const status = passedTests.length > 0 ? 'partial' : 'fail';
  return {
    modelName: 'abap-cloud-wasm',
    verdict: {
      verdict: status,
      summary: `${passedTests.length} of ${unitTests.length} ABAP Unit verification checks passed.`,
      correctAspects,
      suggestions,
      ...(Array.isArray(hints) && hints[0] ? { hint: hints[0] } : {}),
    },
  };
}
