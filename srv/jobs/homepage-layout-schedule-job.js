// srv/jobs/homepage-layout-schedule-job.js
//
// Scheduled Launch & Auto-Unpublish Revert job for HomepageLayoutWorkspaces (#3474).
// Registered in srv/jobs/scheduler.js (runs every minute via CAP 10 CronService).
//
// Responsibilities:
//   1. Promote due scheduled launches (`status = 'SCHEDULED' AND scheduledPublishAt <= now`):
//      loads the frozen `scheduledRevisionNumber` snapshot, runs `publishPageLayout`
//      (syncing canonical verb shelves + writing gzipped `page-*` BLOB + cache bust),
//      updates workspace `publishedRevisionNumber` / `status = 'PUBLISHED'` (preserving
//      `scheduledUnpublishAt` + `revertToRevisionNumber` when a campaign end-window is set).
//   2. Revert expired campaign windows (`scheduledUnpublishAt <= now AND revertToRevisionNumber IS NOT NULL`):
//      loads `revertToRevisionNumber`, writes a forward `AUTO_UNPUBLISH` revision,
//      re-publishes the reverted page BLOB, and clears the schedule columns.

import { randomUUID } from 'node:crypto';
import cds from '@sap/cds';
import { HomepageLayoutDocumentSchema } from '../lib/homepage-layout/_pkg.js';
import { computeLayoutHash } from '../lib/homepage-layout/seed-homepage-layout.js';
import { publishPageLayout } from '../lib/homepage-layout/publish-page-layout.js';
import { logJobItem } from '../lib/pipeline-log.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('homepage-layout-schedule');

async function getNextRevNum(runner, workspaceId) {
  const { HomepageLayoutRevisions } = cds.entities(NS);
  const latest = await runner.run(
    SELECT.one
      .from(HomepageLayoutRevisions)
      .columns('revisionNumber')
      .where({ workspace_ID: workspaceId })
      .orderBy({ revisionNumber: 'desc' }),
  );
  return (Number(latest?.revisionNumber) || 0) + 1;
}

async function emitBestEffortAudit(action, data) {
  try {
    const audit = await cds.connect.to('audit-log');
    if (typeof audit?.log === 'function') {
      await audit.log('SecurityEvent', { data: { action, ...data } });
    }
  } catch {
    // fail-open in local/unit test environments without audit-log binding
  }
}

/**
 * Process all due scheduled publishes and due auto-unpublish reverts.
 *
 * @param {string | null} [logId] — PipelineLog ID provided by scheduler chassis
 * @param {{ now?: Date | string | number, db?: object, skipRebuildTrigger?: boolean }} [opts]
 */
export async function runHomepageLayoutSchedule(logId = null, opts = {}) {
  const db = opts.db || (await cds.connect.to('db'));
  const nowDate = opts.now !== undefined ? new Date(opts.now) : new Date();
  const nowIso = nowDate.toISOString();
  const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);

  let promoted = 0;
  let reverted = 0;
  let errors = 0;

  // 1. Due scheduled launches: status = 'SCHEDULED' AND scheduledPublishAt <= now
  const duePublishes = await db.run(
    SELECT.from(HomepageLayoutWorkspaces)
      .columns(
        'ID',
        'pageSlug',
        'scheduledRevisionNumber',
        'scheduledPublishAt',
        'scheduledUnpublishAt',
        'revertToRevisionNumber',
        'scheduledBy',
      )
      .where({
        status: 'SCHEDULED',
        scheduledPublishAt: { '<=': nowIso },
      }),
  );

  for (const ws of duePublishes) {
    try {
      const rev = await db.run(
        SELECT.one
          .from(HomepageLayoutRevisions)
          .where({ workspace_ID: ws.ID, revisionNumber: ws.scheduledRevisionNumber }),
      );
      if (!rev?.layoutJson) {
        throw new Error(`Scheduled revision #${ws.scheduledRevisionNumber} missing`);
      }

      const parsedDoc = HomepageLayoutDocumentSchema.parse(JSON.parse(rev.layoutJson));
      const actor = ws.scheduledBy || 'cron:homepage-layout-schedule';

      await publishPageLayout(db, parsedDoc, {
        userId: actor,
        revisionNumber: ws.scheduledRevisionNumber,
        skipRebuildTrigger: Boolean(opts.skipRebuildTrigger),
        auditEvent: emitBestEffortAudit,
        auditAction: 'homepage.layout.scheduled_published',
      });

      await db.run(
        UPDATE(HomepageLayoutWorkspaces)
          .set({
            status: 'PUBLISHED',
            publishedRevisionNumber: ws.scheduledRevisionNumber,
            publishedAt: nowIso,
            publishedBy: actor,
            scheduledRevisionNumber: null,
            scheduledPublishAt: null,
            // Preserve scheduledUnpublishAt + revertToRevisionNumber so step 2 reverts on expiry
          })
          .where({ ID: ws.ID }),
      );

      promoted++;
      if (logId) {
        await logJobItem(logId, ws.pageSlug, 'CONTENT_VERSION', 'SUCCESS', `Promoted scheduled revision #${ws.scheduledRevisionNumber}`);
      }
    } catch (err) {
      errors++;
      LOG.error(`[schedule] failed to promote ${ws.pageSlug}: ${err?.message ?? err}`);
      if (logId) {
        await logJobItem(logId, ws.pageSlug, 'CONTENT_VERSION', 'ERROR', `Scheduled publish failed: ${err?.message ?? err}`);
      }
    }
  }

  // 2. Due auto-unpublish reverts: scheduledUnpublishAt <= now AND revertToRevisionNumber IS NOT NULL
  const dueReverts = await db.run(
    SELECT.from(HomepageLayoutWorkspaces)
      .columns('ID', 'pageSlug', 'revertToRevisionNumber', 'scheduledUnpublishAt', 'draftRevision')
      .where({
        scheduledUnpublishAt: { '<=': nowIso },
        revertToRevisionNumber: { '!=': null },
      }),
  );

  for (const ws of dueReverts) {
    try {
      const targetRev = await db.run(
        SELECT.one
          .from(HomepageLayoutRevisions)
          .where({ workspace_ID: ws.ID, revisionNumber: ws.revertToRevisionNumber }),
      );
      if (!targetRev?.layoutJson) {
        throw new Error(`Revert target revision #${ws.revertToRevisionNumber} missing`);
      }

      const parsedDoc = HomepageLayoutDocumentSchema.parse(JSON.parse(targetRev.layoutJson));
      const canonicalJson = JSON.stringify(parsedDoc);
      const contentHash = computeLayoutHash(canonicalJson);
      const newRevNum = await getNextRevNum(db, ws.ID);
      const actor = 'cron:homepage-layout-schedule';

      await db.run(
        INSERT.into(HomepageLayoutRevisions).entries({
          ID: randomUUID(),
          workspace_ID: ws.ID,
          revisionNumber: newRevNum,
          kind: 'AUTO_UNPUBLISH',
          layoutJson: canonicalJson,
          contentHash,
          commitMessage: `Auto-unpublish revert to revision #${ws.revertToRevisionNumber}`,
          sectionCount: parsedDoc.sections.length,
        }),
      );

      await publishPageLayout(db, parsedDoc, {
        userId: actor,
        revisionNumber: newRevNum,
        skipRebuildTrigger: Boolean(opts.skipRebuildTrigger),
        auditEvent: emitBestEffortAudit,
        auditAction: 'homepage.layout.auto_unpublished',
      });

      await db.run(
        UPDATE(HomepageLayoutWorkspaces)
          .set({
            status: 'PUBLISHED',
            publishedRevisionNumber: newRevNum,
            publishedAt: nowIso,
            publishedBy: actor,
            scheduledRevisionNumber: null,
            scheduledPublishAt: null,
            scheduledUnpublishAt: null,
            revertToRevisionNumber: null,
            scheduledBy: null,
          })
          .where({ ID: ws.ID }),
      );

      reverted++;
      if (logId) {
        await logJobItem(logId, ws.pageSlug, 'CONTENT_VERSION', 'SUCCESS', `Auto-unpublished and reverted to revision #${ws.revertToRevisionNumber} as #${newRevNum}`);
      }
    } catch (err) {
      errors++;
      LOG.error(`[schedule] failed to auto-unpublish ${ws.pageSlug}: ${err?.message ?? err}`);
      if (logId) {
        await logJobItem(logId, ws.pageSlug, 'CONTENT_VERSION', 'ERROR', `Auto-unpublish failed: ${err?.message ?? err}`);
      }
    }
  }

  return { promoted, reverted, errors };
}
