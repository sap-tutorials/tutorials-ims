// test/unit/3483-stage-rules-vr-isolation.test.js
//
// Issue #3483 — Pre-merge single-repo `rules.vr` edits (from SAGE or PR branches)
// must NEVER mutate live Production grading tables (`TutorialValidationRules`,
// `ValidateAnswerSpecs`, `CodeCheckSpecs`, `TutorialGradingContext`).
//
// Verifies:
//   1. `executeSaveRulesVrAnswers` stages into `StagedRulesVrAnswers` while leaving
//      live Production rows untouched; `executeHydrateRulesVr` overlays staged edits.
//   2. Anonymous Production `/content/validate-rule` continues grading against live
//      Production rows, while author-gated `POST /author/validate-rule-qa` and
//      `channel: 'qa'` on `POST /api/validate-answer` grade against staged rows.
//   3. `stageOnly: true` on all three publish endpoints stages for already-published
//      tutorials without touching live tables, and Production publish (no `stageOnly`)
//      promotes staged answers (staged-over-live precedence) and deletes staged rows.
//   4. `GET /content/staged-rules-vr-slugs` and `DELETE /content/staged-rules-vr/:slug`
//      support answer-only PR promotion and unmerged-PR cleanup.
//   5. Reverted wording fallback: if an author stages a wording change and later
//      reverts `rules.vr` back to `main`'s wording, Production publish falls back
//      to the matching live fingerprint and cleans up stale staged rows.
//   6. `.github/workflows/tutorial-pr.yml.template` sends `stageOnly: true` on sync
//      and includes the `cleanup-staged-rules` job on unmerged PR close.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import cds from '@sap/cds';
import {
  STORED_IN_IMS_SENTINEL,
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

describe('#3483 — QA-isolated staging for single-repo rules.vr answers', () => {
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

  it('SAGE executeSaveRulesVrAnswers stages answers without mutating live Production tables, hydrates staged edits, and isolates Prod vs QA grading', async () => {
    const slug = 'isolated-sage-3483';
    const tutId = await seedLiveTutorial(slug);
    const {
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      StagedRulesVrAnswers,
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

    // 1. Author saves in SAGE — strips cleartext and stages in StagedRulesVrAnswers
    const saved = await executeSaveRulesVrAnswers({ slug, rulesVrContent: newRulesVr });
    expect(saved.hadCleartextAnswers).toBe(true);
    expect(saved.sanitizedContent).toContain(STORED_IN_IMS_SENTINEL);
    expect(saved.sanitizedContent).not.toContain('[x]');
    expect(saved.sanitizedContent).not.toContain('QA Draft AI reference answer.');
    expect(saved.sanitizedContent).not.toContain('QaDraftBooks');

    // 2. Live Production tables are 100% UNCHANGED!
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

    // Staged table holds the draft answers
    const stagedAll = await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }));
    expect(stagedAll.length).toBeGreaterThanOrEqual(3);

    // 3. SAGE hydration overlays staged answers so author sees their latest draft
    const hydrated = await executeHydrateRulesVr({
      slug,
      rulesVrContent: saved.sanitizedContent,
    });
    expect(hydrated.hydratedContent).toContain('[x] QA Draft Answer');
    expect(hydrated.hydratedContent).toContain('[ ] Prod Answer');
    expect(hydrated.hydratedContent).toContain('QA Draft AI reference answer.');
    expect(hydrated.hydratedContent).toContain('entity QaDraftBooks { key ID : UUID; }');

    // 4. Anonymous Production grading STILL uses live Production answer!
    const prodCheckOld = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'Prod Answer' },
    });
    expect(prodCheckOld.correct).toBe(true);

    const prodCheckDraft = await checkValidationRulesForStep(db, {
      tutorialSlug: slug,
      stepNumber: 1,
      answers: { 'validate-1': 'QA Draft Answer' },
    });
    expect(prodCheckDraft.correct).toBe(false);

    // 5. Author-gated QA endpoint (/author/validate-rule-qa) rejects anon/learner and grades staged draft for Tutorial.Author!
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

    const qaAuthorRes = mockRes();
    await checkValidationRuleQaHandler(
      {
        user: makeUser('author-1', ['Tutorial.Author']),
        body: { tutorialSlug: slug, stepNumber: 1, answers: { 'validate-1': 'QA Draft Answer' } },
      },
      qaAuthorRes,
    );
    expect(qaAuthorRes.statusCode).toBe(200);
    expect(qaAuthorRes.jsonBody.correct).toBe(true);

    // 6. AI question loader & /api/validate-answer isolate Prod vs QA
    const liveLoaded = await defaultLoadQuestion(slug, 2, 'validate-2');
    expect(liveLoaded.correctAnswer).toBe('Live Production AI reference answer.');

    const qaLoaded = await defaultLoadQuestion(slug, 2, 'validate-2', { preferStaged: true });
    expect(qaLoaded.correctAnswer).toBe('QA Draft AI reference answer.');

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

    // Learner forging channel:'qa' STILL gets live Production reference answer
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

    // Tutorial.Author on QA gets staged draft reference answer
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

  it('stageOnly=true on PR sync isolates live Production tables and Production publish promotes staged answers over old live rows', async () => {
    const slug = 'pr-stage-promote-3483';
    const tutId = await seedLiveTutorial(slug);
    const {
      TutorialValidationRules,
      ValidateAnswerSpecs,
      CodeCheckSpecs,
      TutorialGradingContext,
      StagedRulesVrAnswers,
    } = cds.entities('com.sap.developers.ims');

    // 1. PR workflow syncs with stageOnly: true (renumbered step + changed answer)
    const vrStage = await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 2,
          questionId: 'validate-2',
          questionText: 'Updated PR question on step 2?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['New Correct', 'Old Option']),
          correctAnswer: 'New Correct',
          aiGrading: false,
        },
      ],
      { stageIfMissing: true, stageOnly: true },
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
          gradingContext: 'Staged PR grading context.',
          specs: [
            {
              stepNumber: 2,
              questionId: 'validate-2',
              questionText: 'Explain live CAP CQL.',
              correctAnswer: 'Promoted PR AI answer.',
              ruleType: 'exact-match',
              aiGrading: true,
            },
          ],
        },
      },
      aiStageRes,
    );
    expect(aiStageRes.statusCode).toBe(200);
    expect(aiStageRes.jsonBody.staged).toBe(true);

    const ccStageRes = mockRes();
    await codeCheckSpecPublishHandler(
      {
        body: {
          stageIfMissing: true,
          stageOnly: true,
          specs: [
            {
              slug,
              stepNumber: 3,
              goal: 'Write promoted Books entity.',
              language: 'cds',
              referenceSolution: 'entity PromotedBooks { key ID : UUID; }',
            },
          ],
        },
      },
      ccStageRes,
    );
    expect(ccStageRes.statusCode).toBe(200);
    expect(ccStageRes.jsonBody).toEqual({ upserted: 0, staged: 1, skipped: [] });

    // Live Production rows are STILL untouched before merge!
    const liveVrBefore = await db.run(
      SELECT.from(TutorialValidationRules).where({ tutorial_ID: tutId, stepNumber: 1 }),
    );
    expect(liveVrBefore[0].correctAnswer).toBe('Prod Answer');
    const liveGcBefore = await defaultLoadGradingContext(slug);
    expect(liveGcBefore).toBe('Live Production grading context.');
    const qaGcBefore = await defaultLoadGradingContext(slug, { preferStaged: true });
    expect(qaGcBefore).toBe('Staged PR grading context.');

    // GET /content/staged-rules-vr-slugs reports this slug for answer-only PR promotion
    const slugsRes = mockRes();
    await stagedRulesVrSlugsHandler({}, slugsRes);
    expect(slugsRes.statusCode).toBe(200);
    expect(slugsRes.jsonBody.slugs).toContain(slug);

    // 2. PR squash-merges -> Production publish sends sanitized (@stored-in-ims) sidecars (no stageOnly)
    const bulkRes = await replaceValidationRulesBulk(db, [
      {
        slug,
        rules: [
          {
            stepNumber: 2,
            questionId: 'validate-2',
            questionText: 'Updated PR question on step 2?',
            ruleType: 'single-choice',
            questionType: 'MCQ',
            choiceMode: 'single',
            options: JSON.stringify(['New Correct', 'Old Option']),
            correctAnswer: STORED_IN_IMS_SENTINEL,
            aiGrading: false,
          },
        ],
      },
    ]);
    expect(bulkRes.replaced).toBe(1);
    expect(bulkRes.mismatched).toBeUndefined();

    const aiPubRes = mockRes();
    await publishValidateAnswerSpecs(
      {
        body: {
          slug,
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
              goal: 'Write promoted Books entity.',
              language: 'cds',
              referenceSolution: STORED_IN_IMS_SENTINEL,
            },
          ],
        },
      },
      ccPubRes,
    );
    expect(ccPubRes.statusCode).toBe(200);
    expect(ccPubRes.jsonBody.upserted).toBe(1);

    // 3. Live Production tables now carry the promoted answers and StagedRulesVrAnswers is empty!
    const liveVrAfter = await db.run(
      SELECT.from(TutorialValidationRules).where({ tutorial_ID: tutId }),
    );
    expect(liveVrAfter).toHaveLength(1);
    expect(liveVrAfter[0].stepNumber).toBe(2);
    expect(liveVrAfter[0].correctAnswer).toBe('New Correct');

    const liveAiAfter = await db.run(
      SELECT.one
        .from(ValidateAnswerSpecs)
        .where({ tutorial_ID: tutId, stepNumber: 2, questionId: 'validate-2' }),
    );
    expect(liveAiAfter.correctAnswer).toBe('Promoted PR AI answer.');

    const liveGcAfter = await db.run(
      SELECT.one.from(TutorialGradingContext).where({ tutorial_ID: tutId }),
    );
    expect(liveGcAfter.context).toBe('Staged PR grading context.');

    const liveCcAfter = await db.run(
      SELECT.one.from(CodeCheckSpecs).where({ tutorial_ID: tutId, stepNumber: 3 }),
    );
    expect(liveCcAfter.referenceSolution).toBe('entity PromotedBooks { key ID : UUID; }');

    const remainingStaged = await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }));
    expect(remainingStaged).toHaveLength(0);
  });

  it('discards staged rows on unmerged PR close and falls back to live fingerprint when staged wording is reverted', async () => {
    const slug = 'discard-and-revert-3483';
    const tutId = await seedLiveTutorial(slug);
    const { TutorialValidationRules, StagedRulesVrAnswers } = cds.entities(
      'com.sap.developers.ims',
    );

    // Stage an experimental wording + answer edit
    await replaceValidationRulesForSlug(
      db,
      slug,
      [
        {
          stepNumber: 1,
          questionId: 'validate-1',
          questionText: 'Experimental wording never merged?',
          ruleType: 'single-choice',
          questionType: 'MCQ',
          choiceMode: 'single',
          options: JSON.stringify(['Exp A', 'Exp B']),
          correctAnswer: 'Exp B',
          aiGrading: false,
        },
      ],
      { stageOnly: true },
    );
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(1);

    // Case A: Author reverts rules.vr back to main's wording and merges a markdown-only PR ->
    // Production publish matches live fingerprint, keeps 'Prod Answer', and clears stale staged row!
    const revertPub = await replaceValidationRulesForSlug(db, slug, [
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
    ]);
    expect(revertPub.ok).toBe(true);
    const liveAfterRevert = await db.run(
      SELECT.one
        .from(TutorialValidationRules)
        .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
    );
    expect(liveAfterRevert.correctAnswer).toBe('Prod Answer');
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(0);

    // Case B: Unmerged PR close invokes DELETE /content/staged-rules-vr/:slug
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
      { stageOnly: true },
    );
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(1);

    const discardRes = mockRes();
    await discardStagedRulesVrHandler({ params: { slug } }, discardRes);
    expect(discardRes.statusCode).toBe(200);
    expect(discardRes.jsonBody).toEqual({ ok: true, slug });
    expect(await db.run(SELECT.from(StagedRulesVrAnswers).where({ slug }))).toHaveLength(0);

    // Live Production row remained intact throughout
    const liveFinal = await db.run(
      SELECT.one
        .from(TutorialValidationRules)
        .where({ tutorial_ID: tutId, stepNumber: 1, questionId: 'validate-1' }),
    );
    expect(liveFinal.correctAnswer).toBe('Prod Answer');
  });

  it('tutorial-pr.yml.template passes stageOnly: true on PR sync and cleans up staged rows on unmerged PR close', () => {
    const tplPath = path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template');
    const raw = fs.readFileSync(tplPath, 'utf8');
    expect(raw).toMatch(/types:\s*\[opened,\s*synchronize,\s*reopened,\s*closed\]/);
    expect(raw).toContain('stageIfMissing: true, stageOnly: true');
    expect(raw).toContain('cleanup-staged-rules:');
    expect(raw).toContain('/content/staged-rules-vr/');
  });
});
