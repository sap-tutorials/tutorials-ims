// test/unit/3483-stage-rules-vr-isolation.test.js
//
// Issue #3483 — Pre-merge single-repo `rules.vr` edits (from SAGE or PR branches)
// must NEVER mutate live Production grading tables (`TutorialValidationRules`,
// `ValidateAnswerSpecs`, `CodeCheckSpecs`, `TutorialGradingContext`) and must
// NEVER be promoted by unrelated Production publishes while a PR is still open.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cds from '@sap/cds';
import {
  STORED_IN_IMS_SENTINEL,
  extractStageRev,
  executeSaveRulesVrAnswers,
  executeHydrateRulesVr,
} from '../../packages/core/rules-vr-ops.js';
import {
  replaceValidationRulesForSlug,
  replaceValidationRulesBulk,
  stagedRulesVrSlugsHandler,
  discardStagedRulesVrHandler,
} from '../../srv/lib/validation-rules-publish.js';
import { publishValidateAnswerSpecs } from '../../srv/lib/validate-answer-spec-publish.js';
import { codeCheckSpecPublishHandler } from '../../srv/lib/code-check-spec-publish.js';
import {
  checkValidationRulesForStep,
  checkValidationRuleQaHandler,
} from '../../srv/lib/check-validation-rule-handler.js';
import { defaultLoadQuestion } from '../../srv/lib/validate-answer-question-loader.js';
import { defaultLoadGradingContext } from '../../srv/lib/grading-context-loader.js';
import {
  makeValidateAnswerHandler,
  _resetRateLimitForTest,
} from '../../srv/lib/validate-answer-handler.js';
import { parseRulesVrEnriched } from '../../scripts/parsers/rules.ts';
import { selectStagedPromotionSlugs } from '../../scripts/publish-content.ts';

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
    headers: {},
    jsonBody: null,
    set(k, v) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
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

function makeUser(id, roles = []) {
  const roleSet = new Set(roles);
  return {
    id,
    is: (r) => roleSet.has(r),
  };
}

describe('#3483 — QA-isolated staging & stageRev-locked promotion for single-repo rules.vr', () => {
  let db;

  beforeAll(async () => {
    await cds.deploy(path.join(process.cwd(), 'db', 'schema.cds')).to('sqlite::memory:');
    db = cds.db;
  });

  beforeEach(async () => {
    _resetRateLimitForTest();
    const {
      Tutorials,
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      TutorialGradingContext,
      StagedRulesVrAnswers,
      ChatSettings,
      ValidateAnswerSubmissions,
    } = cds.entities('com.sap.developers.ims');
    await DELETE.from(StagedRulesVrAnswers);
    await DELETE.from(TutorialValidationRules);
    await DELETE.from(ValidateAnswerSpecs);
    await DELETE.from(CodeCheckSpecs);
    await DELETE.from(TutorialGradingContext);
    await DELETE.from(ValidateAnswerSubmissions);
    await DELETE.from(ChatSettings);
    await DELETE.from(Tutorials);
  });

  async function seedLiveTutorial(slug) {
    const {
      Tutorials,
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      TutorialGradingContext,
    } = cds.entities('com.sap.developers.ims');
    const tutId = cds.utils.uuid();
    await db.run(INSERT.into(Tutorials).entries({ ID: tutId, slug, title: `Tutorial ${slug}` }));
    await db.run(
      INSERT.into(TutorialValidationRules).entries([
        {
          tutorial_ID: tutId,
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which option is live in Production?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
          correctAnswer: 'Prod Answer',
          aiGrading: false,
        },
        {
          tutorial_ID: tutId,
          stepNumber: 2,
          questionId: 'validate-2',
          questionText: 'Explain live CAP CQL.',
          ruleType: 'exact-match',
          questionType: 'TEXT',
          choiceMode: null,
          options: null,
          correctAnswer: null,
          aiGrading: true,
        },
      ]),
    );
    await db.run(
      INSERT.into(ValidateAnswerSpecs).entries({
        tutorial_ID: tutId,
        stepNumber: 2,
        questionId: 'validate-2',
        questionText: 'Explain live CAP CQL.',
        correctAnswer: 'Live Production AI reference answer.',
        ruleType: 'exact-match',
        aiGrading: true,
        videoContext: null,
      }),
    );
    await db.run(
      INSERT.into(CodeCheckSpecs).entries({
        tutorial_ID: tutId,
        stepNumber: 3,
        goal: 'Write live Books entity.',
        language: 'cds',
        hints: null,
        allowFileUpload: false,
        files: null,
        referenceSolution: 'entity LiveBooks { key ID : Integer; }',
        hasReference: true,
      }),
    );
    await db.run(
      INSERT.into(TutorialGradingContext).entries({
        tutorial_ID: tutId,
        context: 'Live Production grading context.',
      }),
    );
    return tutId;
  }

  it('SAGE executeSaveRulesVrAnswers stamps # @ims-stage, isolates live Production tables, and gates QA grading by role', async () => {
    const slug = 'isolated-sage-3483';
    const tutId = await seedLiveTutorial(slug);
    const {
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      ChatSettings,
    } = cds.entities('com.sap.developers.ims');

    const newRulesVr = `[VALIDATE_1]
###Rule
single-choice

###Question
Which option is live in Production?

###Match
[ ] Prod Answer
[x] QA Draft Answer
[VALIDATE_1]

[VALIDATE_2]
###Rule
exact-match
###Grading
ai-judged

###Question
Explain live CAP CQL.

###Match
QA Draft AI reference answer.
[VALIDATE_2]

[CODECHECK_3]
###Goal
Write QA draft Books entity.

###Language
cds

###ReferenceSolution
entity QaDraftBooks { key ID : UUID; }
`;

    // 1. Author saves in SAGE -> strips cleartext, stamps # @ims-stage: <rev>, writes ONLY to StagedRulesVrAnswers
    const saved = await executeSaveRulesVrAnswers({ slug, rulesVrContent: newRulesVr });
    expect(saved.hadCleartextAnswers).toBe(true);
    expect(saved.sanitizedContent).toContain(STORED_IN_IMS_SENTINEL);
    expect(saved.sanitizedContent).not.toContain('[x]');
    const rev = extractStageRev(saved.sanitizedContent);
    expect(rev).toMatch(/^[a-f0-9]{16}$/);

    // Live Production tables are 100% unchanged!
    const liveVr = await db.run(
      SELECT.one
        .from(TutorialValidationRules)
        .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
    );
    expect(liveVr.correctAnswer).toBe('Prod Answer');

    const liveAi = await db.run(
      SELECT.one
        .from(ValidateAnswerSpecs)
        .where({ tutorial_ID: tutId, stepNumber: 2, questionId: 'validate-2' }),
    );
    expect(liveAi.correctAnswer).toBe('Live Production AI reference answer.');

    const liveCc = await db.run(
      SELECT.one.from(CodeCheckSpecs).where({ tutorial_ID: tutId, stepNumber: 3 }),
    );
    expect(liveCc.referenceSolution).toBe('entity LiveBooks { key ID : Integer; }');

    // 2. SAGE hydration returns staged answers and strips the internal # @ims-stage header
    const hydrated = await executeHydrateRulesVr({
      slug,
      rulesVrContent: saved.sanitizedContent,
    });
    expect(hydrated.hydratedContent).not.toContain('@ims-stage');
    expect(hydrated.hydratedContent).toContain('[x] QA Draft Answer');
    expect(hydrated.hydratedContent).toContain('QA Draft AI reference answer.');
    expect(hydrated.hydratedContent).toContain('entity QaDraftBooks { key ID : UUID; }');

    // 3. Anonymous Production grading uses live Production answer; QA author endpoint uses staged answer
    const prodOld = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'Prod Answer' },
    });
    expect(prodOld.correct).toBe(true);

    const prodDraft = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'QA Draft Answer' },
    });
    expect(prodDraft.correct).toBe(false);

    // checkValidationRuleQaHandler auth checks: 401 anon, 403 learner, 200 Tutorial.Author, 200 Admin
    const anonRes = mockRes();
    await checkValidationRuleQaHandler(
      { body: { tutorialSlug: slug, stepNumber: 1, answers: { 'validate-1': 'QA Draft Answer' } } },
      anonRes,
    );
    expect(anonRes.statusCode).toBe(401);

    const learnerRes = mockRes();
    await checkValidationRuleQaHandler(
      {
        user: makeUser('learner-1', ['User']),
        body: { tutorialSlug: slug, stepNumber: 1, answers: { 'validate-1': 'QA Draft Answer' } },
      },
      learnerRes,
    );
    expect(learnerRes.statusCode).toBe(403);

    const authorRes = mockRes();
    await checkValidationRuleQaHandler(
      {
        user: makeUser('author-1', ['Tutorial.Author']),
        body: { tutorialSlug: slug, stepNumber: 1, answers: { 'validate-1': 'QA Draft Answer' } },
      },
      authorRes,
    );
    expect(authorRes.statusCode).toBe(200);
    expect(authorRes.jsonBody.correct).toBe(true);

    const adminRes = mockRes();
    await checkValidationRuleQaHandler(
      {
        user: makeUser('admin-1', ['Admin']),
        body: { tutorialSlug: slug, stepNumber: 1, answers: { 'validate-1': 'QA Draft Answer' } },
      },
      adminRes,
    );
    expect(adminRes.statusCode).toBe(200);
    expect(adminRes.jsonBody.correct).toBe(true);

    // 4. POST /api/validate-answer honors channel:'qa' ONLY for Tutorial.Author / Admin
    await db.run(
      INSERT.into(ChatSettings).entries({
        ID: cds.utils.uuid(),
        validateAnswerEnabled: true,
        gradingContextEnabled: false,
      }),
    );
    const seenPrompts = [];
    const handler = makeValidateAnswerHandler({
      callModel: vi.fn(async ({ user }) => {
        seenPrompts.push(user);
        return { verdict: { verdict: 'pass', summary: 'ok' } };
      }),
      loadQuestion: defaultLoadQuestion,
      loadGradingContext: defaultLoadGradingContext,
    });

    const forgedRes = mockRes();
    await handler(
      {
        user: makeUser('learner-2', ['User']),
        body: {
          tutorialSlug: slug,
          stepNumber: 2,
          questionId: 'validate-2',
          submittedAnswer: 'my answer',
          channel: 'qa',
        },
      },
      forgedRes,
    );
    expect(forgedRes.statusCode).toBe(200);
    expect(seenPrompts[0]).toContain('Live Production AI reference answer.');

    const authorAiRes = mockRes();
    await handler(
      {
        user: makeUser('author-2', ['Tutorial.Author']),
        body: {
          tutorialSlug: slug,
          stepNumber: 2,
          questionId: 'validate-2',
          submittedAnswer: 'my answer',
          channel: 'qa',
        },
      },
      authorAiRes,
    );
    expect(authorAiRes.statusCode).toBe(200);
    expect(seenPrompts[1]).toContain('QA Draft AI reference answer.');
  });

  it('unrelated Production publish while a PR is OPEN does NOT promote staged answers or delete them; matching stageRev after merge DOES promote & clean up', async () => {
    const slug = 'open-pr-isolation-3483';
    const tutId = await seedLiveTutorial(slug);
    const prStageRev = 'aaaa1111bbbb2222';
    const {
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      TutorialGradingContext,
      StagedRulesVrAnswers,
    } = cds.entities('com.sap.developers.ims');

    // 1. Open PR stages answer-only edits (same wording -> identical fingerprint as main!)
    const vrStage = await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which option is live in Production?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
          correctAnswer: 'QA Draft Answer',
          aiGrading: false,
        },
      ],
      { stageIfMissing: true, stageOnly: true, stageRev: prStageRev },
    );
    expect(vrStage.ok).toBe(true);
    expect(vrStage.staged).toBe(true);

    const aiStageRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
          stageIfMissing: true,
          stageOnly: true,
          stageRev: prStageRev,
          gradingContext: 'Open PR grading context.',
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain live CAP CQL.',
              correctAnswer: 'Open PR AI answer.',
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiStageRes,
    );
    expect(aiStageRes.statusCode).toBe(200);

    const ccStageRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          stageIfMissing: true,
          stageOnly: true,
          stageRev: prStageRev,
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Write live Books entity.',
              language: 'cds',
              referenceSolution: 'entity OpenPrBooks { key ID : UUID; }',
            },
          ],
        },
      },
      ccStageRes,
    );
    expect(ccStageRes.statusCode).toBe(200);

    // 2. UNRELATED Production full rebuild runs on `main` while PR is STILL OPEN (no stageRev or old stageRev!)
    const unrelatedBulk = await replaceValidationRulesBulk(db, [
      {
        slug,
        stageRev: '0000111122223333', // old merged rev on main — does NOT match open PR!
        rules: [
          {
            stepNumber: 1,
            questionId: 'validate-1',
            questionText: 'Which option is live in Production?',
            ruleType: 'single-choice',
            questionType: 'MCQ',
            choiceMode: 'single',
            options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
            correctAnswer: STORED_IN_IMS_SENTINEL,
            aiGrading: false,
          },
        ],
      },
    ]);
    expect(unrelatedBulk.replaced).toBe(1);

    const unrelatedAiRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
          gradingContext: 'Live Production grading context.',
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain live CAP CQL.',
              correctAnswer: STORED_IN_IMS_SENTINEL,
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      unrelatedAiRes,
    );
    expect(unrelatedAiRes.statusCode).toBe(200);

    const unrelatedCcRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Write live Books entity.',
              language: 'cds',
              referenceSolution: STORED_IN_IMS_SENTINEL,
            },
          ],
        },
      },
      unrelatedCcRes,
    );
    expect(unrelatedCcRes.statusCode).toBe(200);

    // Live Production rows STILL hold the old Production answers!
    expect(
      (
        await db.run(
          SELECT.one
            .from(TutorialValidationRules)
            .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
        )
      ).correctAnswer,
    ).toBe('Prod Answer');
    expect(
      (
        await db.run(
          SELECT.one
            .from(ValidateAnswerSpecs)
            .where({ tutorial_ID: tutId, stepNumber: 2, questionId: 'validate-2' }),
        )
      ).correctAnswer,
    ).toBe('Live Production AI reference answer.');
    expect(
      (await db.run(SELECT.one.from(CodeCheckSpecs).where({ tutorial_ID: tutId, stepNumber: 3 })))
        .referenceSolution,
    ).toBe('entity LiveBooks { key ID : Integer; }');
    expect(
      (await db.run(SELECT.one.from(TutorialGradingContext).where({ tutorial_ID: tutId }))).context,
    ).toBe('Live Production grading context.');

    // AND open PR's StagedRulesVrAnswers were PRESERVED intact!
    const stagedStillThere = await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }));
    expect(stagedStillThere.length).toBeGreaterThanOrEqual(4);
    const slugsFeed = mockRes();
    await stagedRulesVrSlugsHandler({}, slugsFeed);
    expect(slugsFeed.jsonBody.stageRevs[slug]).toBe(prStageRev);

    // 3. Now PR IS squash-merged to main -> main's sidecar carries `stageRev: prStageRev`!
    const mergedBulk = await replaceValidationRulesBulk(db, [
      {
        slug,
        stageRev: prStageRev,
        rules: [
          {
            stepNumber: 1,
            questionId: 'validate-1',
            questionText: 'Which option is live in Production?',
            ruleType: 'single-choice',
            questionType: 'MCQ',
            choiceMode: 'single',
            options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
            correctAnswer: STORED_IN_IMS_SENTINEL,
            aiGrading: false,
          },
        ],
      },
    ]);
    expect(mergedBulk.replaced).toBe(1);

    const mergedAiRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
          stageRev: prStageRev,
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain live CAP CQL.',
              correctAnswer: STORED_IN_IMS_SENTINEL,
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      mergedAiRes,
    );
    expect(mergedAiRes.statusCode).toBe(200);

    const mergedCcRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Write live Books entity.',
              language: 'cds',
              referenceSolution: STORED_IN_IMS_SENTINEL,
              stageRev: prStageRev,
            },
          ],
        },
      },
      mergedCcRes,
    );
    expect(mergedCcRes.statusCode).toBe(200);

    // All three live Production tables + grading context now reflect the merged PR, and ALL staged rows (including STAGE_META) are cleaned up!
    expect(
      (
        await db.run(
          SELECT.one
            .from(TutorialValidationRules)
            .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
        )
      ).correctAnswer,
    ).toBe('QA Draft Answer');
    expect(
      (
        await db.run(
          SELECT.one
            .from(ValidateAnswerSpecs)
            .where({ tutorial_ID: tutId, stepNumber: 2, questionId: 'validate-2' }),
        )
      ).correctAnswer,
    ).toBe('Open PR AI answer.');
    expect(
      (await db.run(SELECT.one.from(TutorialGradingContext).where({ tutorial_ID: tutId }))).context,
    ).toBe('Open PR grading context.');
    expect(
      (await db.run(SELECT.one.from(CodeCheckSpecs).where({ tutorial_ID: tutId, stepNumber: 3 })))
        .referenceSolution,
    ).toBe('entity OpenPrBooks { key ID : UUID; }');
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(0);
  });

  it('clears stale staged rows when a PR removes AI/CodeCheck/all questions and does not fall back to deleted live rows on QA or cause false orderChanged', async () => {
    const slug = 'empty-and-delete-3483';
    await seedLiveTutorial(slug);
    const { StagedRulesVrAnswers } = cds.entities('com.sap.developers.ims');

    // Step 1: Stage MCQ + AI + CodeCheck
    await executeSaveRulesVrAnswers({
      slug,
      rulesVrContent: `[VALIDATE_1]
###Rule
single-choice
###Question
Which option is live in Production?
###Match
[ ] Prod Answer
[x] QA Draft Answer
[VALIDATE_1]

[VALIDATE_2]
###Rule
exact-match
###Grading
ai-judged
###Question
Explain live CAP CQL.
###Match
Staged AI answer
[VALIDATE_2]

[CODECHECK_3]
###Goal
Staged CC
###ReferenceSolution
entity StagedCC { key ID : Integer; }
`,
    });

    // Step 2: Author removes AI spec and CodeCheck in the same PR, keeping only MCQ
    await executeSaveRulesVrAnswers({
      slug,
      rulesVrContent: `[VALIDATE_1]
###Rule
single-choice
###Question
Which option is live in Production?
###Match
[ ] Prod Answer
[x] QA Draft Answer
[VALIDATE_1]
`,
    });

    // Stale AI & CodeCheck rows MUST be gone from StagedRulesVrAnswers!
    const stagedAiAfter = await db.run(
      SELECT.from(StagedRulesVrAnswers).where({ slug, artifactKind: 'VALIDATE_ANSWER_SPEC' }),
    );
    const stagedCcAfter = await db.run(
      SELECT.from(StagedRulesVrAnswers).where({ slug, artifactKind: 'CODECHECK_SPEC' }),
    );
    expect(stagedAiAfter).toHaveLength(0);
    expect(stagedCcAfter).toHaveLength(0);

    // QA loader must NOT fall back to the deleted live AI spec!
    expect(await defaultLoadQuestion(slug, 2, 'validate-2', { preferStaged: true })).toBeNull();
    // Hydration synthesis must NOT resurrect the deleted live AI or CodeCheck blocks!
    const synth = await executeHydrateRulesVr({ slug, rulesVrContent: '' });
    expect(synth.hydratedContent).toContain('[VALIDATE_1]');
    expect(synth.hydratedContent).not.toContain('[VALIDATE_2]');
    expect(synth.hydratedContent).not.toContain('[CODECHECK_3]');

    // Subsequent sentinel-only dryRun against the reduced staged set must NOT report false orderChanged!
    const dryCheck = await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which option is live in Production?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
          correctAnswer: STORED_IN_IMS_SENTINEL,
          aiGrading: false,
        },
      ],
      { stageOnly: true, dryRun: true },
    );
    expect(dryCheck.ok).toBe(true);
    expect(dryCheck.orderChanged).toBe(false);

    // Step 3: Author removes EVERY deterministic question too
    await executeSaveRulesVrAnswers({ slug, rulesVrContent: '' });
    const qaEmptyGrade = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'Prod Answer' },
      preferStaged: true,
    });
    expect(qaEmptyGrade.correct).toBe(false);
    // Live Production still grades normally!
    const prodStillWorks = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'Prod Answer' },
    });
    expect(prodStillWorks.correct).toBe(true);
  });

  it('selectStagedPromotionSlugs promotes ONLY merged slugs with matching stageRev and ignores open PRs; parseRulesVrEnriched extracts stageRev', () => {
    const parsed = parseRulesVrEnriched(`# @ims-stage: deadbeef01020304
[VALIDATE_1]
###Rule
single-choice
###Question
Test Q?
###Match
@stored-in-ims
[ ] Alpha
[ ] Beta
[VALIDATE_1]
`);
    expect(parsed.stageRev).toBe('deadbeef01020304');
    expect(parsed.map.get(1)).toHaveLength(1);

    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-promo-3483-'));
    try {
      // merged-slug: main's sidecar matches server stageRev
      fs.writeFileSync(
        path.join(tmpCache, 'merged-slug.validation-rules.json'),
        JSON.stringify({ slug: 'merged-slug', rules: [], stageRev: '1111222233334444' }),
      );
      // open-pr-slug: main's sidecar has NO stageRev (PR still open!)
      fs.writeFileSync(
        path.join(tmpCache, 'open-pr-slug.validation-rules.json'),
        JSON.stringify({ slug: 'open-pr-slug', rules: [] }),
      );
      // stale-rev-slug: main's sidecar has an older stageRev than the open PR
      fs.writeFileSync(
        path.join(tmpCache, 'stale-rev-slug.codecheck.json'),
        JSON.stringify({ slug: 'stale-rev-slug', specs: [], stageRev: '0000000011111111' }),
      );

      const selected = selectStagedPromotionSlugs({
        candidateSlugs: ['merged-slug', 'open-pr-slug', 'stale-rev-slug', 'untouched-slug'],
        serverStageRevs: {
          'merged-slug': '1111222233334444',
          'open-pr-slug': '9999888877776666',
          'stale-rev-slug': 'aaaabbbbccccdddd',
        },
        cacheDir: tmpCache,
      });
      expect(selected).toEqual(['merged-slug']);
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });

  it('discards staged rows via DELETE handler and falls back to live fingerprint on reverted wording', async () => {
    const slug = 'discard-and-revert-3483';
    const tutId = await seedLiveTutorial(slug);
    const { TutorialValidationRules, StagedRulesVrAnswers } = cds.entities(
      'com.sap.developers.ims',
    );
    const rev = 'fedcba9876543210';

    await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Experimental wording?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Exp A', 'Exp B']),
          correctAnswer: 'Exp B',
          aiGrading: false,
        },
      ],
      { stageOnly: true, stageRev: rev },
    );

    // Reverted wording with matching rev still resolves cleanly against live fallback and clears staging
    const revertPub = await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which option is live in Production?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
          correctAnswer: STORED_IN_IMS_SENTINEL,
          aiGrading: false,
        },
      ],
      { stageRev: rev },
    );
    expect(revertPub.ok).toBe(true);
    expect(
      (
        await db.run(
          SELECT.one
            .from(TutorialValidationRules)
            .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
        )
      ).correctAnswer,
    ).toBe('Prod Answer');
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(0);

    // Unmerged PR close invokes discardStagedRulesVrHandler
    await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Which option is live in Production?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Prod Answer', 'QA Draft Answer']),
          correctAnswer: 'QA Draft Answer',
          aiGrading: false,
        },
      ],
      { stageOnly: true, stageRev: rev },
    );
    const discardRes = mockRes();
    await discardStagedRulesVrHandler({ params: { slug } }, discardRes);
    expect(discardRes.statusCode).toBe(200);
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(0);
  });

  it('tutorial-pr.yml.template sends stageOnly+stageRev, stamps # @ims-stage, and wires safe cleanup-staged-rules + server auth', async () => {
    // 1. Execute the real embedded workflow Node script against a local HTTP server
    const scriptSource = extractWorkflowNodeScript();
    const received = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', () => {
        received.push({ url: req.url, body: JSON.parse(raw) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, staged: true, skipped: [] }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-stage-3483-'));
    const slugDir = path.join(tmpRoot, 'tutorials', 'demo-slug');
    const rulesFile = path.join(slugDir, 'rules.vr');
    const ghOutput = path.join(tmpRoot, 'gh-output.txt');
    fs.mkdirSync(slugDir, { recursive: true });
    fs.writeFileSync(
      rulesFile,
      `[VALIDATE_1]
###Rule
single-choice
###Question
Pick one?
###Match
[x] Right
[ ] Wrong
[VALIDATE_1]

[CODECHECK_2]
###Goal
Write entity
###ReferenceSolution
entity E { key ID : Integer; }
`,
      'utf8',
    );
    fs.writeFileSync(ghOutput, '', 'utf8');

    try {
      await execFileAsync(process.execPath, ['-e', scriptSource], {
        cwd: tmpRoot,
        env: {
          ...process.env,
          ALL_SLUGS: 'demo-slug',
          CAP_BASE_URL: `http://127.0.0.1:${port}`,
          CONTENT_STAGING_KEY: 'test-key',
          GITHUB_OUTPUT: ghOutput,
        },
        encoding: 'utf8',
      });

      expect(received.length).toBe(2);
      const rev0 = received[0].body.stageRev;
      expect(rev0).toMatch(/^[a-f0-9]{16}$/);
      for (const req of received) {
        expect(req.body.stageOnly).toBe(true);
        expect(req.body.stageIfMissing).toBe(true);
        expect(req.body.stageRev).toBe(rev0);
      }
      const written = fs.readFileSync(rulesFile, 'utf8');
      expect(extractStageRev(written)).toBe(rev0);
      expect(written).not.toContain('[x] Right');
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // 2. Verify workflow uses attributed github-actions[bot] identity and safe cleanup-staged-rules
    const tplRaw = fs.readFileSync(
      path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template'),
      'utf8',
    );
    expect(tplRaw).toContain('git config user.name "github-actions[bot]"');
    expect(tplRaw).toContain(
      'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"',
    );
    expect(tplRaw).not.toContain('sap-tutorials-bot@users.noreply.github.com');

    const cleanupSection = tplRaw.slice(
      tplRaw.indexOf('cleanup-staged-rules:'),
      tplRaw.indexOf('fork-rules-guard:'),
    );
    expect(cleanupSection).toContain('ref: ${{ github.event.pull_request.head.sha }}');
    expect(cleanupSection).toContain(
      "CAP_BASE_URL: ${{ secrets.CAP_BASE_URL || vars.CAP_BASE_URL || 'https://tutorial-system-prod-tutorials-srv.cfapps.eu10-005.hana.ondemand.com' }}",
    );
    expect(cleanupSection).toContain('git diff --name-only "$BASE_SHA...$HEAD_SHA"');
    expect(cleanupSection).not.toContain('|| true');

    // 3. Verify server.js mounts staged management routes behind contentAuthMiddleware
    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'srv', 'server.js'), 'utf8');
    expect(serverSrc).toMatch(
      /app\.get\('\/content\/staged-rules-vr-slugs',\s*contentAuthMiddleware,\s*stagedRulesVrSlugsHandler/,
    );
    expect(serverSrc).toMatch(
      /app\.delete\('\/content\/staged-rules-vr\/:slug',\s*contentStagingOrPublishAuthMiddleware,\s*discardStagedRulesVrHandler/,
    );
  });
});
