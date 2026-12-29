import cds from '@sap/cds';
import { computeEventStatistics, computeBurnup, computeTrackStats, computeCompletionSpeed } from './lib/event-statistics.js';
import { formatTaskRecordsCSV, formatAwardMissionsCSV } from './lib/export-helpers.js';
import { getNextLegacyId } from './lib/legacy-id.js';
import { embedSlugs } from './lib/embedding-pipeline.js';
import { randomUUID } from 'node:crypto';
import { parsePayload, classify, apply, sharedCache, MAX_BYTES } from './lib/tag-import/index.js';
import { buildCfLogsUrl } from './lib/cf-logs-link.js';
import { resolveDisplaySettings } from './lib/runtime-config/display-settings.js';
import { reviewTutorial, snoozeTutorial } from './lib/tutorial-review.js';
import { slugify, ensureUniqueSlug } from './lib/slug-utils.js';
import { classifyAndPersist } from './lib/category-classifier.js';
import { makeAltGroupHandler } from './handlers/completion-path-items-altgroup.js';
import * as advocateHandlers from './handlers/advocate-handlers.js';
import * as devtoberfestBannerHandlers from './handlers/devtoberfest-banner-handlers.js';
import * as eventLogoHandlers from './handlers/event-logo-handlers.js';
import { collectSecretWarnings, populateSecretPresence, managesCredstorePresence, rotationRequired } from './lib/credential-policy.js';
import { readSecret, writeSecret, deleteSecret } from './lib/credstore.js';
import { invalidateSecret } from './lib/secret-resolver.js';
import { checkSecretPresence, invalidatePresence } from './lib/secret-presence.js';
import { invalidateInstallationToken } from './lib/github-app-token.js';
import { scheduleRebuild } from './lib/rebuild-trigger.js';
import { listPublishRunsForCaller, getPublishRunDetail } from './lib/publish-monitor.js'; // #3447
import { createAuditEmitter } from './lib/audit-event.js';
import { handleRebuildAction } from './lib/rebuild-action-handler.js';
import { attachTagsMdFormatHandlers } from './lib/tag-md-format-handlers.js';
import { cleanupChangeLog, cleanupUnusedTags } from './jobs/cleanup.js';
import { ensureDevtoberfestActiveFlagInvariant } from './lib/devtoberfest-active-flag.js';
import { getTutorialSource } from './lib/content-store.js';
import { bumpCacheGeneration } from './lib/content-cache-coherence.js';
import { isDeltaRead, bustContentDeltaFlagsCache } from './lib/content-delta-flags.js';
import {
  bustFeatureFlagsCache, managedFlagKeys, flagMeta,
} from './lib/feature-flags/db-flags.js';
import { buildTutorialLinks } from './lib/tutorial-links.js';
import { buildPreviewLinks } from './lib/preview-links.js';
import { runSeedApiDocs } from './lib/seed-api-docs.js';
import { randomBytes } from 'node:crypto';
import * as khorosCache from './lib/khoros-cache.js';
import { listCtaTargets } from './lib/alert-cta-targets.js';
import { raiseTest } from './lib/alerting.js'; // #1469 admin test alert
import { isAllowedTarget } from './lib/redirect-allowlist.js';
import { validateChannelUrls } from './lib/safe-http-url.js';
import { validatePuzzle } from './lib/puzzle-grading.js';
import { recomputeSnapshot } from './lib/featured-topics-snapshot.js';
import { validateApiQuery } from './lib/khoros-transport.js';
import { COMMUNITY_BLOG_SOURCE_DEFAULTS, backfillManagedApiQuery } from './lib/community-blog-source-defaults.js';
import { resetFtCache, resetCommunityBlogsCache } from './homepage-service.js';
import { runReshuffleVideoRotation } from './jobs/reshuffle-video-rotation.js';
import * as metrics from './lib/metrics.js';
import {
  listAlertSeverities,
  listAlertAudiences,
} from './lib/alert-enums.js';
import { _getJobRegistry, runJobByName } from './jobs/scheduler.js';
import { deleteStuckOutboxRow, loadStuckOutboxTargets, isRowStale } from './lib/scheduler-wedge.js';
import { forceCloseRunningPipelineLog } from './lib/pipeline-log-reconciler.js';
import { enumerateFiringsWithinWindow, nextRunIsoFrom } from './lib/cron-firings.js';
import { validateTags, KNOWN_TAGS } from './lib/homepage/persona-tag-validator.js';
import { VERB_DEFAULTS, SHELF_DEFAULTS } from './lib/homepage/verb-shelf-defaults.js';   // #1089
import { computeKgCommunityFingerprint } from './lib/kg-community-fingerprint.js';
import * as mcpAdmin from './lib/mcp-admin-tools.js';   // #1106 Phase 3 (WS2) admin MCP tools
import * as adminCuration from './lib/admin-curation-tools.js'; // #3393 batch curation tools
import {
  registerHomepageLayoutHandlers,
  guardHomepageConfigAdminPublish,
} from './lib/homepage-layout/layout-service-handlers.js'; // #3474 WYSIWYG homepage editor
import { computeCoverage, resolveThreshold } from './lib/kg-community-coverage.js'; // #1172
import { normalizeSageVersion, removeSageReleaseAsset } from './lib/sage-release-store.js'; // #3344
import { bustSageVersionCache } from './lib/sage-version.js'; // #3448
import { parseNamingWorkbook } from './lib/naming/naming-workbook-parser.js'; // #3384
import { syncNamingCatalog } from './lib/naming/naming-sync.js'; // #3384
import { invalidateNamingBundleCache } from './lib/naming/naming-queries.js'; // #3384
import { linkConceptsToNaming } from './lib/naming/link-concepts-to-naming.js'; // #3384 Phase 4
import {
  DEFAULT_MODEL_NAME,
  DEFAULT_EMBEDDING_MODEL,
  AI_CORE_CHAT_MODELS,
  AI_CORE_EMBEDDING_MODELS,
  isValidChatModel,
  isValidEmbeddingModel,
  modelSupportsTemperature,
} from './lib/_token-cost.js'; // #3349
import { resolveFeatureFlags } from './lib/feature-flags/resolve.js'; // #feature-flags
import { FEATURE_FLAGS } from './lib/feature-flags/registry.js'; // #2060 bound enable/disable
// #2477 — semaphore.sync.* tuning-key panel. Shared descriptor is the single
// source of truth for keys/defaults/valueTypes (also read by the sync job).
import { SEMAPHORE_CONFIG_KEYS, SEMAPHORE_CONFIG_KEY_SET } from './lib/semaphore-sync/config-keys.js';
// #3664 — abap.workspace.* limits & lifecycle tuning panel.
import {
  ABAP_WORKSPACE_CONFIG_KEYS,
  ABAP_WORKSPACE_CONFIG_KEY_SET,
  getDefaultAbapWorkspaceConfigValue,
  validateAbapWorkspaceConfigValue,
  invalidateAbapWorkspaceConfigCache,
} from './lib/abap-workspace-config.js';
import { resetFeaturedCache } from './lib/featured-resolve.js';
import { revokeAdminGrant as revokeAdminGrantRow } from './lib/admin-grant.js';
import { reconcileEntityForUsers, findUnhealthyEntities } from './lib/completion-reconcile.js';

// #756: max jobName payload length. Matches JobLocks.jobName : String(100)
// column width verified in db/schema.cds:412.
const MAX_JOB_NAME_LEN = 100;

/**
 * Emit a SecurityEvent audit row for the manual-trigger lifecycle.
 *
 * Two invocations per click: one with outcome='started' synchronously
 * on the runJob action; one with outcome ∈ {success, error}
 * after the cron resolves (#958 retired the 'lockheld' outcome — CAP 10's
 * .as(name) singleton locking replaced the JobLocks acquire path).
 *
 * Exported so srv/jobs/scheduler.js can lazy-import this from inside
 * runWithLock's emitJobAuditSafely wrapper (circular-import-safe).
 *
 * The first arg to auditEvent is the ACTION NAME (per
 * srv/lib/audit-event.js JSDoc) — NOT 'SecurityEvent', which is the
 * audit-log event type hardcoded inside the createAuditEmitter closure.
 * Do NOT lift the seedApiDocs precedent literally (admin-service.js:1765)
 * — it has a subtle bug (filed as #769) where 'SecurityEvent' is passed
 * as the first arg with a nested action: in data, working only by
 * spread-override luck.
 *
 * Module-state caveat: `_moduleAuditEvent` is set inside the service
 * init() once at boot. Tests that import this module BEFORE the service
 * init has run will observe `_moduleAuditEvent === null` and the warn-
 * log degraded path. Tests inside a single `describe` block using
 * cds.test() / cds.deploy() in beforeAll boot the service once and the
 * pointer is set for the rest of the run.
 *
 * Spec: docs/superpowers/specs/2026-06-29-756-admin-cron-trigger.md §4.8
 *
 * @param {{jobName: string, user?: string, outcome: 'started'|'success'|'error'|'unwedged'|'force-closed', durationMs?: number, startedAt?: Date}} opts
 * @returns {Promise<void>}
 */
export async function emitJobAudit({ jobName, user, outcome, durationMs = null, startedAt = null }) {
  const auditEvent = _moduleAuditEvent;
  if (!auditEvent) {
    // Service not yet initialized OR audit-log binding unavailable.
    // Log + return — never fail the cron because of audit emission.
    console.warn('emitJobAudit: auditEvent not initialized; skipping');
    return;
  }
  try {
    await auditEvent('cron.manual-trigger', {
      jobName,
      user,
      outcome,
      ...(durationMs != null && { durationMs }),
      ...(startedAt != null && { startedAt: startedAt.toISOString() }),
    });
  } catch (err) {
    console.warn(`emitJobAudit ${jobName}/${outcome} failed: ${err.message}`);
  }
}

// Module-level closure pointer. Set by the service init() right after
// auditEvent = createAuditEmitter(...). Allows emitJobAudit to be a
// module-level export (so scheduler.js can dynamic-import it) while
// still benefiting from the service-init's audit-log binding
// resolution.
let _moduleAuditEvent = null;

/**
 * Dedupe TaskRecord rows by (user_ID, taskLegacyId), preferring rows on a
 * later attemptNumber and (tiebreaker) rows with a populated completionDate.
 * Used by "has-ever-completed" rollups in this service so a user with
 * multiple attempts of the same task (one SUPERSEDED + one COMPLETED, or
 * two SUPERSEDED + one IN_PROGRESS, etc.) counts as ONE logical completion.
 * See issue #600 / spec read-site audit table.
 */
function dedupeByUserTaskRecords(rows) {
  const best = new Map();
  for (const r of rows) {
    const key = `${r.user_ID} ${r.taskLegacyId}`;
    const cur = best.get(key);
    if (!cur) { best.set(key, r); continue; }
    const curAttempt = cur.attemptNumber ?? 1;
    const rAttempt = r.attemptNumber ?? 1;
    if (rAttempt > curAttempt) { best.set(key, r); continue; }
    if (rAttempt === curAttempt && !cur.completionDate && r.completionDate) {
      best.set(key, r);
    }
  }
  return [...best.values()];
}

/**
 * Shared implementation for sendLastChanceEmail (per-author) and
 * sendLastChanceEmailsAllDormant (bulk). Pure relative to `ctx` — the
 * dynamically-imported helpers are passed in so this function is unit-
 * testable in isolation.
 *
 * @param {string} authorEmail
 * @param {boolean} dryRun
 * @param {object} ctx  spread of contributor-notifications + mail-client exports
 * @returns {Promise<{success: boolean, recipientTo: string, recipientCc: string[],
 *                    tutorialsIncluded: number, tutorialSlugs: string[], error: string}>}
 */
async function sendLastChanceForAuthor(authorEmail, dryRun, ctx) {
  const emptyPayload = {
    recipientTo: '', recipientCc: [], tutorialsIncluded: 0, tutorialSlugs: [],
  };
  if (!authorEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authorEmail)) {
    return { success: false, error: 'Invalid authorEmail', ...emptyPayload };
  }

  const knobs = await ctx.resolveTimingKnobs();
  const adminEmails = await ctx.getAdminEmailList();
  const notifications = await ctx.computeStaleNotifications(knobs);
  const digests = ctx.groupNotificationsByAuthor(notifications);
  const target = digests.find(d => d.authorEmail?.toLowerCase() === authorEmail.toLowerCase());

  if (!target) {
    return {
      success: false,
      error: 'No stale tutorials found for that author',
      ...emptyPayload,
    };
  }

  const { to, cc } = ctx.determineRecipientsForDigest(target, adminEmails);
  const dashboardUrl = (await resolveDisplaySettings()).dashboardUrl;
  const count = target.tutorials.length;
  const plural = count === 1 ? 'tutorial' : 'tutorials';
  const payload = {
    to, cc,
    subject: `Final notice: ${count} ${plural} pending retirement`,
    template: 'last-chance',
    variables: {
      authorName: target.authorName || 'Tutorial Owner',
      tutorialCount: count,
      tutorialPlural: plural,
      tutorialListHtml: ctx.renderTutorialList(target.tutorials, dashboardUrl),
      staleDaysThreshold: knobs.staleDays,
      dashboardUrl,
    },
  };

  if (dryRun) {
    return {
      success: true,
      recipientTo: to[0] ?? '',
      recipientCc: cc,
      tutorialsIncluded: count,
      tutorialSlugs: target.tutorials.map(t => t.slug),
      error: '',
    };
  }

  const result = await ctx.sendNotificationEmail(payload);
  if (result.success) {
    for (const t of target.tutorials) await ctx.markNotificationSent(t.tutorialId);
  }
  return {
    success: result.success,
    recipientTo: to[0] ?? '',
    recipientCc: cc,
    tutorialsIncluded: count,
    tutorialSlugs: target.tutorials.map(t => t.slug),
    error: result.error ?? '',
  };
}

// (#763) Validate personaTags / personaHidden arrays against PROFILE_VOCAB.
// Called as before-CREATE/UPDATE on HomepageShelves and HomepageForYouCandidatesAdmin.
// Uses req.reject(400, message) to surface validation errors. Field-level display
// of invalid tags in Fiori Elements is a follow-up (see Task 17).
function checkPersonaTagsHandler(req) {
  for (const field of ['personaTags', 'personaHidden']) {
    const tags = req.data?.[field];
    if (tags == null) continue;
    const v = validateTags(tags);
    if (!v.ok) {
      return req.reject(400, `Unknown persona tag(s): ${v.invalid.join(', ')}`);
    }
  }
}

export default class AdminService extends cds.ApplicationService {

  async init() {
    const { Users, Tutorials, Missions, Groups, Events, TaskRecords,
            StepFailures, Tags, TutorialTags, UserMetaData,
            PrimaryAccounts, SecondaryAccounts, PrivacyProtectionActions,
            FeaturedTasks, CompletionPaths, CompletionPathItems,
            ChatSettings, ContentManifest, ContentFiles,
            GroupSlugRedirects, MissionSlugRedirects } = cds.entities('com.sap.developers.ims');
    const db = await cds.connect.to('db');

    // Serve enum code lists (no DB table — @cds.persistence.skip)
    this.on('READ', 'ExperienceLevels', () => [
      { code: 'beginner' }, { code: 'intermediate' }, { code: 'advanced' }
    ]);
    this.on('READ', 'TaskStatuses', () => [
      { code: 'ACTIVE' }, { code: 'INACTIVE' }
    ]);
    this.on('READ', 'MissionTypes', () => [
      { code: 'SEQUENTIAL' }, { code: 'SET' }
    ]);
    this.on('READ', 'TaskTypes', () => [
      { code: 'TUTORIAL' }, { code: 'GROUP' }, { code: 'CHECKPOINT' }
    ]);
    // Issue #715 — EventTypes DDLB. Codes mirror the EventType enum in
    // db/schema.cds:19 exactly (drift would surface as @assert.range
    // rejection on write). Labels are display-only.
    this.on('READ', 'EventTypes', () => [
      { code: 'DEVTOBERFEST', label: 'Devtoberfest' },
      { code: 'TECHED',       label: 'TechEd'       },
      { code: 'CODEJAM',      label: 'CodeJam'      },
      { code: 'CHALLENGE',    label: 'Challenge'    },
      { code: 'OTHER',        label: 'Other'        },
    ]);
    // Issue #718 — Alerts severity & audience DDLBs. Codes mirror the
    // inline enums on db/schema.cds:467-471 exactly (drift would surface
    // as @assert.range rejection on write). Labels are display-only.
    this.on('READ', 'AlertSeverities', () => listAlertSeverities());
    this.on('READ', 'AlertAudiences',  () => listAlertAudiences());
    // HomepageShelves verb & shelf DDLBs. Codes mirror the HomepageVerb /
    // HomepageShelf enums in db/homepage.cds:9,17 exactly (drift would surface
    // as @assert.range rejection on write). The record-form @Common.ValueList
    // bound to these makes verb/shelf RPT-1-eligible (@cap-js/ai keys on
    // @Common.ValueList.CollectionPath). Labels are display-only.
    this.on('READ', 'VerbChoices', () => [
      { code: 'LEARN',     label: 'Learn'     },
      { code: 'BUILD',     label: 'Build'     },
      { code: 'INTEGRATE', label: 'Integrate' },
      { code: 'MODEL',     label: 'Model'     },
      { code: 'OPERATE',   label: 'Operate'   },
      { code: 'AI',        label: 'AI'        },
      { code: 'CONNECT',   label: 'Connect'   },
    ]);
    this.on('READ', 'ShelfChoices', () => [
      { code: 'START_HERE',   label: 'Start here'   },
      { code: 'REFERENCE',    label: 'Reference'    },
      { code: 'TOOLS',        label: 'Tools'        },
      { code: 'KEEP_CURRENT', label: 'Keep current' },
    ]);
    // Value help for HomepageShelves/HomepageForYouCandidates.linkStatusOverride.
    // Only the three deliberate pin targets — UNKNOWN is a job sentinel and blank
    // (cleared) is the "auto-detect" state, so neither belongs in the picker.
    this.on('READ', 'LinkStatusChoices', () => [
      { code: 'OK',     label: 'OK (force healthy)' },
      { code: 'SLOW',   label: 'Slow'               },
      { code: 'BROKEN', label: 'Broken'             },
    ]);
    this.on('READ', 'AdvocateRegions', () => [
      { code: 'AMERICAS', label: 'Americas' },
      { code: 'EMEA',     label: 'EMEA' },
      { code: 'APJ',      label: 'APJ' },
    ]);
    // AdvocateLinks.kind DDLB. Keep in sync with the enum on
    // db/advocates.cds:AdvocateLinks.kind — both are source-of-truth (the
    // DDLB drives the admin UI, the @assert.range enum rejects out-of-band
    // writes). Labels are display-only; the `code` is what's persisted.
    this.on('READ', 'AdvocateLinkKinds', () => [
      { code: 'LinkedIn',     label: 'LinkedIn'      },
      { code: 'X',            label: 'X (Twitter)'   },
      { code: 'Mastodon',     label: 'Mastodon'      },
      { code: 'BlueSky',      label: 'BlueSky'       },
      { code: 'GitHub',       label: 'GitHub'        },
      { code: 'YouTube',      label: 'YouTube'       },
      { code: 'Blog',         label: 'Blog'          },
      { code: 'SapCommunity', label: 'SAP Community' },
      { code: 'Email',        label: 'Email'         },
      { code: 'Other',        label: 'Other'         },
    ]);
    this.on('READ', 'AnalyticsTaskTypes', () => [
      { code: 'TUTORIAL', label: 'Tutorial' },
      { code: 'GROUP',    label: 'Group'    },
      { code: 'MISSION',  label: 'Mission'  },
      // Issue #644 — Puzzle surfaces in admin analytics dropdowns. The
      // matching @analytics.exposed entity association lives on
      // db/views.cds TaskRecordsAnalytics.
      { code: 'PUZZLE',   label: 'Puzzle'   },
      // Task 8 — Petoberfest surfaces in admin analytics dropdowns. The
      // matching association lives on db/views.cds TaskRecordsAnalytics.
      { code: 'PETOBERFEST', label: 'Petoberfest' }
    ]);
    this.on('READ', 'AnalyticsLevels', () => [
      { code: 'beginner',     label: 'Beginner'     },
      { code: 'intermediate', label: 'Intermediate' },
      { code: 'advanced',     label: 'Advanced'     }
    ]);
    // Devtoberfest Signups report filter DDLBs (spec 2026-08-13). Codes mirror
    // UserLearningPreferences.preferredEventRegion / role (db/schema.cds:259,270)
    // plus the 'Not set' sentinel the DevtoberfestSignupAnalytics view coalesces
    // nulls to, so the filter can isolate users who never set a preference.
    this.on('READ', 'SignupRegions', () => [
      { code: 'AMERICAS', label: 'Americas' },
      { code: 'EMEA',     label: 'EMEA'     },
      { code: 'APJ',      label: 'APJ'      },
      { code: 'VIRTUAL',  label: 'Virtual'  },
      { code: 'Not set',  label: 'Not set'  },
    ]);
    this.on('READ', 'SignupRoles', () => [
      { code: 'developer', label: 'Developer' },
      { code: 'architect', label: 'Architect' },
      { code: 'sysadmin',  label: 'System Admin' },
      { code: 'student',   label: 'Student'   },
      { code: 'Not set',   label: 'Not set'   },
    ]);


    // Pipeline / Job log dropdowns. PipelineTypes excludes SCHEDULED_JOB because
    // the PipelineLog projection (admin-service.cds:115) filters it out — those
    // rows land in JobExecutionLog instead. PipelineStatuses is shared by both
    // projections.
    this.on('READ', 'PipelineTypes', () => [
      { code: 'CONTENT_PUBLISH',  label: 'Content Publish'  },
      { code: 'HUGO_BUILD',       label: 'Hugo Build'       },
      { code: 'MTA_DEPLOY',       label: 'MTA Deploy'       },
      { code: 'GITHUB_DISPATCH',  label: 'GitHub Dispatch'  }
    ]);
    this.on('READ', 'PipelineStatuses', () => [
      { code: 'RUNNING', label: 'Running' },
      { code: 'SUCCESS', label: 'Success' },
      { code: 'FAILED',  label: 'Failed'  }
    ]);
    // Account-merge status (mirrors IMS Java AccountMergeStatus enum).
    // CREATED     = user pair queued for merge, not yet picked up
    // IN_PROGRESS = merge actively running (rare; usually flips fast)
    // SCHEDULED   = waiting for the next account-merge-job cron tick
    // COMPLETED   = merge finished, secondary's TaskRecords/etc reassigned to primary
    // FAILED      = merge errored; row stays for forensic inspection
    this.on('READ', 'AccountMergeStatuses', () => [
      { code: 'CREATED',     label: 'Created'     },
      { code: 'IN_PROGRESS', label: 'In Progress' },
      { code: 'SCHEDULED',   label: 'Scheduled'   },
      { code: 'COMPLETED',   label: 'Completed'   },
      { code: 'FAILED',      label: 'Failed'      }
    ]);
    // Change-tracking modification dropdown — values are the i18n-resolved
    // ChangeView.modificationLabel strings (NOT the underlying db enum
    // codes), so they match what FE displays in the list-report. The
    // plugin's i18n hardcodes English Create/Update/Delete.
    this.on('READ', 'ChangeTypes', () => [
      { code: 'create', label: 'Create' },
      { code: 'update', label: 'Update' },
      { code: 'delete', label: 'Delete' }
    ]);
    // Privacy DSR action types — mirrors PrivacyProtectionActions.actionType
    // enum on the db side (SEARCH/DOWNLOAD/ANONYMIZE).
    this.on('READ', 'PrivacyActionTypes', () => [
      { code: 'SEARCH',    label: 'Search'    },
      { code: 'DOWNLOAD',  label: 'Download'  },
      { code: 'ANONYMIZE', label: 'Anonymize' }
    ]);

    // READ handler for the unbound in-memory AlertCtaTargets entity.
    this.on('READ', 'AlertCtaTargets', () => listCtaTargets());

    // (#763) READ handler for the unbound value-help entity PersonaTagChoices.
    // Returns all KNOWN_TAGS as { tag } rows for @Common.ValueList bindings on
    // HomepageShelves.personaTags / personaHidden.
    this.on('READ', 'PersonaTagChoices', () => KNOWN_TAGS.map((tag) => ({ tag })));

    // Default featuredOrder to max+1 so admins rarely type it.
    this.before('CREATE', 'FeaturedTasks', async (req) => {
      if (req.data.featuredOrder == null) {
        const { FeaturedTasks } = cds.entities('com.sap.developers.ims');
        const [row] = await db.run(SELECT.from(FeaturedTasks).columns('max(featuredOrder) as maxOrder'));
        req.data.featuredOrder = (row?.maxOrder ?? 0) + 1;
      }
    });

    // Bust the /build/featured cache on any curation change (draft activate + delete).
    this.after(['SAVE', 'CREATE', 'UPDATE', 'DELETE'], 'FeaturedTasks', () => {
      resetFeaturedCache();
    });

    // Value-help union for FeaturedTasks. Reads live from the three content
    // entities; honors $search/$filter/$top so FE type-ahead works.
    this.on('READ', 'FeaturedTaskCandidates', async (req) => {
      const { Missions, Groups, Tutorials } = cds.entities('com.sap.developers.ims');
      try {
        const [missions, groups, tutorials] = await Promise.all([
          db.run(SELECT.from(Missions).columns('legacyId', 'title', 'slug').where({ published: true })),
          db.run(SELECT.from(Groups).columns('legacyId', 'title', 'slug').where({ published: true })),
          db.run(SELECT.from(Tutorials).columns('legacyId', 'title', 'slug').where(`status = 'ACTIVE' or status is null`)),
        ]);
        let rows = [
          ...missions.map(m => ({ taskLegacyId: m.legacyId, taskType: 'MISSION', title: m.title || '', slug: m.slug || '' })),
          ...groups.map(g => ({ taskLegacyId: g.legacyId, taskType: 'GROUP', title: g.title || '', slug: g.slug || '' })),
          ...tutorials.map(t => ({ taskLegacyId: t.legacyId, taskType: 'TUTORIAL', title: t.title || '', slug: t.slug || '' })),
        ].filter(r => r.taskLegacyId != null && r.slug);

        // Honor a free-text search term from the value-help type-ahead.
        const term = req.query?.SELECT?.search?.[0]?.val
          ?? req._?.req?.query?.$search;
        if (term) {
          const t = String(term).replace(/(^"|"$)/g, '').toLowerCase();
          rows = rows.filter(r => r.title.toLowerCase().includes(t));
        }
        return rows;
      } catch (e) {
        req.warn?.(`FeaturedTaskCandidates READ failed: ${e.message}`);
        return [];
      }
    });

    // Feature Flag Viewer (#feature-flags): synthesize rows from the registry.
    // FeatureFlags is a @cds.persistence.skip entity, so there is no generic
    // DB handler behind us — this on('READ') must itself honor the OData query
    // options FE emits, or (a) the ObjectPage key-read `FeatureFlags(key='X')`
    // returns the whole array and FE renders row 0 every time, and (b) the
    // ListReport's $skip/$top paging is ignored so later rows never appear.
    this.on('READ', 'FeatureFlags', async (req) => {
      const all = await resolveFeatureFlags();
      const select = req.query?.SELECT ?? {};

      // 1) Key predicate → single-row read for the ObjectPage. CAP surfaces the
      //    key either as req.params[...] (keyed navigation) or as a `key = val`
      //    term in SELECT.where. Prefer params; fall back to parsing where.
      let keyVal;
      const params = req.params;
      if (Array.isArray(params) && params.length) {
        const last = params[params.length - 1];
        if (last && typeof last === 'object' && 'key' in last) keyVal = last.key;
        else if (typeof last === 'string') keyVal = last;
      }
      if (keyVal === undefined && Array.isArray(select.where)) {
        const w = select.where;
        for (let i = 0; i < w.length - 2; i++) {
          if (w[i]?.ref?.[0] === 'key' && w[i + 1] === '=' && w[i + 2] && 'val' in w[i + 2]) {
            keyVal = w[i + 2].val;
            break;
          }
        }
      }

      let rows = keyVal === undefined ? all : all.filter((r) => r.key === keyVal);

      // 2) $count=true → attach total (before paging) so FE's growing list and
      //    count header are correct.
      const wantsCount = select.count === true;
      const total = rows.length;

      // 3) $skip / $top → apply paging window from SELECT.limit. CQN wraps the
      //    numbers as { val: N } (and CAP injects a default limit of 1000 on
      //    every collection read), so unwrap before arithmetic — treating the
      //    wrapper object as a number yields NaN → slice(0,NaN) → [].
      const unwrap = (v) => (v && typeof v === 'object' && 'val' in v ? v.val : v);
      const offset = Number(unwrap(select.limit?.offset)) || 0;
      const rowsLimit = unwrap(select.limit?.rows);
      const rowsLimitNum = rowsLimit == null ? null : Number(rowsLimit);
      if (offset || rowsLimitNum != null) {
        rows = rows.slice(offset, rowsLimitNum != null ? offset + rowsLimitNum : undefined);
      }

      if (wantsCount) rows.$count = total;
      return rows;
    });

    // Bound row actions enable()/disable() on FeatureFlags (#2060). FeatureFlags
    // is a synthesized @cds.persistence.skip viewer, so these flip the backing
    // ImsConfig row for a kind:'db' flag and return the freshly re-resolved row
    // so FE refreshes it. Two actions (not one param'd toggle) render as clean
    // row buttons, mirroring NewsItems/approve|reject in content-moderation.
    const setFeatureFlagRow = async (req, enabled) => {
      // Bound-action key: CAP surfaces the entity key on req.params[0].key.
      const params = req.params;
      const last = Array.isArray(params) && params.length ? params[params.length - 1] : null;
      const key = last && typeof last === 'object' ? last.key : last;
      const desc = FEATURE_FLAGS.find((f) => f.key === key);
      if (!desc || desc.kind !== 'db' || !desc.imsConfigKey) {
        return req.reject(400, 'Only DB feature flags are togglable here');
      }
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const value = String(Boolean(enabled));
      const existing = await SELECT.one.from(ImsConfig).where({ key: desc.imsConfigKey });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value });
      } else {
        await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key: desc.imsConfigKey, value });
      }
      // Dispatch the cache bust to the owning module: the content.delta.* flags
      // keep their dedicated content-delta-flags.js cache (flagMeta returns null
      // for them since db-flags.js excludes them); everything else is generic.
      if (flagMeta(key)) bustFeatureFlagsCache();
      else bustContentDeltaFlagsCache();
      // Re-resolve (resolve.js reads ImsConfig live, not the cache) and return
      // the updated row so the FE list/object page reflects the new state.
      const all = await resolveFeatureFlags();
      return all.find((r) => r.key === key) ?? null;
    };

    this.on('enable', 'FeatureFlags', (req) => setFeatureFlagRow(req, true));
    this.on('disable', 'FeatureFlags', (req) => setFeatureFlagRow(req, false));

    // ---- SemaphoreConfig (#2477): synthesized viewer + string setter -------
    // Extract the entity key from a bound-action or object-page READ request.
    // CAP surfaces the key on req.params (last segment); a list→detail nav may
    // instead arrive as a {key: {'=': …}} equality in the WHERE. Returns the
    // key string, or null for a collection read.
    const keyFromReq = (req) => {
      const params = req.params;
      const last = Array.isArray(params) && params.length ? params[params.length - 1] : null;
      if (last && typeof last === 'object' && 'key' in last) return last.key;
      if (typeof last === 'string') return last;
      const where = req.query?.SELECT?.where;
      if (Array.isArray(where)) {
        // pattern: [ {ref:['key']}, '=', {val:'…'} ]
        const i = where.findIndex((t) => t && t.ref && t.ref[0] === 'key');
        if (i >= 0 && where[i + 1] === '=' && where[i + 2]?.val != null) return where[i + 2].val;
      }
      return null;
    };
    // READ synthesizes one row per shared descriptor key, layering the live
    // ImsConfig value over the documented default. @cds.persistence.skip, so
    // there is nothing to SELECT — we build the rows here and honor $filter on
    // key (single-row object-page fetch) plus $count.
    const resolveSemaphoreConfig = async () => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      let byKey = Object.create(null);
      try {
        const rows = await SELECT.from(ImsConfig)
          .columns('key', 'value')
          .where({ key: { in: SEMAPHORE_CONFIG_KEYS.map((k) => k.key) } });
        for (const r of rows || []) byKey[r.key] = r.value == null ? null : String(r.value);
      } catch (e) {
        cds.log('admin').warn(`SemaphoreConfig ImsConfig read failed, using defaults: ${e.message}`);
      }
      return SEMAPHORE_CONFIG_KEYS.map((d) => {
        const raw = d.key in byKey ? byKey[d.key] : null;
        const def = String(d.default ?? '');
        return {
          key: d.key,
          label: d.label,
          valueType: d.valueType,
          description: d.description,
          rawDbValue: raw,
          effectiveValue: raw !== null ? raw : def,
          defaultValue: def,
          isDefault: raw === null,
        };
      });
    };

    this.on('READ', 'SemaphoreConfig', async (req) => {
      let rows = await resolveSemaphoreConfig();
      // Object-page fetch: SemaphoreConfig(key='…') arrives as an equality on key.
      const keyEq = keyFromReq(req);
      if (keyEq != null) {
        const one = rows.find((r) => r.key === keyEq) ?? null;
        return one;
      }
      const wantsCount = req.query?.SELECT?.count;
      const total = rows.length;
      if (wantsCount) rows.$count = total;
      return rows;
    });

    // Upsert a single semaphore.sync.* key. Allowlisted against the shared
    // descriptor so an arbitrary ImsConfig key can never be written here.
    const writeSemaphoreValue = async (req, value) => {
      const key = keyFromReq(req);
      if (!key || !SEMAPHORE_CONFIG_KEY_SET.has(key)) {
        return req.reject(400, `Unknown semaphore config key: ${key}`);
      }
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      if (value === null) {
        // clearValue → remove the row so the documented default takes effect.
        await DELETE.from(ImsConfig).where({ key });
      } else {
        const existing = await SELECT.one.from(ImsConfig).where({ key });
        if (existing) {
          await UPDATE(ImsConfig, existing.ID).set({ value: String(value) });
        } else {
          await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key, value: String(value) });
        }
      }
      // The sync job reads ImsConfig live (its own short cache in readConfig runs
      // per-invocation), so no cache bust is needed here.
      const all = await resolveSemaphoreConfig();
      return all.find((r) => r.key === key) ?? null;
    };

    this.on('setValue', 'SemaphoreConfig', (req) => writeSemaphoreValue(req, req.data?.value ?? ''));
    this.on('clearValue', 'SemaphoreConfig', (req) => writeSemaphoreValue(req, null));

    // ---- AbapWorkspaceConfig (#3664): synthesized viewer + validated setter -
    const resolveAbapWorkspaceConfigRows = async () => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const byKey = Object.create(null);
      try {
        const rows = await SELECT.from(ImsConfig)
          .columns('key', 'value')
          .where({ key: { in: ABAP_WORKSPACE_CONFIG_KEYS.map((k) => k.key) } });
        for (const r of rows || []) byKey[r.key] = r.value == null ? null : String(r.value);
      } catch (e) {
        cds.log('admin').warn(`AbapWorkspaceConfig ImsConfig read failed, using defaults: ${e.message}`);
      }
      return ABAP_WORKSPACE_CONFIG_KEYS.map((d) => {
        const raw = Object.prototype.hasOwnProperty.call(byKey, d.key) ? byKey[d.key] : null;
        const def = getDefaultAbapWorkspaceConfigValue(d.key);
        return {
          key: d.key,
          label: d.label,
          valueType: d.valueType,
          description: d.description,
          minValue: d.min ?? null,
          maxValue: d.max ?? null,
          rawDbValue: raw,
          effectiveValue: raw !== null ? raw : def,
          defaultValue: def,
          isDefault: raw === null,
        };
      });
    };

    this.on('READ', 'AbapWorkspaceConfig', async (req) => {
      const rows = await resolveAbapWorkspaceConfigRows();
      const keyEq = keyFromReq(req);
      if (keyEq != null) {
        return rows.find((r) => r.key === keyEq) ?? null;
      }
      if (req.query?.SELECT?.count) rows.$count = rows.length;
      return rows;
    });

    const writeAbapWorkspaceConfigValue = async (req, rawValue) => {
      const key = keyFromReq(req);
      if (!key || !ABAP_WORKSPACE_CONFIG_KEY_SET.has(key)) {
        return req.reject(400, `Unknown ABAP workspace config key: ${key}`);
      }
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      if (rawValue === null) {
        await DELETE.from(ImsConfig).where({ key });
      } else {
        const validation = validateAbapWorkspaceConfigValue(key, rawValue);
        if (!validation.ok) {
          return req.reject(400, validation.error);
        }
        const existing = await SELECT.one.from(ImsConfig).where({ key });
        if (existing) {
          await UPDATE(ImsConfig, existing.ID).set({ value: validation.normalized });
        } else {
          await INSERT.into(ImsConfig).entries({
            ID: cds.utils.uuid(),
            key,
            value: validation.normalized,
          });
        }
      }
      invalidateAbapWorkspaceConfigCache();
      const all = await resolveAbapWorkspaceConfigRows();
      return all.find((r) => r.key === key) ?? null;
    };

    this.on('setValue', 'AbapWorkspaceConfig', (req) => writeAbapWorkspaceConfigValue(req, req.data?.value ?? ''));
    this.on('resetToDefault', 'AbapWorkspaceConfig', (req) => writeAbapWorkspaceConfigValue(req, null));

    // Virtual severityCrit element (drives @UI.LineItem Criticality coloring).
    // Information=3 (Neutral), Success=5 (Positive), Warning=2 (Critical), Error=1 (Negative)
    this.after('READ', 'Alerts', rows => {
      const arr = Array.isArray(rows) ? rows : [rows];
      for (const r of arr) {
        if (!r) continue;
        switch (r.severity) {
          case 'Success':     r.severityCrit = 5; break;
          case 'Warning':     r.severityCrit = 2; break;
          case 'Error':       r.severityCrit = 1; break;
          case 'Information':
          default:            r.severityCrit = 3; break;
        }
      }
    });

    // ─── after(READ, Tutorials) — #918 WCC isolation flag ───────────────
    //
    // Populate the virtual `isolated : Boolean` field on each Tutorials
    // row from the KgIsolation sidecar (populated nightly by
    // srv/jobs/kg-wcc-job.js). Batched per page — Fiori Elements requests
    // 30 rows/page by default, so this is one small IN-clause query per
    // list-report page load. Same shape as the after('READ', 'Concepts')
    // handler in srv/knowledge-graph-service.js.
    //
    // Fail-quiet: on any error (sidecar missing, HANA hiccup, deploy
    // skew), leave `isolated` unset. Fiori renders `null` boolean as no
    // badge — same visual result as false. No request-time throw ever
    // propagates to the client.
    //
    // Spec: docs/superpowers/specs/2026-07-04-918-kg-wcc-isolation-design.md
    this.after('READ', 'Tutorials', async (rows, req) => {
      const arr = Array.isArray(rows) ? rows : [rows];
      const slugs = arr.filter(Boolean).map((r) => r.slug).filter(Boolean);
      if (slugs.length === 0) return;
      try {
        const placeholders = slugs.map(() => '?').join(',');
        const flagged = await cds.tx(req).run(
          `SELECT SLUG FROM "COM_SAP_DEVELOPERS_IMS_KGISOLATION" ` +
            `WHERE VERTEXTYPE = ? AND SLUG IN (${placeholders})`,
          ['tutorial', ...slugs],
        );
        const set = new Set(flagged.map((r) => r.SLUG));
        for (const r of arr) {
          if (r && r.slug) r.isolated = set.has(r.slug);
        }
      } catch (err) {
        cds.log('kg-wcc').warn(
          `admin-service: isolated flag lookup failed on Tutorials; leaving field unset (${err?.message ?? err})`,
        );
      }
    });

    // ─── after(READ, Tutorials) — lifecycle source & preview links ──────
    //
    // Populate the 8 virtual link fields for ACTIVE tutorials only. QA + main
    // preview links are relative (env-correct) and depend only on the slug, so
    // they're set unconditionally for ACTIVE rows. GitHub source/Contributions
    // links need the live repo mapping, read from RepoCatalog in one batched
    // IN-clause query (same shape as the isolated handler above).
    //
    // Fail-quiet: on any RepoCatalog SELECT error, leave the GitHub fields
    // unset (QA/main already set) — never throw to the client. Mirrors the
    // #918 isolated-flag posture.
    //
    // Spec: docs/superpowers/specs/2026-07-28-tutorial-lifecycle-source-preview-links-design.md
    this.after('READ', 'Tutorials', async (rows, req) => {
      const arr = Array.isArray(rows) ? rows : [rows];
      const active = arr.filter((r) => r && r.status === 'ACTIVE' && r.slug);
      if (active.length === 0) return;

      // Best-effort RepoCatalog lookup keyed by slug → {owner, repo, branch}.
      const catalog = new Map();
      try {
        const slugs = active.map((r) => r.slug);
        const placeholders = slugs.map(() => '?').join(',');
        const catRows = await cds.tx(req).run(
          `SELECT SLUG, OWNER, REPO, BRANCH FROM "COM_SAP_DEVELOPERS_IMS_REPOCATALOG" ` +
            `WHERE SLUG IN (${placeholders})`,
          slugs,
        );
        for (const c of catRows) {
          catalog.set(c.SLUG, { owner: c.OWNER, repo: c.REPO, branch: c.BRANCH });
        }
      } catch (err) {
        cds.log('admin').warn(
          `tutorial links: RepoCatalog lookup failed; GitHub links left unset (${err?.message ?? err})`,
        );
      }

      for (const r of active) {
        const cat = catalog.get(r.slug) || {};
        Object.assign(
          r,
          buildTutorialLinks({
            status: r.status,
            slug: r.slug,
            owner: cat.owner,
            repo: cat.repo,
            branch: cat.branch,
          }),
        );
      }
    });

    // ─── after(READ, Missions/Groups) — published-only preview links ────
    //
    // Populate the 4 virtual preview-link fields for published rows only.
    // Missions/Groups are served on /tutorials/{mission|group}-{slug}
    // (content-store.js catalog branch), so the links carry that prefix.
    // Pure computation over fields already on the row — no DB lookup, no
    // throw source; the defensive `if (!r) continue` guards a malformed row.
    //
    // Spec: docs/superpowers/specs/2026-07-28-mission-group-preview-links-design.md
    //
    // FE column-injection guard: Fiori Elements V4 builds a column-limited
    // $select from OP annotations only. Neither Missions nor Groups OP
    // references `slug`, so FE never requests it, and the after('READ')
    // decorator would see r.slug === undefined → helper hits its !slug guard →
    // all links render as empty cells for every published row.
    //
    // Fix: when an explicit SELECT column list exists, ensure both `slug` and
    // `published` are in it before the query hits the DB. If columns is
    // undefined (SELECT *) we do nothing — all columns are already coming back.
    this.before('READ', ['Missions', 'Groups'], (req) => {
      const cols = req.query?.SELECT?.columns;
      if (!Array.isArray(cols)) return; // SELECT * — nothing to do
      const has = (name) => cols.some((c) => c.ref && c.ref[c.ref.length - 1] === name);
      if (!has('slug'))      cols.push({ ref: ['slug'] });
      if (!has('published')) cols.push({ ref: ['published'] });
    });

    this.after('READ', 'Missions', (rows) => {
      const arr = Array.isArray(rows) ? rows : [rows];
      for (const r of arr) {
        if (!r) continue;
        Object.assign(r, buildPreviewLinks({ published: r.published, slug: r.slug, kind: 'mission' }));
      }
    });

    this.after('READ', 'Groups', (rows) => {
      const arr = Array.isArray(rows) ? rows : [rows];
      for (const r of arr) {
        if (!r) continue;
        Object.assign(r, buildPreviewLinks({ published: r.published, slug: r.slug, kind: 'group' }));
      }
    });

    // #1018 — populate the virtual `hasValue : Boolean` field on each
    // Secrets row. Fires on every /admin-ui/#secrets List Report refresh.
    // Uses the shared 5-min presence cache so the 11-row LR doesn't hammer
    // credstore on every $refresh. Fail-quiet: on any error, leave the
    // field unset (Fiori renders null boolean as no badge — better than
    // showing "missing" for what might be a transient credstore blip).
    //
    // Purpose: today's failure mode (2026-07-06) was a row that showed
    // `lastRotatedAt` set + happy admin-UI status, but the credstore
    // itself had no value. Admin visually indistinguishable from a
    // working row. This surface makes the miss obvious in the LR.
    this.after('READ', 'Secrets', async (rows) => {
      await populateSecretPresence(rows, checkSecretPresence);
    });

    // Ensure singleton row exists for ChatSettings (defensive — seed CSV
    // populates this on cds deploy; this covers fresh in-memory test DBs).
    const CHAT_SETTINGS_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8a7';
    this.before('READ', 'ChatSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.ChatSettings')
        .where({ ID: CHAT_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.ChatSettings').entries({
          ID: CHAT_SETTINGS_SINGLETON_ID,
          enabled: false,
          maxRequestsPerUser: 100
        });
      }
    });

    // #3349: 10-minute in-memory cache of live-discovered SAP AI Core models
    // (merged with the curated catalog in @tutorials/core/ai-model-catalog.js).
    // Fail-open to the curated catalog when no aicore VCAP binding is present.
    let _aiModelsCache = null;
    let _aiModelsCacheExpiresAt = 0;
    const AI_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;

    async function resolveValidAiCoreModels() {
      const now = Date.now();
      if (_aiModelsCache && now < _aiModelsCacheExpiresAt && !globalThis.__TEST_listAiCoreModels) {
        return _aiModelsCache;
      }
      const chatById = new Map(AI_CORE_CHAT_MODELS.map(m => [m.id, {
        id: m.id,
        label: m.label,
        provider: m.provider,
        tier: m.tier || 'balanced',
        supportsTemperature: Boolean(m.supportsTemperature),
      }]));
      const embeddingById = new Map(AI_CORE_EMBEDDING_MODELS.map(m => [m.id, {
        id: m.id,
        label: m.label,
        provider: m.provider,
      }]));

      try {
        const listFn = globalThis.__TEST_listAiCoreModels ?? (async () => {
          if (!process.env.VCAP_SERVICES && !process.env.AICORE_SERVICE_KEY) return [];
          const { listModels, filterFoundationModelsNonDeprecated } = await import('@sap-ai-sdk/ai-api');
          const raw = await listModels();
          return filterFoundationModelsNonDeprecated(raw);
        });
        const liveModels = await listFn();
        if (Array.isArray(liveModels)) {
          for (const item of liveModels) {
            const id = item?.model;
            if (!id || typeof id !== 'string') continue;
            const latest = item.versions?.find(v => v.isLatest) ?? item.versions?.[0];
            const caps = Array.isArray(latest?.capabilities) ? latest.capabilities : [];
            const provider = item.provider || 'SAP AI Core';
            const display = item.displayName || id;
            if (caps.includes('embedding')) {
              if (!embeddingById.has(id)) {
                embeddingById.set(id, { id, label: `${ provider } ${ display } (${ id })`, provider });
              }
            } else if (caps.includes('text-generation') || latest?.streamingSupported) {
              if (!chatById.has(id)) {
                chatById.set(id, {
                  id,
                  label: `${ provider } ${ display } (${ id })`,
                  provider,
                  tier: caps.includes('reasoning') ? 'reasoning' : 'balanced',
                  supportsTemperature: modelSupportsTemperature(id),
                });
              }
            }
          }
        }
      } catch (err) {
        cds.log('admin-service').debug?.(`AI Core live model discovery skipped: ${ err?.message ?? err }`);
      }

      const payload = {
        defaultModel: DEFAULT_MODEL_NAME,
        defaultEmbeddingModel: DEFAULT_EMBEDDING_MODEL,
        chatModels: [...chatById.values()],
        embeddingModels: [...embeddingById.values()],
        chatModelIds: new Set(chatById.keys()),
        embeddingModelIds: new Set(embeddingById.keys()),
      };
      if (!globalThis.__TEST_listAiCoreModels) {
        _aiModelsCache = payload;
        _aiModelsCacheExpiresAt = now + AI_MODELS_CACHE_TTL_MS;
      }
      return payload;
    }

    // #3349: Validate ChatSettings model fields against the valid SAP AI Core
    // model catalog (plus any live-discovered models). Normalizes blank strings
    // to null so "server default / inherit primary" is stored cleanly.
    this.before(['CREATE', 'UPDATE', 'NEW', 'PATCH'], 'ChatSettings', async (req) => {
      if (!req.data) return;
      const CHAT_MODEL_FIELDS = ['modelName', 'reasoningModelName', 'batchModelName'];
      let discovered = null;
      for (const field of CHAT_MODEL_FIELDS) {
        if (!(field in req.data)) continue;
        const raw = req.data[field];
        if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
          req.data[field] = null;
          continue;
        }
        const trimmed = typeof raw === 'string' ? raw.trim() : String(raw);
        req.data[field] = trimmed;
        if (!isValidChatModel(trimmed)) {
          discovered = discovered ?? await resolveValidAiCoreModels();
          if (!isValidChatModel(trimmed, discovered.chatModelIds)) {
            return req.reject(
              400,
              `Invalid ${ field } '${ trimmed }'. Choose a valid SAP AI Core chat model (e.g. ${ DEFAULT_MODEL_NAME }, gpt-6.1-sol, gemini-4-hydrogen, anthropic--claude-4.6-sonnet).`
            );
          }
        }
      }

      if ('embeddingModel' in req.data) {
        const raw = req.data.embeddingModel;
        if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
          req.data.embeddingModel = null;
        } else {
          const trimmed = typeof raw === 'string' ? raw.trim() : String(raw);
          req.data.embeddingModel = trimmed;
          if (!isValidEmbeddingModel(trimmed)) {
            discovered = discovered ?? await resolveValidAiCoreModels();
            if (!isValidEmbeddingModel(trimmed, discovered.embeddingModelIds)) {
              return req.reject(
                400,
                `Invalid embeddingModel '${ trimmed }'. Choose a valid SAP AI Core embedding model (e.g. ${ DEFAULT_EMBEDDING_MODEL }, text-embedding-3-large, gemini-embedding).`
              );
            }
          }
        }
      }

      // #3476: Validate Joule Memory numeric bounds (maxMemoriesPerUser: 10..250,
      // memoryTokenBudget: 200..2000).
      if ('maxMemoriesPerUser' in req.data && req.data.maxMemoriesPerUser != null) {
        const cap = Number(req.data.maxMemoriesPerUser);
        if (!Number.isInteger(cap) || cap < 10 || cap > 250) {
          return req.reject(400, 'maxMemoriesPerUser must be an integer between 10 and 250.');
        }
      }
      if ('memoryTokenBudget' in req.data && req.data.memoryTokenBudget != null) {
        const budget = Number(req.data.memoryTokenBudget);
        if (!Number.isInteger(budget) || budget < 200 || budget > 2000) {
          return req.reject(400, 'memoryTokenBudget must be an integer between 200 and 2000.');
        }
      }
    });

    // DevtoberfestConfig is multi-row + draft-enabled (spec 2026-06-24).
    // The `isActive` flag enforces "at most one active row" via a CDS
    // handler instead of a DB-level partial index. When a draft is
    // activated with isActive=true, deactivate every OTHER row in the
    // same transaction so the invariant always holds.
    this.before(['CREATE', 'UPDATE', 'NEW', 'PATCH'], 'DevtoberfestConfig', async (req) => {
      await ensureDevtoberfestActiveFlagInvariant(req);
    });

    // #752: LegacyRedirects.toPath must be a same-origin absolute path or an
    // https URL on an allowlisted SAP host. The resolver rejects disallowed
    // external targets at index-build time as a backstop, but this hook stops
    // bad rows from being written at all so the admin gets immediate feedback
    // rather than silently-dropped redirects.
    this.before(['CREATE', 'UPDATE', 'NEW', 'PATCH'], 'LegacyRedirects', async (req) => {
      const toPath = req.data?.toPath;
      if (toPath === undefined) return; // PATCH that doesn't touch toPath — fine
      if (typeof toPath !== 'string' || toPath.length === 0) {
        return req.reject(400, 'toPath is required and must be a non-empty string');
      }
      if (!isAllowedTarget(toPath)) {
        return req.reject(400, 'toPath must be a same-origin path (/…) or an https URL on an allowlisted SAP host (community.sap.com, pages.community.sap.com, opensource.sap.com, www.sap.com, help.sap.com)');
      }
    });

    // Ensure singleton row exists for KnowledgeGraphSettings. The seed CSV is
    // header-only (no data row); without this hook OData V4 returns 404 on the
    // singleton's first read. Defaults mirror the admin form's placeholders.
    // UUID is one greater than CHAT_SETTINGS_SINGLETON_ID (c8a7) by convention.
    const KG_SETTINGS_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8a8';
    this.before('READ', 'KnowledgeGraphSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.KnowledgeGraphSettings')
        .where({ ID: KG_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.KnowledgeGraphSettings').entries({
          ID: KG_SETTINGS_SINGLETON_ID,
          enabled: false,
          extractBuildCap: 200,
          mergeSimThreshold: 0.92,
          mergeSimThresholdExtract: 0.85,
          learningPathEnabled: false
        });
      }
    });

    // Ensure singleton row exists for UiEventsSettings. The seed CSV stays
    // empty (HDI-clobbers-admin-edits footgun documented in
    // [feedback_cap_csv_seeds_clobber_admin_data]), so on a fresh subaccount
    // cutover (DevRel & Community Tools, 2026-06) the table is empty and
    // every PATCH from the admin UI returned 404 because OData singleton
    // semantics require the row to exist before write.
    // UUID convention: one greater than KG_SETTINGS_SINGLETON_ID (c8a8).
    const UI_EVENTS_SETTINGS_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8a9';
    this.before('READ', 'UiEventsSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.UiEventsSettings')
        .where({ ID: UI_EVENTS_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.UiEventsSettings').entries({
          ID: UI_EVENTS_SETTINGS_SINGLETON_ID,
          enabled: true   // matches the admin tile's "ON" default
        });
      }
    });

    // Ensure singleton rows exist for the four remaining @odata.singleton
    // projections (TenantSettings, DisplaySettings, SearchSettings, NavigatorSettings).
    // Same root cause + fix pattern as UiEventsSettings above: empty backing
    // table → OData v4 singleton READ returns 404 → admin-UI PATCH fails with
    // 404 because the target singleton doesn't exist for the update to land on.
    // Discovered 2026-06-26 when admin tiles for Tenant + Display silently
    // failed to save. The Search + Navigator handlers preempt the same trap.
    // Default values are lifted from each resolver's DEFAULTS object so an
    // operator opening the tile sees the same values the runtime would have
    // resolved anyway, then can edit-and-save without surprise.
    //
    // UUID convention continues sequentially from c8a9 (UiEvents).
    const TENANT_SETTINGS_SINGLETON_ID    = '00000000-0000-0000-0000-00000000c8aa';
    const DISPLAY_SETTINGS_SINGLETON_ID   = '00000000-0000-0000-0000-00000000c8ab';
    const SEARCH_SETTINGS_SINGLETON_ID    = '00000000-0000-0000-0000-00000000c8ac';
    const NAVIGATOR_SETTINGS_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8ad';

    this.before('READ', 'TenantSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.TenantSettings')
        .where({ ID: TENANT_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.TenantSettings').entries({
          ID: TENANT_SETTINGS_SINGLETON_ID,
          // Mirrors srv/lib/runtime-config/tenant-settings.js DEFAULTS so the
          // admin tile shows what the runtime would have resolved if the row
          // were absent. Operators edit-from-defaults; they don't face empty
          // fields and have to guess the right values.
          allowedCorsOrigins: 'http://localhost:1313,http://localhost:5000,http://localhost:4004',
          rebuildTargetEnv: 'dev',
          techUsers: '',
          techUsersMapping: ''
        });
      }
    });

    this.before('READ', 'DisplaySettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.DisplaySettings')
        .where({ ID: DISPLAY_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.DisplaySettings').entries({
          ID: DISPLAY_SETTINGS_SINGLETON_ID,
          // Mirrors srv/lib/runtime-config/display-settings.js DEFAULTS.
          dashboardUrl: 'https://tutorials-approuter.cfapps.eu10-005.hana.ondemand.com/ui/tutorialDashboard'
        });
      }
    });

    this.before('READ', 'SearchSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.SearchSettings')
        .where({ ID: SEARCH_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.SearchSettings').entries({
          ID: SEARCH_SETTINGS_SINGLETON_ID,
          // Mirrors srv/lib/runtime-config/search-settings.js DEFAULTS.
          rateLimitMax: 60,
          rateLimitWindowMs: 60_000
        });
      }
    });

    this.before('READ', 'NavigatorSettings', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.NavigatorSettings')
        .where({ ID: NAVIGATOR_SETTINGS_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.NavigatorSettings').entries({
          ID: NAVIGATOR_SETTINGS_SINGLETON_ID,
          // Mirrors srv/lib/runtime-config/navigator-settings.js DEFAULTS.
          includeNestedGroups: false
        });
      }
    });

    // #777 followup (2026-06-30) — belt-and-suspenders Admin guard for the
    // MyTutorials entity (Advocate Object Page ownedTutorials facet source).
    // AdminService is already @requires:'Admin' at service level so this is
    // redundant in practice, but makes the intent explicit and mirrors the
    // pattern used for other sensitive admin-only reads in this file.
    this.before('READ', 'MyTutorials', (req) => {
      if (!req.user.is('Admin')) return req.reject(403);
    });

    // #639: HomepageConfig is a singleton; auto-init a default row on first
    // READ so a fresh subaccount doesn't 404. Pattern matches ChatSettings.
    // UUID convention: one greater than NAVIGATOR_SETTINGS_SINGLETON_ID (c8ad).
    const HOMEPAGE_CONFIG_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8ae';
    this.before('READ', 'HomepageConfig', async () => {
      const exists = await SELECT.one.from('com.sap.developers.ims.HomepageConfig')
        .where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID });
      if (!exists) {
        await INSERT.into('com.sap.developers.ims.HomepageConfig').entries({
          ID: HOMEPAGE_CONFIG_SINGLETON_ID,
          developerNewsPlaylistId: null,
          videoBandEnabled: true,
          eventsBandEnabled: true,
          communityLaneEnabled: true,
          personalizationEnabled: false,
          editorAllowAdminPublish: false,
          layoutEngineEnabled: true,
        });
      }
    });

    // #3474: Mandatory Privilege-Escalation Guard — only SuperAdmin can modify
    // HomepageConfig.editorAllowAdminPublish via direct OData UPDATE/PATCH.
    this.before(['UPDATE', 'PATCH'], 'HomepageConfig', guardHomepageConfigAdminPublish);
    if (this.entities.HomepageConfig?.drafts) {
      this.before(['UPDATE', 'PATCH'], this.entities.HomepageConfig.drafts, guardHomepageConfigAdminPublish);
    }

    // #759: VerbDefinitions auto-init. Cardinality is exactly 7 (#1029) —
    // one per HomepageVerb enum value. Seed CSV in
    // db/data/com.sap.developers.ims-VerbDefinitions.csv is canonical;
    // this handler is the defensive runtime fallback (matches
    // HomepageConfig pattern above). Defaults imported from
    // ./lib/homepage/verb-shelf-defaults.js — same module tests derive
    // expected row counts from (#1089).
    this.before('READ', 'VerbDefinitions', async () => {
      const existing = await SELECT.from('com.sap.developers.ims.VerbDefinitions').columns('verbKey');
      if (existing.length >= VERB_DEFAULTS.length) return;
      const have = new Set(existing.map(r => r.verbKey));
      const missing = VERB_DEFAULTS
        .filter(d => !have.has(d.verbKey))
        .map(d => ({ ...d, authoringStatus: 'BLANK' }));
      if (missing.length > 0) {
        await INSERT.into('com.sap.developers.ims.VerbDefinitions').entries(missing);
      }
    });

    // #759: ShelfDefinitions auto-init. Cardinality is exactly 4.
    // Same pattern as VerbDefinitions.
    this.before('READ', 'ShelfDefinitions', async () => {
      const existing = await SELECT.from('com.sap.developers.ims.ShelfDefinitions').columns('shelfKey');
      if (existing.length >= SHELF_DEFAULTS.length) return;
      const have = new Set(existing.map(r => r.shelfKey));
      const missing = SHELF_DEFAULTS
        .filter(d => !have.has(d.shelfKey))
        .map(d => ({ ...d, authoringStatus: 'BLANK' }));
      if (missing.length > 0) {
        await INSERT.into('com.sap.developers.ims.ShelfDefinitions').entries(missing);
      }
    });

    // (#1033) CommunityBlogSources auto-init. Defensive runtime fallback
    // mirroring the seed CSV in db/data — protects fresh subaccounts where
    // the CSV hasn't landed yet (or the auto-init fires before the DB
    // deployer). Only inserts if the table is empty; individual missing
    // rows are NOT re-inserted (that would fight admin deletes).
    // Defaults + apiQuery backfill live in ./lib/community-blog-source-defaults.js
    // so the cron path (fetchAllSources) shares the exact same source of
    // truth — the READ hook is no longer the only place the backfill runs.
    this.before('READ', 'CommunityBlogSources', async () => {
      const CBS = 'com.sap.developers.ims.CommunityBlogSources';
      const existing = await SELECT.from(CBS).columns('ID');
      if (existing.length === 0) {
        await INSERT.into(CBS).entries(COMMUNITY_BLOG_SOURCE_DEFAULTS);
        return;
      }
      // Backfill apiQuery on managed rows that predate the #1144 column.
      await backfillManagedApiQuery(cds.db);
    });

    this.before(['CREATE', 'UPDATE'], 'CommunityBlogSources', (req) => {
      const q = req.data?.apiQuery;
      // Null/absent is allowed (source falls back to curl); only validate when set.
      if (q != null && q !== '' && !validateApiQuery(q)) {
        return req.reject(400, `Invalid apiQuery — allowed: field comparisons joined by AND/OR only`);
      }
    });

    // (#644 Task 9) Validate layout/solution JSON on Puzzle writes.
    // Metadata-only patches (neither field present) are allowed through.
    // Also lowercases slug for canonical consistency.
    this.before(['CREATE', 'UPDATE'], 'Puzzles', (req) => {
      const { layout, solution } = req.data;
      if (layout == null && solution == null) return; // metadata-only patch
      const v = validatePuzzle({ layout: layout || '{}', solution: solution || '{}' });
      if (!v.ok) return req.reject(400, `Invalid puzzle: ${v.error}`);
      if (typeof req.data.slug === 'string') req.data.slug = req.data.slug.toLowerCase();
    });

    // (#1033) Reclassify — resets a CommunityBlogPosts row so the
    // classifier drain re-picks it on the next 15-min tick. SuperAdmin
    // gate via req.user.is('Admin') is enforced by the service's
    // @requires: 'Admin' — this handler runs only if authenticated.
    this.on('reclassifyCommunityBlogPost', async (req) => {
      const { ID } = req.data;
      if (!ID) return req.reject(400, 'ID is required');
      const updated = await UPDATE('com.sap.developers.ims.CommunityBlogPosts')
        .set({
          aiVerdict:      'PENDING',
          aiClassifiedAt: null,
          aiReason:       null,
          aiConfidence:   null,
          attemptCount:   0,
        })
        .where({ ID });
      resetCommunityBlogsCache();
      return updated > 0;
    });

    // (#1033) Invalidate the public /homepage/communityBlogs cache whenever
    // an admin toggles pinned / adminOverride, deletes a post, or CRUDs a
    // source. after-hooks fire on both direct writes and draft activation.
    for (const target of ['CommunityBlogPosts', 'CommunityBlogSources']) {
      this.after(['UPDATE', 'CREATE', 'DELETE'], target, () => {
        try { resetCommunityBlogsCache(); }
        catch (err) { /* best-effort */ }
      });
    }

    // Auto-assign legacyId on creation for entities that need it
    const legacyKeyedEntities = [
      'Users', 'Tutorials', 'Missions', 'Groups', 'Events', 'TaskRecords',
      'StepFailures', 'Tags', 'Accomplishments', 'AccomplishmentRecords',
      'PrizeRecords', 'TutorialMeta', 'TutorialContributors', 'TutorialRepositories',
      'FeaturedTasks', 'PrimaryAccounts', 'SecondaryAccounts', 'PrivacyProtectionActions',
      'CompletionPaths', 'CompletionPathItems',
      'GroupPathItems', 'EventRegistrations', 'Puzzles'
    ];
    for (const entity of legacyKeyedEntities) {
      this.before('CREATE', entity, async (req) => {
        if (!req.data.legacyId) {
          req.data.legacyId = await getNextLegacyId(entity, db);
        }
      });
    }

    // Gap-number itemOrder for new GroupPathItems rows so inline-created items
    // get a sensible order without the user typing one. NEW fires on draft
    // inline create (visible immediately); CREATE covers programmatic posts.
    const setGroupItemOrder = async (req) => {
      if (req.data.itemOrder != null) return;
      const groupId = req.data.group_ID
        || (Array.isArray(req.params) && req.params[0] && req.params[0].ID);
      if (!groupId) return;
      const row = await SELECT.one.from(req.target)
        .columns('max(itemOrder) as maxOrder')
        .where({ group_ID: groupId });
      req.data.itemOrder = ((row?.maxOrder ?? 0) + 10);
    };
    this.before('NEW', 'GroupPathItems.drafts', setGroupItemOrder);
    this.before('CREATE', 'GroupPathItems', setGroupItemOrder);

    // Gap-number pathOrder for new CompletionPaths rows so inline-created paths
    // get a sensible order without the user typing one. NEW fires on draft
    // inline create (visible immediately); CREATE covers programmatic posts.
    const setPathOrder = async (req) => {
      if (req.data.pathOrder != null) return;
      const missionId = req.data.mission_ID
        || (Array.isArray(req.params) && req.params[0] && req.params[0].ID);
      if (!missionId) return;
      const row = await SELECT.one.from(req.target)
        .columns('max(pathOrder) as maxOrder')
        .where({ mission_ID: missionId });
      req.data.pathOrder = ((row?.maxOrder ?? 0) + 10);
    };
    this.before('NEW', 'CompletionPaths.drafts', setPathOrder);
    this.before('CREATE', 'CompletionPaths', setPathOrder);

    // Issue #172 — refuse incoherent alt-group shapes.
    // Per PR 2 reviewer addendum item G: enforceMultiMember=false on CREATE
    // (authors create members one at a time in Fiori draft).
    this.before('CREATE', 'CompletionPathItems', makeAltGroupHandler('CompletionPathItems', 'path_ID', 'CREATE'));
    this.before('UPDATE', 'CompletionPathItems', makeAltGroupHandler('CompletionPathItems', 'path_ID', 'UPDATE'));
    this.before('CREATE', 'GroupPathItems',      makeAltGroupHandler('GroupPathItems',      'group_ID', 'CREATE'));
    this.before('UPDATE', 'GroupPathItems',      makeAltGroupHandler('GroupPathItems',      'group_ID', 'UPDATE'));

    // #2732 — self-heal: when a completion path mapping changes, reconcile the
    // affected mission/group's stored GROUP/MISSION records for all touched
    // users. Fire-and-forget in a detached tx; a reconcile fault must never
    // fail the author's SAVE.
    //
    // DELETE resolution: in CAP the row is already deleted before the
    // after('DELETE') handler fires. We capture the parent FK in before('DELETE')
    // onto req._cpiPathId / req._gpiGroupId so the after-hook can still resolve
    // the parent entity even after the row is gone.
    const fireReconcile = (kind, legacyId) => {
      if (legacyId == null) return;
      setImmediate(() => {
        cds.tx(async (tx) => { await reconcileEntityForUsers({ kind, legacyId, db: tx }); })
          .catch(err => cds.log('rollup').error('SAVE-triggered reconcile failed (non-fatal):', err.message));
      });
    };

    const resolveMissionLegacyForPath = async (pathId) => {
      if (!pathId) return null;
      const { CompletionPaths, Missions } = cds.entities('com.sap.developers.ims');
      const [p] = await SELECT.from(CompletionPaths).columns('mission_ID').where({ ID: pathId });
      if (!p?.mission_ID) return null;
      const [m] = await SELECT.from(Missions).columns('legacyId').where({ ID: p.mission_ID });
      return m?.legacyId ?? null;
    };
    const resolveGroupLegacy = async (groupId) => {
      if (!groupId) return null;
      const { Groups } = cds.entities('com.sap.developers.ims');
      const [g] = await SELECT.from(Groups).columns('legacyId').where({ ID: groupId });
      return g?.legacyId ?? null;
    };
    const resolveMissionsNestingGroup = async (groupId) => {
      if (!groupId) return [];
      const { CompletionPathItems: CPI, CompletionPaths, Missions } = cds.entities('com.sap.developers.ims');
      const items = await SELECT.from(CPI).columns('path_ID').where({ taskType: 'GROUP', group_ID: groupId });
      if (!items.length) return [];
      const paths = await SELECT.from(CompletionPaths).columns('mission_ID')
        .where({ ID: { in: items.map(i => i.path_ID) } });
      const missionIds = [...new Set(paths.map(p => p.mission_ID).filter(Boolean))];
      if (!missionIds.length) return [];
      const missions = await SELECT.from(Missions).columns('legacyId')
        .where({ ID: { in: missionIds } });
      return missions.map(m => m.legacyId).filter(v => v != null);
    };

    // before('DELETE') — capture parent FK before the row is physically removed
    // so the after('DELETE') hook can still resolve the parent.
    this.before('DELETE', 'CompletionPathItems', async (req) => {
      try {
        // CAP surfaces the key in different places depending on the delete form:
        //   keyed-navigation (OData): req.data.ID or req.params[0].ID
        //   WHERE-clause (service.tx()): req.query.DELETE.where[2].val
        const id = req.data?.ID
          ?? req.params?.[0]?.ID
          ?? req.params?.[0]
          ?? req.query?.DELETE?.where?.[2]?.val;
        if (!id) return;
        const { CompletionPathItems: CPI } = cds.entities('com.sap.developers.ims');
        const [row] = await SELECT.from(CPI).columns('path_ID').where({ ID: id });
        if (row?.path_ID) req._cpiPathId = row.path_ID;
      } catch (_) { /* fail-open — if we can't capture, after-hook is a no-op */ }
    });
    this.before('DELETE', 'GroupPathItems', async (req) => {
      try {
        const id = req.data?.ID
          ?? req.params?.[0]?.ID
          ?? req.params?.[0]
          ?? req.query?.DELETE?.where?.[2]?.val;
        if (!id) return;
        const { GroupPathItems: GPI } = cds.entities('com.sap.developers.ims');
        const [row] = await SELECT.from(GPI).columns('group_ID').where({ ID: id });
        if (row?.group_ID) req._gpiGroupId = row.group_ID;
      } catch (_) { /* fail-open */ }
    });

    const onCompletionPathItemChange = async (_data, req) => {
      // path_ID is present on CREATE/UPDATE; for DELETE we use the before-hook capture.
      const pathId = req.data?.path_ID ?? req._cpiPathId
        ?? (Array.isArray(req.params) && req.params[0]?.path_ID);
      const legacyId = await resolveMissionLegacyForPath(pathId).catch(() => null);
      fireReconcile('MISSION', legacyId);
    };
    const onGroupPathItemChange = async (_data, req) => {
      const groupId = req.data?.group_ID ?? req._gpiGroupId
        ?? (Array.isArray(req.params) && req.params[0]?.group_ID);
      const groupLegacy = await resolveGroupLegacy(groupId).catch(() => null);
      fireReconcile('GROUP', groupLegacy);
      const missionLegacyIds = await resolveMissionsNestingGroup(groupId).catch(() => []);
      for (const mLegacy of missionLegacyIds) fireReconcile('MISSION', mLegacy);
    };

    this.after(['CREATE', 'UPDATE', 'DELETE'], 'CompletionPathItems', onCompletionPathItemChange);
    this.after(['CREATE', 'UPDATE', 'DELETE'], 'GroupPathItems', onGroupPathItemChange);

    // #2732 — root-level after-hooks for the normal Fiori draft-activation path.
    // CAP only fires CREATE/UPDATE on the ROOT active entity (Missions/Groups) on
    // draftActivate — "events aren't automatically triggered on composition entities"
    // (CAP docs: Deeply Structured Documents). The child-entity hooks above cover
    // direct programmatic writes and DELETEs; these root hooks cover the admin
    // edit-and-save (draft activation) flow.
    // SAVE is used here: on draft-enabled entities SAVE fires specifically on
    // draftActivate (not the same as CREATE/UPDATE); on non-draft active entities
    // it is a shorthand for CREATE+UPDATE. Both production paths are covered.
    const onMissionSave = async (_data, req) => {
      try {
        const legacyId = req.data?.legacyId
          ?? (req.data?.ID ? (await SELECT.one.from(cds.entities('com.sap.developers.ims').Missions)
            .columns('legacyId').where({ ID: req.data.ID }))?.legacyId : null);
        fireReconcile('MISSION', legacyId);
      } catch (_) { /* fail-open */ }
    };
    const onGroupSave = async (_data, req) => {
      try {
        const { Groups } = cds.entities('com.sap.developers.ims');
        const groupId = req.data?.ID ?? req.params?.[0]?.ID;
        const legacyId = req.data?.legacyId
          ?? (groupId ? (await SELECT.one.from(Groups).columns('legacyId').where({ ID: groupId }))?.legacyId : null);
        fireReconcile('GROUP', legacyId);
        // Also reconcile missions that nest this group.
        if (groupId) {
          const missionLegacyIds = await resolveMissionsNestingGroup(groupId).catch(() => []);
          for (const mLegacy of missionLegacyIds) fireReconcile('MISSION', mLegacy);
        }
      } catch (_) { /* fail-open */ }
    };
    this.after('SAVE', 'Missions', onMissionSave);
    this.after('SAVE', 'Groups', onGroupSave);

    // #2909 — draft DISCARD reconcile. With cds.fiori.draft_admin_integrity on,
    // discarding a Mission/Group draft cascade-deletes its draft CompletionPathItems/
    // GroupPathItems at the DB level, bypassing the per-row after('DELETE') reconcile
    // hooks above. These root DISCARD handlers restore rollup correctness by firing
    // reconcile for the ACTIVE entity's legacyId (the discard reverts the draft to
    // the active state, so we reconcile against that). DISCARD fires at the draft
    // root regardless of the child-row cascade. Fail-open like the SAVE hooks.
    const onMissionDiscard = async (_data, req) => {
      try {
        const { Missions } = cds.entities('com.sap.developers.ims');
        const id = req.data?.ID ?? req.params?.[0]?.ID;
        const legacyId = id
          ? (await SELECT.one.from(Missions).columns('legacyId').where({ ID: id }))?.legacyId
          : null;
        fireReconcile('MISSION', legacyId);
      } catch (_) { /* fail-open */ }
    };
    const onGroupDiscard = async (_data, req) => {
      try {
        const { Groups } = cds.entities('com.sap.developers.ims');
        const groupId = req.data?.ID ?? req.params?.[0]?.ID;
        const legacyId = groupId
          ? (await SELECT.one.from(Groups).columns('legacyId').where({ ID: groupId }))?.legacyId
          : null;
        fireReconcile('GROUP', legacyId);
        if (groupId) {
          const missionLegacyIds = await resolveMissionsNestingGroup(groupId).catch(() => []);
          for (const mLegacy of missionLegacyIds) fireReconcile('MISSION', mLegacy);
        }
      } catch (_) { /* fail-open */ }
    };
    this.after('DISCARD', 'Missions.drafts', onMissionDiscard);
    this.after('DISCARD', 'Groups.drafts', onGroupDiscard);

    // Advocates: auto-derive slug from firstName + lastName on CREATE.
    advocateHandlers.register(this);
    devtoberfestBannerHandlers.register(this);
    eventLogoHandlers.register(this);

    // Validate Start Date < End Date on Events
    this.before(['CREATE', 'PATCH'], 'Events', (req) => {
      const { startDate, endDate } = req.data;
      if (startDate && endDate && new Date(startDate) >= new Date(endDate)) {
        req.reject(400, 'Start Date must be earlier than End Date');
      }
    });

    // Require at least one tag on Missions and Groups.
    //
    // `before('SAVE')` also fires on direct UPDATEs of the ACTIVE row
    // (cds.fiori.bypass_draft — used by Fiori Elements Mass Edit, #3297).
    // Those carry a partial payload without `tags`, so when the composition
    // is absent from an UPDATE we check the persisted tags instead of
    // rejecting. Draft activation always sends `tags` (possibly []), so it
    // keeps the original strict check.
    const requireTags = (tagEntityName, parentFk) => async (req) => {
      const tags = req.data.tags;
      if (Array.isArray(tags)) {
        if (tags.length === 0) req.reject(400, 'At least one Tag is required');
        return;
      }
      if (req.event === 'UPDATE') {
        const ID = req.data.ID
          || (Array.isArray(req.params) && req.params[0] && req.params[0].ID);
        if (ID) {
          const tagEntity = cds.entities('com.sap.developers.ims')[tagEntityName];
          const existing = await SELECT.one.from(tagEntity).columns('ID').where({ [parentFk]: ID });
          if (existing) return;
        }
      }
      req.reject(400, 'At least one Tag is required');
    };
    this.before('SAVE', 'Missions', requireTags('MissionTags', 'mission_ID'));

    // [#436] Publish-time integrity guard: refuse a published=true transition
    // when any CompletionPathItems row is unresolvable. Drafts and unpublished
    // saves still allow partial state for incremental authoring; only the
    // false→true publish gate enforces correctness.
    this.before('SAVE', 'Missions', async (req) => {
      if (req.data.published !== true) return;
      const ID = req.data.ID;
      if (!ID) return;

      // Detect transition: only refuse on false→true, not when re-saving an
      // already-published mission whose payload echoes published=true.
      const [prior] = await SELECT.from(Missions).where({ ID }).columns('published');
      if (prior?.published === true) return;

      const paths = await SELECT.from(CompletionPaths)
        .where({ mission_ID: ID })
        .columns('ID', 'name');
      for (const path of paths) {
        const items = await SELECT.from(CompletionPathItems)
          .where({ path_ID: path.ID })
          .columns('ID', 'itemOrder', 'taskType', 'tutorial_ID', 'group_ID', 'checkpointTitle');
        for (const item of items) {
          const ord = item.itemOrder ?? '?';
          if (item.itemOrder == null) {
            return req.reject(400, `Cannot publish: path "${path.name}" has an item with no itemOrder`);
          }
          switch (item.taskType) {
            case 'TUTORIAL':
              if (!item.tutorial_ID) {
                return req.reject(400, `Cannot publish: path "${path.name}" item ${ord} has taskType=TUTORIAL but no tutorial linked`);
              }
              break;
            case 'GROUP':
              if (!item.group_ID) {
                return req.reject(400, `Cannot publish: path "${path.name}" item ${ord} has taskType=GROUP but no group linked`);
              }
              break;
            case 'CHECKPOINT':
              if (!item.checkpointTitle) {
                return req.reject(400, `Cannot publish: path "${path.name}" item ${ord} has taskType=CHECKPOINT but no checkpointTitle`);
              }
              break;
            default:
              return req.reject(400, `Cannot publish: path "${path.name}" item ${ord} has unknown taskType "${item.taskType}"`);
          }
        }
      }
    });

    this.before('SAVE', 'Groups', requireTags('GroupTags', 'group_ID'));

    // Auto-derive slug from title for Missions and Groups so admin-created
    // records have stable URL fragments (/tutorials/group-<slug>,
    // /tutorials/mission-<slug>) without authors typing them.
    //
    // Fires on the full draft lifecycle:
    //   - NEW (draft create) and PATCH (draft autosave): keep slug visible
    //     and current as the title evolves in the draft.
    //   - SAVE (activation): final reconciliation against active table for
    //     uniqueness, since other drafts may have activated meanwhile. Also
    //     records the prior slug into the redirect history so old URLs
    //     302-survive renames (issue #91).
    //   - CREATE: programmatic non-draft POST (tests, scripts).
    //
    // Collisions resolved by appending -2, -3, ... within the entity's table.
    const deriveSlugForEntity = (entityName) => async (req) => {
      const isCreate = req.event === 'CREATE' || req.event === 'NEW';
      const ID = req.data.ID;
      const title = req.data.title;

      // Pull current persisted state so we can compare title→slug. For NEW the
      // row doesn't exist yet; for PATCH/SAVE it's the active or draft row.
      let prior = null;
      if (!isCreate && ID) {
        [prior] = await SELECT.from(req.target)
          .where({ ID })
          .columns('title', 'slug');
      }

      const effectiveTitle = title ?? prior?.title;
      if (!effectiveTitle) return; // tag/save validation handles missing title

      const base = slugify(effectiveTitle);

      // Skip when nothing relevant changed: title untouched and slug already set.
      if (!isCreate && prior?.slug && (title === undefined || title === prior.title)) {
        return;
      }

      const Entity = entityName === 'Missions' ? Missions : Groups;
      const rows = await SELECT.from(Entity)
        .columns('ID', 'slug')
        .where({ slug: { '!=': null } });
      const taken = new Set(
        rows.filter(r => r.ID !== ID).map(r => r.slug).filter(Boolean)
      );

      const newSlug = ensureUniqueSlug(base, taken, prior?.slug ?? null);
      req.data.slug = newSlug;

      // Record the prior slug into redirect history. Only on SAVE (active-row
      // activation) and CREATE (programmatic non-draft) — draft autosaves
      // (NEW / PATCH) shouldn't accumulate redirect rows for in-progress
      // titles the admin is still typing. See #91 follow-up.
      // Record the prior slug into redirect history. Only when the active
      // entity is being written (not drafts) — draft autosaves shouldn't
      // accumulate redirect rows for in-progress titles. Two paths reach the
      // active entity:
      //   - Initial draftActivate: req.event === 'CREATE' (no prior slug, so
      //     the prior?.slug guard below skips harmlessly).
      //   - Re-edit + draftActivate: req.event === 'UPDATE' on the active row,
      //     prior holds the active row's pre-update slug.
      // Programmatic non-draft writes also reach here as CREATE/UPDATE.
      // SAVE fires too on some handler chains, so accept it as well.
      // See #91 follow-up.
      const targetName = String(req.target?.name ?? '');
      const writingActive = !targetName.endsWith('.drafts')
        && (req.event === 'SAVE' || req.event === 'CREATE' || req.event === 'UPDATE');
      if (writingActive && prior?.slug && prior.slug !== newSlug) {
        const Redirect = entityName === 'Missions' ? MissionSlugRedirects : GroupSlugRedirects;
        const fk = entityName === 'Missions' ? 'mission_ID' : 'group_ID';

        // Slug-reuse: if newSlug was previously held by some other entity in
        // this table, drop that historic record so the redirect points at the
        // current owner (whoever owns the slug now wins). Also drop any prior
        // record for the just-vacated slug under THIS entity so we don't
        // accumulate dupes when a title bounces A → B → A.
        await DELETE.from(Redirect).where({ slug: { in: [newSlug, prior.slug] } });

        await INSERT.into(Redirect).entries({
          ID: randomUUID(),
          [fk]: ID,
          slug: prior.slug,
        });
      }
    };

    for (const entityName of ['Missions', 'Groups']) {
      const handler = deriveSlugForEntity(entityName);
      this.before('CREATE', entityName, handler);
      this.before('NEW',    `${entityName}.drafts`, handler);
      this.before('PATCH',  `${entityName}.drafts`, handler);
      this.before('SAVE',   entityName, handler);
    }

    // [#436] legacyId self-heal for entities authored via the admin UI's draft
    // lifecycle (NEW on .drafts → PATCH autosaves → SAVE on activation). The
    // existing legacyKeyedEntities loop at lines 71-85 covers `before('CREATE')`
    // for programmatic POSTs, but NEW/PATCH/SAVE on draft-edited entities never
    // hit CREATE — so missions/groups/paths created via Fiori (the #382 F1 path)
    // ended up with NULL legacyId.
    //
    // This handler:
    //   - Fires on NEW (draft create), PATCH (draft autosave), SAVE (activation)
    //   - Does NOT register for CREATE (already handled by the line 71 loop)
    //   - Self-heals UPDATE/PATCH/SAVE on existing rows whose legacyId is NULL
    //   - Skips when the row already has legacyId (idempotent across draft lifecycle)
    //
    // [#2185] Puzzles is also @odata.draft.enabled and authored via the same
    // NEW→PATCH→draftActivate flow, so it hit the identical NULL-legacyId bug:
    // admin-created puzzles had no legacyId, so their PUZZLE TaskRecords were
    // written with taskLegacyId=NULL and silently dropped from My Completions
    // (and the Devtoberfest points path). Added to the loop below to fix it.
    const initLegacyIdForEntity = (entityName) => async (req) => {
      if (req.data.legacyId != null) return;
      // Self-heal path: only do the prior-row lookup when the row exists. NEW
      // (draft create) carries a fresh UUID in req.data.ID but has no prior
      // row, so skip the SELECT to save a round-trip.
      if (req.data.ID && (req.event === 'PATCH' || req.event === 'SAVE' || req.event === 'UPDATE')) {
        const [prior] = await SELECT.from(req.target).where({ ID: req.data.ID }).columns('legacyId');
        if (prior?.legacyId != null) return;
      }
      req.data.legacyId = await getNextLegacyId(entityName, db);
    };

    for (const entityName of ['Missions', 'Groups', 'CompletionPaths', 'Puzzles']) {
      const handler = initLegacyIdForEntity(entityName);
      this.before('NEW',   `${entityName}.drafts`, handler);
      this.before('PATCH', `${entityName}.drafts`, handler);
      this.before('SAVE',  entityName,             handler);
      // CREATE is intentionally NOT registered here — the existing
      // legacyKeyedEntities loop at lines 71-85 already covers it.
    }

    // [#436] Auto-derive CompletionPaths.slug from name. Mirrors
    // deriveSlugForEntity but adapted for two CompletionPaths-specific facts:
    //   1. The source field is `name`, not `title`.
    //   2. Slug uniqueness is scoped to the parent mission, not the entity table —
    //      two missions can each legitimately have a "Path A".
    const deriveCompletionPathSlug = async (req) => {
      const isCreate = req.event === 'CREATE' || req.event === 'NEW';
      const ID = req.data.ID;
      const name = req.data.name;
      const missionId = req.data.mission_ID;

      let prior = null;
      if (!isCreate && ID) {
        [prior] = await SELECT.from(req.target).where({ ID }).columns('name', 'slug', 'mission_ID');
      }
      const effectiveName = name ?? prior?.name;
      const effectiveMission = missionId ?? prior?.mission_ID;
      if (!effectiveName || !effectiveMission) return;

      const base = slugify(effectiveName);
      if (!isCreate && prior?.slug && (name === undefined || name === prior.name)) return;

      // Scope-unique: only collide against siblings under the same mission.
      const siblings = await SELECT.from(CompletionPaths)
        .columns('ID', 'slug')
        .where({ mission_ID: effectiveMission, slug: { '!=': null } });
      const taken = new Set(
        siblings.filter(r => r.ID !== ID).map(r => r.slug).filter(Boolean)
      );

      req.data.slug = ensureUniqueSlug(base, taken, prior?.slug ?? null);
    };

    this.before('CREATE', 'CompletionPaths', deriveCompletionPathSlug);
    this.before('NEW',    'CompletionPaths.drafts', deriveCompletionPathSlug);
    this.before('PATCH',  'CompletionPaths.drafts', deriveCompletionPathSlug);
    this.before('SAVE',   'CompletionPaths', deriveCompletionPathSlug);

    // Reset notification escalation when reviewedDate is updated via Fiori UI
    this.before('UPDATE', 'TutorialMeta', (req) => {
      if (req.data.reviewedDate) {
        req.data.notificationNumber = 0;
        req.data.lastNotificationDate = null;
        req.data.firstNotificationDate = null;  // #450: clear all 3 fields atomically
      }
    });

    // --- Tutorials soft-delete + redirect validation ---
    // Delete on Tutorials must NOT remove the row — flip status to INACTIVE so the
    // public side returns 404 / redirects, while preserving history and the legacyId
    // so that bookmarked URLs stay redirectable.
    this.on('DELETE', 'Tutorials', async (req) => {
      const { ID } = req.data;
      if (!ID) return req.reject(400, 'Tutorial ID is required');
      const [existing] = await SELECT.from(Tutorials).where({ ID }).columns('ID', 'status');
      if (!existing) return req.reject(404, `Tutorial not found: ${ID}`);
      if (existing.status === 'INACTIVE') return; // already soft-deleted
      await UPDATE(Tutorials).set({ status: 'INACTIVE' }).where({ ID });
      // Invalidate local + peer + cap-edge-rs caches immediately so soft-deleted
      // tutorials stop serving from edge cache without waiting for TTL (#3523).
      await bumpCacheGeneration();
    });

    // Invalidate content/edge caches immediately whenever an admin changes a tutorial's
    // serving status, visibility (e.g. ROLE_GATED), or redirect target (#3523).
    this.after('UPDATE', 'Tutorials', async (_data, req) => {
      const d = req?.data;
      if (!d) return;
      if ('status' in d || 'visibility' in d || 'redirectTo_ID' in d || 'redirectTo' in d || 'redirectUrl' in d) {
        await bumpCacheGeneration();
      }
    });

    // Validate redirectTo / redirectUrl on save:
    //   - only an INACTIVE tutorial may have a redirect target
    //   - redirectTo (tutorial FK): cannot point to itself; target must exist + be ACTIVE
    //   - redirectUrl (external, #2690): must pass the SAP host allowlist (https:// only)
    //   - redirectTo and redirectUrl are mutually exclusive
    this.before(['CREATE', 'UPDATE'], 'Tutorials', async (req) => {
      const { ID, status, redirectTo_ID, redirectUrl } = req.data;
      const target = redirectTo_ID ?? req.data.redirectTo?.ID;
      const urlChanged = 'redirectUrl' in req.data;
      if (target === undefined && !urlChanged) return; // no change to either redirect field

      // Determine effective status (consider current DB value if not in payload)
      let effectiveStatus = status;
      if (effectiveStatus === undefined && ID) {
        const [row] = await SELECT.from(Tutorials).where({ ID }).columns('status');
        effectiveStatus = row?.status;
      }

      const hasTarget = target !== undefined && target !== null;
      const hasUrl = urlChanged && redirectUrl != null && redirectUrl !== '';

      if (hasTarget && hasUrl) {
        return req.reject(400, 'Set either a redirect tutorial or an external redirect URL, not both');
      }

      // Clearing either redirect is always allowed
      if (!hasTarget && !hasUrl) return;

      if (effectiveStatus !== 'INACTIVE') {
        return req.reject(400, 'Redirect target can only be set on a deleted (INACTIVE) tutorial');
      }

      if (hasUrl) {
        if (!isAllowedTarget(redirectUrl)) {
          return req.reject(
            400,
            'Redirect URL must be an https:// URL on an approved SAP host (e.g. community.sap.com, help.sap.com)'
          );
        }
        return;
      }

      // redirectTo (tutorial FK) branch
      if (ID && target === ID) {
        return req.reject(400, 'Tutorial cannot redirect to itself');
      }
      const [tgt] = await SELECT.from(Tutorials).where({ ID: target }).columns('ID', 'status');
      if (!tgt) return req.reject(400, 'Redirect target tutorial not found');
      if (tgt.status === 'INACTIVE') {
        return req.reject(400, 'Redirect target must be an active tutorial');
      }
    });

    // --- Event Statistics ---

    this.on('getEventStatistics', async (req) => {
      const { eventLegacyId } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      const records = await SELECT.from(TaskRecords).where({ event_ID: event.ID });
      return computeEventStatistics(records);
    });

    this.on('getEventBurnup', async (req) => {
      const { eventLegacyId } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      // Issue #600 — has-ever-completed: include SUPERSEDED (historical truth
      // from a prior reset attempt). computeBurnup() dedupes by (user, task)
      // keeping the earliest completionDate so a re-completion doesn't emit a
      // new burnup point.
      const records = await SELECT.from(TaskRecords).where({
        event_ID: event.ID,
        taskType: 'TUTORIAL',
        status: { in: ['COMPLETED', 'SUPERSEDED'] }
      });
      return computeBurnup(records, event.timeZone || '+00:00');
    });

    this.on('getEventTrackStats', async (req) => {
      const { eventLegacyId } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      // Issue #600 — has-ever-completed: include SUPERSEDED. computeTrackStats
      // dedupes by (user, task) so a re-completion counts once.
      const records = await SELECT.from(TaskRecords).where({
        event_ID: event.ID,
        taskType: 'MISSION',
        status: { in: ['COMPLETED', 'SUPERSEDED'] }
      });
      const missions = await SELECT.from(Missions).columns('legacyId', 'title');
      return computeTrackStats(records, missions);
    });

    this.on('getCompletionSpeed', async (req) => {
      const { eventLegacyId } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      // Issue #600 — has-ever-completed: include SUPERSEDED. computeCompletionSpeed
      // dedupes by (user, task) keeping the earliest completionTime.
      const records = await SELECT.from(TaskRecords).where({
        event_ID: event.ID,
        taskType: 'TUTORIAL',
        status: { in: ['COMPLETED', 'SUPERSEDED'] }
      });
      const tutorials = await SELECT.from(Tutorials).columns('legacyId', 'title');
      return computeCompletionSpeed(records, tutorials);
    });

    // --- Export ---

    this.on('exportTaskRecords', async (req) => {
      const { eventLegacyId, format } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      // Issue #600 — has-ever-completed: include SUPERSEDED, then DISTINCT by
      // (user_ID, taskLegacyId) so the export shows one row per logical
      // completion (the latest attempt — see dedupeByUserTask logic below).
      const records = await SELECT.from(TaskRecords).where({
        event_ID: event.ID,
        status: { in: ['COMPLETED', 'SUPERSEDED'] }
      });
      const distinct = dedupeByUserTaskRecords(records);

      if (format === 'json') return JSON.stringify(distinct, null, 2);
      return formatTaskRecordsCSV(distinct);
    });

    this.on('exportAwardMissions', async (req) => {
      const { eventLegacyId } = req.data;
      const event = await SELECT.one.from(Events).where({ legacyId: eventLegacyId });
      if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);

      // Issue #600 — has-ever-completed: include SUPERSEDED, DISTINCT below.
      const missionRecords = await SELECT.from(TaskRecords).where({
        event_ID: event.ID,
        taskType: 'MISSION',
        status: { in: ['COMPLETED', 'SUPERSEDED'] }
      });
      const distinct = dedupeByUserTaskRecords(missionRecords);

      const userIds = [...new Set(distinct.map(r => r.user_ID))];
      const users = userIds.length > 0
        ? await SELECT.from(Users).where({ ID: { in: userIds } })
        : [];
      const userMap = new Map(users.map(u => [u.ID, u]));

      const missions = await SELECT.from(Missions).columns('legacyId', 'title');
      const missionMap = new Map(missions.map(m => [m.legacyId, m.title]));

      const awards = distinct.map(r => ({
        userDisplayName: userMap.get(r.user_ID)?.displayName || '',
        missionTitle: missionMap.get(r.taskLegacyId) || '',
        completionDate: r.completionDate
      }));

      return formatAwardMissionsCSV(awards);
    });

    this.on('exportMissionCompletions', async (req) => {
      const { startDate, endDate, missionLegacyId } = req.data;
      if (!startDate || !endDate) return req.reject(400, 'startDate and endDate are required');

      // Issue #600 — has-ever-completed: include SUPERSEDED, DISTINCT below.
      // Note: completionDate IS populated on SUPERSEDED rows (we preserve it
      // on reset to keep historical truth) so the date-window filter still
      // applies meaningfully.
      let query = SELECT.from(TaskRecords)
        .where({ taskType: 'MISSION', status: { in: ['COMPLETED', 'SUPERSEDED'] } })
        .and(`completionDate >=`, startDate)
        .and(`completionDate <=`, endDate);
      if (missionLegacyId) query = query.and({ taskLegacyId: missionLegacyId });

      const records = dedupeByUserTaskRecords(await query);

      const userIds = [...new Set(records.map(r => r.user_ID))];
      const users = userIds.length > 0
        ? await SELECT.from(Users).where({ ID: { in: userIds } })
        : [];
      const userMap = new Map(users.map(u => [u.ID, u]));

      const missions = await SELECT.from(Missions).columns('legacyId', 'title');
      const missionMap = new Map(missions.map(m => [m.legacyId, m.title]));

      const header = 'Mission Title,Mission ID,Login,Username,Email,Completion Date,SAP ID';
      const rows = records.map(r => {
        const user = userMap.get(r.user_ID);
        const completionDate = r.completionDate
          ? new Date(r.completionDate).toISOString().replace('T', ' ').slice(0, 19)
          : '';
        return [
          csvEscape(missionMap.get(r.taskLegacyId) || ''),
          r.taskLegacyId || '',
          csvEscape(user?.email || ''),
          csvEscape(user?.displayName || ''),
          csvEscape(user?.email || ''),
          completionDate,
          csvEscape(user?.sapId || '')
        ].join(',');
      });
      return [header, ...rows].join('\n');
    });

    // --- GDPR / Anonymization ---
    this.before('DELETE', 'Users', req => req.reject(405, 'Use anonymizeOwner to erase an account.'));

    this.on('anonymizeOwner', async req => {
      const user = await SELECT.one.from(Users).where({ ID: req.data.ownerId });
      if (!user) return req.reject(404, 'User not found.');
      await this._executeAnonymization(user, { dsrRequestNumber: req.data.dsrRequestNumber });
    });

    this.on('anonymizeUser', async (req) => {
      const { sapId } = req.data;
      const user = await SELECT.one.from(Users).where({ sapId });
      if (!user) return req.reject(404, `User not found with sapId: ${sapId}`);
      await this._executeAnonymization(user);
    });

    this.on('anonymizeByDsrRequest', async (req) => {
      const { sapId, dsrRequestNumber } = req.data;
      const user = await SELECT.one.from(Users).where({ sapId });
      if (!user) return req.reject(404, `User not found with sapId: ${sapId}`);
      await this._executeAnonymization(user, { dsrRequestNumber });
    });

    // --- Cleanup & Maintenance ---

    this.on('cleanupStepFailures', async (req) => {
      const days = req.data.olderThanDays || 90;
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      const result = await DELETE.from(StepFailures).where({ failureDate: { '<': cutoff } });
      return result;
    });

    // --- Feedback moderation ---
    //
    // #3080: the action is bound to TutorialFeedback, but the admin UI renders
    // its button inside the feedbackItems LineItem on a Tutorials object page,
    // so it is invoked through the navigation path
    //   Tutorials(...)/feedbackItems(<feedbackID>)/markFeedbackIrrelevant
    // In that case req.params is [tutorialKey, feedbackKey] — the bound
    // entity's own key is the LAST element, not req.params[0] (the tutorial
    // key). Read the last param so BOTH the direct path (1 key) and the
    // navigation path (2 keys) resolve the correct feedback row.
    const feedbackKeyOf = (req) => {
      const last = req.params[req.params.length - 1];
      return last?.ID ?? last;
    };

    this.on('markFeedbackIrrelevant', 'TutorialFeedback', async (req) => {
      const { TutorialFeedback } = cds.entities('com.sap.developers.ims');
      const id = feedbackKeyOf(req);
      if (!id) return req.error(400, 'Missing entity key');
      const row = await SELECT.one.from(TutorialFeedback).where({ ID: id });
      if (!row) return req.error(404, 'Feedback entry not found');
      await UPDATE(TutorialFeedback).set({ isIrrelevant: true, irrelevantReason: req.data.reason ?? null }).where({ ID: id });
      return {};
    });

    this.on('unmarkFeedbackIrrelevant', 'TutorialFeedback', async (req) => {
      const { TutorialFeedback } = cds.entities('com.sap.developers.ims');
      const id = feedbackKeyOf(req);
      if (!id) return req.error(400, 'Missing entity key');
      const row = await SELECT.one.from(TutorialFeedback).where({ ID: id });
      if (!row) return req.error(404, 'Feedback entry not found');
      await UPDATE(TutorialFeedback).set({ isIrrelevant: false, irrelevantReason: null }).where({ ID: id });
      return {};
    });

    this.on('replyToFeedback', 'TutorialFeedback', async (req) => {
      const { handleFeedbackReply } = await import('./lib/feedback-reply.js');
      return handleFeedbackReply(req, { requireOwnership: false });
    });

    // #3149 Phase 3: validate and canonicalize CommunityThreadLinks writes
    this.before(['CREATE', 'UPDATE'], 'CommunityThreadLinks', (req) => {
      if (req.data.targetKind != null) {
        const kind = String(req.data.targetKind).trim().toLowerCase();
        if (!['tutorial', 'mission', 'group'].includes(kind)) {
          return req.reject(400, "targetKind must be 'tutorial', 'mission', or 'group'");
        }
        req.data.targetKind = kind;
      }
      if (req.data.targetSlug != null) {
        const slug = String(req.data.targetSlug).trim().toLowerCase();
        if (!slug) return req.reject(400, 'targetSlug is required');
        req.data.targetSlug = slug;
      }
      if (req.data.communityThreadUrl != null) {
        const raw = String(req.data.communityThreadUrl).trim();
        let parsed;
        try {
          parsed = new URL(raw);
        } catch {
          return req.reject(400, 'communityThreadUrl must be a valid https://community.sap.com URL');
        }
        if (
          parsed.protocol !== 'https:' ||
          !['community.sap.com', 'pages.community.sap.com'].includes(parsed.hostname.toLowerCase())
        ) {
          return req.reject(400, 'communityThreadUrl must be hosted on community.sap.com');
        }
        req.data.communityThreadUrl = parsed.toString();
      }
    });

    // clearChangeLog — bulk-purge sap.changelog.Changes rows. Designed for
    // admins to clear migration-trigger noise (74k+ rows on DEV today from
    // migrate-from-hana.js DB triggers) without waiting for the weekly cron.
    // Both params have safe defaults: olderThanDays=0 (purge everything that
    // matches), migrationOnly=true (only createdBy='migration' rows are
    // touched, real admin-edit audit history is preserved).
    this.on('clearChangeLog', async (req) => {
      const olderThanDays = Number.isInteger(req.data.olderThanDays) ? req.data.olderThanDays : 0;
      const migrationOnly = req.data.migrationOnly !== false; // default true
      const deleted = await cleanupChangeLog({ retentionDays: olderThanDays, migrationOnly });
      return { deleted };
    });

    // purgeNoiseChangeLog — sibling of clearChangeLog. Deletes
    // sap.changelog.Changes rows by `entity` allowlist. Empty / missing
    // list ⇒ use NOISE_ENTITIES default. See srv/lib/purge-stale-changelog.js.
    this.on('purgeNoiseChangeLog', async (req) => {
      const { purgeStaleChangelog } = await import(
        './lib/purge-stale-changelog.js'
      );
      const entities = Array.isArray(req.data.entities)
        ? req.data.entities
        : [];
      return await purgeStaleChangelog({ entities });
    });

    this.on('cleanupUnusedTags', async () => {
      // Delegate to the canonical implementation in srv/jobs/cleanup.js.
      // Prior inline copy issued an unchunked `DELETE FROM Tags WHERE ID IN
      // (?, ?, …)` over every unused Tag ID; on production Tag counts (into
      // the thousands after seeded taxonomies) that blew HANA's packet cap
      // (memory: cqn-where-in-hana-packet-cap.md). The exported helper uses
      // `deleteInChunks` — single source of truth, matches the nightly cron.
      return await cleanupUnusedTags();
    });

    this.on('previewTagImport', async (req) => {
      const log = cds.log('tag-import');
      const started = Date.now();
      const { payload, format } = req.data;

      if (!payload) return req.error(400, 'payload is required');
      if (typeof payload !== 'string') return req.error(400, 'payload must be a string');
      if (Buffer.byteLength(payload, 'utf8') > MAX_BYTES) {
        return req.error(413, `Payload exceeds ${MAX_BYTES} bytes`);
      }
      if (!['csv', 'json'].includes(format)) {
        return req.error(400, `format must be 'csv' or 'json'`);
      }

      let parsed;
      try {
        parsed = parsePayload(payload, format);
      } catch (e) {
        return req.error(400, e.message);
      }

      const existingTags = await SELECT.from(Tags).columns('ID', 'name', 'titlePath');
      const { summary, rows } = classify(parsed.rows, existingTags);

      const token = randomUUID();
      sharedCache.set(token, { rows, classifiedAt: Date.now() });

      log.info({
        event: 'tag-import.preview',
        user: req.user?.id,
        total: summary.total,
        summary,
        durationMs: Date.now() - started
      });

      return {
        token,
        summary,
        rows,
        parseWarnings: parsed.parseErrors
      };
    });

    this.on('commitTagImport', async (req) => {
      const log = cds.log('tag-import');
      const started = Date.now();
      const { token, strategy } = req.data;

      if (!token) return req.error(400, 'token is required');
      if (!['upsert', 'skip-duplicates', 'abort-on-duplicate'].includes(strategy)) {
        return req.error(400, `strategy must be one of upsert, skip-duplicates, abort-on-duplicate`);
      }

      const cached = sharedCache.get(token);
      if (!cached) return req.error(410, 'Preview expired or unknown token; please re-upload');

      // Re-classify inside the request to catch races (another admin inserting
      // between preview and commit). The cached parsed rows stay as-is; only the
      // classification against existing tags is refreshed.
      const existingTags = await SELECT.from(Tags).columns('ID', 'name', 'titlePath');
      const inputRows = cached.rows.map(r => r.status === 'invalid'
        ? { invalid: true, name: r.name, titlePath: r.titlePath, reason: r.reason }
        : { name: r.name, titlePath: r.titlePath });
      const { rows: freshRows } = classify(inputRows, existingTags);

      let result;
      try {
        result = await apply(freshRows, strategy, db);
      } catch (e) {
        if (/conflict/i.test(e.message) && strategy === 'abort-on-duplicate') {
          return req.error(409, e.message);
        }
        throw e;
      }

      log.info({
        event: 'tag-import.commit',
        user: req.user?.id,
        strategy,
        ...result,
        durationMs: Date.now() - started
      });

      return result;
    });

    // Tags.mdFormat is a virtual field (populated on read) + $filter over
    // it must not blow up. See srv/lib/tag-md-format-handlers.js — #837.
    attachTagsMdFormatHandlers(this, 'Tags');

    this.on('setFeaturedOrder', async (req) => {
      const { taskLegacyId, taskType, featuredOrder } = req.data;
      const existing = await SELECT.one.from(FeaturedTasks).where({ taskLegacyId, taskType });
      if (existing) {
        await UPDATE(FeaturedTasks, existing.ID).set({ featuredOrder });
      } else {
        await INSERT.into(FeaturedTasks).entries({
          taskLegacyId, taskType, featuredOrder,
          legacyId: await getNextLegacyId('FeaturedTasks', db)
        });
      }
    });

    // --- RAG / Embeddings ---

    this.on('seedEmbeddings', async (req) => {
      const settings = await SELECT.one.from(ChatSettings);
      if (!settings?.ragEnabled) return req.error(400, 'ragEnabled must be true');

      const manifest = await SELECT.one.from(ContentManifest)
        .where({ status: 'ACTIVE' })
        .orderBy({ version: 'desc' });
      if (!manifest) return req.error(409, 'no active content manifest');

      // Option B: active slug set from ContentCurrent when the read flag is on.
      const ContentCurrent = cds.entities('com.sap.developers.ims').ContentCurrent;
      const files = (isDeltaRead() && ContentCurrent)
        ? await SELECT.from(ContentCurrent).columns('slug')
        : await SELECT.from(ContentFiles).columns('slug').where({ version: manifest.version });
      const slugs = files.map(f => f.slug);

      setImmediate(() => embedSlugs(slugs, settings).catch(err => {
        cds.log('rag-seed').warn('seed failed', err.message);
      }));

      return { queued: true, activeSlugs: slugs.length };
    });

    // Issue #943: one-shot backfill for Concepts.embedding. Distinct code path
    // from seedEmbeddings (which handles TutorialEmbedding via embedSlugs).
    // Invokes the same runConceptEmbeddingBackfill() the scheduled cron uses
    // (single source of truth). Synchronous — returns { processed, failed,
    // latencyMs } for the admin toast. Auth enforced by the entity-level
    // @requires: 'Admin' on ChatSettings.
    this.on('seedConceptEmbeddings', async () => {
      const { runConceptEmbeddingBackfill } = await import('./jobs/concept-embedding-backfill.js');
      return await runConceptEmbeddingBackfill({ db });
    });

    // --- Account Merge Status ---

    this.on('getAccountMergeStatus', async (req) => {
      const { uuid } = req.data;
      const primary = await SELECT.one.from(PrimaryAccounts).where({ uuid });
      if (!primary) return { primaryUuid: null, status: null, mergedAt: null, secondaryCount: 0 };

      const secondaries = await SELECT.from(SecondaryAccounts).where({ primaryAccount_ID: primary.ID });
      const latestMerge = secondaries.reduce((latest, s) =>
        s.mergedAt && (!latest || s.mergedAt > latest) ? s.mergedAt : latest, null);

      return {
        primaryUuid: primary.uuid,
        status: primary.status,
        mergedAt: latestMerge,
        secondaryCount: secondaries.length
      };
    });

    this.on('findByAccountNumber', async (req) => {
      const { sapId } = req.data;
      const user = await SELECT.one.from(Users).where({ sapId });
      if (!user) return [];

      await INSERT.into(PrivacyProtectionActions).entries({
        userUuid: user.uuid,
        actionType: 'SEARCH',
        requestedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        status: 'COMPLETED',
        legacyId: await getNextLegacyId('PrivacyProtectionActions', db)
      });

      return SELECT.from(TaskRecords).where({ user_ID: user.ID });
    });

    // --- Integrations (wired) ---

    this.on('sendToNgds', async (req) => {
      const { taskRecordLegacyId } = req.data;
      const record = await SELECT.one.from(TaskRecords).where({ legacyId: taskRecordLegacyId });
      if (!record) return req.reject(404, `TaskRecord not found: ${taskRecordLegacyId}`);

      // Payload is now assembled inside the client from the persisted record
      // (resolves parent task title, mission CommunityID, interest-item tags,
      // and visitor id) so the wire shape matches the legacy Java contract.
      const { sendTaskRecordToNgds } = await import('./lib/ngds-client.js');
      return sendTaskRecordToNgds(record, db);
    });

    this.on('syncTutorialMetadata', async (req) => {
      const { backfillMissingTutorialMeta } = await import('./lib/tutorial-meta-init.js');
      const { created } = await backfillMissingTutorialMeta();
      return { synced: created, message: `Backfilled ${created} TutorialMeta rows. Use rebuild-content.yml to refresh review dates.` };
    });

    // --- Tutorial Review & Notification Reset ---

    this.on('reviewTutorial', async (req) => {
      try {
        return await reviewTutorial(req.data.tutorialId);
      } catch (err) {
        if (err.code === 404) return req.reject(404, err.message);
        throw err;
      }
    });

    this.on('snoozeTutorial', async (req) => {
      try {
        return await snoozeTutorial(req.data.tutorialId, req.data.days);
      } catch (err) {
        if (err.code === 404) return req.reject(404, err.message);
        throw err;
      }
    });

    this.on('sendContributorNotifications', async (req) => {
      const { computeStaleNotifications, determineRecipients, markNotificationSent, getAdminEmailList, resolveTimingKnobs } = await import('./lib/contributor-notifications.js');
      const { sendNotificationEmail } = await import('./lib/mail-client.js');

      const knobs = await resolveTimingKnobs();
      const adminEmails = await getAdminEmailList();
      const notifications = await computeStaleNotifications(knobs);
      const dashboardUrl = (await resolveDisplaySettings()).dashboardUrl;

      let sent = 0;
      for (const n of notifications) {
        const { to, cc } = determineRecipients(n, adminEmails);
        if (to.length === 0) continue;
        await sendNotificationEmail({
          to, cc, subject: n.title,
          level: n.notificationLevel,
          variables: {
            dashboardUrl,
            tutorialTitle: n.title,
            staleDaysThreshold: knobs.staleDays,
            lastReviewedDate: n.reviewedDate,
          }
        });
        await markNotificationSent(n.tutorialId);
        sent++;
      }
      return { notified: sent };
    });

    this.on('testNotificationEmail', async (req) => {
      const { sendNotificationEmail } = await import('./lib/mail-client.js');
      const { to, level } = req.data;
      if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        return { success: false, error: 'Invalid "to" address' };
      }
      const lvl = Number.isInteger(level) && level >= 0 && level <= 3 ? level : 0;
      const dashboardUrl = (await resolveDisplaySettings()).dashboardUrl;
      const today = new Date().toISOString().slice(0, 10);
      const result = await sendNotificationEmail({
        to,
        cc: [],
        subject: '[TEST] CAP tutorials-srv SMTP transport check',
        level: lvl,
        variables: {
          dashboardUrl,
          tutorialTitle: 'Test Tutorial — please ignore',
          staleDaysThreshold: 90,
          lastReviewedDate: today,
        },
      });
      return { success: result.success, error: result.error ?? '' };
    });

    this.on('sendLastChanceEmail', async (req) => {
      const cn = await import('./lib/contributor-notifications.js');
      const mc = await import('./lib/mail-client.js');
      return sendLastChanceForAuthor(
        req.data.authorEmail,
        req.data.dryRun ?? false,
        { ...cn, ...mc },
      );
    });

    this.on('sendLastChanceEmailsAllDormant', async (req) => {
      const { dryRun = false } = req.data;
      const cn = await import('./lib/contributor-notifications.js');
      const mc = await import('./lib/mail-client.js');
      const ctx = { ...cn, ...mc };

      const knobs = await cn.resolveTimingKnobs();
      const notifications = await cn.computeStaleNotifications(knobs);
      const digests = cn.groupNotificationsByAuthor(notifications);
      const dormancyCutoff = new Date(Date.now() - knobs.lastChanceDormancyDays * 86400000).toISOString();

      const qualifying = digests.filter(d =>
        d.authorEmail != null
        && d.tutorials.some(t =>
          t.notificationLevel >= knobs.lastChanceMinLevel
          && t.lastNotificationDate
          && t.lastNotificationDate < dormancyCutoff
        )
      );

      if (dryRun) {
        return {
          authorsProcessed: qualifying.length,
          emailsSent: 0, emailsFailed: 0, authorsSkipped: 0, errors: [],
          preview: qualifying.map(d => ({
            authorEmail: d.authorEmail,
            tutorialCount: d.tutorials.length,
            worstLevel: d.worstLevel,
          })),
        };
      }

      let sent = 0, failed = 0;
      const errors = [];
      for (const d of qualifying) {
        try {
          const result = await sendLastChanceForAuthor(d.authorEmail, false, ctx);
          if (result.success) sent++;
          else { failed++; errors.push(`${d.authorEmail}: ${result.error}`); }
        } catch (err) {
          failed++;
          errors.push(`${d.authorEmail}: ${err.message}`);
        }
      }
      return {
        authorsProcessed: qualifying.length,
        emailsSent: sent, emailsFailed: failed, authorsSkipped: 0, errors,
        preview: [],
      };
    });

    this.on('updateNotificationRecipients', async (req) => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { emails } = req.data;
      const existing = await SELECT.one.from(ImsConfig).where({ key: 'emailListForOutdated' });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value: emails });
      } else {
        await INSERT.into(ImsConfig).entries({ key: 'emailListForOutdated', value: emails });
      }
      return { updated: true };
    });

    this.on('toggleNotifications', async (req) => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { enabled } = req.data;
      const value = String(enabled);
      const existing = await SELECT.one.from(ImsConfig).where({ key: 'isNotificationSendingAllowed' });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value });
      } else {
        await INSERT.into(ImsConfig).entries({ key: 'isNotificationSendingAllowed', value });
      }
      return { enabled };
    });

    this.on('getNotificationConfig', async () => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const enabledConfig = await SELECT.one.from(ImsConfig).where({ key: 'isNotificationSendingAllowed' });
      const recipientsConfig = await SELECT.one.from(ImsConfig).where({ key: 'emailListForOutdated' });
      return {
        enabled: enabledConfig?.value === 'true',
        recipients: recipientsConfig?.value || ''
      };
    });

    this.on('toggleNgdsAutoSend', async (req) => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { enabled } = req.data;
      const value = String(enabled);
      const existing = await SELECT.one.from(ImsConfig).where({ key: 'ngds.autosend.enabled' });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value });
      } else {
        await INSERT.into(ImsConfig).entries({ key: 'ngds.autosend.enabled', value });
      }
      // Flush the 60s flag cache so the toggle takes effect immediately rather
      // than after the TTL window.
      const { resetAutoSendFlagCache } = await import('./lib/ngds-autosend.js');
      resetAutoSendFlagCache();
      return { enabled };
    });

    this.on('setNgdsAutoSendEpoch', async (req) => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { epoch } = req.data;
      // Empty/null clears the watermark (no date suppression). A non-empty value
      // must parse as a date; reject otherwise so we never store garbage that
      // silently disables suppression.
      let value = '';
      if (epoch != null && String(epoch).trim() !== '') {
        const t = new Date(epoch).getTime();
        if (!Number.isFinite(t)) return req.reject(400, `Invalid epoch date: ${epoch}`);
        value = new Date(t).toISOString();
      }
      const existing = await SELECT.one.from(ImsConfig).where({ key: 'ngds.autosend.epoch' });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value });
      } else {
        await INSERT.into(ImsConfig).entries({ key: 'ngds.autosend.epoch', value });
      }
      const { resetAutoSendFlagCache } = await import('./lib/ngds-autosend.js');
      resetAutoSendFlagCache();
      return { epoch: value || null };
    });

    this.on('getNgdsAutoSendConfig', async () => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { resolveDeployEnvironment } = await import('./lib/deploy-environment.js');
      const cfg = await SELECT.one.from(ImsConfig).where({ key: 'ngds.autosend.enabled' });
      const epochCfg = await SELECT.one.from(ImsConfig).where({ key: 'ngds.autosend.epoch' });
      const enabled = cfg?.value === 'true';
      const env = resolveDeployEnvironment();
      return {
        enabled,
        environment: env.label,
        // Cutover watermark (ISO date) below which completions are suppressed;
        // null when unset.
        epoch: epochCfg?.value || null,
        // effective = will actually send: the flag is on AND we're in PROD.
        effective: enabled && env.id === 'prod'
      };
    });

    // ---- Content Option-B delta flags (ImsConfig-backed, DB-driven config) ----
    // Three flags gate the migration off the legacy ContentFiles snapshot model
    // onto the mutable ContentCurrent model. Moved from env vars to ImsConfig so
    // an admin can flip them without a redeploy. Cache lives in
    // srv/lib/content-delta-flags.js (60s TTL); we bust it on write so a toggle
    // takes effect immediately. Values stored as 'true'/'false' strings.
    this.on('setContentDeltaFlags', async (req) => {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { DELTA_WRITE_KEY, DELTA_READ_KEY, DELTA_SKIP_CARRYFORWARD_KEY } =
        await import('./lib/content-delta-flags.js');
      const { write, read, skipCarryForward } = req.data;
      // Only upsert the flags actually supplied (undefined → leave unchanged),
      // so a caller can flip one flag without clobbering the other two.
      const upserts = [
        [DELTA_WRITE_KEY, write],
        [DELTA_READ_KEY, read],
        [DELTA_SKIP_CARRYFORWARD_KEY, skipCarryForward],
      ];
      for (const [key, val] of upserts) {
        if (val === undefined || val === null) continue;
        const value = String(Boolean(val));
        const existing = await SELECT.one.from(ImsConfig).where({ key });
        if (existing) {
          await UPDATE(ImsConfig, existing.ID).set({ value });
        } else {
          await INSERT.into(ImsConfig).entries({ key, value });
        }
      }
      // Flush the 60s cache so the flip is effective at once.
      bustContentDeltaFlagsCache();
      return getContentDeltaFlags();
    });

    this.on('getContentDeltaFlags', async () => getContentDeltaFlags());

    async function getContentDeltaFlags() {
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const { DELTA_WRITE_KEY, DELTA_READ_KEY, DELTA_SKIP_CARRYFORWARD_KEY } =
        await import('./lib/content-delta-flags.js');
      const readKey = async (key) => {
        const row = await SELECT.one.from(ImsConfig).where({ key });
        return String(row?.value).toLowerCase() === 'true';
      };
      return {
        write: await readKey(DELTA_WRITE_KEY),
        read: await readKey(DELTA_READ_KEY),
        skipCarryForward: await readKey(DELTA_SKIP_CARRYFORWARD_KEY),
      };
    }

    // ---- Generic ImsConfig-backed feature flags (issue #2060) ----
    // The 14 formerly-env on/off flags (metrics, MCP, KG jobs, homepage news
    // relevance, freshness scan, etc.) are now ImsConfig rows read live through
    // srv/lib/feature-flags/db-flags.js (60s cache). setFeatureFlag upserts one
    // flag by its registry key and busts the cache so the flip is immediate.
    this.on('setFeatureFlag', async (req) => {
      const { flag: key, enabled } = req.data;
      const meta = flagMeta(key);
      if (!meta) return req.reject(400, `Unknown feature flag key: ${key}`);
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const value = String(Boolean(enabled));
      const existing = await SELECT.one.from(ImsConfig).where({ key: meta.imsConfigKey });
      if (existing) {
        await UPDATE(ImsConfig, existing.ID).set({ value });
      } else {
        await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key: meta.imsConfigKey, value });
      }
      bustFeatureFlagsCache();
      return { flag: key, enabled: Boolean(enabled) };
    });

    this.on('getFeatureFlags', async () => {
      // Read the backing ImsConfig rows directly (not the 60s cache) so the
      // result reflects the true persisted value — including a value just set
      // via setFeatureFlag, whose bust leaves the cache cold.
      const { ImsConfig } = cds.entities('com.sap.developers.ims');
      const keys = managedFlagKeys();
      const metas = keys.map((key) => ({ key, ...flagMeta(key) }));
      const rows = await SELECT.from(ImsConfig)
        .columns('key', 'value')
        .where({ key: { in: metas.map((m) => m.imsConfigKey) } });
      const byKey = Object.create(null);
      for (const r of rows || []) byKey[r.key] = String(r.value).toLowerCase() === 'true';
      return metas.map((m) => ({
        flag: m.key,
        imsConfigKey: m.imsConfigKey,
        enabled: m.imsConfigKey in byKey ? byKey[m.imsConfigKey] : m.default,
        default: m.default,
      }));
    });

    this.on('findMissingSlugs', async () => {
      const { findMissingSlugs } = await import('./lib/slug-mapping.js');
      return findMissingSlugs();
    });

    // #805 — Live in-memory metrics snapshot for the admin-shell Metrics view.
    // Returns JSON-encoded string; the tile JSON.parses it. Matches the shape
    // served by /admin/metrics/live (Express route) for on-call curl.
    this.on('getMetricsSnapshot', async () => {
      return JSON.stringify({
        snapshot: metrics.snapshot(),
        instanceId: process.env.CF_INSTANCE_GUID || `local-${process.pid}`,
        uptimeSec: Math.round(process.uptime()),
        dbWrapEnabled: process.env.METRICS_DB_WRAP === 'true',
        generatedAt: new Date().toISOString(),
      });
    });

    this.on('getBoardStatistics', async () => {
      const { TutorialMeta } = cds.entities('com.sap.developers.ims');

      const [userCount] = await SELECT.from(Users).columns('count(*) as cnt');
      const [tutorialCount] = await SELECT.from(Tutorials).columns('count(*) as cnt');
      const [groupCount] = await SELECT.from(Groups).columns('count(*) as cnt');
      const [missionCount] = await SELECT.from(Missions).columns('count(*) as cnt');

      const avgByType = await SELECT.from(TaskRecords)
        .columns('taskType', 'avg(progress) as avgProgress')
        .where({ status: { '!=': 'SUPERSEDED' } })
        .groupBy('taskType');
      const avgMap = new Map(avgByType.map(r => [r.taskType, Math.round(r.avgProgress || 0)]));

      const now = new Date();
      const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate()).toISOString();
      const [upToDateCount] = await SELECT.from(TutorialMeta)
        .columns('count(*) as cnt')
        .where('reviewedDate >=', sixMonthsAgo);
      const totalMeta = tutorialCount.cnt;
      const upToDate = upToDateCount.cnt;

      return {
        totalUsers: userCount.cnt,
        totalTutorials: tutorialCount.cnt,
        totalGroups: groupCount.cnt,
        totalMissions: missionCount.cnt,
        avgTutorialCompletion: avgMap.get('TUTORIAL') || 0,
        avgGroupCompletion: avgMap.get('GROUP') || 0,
        avgMissionCompletion: avgMap.get('MISSION') || 0,
        tutorialsUpToDate: upToDate,
        tutorialsNeedReview: totalMeta - upToDate
      };
    });

    this.after('READ', 'PipelineLog', rows => {
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (row.status === 'SUCCESS') row.statusCriticality = 3;
        else if (row.status === 'FAILED') row.statusCriticality = 1;
        else if (row.status === 'RUNNING') row.statusCriticality = 2;
        row.cfLogsUrl = buildCfLogsUrl(row);
      }
    });

    this.after('READ', 'JobExecutionLog', rows => {
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (row.status === 'SUCCESS') row.statusCriticality = 3;
        else if (row.status === 'FAILED') row.statusCriticality = 1;
        else if (row.status === 'RUNNING') row.statusCriticality = 2;
        row.cfLogsUrl = buildCfLogsUrl(row);
      }
    });

    this.after('READ', 'PipelineLogItems', rows => {
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (row.severity === 'ERROR') row.severityCriticality = 1;
        else if (row.severity === 'WARN') row.severityCriticality = 2;
        else row.severityCriticality = 0;
      }
    });

    this.after('READ', 'JobLogItems', rows => {
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (row.status === 'ERROR') row.statusCriticality = 1;
        else if (row.status === 'WARN') row.statusCriticality = 2;
        else if (row.status === 'SUCCESS') row.statusCriticality = 3;
        else row.statusCriticality = 0;
      }
    });

    // Task 8: freshness worklist virtuals — openHighCount, freshnessStatus, freshnessCriticality.
    // Batch-look up the latest FreshnessReport per tutorial and stamp the virtual columns.
    // Fail-quiet (try/catch + warn-log) so a lookup error never 500s the read.
    // Criticality: 1=Negative(red), 2=Critical(yellow), 3=Positive(green), 0=Neutral.
    this.after('READ', 'Tutorials', async (rows) => {
      const list = Array.isArray(rows) ? rows : [rows];
      const ids = list.map(r => r?.ID).filter(Boolean);
      if (!ids.length) return;
      try {
        const { FreshnessReport } = cds.entities('com.sap.developers.ims');
        const reports = await SELECT.from(FreshnessReport).columns('tutorial_ID', 'status', 'openHighCount').where({ tutorial_ID: { in: ids } });
        const byT = new Map(reports.map(r => [r.tutorial_ID, r]));
        for (const row of list) {
          const rep = byT.get(row.ID);
          row.openHighCount = rep?.openHighCount ?? 0;
          row.freshnessStatus = rep?.status ?? null;
          row.freshnessCriticality = (rep?.openHighCount > 0) ? 1 : (rep?.status === 'DONE' ? 3 : 0);
        }
      } catch (err) { cds.log('freshness').warn('Tutorials freshness decorate failed', err); }
    });

    // Task 8: confidence → criticality badge for the FreshnessFinding worklist.
    // High-confidence findings are red (1=Negative) — highest visual weight.
    this.after('READ', 'FreshnessFinding', (rows) => {
      const list = Array.isArray(rows) ? rows : [rows];
      const map = { High: 1, Medium: 2, Low: 0 };
      for (const row of list) if (row) row.confidenceCriticality = map[row.confidence] ?? 0;
    });

    // Media facet: surface the tutorial-system's own served-image URLs so the
    // admin OP shows a live preview + a link to the rendered image (not just the
    // GitHub source). thumbUrl → approuter resize/WebP CDN; viewUrl → raw
    // original from CAP (self-heals from the object store on a miss). Both are
    // root-relative so they resolve against the approuter origin serving /admin-ui/.
    this.after('READ', 'TutorialImages', (rows) => {
      const list = Array.isArray(rows) ? rows : [rows];
      for (const row of list) {
        if (!row || !row.sourceUrl) continue;
        const u = encodeURIComponent(row.sourceUrl);
        row.thumbUrl = `/img-cdn?u=${u}`;
        row.viewUrl = `/content/image-source?u=${u}`;
      }
    });

    // Guard: only SuperAdmin can CHANGE the published flag in either direction
    // (publish OR unpublish). The check compares the incoming value against the
    // currently persisted value — mere *presence* of `published` in the payload
    // is not a change (#2111). Fiori draft activation echoes the whole entity,
    // including an unchanged `published: true/false`, so a regular Admin editing
    // only the title/description must not be rejected.
    //
    // CREATE has no prior row: the column default is false (#348), so an echoed
    // published=false is a no-op the runtime's draft-activation flow emits — let
    // regular Admins activate new drafts. An explicit published=true on CREATE is
    // a change against the default and still requires SuperAdmin.
    const _guardPublished = async (req) => {
      if (!('published' in req.data)) return;
      if (req.user.is('SuperAdmin')) return;

      if (req.event === 'CREATE') {
        if (req.data.published === false) return;
        return req.reject(403, 'Only SuperAdmin can change the published state');
      }

      // UPDATE/PATCH (active row or draft): compare against the persisted active
      // value. Equal → no change → allow. Missing active row (draft never
      // activated) defaults to the column default (false).
      const activeName = req.target.name.endsWith('.drafts')
        ? req.target.name.slice(0, -'.drafts'.length)
        : req.target.name;
      const key = req.data.ID
        ?? (Array.isArray(req.params) && req.params.length
          ? (req.params[req.params.length - 1]?.ID ?? req.params[req.params.length - 1])
          : undefined);
      const current = key
        ? await SELECT.one.from(activeName).columns('published').where({ ID: key })
        : null;
      const currentPublished = current?.published ?? false;
      if (req.data.published === currentPublished) return;

      req.reject(403, 'Only SuperAdmin can change the published state');
    };
    this.before(['CREATE', 'PATCH'], ['Missions', 'Groups'], _guardPublished);
    this.before('PATCH', ['Missions.drafts', 'Groups.drafts'], _guardPublished);

    // Compute dynamic field control for published field
    this.after('READ', ['Missions', 'Groups'], (data, req) => {
      const isSuperAdmin = req.user.is('SuperAdmin');
      const controlValue = isSuperAdmin ? 7 : 1;
      for (const row of Array.isArray(data) ? data : [data]) {
        if (row) row.publishedFieldControl = controlValue;
      }
    });

    // --- getTutorialSource(slug): admin-only source markdown read ---
    // Custom UI5 section on the Tutorials Object Page calls this to display
    // the upstream `.md` content + drift status. Implementation lives in
    // srv/lib/content-store.js (uses raw HANA SQL to dodge LOB locator
    // expiry on BLOB reads alongside metadata). Spec: PR-2 of
    // docs/superpowers/specs/2026-06-24-tutorials-admin-tile-expansion-design.md
    this.on('getTutorialSource', async (req) => {
      const slug = req.data?.slug;
      if (!slug) return req.error(400, 'slug parameter is required');
      try {
        return await getTutorialSource(slug);
      } catch (err) {
        cds.log('admin').error('getTutorialSource failed for slug=' + slug, err.message);
        return req.error(500, 'failed to load tutorial source');
      }
    });

    // --- classifyCategories: bulk AI category assignment with job-lock ---
    this.on('classifyCategories', async (req) => {
      const { kind, ids, force } = req.data;
      const { acquireLock, releaseLock } = await import('./jobs/job-lock.js');
      const LOCK_NAME = 'categories-classify';
      const INSTANCE_ID = process.env.CF_INSTANCE_INDEX || 'local';
      const LOCK_DURATION_MS = 30 * 60 * 1000;
      const acquired = await acquireLock(LOCK_NAME, INSTANCE_ID, LOCK_DURATION_MS);
      if (!acquired) {
        return { processed: 0, succeeded: 0, failed: 0, skipped: 1 };
      }
      try {
        const targets = await this._collectClassifyTargets(kind, ids);
        let succeeded = 0, failed = 0, skipped = 0;
        const CONCURRENCY = 4;
        for (let i = 0; i < targets.length; i += CONCURRENCY) {
          const batch = targets.slice(i, i + CONCURRENCY);
          const results = await Promise.allSettled(
            batch.map(t => classifyAndPersist(t.kind, t.id, { force }))
          );
          for (const r of results) {
            if (r.status === 'rejected') failed++;
            else if (r.value.kept === 1) succeeded++;
            else skipped++;
          }
        }
        return { processed: targets.length, succeeded, failed, skipped };
      } finally {
        await releaseLock(LOCK_NAME, INSTANCE_ID);
      }
    });

    this.on('embedAllSeeds', async () => {
      const { _resetCache, getSeedEmbeddings } = await import('./lib/category-seed-embeddings.js');
      _resetCache(); // force re-embed of all seeds on next call
      const map = await getSeedEmbeddings();
      return { processed: map.size };
    });

    // --- (#759 PR 3a) Homepage explainer AI generation actions ---
    //
    // Three near-identical action handlers; the only differences are:
    //   - which entity table (VerbDefinitions / ShelfDefinitions / HomepageShelves)
    //   - which kind passed to generateExplainer ('verb' / 'shelf' / 'shelf-entry')
    //   - whether contextLookup is needed (shelf-entry needs verb context)
    //
    // Shared concerns: cap-check, kill-switch, mode dispatch, batch with
    // Promise.allSettled at CONCURRENCY=4, status-transition rules per
    // spec §3.3, structured return shape with USD-cent cost.
    const EXPLAINER_GENERATOR_CONCURRENCY = 4;
    const EXPLAINER_HARD_CAP = 100;

    // (#1552) `writeEntity` defaults to `entityName` (the active table). For
    // the OP-header BOUND actions invoked while the Object Page is in EDIT
    // mode, Fiori Elements POSTs to the `.drafts` shadow — the caller passes
    // the draft-shadow entity ref here so the generated content lands on the
    // row the admin is currently editing (visible mid-edit, persisted on Save)
    // instead of the active row (invisible until reload, lost on Discard).
    async function runExplainerAction({ kind, entityName, writeEntity, ids, mode, contextLookup, req }) {
      if (process.env.AICORE_EXPLAINER_GENERATOR_DISABLED === 'true') {
        req.reject(503, 'AI_GENERATION_DISABLED');
        return;
      }
      const idsArr = Array.isArray(ids) ? ids : [];
      if (idsArr.length > EXPLAINER_HARD_CAP) {
        req.reject(400, `CAP_EXCEEDED: limit ${EXPLAINER_HARD_CAP}`);
        return;
      }
      const readEntity = writeEntity || entityName;

      const { generateExplainer } = await import('./lib/explainer-generator.js');
      const { centsToUsdString } = await import('./lib/_token-cost.js');
      const db = await cds.connect.to('db');

      // Select target rows by mode. Read + write hit the SAME table so a draft
      // regeneration reads the (possibly edited) draft row and writes it back.
      let rows;
      if (mode === 'fill-blanks') {
        rows = await db.run(
          SELECT.from(readEntity).where({ authoringStatus: 'BLANK' })
        );
      } else if (mode === 'regenerate-selected') {
        if (idsArr.length === 0) return { processed: 0, skipped: 0, cost: '$0.00' };
        rows = await db.run(
          SELECT.from(readEntity).where({ ID: { in: idsArr } })
        );
      } else {
        req.reject(400, `unknown mode: ${mode}`);
        return;
      }

      // Process in batches of CONCURRENCY=4, accumulate.
      let totalCents = 0;
      let processed = 0;
      let skipped = 0;
      for (let i = 0; i < rows.length; i += EXPLAINER_GENERATOR_CONCURRENCY) {
        const batch = rows.slice(i, i + EXPLAINER_GENERATOR_CONCURRENCY);
        const results = await Promise.allSettled(batch.map(async (row) => {
          const context = contextLookup ? await contextLookup(row) : undefined;
          const result = await generateExplainer({ kind, row, context });
          if (!result) return null;
          await db.run(
            UPDATE(readEntity)
              .set({
                tagline:         result.tagline,
                whyItMatters:    result.whyItMatters,
                authoringStatus: 'AI_SEEDED',
              })
              .where({ ID: row.ID })
          );
          return result.costCents;
        }));
        for (const r of results) {
          if (r.status === 'fulfilled' && r.value !== null) {
            processed++;
            totalCents += r.value;
          } else {
            skipped++;
          }
        }
      }
      return {
        processed,
        skipped,
        cost: centsToUsdString(totalCents),
      };
    }

    this.on('generateVerbExplainers', async (req) => {
      const { ids, mode } = req.data;
      return runExplainerAction({
        kind: 'verb',
        entityName: 'com.sap.developers.ims.VerbDefinitions',
        ids, mode, req,
      });
    });

    this.on('generateShelfExplainers', async (req) => {
      const { ids, mode } = req.data;
      return runExplainerAction({
        kind: 'shelf',
        entityName: 'com.sap.developers.ims.ShelfDefinitions',
        ids, mode, req,
      });
    });

    this.on('generateShelfEntryExplainers', async (req) => {
      const { ids, mode } = req.data;
      // shelf-entry needs verb context: look up VerbDefinitions[verbKey == row.verb] per row.
      return runExplainerAction({
        kind: 'shelf-entry',
        entityName: 'com.sap.developers.ims.HomepageShelves',
        ids, mode, req,
        contextLookup: async (row) => {
          const db = await cds.connect.to('db');
          const verbDef = await db.run(
            SELECT.one.from('com.sap.developers.ims.VerbDefinitions')
              .where({ verbKey: row.verb })
          );
          return verbDef ? { verbDefinition: { label: verbDef.label, tagline: verbDef.tagline } } : undefined;
        },
      });
    });

    // (#759 PR 3b) Mark-reviewed actions — flip authoringStatus to REVIEWED.
    // authoringStatus is @Common.FieldControl: #ReadOnly on the projections
    // so a plain OData PATCH is rejected; these dedicated actions write
    // direct SQL via cds.connect.to('db') and bypass the FieldControl
    // (the read-only constraint exists to prevent admins from free-form
    // editing status via the object-page form — they go through this
    // explicit "Mark as reviewed" button instead).
    async function runMarkReviewed({ entityName, writeEntity, id, req }) {
      const target = writeEntity || entityName;
      const db = await cds.connect.to('db');
      const row = await db.run(SELECT.one.from(target).where({ ID: id }));
      if (!row) {
        req.reject(404, `not found: ${id}`);
        return;
      }
      await db.run(UPDATE(target).set({ authoringStatus: 'REVIEWED' }).where({ ID: id }));
      return { processed: 1, skipped: 0, cost: '$0.00' };
    }

    this.on('markVerbExplainerReviewed', (req) =>
      runMarkReviewed({ entityName: 'com.sap.developers.ims.VerbDefinitions', id: req.data.id, req }));
    this.on('markShelfExplainerReviewed', (req) =>
      runMarkReviewed({ entityName: 'com.sap.developers.ims.ShelfDefinitions', id: req.data.id, req }));
    this.on('markShelfEntryExplainerReviewed', (req) =>
      runMarkReviewed({ entityName: 'com.sap.developers.ims.HomepageShelves', id: req.data.id, req }));

    // (#790) Bulk Mark-reviewed — flip every AI_SEEDED row in `ids` to
    // REVIEWED in one round-trip. BLANK rows are skipped (no content to
    // review yet); REVIEWED rows are skipped (no-op); IDs not present in
    // the DB are also counted as skipped (the SELECT silently drops them,
    // so `ids.length - aiSeededIds.length` rolls them into one bucket
    // with BLANK + REVIEWED). Callers see a single "skipped" total that
    // matches the issue's toast wording. Same authoringStatus FieldControl
    // bypass as runMarkReviewed.
    async function runBulkMarkReviewed({ entityName, ids }) {
      if (!Array.isArray(ids) || ids.length === 0) {
        return { processed: 0, skipped: 0, cost: '$0.00' };
      }
      const db = await cds.connect.to('db');
      // SELECT current statuses to compute processed vs skipped accurately.
      // A blind UPDATE would only return affectedRows (driver-dependent on
      // HANA via @sap/hana-client) and we'd lose the BLANK/REVIEWED breakdown.
      const rows = await db.run(
        SELECT.from(entityName).columns('ID', 'authoringStatus').where({ ID: { in: ids } })
      );
      const aiSeededIds = rows.filter(r => r.authoringStatus === 'AI_SEEDED').map(r => r.ID);
      if (aiSeededIds.length === 0) {
        return { processed: 0, skipped: ids.length, cost: '$0.00' };
      }
      await db.run(
        UPDATE(entityName).set({ authoringStatus: 'REVIEWED' }).where({ ID: { in: aiSeededIds } })
      );
      return {
        processed: aiSeededIds.length,
        skipped: ids.length - aiSeededIds.length,
        cost: '$0.00',
      };
    }

    this.on('bulkMarkVerbExplainerReviewed', (req) =>
      runBulkMarkReviewed({ entityName: 'com.sap.developers.ims.VerbDefinitions', ids: req.data.ids }));
    this.on('bulkMarkShelfExplainerReviewed', (req) =>
      runBulkMarkReviewed({ entityName: 'com.sap.developers.ims.ShelfDefinitions', ids: req.data.ids }));
    this.on('bulkMarkShelfEntryExplainerReviewed', (req) =>
      runBulkMarkReviewed({ entityName: 'com.sap.developers.ims.HomepageShelves', ids: req.data.ids }));

    // (#759 hotfix) Bound versions of `markReviewed` + `regenerate` on each
    // explainer entity. Fiori Elements V4 won't render an OP-header action
    // for an unbound service-level action without forcing a parameter dialog
    // first — and the original manifest `controlConfiguration[Identification]`
    // pattern silently no-op'd because the entity had no `UI.Identification`
    // annotation for FE to discover. Bound actions + `UI.DataFieldForAction`
    // in CDS annotations is the working precedent (KnowledgeGraphService /
    // Concepts.publishConcept). Row ID arrives via `req.params[0].ID` — the
    // canonical bound-action pattern. The unbound handlers above stay for
    // ListReport bulk fan-out (`generate*Explainers` / `mark*Reviewed`).
    //
    // (#1552) Each action is registered on BOTH the active entity AND its
    // `.drafts` shadow. When the Object Page is in EDIT mode, FE binds the
    // page to the draft (IsActiveEntity=false) and POSTs the bound action to
    // `Entity.drafts`; registering only on the active entity returned HTTP 501
    // ("no handler for regenerate AdminService.HomepageShelves.drafts"),
    // surfaced to the admin as "The server does not support the functionality
    // required to fulfill the request." `resolveWriteEntity` picks the draft
    // shadow when the invocation target is the draft, so the generated content
    // lands on the row the admin is editing (persisted on Save).
    function pickBoundId(req) {
      return req.params?.[0]?.ID;
    }
    // Returns the entity ref the action should read/write: the `.drafts`
    // shadow when invoked on a draft (edit mode), otherwise the active table
    // name. `req.target.name` ends with `.drafts` for draft invocations
    // (verified live in-memory).
    function resolveWriteEntity(req, activeEntity, draftEntity) {
      return req.target?.name?.endsWith('.drafts') ? draftEntity : activeEntity;
    }
    const VerbDefinitionsE  = this.entities.VerbDefinitions;
    const ShelfDefinitionsE = this.entities.ShelfDefinitions;
    const HomepageShelvesE  = this.entities.HomepageShelves;

    const markReviewedTargets = [
      [VerbDefinitionsE,  'com.sap.developers.ims.VerbDefinitions'],
      [ShelfDefinitionsE, 'com.sap.developers.ims.ShelfDefinitions'],
      [HomepageShelvesE,  'com.sap.developers.ims.HomepageShelves'],
    ];
    for (const [entity, activeName] of markReviewedTargets) {
      const draftName = entity.drafts.name; // AdminService.<Entity>.drafts
      this.on('markReviewed', [entity, entity.drafts], async (req) => {
        const id = pickBoundId(req);
        if (!id) return req.reject(400, 'Bound markReviewed invoked without entity context');
        return runMarkReviewed({
          entityName: activeName,
          writeEntity: resolveWriteEntity(req, activeName, draftName),
          id, req,
        });
      });
    }

    this.on('regenerate', [VerbDefinitionsE, VerbDefinitionsE.drafts], async (req) => {
      const id = pickBoundId(req);
      if (!id) return req.reject(400, 'Bound regenerate invoked without entity context');
      return runExplainerAction({
        kind: 'verb',
        entityName: 'com.sap.developers.ims.VerbDefinitions',
        writeEntity: resolveWriteEntity(req, 'com.sap.developers.ims.VerbDefinitions', VerbDefinitionsE.drafts.name),
        ids: [id], mode: 'regenerate-selected', req,
      });
    });
    this.on('regenerate', [ShelfDefinitionsE, ShelfDefinitionsE.drafts], async (req) => {
      const id = pickBoundId(req);
      if (!id) return req.reject(400, 'Bound regenerate invoked without entity context');
      return runExplainerAction({
        kind: 'shelf',
        entityName: 'com.sap.developers.ims.ShelfDefinitions',
        writeEntity: resolveWriteEntity(req, 'com.sap.developers.ims.ShelfDefinitions', ShelfDefinitionsE.drafts.name),
        ids: [id], mode: 'regenerate-selected', req,
      });
    });
    this.on('regenerate', [HomepageShelvesE, HomepageShelvesE.drafts], async (req) => {
      const id = pickBoundId(req);
      if (!id) return req.reject(400, 'Bound regenerate invoked without entity context');
      return runExplainerAction({
        kind: 'shelf-entry',
        entityName: 'com.sap.developers.ims.HomepageShelves',
        writeEntity: resolveWriteEntity(req, 'com.sap.developers.ims.HomepageShelves', HomepageShelvesE.drafts.name),
        ids: [id], mode: 'regenerate-selected', req,
        contextLookup: async (row) => {
          const db = await cds.connect.to('db');
          const verbDef = await db.run(
            SELECT.one.from('com.sap.developers.ims.VerbDefinitions').where({ verbKey: row.verb })
          );
          return verbDef ? { verbDefinition: { label: verbDef.label, tagline: verbDef.tagline } } : undefined;
        },
      });
    });

    // Petoberfest moderation bound actions on PetSubmissions.
    // Row ID arrives via req.params[0].ID — same canonical pattern as the
    // bound markReviewed/regenerate handlers above (see #759 hotfix comment).
    //
    // Auth note: AdminService is @requires:'Admin' at service level (admin-service.cds:13).
    // CAP enforces service-level auth first; action-level @requires in the CDS ANDs with it.
    // In practice, callers need Admin scope. The CDS annotation ['Tutorial.Author','Admin']
    // documents that users with Admin+Tutorial.Author (the standard admin user provisioning)
    // are the intended moderators. Tutorial.Author-only users (without Admin) cannot reach
    // this service and are rejected at the service gate before these handlers run.
    const { PetSubmissions } = this.entities;
    this.on('approve', PetSubmissions, async (req) => {
      const id = req.params?.[0]?.ID ?? req.params?.[0];
      if (!id) return req.reject(400, 'approve: missing entity key');
      await UPDATE(this.entities.PetSubmissions).set({ moderation: 'APPROVED' }).where({ ID: id });
      return req.reply();
    });
    this.on('hide', PetSubmissions, async (req) => {
      const id = req.params?.[0]?.ID ?? req.params?.[0];
      if (!id) return req.reject(400, 'hide: missing entity key');
      await UPDATE(this.entities.PetSubmissions).set({ moderation: 'HIDDEN' }).where({ ID: id });
      return req.reply();
    });
    // purge — permanent DELETE of a submission (row + BLOB columns). Guarded:
    // only HIDDEN submissions may be deleted (Hide-first). Same auth as approve/hide.
    // SELECT only the moderation scalar — never read BLOBs alongside (LOB hygiene);
    // the row DELETE removes photoDisplay/photoThumb as a side effect.
    this.on('purge', PetSubmissions, async (req) => {
      const id = req.params?.[0]?.ID ?? req.params?.[0];
      if (!id) return req.reject(400, 'purge: missing entity key');
      const row = await SELECT.one.from(this.entities.PetSubmissions).columns('moderation').where({ ID: id });
      if (!row) return req.reject(404, 'purge: submission not found');
      if (row.moderation !== 'HIDDEN') {
        return req.reject(400, 'Only hidden submissions can be deleted — hide it first.');
      }
      await DELETE.from(this.entities.PetSubmissions).where({ ID: id });
      return req.reply();
    });

    // #3613: enforce HTTP(S) URL scheme & structure allowlist on direct Channels writes.
    this.before(['CREATE', 'UPDATE'], 'Channels', (req) => {
      const urlCheck = validateChannelUrls(req.data, { requireUrl: req.event === 'CREATE' });
      if (!urlCheck.ok) return req.reject(400, urlCheck.message, urlCheck.field);
      Object.assign(req.data, urlCheck.normalized);
    });

    // P4: ChannelSubmissions moderation — approve / reject bound actions.
    // AdminService is @requires:'Admin' at service level; no per-action gate needed.
    // approve: applies the whitelisted proposal fields to Channels (ADD→INSERT,
    //   EDIT→UPDATE, REMOVE→isPublished:false) then stamps the submission APPROVED.
    // reject: stamps REJECTED only; never touches Channels.
    // Both guard: non-PENDING → 400, unknown ID → 404.
    // PROPOSABLE whitelist: only these fields may be written from the proposed JSON.
    const CHANNEL_PROPOSABLE = [
      'name', 'url', 'purpose', 'ownerName', 'ownerType', 'category',
      'subcategory', 'platform', 'tags', 'focusAreas', 'aliases',
      'relatedUrls', 'feedUrl', 'notes', 'updateFrequency',
    ];
    const parseProposed = (json) => {
      if (json == null || json === '') return {};
      let obj;
      try { obj = JSON.parse(json); } catch { return null; }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      return obj;
    };

    this.on('approve', 'ChannelSubmissions', async (req) => {
      const id = req.params?.[0]?.ID ?? req.params?.[0];
      if (!id) return req.reject(400, 'approve: missing entity key');
      const { Channels, ChannelSubmissions } = cds.entities('com.sap.developers.ims');
      const sub = await SELECT.one.from(ChannelSubmissions).where({ ID: id });
      if (!sub) return req.reject(404, 'Submission not found');
      if (sub.status !== 'PENDING') return req.reject(400, 'Submission already reviewed');

      if (sub.kind === 'ADD' || sub.kind === 'EDIT') {
        const rawProposed = parseProposed(sub.proposed);
        if (!rawProposed) return req.reject(400, 'Invalid proposed JSON payload', 'proposed');
        const urlCheck = validateChannelUrls(rawProposed, { requireUrl: sub.kind === 'ADD' });
        if (!urlCheck.ok) return req.reject(400, urlCheck.message, urlCheck.field);
        const clean = Object.fromEntries(
          Object.entries(rawProposed).filter(([k]) => CHANNEL_PROPOSABLE.includes(k)),
        );
        for (const [k, v] of Object.entries(urlCheck.normalized)) {
          if (k in clean) clean[k] = v;
        }
        if (sub.kind === 'ADD') {
          await INSERT.into(Channels).entries({
            ID: cds.utils.uuid(),
            sourceId: `community-${cds.utils.uuid().slice(0, 8)}`,
            ...clean,
            status: 'Active',
            isPublished: true,
          });
        } else {
          if (!sub.targetChannel_ID) return req.reject(400, 'EDIT requires a target channel');
          if (Object.keys(clean).length) {
            await UPDATE(Channels).set(clean).where({ ID: sub.targetChannel_ID });
          }
        }
      } else if (sub.kind === 'REMOVE') {
        if (!sub.targetChannel_ID) return req.reject(400, 'REMOVE requires a target channel');
        await UPDATE(Channels).set({ isPublished: false }).where({ ID: sub.targetChannel_ID });
      }

      await UPDATE(ChannelSubmissions).set({
        status: 'APPROVED', reviewerId: req.user.id, reviewNote: req.data.note,
      }).where({ ID: id });
      return req.reply();
    });

    this.on('reject', 'ChannelSubmissions', async (req) => {
      const id = req.params?.[0]?.ID ?? req.params?.[0];
      if (!id) return req.reject(400, 'reject: missing entity key');
      const { ChannelSubmissions } = cds.entities('com.sap.developers.ims');
      const sub = await SELECT.one.from(ChannelSubmissions).where({ ID: id });
      if (!sub) return req.reject(404, 'Submission not found');
      if (sub.status !== 'PENDING') return req.reject(400, 'Submission already reviewed');
      await UPDATE(ChannelSubmissions).set({
        status: 'REJECTED', reviewerId: req.user.id, reviewNote: req.data.note,
      }).where({ ID: id });
      return req.reply();
    });


    // Read-only metadata policy, shared with the daily check: expiry,
    // 21-day target, 30-day maximum, missing history, and storage-aware presence.
    this.on('secretWarnings', async (req) => {
      const { Secrets } = cds.entities('com.sap.developers.ims');
      const rows = await SELECT.from(Secrets)
        .columns('key', 'kind', 'description', 'expiresAt', 'lastRotatedAt', 'rotationOwner', 'rotationDocsUrl');
      return collectSecretWarnings(rows, { probe: checkSecretPresence });
    });

    // ──────────────────────────────────────────────────────────────────────
    // Phase 2-C (#465): Secret value operations via BTP Credential Store.
    // Helpers + 4 handlers (3 actions + 1 function on Secrets).
    // ──────────────────────────────────────────────────────────────────────

    // ~30 second reveal window. Server-supplied; tile auto-hides on this expiry.
    const REVEAL_WINDOW_MS = 30_000;

    // Self-generate-able kinds — admin clicks Rotate, server mints + writes.
    const SELF_GEN_KINDS = new Set(['salt', 'content-api-key']);

    // Load the Secrets row by bound-action ID. All 4 handlers need this.
    // IMPORTANT 7: defensive guard against missing req.params shape (e.g. if
    // an action ever ends up wrongly bound to collection rather than instance,
    // req.params is []).
    const loadSecretRow = async (req) => {
      const { Secrets } = cds.entities('com.sap.developers.ims');
      const id = req.params?.[0]?.ID;
      if (!id) return req.reject(400, 'Secret ID required (bound to instance, not collection)');
      const row = await SELECT.one.from(Secrets).where({ ID: id });
      if (!row) req.reject(404, 'Secret not found');
      if (!managesCredstorePresence(row.key)) return req.reject(409, 'This credential is managed in GitHub, not Credential Store. Use the credential-rotation operator tool.');
      if (req.event === 'rotateSecretValue' || req.event === 'clearSecretValue' && rotationRequired(row)) {
        return req.reject(409, 'Automatic rotation and credential clearing require coordinated propagation and verification of all destinations, consumers and tracking records. Manual value updates remain available as store-only changes, not completed coordinated rotation.');
      }
      return row;
    };

    // Stamp lastRotatedAt on the row.
    const stampRotated = async (id) => {
      const { Secrets } = cds.entities('com.sap.developers.ims');
      const ts = new Date();
      await UPDATE(Secrets).set({ lastRotatedAt: ts }).where({ ID: id });
      return ts;
    };

    // BLOCKING 1: audit-log helper. Verified against existing usage at
    // srv/admin-service.js:1073 (canonical pattern: cds.connect.to('audit-log')
    // + audit.log('SecurityEvent', { data: { action, ...} })) and the
    // graceful-degradation pattern at srv/knowledge-graph-service.js:395-410
    // (warn on bind failure, warn on each write failure — visible monitoring,
    // not silent swallow).
    //
    // 'SecurityEvent' is the ONLY event name registered in the
    // @cap-js/audit-logging plugin's CDS service definition (alongside
    // SensitiveDataRead / PersonalDataModified / ConfigurationModified for
    // other entity-semantics). Custom event names like 'SecretValueRead'
    // are NOT registered and would silently drop or throw depending on
    // plugin version. The action discriminator therefore goes into
    // data.action — every call site stays ergonomic via this helper.
    //
    // cds.audit?.log?.(...) does NOT exist — optional-chaining would mean
    // audit events silently never fire. Use this helper everywhere instead.
    //
    // Hoisted bind: a missing audit binding (mis-MTA-config / dropped
    // binding after redeploy — feedback_cf_set_env_drops_on_redeploy) warns
    // ONCE at boot, not silently per call. Per-event throws are caught and
    // warned, NOT propagated — a successful credstore mutation must not
    // become a 500 to the admin just because audit logging hiccuped.
    const LOG = cds.log('admin-service');
    let _auditLog = null;
    try {
      _auditLog = await cds.connect.to('audit-log');
    } catch (err) {
      LOG.warn(`admin-service: audit-log binding unavailable (${err.message ?? err}); Secrets value ops will not be audited`);
    }
    const auditEvent = createAuditEmitter(_auditLog, LOG);

    // #756: expose the audit closure to the module-level emitJobAudit helper
    // so srv/jobs/scheduler.js can lazy-import it (circular-import-safe).
    _moduleAuditEvent = auditEvent;

    // IMPORTANT 8: response-header helper using public API. req._.res is CAP
    // internal and not guaranteed stable across minor versions. Prefer req.req.res
    // (the Express req has .res back-ref), fall back to req._.res, and silently
    // no-op if neither resolves. Action's return value carries the actual data
    // either way; the header is defense-in-depth.
    const setNoStoreHeaders = (req) => {
      const res = req.req?.res ?? req._?.res;
      if (res?.setHeader) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
      }
    };

    // Verify a credstore write actually landed. #1018: on 2026-07-06 a
    // CONTENT_API_KEY save via /admin-ui/#secrets returned 2xx from the
    // credstore but never persisted — the row stayed unreachable until the
    // envsubst fallback was stripped in PR #980 and every publish 503'd.
    // writeSecret throws on non-2xx, but not on 2xx-with-empty-body / silent
    // no-op / mTLS+JWE transport oddities (the credstore path went through
    // three fixes: PR #586, PR #588, PR #602). One extra round-trip per save
    // — the operation is rare (manual rotation) so latency doesn't matter.
    // readSecret returns null on 404 (never written) or throws on transport
    // error; either shape means the write claim is unverified.
    const verifyWritten = async (req, alias, expected) => {
      let observed;
      try {
        observed = await readSecret(alias);
      } catch {
        return req.reject(500, 'Credential Store read-back failed; verify the stored value before retrying.');
      }
      if (observed !== expected) {
        return req.reject(500, `credstore write ${alias}: read-back mismatch (write claimed success but value did not persist)`);
      }
    };

    // ────────────────────────────────────────────────────────────────────
    this.on('setSecretValue', 'Secrets', async (req) => {
      const row = await loadSecretRow(req);
      const { value } = req.data;
      if (!value || typeof value !== 'string') {
        return req.reject(400, 'value (non-empty string) is required');
      }
      try { await writeSecret(row.key, value); }
      catch { return req.reject(500, 'Credential Store write failed; verify the stored value before retrying.'); }
      // #1018: read-back guard — see verifyWritten helper above for the
      // 2026-07-06 CONTENT_API_KEY silent-failure context.
      await verifyWritten(req, row.key, value);
      // Hot-flush the shared secret-resolver cache so the next read picks up
      // the fresh value immediately (or null after a clear) — symmetric for
      // all credstore-fronted secrets (GITHUB_DISPATCH_TOKEN, SMTP_PASS,
      // SUBMISSION_SALT_SECRET, CONTENT_API_KEY). Without this, a rotation via
      // the admin UI would still be observed by callers up to the resolver's
      // 5-min TTL window. The rebuild-trigger.js `invalidateDispatchTokenCache`
      // export is a thin shim over this same call kept for direct callers.
      invalidateSecret(row.key);
      // #1154: App-credential rotations must also bust the cached GitHub App
      // installation token (github-app-token.js caches it ~55 min), else a UI
      // rotation of the private key / installation ID keeps minting with the
      // stale token until it self-expires.
      if (row.key === 'TUTORIALS_APP_ID' || row.key === 'TUTORIALS_APP_INSTALLATION_ID' || row.key === 'TUTORIALS_APP_PRIVATE_KEY') {
        invalidateInstallationToken();
      }
      // #1018: also flush the presence cache so the LR badge + popover
      // reflect the save on the next refresh (≤5 min TTL) instead of
      // waiting up to the resolver's separate window.
      invalidatePresence(row.key);
      // Audit the verified external write explicitly; no HANA rotation stamp or
      // metadata UPDATE is issued by this manual store-only operation.
      await auditEvent('SecretValueWritten', {
        user: req.user?.id,
        secretKey: row.key,
      });
      if (rotationRequired(row)) req.warn('Value saved to Credential Store only. Other copies and cached consumers may still need updating; coordinated rotation has not been verified.');
      // Manual/configuration writes are not verified all-consumer rotations.
      return { written: true, lastRotatedAt: null };
    });

    // ────────────────────────────────────────────────────────────────────
    this.on('rotateSecretValue', 'Secrets', async (req) => {
      const row = await loadSecretRow(req);
      const kindNormalized = String(row.kind ?? '').trim().toLowerCase();
      if (!SELF_GEN_KINDS.has(kindNormalized)) {
        // Vendor-side: emit audit event (no value mutation occurred but the
        // user attempted a rotation, worth logging).
        await auditEvent('SecretValueRotateAttempted', {
          user: req.user?.id,
          secretKey: row.key,
          rotated: false,
        });
        return {
          rotated: false,
          reason: 'vendor-side',
          newValue: '',
          written: false,
          lastRotatedAt: null,
          revealExpiresAt: null,
          rotationDocsUrl: row.rotationDocsUrl ?? '',
        };
      }
      // 32 bytes hex = 64-char string. Strong enough for salt + api-key.
      const newValue = randomBytes(32).toString('hex');
      await writeSecret(row.key, newValue);
      // #1018: read-back guard — see verifyWritten helper above.
      await verifyWritten(req, row.key, newValue);
      // See setSecretValue above — same universal hot-flush for any rotated
      // secret, not just GITHUB_DISPATCH_TOKEN.
      invalidateSecret(row.key);
      // #1154: App-credential rotations must also bust the cached GitHub App
      // installation token (github-app-token.js caches it ~55 min), else a UI
      // rotation of the private key / installation ID keeps minting with the
      // stale token until it self-expires.
      if (row.key === 'TUTORIALS_APP_ID' || row.key === 'TUTORIALS_APP_INSTALLATION_ID' || row.key === 'TUTORIALS_APP_PRIVATE_KEY') {
        invalidateInstallationToken();
      }
      invalidatePresence(row.key);
      // IMPORTANT 2 (quality-review): see setSecretValue for the same race.
      // Emit the write event BEFORE stampRotated in case HANA UPDATE fails.
      // The 'SecretValueRotated' event below is still emitted (richer payload)
      // but this one guarantees the external mutation appears in the audit
      // trail even if everything after this line throws.
      await auditEvent('SecretValueWritten', {
        user: req.user?.id,
        secretKey: row.key,
      });
      const lastRotatedAt = await stampRotated(row.ID);
      const revealExpiresAt = new Date(Date.now() + REVEAL_WINDOW_MS);
      // Custom action emitting plaintext — explicit audit event needed.
      await auditEvent('SecretValueRotated', {
        user: req.user?.id,
        secretKey: row.key,
        rotated: true,
      });
      return {
        rotated: true,
        reason: 'self-generated',
        newValue,
        written: true,
        lastRotatedAt,
        revealExpiresAt,
        rotationDocsUrl: '',
      };
    });

    // ────────────────────────────────────────────────────────────────────
    this.on('clearSecretValue', 'Secrets', async (req) => {
      const row = await loadSecretRow(req);
      await deleteSecret(row.key);
      // See setSecretValue above — universal hot-flush; the cleared secret
      // becomes null on the next resolveSecret() call instead of returning
      // the stale TTL'd value.
      invalidateSecret(row.key);
      // #1154: App-credential rotations must also bust the cached GitHub App
      // installation token (github-app-token.js caches it ~55 min), else a UI
      // rotation of the private key / installation ID keeps minting with the
      // stale token until it self-expires.
      if (row.key === 'TUTORIALS_APP_ID' || row.key === 'TUTORIALS_APP_INSTALLATION_ID' || row.key === 'TUTORIALS_APP_PRIVATE_KEY') {
        invalidateInstallationToken();
      }
      // #1018: also drop the presence cache so the LR flips to "missing"
      // on the next refresh instead of showing stale "present".
      invalidatePresence(row.key);
      // No HANA mutation; explicit audit event needed.
      await auditEvent('SecretValueCleared', {
        user: req.user?.id,
        secretKey: row.key,
      });
      return { cleared: true };
    });

    // ────────────────────────────────────────────────────────────────────
    this.on('revealSecretValue', 'Secrets', async (req) => {
      const row = await loadSecretRow(req);
      const value = await readSecret(row.key);
      if (value == null) return req.reject(404, 'No value stored for this secret');

      // Defense-in-depth: don't let proxies cache the response, even though
      // /admin/* is XSUAA-gated. `private` for shared-cache defense.
      // Best-effort: action's return value carries the data regardless.
      setNoStoreHeaders(req);

      // Function (read-only OData) — explicit audit event needed.
      // The value is NOT logged; only the access event.
      await auditEvent('SecretValueRead', {
        user: req.user?.id,
        secretKey: row.key,
      });

      return {
        value,
        expiresAt: new Date(Date.now() + REVEAL_WINDOW_MS),
      };
    });

    // ── Issue #3344: SAGE VS Code extension releases ──────────────────────
    this.before('CREATE', 'SageReleases', async (req) => {
      try {
        req.data.version = normalizeSageVersion(req.data.version);
      } catch (err) {
        return req.reject(400, err.message);
      }
      const { SageReleases } = cds.entities('com.sap.developers.ims');
      const dup = await SELECT.one.from(SageReleases).columns('ID').where({ version: req.data.version });
      if (dup) {
        return req.reject(409, `SAGE release version '${req.data.version}' already exists`);
      }
      if (!req.data.publishedAt) {
        req.data.publishedAt = new Date().toISOString();
      }
      if (req.data.isLatest == null) {
        const anyExisting = await SELECT.one.from(SageReleases).columns('ID');
        req.data.isLatest = !anyExisting;
      }
    });

    this.before('UPDATE', 'SageReleases', async (req) => {
      if ('version' in req.data && req.data.version != null) {
        try {
          req.data.version = normalizeSageVersion(req.data.version);
        } catch (err) {
          return req.reject(400, err.message);
        }
      }
    });

    this.after(['CREATE', 'UPDATE'], 'SageReleases', async (data, req) => {
      const id = data?.ID || req.data?.ID || req.params?.[0]?.ID || req.params?.[0];
      const isLatest = data?.isLatest ?? req.data?.isLatest;
      if (isLatest === true && id) {
        const { SageReleases } = cds.entities('com.sap.developers.ims');
        await UPDATE(SageReleases).set({ isLatest: false }).where('ID !=', id).and({ isLatest: true });
      }
      bustSageVersionCache();
    });

    this.before('DELETE', 'SageReleases', async (req) => {
      const id = req.data?.ID || req.params?.[0]?.ID || req.params?.[0];
      if (!id) return;
      const { SageReleases } = cds.entities('com.sap.developers.ims');
      const row = await SELECT.one.from(SageReleases).columns('ID', 'sourceUrl').where({ ID: id });
      if (row?.sourceUrl) {
        try {
          await removeSageReleaseAsset(row.sourceUrl);
        } catch (err) {
          LOG.warn(`admin-service: failed to remove SAGE asset for ${id}: ${err.message ?? err}`);
        }
      }
    });

    this.after('DELETE', 'SageReleases', () => {
      bustSageVersionCache();
    });

    this.on('setAsLatest', 'SageReleases', async (req) => {
      const param = req.params?.[0];
      const id = typeof param === 'object' ? param?.ID : param;
      if (!id) return req.reject(400, 'SAGE release ID required');
      const { SageReleases } = cds.entities('com.sap.developers.ims');
      const row = await SELECT.one.from(SageReleases).where({ ID: id });
      if (!row) return req.reject(404, 'SAGE release not found');
      await UPDATE(SageReleases).set({ isLatest: false }).where('ID !=', id).and({ isLatest: true });
      await UPDATE(SageReleases).set({ isLatest: true }).where({ ID: id });
      bustSageVersionCache();
      return SELECT.one.from(SageReleases).where({ ID: id });
    });

    // ── Issue #3384: SAP Naming Center workbook upload & delta sync ───────
    this.on('importNamingWorkbook', async (req) => {
      const { fileBase64, filename, dryRun = false, force = false } = req.data || {};
      if (!fileBase64 || typeof fileBase64 !== 'string') {
        return req.reject(400, 'fileBase64 is required');
      }
      const stripped = fileBase64.replace(/^data:[^;]+;base64,/, '');
      let buf;
      try {
        buf = Buffer.from(stripped, 'base64');
      } catch {
        return req.reject(400, 'Invalid base64 payload');
      }
      if (!buf || buf.length < 64) {
        return req.reject(400, 'Uploaded workbook buffer is empty or invalid');
      }

      let parsed;
      try {
        parsed = await parseNamingWorkbook(buf);
      } catch (err) {
        return req.reject(400, `Failed to parse Naming Center workbook: ${err.message ?? err}`);
      }

      const db = await cds.connect.to('db');
      const { NamingEntries, NamingTermMappings, NamingImportRuns } = cds.entities('com.sap.developers.ims');
      const res = await syncNamingCatalog({
        db,
        entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
        rows: parsed.rows,
        sourceFilename: filename || 'naming-center-export.xlsx',
        sourceSha256: parsed.sourceSha256,
        initiatedBy: req.user?.id || 'admin',
        commit: dryRun !== true,
        force: force === true,
      });

      let conceptLinkSummary = null;
      if (dryRun !== true) {
        invalidateNamingBundleCache();
        try {
          conceptLinkSummary = await linkConceptsToNaming({ db, commit: true });
        } catch (linkErr) {
          LOG.warn('importNamingWorkbook: auto linkConceptsToNaming failed (non-fatal):', linkErr?.message || linkErr);
        }
      }

      const combinedSummary = conceptLinkSummary
        ? { conceptLink: conceptLinkSummary, ...(res.summary || {}) }
        : (res.summary || {});
      let summaryJson = JSON.stringify(combinedSummary);
      if (summaryJson.length > 5000) {
        // Keep valid JSON within the 5000-char column limit, always preserving conceptLink.
        summaryJson = JSON.stringify({
          ...(conceptLinkSummary ? { conceptLink: conceptLinkSummary } : {}),
          totalRows: res.totalRows,
          insertedCount: res.insertedCount,
          updatedCount: res.updatedCount,
          unchangedCount: res.unchangedCount,
          mappingsCount: res.mappingsCount,
          truncated: true,
        });
      }

      return {
        sourceFilename: res.sourceFilename,
        sourceSha256: res.sourceSha256,
        totalRows: res.totalRows,
        insertedCount: res.insertedCount,
        updatedCount: res.updatedCount,
        unchangedCount: res.unchangedCount,
        mappingsCount: res.mappingsCount,
        dryRun: res.dryRun,
        summaryJson,
      };
    });

    this.on('linkNamingToConcepts', async (req) => {
      const { dryRun = false } = req.data || {};
      const db = await cds.connect.to('db');
      const result = await linkConceptsToNaming({ db, commit: dryRun !== true });
      return {
        conceptsChecked: result.conceptsChecked,
        linkedCount: result.linkedCount,
        descriptionsSeeded: result.descriptionsSeeded,
        aliasesInserted: result.aliasesInserted,
        dryRun: result.dryRun,
      };
    });

    this.on('seedNamingEmbeddings', async (req) => {
      const { batchLimit, force = false, afterId = null } = req.data || {};
      // Keep synchronous admin invocations safely below router request timeouts
      // (default 250, hard cap 2000; callers paginate with `afterId` when `force: true`).
      const safeLimit = Math.min(Math.max(Number(batchLimit) || 250, 1), 2000);
      const { acquireLock, releaseLock } = await import('./jobs/job-lock.js');
      const lockHolder = `admin:${req.user?.id || 'unknown'}:${Date.now()}`;
      const locked = await acquireLock('naming-embedding-backfill', lockHolder, 30 * 60 * 1000);
      if (!locked) {
        return req.reject(409, 'Naming embedding backfill is already running.');
      }
      try {
        const { runNamingEmbeddingBackfill } = await import('./jobs/naming-embedding-job.js');
        const db = await cds.connect.to('db');
        return await runNamingEmbeddingBackfill(null, {
          db,
          batchLimit: safeLimit,
          force: force === true,
          afterId,
        });
      } finally {
        try { await releaseLock('naming-embedding-backfill', lockHolder); } catch { /* best-effort */ }
      }
    });

    // Task 17 (#600) — audit listener for the TutorialProgressReset event
    // declared in srv/developer-service.cds and emitted by the reset action
    // in srv/developer-service.js. cds.emit + cds.on share the same in-process
    // event bus, so the listener fires for every successful reset. This is
    // SUPPLEMENTAL to the @PersonalData.cascade:'audit-only' annotations on
    // TaskRecords (which audit the writes themselves) — it captures the
    // INTENT of the reset (single semantic event) separate from N anonymous
    // status mutations. Listener uses cds.log('audit').info(...) so it shows
    // up in the structured-log stream alongside other audit observations
    // without coupling to the @cap-js/audit-logging service binding (which
    // would fail-open and silently drop in local dev without a binding).
    // Defensive try/catch: listener never throws — the reset action must
    // succeed regardless of observability outcome.
    cds.on('TutorialProgressReset', (msg) => {
      try {
        cds.log('audit').info('TutorialProgressReset', msg.data ?? msg);
      } catch (err) {
        cds.log('admin-service').warn(`audit listener for TutorialProgressReset failed: ${err.message ?? err}`);
      }
    });

    // Puzzle progress reset audit listener (mirrors TutorialProgressReset)
    cds.on('PuzzleProgressReset', (msg) => {
      try {
        cds.log('audit').info('PuzzleProgressReset', msg.data ?? msg);
      } catch (err) {
        cds.log('admin-service').warn(`audit listener for PuzzleProgressReset failed: ${err.message ?? err}`);
      }
    });

    // Phase 4.5 (#746): operator-grade api.sap.com seed trigger. Calls into
    // the same runSeedApiDocs() the CLI script (scripts/seed-api-docs.cjs)
    // uses — single source of truth. Dry-run when commit=false. Emits an
    // audit SecurityEvent on commit so the action shows up in the audit
    // trail alongside other admin writes.
    // Handler is placed AFTER the auditEvent closure (declared at the top of
    // init()) so the `auditEvent` reference resolves; placing it earlier
    // would TDZ-error at first call.
    // Audit emission is fire-and-forget via setImmediate to avoid coupling
    // the action response to outbox queue availability — same posture as
    // seedEmbeddings' embedSlugs invocation.
    this.on('seedApiDocs', async (req) => {
      const commit = !!req.data?.commit;
      const result = await runSeedApiDocs({ commit });
      if (commit && result.committed > 0) {
        const userId = req.user?.id;
        setImmediate(() => {
          // First arg is the action name (becomes data.action inside the
          // audit emitter; the SecurityEvent type is hardcoded inside the
          // closure). Pre-#769 this passed 'SecurityEvent' as the first arg
          // and relied on object-spread last-wins to overwrite data.action —
          // accidentally producing the correct row shape but emitting a
          // useless 'emit failed for SecurityEvent' warn line on failure.
          auditEvent('kg.api-docs.seed', {
            user: userId,
            committed: result.committed,
            planned: result.planned,
          }).catch((err) => {
            cds.log('admin-service').warn(`seedApiDocs audit emit failed: ${err.message ?? err}`);
          });
        });
      }
      return result;
    });

    // #1469: on-demand end-to-end ANS alert test. Fires the REAL alerting
    // code path (raiseTest → dedup → routing → cds.outboxed → ANS POST) with
    // a TEST-marked envelope, and — unlike the fail-open production hooks —
    // reports the outcome back so the admin knows if it actually fired.
    // Placed after the auditEvent closure (line ~2390) so the reference
    // resolves. Auth via entity-level @requires:'Admin' on ChatSettings.
    this.on('sendTestAlert', 'ChatSettings', async (req) => {
      const SEVERITIES = ['INFO', 'NOTICE', 'WARNING', 'ERROR', 'FATAL'];
      const severity = SEVERITIES.includes(req.data?.severity) ? req.data.severity : 'ERROR';
      const user = req.user?.id ?? 'unknown';
      const ts = new Date().toISOString();
      // Unique resourceName per click dodges the plugin's 5-min dedup window
      // (dedup key is `${eventType}:${resourceName}`), so every click fires.
      const resourceName = `admin-test:${user}:${ts}`;

      // TEST-INJECTION HOOK: globalThis.__TEST_raiseTest lets unit tests inject
      // a controlled stub (same pattern as __TEST_emitJobAudit at line ~2971).
      const _raiseTest = globalThis.__TEST_raiseTest ?? raiseTest;
      const result = await _raiseTest({
        eventType: 'AlertingTest',
        severity,
        category: 'ALERT',
        subject: '[TEST] Admin-triggered alert',
        body: `Manual end-to-end verification of the ANS alerting path. Not a real incident. Triggered by ${user} at ${ts}.`,
        resource: { resourceName, resourceType: 'service' },
        tags: { 'ans:correlationId': 'admin-test' },
      });

      // Fire-and-forget audit (mirrors seedApiDocs). Never fails the action.
      setImmediate(() => {
        auditEvent('alerting.test-alert', { user, outcome: result.outcome, severity })
          .catch((err) => cds.log('admin-service').warn(`sendTestAlert audit emit failed: ${err.message ?? err}`));
      });

      return { outcome: result.outcome, reason: result.reason ?? null, eventType: 'AlertingTest', severity };
    });

    // #3349: Bound function returning the validated SAP AI Core model options
    // for the Joule Settings dropdowns (Primary Chat, Reasoning/Grading,
    // Batch/Classification, and Embedding models).
    this.on('availableModels', 'ChatSettings', async () => {
      const resolved = await resolveValidAiCoreModels();
      return {
        defaultModel: resolved.defaultModel,
        defaultEmbeddingModel: resolved.defaultEmbeddingModel,
        chatModels: resolved.chatModels,
        embeddingModels: resolved.embeddingModels,
      };
    });

    // Phase 4.6 (#747): operator-grade SAP-samples corpus bootstrap.
    // Unlike seedApiDocs (which invokes runSeedApiDocs synchronously and
    // returns planned/committed counts), seedSamples is fire-and-forget:
    // it kicks the fetch-samples cron in setImmediate with sinceIsoOverride
    // to bypass the MAX-or-abort gate exactly once, then returns
    // { started, reason } synchronously. The cron itself writes JobLastRun
    // + chassis audit events (cron.manual-trigger.*) as it runs — same
    // posture as the JobControls.runJob path at line 1934.
    //
    // Audit emission uses the post-#769 canonical pattern: first arg is the
    // ACTION NAME ('kg.samples.seed'), NOT 'SecurityEvent'. The
    // SecurityEvent audit type is hardcoded inside the createAuditEmitter
    // closure (see srv/lib/audit-event.js).
    this.on('seedSamples', async (req) => {
      const commit = !!req.data?.commit;
      if (!commit) {
        return { started: false, reason: 'dry-run (pass commit=true to actually seed)' };
      }
      const userId = req.user?.id;
      // Fire-and-forget: invoke the cron with sinceIsoOverride to bypass
      // the MAX-or-abort first-run gate. Budget override 1000 ensures the
      // initial seed isn't truncated by the per-cycle 50-extraction cap.
      setImmediate(() => {
        runJobByName('fetch-samples', {
          manualTrigger: true,
          user: userId,
          sinceIsoOverride: '1970-01-01T00:00:00Z',
          budgetOverride: 1000,
        }).catch((err) => {
          cds.log('admin-service').error(`seedSamples cron failed: ${err.message ?? err}`);
        });
      });
      setImmediate(() => {
        auditEvent('kg.samples.seed', {
          user: userId,
          committed: true,
        }).catch((err) => {
          cds.log('admin-service').warn(`seedSamples audit emit failed: ${err.message ?? err}`);
        });
      });
      return { started: true, reason: null };
    });

    // Phase 4.7 (#748): operator-grade HelpDocs corpus bootstrap
    // (help.sap.com + cap.cloud.sap + ui5.sap.com). Fire-and-forget
    // sibling of seedSamples — same shape, different cron. Audit emission
    // uses the post-#769 canonical pattern: first arg is the ACTION NAME
    // ('kg.help-docs.seed'), NOT 'SecurityEvent'. The SecurityEvent audit
    // type is hardcoded inside the createAuditEmitter closure.
    this.on('seedHelpDocs', async (req) => {
      const commit = !!req.data?.commit;
      if (!commit) {
        return { started: false, reason: 'dry-run (pass commit=true to actually seed)' };
      }
      const userId = req.user?.id;
      // Fire-and-forget: invoke the cron with sinceIsoOverride to bypass
      // the MAX-or-abort first-run gate. Budget override null means "respect
      // ChatSettings"; the CLI uses Infinity for unbounded bootstrap.
      setImmediate(() => {
        runJobByName('fetch-help-docs', {
          manualTrigger: true,
          user: userId,
          sinceIsoOverride: '1970-01-01T00:00:00Z',
          budgetOverride: null,
        }).catch((err) => {
          cds.log('admin-service').error(`seedHelpDocs cron failed: ${err.message ?? err}`);
        });
      });
      setImmediate(() => {
        auditEvent('kg.help-docs.seed', {
          user: userId,
          committed: true,
        }).catch((err) => {
          cds.log('admin-service').warn(`seedHelpDocs audit emit failed: ${err.message ?? err}`);
        });
      });
      return { started: true, reason: null };
    });

    // #2426: fire-and-forget trigger for the LLM concept-definition generator.
    // Same shape as seedHelpDocs — manualTrigger bypasses the feature-flag
    // gate; the job writes DRAFT definitions for admin review, never publishes.
    this.on('generateConceptDefinitions', async (req) => {
      const commit = !!req.data?.commit;
      if (!commit) {
        return { started: false, reason: 'dry-run (pass commit=true to actually generate)' };
      }
      const userId = req.user?.id;
      setImmediate(() => {
        runJobByName('generate-concept-definitions', {
          manualTrigger: true,
          user: userId,
        }).catch((err) => {
          cds.log('admin-service').error(`generateConceptDefinitions job failed: ${err.message ?? err}`);
        });
      });
      setImmediate(() => {
        auditEvent('kg.concept-definitions.generate', {
          user: userId,
          committed: true,
        }).catch((err) => {
          cds.log('admin-service').warn(`generateConceptDefinitions audit emit failed: ${err.message ?? err}`);
        });
      });
      return { started: true, reason: null };
    });

    // Phase 4.8 (#765): operator-grade CommunityEvents corpus bootstrap
    // (Khoros CodeJams + Devtoberfest RSS). Fire-and-forget sibling of
    // seedHelpDocs — same shape, different cron. Audit emission uses the
    // post-#769 canonical pattern: first arg is the ACTION NAME
    // ('kg.community-events.seed'), NOT 'SecurityEvent'.
    this.on('seedCommunityEvents', async (req) => {
      const commit = !!req.data?.commit;
      if (!commit) {
        return { started: false, reason: 'dry-run (pass commit=true to actually seed)' };
      }
      const userId = req.user?.id;
      setImmediate(() => {
        runJobByName('fetch-community-events', {
          manualTrigger: true,
          user: userId,
          sinceIsoOverride: '1970-01-01T00:00:00Z',
          budgetOverride: null,
        }).catch((err) => {
          cds.log('admin-service').error(`seedCommunityEvents cron failed: ${err.message ?? err}`);
        });
      });
      setImmediate(() => {
        auditEvent('kg.community-events.seed', {
          user: userId,
          committed: true,
        }).catch((err) => {
          cds.log('admin-service').warn(`seedCommunityEvents audit emit failed: ${err.message ?? err}`);
        });
      });
      return { started: true, reason: null };
    });

    // ─────────────────────────────────────────────────────────────────
    // #756: AdminService.JobControls actions.
    //
    // listJobs() — iterate the in-process JOB_REGISTRY and compute
    // nextRunIso via cron-parser. Failed parses log-and-skip (no 500
    // on a single malformed schedule).
    //
    // runJob(jobName) — validate length + registry membership BEFORE
    // any audit emission (so malformed payloads can't spam the audit
    // log). Then fire-and-forget the 'started' audit event + the
    // background runJobByName call. The runWithLock chassis (Task 1)
    // emits the completion audit event after the fn resolves or the
    // lock is held.
    //
    // Spec: docs/superpowers/specs/2026-06-29-756-admin-cron-trigger.md §4.5-4.8
    // ─────────────────────────────────────────────────────────────────
    this.on('listJobs', 'JobControls', async () => {
      const registry = _getJobRegistry();
      const now = new Date();
      const horizon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      // #1021: fetch stuck outbox targets in one pass — fail-open (empty
      // Map on any error) so a detection fault never masks legitimate rows.
      //
      // TEST-INJECTION HOOK: cds.test('serve') loads this file via
      // cds.utils._import (file:// URL on Windows) which bypasses Vitest's
      // ESM mock interceptor. globalThis.__TEST_loadStuckOutboxTargets and
      // globalThis.__TEST_isRowStale let unit tests inject
      // fakes without vi.mock. Production never sets these globals.
      const _loadStuck = globalThis.__TEST_loadStuckOutboxTargets ?? loadStuckOutboxTargets;
      const _isStale = globalThis.__TEST_isRowStale ?? isRowStale;

      let stuckByJob;
      try {
        stuckByJob = await _loadStuck();
      } catch (err) {
        LOG.warn(`listJobs: loadStuckOutboxTargets failed: ${err.message}`);
        stuckByJob = new Map();
      }

      return Array.from(registry.values()).map(job => {
        let nextRunsIso = [];
        let nextRunIso = null;
        try {
          nextRunsIso = enumerateFiringsWithinWindow(job.schedule, now, horizon, 50);
          // #750: fallback only when the 24h window is empty (monthly crons).
          // Explicit length check — NOT `??` — to make the intent unambiguous:
          // we only invoke nextRunIsoFrom() in the empty case, not always.
          nextRunIso = nextRunsIso.length > 0
            ? nextRunsIso[0]
            : nextRunIsoFrom(job.schedule, now);
        } catch (err) {
          LOG.warn(`listJobs: cron-parser failed on '${job.schedule}': ${err.message}`);
        }
        // #1021: wedged iff a processing outbox row exists for this job
        // AND the row's own timestamp has been surpassed by the next fire.
        const rowStartedAt = stuckByJob.get(job.jobName);
        const wedged = !!rowStartedAt && _isStale(job.schedule, rowStartedAt, now);
        return {
          jobName: job.jobName,
          schedule: job.schedule,
          ttlMs: job.ttlMs,
          description: job.description,
          nextRunIso,
          nextRunsIso,
          wedged,
        };
      });
    });

    // #1023: return currently-executing scheduled jobs so the Cron health
    // tile can distinguish RUNNING from a stale last-completed failure.
    // Reads PipelineLog rows written by srv/jobs/scheduler.js:runWithLock
    // (via srv/lib/pipeline-log.js:logPipelineStart) that haven't been
    // finalized yet. jobName lives inside metadata JSON, extracted here
    // rather than via HANA JSON_VALUE so the code paths stay identical
    // across SQLite (unit tests) and HANA (hybrid + prod).
    this.on('listRunningJobs', 'JobControls', async () => {
      const { PipelineLog } = cds.entities('com.sap.developers.ims');
      let rows;
      try {
        rows = await SELECT.from(PipelineLog)
          .columns('metadata', 'startedAt')
          .where({ pipelineType: 'SCHEDULED_JOB', status: 'RUNNING' });
      } catch (err) {
        LOG.warn(`listRunningJobs SELECT failed: ${err.message ?? err}`);
        return [];
      }
      const out = [];
      for (const row of rows || []) {
        let jobName = null;
        if (row.metadata) {
          try {
            const parsed = JSON.parse(row.metadata);
            if (parsed && typeof parsed.jobName === 'string') {
              jobName = parsed.jobName;
            }
          } catch (err) {
            // Malformed metadata JSON — skip this row, don't fail the whole read.
            LOG.warn(`listRunningJobs: unparseable metadata: ${err.message ?? err}`);
          }
        }
        if (jobName) {
          out.push({ jobName, startedAt: row.startedAt });
        }
      }
      return out;
    });

    this.on('runJob', 'JobControls', async (req) => {
      const { jobName } = req.data;
      // Validation FIRST — before any audit emission — to avoid log spam
      // from malformed payloads.
      if (typeof jobName !== 'string' || jobName.length === 0 || jobName.length > MAX_JOB_NAME_LEN) {
        return req.reject(400, `Invalid jobName (must be non-empty string <=${MAX_JOB_NAME_LEN} chars)`);
      }
      const registry = _getJobRegistry();
      if (!registry.has(jobName)) {
        return req.reject(400, `Unknown jobName: ${jobName}`);
      }
      const user = req.user?.id ?? 'unknown';
      const startedAt = new Date();

      // Audit "started" event (fire-and-forget).
      setImmediate(() => {
        emitJobAudit({ jobName, user, outcome: 'started', startedAt })
          .catch(err => LOG.warn(`runJob audit (started) failed: ${err.message}`));
      });

      // Fire the cron run in the background — handler returns immediately.
      // runJobByName invokes runWithLock which (Task 1) emits the completion
      // audit event after the fn resolves or the lock is held.
      setImmediate(() => {
        runJobByName(jobName, { manualTrigger: true, user })
          .catch(err => LOG.error(`runJob ${jobName} failed: ${err.message}`));
      });

      return {
        jobName,
        started: true,
        skipped: false,
        reason: null,
        startedAt,
      };
    });

    // #1021: forceUnwedge — DELETE the stuck cds.outbox.Messages row
    // for jobName. DELETE-only; operators click "Run now" separately if
    // they want the missed run to fire immediately.
    this.on('forceUnwedge', 'JobControls', async (req) => {
      const { jobName } = req.data;
      if (typeof jobName !== 'string' || jobName.length === 0 || jobName.length > MAX_JOB_NAME_LEN) {
        return req.reject(400, `Invalid jobName (must be non-empty string <=${MAX_JOB_NAME_LEN} chars)`);
      }
      const registry = _getJobRegistry();
      if (!registry.has(jobName)) {
        return req.reject(400, `Unknown jobName: ${jobName}`);
      }
      const user = req.user?.id ?? 'unknown';
      const startedAt = new Date();

      // Audit BEFORE the DELETE so an audit row always exists even if
      // the DELETE later fails. Fire-and-forget — audit failure never
      // fails the action.
      // TEST-INJECTION HOOK: globalThis.__TEST_emitJobAudit lets unit
      // tests verify audit calls without ESM spy limitations (same
      // pattern as __TEST_loadStuckOutboxTargets in listJobs).
      const _emitAudit = globalThis.__TEST_emitJobAudit ?? emitJobAudit;
      setImmediate(() => {
        _emitAudit({ jobName, user, outcome: 'unwedged', startedAt })
          .catch(err => LOG.warn(`forceUnwedge audit failed: ${err.message}`));
      });

      // TEST-INJECTION HOOK: globalThis.__TEST_deleteStuckOutboxRow lets
      // unit tests control the deletion result without real DB operations.
      const _deleteRow = globalThis.__TEST_deleteStuckOutboxRow ?? deleteStuckOutboxRow;
      const cleared = await _deleteRow(jobName);
      return {
        jobName,
        cleared,
        reason: cleared
          ? null
          : 'No stuck outbox row found (already clear, or CAP outbox not present)',
      };
    });

    // #1293: forceClose — flip an orphaned PipelineLog row stuck at
    // RUNNING for jobName to FAILED. Sibling to forceUnwedge, but a
    // DIFFERENT table: forceUnwedge deletes the cds.outbox.Messages row;
    // this closes the PipelineLog health-tile row that a process death
    // (deploy/crash) left orphaned when runWithLock's finally never ran.
    // No age gate — operator-initiated. Emits SecurityEvent audit BEFORE
    // the close so an audit row always exists even if the close fails.
    this.on('forceClose', 'JobControls', async (req) => {
      const { jobName } = req.data;
      if (typeof jobName !== 'string' || jobName.length === 0 || jobName.length > MAX_JOB_NAME_LEN) {
        return req.reject(400, `Invalid jobName (must be non-empty string <=${MAX_JOB_NAME_LEN} chars)`);
      }
      const registry = _getJobRegistry();
      if (!registry.has(jobName)) {
        return req.reject(400, `Unknown jobName: ${jobName}`);
      }
      const user = req.user?.id ?? 'unknown';
      const startedAt = new Date();

      // TEST-INJECTION HOOK: globalThis.__TEST_emitJobAudit mirrors the
      // forceUnwedge pattern for ESM-mock-free unit assertions.
      const _emitAudit = globalThis.__TEST_emitJobAudit ?? emitJobAudit;
      setImmediate(() => {
        _emitAudit({ jobName, user, outcome: 'force-closed', startedAt })
          .catch(err => LOG.warn(`forceClose audit failed: ${err.message}`));
      });

      // TEST-INJECTION HOOK: globalThis.__TEST_forceCloseRunningPipelineLog
      // lets unit tests control the close result without real DB operations.
      const _forceClose = globalThis.__TEST_forceCloseRunningPipelineLog ?? forceCloseRunningPipelineLog;
      const { closed } = await _forceClose(jobName);
      return {
        jobName,
        closed,
        reason: closed > 0
          ? null
          : 'No orphaned RUNNING PipelineLog row found (already closed, or job not currently logged as running)',
      };
    });

    // #2732: on-demand audit of missions/groups with INACTIVE or unresolvable
    // completion path slots. Authors use this to find and fix bad mappings.
    this.on('completionHealth', async () => {
      const db = await cds.connect.to('db');
      return findUnhealthyEntities(db);
    });

    // #2787: run the URL health scan on demand.
    // runWithLock returns { skipped: false, outcome: 'success'|'error', result, errorMessage }.
    // result = { ok: number, slow: number, broken: number, skipped: number } | { ok: false, error: string }
    // TEST-INJECTION HOOK: globalThis.__TEST_runJobByName lets unit tests stub
    // runJobByName without vi.mock (which cannot intercept CDS-runtime dynamic imports).
    this.on('runUrlHealthScan', async (req) => {
      const _runJobByName = globalThis.__TEST_runJobByName
        ?? (await import('./jobs/scheduler.js')).runJobByName;
      const r = await _runJobByName('url-health-check', { manualTrigger: true, user: req.user?.id });
      const broken = r?.result?.broken ?? 0;
      return {
        ok: r?.outcome === 'success' && r?.result?.ok !== false,
        broken,
        message: r?.skipped ? 'Scan already running — skipped' : `Scan complete: ${broken} broken.`,
      };
    });

    // Bound action on Tutorials. Resolves slug, audit-logs intent, dispatches
    // a slug-targeted rebuild via scheduleRebuild's 60s debounce. Shared body
    // lives in srv/lib/rebuild-action-handler.js so AuthorService can reuse it
    // (#617) with only the `source` string differing.
    this.on('rebuildContent', 'Tutorials', async (req) => {
      return handleRebuildAction(req, {
        source: 'admin-ui:tutorial-detail',
        selectOne: (id) => SELECT.one.from(Tutorials).columns('slug', 'title').where({ ID: id }),
        audit: auditEvent,
        schedule: scheduleRebuild,
      });
    });

    // ── Issue #3447: Real-time Content Publishing Monitor & Log ──────────────
    this.on('getPublishMonitorRuns', async (req) => {
      const { scope, channel, status, search, slug, limit } = req.data || {};
      return listPublishRunsForCaller({
        user: req.user,
        scope,
        channel,
        status,
        search,
        slug,
        limit,
      });
    });

    this.on('getPublishMonitorRunDetail', async (req) => {
      const { runId } = req.data || {};
      if (!runId || typeof runId !== 'string' || !runId.trim()) {
        return req.reject(400, 'runId is required');
      }
      const detail = await getPublishRunDetail({ runId, user: req.user });
      if (!detail) {
        return req.reject(404, `Publish run '${runId}' not found`);
      }
      return detail;
    });

    // ── promoteCommunityToMission — #917 ──
    // Drafts a Mission from a Louvain-detected KG community. Atomically
    // writes Missions + CompletionPaths + CompletionPathItems inside one
    // db.tx so a mid-flight failure never leaves an empty Mission behind.
    // Tutorials are ordered deterministically A→Z by title — no LLM-driven
    // "smart" curation. The curator finishes the draft in the Missions LR
    // (title/description/reorder/publish). SuperAdmin-gated via @requires
    // in admin-service.cds; the CDS gate is authoritative, no in-handler
    // recheck (matches the Missions.published pattern at line 1585).
    //
    // Audit uses the post-#769 canonical pattern: first arg is the ACTION
    // NAME ('kg.community.promoted'). The SecurityEvent event type is
    // hardcoded inside createAuditEmitter. Audit is best-effort — a blown
    // audit MUST NOT roll back a successful promotion (fail-open at the
    // helper level, see srv/lib/audit-event.js).
    this.on('promoteCommunityToMission', async (req) => {
      const { communityId, missionSlug, title } = req.data || {};
      if (communityId == null || !missionSlug || !title) {
        return req.reject(400, 'communityId, missionSlug, and title are required');
      }

      const { Missions, CompletionPaths, CompletionPathItems, Tutorials, KgCommunity } =
        cds.entities('com.sap.developers.ims');

      // 1. Load community's tutorial-typed members, then look up matching
      //    Tutorials rows sorted A→Z by title. Members whose slug no longer
      //    resolves in Tutorials are silently skipped (tutorial deleted
      //    between the nightly Louvain pass and this call).
      const members = await SELECT.from(KgCommunity)
        .columns('slug')
        .where({ communityId, vertexType: 'tutorial' });
      if (!members || members.length === 0) {
        return req.reject(404, `no tutorial members found for community ${communityId}`);
      }
      const memberSlugs = members.map((r) => r.slug).filter(Boolean);
      const tutorials = memberSlugs.length
        ? await SELECT.from(Tutorials)
            .columns('ID', 'title', 'slug')
            .where({ slug: { in: memberSlugs } })
            .orderBy('title asc')
        : [];
      if (tutorials.length === 0) {
        return req.reject(404, `community ${communityId} members not found in Tutorials`);
      }

      const lcSlug = String(missionSlug).toLowerCase();
      const missionId = randomUUID();
      const pathId = randomUUID();

      // Fingerprint keyed to the tutorial-typed member slug set — stable
      // across Louvain re-runs while the tutorial cluster contents are
      // stable. Louvain-emitted communityId gets recycled next pass, so
      // Missions.sourceKgCommunityId is retained for audit only; the
      // alreadyPromoted filter (#986) keys off the fingerprint via a
      // materialized LEFT JOIN. #985.
      //
      // Hash over the tutorials we actually resolved (post-slug lookup),
      // not the raw KgCommunity slug list — a promotion where some slugs
      // no longer resolve semantically "already promoted" the reachable
      // subset only. Downstream re-promotion should still be blocked
      // for the SAME reachable subset, hence hash the resolved list.
      const fingerprint = computeKgCommunityFingerprint(
        tutorials.map((t) => t.slug)
      );

      // 2. Atomic write — reuse the request's tx so all three INSERTs
      //    commit or roll back together with the outer request boundary.
      const tx = cds.tx(req);
      await tx.run(
        INSERT.into(Missions).entries({
          ID: missionId,
          slug: lcSlug,
          title,
          published: false,
          sourceKgCommunityId: communityId,
          sourceKgCommunityFingerprint: fingerprint,
        })
      );
      await tx.run(
        INSERT.into(CompletionPaths).entries({
          ID: pathId,
          mission_ID: missionId,
          name: 'Default',
          slug: `${lcSlug}-default`,
          pathOrder: 10,
        })
      );
      await tx.run(
        INSERT.into(CompletionPathItems).entries(
          tutorials.map((t, idx) => ({
            ID: randomUUID(),
            path_ID: pathId,
            tutorial_ID: t.ID,
            taskType: 'TUTORIAL',
            itemOrder: idx,
          }))
        )
      );

      // 3. Audit — fail-open. createAuditEmitter already swallows and warns
      //    on per-event throws, but wrap defensively in case the helper
      //    itself is unavailable (e.g. audit-log binding init raced).
      try {
        await auditEvent('kg.community.promoted', {
          user: req.user?.id,
          communityId,
          missionSlug: lcSlug,
          missionId,
          memberCount: tutorials.length,
        });
      } catch (err) {
        cds.log('admin-service').warn(
          `promoteCommunityToMission audit emit failed: ${err?.message ?? err}`
        );
      }

      // 4. Return the created Mission so FE can navigate to its OP.
      return await SELECT.one.from(Missions).where({ ID: missionId });
    });

    // ── copyMission — #2300 ──
    // Deep-copies a Mission into a new unpublished Mission: the mission row,
    // every CompletionPath + its CompletionPathItems, and the MissionTags /
    // MissionCategories link rows. Referenced Tutorials/Groups/Tags/Prizes are
    // linked (associations carried by *_ID), never duplicated. All writes run
    // in the request tx so a mid-flight failure leaves nothing behind. The
    // new slug is `<slug>-copy` (then `-copy-2`, `-3`… on collision against
    // the @assert.unique.slug constraint). published/legacyId/community
    // identity are intentionally NOT carried over. Returns the new Mission so
    // the Missions LR can navigate into edit mode.
    this.on('copyMission', async (req) => {
      const { ID } = req.data || {};
      if (!ID) return req.reject(400, 'ID is required');

      const { Missions, CompletionPaths, CompletionPathItems, MissionTags, MissionCategories } =
        cds.entities('com.sap.developers.ims');
      const tx = cds.tx(req);

      const src = await tx.run(SELECT.one.from(Missions).where({ ID }));
      if (!src) return req.reject(404, `Mission ${ID} not found`);

      // Append a suffix until the slug is free in `entity` (both Missions and
      // CompletionPaths carry a @assert.unique.slug → DB unique index). `base`
      // is lowercased here so the probe and the returned (inserted) slug are
      // both canonical — slugs are lowercase-canonical repo-wide.
      const uniqueSlug = async (entity, rawBase) => {
        const base = String(rawBase).toLowerCase();
        let candidate = base;
        for (let n = 2; ; n += 1) {
          // slug-canonical: pre-canonicalized
          const clash = await tx.run(SELECT.one.from(entity).columns('ID').where({ slug: candidate }));
          if (!clash) return candidate;
          candidate = `${base}-${n}`;
        }
      };

      // Base can be null on legacy/community-drafted missions; fall back to the
      // ID so we never write a null/empty slug.
      const baseSlug = (src.slug || ID).toLowerCase();
      const newSlug = await uniqueSlug(Missions, `${baseSlug}-copy`);

      const newId = randomUUID();
      await tx.run(INSERT.into(Missions).entries({
        ID: newId,
        slug: newSlug,
        title: `${src.title} (Copy)`,
        description: src.description,
        status: src.status,
        primaryTag: src.primaryTag,
        experienceTag: src.experienceTag,
        averageTimeToComplete: src.averageTimeToComplete,
        missionType: src.missionType,
        primaryTagRef_ID: src.primaryTagRef_ID,
        group_ID: src.group_ID,
        event_ID: src.event_ID,
        // Deliberately reset: copies start unpublished with no legacy/community identity.
        published: false,
        legacyId: null,
        communityMissionId: null,
        sourceKgCommunityId: null,
        sourceKgCommunityFingerprint: null,
      }));

      // Completion paths + their items. Path slug is rebased onto the new
      // mission slug (still globally unique via uniqueSlug) so copied paths
      // don't collide with the source's.
      const paths = await tx.run(SELECT.from(CompletionPaths).where({ mission_ID: ID }));
      for (const p of paths) {
        const newPathId = randomUUID();
        const pathSlug = p.slug ? await uniqueSlug(CompletionPaths, `${p.slug}-copy`) : null;
        await tx.run(INSERT.into(CompletionPaths).entries({
          ID: newPathId,
          mission_ID: newId,
          name: p.name,
          description: p.description,
          slug: pathSlug,
          pathOrder: p.pathOrder,
        }));
        const items = await tx.run(SELECT.from(CompletionPathItems).where({ path_ID: p.ID }));
        if (items.length) {
          await tx.run(INSERT.into(CompletionPathItems).entries(items.map((it) => ({
            ID: randomUUID(),
            path_ID: newPathId,
            taskLegacyId: it.taskLegacyId,
            taskType: it.taskType,
            tutorial_ID: it.tutorial_ID,
            group_ID: it.group_ID,
            checkpointTitle: it.checkpointTitle,
            prize_ID: it.prize_ID,
            itemOrder: it.itemOrder,
            altGroupKey: it.altGroupKey,
            altGroupLabel: it.altGroupLabel,
            altCondition: it.altCondition,
          }))));
        }
      }

      // Tag + category links.
      const tags = await tx.run(SELECT.from(MissionTags).where({ mission_ID: ID }));
      if (tags.length) {
        await tx.run(INSERT.into(MissionTags).entries(tags.map((t) => ({
          ID: randomUUID(), mission_ID: newId, tag_ID: t.tag_ID,
        }))));
      }
      const cats = await tx.run(SELECT.from(MissionCategories).where({ mission_ID: ID }));
      if (cats.length) {
        await tx.run(INSERT.into(MissionCategories).entries(cats.map((c) => ({
          ID: randomUUID(), mission_ID: newId, category_ID: c.category_ID, score: c.score,
        }))));
      }

      return await SELECT.one.from(Missions).where({ ID: newId });
    });

    // ── KgCommunities read decorators — #917 ──
    // topConceptSlugs: for each row, gather up to 3 concept-typed member
    // slugs from KgCommunity (same communityId). Computed at read time; no
    // extra column on the base view. Slugs are joined with ', ' and
    // truncated to 255 chars to match the projection's virtual type.
    // Sorted alphabetically so the LR presentation is stable across reads.
    this.after('READ', 'KgCommunities', async (rows) => {
      if (!rows) return;
      const list = Array.isArray(rows) ? rows : [rows];
      if (list.length === 0) return;
      const ids = list.map((r) => r.communityId).filter((v) => v != null);
      if (ids.length === 0) return;
      const { KgCommunity } = cds.entities('com.sap.developers.ims');
      const concepts = await SELECT.from(KgCommunity)
        .columns('communityId', 'slug')
        .where({ communityId: { in: ids }, vertexType: 'concept' });
      const byId = new Map();
      for (const c of concepts) {
        if (c.slug == null) continue;
        if (!byId.has(c.communityId)) byId.set(c.communityId, []);
        byId.get(c.communityId).push(c.slug);
      }
      for (const row of list) {
        const slugs = (byId.get(row.communityId) || []).slice().sort();
        const joined = slugs.slice(0, 3).join(', ');
        row.topConceptSlugs = joined.length > 255 ? joined.slice(0, 255) : joined;
      }
    });

    // ── KgCommunities coverage/orphan nudges — #1172 ──────────────────────
    // For each community row, compute (over TUTORIAL members only, against
    // PUBLISHED missions only): mission-coverage %, dominant covering mission,
    // orphan-tutorial count, and a coverageHigh flag (>= threshold). Populates
    // the virtual fields added in srv/admin-service.cds.
    //
    // Fail-quiet, in its OWN try/catch separate from topConceptSlugs above: any
    // throw → warn-log, fields left unset, Fiori renders no badge (never a
    // 500). Mirrors the #918 isolated-flag posture.
    //
    // Packet-safe: the covered-slug fetch chunks the .in() slug list at 500 to
    // stay under HANA's bound-param cap (memory: cqn-where-in-hana-packet-cap).
    // Spec: docs/superpowers/specs/2026-07-14-1172-kg-community-curator-nudges-design.md
    const COVERAGE_SLUG_CHUNK = 500;

    // Packet-safe chunked IN-query helper (memory: cqn-where-in-hana-packet-cap).
    // Splits any unbounded id list into COVERAGE_SLUG_CHUNK-sized slices to stay
    // under HANA's bound-param limit. SQLite unit tests would never catch an
    // unbounded .in() blowing the packet cap; use this helper for ALL three IN
    // queries in the coverage decorator.
    async function selectInChunks(entity, idColumn, ids, columns) {
      const out = [];
      for (let i = 0; i < ids.length; i += COVERAGE_SLUG_CHUNK) {
        const slice = ids.slice(i, i + COVERAGE_SLUG_CHUNK);
        // slice is always non-empty here because i < ids.length guarantees at least one element.
        out.push(...(await SELECT.from(entity).columns(...columns).where({ [idColumn]: { in: slice } })));
      }
      return out;
    }

    this.after('READ', 'KgCommunities', async (rows) => {
      if (!rows) return;
      const list = Array.isArray(rows) ? rows : [rows];
      if (list.length === 0) return;
      const ids = list.map((r) => r.communityId).filter((v) => v != null);
      if (ids.length === 0) return;
      try {
        const { KgCommunity, CompletionPathItems, CompletionPaths, Missions } = cds.entities('com.sap.developers.ims');

        // 1. Tutorial members per community (the denominator).
        const memberRows = await SELECT.from(KgCommunity)
          .columns('communityId', 'slug')
          .where({ communityId: { in: ids }, vertexType: 'tutorial' });
        const memberSlugsByCommunity = new Map();
        const allSlugs = new Set();
        for (const m of memberRows) {
          if (m.slug == null) continue;
          const s = String(m.slug).toLowerCase();
          if (!memberSlugsByCommunity.has(m.communityId)) memberSlugsByCommunity.set(m.communityId, []);
          memberSlugsByCommunity.get(m.communityId).push(s);
          allSlugs.add(s);
        }
        // Communities with zero tutorial members still need a result entry so
        // the helper can null their fields.
        for (const id of ids) if (!memberSlugsByCommunity.has(id)) memberSlugsByCommunity.set(id, []);

        // 2. Covered slug → published mission(s).
        // Two-step approach (chosen over path navigation for CI-Node-22 safety):
        //   (a) SELECT CompletionPathItems by tutorial slug → get tutorial.slug + path_ID
        //   (b) Resolve path IDs → CompletionPaths → mission_IDs → Missions (published=true)
        //       then join in Node to produce {slug, missionTitle, missionSlug} rows.
        // This avoids the path.mission.title cross-association projection which can
        // behave differently on Node 22 CI (see brief CQL path-navigation caveat).
        // ALL three IN-queries use selectInChunks — see COVERAGE_SLUG_CHUNK comment above.
        const coveredRows = [];
        const slugArr = [...allSlugs];
        for (let i = 0; i < slugArr.length; i += COVERAGE_SLUG_CHUNK) {
          const chunk = slugArr.slice(i, i + COVERAGE_SLUG_CHUNK);
          // chunk is always non-empty here: i < slugArr.length guarantees at least one element.

          // Step (a): get slug + path_ID for this chunk of tutorial slugs.
          const pathItemRows = await SELECT.from(CompletionPathItems)
            .columns('tutorial.slug as tutSlug', 'path_ID')
            .where({ 'tutorial.slug': { in: chunk } });

          if (!pathItemRows.length) continue;
          const pathIds = [...new Set(pathItemRows.map((r) => r.path_ID).filter(Boolean))];
          if (!pathIds.length) continue;

          // Step (b): resolve path_IDs → CompletionPaths → mission_ID.
          // Chunked: pathIds can exceed COVERAGE_SLUG_CHUNK when many slugs map to many paths.
          const pathRows = await selectInChunks(CompletionPaths, 'ID', pathIds, ['ID', 'mission_ID']);
          const missionIds = [...new Set(pathRows.map((r) => r.mission_ID).filter(Boolean))];
          if (!missionIds.length) continue;

          // Step (c): fetch published missions only.
          // Chunked: missionIds can exceed COVERAGE_SLUG_CHUNK when many paths map to many missions.
          const missionRows = await selectInChunks(Missions, 'ID', missionIds, ['ID', 'title', 'slug', 'published']);

          // Step (d): join in Node — filter to published-only here (published was fetched
          // as a column so we can filter post-chunk-accumulation rather than duplicating
          // WHERE logic across slices).
          const missionById = new Map(missionRows.filter((m) => m.published === true).map((m) => [m.ID, m]));
          const pathToMission = new Map(
            pathRows
              .map((p) => {
                const m = missionById.get(p.mission_ID);
                return m ? [p.ID, { missionTitle: m.title, missionSlug: m.slug }] : null;
              })
              .filter(Boolean),
          );
          for (const item of pathItemRows) {
            if (!item.tutSlug || !item.path_ID) continue;
            const m = pathToMission.get(item.path_ID);
            if (m) coveredRows.push({ slug: item.tutSlug, missionTitle: m.missionTitle, missionSlug: m.missionSlug });
          }
        }

        // 3. Compute + assign.
        const threshold = resolveThreshold(process.env);
        const result = computeCoverage({ memberSlugsByCommunity, coveredRows, threshold });
        for (const row of list) {
          const r = result.get(row.communityId);
          if (!r) continue;
          row.missionCoveragePct = r.missionCoveragePct;
          row.dominantMissionTitle = r.dominantMissionTitle;
          row.dominantMissionSlug = r.dominantMissionSlug;
          row.orphanTutorialCount = r.orphanTutorialCount;
          row.coverageHigh = r.coverageHigh;
        }
      } catch (err) {
        cds.log('kg-community-coverage').warn(
          `admin-service: coverage nudge computation failed on KgCommunities; leaving fields unset (${err?.message ?? err})`,
        );
      }
    });

    // alreadyPromoted is materialized by KgCommunitySummaryV's LEFT JOIN
    // Missions on communityFingerprint (#986). No after('READ') decorator
    // needed — the LR filter (SPV #default) evaluates against a real
    // column at the DB layer, and the previous Node-side compute has been
    // dropped. See db/knowledge-graph-communities.cds and issue #985/#986.

    // ── TopicClustersAdmin read decorator — Task 11 (#topics-discovery) ──
    // Populate the virtual effectiveLabel column: prefer curatedLabel, fall
    // back to label. Mirrors the KgCommunities topConceptSlugs pattern above.
    this.after('READ', 'TopicClustersAdmin', (rows) => {
      if (!rows) return;
      const list = Array.isArray(rows) ? rows : [rows];
      for (const r of list) r.effectiveLabel = r.curatedLabel || r.label;
    });

    // ── overrideTopicLabel — Task 11 (#topics-discovery) ──
    // Sets curatedLabel on the underlying TopicClusters row. The nightly job
    // carries curatedLabel forward via overridesBySlug, so the override
    // survives TRUNCATE+INSERT cycles.
    this.on('overrideTopicLabel', async (req) => {
      const { slug, label } = req.data;
      const { TopicClusters } = cds.entities('com.sap.developers.ims');
      // Slugs are minted lowercase (topic-cluster-reconcile slugify); canonicalize
      // the action input so a mixed-case slug still matches the stored row.
      const lcSlug = (slug || '').toLowerCase();
      await UPDATE(TopicClusters).set({ curatedLabel: label }).where({ slug: lcSlug });
      return true;
    });

    // ── setTopicClusterHidden — Task 11 (#topics-discovery) ──
    // Toggles the hidden flag on the underlying TopicClusters row. The nightly
    // job carries hidden forward via overridesBySlug across TRUNCATE cycles.
    this.on('setTopicClusterHidden', async (req) => {
      const { slug, hidden } = req.data;
      const { TopicClusters } = cds.entities('com.sap.developers.ims');
      // Slugs are minted lowercase; canonicalize the action input to match.
      const lcSlug = (slug || '').toLowerCase();
      await UPDATE(TopicClusters).set({ hidden }).where({ slug: lcSlug });
      return true;
    });

    // ── clearKhorosLink — admin on-behalf-of variant (issue #566) ──
    // Bound action on Users. Nulls the 4 Khoros columns, evicts the
    // in-process cache, and emits an INFO log for operational debugging.
    // @cap-js/audit-logging captures the UPDATE automatically via the
    // @PersonalData annotations on Users — no manual audit-row write needed.
    this.on('clearKhorosLink', 'Users', async (req) => {
      const userId = req.params?.[0]?.ID;
      if (!userId) return req.reject(400, 'userId required');
      const dbUser = await SELECT.one.from(Users).where({ ID: userId });
      if (!dbUser) return req.reject(404, 'User not found');
      const prevKhorosId = dbUser.khorosId;
      await UPDATE(Users)
        .set({ khorosId: null, khorosLogin: null, khorosAvatarUrl: null, khorosLinkedAt: null })
        .where({ ID: userId });
      if (prevKhorosId) await khorosCache.evict(prevKhorosId);
      cds.log('khoros').info('admin cleared khoros link', {
        adminEmail: req.user?.id, targetUserId: userId, prevKhorosId
      });
      return { status: 'ok' };
    });

    // (#763) Persona-tag validator — rejects unknown tags at save time on
    // both HomepageShelves and the new ForYou candidate pool.
    // Draft lifecycle: NEW/PATCH fire on entity.drafts; SAVE fires on drafts at activation.
    // Direct REST: CREATE/UPDATE fire on the active entity.
    const { HomepageShelves, HomepageForYouCandidatesAdmin } = this.entities;
    const shelfEvents = ['CREATE', 'UPDATE', 'NEW', 'PATCH', 'SAVE'];
    this.before(shelfEvents, HomepageShelves, checkPersonaTagsHandler);
    this.before(shelfEvents, HomepageShelves.drafts, checkPersonaTagsHandler);
    this.before(shelfEvents, HomepageForYouCandidatesAdmin, checkPersonaTagsHandler);
    this.before(shelfEvents, HomepageForYouCandidatesAdmin.drafts, checkPersonaTagsHandler);

    // ── (#1032) Featured missions carousel admin handlers ──
    // recomputeFeaturedTopics — SuperAdmin manual trigger to force a fresh
    // snapshot materialisation without waiting for the nightly job.
    this.on('recomputeFeaturedTopics', async (req) => {
      // Join the request's own DB transaction (cds.tx(req)) instead of opening
      // a new root tx with cds.tx(async tx => ...). On single-connection
      // in-memory SQLite a second root tx deadlocks against the identity-pin
      // before('*') hook's request-tx read (#2552).
      const { count, computedAt } = await recomputeSnapshot(cds.tx(req));
      resetFtCache();
      return { count, computedAt };
    });

    // (#1031) recomputeHomepageVideoRotation — SuperAdmin manual trigger.
    // Same code path as the 4h cron; used for the DEV cutover to populate
    // HomepageVideoRotation immediately without waiting for the next tick.
    this.on('recomputeHomepageVideoRotation', async () => {
      return runReshuffleVideoRotation();
    });

    // After-SAVE on the draft-active flow: recompute the snapshot inline
    // (≤8 rows, fast) so admins see the updated carousel immediately, then
    // fire a debounced rebuild so hugo/data/featured_topics.json refreshes.
    this.after(['CREATE', 'UPDATE', 'DELETE'], 'FeaturedTopics', async (_data, req) => {
      try {
        await recomputeSnapshot(cds.tx(req));
        resetFtCache();
      } catch (err) {
        cds.log('admin-featured').warn('inline recompute failed after write:', err.message);
      }
      try {
        await scheduleRebuild('admin-featured-topics-write', { mode: 'catalog-only' });
      } catch (err) {
        cds.log('admin-featured').warn('rebuild dispatch failed:', err.message);
      }
    });

    // #1106 Phase 3 (WS2) — admin curation MCP tools. Each handler delegates
    // to an existing action/entry point; per-action @requires in
    // srv/admin-service-mcp.cds is authoritative for auth.
    this.on('merge_concepts', mcpAdmin.handleMergeConcepts);
    this.on('promote_community_to_mission', mcpAdmin.handlePromoteCommunity);
    this.on('trigger_rebuild', mcpAdmin.handleTriggerRebuild);
    this.on('publish_content', mcpAdmin.handlePublishContent);

    // #3393 — First-class Agent Mass-Curation via AdminService (MCP + CLI)
    const curationCtx = { auditEvent, scheduleRebuild };
    this.on('curate_homepage_shelves', function (req) {
      return adminCuration.handleCurateHomepageShelves.call(this, req, curationCtx);
    });
    this.on('curate_for_you_candidates', function (req) {
      return adminCuration.handleCurateForYouCandidates.call(this, req, curationCtx);
    });
    this.on('curate_missions_and_groups', function (req) {
      return adminCuration.handleCurateMissionsAndGroups.call(this, req, curationCtx);
    });
    this.on('curate_concepts', function (req) {
      return adminCuration.handleCurateConcepts.call(this, req, curationCtx);
    });
    this.on('list_homepage_shelves', adminCuration.handleListHomepageShelves);
    this.on('list_for_you_candidates', adminCuration.handleListForYouCandidates);
    this.on('get_mission_or_group_detail', adminCuration.handleGetMissionOrGroupDetail);

    // #3474 — WYSIWYG Homepage & Content Shelves Editor RPC handlers
    registerHomepageLayoutHandlers(this, curationCtx);

    // ── Freshness detector actions (task-7) ──────────────────────────────────
    // checkFreshness: per-tutorial trigger — runs detection+persist INLINE (v1).
    // Returns {status:'DONE'|'FAILED', reportId}. Never throws a 500.
    // NON-DESTRUCTIVE on fault: when detectFreshness signals ok:false (AI Core
    // down, parse/grounding throw) we do NOT persist — the prior report + author
    // dispositions are left intact, and we report FAILED without writing any row.
    this.on('checkFreshness', 'Tutorials', async (req) => {
      const tutorialId = req.params?.[0]?.ID;
      if (!tutorialId) return req.reject(400, 'tutorialId required');
      const { detectFreshness } = await import('./lib/freshness-detector.js');
      const { persistReport } = await import('./lib/freshness-persist.js');
      const db = await cds.connect.to('db');
      try {
        const r = await detectFreshness({ db, tutorialId });
        // Real fault: do NOT call persistReport, do NOT write any report row,
        // leave the prior report + dispositions untouched.
        if (!r.ok) return { status: 'FAILED', reportId: null };
        const { reportId } = await persistReport({
          db, tutorialId, model: r.model, costCents: r.costCents, findings: r.findings,
        });
        return { status: 'DONE', reportId };
      } catch (err) {
        // Top-level guard so the action never 500s. The fault is normally
        // signaled by ok:false above; this only catches truly unexpected throws.
        cds.log('freshness').error('checkFreshness failed', err);
        return { status: 'FAILED', reportId: null };
      }
    });

    // setDisposition: per-finding disposition setter — validates enum, updates
    // the row with dispositionBy = req.user?.id, returns {status:'ok'}.
    this.on('setDisposition', 'FreshnessFinding', async (req) => {
      const id = req.params?.[0]?.ID;
      if (!id) return req.reject(400, 'finding id required');
      const { disposition, note } = req.data;
      if (!['OPEN', 'ACCEPTED', 'DISMISSED', 'FIXED'].includes(disposition)) {
        return req.reject(400, 'invalid disposition');
      }
      const { FreshnessFinding } = cds.entities('com.sap.developers.ims');
      await UPDATE(FreshnessFinding).set({
        disposition,
        dispositionNote: note || null,
        dispositionBy: req.user?.id || 'unknown',
        dispositionAt: new Date().toISOString(),
      }).where({ ID: id });
      return { status: 'ok' };
    });

    // --- revokeAdminGrant: kill a user's headless-admin grant (#2574) ---
    this.on('revokeAdminGrant', async (req) => {
      const n = await revokeAdminGrantRow(req.data.user_ID);
      return { revoked: Number(n) || 0 };
    });

    await super.init();

    // Allow standalone read access to ChangeView (plugin sets Readable:false by default)
    const changeView = this.model.definitions['AdminService.ChangeView'];
    if (changeView) changeView['@Capabilities.ReadRestrictions.Readable'] = true;
  }

  async _collectClassifyTargets(kind, ids) {
    const out = [];
    const kinds = kind === 'all' ? ['mission', 'group', 'tutorial'] : [kind];
    // Use the entity refs from the persisted model, not the bare projection
    // names ('Missions'/'Groups'/'Tutorials'). Under `cds.test('serve','--in-memory')`
    // the AdminService projections are compiled as views, but the awaited
    // SELECT ultimately dispatches through `cds.db`, whose model only carries
    // the fully-qualified persisted names. Passing the bare projection name
    // there yields `SELECT ID FROM Missions` → SQLite "no such table" on some
    // Node versions where the resolver doesn't fall back to the projection.
    // Grabbing the entity references from `cds.entities(NS)` sidesteps this.
    const { Missions, Groups, Tutorials } = cds.entities('com.sap.developers.ims');
    const entityRef = { mission: Missions, group: Groups, tutorial: Tutorials };
    for (const k of kinds) {
      const entity = entityRef[k];
      const where = (Array.isArray(ids) && ids.length > 0) ? { ID: { in: ids } } : {};
      const rows = await SELECT.from(entity).columns('ID').where(where);
      for (const r of rows) out.push({ kind: k, id: r.ID });
    }
    return out;
  }

  async _executeAnonymization(user, opts = {}) {
    const db = await cds.connect.to('db');
    const { PrivacyProtectionActions } = cds.entities('com.sap.developers.ims');
    const { dsrRequestNumber } = opts;
    // Identify the auditor for the audit row. Falls back to the audit-log
    // pseudo-user when no human session is present (scripts / tests).
    const auditor = cds.context?.user?.id || 'system';

    // 1. DSR-only: open the action row (idempotent — guard if it already exists).
    if (dsrRequestNumber) {
      const existing = await SELECT.one.from(PrivacyProtectionActions).where({
        userUuid: user.uuid, actionType: 'ANONYMIZE'
      });
      if (!existing) {
        await INSERT.into(PrivacyProtectionActions).entries({
          userUuid: user.uuid,
          actionType: 'ANONYMIZE',
          requestedAt: new Date().toISOString(),
          status: 'PROCESSING',
          dsrRequestNumber,  // PR #554: was silently dropped before schema extension
          createdBy: auditor,
          legacyId: await getNextLegacyId('PrivacyProtectionActions', db)
        });
      }
    }

    // 2. Cascade — handles ALL @PersonalData entities by annotation.
    // Dynamic import keeps this dependency lazy: the cascade module
    // only loads when an anonymization is actually triggered, and the
    // pattern matches the project's other ad-hoc-handler imports
    // (chat-orchestrator.js, content-store.js, etc.).
    const { executeAnonymizationCascade } = await import('./lib/anonymization-cascade.js');
    await executeAnonymizationCascade(user, db);

    // 3. DSR-only: close the action row.
    if (dsrRequestNumber) {
      await UPDATE(PrivacyProtectionActions)
        .where({ userUuid: user.uuid, actionType: 'ANONYMIZE', status: 'PROCESSING' })
        .set({ status: 'COMPLETED', completedAt: new Date().toISOString() });
    }

    // 4. Audit log (always — both action handlers want this).
    const audit = await cds.connect.to('audit-log');
    await audit.log('SecurityEvent', {
      data: { action: 'AnonymizeUser', sapId: user.sapId, dsrRequestNumber: dsrRequestNumber ?? null }
    });
  }
}

function csvEscape(value) {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}
