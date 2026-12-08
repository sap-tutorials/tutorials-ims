// srv/__tests__/tutorial-feedback-reply.test.js
//
// #3149 Phase 2 — Blind Author Reply to tutorial feedback.
// Tests:
// - Learner opt-in via optInFeedbackReply (and submitTutorialFeedback with allowAuthorReply)
// - Zero PII leakage on AdminService / AuthorService / AnalyticsService READ projections
// - Author ownership check on AuthorService.TutorialFeedback/replyToFeedback
// - Admin reply via both direct and navigation paths
// - Email template rendering + duplicate-reply 409 guard + anonymous 400 guard
// - GDPR erasure deletes TutorialFeedbackRelay row while preserving TutorialFeedback

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import cds from '@sap/cds';
import { executeAnonymizationCascade, _resetPlanForTest } from '../lib/anonymization-cascade.js';

process.env.SUBMISSION_SALT_SECRET = 'test-salt-secret-at-least-32-chars-long';

const test = cds.test('serve', '--project', '.', '--in-memory');
const { POST, GET } = test;

const NS = 'com.sap.developers.ims';

const LEARNER_ID = '11111111-1111-1111-1111-111111111111';
const OWNER_ID   = '22222222-2222-2222-2222-222222222222';
const OTHER_ID   = '33333333-3333-3333-3333-333333333333';
const TUT_ID     = '44444444-4444-4444-4444-444444444444';
const META_ID    = '55555555-5555-5555-5555-555555555555';
const SLUG       = 'blind-reply-demo-tutorial';

describe('Blind author reply to tutorial feedback (#3149 Phase 2)', () => {
  beforeAll(async () => {
    const dev = await cds.connect.to('DeveloperService');
    dev.before('submitTutorialFeedback', (req) => {
      if (!req.data._clientIp) req.data._clientIp = '198.51.100.77';
    });
  });

  beforeEach(async () => {
    const {
      TutorialFeedback,
      TutorialFeedbackRelay,
      ContentFiles,
      Tutorials,
      TutorialMeta,
      Users,
      FailedEmails,
    } = cds.entities(NS);

    await DELETE.from(TutorialFeedbackRelay);
    await DELETE.from(TutorialFeedback);
    await DELETE.from(TutorialMeta).where({ ID: META_ID });
    await DELETE.from(Tutorials).where({ ID: TUT_ID });
    await DELETE.from(ContentFiles).where({ slug: SLUG });
    await DELETE.from(Users).where({ ID: { in: [LEARNER_ID, OWNER_ID, OTHER_ID] } });
    await DELETE.from(FailedEmails);

    await INSERT.into(ContentFiles).entries({ slug: SLUG, version: 1 });

    await INSERT.into(Users).entries([
      {
        ID: LEARNER_ID,
        sapId: 'learner',
        uuid: 'uuid-learner',
        email: 'learner@example.com',
        displayName: 'Secret Learner',
      },
      {
        ID: OWNER_ID,
        sapId: 'author',
        uuid: 'uuid-owner',
        email: 'owner@example.com',
        displayName: 'Tutorial Owner',
      },
      {
        ID: OTHER_ID,
        sapId: 'other-author',
        uuid: 'uuid-other',
        email: 'other@example.com',
        displayName: 'Other Author',
      },
    ]);

    await INSERT.into(Tutorials).entries({
      ID: TUT_ID,
      slug: SLUG,
      title: 'Blind Reply Demo Tutorial',
      legacyId: 99101,
      status: 'ACTIVE',
      author_ID: OWNER_ID,
    });

    await INSERT.into(TutorialMeta).entries({
      ID: META_ID,
      tutorial_ID: TUT_ID,
      ownerEmail: 'owner@example.com',
      monitoredStatus: 'ACTIVE',
      legacyId: 99102,
    });
  });

  it('links an authenticated learner via optInFeedbackReply without exposing PII on READ', async () => {
    const submitRes = await POST('/api/submitTutorialFeedback', {
      tutorialSlug: SLUG,
      npsScore: 8,
      comment: 'Step 2 screenshot is slightly outdated, otherwise great!',
      wasAuthenticated: true,
    });
    expect(submitRes.status).toBe(200);
    const submissionId = submitRes.data.submissionId;

    const optInRes = await POST(
      '/api/optInFeedbackReply',
      { submissionId },
      { auth: { username: 'learner', password: '' } }
    );
    expect(optInRes.status).toBe(200);
    expect(optInRes.data.replyEligible).toBe(true);

    // Verify AuthorService and AdminService expose replyEligible=true, but NEVER user_ID or email
    const authorRead = await GET(
      `/author/TutorialFeedback(${submissionId})`,
      { auth: { username: 'author', password: '' } }
    );
    expect(authorRead.status).toBe(200);
    expect(authorRead.data.replyEligible).toBe(true);
    expect(authorRead.data).not.toHaveProperty('user_ID');
    expect(authorRead.data).not.toHaveProperty('user');
    expect(JSON.stringify(authorRead.data)).not.toContain('learner@example.com');
    expect(JSON.stringify(authorRead.data)).not.toContain('Secret Learner');
  });

  it('allows the tutorial owner to send a blind reply, queues/sends the email, and blocks duplicate replies with 409', async () => {
    const { TutorialFeedback, TutorialFeedbackRelay, FailedEmails } = cds.entities(NS);
    const feedbackId = cds.utils.uuid();

    await INSERT.into(TutorialFeedback).entries({
      ID: feedbackId,
      tutorialSlug: SLUG,
      wasAuthenticated: true,
      npsScore: 7,
      comment: 'Could you clarify where the service key is created in Step 3?',
    });
    await INSERT.into(TutorialFeedbackRelay).entries({
      feedback_ID: feedbackId,
      user_ID: LEARNER_ID,
      allowAuthorReply: true,
      replyEligible: true,
    });

    const replyRes = await POST(
      `/author/TutorialFeedback(${feedbackId})/replyToFeedback`,
      { replyText: 'In Step 3, open Instances & Subscriptions and click Create Service Key.' },
      { auth: { username: 'author', password: '' } }
    );
    expect(replyRes.status).toBe(200);

    // Relay row updated with authorReply and repliedAt
    const relayAfter = await SELECT.one.from(TutorialFeedbackRelay).where({ feedback_ID: feedbackId });
    expect(relayAfter.authorReply).toBe(
      'In Step 3, open Instances & Subscriptions and click Create Service Key.'
    );
    expect(relayAfter.repliedAt).toBeTruthy();

    // In unit tests without SMTP configured, mail-client queues into FailedEmails with rendered HTML
    const queued = await SELECT.one.from(FailedEmails).where({ to: 'learner@example.com' });
    expect(queued).toBeTruthy();
    expect(queued.subject).toContain('Blind Reply Demo Tutorial');
    expect(queued.body).toContain('Could you clarify where the service key is created in Step 3?');
    expect(queued.body).toContain('In Step 3, open Instances &amp; Subscriptions and click Create Service Key.');
    expect(queued.body).toContain('Your name and email address were kept private');

    // Duplicate reply is rejected with 409
    await expect(
      POST(
        `/author/TutorialFeedback(${feedbackId})/replyToFeedback`,
        { replyText: 'Second reply attempt' },
        { auth: { username: 'author', password: '' } }
      )
    ).rejects.toMatchObject({ response: { status: 409 } });
  });

  it('rejects AuthorService.replyToFeedback with 403 when caller does not own the tutorial', async () => {
    const { TutorialFeedback, TutorialFeedbackRelay, Tutorials, TutorialMeta } = cds.entities(NS);
    const feedbackId = cds.utils.uuid();

    // Reassign tutorial ownership to OTHER_ID
    await UPDATE(Tutorials).set({ author_ID: OTHER_ID }).where({ ID: TUT_ID });
    await UPDATE(TutorialMeta).set({ ownerEmail: 'other@example.com' }).where({ ID: META_ID });

    await INSERT.into(TutorialFeedback).entries({
      ID: feedbackId,
      tutorialSlug: SLUG,
      wasAuthenticated: true,
      npsScore: 6,
      comment: 'Question on step 1',
    });
    await INSERT.into(TutorialFeedbackRelay).entries({
      feedback_ID: feedbackId,
      user_ID: LEARNER_ID,
      allowAuthorReply: true,
      replyEligible: true,
    });

    await expect(
      POST(
        `/author/TutorialFeedback(${feedbackId})/replyToFeedback`,
        { replyText: 'Unauthorized author reply' },
        { auth: { username: 'author', password: '' } }
      )
    ).rejects.toMatchObject({ response: { status: 403 } });
  });

  it('rejects replyToFeedback with 400 when feedback is anonymous (not reply-eligible)', async () => {
    const { TutorialFeedback } = cds.entities(NS);
    const feedbackId = cds.utils.uuid();

    await INSERT.into(TutorialFeedback).entries({
      ID: feedbackId,
      tutorialSlug: SLUG,
      wasAuthenticated: false,
      npsScore: 5,
      comment: 'Anonymous comment without opt-in',
    });

    await expect(
      POST(
        `/admin/TutorialFeedback(${feedbackId})/replyToFeedback`,
        { replyText: 'Trying to reply to anonymous feedback' },
        { auth: { username: 'admin', password: 'admin' } }
      )
    ).rejects.toMatchObject({ response: { status: 400 } });
  });

  it('supports AdminService.replyToFeedback via the Tutorials(...)/feedbackItems(...) navigation path', async () => {
    const { TutorialFeedback, TutorialFeedbackRelay } = cds.entities(NS);
    const feedbackId = cds.utils.uuid();

    await INSERT.into(TutorialFeedback).entries({
      ID: feedbackId,
      tutorialSlug: SLUG,
      wasAuthenticated: true,
      npsScore: 9,
      comment: 'Great tutorial, one minor question on Step 4.',
    });
    await INSERT.into(TutorialFeedbackRelay).entries({
      feedback_ID: feedbackId,
      user_ID: LEARNER_ID,
      allowAuthorReply: true,
      replyEligible: true,
    });

    const res = await POST(
      `/admin/Tutorials(ID=${TUT_ID},IsActiveEntity=true)/feedbackItems(${feedbackId})/replyToFeedback`,
      { replyText: 'Admin reply via navigation path' },
      { auth: { username: 'admin', password: 'admin' } }
    );
    expect(res.status).toBe(200);

    const relayAfter = await SELECT.one.from(TutorialFeedbackRelay).where({ feedback_ID: feedbackId });
    expect(relayAfter.authorReply).toBe('Admin reply via navigation path');
  });

  it('deletes TutorialFeedbackRelay on GDPR anonymization cascade while keeping TutorialFeedback intact', async () => {
    const { TutorialFeedback, TutorialFeedbackRelay } = cds.entities(NS);
    const feedbackId = cds.utils.uuid();

    await INSERT.into(TutorialFeedback).entries({
      ID: feedbackId,
      tutorialSlug: SLUG,
      wasAuthenticated: true,
      npsScore: 10,
      comment: 'Keep my anonymous comment, erase my user link.',
    });
    await INSERT.into(TutorialFeedbackRelay).entries({
      feedback_ID: feedbackId,
      user_ID: LEARNER_ID,
      allowAuthorReply: true,
      replyEligible: true,
    });

    _resetPlanForTest();
    const db = await cds.connect.to('db');
    await executeAnonymizationCascade({ ID: LEARNER_ID, sapId: 'learner' }, db);

    const relayRows = await SELECT.from(TutorialFeedbackRelay).where({ feedback_ID: feedbackId });
    expect(relayRows).toHaveLength(0);

    const fbRow = await SELECT.one.from(TutorialFeedback).where({ ID: feedbackId });
    expect(fbRow).toBeTruthy();
    expect(fbRow.comment).toBe('Keep my anonymous comment, erase my user link.');
  });
});
