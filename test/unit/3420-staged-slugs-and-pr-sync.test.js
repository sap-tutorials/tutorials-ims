// test/unit/3420-staged-slugs-and-pr-sync.test.js
//
// Issue #3420 (+ #3421 workflow path):
//   1. Brand-new (never-published) slugs stage answers in `StagedRulesVrAnswers`
//      when `stageIfMissing: true`, grade quizzes on QA via `/content/validate-rule`,
//      and promote + clean up staged rows on first production publish.
//   2. Executing the literal embedded Node script from
//      `.github/workflows/tutorial-pr.yml.template`:
//      - HTTP 404 / 500 / skipped CodeCheck -> exits non-zero and NEVER strips
//        cleartext answers from `tutorials/<slug>/rules.vr`.
//      - HTTP 200 staged -> strips `[x]`, `###Match`, and `[CODECHECK_N]`
//        `###ReferenceSolution` to `@stored-in-ims` and writes `modified=1`.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cds from '@sap/cds';

const execFileAsync = promisify(execFile);
import {
  replaceValidationRulesForSlug,
  replaceValidationRulesBulk,
} from '../../srv/lib/validation-rules-publish.js';
import { publishValidateAnswerSpecs } from '../../srv/lib/validate-answer-spec-publish.js';
import { codeCheckSpecPublishHandler } from '../../srv/lib/code-check-spec-publish.js';
import { checkValidationRulesForStep } from '../../srv/lib/check-validation-rule-handler.js';

const SENTINEL = '@stored-in-ims';

function extractWorkflowNodeScript() {
  const tplPath = path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template');
  const raw = fs.readFileSync(tplPath, 'utf8');
  const m = raw.match(/node - <<'EOF'\r?\n([\s\S]*?)\r?\n\s*EOF/);
  if (!m) throw new Error('Could not find embedded node heredoc in tutorial-pr.yml.template');
  // Dedent the 10-space YAML indentation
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

describe('#3420 — Staged answers for unpublished slugs & PR workflow fail-safe sync', () => {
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
      CodeCheckSpecs,
      StagedRulesVrAnswers,
    } = cds.entities('com.sap.developers.ims');
    await DELETE.from(StagedRulesVrAnswers);
    await DELETE.from(TutorialValidationRules);
    await DELETE.from(ValidateAnswerSpecs);
    await DELETE.from(CodeCheckSpecs);
    await DELETE.from(Tutorials);
  });

  it('stages answers for a never-published slug when stageIfMissing=true, grades on QA, and promotes + cleans up on first publish', async () => {
    const slug = 'brand-new-tutorial-3420';
    const {
      Tutorials,
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      StagedRulesVrAnswers,
    } = cds.entities('com.sap.developers.ims');

    // 1. Default stageIfMissing=false still returns tutorial_not_found
    const noStage = await replaceValidationRulesForSlug(db, slug, []);
    expect(noStage).toEqual({ ok: false, reason: 'tutorial_not_found', slug });

    // 2. PR sync stages deterministic rule, AI spec, and CodeCheck referenceSolution
    const vrRes = await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which service gates authors?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['AuthorService', 'PublicService']),
          correctAnswer: 'AuthorService',
          aiGrading: false,
        },
        {
          stepNumber: 2,
          questionId: 'validate-2',
          questionText: 'Explain CQL.',
          ruleType: 'exact-match',
          questionType: 'TEXT',
          choiceMode: null,
          options: null,
          correctAnswer: null,
          aiGrading: true,
        },
      ],
      { stageIfMissing: true },
    );
    expect(vrRes).toEqual({ ok: true, staged: true, slug, count: 2 });

    const aiRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
          stageIfMissing: true,
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain CQL.',
              correctAnswer: 'CDS Query Language constructs fluent queries.',
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiRes,
    );
    expect(aiRes.statusCode).toBe(200);
    expect(aiRes.jsonBody).toMatchObject({ ok: true, staged: true, count: 1 });

    const ccRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          stageIfMissing: true,
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Define Books',
              language: 'cds',
              referenceSolution: 'entity Books { key ID : Integer; }',
            },
          ],
        },
      },
      ccRes,
    );
    expect(ccRes.statusCode).toBe(200);
    expect(ccRes.jsonBody).toEqual({ upserted: 0, staged: 1, skipped: [] });

    // 3. QA preview grading works BEFORE Tutorials row exists!
    const gradeRight = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'AuthorService' },
    });
    expect(gradeRight).toEqual({
      ok: true,
      correct: true,
      perQuestion: [{ id: 'validate-1', correct: true }],
    });
    const gradeWrong = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'PublicService' },
    });
    expect(gradeWrong.correct).toBe(false);

    // 4. First production publish creates Tutorials row, then publishes sanitized (@stored-in-ims) sidecars
    const tutId = cds.utils.uuid();
    await db.run(INSERT.into(Tutorials).entries({ ID: tutId, slug, title: 'Brand New 3420' }));

    await replaceValidationRulesBulk(db, [
      {
        slug,
        rules: [
          {
            stepNumber: 1,
            questionId: 'validate-1',
            questionText: 'Which service gates authors?',
            ruleType: 'single-choice',
            questionType: 'MCQ',
            choiceMode: 'single',
            options: JSON.stringify(['AuthorService', 'PublicService']),
            correctAnswer: SENTINEL,
            aiGrading: false,
          },
          {
            stepNumber: 2,
            questionId: 'validate-2',
            questionText: 'Explain CQL.',
            ruleType: 'exact-match',
            questionType: 'TEXT',
            choiceMode: null,
            options: null,
            correctAnswer: null,
            aiGrading: true,
          },
        ],
      },
    ]);

    const aiPubRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain CQL.',
              correctAnswer: SENTINEL,
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiPubRes,
    );
    expect(aiPubRes.statusCode).toBe(200);

    const ccPubRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Define Books',
              language: 'cds',
              referenceSolution: SENTINEL,
            },
          ],
        },
      },
      ccPubRes,
    );
    expect(ccPubRes.statusCode).toBe(200);

    // 5. Promoted rows hold the real answers and StagedRulesVrAnswers is empty
    const vrRow = await db.run(
      SELECT.one
        .from(TutorialValidationRules)
        .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
    );
    expect(vrRow.correctAnswer).toBe('AuthorService');

    const aiRow = await db.run(
      SELECT.one
        .from(ValidateAnswerSpecs)
        .where({ tutorial_ID: tutId, stepNumber: 2, questionId: 'validate-2' }),
    );
    expect(aiRow.correctAnswer).toBe('CDS Query Language constructs fluent queries.');

    const ccRow = await db.run(
      SELECT.one.from(CodeCheckSpecs).where({ tutorial_ID: tutId, stepNumber: 3 }),
    );
    expect(ccRow.referenceSolution).toBe('entity Books { key ID : Integer; }');
    expect(ccRow.hasReference).toBe(true);

    const remainingStaged = await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }));
    expect(remainingStaged).toHaveLength(0);
  });

  it('tutorial-pr.yml.template script refuses to strip answers on HTTP 404 or skipped CodeCheck, and strips cleanly on 200', async () => {
    const scriptSource = extractWorkflowNodeScript();
    const initialRulesVr = `[VALIDATE_1]
###Rule
single-choice

###Question
Pick one?

###Match
[x] Secret Choice
[ ] Distractor
[VALIDATE_1]

[CODECHECK_2]
###Goal
Write entity Books.

###Language
cds

###ReferenceSolution
entity Books { key ID : Integer; }
`;

    let mode = '404';
    const receivedBodies = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        try {
          receivedBodies.push({ url: req.url, body: JSON.parse(raw) });
        } catch {
          receivedBodies.push({ url: req.url, body: raw });
        }
        if (mode === '404') {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, reason: 'tutorial_not_found' }));
          return;
        }
        if (mode === 'cc-skipped' && req.url === '/content/code-check-specs') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ upserted: 0, skipped: ['new-slug'] }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, staged: true, skipped: [] }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-sync-3420-'));
    const slugDir = path.join(tmpRoot, 'tutorials', 'new-slug');
    const rulesFile = path.join(slugDir, 'rules.vr');
    const ghOutput = path.join(tmpRoot, 'gh-output.txt');
    fs.mkdirSync(slugDir, { recursive: true });
    fs.writeFileSync(rulesFile, initialRulesVr, 'utf8');
    fs.writeFileSync(ghOutput, '', 'utf8');

    const runWorkflowScript = () =>
      execFileAsync(process.execPath, ['-e', scriptSource], {
        cwd: tmpRoot,
        env: {
          ...process.env,
          ALL_SLUGS: 'new-slug',
          CAP_BASE_URL: `http://127.0.0.1:${port}`,
          CONTENT_API_KEY: 'secret-key',
          GITHUB_OUTPUT: ghOutput,
        },
        encoding: 'utf8',
      });

    try {
      // Case A: Server returns 404 -> non-zero exit, cleartext preserved on disk!
      mode = '404';
      let failed404 = null;
      try {
        await runWorkflowScript();
      } catch (err) {
        failed404 = err;
      }
      expect(failed404).toBeTruthy();
      expect(failed404.code).not.toBe(0);
      expect(String(failed404.stderr || '')).toContain('::error');
      expect(fs.readFileSync(rulesFile, 'utf8')).toBe(initialRulesVr);

      // Case B: CodeCheck returns skipped -> non-zero exit, cleartext preserved!
      mode = 'cc-skipped';
      let failedSkipped = null;
      try {
        await runWorkflowScript();
      } catch (err) {
        failedSkipped = err;
      }
      expect(failedSkipped).toBeTruthy();
      expect(fs.readFileSync(rulesFile, 'utf8')).toBe(initialRulesVr);

      // Case C: Server stages with 200 -> strips BOTH [VALIDATE_1] and [CODECHECK_2]
      receivedBodies.length = 0;
      mode = '200';
      await runWorkflowScript();

      const afterSanitize = fs.readFileSync(rulesFile, 'utf8');
      expect(afterSanitize).not.toContain('[x] Secret Choice');
      expect(afterSanitize).not.toContain('entity Books { key ID : Integer; }');
      expect(afterSanitize).toContain('[ ] Secret Choice');
      expect(afterSanitize).toContain('###ReferenceSolution\n@stored-in-ims');
      expect(fs.readFileSync(ghOutput, 'utf8')).toContain('modified=1');
      expect(receivedBodies.every((r) => r.body.stageIfMissing === true)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
