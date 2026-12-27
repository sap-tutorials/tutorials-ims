// srv/lib/feedback-reply.js
//
// #3149 Phase 2 — Privacy-preserving blind author reply to tutorial feedback.
//
// Flow:
// 1. Learner submits commented feedback while signed in and opts in (`allowAuthorReply`).
//    `recordFeedbackReplyOptIn` resolves/provisions their `Users` row and writes a
//    `TutorialFeedbackRelay` record linking `feedback_ID -> user_ID` with
//    `replyEligible = true` (when the user has a non-empty email on file).
// 2. Author or Admin views `TutorialFeedback` (where `replyEligible`, `authorReply`,
//    `repliedAt`, `repliedBy` are projected, while `user_ID` is NEVER exposed) and
//    invokes the bound action `replyToFeedback(replyText)`.
// 3. `sendFeedbackReply` validates ownership (for non-Admin authors), looks up the
//    learner's email internally from `Users`, sends the `feedback-reply` email
//    template via `mail-client.js`, records `authorReply` / `repliedAt` / `repliedBy`
//    on `TutorialFeedbackRelay`, and emits a fail-open audit event.

import cds from '@sap/cds';
import { escapeHtml } from './contributor-notifications.js';
import { sendNotificationEmail } from './mail-client.js';
import { resolveDbUser, provisionDbUser } from './resolve-db-user.js';
import { resolvePublicBaseUrl } from '../jobs/homepage-link-health.js';
import { createAuditEmitter } from './audit-event.js';

const NS = 'com.sap.developers.ims';

// Strip ASCII control chars except \t (0x09) and \n (0x0A), trim, cap at 2000.
export function sanitizeReplyText(raw) {
  if (raw == null || typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || (c >= 0x20 && c !== 0x7f)) out += raw[i];
  }
  return out.trim().slice(0, 2000);
}

/**
 * Extract the bound TutorialFeedback ID from req.params.
 * Handles both `/TutorialFeedback(<id>)/replyToFeedback` and the navigation path
 * `/Tutorials(...)/feedbackItems(<id>)/replyToFeedback` (#3080).
 */
export function feedbackKeyFromParams(req) {
  const params = req?.params;
  if (!Array.isArray(params) || params.length === 0) return null;
  const last = params[params.length - 1];
  return last?.ID ?? last ?? null;
}

/**
 * Record an authenticated learner's opt-in to receive a blind author reply for a
 * specific feedback submission.
 */
export async function recordFeedbackReplyOptIn({ feedbackId, user, db = cds.db }) {
  if (!feedbackId || !user || !user.id || user.id === 'anonymous') {
    return { replyEligible: false };
  }

  const { TutorialFeedback, TutorialFeedbackRelay } = cds.entities(NS);
  const fb = await db.run(
    SELECT.one.from(TutorialFeedback)
      .columns('ID', 'comment', 'wasAuthenticated')
      .where({ ID: feedbackId })
  );
  if (!fb) {
    const err = new Error('Feedback entry not found');
    err.code = 404;
    throw err;
  }

  // Only commented feedback can receive an author reply.
  if (!fb.comment || String(fb.comment).trim() === '') {
    return { replyEligible: false };
  }

  let dbUser = await resolveDbUser(user, ['ID', 'email', 'anonymizedAt']);
  if (!dbUser) {
    await provisionDbUser(user);
    dbUser = await resolveDbUser(user, ['ID', 'email', 'anonymizedAt']);
  }
  if (!dbUser?.ID || dbUser.anonymizedAt) {
    return { replyEligible: false };
  }

  // Fallback to JWT email claim if Users.email wasn't populated yet.
  const email = (dbUser.email || user.attr?.email || (String(user.id).includes('@') ? user.id : '') || '').trim();
  const replyEligible = Boolean(email);

  const existing = await db.run(
    SELECT.one.from(TutorialFeedbackRelay)
      .columns('feedback_ID', 'user_ID')
      .where({ feedback_ID: feedbackId })
  );

  if (existing) {
    // Prevent a different user from hijacking an already-claimed submissionId.
    if (existing.user_ID && existing.user_ID !== dbUser.ID) {
      const err = new Error('Feedback submission is already linked to another user');
      err.code = 403;
      throw err;
    }
    await db.run(
      UPDATE(TutorialFeedbackRelay)
        .set({ user_ID: dbUser.ID, allowAuthorReply: true, replyEligible })
        .where({ feedback_ID: feedbackId })
    );
  } else {
    await db.run(
      INSERT.into(TutorialFeedbackRelay).entries({
        feedback_ID: feedbackId,
        user_ID: dbUser.ID,
        allowAuthorReply: true,
        replyEligible,
      })
    );
  }

  if (!fb.wasAuthenticated) {
    await db.run(
      UPDATE(TutorialFeedback).set({ wasAuthenticated: true }).where({ ID: feedbackId })
    );
  }

  return { replyEligible };
}

/**
 * Verify whether an authenticated Author user owns or authored the given tutorial.
 */
async function isUserTutorialOwner(tutorial, user, db) {
  if (!tutorial?.ID || !user) return false;
  if (user.is?.('Admin')) return true;

  const dbUser = await resolveDbUser(user, ['ID', 'uuid', 'email']);
  const { MyTutorialsView, TutorialMeta, TutorialContributors } = cds.entities(NS);

  if (dbUser?.uuid) {
    const viewRow = await db.run(
      SELECT.one.from(MyTutorialsView)
        .columns('tutorial_ID')
        .where({
          tutorial_ID: tutorial.ID,
          userId: dbUser.uuid,
          ...(['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE) ? { bestPriority: { in: [1, 2] } } : {}),
        })
    );
    if (viewRow) return true;
  }

  if (dbUser?.ID && tutorial.author_ID === dbUser.ID) {
    return true;
  }

  const candidateEmail = String(
    dbUser?.email || user.attr?.email || (String(user.id || '').includes('@') ? user.id : '')
  ).trim().toLowerCase();

  if (candidateEmail) {
    const meta = await db.run(
      SELECT.one.from(TutorialMeta).columns('ownerEmail').where({ tutorial_ID: tutorial.ID })
    );
    if (meta?.ownerEmail && String(meta.ownerEmail).trim().toLowerCase() === candidateEmail) {
      return true;
    }
    const contribs = await db.run(
      SELECT.from(TutorialContributors).columns('email', 'role').where({ tutorial_ID: tutorial.ID })
    );
    if (
      contribs.some(
        c =>
          (c.role === 'OWNER' || c.role === 'AUTHOR') &&
          c.email &&
          String(c.email).trim().toLowerCase() === candidateEmail
      )
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Handle the bound `replyToFeedback` action from AdminService, AuthorService, or AnalyticsService.
 */
export async function handleFeedbackReply(req, opts = {}) {
  const {
    requireOwnership = false,
    sendEmail = sendNotificationEmail,
    db = cds.db,
  } = opts;

  const LOG = cds.log('feedback-reply');
  const feedbackId = feedbackKeyFromParams(req);
  if (!feedbackId) return req.error(400, 'Missing feedback ID');

  const cleanReply = sanitizeReplyText(req.data?.replyText);
  if (!cleanReply) return req.error(400, 'Reply text is required');

  const { TutorialFeedback, TutorialFeedbackRelay, Tutorials, Users } = cds.entities(NS);

  const fb = await db.run(
    SELECT.one.from(TutorialFeedback)
      .columns('ID', 'tutorialSlug', 'comment')
      .where({ ID: feedbackId })
  );
  if (!fb) return req.error(404, 'Feedback entry not found');

  const slugLower = String(fb.tutorialSlug || '').toLowerCase();
  const tutorial = await db.run(
    SELECT.one.from(Tutorials)
      .columns('ID', 'title', 'author_ID')
      // slug-canonical: pre-canonicalized (slugLower lowercased above)
      .where({ slug: slugLower })
  );

  if (requireOwnership && !req.user?.is?.('Admin')) {
    if (!tutorial || !(await isUserTutorialOwner(tutorial, req.user, db))) {
      return req.error(403, 'Not the owner of this tutorial');
    }
  }

  const relay = await db.run(
    SELECT.one.from(TutorialFeedbackRelay)
      .columns('feedback_ID', 'user_ID', 'allowAuthorReply', 'replyEligible', 'authorReply')
      .where({ feedback_ID: feedbackId })
  );

  if (!relay || !relay.allowAuthorReply || !relay.replyEligible || !relay.user_ID) {
    return req.error(400, 'This feedback item is anonymous and cannot receive a reply');
  }

  if (relay.authorReply && String(relay.authorReply).trim() !== '') {
    return req.error(409, 'A reply has already been sent for this feedback');
  }

  const learner = await db.run(
    SELECT.one.from(Users)
      .columns('ID', 'email', 'displayName', 'firstName', 'anonymizedAt')
      .where({ ID: relay.user_ID })
  );
  const learnerEmail = String(learner?.email || '').trim();
  if (!learner || learner.anonymizedAt || !learnerEmail) {
    return req.error(400, 'Learner contact is no longer available');
  }

  const tutorialTitle = tutorial?.title || fb.tutorialSlug;
  const baseUrl = String(await resolvePublicBaseUrl(db)).replace(/\/+$/, '');
  const tutorialUrl = `${baseUrl}/tutorials/${encodeURIComponent(slugLower)}.html`;
  const communityUrl = `https://community.sap.com/t5/forums/searchpage/tab/message?q=${encodeURIComponent(tutorialTitle)}`;
  const githubIssueUrl = `https://github.com/sap-tutorials/Tutorials/issues/new?title=${encodeURIComponent('[Tutorial]: ' + tutorialTitle)}`;
  const learnerName = learner.displayName || learner.firstName || 'Developer';

  await sendEmail({
    to: learnerEmail,
    subject: `Response to your feedback on "${tutorialTitle}"`,
    template: 'feedback-reply',
    variables: {
      learnerName: escapeHtml(learnerName),
      tutorialTitle: escapeHtml(tutorialTitle),
      tutorialUrl: escapeHtml(tutorialUrl),
      originalComment: escapeHtml(fb.comment || ''),
      authorReply: escapeHtml(cleanReply),
      communityUrl: escapeHtml(communityUrl),
      githubIssueUrl: escapeHtml(githubIssueUrl),
    },
  });

  const repliedAt = new Date().toISOString();
  const repliedBy = String(req.user?.id || 'author').slice(0, 255);

  await db.run(
    UPDATE(TutorialFeedbackRelay)
      .set({
        authorReply: cleanReply,
        repliedAt,
        repliedBy,
      })
      .where({ feedback_ID: feedbackId })
  );

  // Best-effort audit event (no learner PII logged).
  const auditBinding = await cds.connect.to('audit-log').catch(() => null);
  const audit = opts.audit || createAuditEmitter(auditBinding, LOG);
  await audit('FeedbackReplySent', {
    feedbackId,
    tutorialSlug: slugLower,
    by: repliedBy,
  });

  return {};
}
