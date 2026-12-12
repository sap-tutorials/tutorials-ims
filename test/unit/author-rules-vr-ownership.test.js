// test/unit/author-rules-vr-ownership.test.js
//
// Issue #3423 — AuthorService and AuthorSageService must enforce tutorial
// ownership on both `hydrateRulesVr` and `saveRulesVrAnswers` in all principal
// modes (`legacy`, `capture`, `strict`), allowing `Admin` bypass on
// AuthorService and returning 404 for unknown slugs.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import cds from '@sap/cds';

const project = cds.test('serve', '--project', '.', '--in-memory');

const ALICE_ID = 'aaaaaaaa-3423-4000-8000-000000000001';
const BOB_ID = 'aaaaaaaa-3423-4000-8000-000000000002';
const ADMIN_ID = 'aaaaaaaa-3423-4000-8000-000000000003';
const T_ALICE_ID = 'bbbbbbbb-3423-4000-8000-000000000001';
const T_BOB_ID = 'bbbbbbbb-3423-4000-8000-000000000002';

const SAMPLE_CLEARTEXT = `[VALIDATE_1]
###Rule
single-choice

###Question
Which role gates AuthorService?

###Match
[x] Tutorial.Author
[ ] Anonymous
[VALIDATE_1]
`;

const SAMPLE_SANITIZED = `[VALIDATE_1]
###Rule
single-choice

###Question
Which role gates AuthorService?

###Match
@stored-in-ims
[ ] Tutorial.Author
[ ] Anonymous
[VALIDATE_1]
`;

beforeEach(async () => {
  const { Users, Tutorials, TutorialMeta, TutorialValidationRules } =
    cds.entities('com.sap.developers.ims');

  await DELETE.from(TutorialValidationRules).where({ tutorial_ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(TutorialMeta).where({ tutorial_ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(Tutorials).where({ ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(Users).where({ ID: { in: [ALICE_ID, BOB_ID, ADMIN_ID] } });

  await INSERT.into(Users).entries([
    {
      ID: ALICE_ID,
      uuid: ALICE_ID,
      sapId: 'author',
      legacyId: 342301,
      email: 'alice-3423@test.example',
      displayName: 'Alice Author',
    },
    {
      ID: BOB_ID,
      uuid: BOB_ID,
      sapId: 'bob-3423',
      legacyId: 342302,
      email: 'bob-3423@test.example',
      displayName: 'Bob Author',
    },
    {
      ID: ADMIN_ID,
      uuid: ADMIN_ID,
      sapId: 'admin',
      legacyId: 342303,
      email: 'admin-3423@test.example',
      displayName: 'Platform Admin',
    },
  ]);

  await INSERT.into(Tutorials).entries([
    {
      ID: T_ALICE_ID,
      slug: 'vr-alice-owned',
      title: 'Alice Owned Tutorial',
      status: 'ACTIVE',
      author_ID: ALICE_ID,
    },
    {
      ID: T_BOB_ID,
      slug: 'vr-bob-owned',
      title: 'Bob Owned Tutorial',
      status: 'ACTIVE',
      author_ID: BOB_ID,
    },
  ]);

  await INSERT.into(TutorialMeta).entries([
    {
      ID: 'cccccccc-3423-4000-8000-000000000001',
      tutorial_ID: T_ALICE_ID,
      owner: 'Alice Author',
      ownerEmail: 'alice-3423@test.example',
      monitoredStatus: 'ACTIVE',
      legacyId: 342311,
    },
    {
      ID: 'cccccccc-3423-4000-8000-000000000002',
      tutorial_ID: T_BOB_ID,
      owner: 'Bob Author',
      ownerEmail: 'bob-3423@test.example',
      monitoredStatus: 'ACTIVE',
      legacyId: 342312,
    },
  ]);

  await INSERT.into(TutorialValidationRules).entries([
    {
      tutorial_ID: T_BOB_ID,
      stepNumber: 1,
      questionId: 'validate-1',
      questionText: 'Which role gates AuthorService?',
      ruleType: 'single-choice',
      questionType: 'MCQ',
      choiceMode: 'single',
      options: JSON.stringify(['Tutorial.Author', 'Anonymous']),
      correctAnswer: 'Tutorial.Author',
      aiGrading: false,
    },
  ]);
});

afterEach(async () => {
  delete process.env.PROVIDER_PRINCIPAL_MODE;
  const { Users, Tutorials, TutorialMeta, TutorialValidationRules } =
    cds.entities('com.sap.developers.ims');
  await DELETE.from(TutorialValidationRules).where({ tutorial_ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(TutorialMeta).where({ tutorial_ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(Tutorials).where({ ID: { in: [T_ALICE_ID, T_BOB_ID] } });
  await DELETE.from(Users).where({ ID: { in: [ALICE_ID, BOB_ID, ADMIN_ID] } });
});

describe('#3423 — AuthorService & AuthorSageService rules.vr ownership checks', () => {
  describe.each(['legacy', 'capture', 'strict'])('AuthorService in %s mode', (mode) => {
    beforeEach(() => {
      process.env.PROVIDER_PRINCIPAL_MODE = mode;
    });

    it('rejects non-owner with 403 on hydrateRulesVr and saveRulesVrAnswers without leaking or mutating answers', async () => {
      const { POST } = project;

      const hydRes = await POST(
        '/author/AuthorService.hydrateRulesVr',
        { slug: 'vr-bob-owned', rulesVrContent: SAMPLE_SANITIZED },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydRes.status).toBe(403);
      expect(String(hydRes.data?.error?.message ?? '')).toMatch(/[Nn]ot the owner/);
      expect(JSON.stringify(hydRes.data ?? {})).not.toContain('[x] Tutorial.Author');

      const saveRes = await POST(
        '/author/AuthorService.saveRulesVrAnswers',
        {
          slug: 'vr-bob-owned',
          rulesVrContent: SAMPLE_CLEARTEXT.replace('[x] Tutorial.Author', '[ ] Tutorial.Author').replace('[ ] Anonymous', '[x] Anonymous'),
        },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveRes.status).toBe(403);
      expect(String(saveRes.data?.error?.message ?? '')).toMatch(/[Nn]ot the owner/);

      const { TutorialValidationRules } = cds.entities('com.sap.developers.ims');
      const bobRule = await SELECT.one
        .from(TutorialValidationRules)
        .columns('correctAnswer')
        .where({ tutorial_ID: T_BOB_ID, stepNumber: 1, questionId: 'validate-1' });
      expect(bobRule?.correctAnswer).toBe('Tutorial.Author');
    });

    it('allows owner on both saveRulesVrAnswers and hydrateRulesVr', async () => {
      const { POST } = project;

      const saveRes = await POST(
        '/author/AuthorService.saveRulesVrAnswers',
        { slug: 'vr-alice-owned', rulesVrContent: SAMPLE_CLEARTEXT },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveRes.status).toBe(200);
      expect(saveRes.data?.sanitizedContent).toContain('@stored-in-ims');

      const hydRes = await POST(
        '/author/AuthorService.hydrateRulesVr',
        { slug: 'vr-alice-owned', rulesVrContent: saveRes.data.sanitizedContent },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydRes.status).toBe(200);
      expect(hydRes.data?.hydratedContent).toContain('[x] Tutorial.Author');
    });

    it('returns 404 on unknown slug for both actions', async () => {
      const { POST } = project;

      const hydRes = await POST(
        '/author/AuthorService.hydrateRulesVr',
        { slug: 'does-not-exist-3423', rulesVrContent: '' },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydRes.status).toBe(404);

      const saveRes = await POST(
        '/author/AuthorService.saveRulesVrAnswers',
        { slug: 'does-not-exist-3423', rulesVrContent: SAMPLE_CLEARTEXT },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveRes.status).toBe(404);
    });
  });

  it('allows Admin role bypass on AuthorService for non-owned tutorials', async () => {
    const { POST } = project;

    const hydRes = await POST(
      '/author/AuthorService.hydrateRulesVr',
      { slug: 'vr-bob-owned', rulesVrContent: SAMPLE_SANITIZED },
      { auth: { username: 'admin', password: 'admin' }, validateStatus: () => true },
    );
    expect(hydRes.status).toBe(200);
    expect(hydRes.data?.hydratedContent).toContain('[x] Tutorial.Author');

    const saveRes = await POST(
      '/author/AuthorService.saveRulesVrAnswers',
      { slug: 'vr-bob-owned', rulesVrContent: SAMPLE_CLEARTEXT },
      { auth: { username: 'admin', password: 'admin' }, validateStatus: () => true },
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.data?.savedValidationRules).toBe(1);
  });

  describe.each(['legacy', 'capture', 'strict'])('AuthorSageService in %s mode', (mode) => {
    beforeEach(() => {
      process.env.PROVIDER_PRINCIPAL_MODE = mode;
    });

    it('rejects non-owner with 403 on both hydrateRulesVr and saveRulesVrAnswers, allows owner, and returns 404 for unknown slug', async () => {
      const { POST } = project;

      const hydOther = await POST(
        '/author/AuthorSageService.hydrateRulesVr',
        { slug: 'vr-bob-owned', rulesVrContent: SAMPLE_SANITIZED },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydOther.status).toBe(403);

      const saveOther = await POST(
        '/author/AuthorSageService.saveRulesVrAnswers',
        { slug: 'vr-bob-owned', rulesVrContent: SAMPLE_CLEARTEXT },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveOther.status).toBe(403);

      const saveOwn = await POST(
        '/author/AuthorSageService.saveRulesVrAnswers',
        { slug: 'vr-alice-owned', rulesVrContent: SAMPLE_CLEARTEXT },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveOwn.status).toBe(200);

      const hydOwn = await POST(
        '/author/AuthorSageService.hydrateRulesVr',
        { slug: 'vr-alice-owned', rulesVrContent: saveOwn.data.sanitizedContent },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydOwn.status).toBe(200);
      expect(hydOwn.data?.hydratedContent).toContain('[x] Tutorial.Author');

      const hydUnknown = await POST(
        '/author/AuthorSageService.hydrateRulesVr',
        { slug: 'unknown-sage-3423', rulesVrContent: '' },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(hydUnknown.status).toBe(404);

      const saveUnknown = await POST(
        '/author/AuthorSageService.saveRulesVrAnswers',
        { slug: 'unknown-sage-3423', rulesVrContent: SAMPLE_CLEARTEXT },
        { auth: { username: 'author', password: '' }, validateStatus: () => true },
      );
      expect(saveUnknown.status).toBe(404);
    });
  });
});
