// srv/jobs/cleanup-abap-workspaces-job.js
//
// Nightly two-phase lifecycle cleanup for persistent ABAP Cloud Playground
// workspaces (#3664):
//   Phase 1 — Send pre-deletion warning emails to users with customized
//             workspaces entering the configured warning window.
//   Phase 2 — Purge expired workspaces with a grace-period safeguard so
//             customized workspaces are never hard-deleted without first
//             receiving a warning when warning emails are enabled.
//
// HANA safety rule: NEVER select `bundleGzip` alongside metadata in CDS QL
// queries (HANA LOB locators expire). All queries in this job project scalar
// metadata columns only.

import cds from '@sap/cds';
import { getAbapWorkspaceConfig } from '../lib/abap-workspace-config.js';
import { sendNotificationEmail } from '../lib/mail-client.js';
import { validateEmail } from '../lib/email-validation.js';

const DAY_MS = 86_400_000;
const MAX_BATCH_ITERATIONS = 200;

const CLEANUP_METADATA_COLUMNS = [
  'ID',
  'user_ID',
  'fileCount',
  'rawBytes',
  'compressedBytes',
  'isCustomized',
  'expiresAt',
  'expiryWarningSentAt',
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUtcDate(isoOrDate) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return 'soon (UTC)';
  const formatted = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
  return `${formatted} (UTC)`;
}

function resolveBaseUrl(override) {
  if (override && typeof override === 'string' && override.trim()) {
    return override.trim().replace(/\/+$/, '');
  }
  if (process.env.SITE_BASE_URL) {
    return process.env.SITE_BASE_URL.trim().replace(/\/+$/, '');
  }
  if (cds.env?.app?.url) {
    return String(cds.env.app.url).trim().replace(/\/+$/, '');
  }
  return 'https://developers.sap.com';
}

function resolveUserName(user) {
  const display = typeof user?.displayName === 'string' ? user.displayName.trim() : '';
  if (display) return display;
  const full = [user?.firstName, user?.lastName]
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim())
    .join(' ');
  if (full) return full;
  return 'Developer';
}

function computeDaysRemaining(expiresAtIso, nowDate) {
  const expMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(expMs)) return 1;
  return Math.max(1, Math.ceil((expMs - nowDate.getTime()) / DAY_MS));
}

async function lookupAndValidateUser(Users, userId) {
  if (!userId) return null;
  const user = await SELECT.one
    .from(Users)
    .columns('ID', 'email', 'firstName', 'lastName', 'displayName')
    .where({ ID: userId });
  if (!user) return null;
  const check = validateEmail(user.email);
  if (!check.ok) return null;
  return { user, email: check.value };
}

function buildWarningPayload({ user, email, row, targetExpiresAtIso, nowDate, cfg, sandboxUrl, playgroundUrl }) {
  const daysRemaining = computeDaysRemaining(targetExpiresAtIso, nowDate);
  const subject = `Action required: Your ABAP Cloud Playground sandbox expires in ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'}`;
  const variables = {
    userName: escapeHtml(resolveUserName(user)),
    fileCount: String(Number(row.fileCount ?? 0)),
    rawSizeFormatted: formatBytes(row.rawBytes),
    deletionDateUtc: formatUtcDate(targetExpiresAtIso),
    daysRemaining: String(daysRemaining),
    ttlDays: String(cfg.ttlDays),
    sandboxUrl,
    playgroundUrl,
  };
  return {
    to: email,
    subject,
    template: 'abap-workspace-expiry-warning',
    variables,
  };
}

/**
 * Run the nightly two-phase ABAP Cloud Playground workspace cleanup job.
 *
 * @param {object} [options]
 * @param {Date|string|number} [options.now]
 * @param {Function} [options.sendEmail]
 * @param {string} [options.baseUrl]
 * @param {number} [options.batchSize=500]
 * @param {number} [options.maxWarningsPerRun=100]
 * @param {boolean} [options.dryRun=false]
 */
export async function runCleanupAbapWorkspacesJob(options = {}) {
  const {
    now: nowInput,
    sendEmail = sendNotificationEmail,
    baseUrl,
    batchSize = 500,
    maxWarningsPerRun = 100,
    dryRun = false,
  } = options;

  const LOG = cds.log('jobs/cleanup-abap-workspaces');
  const { AbapPlaygroundWorkspaces, Users } = cds.entities('com.sap.developers.ims');

  const cfg = await getAbapWorkspaceConfig();
  const nowDate = nowInput ? new Date(nowInput) : new Date();
  const nowIso = nowDate.toISOString();
  const resolvedBaseUrl = resolveBaseUrl(baseUrl);
  const sandboxUrl = `${resolvedBaseUrl}/me/#abap-sandbox`;
  const playgroundUrl = `${resolvedBaseUrl}/abap-playground/`;
  const effectiveBatchSize = Math.max(1, Number(batchSize) || 500);
  const effectiveMaxWarnings = Math.max(1, Number(maxWarningsPerRun) || 100);

  let warningsSent = 0;
  let warningsSkipped = 0;
  let graceExtended = 0;
  let deletedCount = 0;
  let freedRawBytes = 0;
  let freedCompressedBytes = 0;

  const warningsActive = cfg.warningEmailEnabled === true && cfg.warningDaysBeforeDelete > 0;

  // ── Phase 1: Send pre-deletion warning emails ─────────────────────────────
  if (warningsActive) {
    const warningHorizonIso = new Date(
      nowDate.getTime() + cfg.warningDaysBeforeDelete * DAY_MS
    ).toISOString();

    const warningCandidates = await SELECT.from(AbapPlaygroundWorkspaces)
      .columns(...CLEANUP_METADATA_COLUMNS)
      .where`isCustomized = true and expiryWarningSentAt is null and expiresAt > ${nowIso} and expiresAt <= ${warningHorizonIso}`
      .orderBy('expiresAt asc', 'ID asc')
      .limit(effectiveMaxWarnings);

    for (const row of warningCandidates) {
      const recipient = await lookupAndValidateUser(Users, row.user_ID);
      if (!recipient) {
        warningsSkipped++;
        continue;
      }

      if (dryRun) {
        warningsSent++;
        continue;
      }

      try {
        const payload = buildWarningPayload({
          user: recipient.user,
          email: recipient.email,
          row,
          targetExpiresAtIso: row.expiresAt,
          nowDate,
          cfg,
          sandboxUrl,
          playgroundUrl,
        });
        const result = await sendEmail(payload);
        if (result && result.success === false) {
          LOG.warn(`Warning email returned failure for workspace ${row.ID}: ${result.error || 'unknown error'}`);
          warningsSkipped++;
          continue;
        }
        await UPDATE(AbapPlaygroundWorkspaces)
          .where({ ID: row.ID })
          .set({ expiryWarningSentAt: nowIso });
        warningsSent++;
      } catch (err) {
        LOG.warn(`Warning email failed for workspace ${row.ID}: ${err?.message ?? err}`);
        warningsSkipped++;
      }
    }
  }

  // ── Phase 2: Purge expired workspaces (with grace-period protection) ──────
  let lastId = null;
  for (let iter = 0; iter < MAX_BATCH_ITERATIONS; iter++) {
    const batch = lastId
      ? await SELECT.from(AbapPlaygroundWorkspaces)
          .columns(...CLEANUP_METADATA_COLUMNS)
          .where`expiresAt is not null and expiresAt <= ${nowIso} and ID > ${lastId}`
          .orderBy('ID asc')
          .limit(effectiveBatchSize)
      : await SELECT.from(AbapPlaygroundWorkspaces)
          .columns(...CLEANUP_METADATA_COLUMNS)
          .where`expiresAt is not null and expiresAt <= ${nowIso}`
          .orderBy('ID asc')
          .limit(effectiveBatchSize);

    if (!batch.length) break;

    for (const row of batch) {
      lastId = row.ID;

      const needsGracePeriod =
        Boolean(row.isCustomized) &&
        warningsActive &&
        !row.expiryWarningSentAt;

      if (needsGracePeriod) {
        const graceExpiresAt = new Date(
          nowDate.getTime() + cfg.warningDaysBeforeDelete * DAY_MS
        ).toISOString();

        if (!dryRun) {
          const recipient = await lookupAndValidateUser(Users, row.user_ID);
          if (recipient) {
            try {
              const payload = buildWarningPayload({
                user: recipient.user,
                email: recipient.email,
                row,
                targetExpiresAtIso: graceExpiresAt,
                nowDate,
                cfg,
                sandboxUrl,
                playgroundUrl,
              });
              await sendEmail(payload);
            } catch (err) {
              LOG.warn(`Grace-period warning email failed for workspace ${row.ID}: ${err?.message ?? err}`);
            }
          }
          await UPDATE(AbapPlaygroundWorkspaces)
            .where({ ID: row.ID })
            .set({
              expiryWarningSentAt: nowIso,
              expiresAt: graceExpiresAt,
            });
        }

        graceExtended++;
        continue;
      }

      if (!dryRun) {
        await DELETE.from(AbapPlaygroundWorkspaces).where({ ID: row.ID });
      }
      deletedCount++;
      freedRawBytes += Number(row.rawBytes || 0);
      freedCompressedBytes += Number(row.compressedBytes || 0);
    }

    if (batch.length < effectiveBatchSize) break;
  }

  const summary = {
    warningsSent,
    warningsSkipped,
    graceExtended,
    deletedCount,
    freedRawBytes,
    freedCompressedBytes,
    dryRun: Boolean(dryRun),
  };

  LOG.info('ABAP workspace cleanup completed', summary);
  return summary;
}
