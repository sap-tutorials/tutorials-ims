// test/unit/3422-question-fingerprint-and-order.test.js
//
// Issue #3422 — Stored quiz answers must verify normalized question+options
// fingerprints before preserving `@stored-in-ims` sentinels, refuse to preserve
// on step-renumber / intra-step reorder / question-edit mismatches, and surface
// PR check warnings & errors when `[VALIDATE_N]` numbers/order change.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cds from '@sap/cds';
import {
  STORED_IN_IMS_SENTINEL,
  computeQuestionFingerprint,
  executeSaveRulesVrAnswers,
} from '../../srv/lib/rules-vr-serializer.js';
import {
  replaceValidationRulesForSlug,
  replaceValidationRulesBulk,
  publishValidationRules,
} from '../../srv/lib/validation-rules-publish.js';
import { publishValidateAnswerSpecs } from '../../srv/lib/validate-answer-spec-publish.js';

const execFileAsync = promisify(execFile);

function extractWorkflowNodeScript() {
  const tplPath = path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template');
  const raw = fs.readFileSync(tplPath, 'utf8');
  const m = raw.match(/node - <<'EOF'\r?\n([\s\S]*?)\r?\n\s*EOF/);
  if (!m) throw new Error('Could not find embedded node heredoc in tutorial-pr.yml.template');
  return m[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}

function mockRes() {
  return {
    statusCode: 200,
    jsonBody: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.jsonBody = b;
      return this;
    },
  };
}

describe('#3422 — Question fingerprint guard & PR step/order drift check', () => {
  let db;

  beforeAll(async () => {
    await cds.deploy(path.join(process.cwd(), 'db', 'schema.cds')).to('sqlite::memory:');
    db = cds.db;
  });

  beforeEach(async () => {
    const {
      Tutorials,
      TutorialValidationRules,
      ValidateAnswerSpecs,
      StagedRulesVrAnswers,
    } = cds.entities('com.sap.developers.ims');
    await DELETE.from(StagedRulesVrAnswers);
    await DELETE.from(TutorialValidationRules);
    await DELETE.from(ValidateAnswerSpecs);
    await DELETE.from(Tutorials);
  });

  it('computeQuestionFingerprint normalizes whitespace and ruleType case while distinguishing options/order/wording', () => {
    const fp1 = computeQuestionFingerprint({
      ruleType: 'Single-Choice',
      questionText: 'Which   role  is\nrequired?',
      options: JSON.stringify(['  Admin ', 'Author']),
    });
    const fp2 = computeQuestionFingerprint({
      ruleType: 'single-choice',
      questionText: 'Which role is required?',
      options: ['Admin', 'Author'],
    });
    const fpReorderedOpts = computeQuestionFingerprint({
      ruleType: 'single-choice',
      questionText: 'Which role is required?',
      options: ['Author', 'Admin'],
    });
    expect(fp1).toBe(fp2);
    expect(fpReorderedOpts).not.toBe(fp1);
  });

  it('rejects step renumbering and intra-step question reordering when @stored-in-ims is left in place', async () => {
    const { Tutorials, TutorialValidationRules } = cds.entities('com.sap.developers.ims');
    const tutId = cds.utils.uuid();
    await db.run(INSERT.into(Tutorials).entries({ ID: tutId, slug: 'renumber-3422', title: 'Renumber' }));

    // Seed two questions on step 1
    await replaceValidationRulesForSlug(db, 'renumber-3422', [
      {
        stepNumber: 1,
        questionId: 'validate-1',
        questionText: 'Question One?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A1', 'B1']),
        correctAnswer: 'A1',
        aiGrading: false,
      },
      {
        stepNumber: 1,
        questionId: 'validate-1-1',
        questionText: 'Question Two?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A2', 'B2']),
        correctAnswer: 'B2',
        aiGrading: false,
      },
    ]);

    // Case 1: Author inserted a new step 1, renumbering [VALIDATE_1] -> [VALIDATE_2] without re-marking [x]
    const renumbered = await replaceValidationRulesForSlug(db, 'renumber-3422', [
      {
        stepNumber: 2,
        questionId: 'validate-2',
        questionText: 'Question One?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A1', 'B1']),
        correctAnswer: STORED_IN_IMS_SENTINEL,
        aiGrading: false,
      },
      {
        stepNumber: 2,
        questionId: 'validate-2-1',
        questionText: 'Question Two?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A2', 'B2']),
        correctAnswer: STORED_IN_IMS_SENTINEL,
        aiGrading: false,
      },
    ]);
    expect(renumbered.ok).toBe(false);
    expect(renumbered.status).toBe(409);
    expect(renumbered.reason).toBe('answer_fingerprint_mismatch');
    expect(renumbered.orderChanged).toBe(true);
    expect(renumbered.mismatches[0].movedFrom).toBe('1:validate-1');
    expect(renumbered.detail).toMatch(/moved from '1:validate-1'/);

    // Case 2: Author swapped Question One and Question Two inside step 1 without re-marking [x]
    const swapped = await replaceValidationRulesForSlug(db, 'renumber-3422', [
      {
        stepNumber: 1,
        questionId: 'validate-1',
        questionText: 'Question Two?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A2', 'B2']),
        correctAnswer: STORED_IN_IMS_SENTINEL,
        aiGrading: false,
      },
      {
        stepNumber: 1,
        questionId: 'validate-1-1',
        questionText: 'Question One?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['A1', 'B1']),
        correctAnswer: STORED_IN_IMS_SENTINEL,
        aiGrading: false,
      },
    ]);
    expect(swapped.ok).toBe(false);
    expect(swapped.status).toBe(409);
    expect(swapped.mismatches[0].reason).toBe('reordered_question');
    expect(swapped.mismatches[0].movedFrom).toBe('1:validate-1-1');

    // Stored DB answers were NOT overwritten or swapped!
    const storedAfter = await db.run(
      SELECT.from(TutorialValidationRules).where({ tutorial_ID: tutId }).orderBy('questionId'),
    );
    expect(storedAfter.find((r) => r.questionId === 'validate-1')?.correctAnswer).toBe('A1');
    expect(storedAfter.find((r) => r.questionId === 'validate-1-1')?.correctAnswer).toBe('B2');
  });

  it('rejects fingerprint mismatch in ValidateAnswerSpecs, executeSaveRulesVrAnswers, and skips mismatched slugs safely in bulk publish', async () => {
    const { Tutorials, TutorialValidationRules, ValidateAnswerSpecs } =
      cds.entities('com.sap.developers.ims');
    const idA = cds.utils.uuid();
    const idB = cds.utils.uuid();
    await db.run(
      INSERT.into(Tutorials).entries([
        { ID: idA, slug: 'bulk-good-3422', title: 'Good' },
        { ID: idB, slug: 'bulk-bad-3422', title: 'Bad' },
      ]),
    );

    await replaceValidationRulesForSlug(db, 'bulk-good-3422', [
      {
        stepNumber: 1,
        questionId: 'validate-1',
        questionText: 'Good Q?',
        ruleType: 'exact-match',
        questionType: 'TEXT',
        choiceMode: null,
        options: null,
        correctAnswer: '42',
        aiGrading: false,
      },
    ]);
    await replaceValidationRulesForSlug(db, 'bulk-bad-3422', [
      {
        stepNumber: 1,
        questionId: 'validate-1',
        questionText: 'Original Bad Q?',
        ruleType: 'exact-match',
        questionType: 'TEXT',
        choiceMode: null,
        options: null,
        correctAnswer: 'secret',
        aiGrading: false,
      },
    ]);

    const bulkRes = await replaceValidationRulesBulk(db, [
      {
        slug: 'bulk-good-3422',
        rules: [
          {
            stepNumber: 1,
            questionId: 'validate-1',
            questionText: 'Good Q?',
            ruleType: 'exact-match',
            questionType: 'TEXT',
            choiceMode: null,
            options: null,
            correctAnswer: STORED_IN_IMS_SENTINEL,
            aiGrading: false,
          },
        ],
      },
      {
        slug: 'bulk-bad-3422',
        rules: [
          {
            stepNumber: 2,
            questionId: 'validate-2',
            questionText: 'Original Bad Q?',
            ruleType: 'exact-match',
            questionType: 'TEXT',
            choiceMode: null,
            options: null,
            correctAnswer: STORED_IN_IMS_SENTINEL,
            aiGrading: false,
          },
        ],
      },
    ]);

    expect(bulkRes.replaced).toBe(1);
    expect(bulkRes.mismatched).toHaveLength(1);
    expect(bulkRes.mismatched[0].slug).toBe('bulk-bad-3422');

    // bulk-bad-3422 kept its original row untouched!
    const badRows = await db.run(
      SELECT.from(TutorialValidationRules).where({ tutorial_ID: idB }),
    );
    expect(badRows).toHaveLength(1);
    expect(badRows[0].stepNumber).toBe(1);
    expect(badRows[0].correctAnswer).toBe('secret');

    // ValidateAnswerSpecs 409 check
    const aiSeed = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug: 'bulk-good-3422',
          specs: [
            {
              stepNumber: 3,
              questionId: 'validate-3',
              questionText: 'Explain HDI.',
              correctAnswer: 'HANA Deployment Infrastructure.',
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiSeed,
    );
    expect(aiSeed.statusCode).toBe(200);

    const aiMismatch = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug: 'bulk-good-3422',
          specs: [
            {
              stepNumber: 4,
              questionId: 'validate-4',
              questionText: 'Explain HDI.',
              correctAnswer: STORED_IN_IMS_SENTINEL,
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiMismatch,
    );
    expect(aiMismatch.statusCode).toBe(409);
    expect(aiMismatch.jsonBody.error).toBe('answer_fingerprint_mismatch');

    // executeSaveRulesVrAnswers throws err.code = 409 on renumbered sentinel
    await expect(
      executeSaveRulesVrAnswers({
        slug: 'bulk-bad-3422',
        rulesVrContent: `[VALIDATE_2]\n###Rule\nexact-match\n###Question\nOriginal Bad Q?\n###Match\n@stored-in-ims\n[VALIDATE_2]\n`,
      }),
    ).rejects.toMatchObject({ code: 409 });
  });

  it('tutorial-pr.yml.template fails sentinel-only step renumbering with ::error and warns on valid cleartext step renumbering', async () => {
    const { Tutorials } = cds.entities('com.sap.developers.ims');
    const tutId = cds.utils.uuid();
    await db.run(INSERT.into(Tutorials).entries({ ID: tutId, slug: 'pr-drift-3422', title: 'Drift' }));
    await replaceValidationRulesForSlug(db, 'pr-drift-3422', [
      {
        stepNumber: 1,
        questionId: 'validate-1',
        questionText: 'Which CLI builds MTA archives?',
        ruleType: 'single-choice',
        questionType: 'MCQ',
        choiceMode: 'single',
        options: JSON.stringify(['mbt', 'cf']),
        correctAnswer: 'mbt',
        aiGrading: false,
      },
    ]);

    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', async () => {
        const body = JSON.parse(raw || '{}');
        const mock = mockRes();
        if (req.url === '/content/publish-validation-rules') {
          await publishValidationRules({ body }, mock);
        } else if (req.url === '/content/validate-answer-specs') {
          await publishValidateAnswerSpecs({ body }, mock);
        }
        res.writeHead(mock.statusCode, { 'content-type': 'application/json' });
        res.end(JSON.stringify(mock.jsonBody));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const scriptSource = extractWorkflowNodeScript();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-drift-3422-'));
    const slugDir = path.join(tmpRoot, 'tutorials', 'pr-drift-3422');
    const rulesFile = path.join(slugDir, 'rules.vr');
    const ghOutput = path.join(tmpRoot, 'gh-output.txt');
    fs.mkdirSync(slugDir, { recursive: true });

    try {
      // 1. Author renumbered [VALIDATE_1] -> [VALIDATE_2] WITHOUT re-marking [x] -> fails dryRun check!
      fs.writeFileSync(
        rulesFile,
        `[VALIDATE_2]
###Rule
single-choice

###Question
Which CLI builds MTA archives?

###Match
@stored-in-ims
[ ] mbt
[ ] cf
[VALIDATE_2]
`,
        'utf8',
      );
      fs.writeFileSync(ghOutput, '', 'utf8');

      let driftFailure = null;
      try {
        await execFileAsync(process.execPath, ['-e', scriptSource], {
          cwd: tmpRoot,
          env: {
            ...process.env,
            ALL_SLUGS: 'pr-drift-3422',
            CAP_BASE_URL: `http://127.0.0.1:${port}`,
            CONTENT_API_KEY: 'secret-key',
            GITHUB_OUTPUT: ghOutput,
          },
          encoding: 'utf8',
        });
      } catch (err) {
        driftFailure = err;
      }
      expect(driftFailure).toBeTruthy();
      expect(String(driftFailure.stderr || '')).toContain('::warning');
      expect(String(driftFailure.stderr || '')).toContain('::error');
      expect(String(driftFailure.stderr || '')).toContain("moved from '1:validate-1'");

      // 2. Author re-marks [x] mbt on [VALIDATE_2] -> succeeds, emits ::warning about order change, strips [x]
      fs.writeFileSync(
        rulesFile,
        `[VALIDATE_2]
###Rule
single-choice

###Question
Which CLI builds MTA archives?

###Match
[x] mbt
[ ] cf
[VALIDATE_2]
`,
        'utf8',
      );
      fs.writeFileSync(ghOutput, '', 'utf8');

      const okRun = await execFileAsync(process.execPath, ['-e', scriptSource], {
        cwd: tmpRoot,
        env: {
          ...process.env,
          ALL_SLUGS: 'pr-drift-3422',
          CAP_BASE_URL: `http://127.0.0.1:${port}`,
          CONTENT_API_KEY: 'secret-key',
          GITHUB_OUTPUT: ghOutput,
        },
        encoding: 'utf8',
      });
      expect(String(okRun.stderr || '')).toContain('::warning');
      expect(fs.readFileSync(rulesFile, 'utf8')).toContain('@stored-in-ims');
      expect(fs.readFileSync(rulesFile, 'utf8')).not.toContain('[x]');
      expect(fs.readFileSync(ghOutput, 'utf8')).toContain('modified=1');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
