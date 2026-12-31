import cds from '@sap/cds';
import { createRequire } from 'node:module';
import { ensurePrincipalUser } from './lib/principal-registry.js';
import { resolveActingPrincipal } from './lib/acting-principal.js';
import { calculateTutorialProgress, parseOptionalSteps } from './lib/status-calculator.js';
import { getNextLegacyId } from './lib/legacy-id.js';
import { hashIp } from './lib/feedback-salt.js';
import { getMyCompletedTutorials, getMyInProgressTutorials } from './lib/user-progress.js';
import { PROFILE_VOCAB } from './lib/branch/profile-fields.js';
import { resolveUserSapId, provisionDbUser, resolveUser, resolveDbUserScoped, getOrProvisionDbUser } from './lib/resolve-db-user.js';
import { resolveUser as khorosResolveUser } from './lib/khoros-client.js';
import * as khorosCache from './lib/khoros-cache.js';
import { recordFeedbackReplyOptIn } from './lib/feedback-reply.js';
import { checkRateLimit } from './lib/per-user-rate-limit.js';
import * as metrics from './lib/metrics.js';
import * as mcpDev from './lib/mcp-developer-tools.js';
import { maybeAutoSendCompletion } from './lib/ngds-autosend.js';
import { stampSubmissionId } from './lib/task-record-submission-id.js';
import { rollUpParentsForCompletion } from './lib/completion-rollup.js';
import { renderMarkdown } from './lib/markdown.js';
import { buildTaskMap, effectiveLegacyId, expandGroupTutorials, buildPathItems, buildPathSegments, fetchGroupTitles, groupChildLegacyIds, buildRecordMap } from './lib/path-item-task-resolver.js';
import { annotateUnlocked } from './lib/app-space-segments.js';
import { isFlagEnabled } from './lib/feature-flags/db-flags.js';
import { checkRateLimit as checkSharedRateLimit } from './lib/rate-limit/shared-limiter.js';
import { reserveOptimizeQuota } from './lib/prompt-optimizer/quota.js';
import { OPTIMIZE_RATE_LIMIT_PER_HOUR } from './lib/prompt-optimizer/constants.js';
import { runOptimizePipeline } from './lib/prompt-optimizer/pipeline.js';
import { handleRequestAccountMerge, handleConfirmAccountMerge } from './lib/account-merge-request.js';
import {
  getMemoryRuntimeConfig,
  getDeveloperMemoryProfile,
  saveUserMemorySettings,
  clearAllMemoriesForUser,
  buildMemoriesExport,
} from './lib/memory/memory-store.js';
import {
  reconcileCreateMemory,
  reconcileUpdateMemory,
  deleteDeveloperMemoryRecord,
  undoDeveloperMemoryChange,
} from './lib/memory/memory-reconciler.js';
import { getAbapWorkspaceConfig } from './lib/abap-workspace-config.js';
import {
  getWorkspaceStats as getAbapWorkspaceStats,
  getWorkspace as getAbapWorkspace,
  saveWorkspace as saveAbapWorkspace,
  keepAliveWorkspace as keepAliveAbapWorkspace,
  resetWorkspace as resetAbapWorkspace,
} from './lib/abap-workspace-store.js';

// Per-user rate limit for resetTutorialProgress — same window as the
// IP-based feedback limiter below (5/hr) but keyed by sapId via a shared
// sliding-window helper (matches the in-memory Map shape used by
// /api/codecheck and /api/validate-answer; lifted into a shared module
// for reuse). Bucket key prefixed `reset:` so the quota is independent.
const RESET_LIMIT_PER_HOUR = 5;
const RESET_WINDOW_MS = 60 * 60 * 1000;

const RATE_LIMIT = new Map();
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;
const RATE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - RATE_WINDOW_MS;
  for (const [k, v] of RATE_LIMIT) if (v.windowStart < cutoff) RATE_LIMIT.delete(k);
}, RATE_SWEEP_INTERVAL_MS).unref();

function rateLimitExceeded(hashedIp) {
  const now = Date.now();
  const cur = RATE_LIMIT.get(hashedIp);
  if (!cur || now - cur.windowStart > RATE_WINDOW_MS) {
    RATE_LIMIT.set(hashedIp, { count: 1, windowStart: now });
    return false;
  }
  cur.count += 1;
  return cur.count > RATE_MAX;
}

function isInt0to10(v) { return v == null || (Number.isInteger(v) && v >= 0 && v <= 10); }

// #893: feedback.comment is stored and later rendered in the admin Feedback
// Fiori app. Any HTML tag in the stored value is a stored-XSS pivot if a
// renderer ever treats the column as HTML (Fiori Elements can be coaxed
// into it via custom column formatters). Feedback is plain text by product
// intent, so we strip HTML *entirely* server-side — no allowlist, no
// reliance on the admin UI's default escaping.
//
// The stripping is pragmatic, not a full HTML parser:
//   1. Remove tag pairs plus contents for the always-dangerous elements
//      (<script>, <style>, <iframe>, <object>, <embed>, <svg>, <math>) —
//      defends even if the browser tries to render before our regex sees it.
//   2. Strip every remaining tag (<...>) so no HTML at all reaches storage.
//   3. Encode residual angle brackets that never formed a tag (e.g. "a < b")
//      so an attacker can't round-trip a partial tag past the strip pass.
//   4. Cap at 2000 chars.
const _require = createRequire(import.meta.url);
let _nativeCommentSanitizerCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeCommentSanitizerLoader = () => _require('@sap-tutorials/cap-native');

function getNativeCommentSanitizer() {
  if (process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true') return null;
  if (_nativeCommentSanitizerCache !== undefined) return _nativeCommentSanitizerCache;
  try {
    const mod = _nativeCommentSanitizerLoader();
    _nativeCommentSanitizerCache = mod && typeof mod.stripHtmlToText === 'function' ? mod : null;
  } catch {
    _nativeCommentSanitizerCache = null;
  }
  return _nativeCommentSanitizerCache;
}

export function _setNativeCommentSanitizerLoaderForTest(loader = null) {
  _nativeCommentSanitizerCache = undefined;
  _nativeCommentSanitizerLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeCommentSanitizerActiveForTest() {
  return getNativeCommentSanitizer() !== null;
}

const DANGEROUS_TAGS_RE = /<(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const ANY_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;

export function sanitizeComment(s) {
  if (!s) return null;
  const raw = String(s);
  // Plain text without any angle brackets cannot contain HTML tags; skip the HTML5
  // parser so control-free whitespace (including \r, \n, \t) is preserved verbatim.
  if (!raw.includes('<') && !raw.includes('>')) {
    return raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').slice(0, 2000);
  }
  const native = getNativeCommentSanitizer();
  if (native) {
    try {
      const stripped = native.stripHtmlToText(raw);
      if (typeof stripped === 'string') {
        return stripped
          .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .slice(0, 2000);
      }
    } catch {
      // Fall back seamlessly to regex comment sanitizer
    }
  }
  let out = raw;
  out = out.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  out = out.replace(DANGEROUS_TAGS_RE, '');
  out = out.replace(ANY_TAG_RE, '');
  out = out.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return out.slice(0, 2000);
}

export default class DeveloperService extends cds.ApplicationService {

  async init() {
    this.on('registerIdentity', async req => {
      const result = await ensurePrincipalUser(req.user);
      return { ownerId: result.owner.ID, principalId: result.binding.ID };
    });
    this.on('registerFreshIdentity', async req => {
      if (process.env.PROVIDER_PRINCIPAL_MODE !== 'capture' && process.env.PROVIDER_PRINCIPAL_MODE !== 'strict') return req.reject(409, 'Identity registration is not enabled.');
      if (req.data.acknowledgeNewAccount !== true) return req.reject(400, 'Acknowledge registration of a new account.');
      const result = await ensurePrincipalUser(req.user, { explicitRegistration: true });
      return { ownerId: result.owner.ID };
    });
    const db = await cds.connect.to('db');
    const { Tutorials: dbTutorials, Steps: dbSteps, TaskRecords: dbTaskRecords,
            Users: dbUsers, Events: dbEvents, Missions: dbMissions,
            CompletionPaths: dbPaths, CompletionPathItems: dbPathItems,
            Checkpoints: dbCheckpoints, Petoberfests: dbPetoberfests,
            GroupPathItems: dbGroupPathItems, Groups: dbGroups,
            UserLearningPreferences } = cds.entities('com.sap.developers.ims');

    // Auto-assign legacyId on TaskRecord creation
    this.before('CREATE', 'TaskRecords', async (req) => {
      if (!req.data.legacyId) {
        req.data.legacyId = await getNextLegacyId('TaskRecords', db);
      }
    });

    // --- Shared write logic (#1105 C1) ---
    //
    // doCompleteStep / doResetTutorialProgress accept an EXPLICIT sapId so both
    // the browser path (resolves from req.user JWT) and the internal srv-mcp
    // path (actingSapId forwarded as a trusted param) share the same body.
    //
    // tokenSource is passed through to the TutorialProgressReset audit event so
    // admins can distinguish browser-driven ('jwt'/'pat') from MCP-driven ('mcp')
    // resets. null = browser/basic-auth with no tokenSource.

    /**
     * @param {string} sapId - Developer's SAP ID (user_uuid from JWT or actingSapId from MCP).
     * @param {string} slug  - Tutorial slug (will be lowercased internally).
     * @param {number} stepNumber - Step order (1-based).
     * @param {object} req   - CAP request (for req.reject).
     * @param {string|null} tokenSource - 'mcp' | 'jwt' | 'pat' | null.
     */
    const doCompleteStep = async (sapId, slug, stepNumber, req, tokenSource) => {
      const slugLower = String(slug || '').toLowerCase();

      // Case-insensitive lookup (issue #2714): legacy Tutorials rows can carry a
      // mixed-case slug (source filename ships uppercase, e.g. "...-RAP-App").
      // The URL + this request are lowercase, so an exact where({ slug }) misses
      // the stored mixed-case row on HANA (and SQLite's binary '='). LOWER() on
      // the column matches the publish/serveHandler read path (PR #130).
      const tutorial = await SELECT.one.from(dbTutorials).where`LOWER(slug) = ${slugLower}`;
      if (!tutorial) return req.reject(404, `Tutorial not found: ${slugLower}`);
      if ((tutorial.visibility ?? tutorial.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease') && !req.user?.is?.('InternalWrite')) {
        return req.reject(404, `Tutorial not found: ${slugLower}`);
      }

      let step = await SELECT.one.from(dbSteps).where({
        tutorial_ID: tutorial.ID, stepOrder: stepNumber
      });

      if (!step) {
        const stepId = cds.utils.uuid();
        const legacyId = await getNextLegacyId('Steps', db);
        await INSERT.into(dbSteps).entries({
          ID: stepId,
          tutorial_ID: tutorial.ID,
          stepOrder: stepNumber,
          title: `Step ${stepNumber}`,
          status: 'ACTIVE',
          legacyId
        });
        step = await SELECT.one.from(dbSteps, stepId);
      }

      if (!step.legacyId) {
        const legacyId = await getNextLegacyId('Steps', db);
        await UPDATE(dbSteps, step.ID).set({ legacyId });
        step.legacyId = legacyId;
      }

      if (!sapId) return req.reject(401, 'Unauthenticated');
      // #2730: resolve via tiered resolver (provisionDbUser for token users,
      // sapId-only mint for token-less MCP *For path). Replaces the direct
      // sapId SELECT + hand-rolled mint that broke null-sapId IAS/social/GitHub logins.
      const dbUser = await getOrProvisionDbUser(req, { sapId, ignoreRequestToken: tokenSource === 'mcp' }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');

      // Check if step already completed (ignore SUPERSEDED rows from prior attempts)
      const existing = await SELECT.one.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskLegacyId: step.legacyId,
        taskType: 'STEP',
        status: { '!=': 'SUPERSEDED' },
      });

      if (!existing) {
        // Look up the user's current tutorial-level attempt number; default 1
        // when no live TUTORIAL row exists yet (first-time user, first step ever).
        // SELECT.one returns null (not {attemptNumber: 1}) when no row matches —
        // must default with `?? 1` to handle that case.
        const tutorialRow = await SELECT.one
          .from(dbTaskRecords)
          .columns('attemptNumber')
          .where({
            user_ID: dbUser.ID,
            taskLegacyId: tutorial.legacyId,
            taskType: 'TUTORIAL',
            status: { '!=': 'SUPERSEDED' },
          });
        const attemptNumber = tutorialRow?.attemptNumber ?? 1;

        const now = new Date().toISOString();
        await INSERT.into(dbTaskRecords).entries(stampSubmissionId({
          user_ID: dbUser.ID,
          taskLegacyId: step.legacyId,
          taskType: 'STEP',
          status: 'COMPLETED',
          progress: 100,
          completionDate: now,
          titleSnapshot: step.title,
          legacyId: await getNextLegacyId('TaskRecords', db),
          attemptNumber,
        }));

        // Recalculate tutorial progress
        await this._updateTutorialProgress(dbUser, tutorial, db);
      }

      // Return updated progress
      return this._getProgressForTutorial(dbUser, tutorial, db);
    };

    /**
     * @param {string} sapId - Developer's SAP ID (user_uuid from JWT or actingSapId from MCP).
     * @param {string} slug  - Tutorial slug.
     * @param {object} req   - CAP request (for req.reject).
     * @param {string|null} tokenSource - 'mcp' | 'jwt' | 'pat' | null.
     */
    const doResetTutorialProgress = async (sapId, slug, req, tokenSource) => {
      if (!sapId) return req.reject(401, 'Unauthenticated');

      // Rate-limit BEFORE any DB work — protects against griefing and
      // accidental client loops (e.g. an over-eager retry from the UI).
      // 5 resets per hour is generous for legitimate re-completion flows.
      if (!checkRateLimit(`reset:${sapId}`, RESET_LIMIT_PER_HOUR, RESET_WINDOW_MS)) {
        return req.reject(429, 'You have reset too many tutorials recently — please wait a few minutes.');
      }

      // 1. Resolve slug → tutorial (case-insensitive, issue #2714 — see completeStep)
      const tutorial = await SELECT.one.from(dbTutorials).where`LOWER(slug) = ${slug.toLowerCase()}`;
      if (!tutorial) return req.reject(404, `Tutorial not found: ${slug}`);
      if ((tutorial.visibility ?? tutorial.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease') && !req.user?.is?.('InternalWrite')) {
        return req.reject(404, `Tutorial not found: ${slug}`);
      }

      // 2. Resolve user (sapId → dbUser). #2730: tiered resolver so null-sapId
      // IAS/social/GitHub logins are found via (iss,sub) identity link.
      // Preserves no-op-on-miss: if the user has no record at all, return the
      // "fresh start" shape rather than 401 (consistent with pre-fix behavior).
      const dbUser = await getOrProvisionDbUser(req, { sapId, ignoreRequestToken: tokenSource === 'mcp' }, ['ID']);
      if (!dbUser) {
        return { newAttemptNumber: 1, previousAttemptCompletedAt: null, supersededRecordCount: 0 };
      }

      // 3. Find live (non-SUPERSEDED) rows for this tutorial's steps + tutorial-level
      const steps = await SELECT.from(dbSteps).where({ tutorial_ID: tutorial.ID });
      const taskLegacyIds = [...steps.map(s => s.legacyId), tutorial.legacyId];

      const liveRows = await SELECT.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskLegacyId: { in: taskLegacyIds },
        status: { '!=': 'SUPERSEDED' },
      });

      if (liveRows.length === 0) {
        return { newAttemptNumber: 1, previousAttemptCompletedAt: null, supersededRecordCount: 0 };
      }

      // Capture the prior tutorial-level completion date BEFORE we update.
      // null when the tutorial was never completed (partial reset) — already
      // the correct nullable shape for the return type.
      const priorTutorialRow = liveRows.find(
        r => r.taskType === 'TUTORIAL' && r.status === 'COMPLETED'
      );
      const previousAttemptCompletedAt = priorTutorialRow?.completionDate ?? null;

      // A reset is valid whenever liveRows.length > 0 (checked above). The prior
      // 409 guard (issue #2446 fix) required a COMPLETED tutorial-level row, but
      // that was overly conservative: the handler already supersedes ALL live STEP
      // + TUTORIAL rows (step 6) and calls rollUpParentsForCompletion(allowDowngrade)
      // (step 8), so the inconsistent-rollup symptom of #2446 cannot arise. Gate
      // relaxed in #3120; the replacement regression test checks the rollup
      // downgrade path directly.

      // 4. Determine next attempt number
      const maxAttempt = Math.max(...liveRows.map(r => r.attemptNumber ?? 1));

      // 5. Pre-allocate legacyId for the new row (fail-fast on sequence issues)
      const newLegacyId = await getNextLegacyId('TaskRecords', db);

      // 6. Supersede current rows in one UPDATE
      await UPDATE(dbTaskRecords)
        .set({ status: 'SUPERSEDED' })
        .where({ ID: { in: liveRows.map(r => r.ID) } });

      // 7. Insert fresh TUTORIAL-level row at attempt+1
      await INSERT.into(dbTaskRecords).entries(stampSubmissionId({
        user_ID: dbUser.ID,
        taskLegacyId: tutorial.legacyId,
        taskType: 'TUTORIAL',
        status: 'IN_PROGRESS',
        progress: 0,
        attemptNumber: maxAttempt + 1,
        titleSnapshot: tutorial.title,
        legacyId: newLegacyId,
      }));

      // 8. Emit audit event for traceability
      await cds.emit('TutorialProgressReset', {
        user: dbUser.ID,
        tutorialSlug: slug,
        attemptNumber: maxAttempt + 1,
        supersededRecordCount: liveRows.length,
        previousAttemptCompletedAt,
        tokenSource,
      });

      // A reset supersedes the TUTORIAL record → recompute parent group/mission
      // so a COMPLETED rollup drops back to IN_PROGRESS. Never throws.
      await rollUpParentsForCompletion({
        dbUser,
        task: { taskType: 'TUTORIAL', taskLegacyId: tutorial.legacyId, tutorialId: tutorial.ID },
        db,
        allowDowngrade: true,
      });

      return {
        newAttemptNumber: maxAttempt + 1,
        previousAttemptCompletedAt,
        supersededRecordCount: liveRows.length,
      };
    };

    // --- Frontend slug-based endpoints ---

    this.on('getProgress', async (req) => {
      const slug = String(req.data.slug || '').toLowerCase();

      // Case-insensitive lookup (issue #2714 — see completeStep)
      const tutorial = await SELECT.one.from(dbTutorials).where`LOWER(slug) = ${slug}`;
      if (!tutorial) return req.reject(404, `Tutorial not found: ${slug}`);
      if ((tutorial.visibility ?? tutorial.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease')) {
        return req.reject(404, `Tutorial not found: ${slug}`);
      }

      const steps = await SELECT.from(dbSteps).where({ tutorial_ID: tutorial.ID });

      // Find user's task records for this tutorial's steps. #2730: use the
      // tiered resolver (pin → (iss,sub) identity link → sapId) so null-sapId
      // social/IAS/GitHub logins also resolve. Issue #343 context preserved.
      const dbUser = await resolveDbUserScoped(req);
      if (!dbUser) return { completedSteps: [], points: 0, badges: [] };

      // Scope step records to the user's current (non-SUPERSEDED) attempt so a
      // fresh attempt starts empty even though prior-attempt SUPERSEDED step
      // rows still exist in the DB. See issue #600 Task 6.
      const currentAttempt = await this._getCurrentTutorialAttempt(dbUser, tutorial);
      const stepRecords = await SELECT.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskType: 'STEP',
        status: 'COMPLETED',
        attemptNumber: currentAttempt,
      });

      // Filter to only steps belonging to this tutorial
      const stepLegacyIds = steps.map(s => s.legacyId);
      const completedSteps = stepRecords
        .filter(r => stepLegacyIds.includes(r.taskLegacyId))
        .map(r => {
          const step = steps.find(s => s.legacyId === r.taskLegacyId);
          return step?.stepOrder;
        })
        .filter(Boolean)
        .sort((a, b) => a - b);

      // Points = 10 per completed step (simplified scoring)
      const points = completedSteps.length * 10;

      return { completedSteps, points, badges: [] };
    });

    // [#HIGH-03] Deny-by-default PAT scope enforcement at the service boundary:
    // a PAT lacking `pat-write` may ONLY perform READ queries and explicitly
    // classified non-mutating operations, regardless of OData/MCP transport.
    const PAT_READ_ALLOWED_OPERATIONS = new Set([
      'READ',
      'getProgress',
      'findTaskProgressByUserAndTasksIds',
      'countCompletedMissionsTotal',
      'countCompletedMissionsPercent',
      'getSlugMapping',
      'getMyCompletions',
      'getMyInProgress',
      'getMyFavorites',
      'getEventProgress',
      'getAppSpaceProgress',
      'getKhorosProfile',
      'getDeveloperMemoryProfile',
      'exportDeveloperMemories',
      'get_my_tutorials',
      'get_my_missions',
      'get_my_events',
      'get_my_completed_steps',
      'get_tutorial_step',
      'get_my_owned_tutorials',
      'get_my_tutorial_feedback',
      'check_slug_available',
      'search_taxonomy_tags',
      'get_my_memories',
      'optimize_sap_prompt',
      'getAbapWorkspaceIdentity',
      'getMyAbapWorkspaceStats',
      'getMyAbapWorkspace',
    ]);
    this.before('*', req => {
      if (req.user?.tokenSource === 'pat' && !PAT_READ_ALLOWED_OPERATIONS.has(req.event)) {
        mcpDev.assertPatWriteScope(req);
      }
    });

    this.on('completeStep', async (req) => {
      const sapId = resolveUserSapId(req.user) || req.user.attr?.dbUserId;
      return doCompleteStep(sapId, req.data.slug, req.data.stepNumber, req, req.user?.tokenSource ?? null);
    });

    // #1105 C1 — internal write path for srv-mcp. actingSapId is the developer's
    // user_uuid resolved by srv-mcp from the MCP token and forwarded as a TRUSTED
    // parameter. The InternalWrite scope gate (in the .cds) prevents browser users
    // from reaching this action (no IDOR).
    this.on('completeStepFor', async (req) => {
      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actor = await resolveActingPrincipal(req);
        return doCompleteStep(actor.owner.ID, req.data.slug, req.data.stepNumber, actor.request, 'mcp');
      }
      const { actingSapId, slug, stepNumber } = req.data;
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(400, 'actingSapId is required — must be a real developer SAP ID');
      }
      return doCompleteStep(actingSapId, slug, stepNumber, req, 'mcp');
    });

    this.on('resetTutorialProgress', async (req) => {
      const sapId = resolveUserSapId(req.user || cds.context?.user) || req.user.attr?.dbUserId;
      return doResetTutorialProgress(sapId, req.data.slug, req, req.user?.tokenSource ?? null);
    });

    // #1105 C1 — internal write path for srv-mcp. See completeStepFor comment.
    this.on('resetTutorialProgressFor', async (req) => {
      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actor = await resolveActingPrincipal(req);
        return doResetTutorialProgress(actor.owner.ID, req.data.slug, actor.request, 'mcp');
      }
      const { actingSapId, slug } = req.data;
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(400, 'actingSapId is required — must be a real developer SAP ID');
      }
      return doResetTutorialProgress(actingSapId, slug, req, 'mcp');
    });

    // --- Legacy IMS-compatible endpoints ---

    this.on('createTaskRecord', async (req) => {
      const { taskLegacyId, taskType, eventLegacyId } = req.data;
      const user = req.user;

      if (taskType === 'TUTORIAL' && taskLegacyId != null) {
        const tut = await SELECT.one.from(dbTutorials).columns('visibility').where({ legacyId: taskLegacyId });
        if ((tut?.visibility ?? tut?.VISIBILITY) === 'ROLE_GATED' && !user?.is?.('Tutorial.PreRelease')) {
          return req.reject(404, `Tutorial not found: ${taskLegacyId}`);
        }
      }

      // #2730: resolve via tiered resolver so null-sapId IAS/social/GitHub logins
      // are found via (iss,sub) identity link. Legacy endpoint: no provision,
      // return 404 when the user has no record.
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) return req.reject(404, 'User not found');

      let event_ID = null;
      if (eventLegacyId) {
        const event = await SELECT.one.from(dbEvents).where({ legacyId: eventLegacyId });
        if (event) event_ID = event.ID;
      }

      const existing = await SELECT.one.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskLegacyId,
        taskType
      });

      if (existing) {
        const priorStatus = existing.status;
        if (existing.status !== 'COMPLETED') {
          await UPDATE(dbTaskRecords, existing.ID).set(stampSubmissionId({
            status: 'COMPLETED',
            progress: 100,
            completionDate: new Date().toISOString()
          }, existing));
        }
        const [row] = await SELECT.from(dbTaskRecords).where({ ID: existing.ID });
        // Fire only on the edge → COMPLETED (skip when it was already complete).
        await maybeAutoSendCompletion({ record: row, priorStatus, db });
        if (taskType === 'CHECKPOINT') {
          await rollUpParentsForCompletion({ dbUser, task: { taskType, taskLegacyId }, db });
        }
        return row;
      }

      const record = {
        user_ID: dbUser.ID,
        taskLegacyId,
        taskType,
        status: 'COMPLETED',
        progress: 100,
        completionDate: new Date().toISOString(),
        event_ID,
        legacyId: await getNextLegacyId('TaskRecords', db)
      };

      stampSubmissionId(record);
      await INSERT.into(dbTaskRecords).entries(record);
      const [persisted] = await SELECT.from(dbTaskRecords).where({ legacyId: record.legacyId });
      await maybeAutoSendCompletion({ record: persisted, priorStatus: null, db });
      if (taskType === 'CHECKPOINT') {
        await rollUpParentsForCompletion({ dbUser, task: { taskType, taskLegacyId }, db });
      }
      return persisted;
    });

    this.on('findTaskProgressByUserAndTasksIds', async (req) => {
      const { taskLegacyIds } = req.data;

      // #1231: resolve the user from the verified JWT, NOT the client-supplied
      // `userLegacyId` (which is ignored for identity — see .cds note). Prevents
      // any authenticated caller from reading another user's TaskRecords by
      // enumerating the sequential legacyId. Mirrors getProgress / getMyCompletions.
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req);
      if (!dbUser) return [];

      return SELECT.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskLegacyId: { in: taskLegacyIds }
      });
    });

    this.on('countCompletedMissionsTotal', async (req) => {
      // #1231: self-scoped by JWT; client `userLegacyId` ignored for identity.
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req);
      if (!dbUser) return 0;

      const records = await SELECT.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskType: 'MISSION',
        status: 'COMPLETED'
      });

      return records.length;
    });

    this.on('countCompletedMissionsPercent', async (req) => {
      // #1231: self-scoped by JWT; client `userLegacyId` ignored for identity.
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req);
      if (!dbUser) return 0;

      const completedMissions = await SELECT.from(dbTaskRecords).where({
        user_ID: dbUser.ID,
        taskType: 'MISSION',
        status: 'COMPLETED'
      });

      // Count total missions available
      const { Missions: dbMissions } = cds.entities('com.sap.developers.ims');
      const totalMissions = await SELECT.from(dbMissions).columns('ID');
      if (totalMissions.length === 0) return 0;

      return Math.round((completedMissions.length / totalMissions.length) * 100) / 100;
    });

    // --- App Space progress (replaces AEM progress/series) ---

    this.on('getMyCompletions', async (req) => {
      return getMyCompletedTutorials(req.user);
    });

    this.on('getMyInProgress', async (req) => {
      return getMyInProgressTutorials(req.user);
    });

    // #2641 — account-history merge request (Task 4)
    this.on('requestAccountMerge', handleRequestAccountMerge);
    // #2641 — account-history merge confirm (Task 5)
    this.on('confirmAccountMerge', handleConfirmAccountMerge);

    this.on('getMyFavorites', async (req) => {
      const { SessionFavorites } = cds.entities('com.sap.developers.ims');
      // #2730: resolve via the tiered resolver (pin → (iss,sub) identity link →
      // sapId), matching the WRITE path (toggleSessionFavorite → provisionDbUser).
      // The old resolveUserSapId + sapId-only lookup returned [] for null-sapId
      // social/IAS/GitHub users, so their favorites "vanished" after re-login.
      // Read-only (no minting): resolveUser, not provisionDbUser.
      const dbUser = await resolveUser(req.user, cds.tx(req));
      if (!dbUser) return [];
      const rows = await SELECT.from(SessionFavorites)
        .columns('sourceType', 'sessionRef')
        .where({ user_ID: dbUser.ID });
      return rows.map((r) => ({ sourceType: r.sourceType, sessionRef: r.sessionRef }));
    });

    this.on('toggleSessionFavorite', async (req) => {
      const sourceType = String(req.data.sourceType || '');
      const sessionRef = String(req.data.sessionRef || '').trim();
      if (!['TECHED', 'DEVTOBERFEST'].includes(sourceType)) {
        return req.reject(400, 'sourceType must be TECHED or DEVTOBERFEST');
      }
      if (!sessionRef) return req.reject(400, 'sessionRef is required');

      const { SessionFavorites } = cds.entities('com.sap.developers.ims');
      const dbUser = await provisionDbUser(req.user, ['ID']); // get-or-create; resolves from JWT
      if (!dbUser) return req.reject(401, 'Unauthenticated');

      const existing = await SELECT.one.from(SessionFavorites)
        .where({ user_ID: dbUser.ID, sourceType, sessionRef });
      if (existing) {
        await DELETE.from(SessionFavorites).where({ ID: existing.ID });
        return { favorited: false };
      }
      await INSERT.into(SessionFavorites).entries({
        ID: cds.utils.uuid(), user_ID: dbUser.ID, sourceType, sessionRef,
      });
      return { favorited: true };
    });

    this.on('getEventProgress', async (req) => {
      const { missionLegacyId } = req.data;

      const mission = await SELECT.one.from(dbMissions).where({ legacyId: missionLegacyId });
      if (!mission) return req.reject(404, `Mission not found: ${missionLegacyId}`);

      const paths = await SELECT.from(dbPaths)
        .where({ mission_ID: mission.ID })
        .orderBy`coalesce(pathOrder, 999999), name`;

      const pathIds = paths.map(p => p.ID);
      const allItems = pathIds.length > 0
        ? await SELECT.from(dbPathItems).where({ path_ID: { in: pathIds } }).orderBy('itemOrder')
        : [];

      // #1866: resolve tasks FK-first (tutorial_ID) with taskLegacyId fallback,
      // so manually-authored items (taskLegacyId null, tutorial_ID set) resolve.
      const taskMap = await buildTaskMap({
        items: allItems,
        entities: { Tutorials: dbTutorials, Checkpoints: dbCheckpoints, Petoberfests: dbPetoberfests },
      });

      // Expand GROUP path items into their child tutorials (GroupPathItems),
      // so a path whose item is a GROUP renders its tutorials instead of a
      // single empty "0 tutorials" card.
      const groupTutorials = await expandGroupTutorials({
        items: allItems,
        entities: { GroupPathItems: dbGroupPathItems, Tutorials: dbTutorials },
      });

      // Effective legacyId per item (own taskLegacyId, else resolved tutorial's)
      // drives both TaskRecord lookups and the output imsId.
      const effLegacyByItem = new Map(allItems.map(i => [i, effectiveLegacyId(taskMap, i)]));
      const recordLegacyIds = [...new Set([
        ...[...effLegacyByItem.values()].filter(v => v != null),
        ...groupChildLegacyIds(groupTutorials),   // child tutorials need their own records too
      ])];

      let userRecords = [];
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (dbUser && recordLegacyIds.length > 0) {
        userRecords = await SELECT.from(dbTaskRecords).where({
          user_ID: dbUser.ID,
          taskLegacyId: { in: recordLegacyIds }
        });
      }
      // #600: a user can hold a COMPLETED row + SUPERSEDED rows for the same
      // task; buildRecordMap keeps the most-done one deterministically (prefer
      // COMPLETED) instead of the old unordered last-write-wins, which could
      // surface a SUPERSEDED row and render a done task as incomplete.
      const recordMap = buildRecordMap(userRecords);

      // Prefer the mission-side link (Missions.event_ID) the admin UI actually
      // sets; fall back to the forward Events.mission_ID lookup for legacy data.
      let event = mission.event_ID
        ? await SELECT.one.from(dbEvents).where({ ID: mission.event_ID })
        : null;
      if (!event) {
        event = await SELECT.one.from(dbEvents)
          .where({ mission_ID: mission.ID })
          .orderBy('startDate desc');
      }

      const result = {
        eventId: event?.legacyId ?? 0,
        eventType: event?.eventType ?? 'OTHER',
        type: 'COMPLEX',
        paths: paths.map(p => ({
          id: p.legacyId,
          title: p.name,
          description: p.description || mission.description || '',
          items: buildPathItems({
            pathItems: allItems.filter(i => i.path_ID === p.ID),
            taskMap, effLegacyByItem, groupTutorials, recordMap,
          }),
        })),
      };

      return result;
    });

    // --- App Space progress by event ID (defaults to latest event) ---

    this.on('getAppSpaceProgress', async (req) => {
      const { eventLegacyId } = req.data;

      let event;
      if (eventLegacyId) {
        event = await SELECT.one.from(dbEvents).where({ legacyId: eventLegacyId });
        if (!event) return req.reject(404, `Event not found: ${eventLegacyId}`);
      } else {
        event = await SELECT.one.from(dbEvents).orderBy('startDate desc');
        if (!event) return req.reject(404, 'No events found');
      }

      // Resolve the event's mission. Prefer the forward link (Events.mission_ID)
      // for any event already configured that way, then fall back to the
      // mission-side backlink (Missions.event_ID) — the ONLY link the admin UI
      // exposes (there is no Mission field on the Events object page). Tie-break
      // when several missions point at one event: prefer published, then lowest
      // legacyId for a stable, deterministic choice.
      let missionId = event.mission_ID;
      if (!missionId) {
        const linked = await SELECT.one.from(dbMissions)
          .columns('ID')
          .where({ event_ID: event.ID })
          .orderBy('published desc', 'legacyId');
        missionId = linked?.ID;
      }
      if (!missionId) {
        return req.reject(400, `Event ${event.legacyId} has no mission configured`);
      }

      const mission = await SELECT.one.from(dbMissions).where({ ID: missionId });
      if (!mission) return req.reject(404, `Mission not found for event ${event.legacyId}`);

      const paths = await SELECT.from(dbPaths)
        .where({ mission_ID: mission.ID })
        .orderBy`coalesce(pathOrder, 999999), name`;

      const pathIds = paths.map(p => p.ID);
      const allItems = pathIds.length > 0
        ? await SELECT.from(dbPathItems).where({ path_ID: { in: pathIds } }).orderBy('itemOrder')
        : [];

      // #1866: FK-first resolution (see getEventProgress / build-catalog.js).
      const taskMap = await buildTaskMap({
        items: allItems,
        entities: { Tutorials: dbTutorials, Checkpoints: dbCheckpoints, Petoberfests: dbPetoberfests },
      });

      // Expand GROUP path items into their child tutorials (GroupPathItems),
      // so a path whose item is a GROUP renders its tutorials instead of a
      // single empty "0 tutorials" card.
      const groupTutorials = await expandGroupTutorials({
        items: allItems,
        entities: { GroupPathItems: dbGroupPathItems, Tutorials: dbTutorials },
      });

      // #2887: Batch-fetch Group titles for fork lane labels.
      const groupTitles = await fetchGroupTitles({
        items: allItems,
        entities: { Groups: dbGroups },
      });

      const effLegacyByItem = new Map(allItems.map(i => [i, effectiveLegacyId(taskMap, i)]));
      const recordLegacyIds = [...new Set([
        ...[...effLegacyByItem.values()].filter(v => v != null),
        ...groupChildLegacyIds(groupTutorials),   // child tutorials need their own records too
      ])];

      let userRecords = [];
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (dbUser && recordLegacyIds.length > 0) {
        userRecords = await SELECT.from(dbTaskRecords).where({
          user_ID: dbUser.ID,
          taskLegacyId: { in: recordLegacyIds }
        });
      }
      // #600: a user can hold a COMPLETED row + SUPERSEDED rows for the same
      // task; buildRecordMap keeps the most-done one deterministically (prefer
      // COMPLETED) instead of the old unordered last-write-wins, which could
      // surface a SUPERSEDED row and render a done task as incomplete.
      const recordMap = buildRecordMap(userRecords);

      let appSpaceGameEnabled = false;
      try {
        appSpaceGameEnabled = isFlagEnabled('APP_SPACE_GAME_ENABLED');
      } catch {
        // flag check failed - leave as false (default OFF)
      }

      return {
        eventId: event.legacyId,
        eventName: event.name || '',
        eventDescription: renderMarkdown(event.description),   // #2296: admin-authored Markdown -> safe HTML for the app-space hero
        eventType: event.eventType ?? 'OTHER',
        hasLogo: Boolean(event.hasLogo),
        authenticated: Boolean(dbUser),   // #2314/#2730: false only for anonymous callers -> client skips the logged-in-only realtime/confetti path. Truthy when user resolves via any tier (sapId, identity link, or pin).
        appSpaceGameEnabled,
        type: 'COMPLEX',
        paths: paths.map(p => {
          const pathItems = allItems.filter(i => i.path_ID === p.ID);
          return {
            // #2952: track identity is the CompletionPaths UUID (always present),
            // NOT legacyId — legacyId is only populated for IMS-migrated rows and
            // is null for AI-generated / event tracks, which broke the App Space
            // track→URL sync, Refresh re-match, and barcode unlock gate.
            id: p.ID,
            title: p.name,
            description: p.description || mission.description || '',
            items: buildPathItems({
              pathItems,
              taskMap, effLegacyByItem, groupTutorials, recordMap,
              // #2866: App Space prize credit counts only completions within the
              // event's [startDate,endDate]; passing `event` makes shapeItem
              // downgrade out-of-window COMPLETED tutorials to
              // COMPLETED_OUT_OF_WINDOW. getEventProgress omits `event`, so it
              // stays time-agnostic. Fail-open when the window is not set.
              event,
            }),
            // #2887: nested segment structure for the new parallel-paths UI.
            // Kept alongside flat `items` — Task 4 will migrate the Vue off items.
            // annotateUnlocked sets `unlocked` per item using segment-aware rules
            // (composes with #2866 COMPLETED_OUT_OF_WINDOW and #2864 temporarilyUnavailable).
            segments: annotateUnlocked(buildPathSegments({
              pathItems,
              taskMap, effLegacyByItem, groupTutorials, groupTitles, recordMap,
              event,
            })),
          };
        }),
      };
    });

    // --- Accomplishment Evaluation ---
    this.after('createTaskRecord', async (result, req) => {
      if (!result || result.status !== 'COMPLETED') return;

      const { Accomplishments, AccomplishmentRecords } = cds.entities('com.sap.developers.ims');
      const { evaluateRules } = await import('./lib/accomplishment-evaluator.js');

      const allAccomplishments = await SELECT.from(Accomplishments);
      if (allAccomplishments.length === 0) return;

      const existingRecords = await SELECT.from(AccomplishmentRecords)
        .where({ user_ID: result.user_ID });
      const alreadyAwarded = new Set(existingRecords.map(r => r.accomplishment_ID));

      const unevaluated = allAccomplishments.filter(a => !alreadyAwarded.has(a.ID));
      if (unevaluated.length === 0) return;

      const awarded = await evaluateRules(unevaluated, result.user_ID, db);

      for (const accId of awarded) {
        await INSERT.into(AccomplishmentRecords).entries({
          user_ID: result.user_ID,
          accomplishment_ID: accId,
          awardedAt: new Date().toISOString(),
          legacyId: await getNextLegacyId('AccomplishmentRecords', db)
        });
      }
    });

    // --- Real-time WebSocket broadcast ---
    this.after('createTaskRecord', async (result, req) => {
      if (!result || result.status !== 'COMPLETED') return;
      if (result.taskType !== 'TUTORIAL') return;

      try {
        // A completion is event-agnostic — it carries no event_ID. Match it to
        // any event whose [startDate,endDate] window contains the completion
        // instant, and label it with the TRACK(s) it belongs to in that event's
        // mission — the SAME grouping the display buckets + app-space page use
        // (lib/event-path-buckets.js). A tutorial outside every track emits
        // nothing (no bar). (The old code bailed on `!result.event_ID` — NULL on
        // normal completions — and keyed bucketName on primaryTag, which did not
        // match the path-grouped buckets; see getEventBuckets for the fetch fix.)
        const at = result.completionDate || new Date().toISOString();
        const events = await SELECT.from(dbEvents)
          .columns('ID', 'legacyId', 'startDate', 'endDate', 'mission_ID')
          .where(`startDate <=`, at).and(`endDate >=`, at);
        if (!events.length) return;

        const { trackNamesForTutorial } = await import('./lib/event-path-buckets.js');
        const db = await cds.connect.to('db');

        // Two distinct display signals:
        //  • completionTick — ONE per active event, fired for EVERY tutorial
        //    completion regardless of track membership. Drives the hero "total
        //    activity" counter (matches getEventBuckets.totalCompletions).
        //  • tutorialCompleted — one per (event, TRACK) the completion lands in.
        //    Drives the per-track bars. A completion outside every track fires
        //    none of these (no bar), but still ticks the hero above.
        const tickContexts = events.map(ev => String(ev.legacyId));
        const targets = [];
        for (const ev of events) {
          const names = await trackNamesForTutorial(ev, result.taskLegacyId, db);
          for (const name of names) targets.push({ context: String(ev.legacyId), bucketName: name });
        }

        const tutorial = await SELECT.one.from(dbTutorials).where({ legacyId: result.taskLegacyId });
        const user = await SELECT.one.from(dbUsers).where({ ID: result.user_ID });
        const completeDate = new Date().toISOString().slice(0, 10);
        const tutorialTitle = tutorial?.title || 'Unknown Tutorial';

        // Broadcast to kiosks (unauthenticated, no user info).
        // Broadcast to authenticated clients (with user name).
        //
        // CAP 10: `service_level_restrictions` is enforced; `@requires` on the
        // consumed service now applies to local calls too. DisplayService is
        // `@requires: 'DisplayApp'` — a completing developer does NOT have
        // that scope, so we run the emits under `cds.User.privileged`. These
        // are trusted internal notifications (WS fan-out to display kiosks),
        // not user-authorized actions.
        //
        // Fire-and-forget: the WS fan-out is a best-effort side effect, never
        // part of the completion transaction. Now that the trigger is "any
        // active event window" (not just the rare scan-in row), a slow or
        // wedged socket adapter must not be able to stall the completion
        // response — so we do NOT await it; failures are logged, not awaited.
        const privileged = cds.User.privileged;
        const broadcast = async () => {
          const eventStream = await cds.connect.to('EventStreamService');
          const display = await cds.connect.to('DisplayService');
          // Hero tick — one per active event, always.
          if (tickContexts.length) {
            await eventStream.tx({ user: privileged }, tx =>
              tx.emit('completionTick', { tutorialTitle }, { contexts: tickContexts })
            );
            await display.tx({ user: privileged }, tx =>
              tx.emit('completionTick', { tutorialTitle }, { contexts: tickContexts })
            );
          }
          // Per-track bars.
          for (const t of targets) {
            const payload = { bucketName: t.bucketName, completeDate, tutorialTitle };
            await eventStream.tx({ user: privileged }, tx =>
              tx.emit('tutorialCompleted', payload, { contexts: [t.context] })
            );
            await display.tx({ user: privileged }, tx =>
              tx.emit('tutorialCompleted',
                { ...payload, userName: user?.displayName || 'Someone' },
                { contexts: [t.context] }
              )
            );
          }
        };
        broadcast().catch(e => cds.log('ws').warn('Failed to emit tutorialCompleted:', e.message));
      } catch (e) {
        cds.log('ws').warn('Failed to resolve tutorialCompleted broadcast:', e.message);
      }
    });

    this.on('getSlugMapping', async () => {
      const { buildSlugMapping } = await import('./lib/slug-mapping.js');
      return buildSlugMapping();
    });

    this.on('submitTutorialFeedback', async (req) => {
      const d = req.data;
      // #897: log a structured line per submission attempt so ops can
      // pattern-detect abuse (repeated 429s from one hashedIp = attempted
      // flood; unknown-slug bursts = enumeration probe; honeypot hits =
      // bot traffic). Purposefully keeps only the IP hash (not raw IP)
      // and slug — safe to leave in CF logs.
      const FLOG = cds.log('feedback');

      // 1. Honeypot — silent success
      if (d.honeypot && d.honeypot.trim() !== '') {
        FLOG.warn(`submit rejected: honeypot slug=${(d.tutorialSlug || '').toString().slice(0, 80)}`);
        return { submissionId: cds.utils.uuid() };
      }

      // 2. Validate ratings
      for (const k of ['ratingUseCase','ratingRelevance','ratingDuration','ratingStructure','ratingInteresting','ratingVisuals','npsScore']) {
        if (!isInt0to10(d[k])) return req.error(400, `${k} must be an integer 0-10 or null`);
      }
      if (!d.tutorialSlug || typeof d.tutorialSlug !== 'string') return req.error(400, 'tutorialSlug required');
      const tutorialSlug = d.tutorialSlug.toLowerCase();

      // 3. Rate limit (before any DB I/O so unknown-slug floods don't hammer the DB)
      if (!d._clientIp) FLOG.warn('submitTutorialFeedback: _clientIp missing — rate limiting will share one bucket. Express bridge must inject it.');
      const ip = d._clientIp || 'unknown';
      const hashedIp = await hashIp(ip);
      if (rateLimitExceeded(hashedIp)) {
        FLOG.warn(`submit rejected: rate-limit ipHash=${hashedIp.slice(0, 12)} slug=${tutorialSlug}`);
        return req.error(429, 'Too many submissions');
      }

      // 4. Slug existence
      const { ContentFiles, TutorialFeedback } = cds.entities('com.sap.developers.ims');
      // slug-canonical: pre-canonicalized
      const exists = await SELECT.one.from(ContentFiles).columns('slug').where({ slug: tutorialSlug });
      if (!exists) {
        FLOG.warn(`submit rejected: unknown-slug ipHash=${hashedIp.slice(0, 12)} slug=${tutorialSlug}`);
        return req.error(400, 'Unknown tutorial');
      }

      // 5. Persist
      const id = cds.utils.uuid();
      const cleanComment = sanitizeComment(d.comment);
      await INSERT.into(TutorialFeedback).entries({
        ID: id,
        tutorialSlug:      tutorialSlug,
        wasAuthenticated:  !!d.wasAuthenticated,
        submitterIpHash:   hashedIp,
        ratingUseCase:     d.ratingUseCase     ?? null,
        ratingRelevance:   d.ratingRelevance   ?? null,
        ratingDuration:    d.ratingDuration    ?? null,
        ratingStructure:   d.ratingStructure   ?? null,
        ratingInteresting: d.ratingInteresting ?? null,
        ratingVisuals:     d.ratingVisuals     ?? null,
        npsScore:          d.npsScore          ?? null,
        comment:           cleanComment
      });

      // #3149 Phase 2: if the caller is authenticated and opted in to receive an
      // author reply, record the relay mapping immediately.
      if (d.allowAuthorReply && cleanComment && req.user?.id && req.user.id !== 'anonymous') {
        try {
          await recordFeedbackReplyOptIn({ feedbackId: id, user: req.user });
        } catch (err) {
          FLOG.warn(`submitTutorialFeedback: opt-in relay failed id=${id}: ${err.message}`);
        }
      }

      return { submissionId: id };
    });

    this.on('optInFeedbackReply', async (req) => {
      const submissionId = req.data?.submissionId;
      if (!submissionId || typeof submissionId !== 'string') {
        return req.error(400, 'submissionId required');
      }
      try {
        return await recordFeedbackReplyOptIn({ feedbackId: submissionId, user: req.user });
      } catch (err) {
        if (err.code === 404 || err.code === 403 || err.code === 400) {
          return req.error(err.code, err.message);
        }
        throw err;
      }
    });

    // #3168 Phase 1 — Visibility filter on DeveloperService.Tutorials:
    // ROLE_GATED tutorials must only be visible to callers who hold the
    // Tutorial.PreRelease scope (even if they hold Tutorial.API). Service-layer
    // before('READ') covers both the OData /api mount and GraphQL uniformly.
    this.before('READ', 'Tutorials', (req) => {
      if (!req.user?.is?.('Tutorial.PreRelease')) {
        req.query.where(`visibility is null or visibility != 'ROLE_GATED'`);
      }
    });

    // #1232 — Self-service row filter: scope every authenticated READ on
    // TaskRecords to the caller's own rows. The projection is
    // @restrict grant:'*' to:'Tutorial.API' with no where-clause, so without
    // this handler any Tutorial.API holder (an EXTERNAL partner principal per
    // xs-security.json, distinct from the data owner) could page every user's
    // progress rows — progressNote free text, submissionIds, completionDate.
    // Mirrors the LearningPreferences handler below. Service-layer before('READ')
    // so it covers BOTH the OData /api mount and the GraphQL mount uniformly.
    // Admins use AdminService.TaskRecords (separately gated) for cross-user reads.
    // CB2 note (see LearningPreferences): req.query.where(...) AND-conjoins with
    // any caller-supplied $filter, so a partner can filter WITHIN their own rows
    // but cannot widen past them.
    this.before('READ', 'TaskRecords', async (req) => {
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      // Always constrain at the QUERY level. Assigning req.results = [] in a
      // before('READ') is NOT a reliable short-circuit in CAP 10 (the READ still
      // runs), so scope via req.query.where in BOTH branches: the caller's own
      // user_ID, or an impossible predicate (user_ID IS NULL — the FK is
      // @mandatory) when no Users row resolves, which guarantees an empty result
      // set at the DB rather than trusting runtime short-circuit semantics.
      // Fail-closed.
      req.query.where(dbUser?.ID ? { user_ID: dbUser.ID } : { user_ID: null });
    });

    // PR 6 — Self-service row filter: scope every authenticated READ on
    // LearningPreferences to the caller's own row only. The XSUAA gate
    // (`@requires: 'authenticated-user'` on the projection) already guarantees
    // an authenticated user — no defensive 401 needed here.
    // CB2 fix: use the CQN builder (req.query.where(...)) — it AND-conjoins
    // safely with any pre-existing where clause. Hand-built CQN-token splices
    // get AND-precedence wrong on existing where clauses and are a security
    // boundary; do NOT revert.
    this.before('READ', 'LearningPreferences', async (req) => {
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      // #1232: constrain at the QUERY level in BOTH branches. The prior
      // `if (!dbUser) { req.results = []; return; }` did NOT reliably
      // short-circuit in CAP 10 — the READ still ran and returned EVERY user's
      // preferences to a caller with no Users row (e.g. a freshly authenticated
      // user before lazy auto-provisioning). An impossible predicate (user_ID IS
      // NULL — the FK is @mandatory) guarantees an empty result set. Fail-closed.
      req.query.where(dbUser?.ID ? { user_ID: dbUser.ID } : { user_ID: null });
    });

    // PR 6 — Self-service write surface. PUT-style: all fields are
    // written every time; values omitted by the caller default to null and
    // explicitly clear the slot. SELECT-then-INSERT-or-UPDATE matches the
    // codebase-wide idiom (zero direct UPSERT statements anywhere under srv/).
    // Spec: §4.2, §7.2
    this.on('setLearningPreferences', async (req) => {
      const { deployment = null, role = null } = req.data;

      // Validate each field: null OR a value from the vocab. JS validation
      // layer is the actual runtime gate — CAP's @assert.range fires only at
      // the OData protocol layer, not on programmatic CQL writes from action
      // handlers, so the explicit loop here IS the security boundary.
      for (const [field, value] of Object.entries({ deployment, role })) {
        if (value === null) continue;
        if (!PROFILE_VOCAB[field].includes(value)) {
          return req.error(400, `${field}: must be one of [${PROFILE_VOCAB[field].join(', ')}]`);
        }
      }

      // Auto-provision the Users row for first-time savers (mirrors completeStep
      // pattern). #2730: use getOrProvisionDbUser (tiered: provisionDbUser for
      // token users handles null-sapId IAS/social/GitHub logins via identity link;
      // sapId-only mint for token-less MCP paths). Replaces the direct
      // resolveUserSapId + sapId SELECT + hand-rolled mint that 401'd null-sapId users.
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');

      // PUT-style write — SELECT-then-INSERT-or-UPDATE (codebase-wide idiom).
      const existing = await SELECT.one.from(UserLearningPreferences)
        .where({ user_ID: dbUser.ID });
      if (existing) {
        await UPDATE(UserLearningPreferences)
          .where({ user_ID: dbUser.ID })
          .set({ deployment, role });
      } else {
        await INSERT.into(UserLearningPreferences).entries({
          user_ID: dbUser.ID, deployment, role,
        });
      }
      return SELECT.one.from(UserLearningPreferences).where({ user_ID: dbUser.ID });
    });

    // #1030 — Homepage Row 3 events band region preference.
    this.on('setPreferredEventRegion', async (req) => {
      const value = req.data?.region === null || req.data?.region === '' ? null : String(req.data?.region ?? '').toUpperCase();

      // Validate: null OR a value from the vocab. JS validation is the runtime
      // gate (memory: @assert.range fires only at the OData protocol layer, not
      // on programmatic CQL writes from action handlers).
      if (value !== null && !PROFILE_VOCAB.preferredEventRegion.includes(value)) {
        return req.error(400, `region: must be one of [${PROFILE_VOCAB.preferredEventRegion.join(', ')}] or null`);
      }

      // Auto-provision Users row. #2730: use getOrProvisionDbUser (tiered resolver)
      // so null-sapId IAS/social/GitHub logins are found via identity link.
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');

      // SELECT-then-INSERT-or-UPDATE (codebase-wide idiom, zero direct UPSERTs).
      const existing = await SELECT.one.from(UserLearningPreferences)
        .where({ user_ID: dbUser.ID });
      if (existing) {
        await UPDATE(UserLearningPreferences)
          .where({ user_ID: dbUser.ID })
          .set({ preferredEventRegion: value });
      } else {
        await INSERT.into(UserLearningPreferences).entries({
          user_ID: dbUser.ID,
          preferredEventRegion: value,
        });
      }
      metrics.counter('homepage.events.pref_set');
      return true;
    });

    // ── Joule Memory self-service handlers (issue #3476) ─────────────────────
    // Write mutations are gated by the platform ChatSettings.memoryEnabled flag
    // (ships dark -> 503 when false). Read/export/clear-all stay reachable so
    // users always retain access/export/erasure rights over existing memories
    // even if an admin flips the kill-switch off later.

    this.before('READ', 'DeveloperMemories', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      // Fail-closed: unprovisioned users receive an empty collection, never another user's rows.
      req.query.where(dbUser?.ID ? { user_ID: dbUser.ID, status: 'ACTIVE' } : { user_ID: null });
    });

    this.on('getDeveloperMemoryProfile', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      const category = typeof req.data?.category === 'string' ? req.data.category : undefined;
      return getDeveloperMemoryProfile(dbUser?.ID ?? null, { category });
    });

    this.on('addDeveloperMemory', async (req) => {
      const runtime = await getMemoryRuntimeConfig();
      if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');
      const res = await reconcileCreateMemory({
        userId: dbUser.ID,
        category: req.data?.category,
        content: req.data?.content,
        source: 'manual',
        maxMemories: runtime.maxMemoriesPerUser,
      });
      if (!res.ok) {
        return {
          status: res.status,
          action: null,
          undoable: false,
          reasonCode: res.reasonCode ?? res.status,
          userMessage: res.userMessage ?? 'Could not save memory.',
          memory: null,
        };
      }
      return {
        status: res.status,
        action: res.action,
        undoable: Boolean(res.undoable),
        reasonCode: res.reason ?? null,
        userMessage: null,
        memory: res.memory,
      };
    });

    this.on('updateDeveloperMemory', async (req) => {
      const runtime = await getMemoryRuntimeConfig();
      if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) return req.reject(404, 'Memory not found');
      const res = await reconcileUpdateMemory({
        userId: dbUser.ID,
        memoryId: req.data?.memoryId,
        category: req.data?.category,
        content: req.data?.content,
        source: 'manual',
      });
      if (!res.ok) {
        if (res.status === 'not_found') return req.reject(404, 'Memory not found');
        return {
          status: res.status,
          action: null,
          undoable: false,
          reasonCode: res.reasonCode ?? res.status,
          userMessage: res.userMessage ?? 'Could not update memory.',
          memory: null,
        };
      }
      return {
        status: res.status,
        action: res.action,
        undoable: Boolean(res.undoable),
        reasonCode: res.reason ?? null,
        userMessage: null,
        memory: res.memory,
      };
    });

    this.on('deleteDeveloperMemory', async (req) => {
      const runtime = await getMemoryRuntimeConfig();
      if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) return req.reject(404, 'Memory not found');
      const res = await deleteDeveloperMemoryRecord({
        userId: dbUser.ID,
        memoryId: req.data?.memoryId,
        hard: Boolean(req.data?.hard),
      });
      if (!res.ok) {
        if (res.status === 'not_found') return req.reject(404, 'Memory not found');
        return {
          status: res.status,
          action: null,
          undoable: false,
          reasonCode: res.reasonCode ?? res.status,
          userMessage: res.userMessage ?? 'Could not delete memory.',
          memoryId: req.data?.memoryId ?? null,
          revision: null,
        };
      }
      return {
        status: res.status,
        action: res.action,
        undoable: Boolean(res.undoable),
        reasonCode: null,
        userMessage: null,
        memoryId: res.memory?.ID ?? req.data?.memoryId,
        revision: res.memory?.revision ?? null,
      };
    });

    this.on('undoDeveloperMemory', async (req) => {
      const runtime = await getMemoryRuntimeConfig();
      if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) return req.reject(404, 'Memory not found');
      const res = await undoDeveloperMemoryChange({
        userId: dbUser.ID,
        memoryId: req.data?.memoryId,
        expectedRevision: req.data?.expectedRevision,
        maxMemories: runtime.maxMemoriesPerUser,
      });
      if (!res.ok) {
        if (res.status === 'not_found') return req.reject(404, 'Memory not found');
        return {
          undone: false,
          status: res.status,
          revertedAction: null,
          reasonCode: res.reasonCode ?? res.status,
          userMessage: res.userMessage ?? 'Could not undo memory change.',
          memoryId: req.data?.memoryId ?? null,
        };
      }
      return {
        undone: true,
        status: 'undone',
        revertedAction: res.revertedAction,
        reasonCode: null,
        userMessage: null,
        memoryId: res.memoryId,
      };
    });

    this.on('setDeveloperMemorySettings', async (req) => {
      const runtime = await getMemoryRuntimeConfig();
      if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');
      const patch = {};
      if (typeof req.data?.memoryEnabled === 'boolean') patch.memoryEnabled = req.data.memoryEnabled;
      if (typeof req.data?.autoCaptureEnabled === 'boolean') patch.autoCaptureEnabled = req.data.autoCaptureEnabled;
      return saveUserMemorySettings(dbUser.ID, patch);
    });

    this.on('clearAllDeveloperMemories', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) return { deletedCount: 0 };
      return clearAllMemoriesForUser(dbUser.ID);
    });

    this.on('exportDeveloperMemories', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      const format = typeof req.data?.format === 'string' ? req.data.format : 'json';
      if (!['json', 'markdown', 'md'].includes(format.toLowerCase())) {
        return req.reject(400, "format must be 'json' or 'markdown'");
      }
      const profile = await getDeveloperMemoryProfile(dbUser?.ID ?? null);
      return buildMemoriesExport(profile, format);
    });

    // Shared MCP write executor used by BOTH `manage_my_memories` (/mcp-pat/api)
    // and `manageDeveloperMemoryFor` (srv-mcp /mcp-auth/api write-forward).
    // `clear_all` stays reachable even when `ChatSettings.memoryEnabled === false`
    // (matches `clearAllDeveloperMemories` data-erasure contract).
    const doManageDeveloperMemory = async ({ dbUserId, action, category, content, memoryId, source = 'mcp', req, runtime = null }) => {
      if (action === 'clear_all') {
        const res = dbUserId ? await clearAllMemoriesForUser(dbUserId) : { deletedCount: 0 };
        return {
          status: 'applied',
          action: 'cleared_all',
          undoable: false,
          reasonCode: null,
          userMessage: null,
          deletedCount: res.deletedCount,
          memory: null,
        };
      }

      const cfg = runtime ?? await getMemoryRuntimeConfig();
      if (!cfg.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');

      if (action === 'create') {
        const res = await reconcileCreateMemory({
          userId: dbUserId,
          category,
          content,
          source,
          maxMemories: cfg.maxMemoriesPerUser,
        });
        if (!res.ok) {
          return {
            status: res.status,
            action: null,
            undoable: false,
            reasonCode: res.reasonCode ?? res.status,
            userMessage: res.userMessage ?? 'Could not save memory.',
            deletedCount: null,
            memory: null,
          };
        }
        return {
          status: res.status,
          action: res.action,
          undoable: Boolean(res.undoable),
          reasonCode: res.reason ?? null,
          userMessage: null,
          deletedCount: null,
          memory: res.memory,
        };
      }

      if (action === 'update') {
        if (!dbUserId) return req.reject(404, 'Memory not found');
        const res = await reconcileUpdateMemory({
          userId: dbUserId,
          memoryId,
          category,
          content,
          source,
        });
        if (!res.ok) {
          if (res.status === 'not_found') return req.reject(404, 'Memory not found');
          return {
            status: res.status,
            action: null,
            undoable: false,
            reasonCode: res.reasonCode ?? res.status,
            userMessage: res.userMessage ?? 'Could not update memory.',
            deletedCount: null,
            memory: null,
          };
        }
        return {
          status: res.status,
          action: res.action,
          undoable: Boolean(res.undoable),
          reasonCode: res.reason ?? null,
          userMessage: null,
          deletedCount: null,
          memory: res.memory,
        };
      }

      if (action === 'delete') {
        if (!dbUserId) return req.reject(404, 'Memory not found');
        const res = await deleteDeveloperMemoryRecord({
          userId: dbUserId,
          memoryId,
          hard: false,
        });
        if (!res.ok) {
          if (res.status === 'not_found') return req.reject(404, 'Memory not found');
          return {
            status: res.status,
            action: null,
            undoable: false,
            reasonCode: res.reasonCode ?? res.status,
            userMessage: res.userMessage ?? 'Could not delete memory.',
            deletedCount: null,
            memory: null,
          };
        }
        return {
          status: res.status,
          action: res.action,
          undoable: Boolean(res.undoable),
          reasonCode: null,
          userMessage: null,
          deletedCount: null,
          memory: res.memory,
        };
      }

      return req.reject(400, 'action must be one of: create, update, delete, clear_all');
    };

    // Expose hook so direct handleManageMyMemories(req) invocations can execute
    // through the same DeveloperService persistence path.
    this._executeManageMyMemories = async (req, parsed) => {
      // Single ChatSettings read per call; clear_all bypasses the kill-switch
      // so users retain data-erasure rights when memoryEnabled is turned off.
      let runtime = null;
      if (parsed.action !== 'clear_all') {
        runtime = await getMemoryRuntimeConfig();
        if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      }
      const dbUser = parsed.action === 'create'
        ? await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID'])
        : await resolveDbUserScoped(req, ['ID']);
      if (parsed.action === 'create' && !dbUser) return req.reject(401, 'Unauthenticated');
      return doManageDeveloperMemory({
        dbUserId: dbUser?.ID ?? null,
        action: parsed.action,
        category: parsed.category,
        content: parsed.content,
        memoryId: parsed.memoryId,
        source: 'mcp',
        req,
        runtime,
      });
    };

    // #3476 / #1105 C1 — internal write-forward target for srv-mcp (/mcp-auth/api).
    // Mirrors completeStepFor / resetTutorialProgressFor.
    this.on('manageDeveloperMemoryFor', async (req) => {
      const parsed = mcpDev.validateManageMyMemoriesArgs(req.data);
      if (!parsed.ok) return req.reject(400, parsed.message);

      let runtime = null;
      if (parsed.action !== 'clear_all') {
        runtime = await getMemoryRuntimeConfig();
        if (!runtime.memoryEnabled) return req.reject(503, 'Joule Memory is currently disabled.');
      }

      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actor = await resolveActingPrincipal(req);
        return doManageDeveloperMemory({
          dbUserId: actor.owner.ID,
          action: parsed.action,
          category: parsed.category,
          content: parsed.content,
          memoryId: parsed.memoryId,
          source: 'mcp',
          req: actor.request,
          runtime,
        });
      }

      const { actingSapId } = req.data || {};
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(400, 'actingSapId is required — must be a real developer SAP ID');
      }

      let dbUser = await SELECT.one.from(dbUsers).columns('ID').where({ sapId: actingSapId });
      if (!dbUser && parsed.action === 'create') {
        const syntheticReq = { tx: req.tx, user: { id: actingSapId, attr: {} } };
        dbUser = await getOrProvisionDbUser(syntheticReq, { sapId: actingSapId }, ['ID']);
      }
      if (parsed.action === 'create' && !dbUser) {
        return req.reject(401, 'Unauthenticated');
      }

      return doManageDeveloperMemory({
        dbUserId: dbUser?.ID ?? null,
        action: parsed.action,
        category: parsed.category,
        content: parsed.content,
        memoryId: parsed.memoryId,
        source: 'mcp',
        req,
        runtime,
      });
    });

    // ── Khoros community link handlers (issue #566) ──────────────────────────

    const PROFILE_URL = (id) => `https://community.sap.com/t5/user/viewprofilepage/user-id/${id}`;

    this.on('setKhorosLink', async (req) => {
      const sapId = resolveUserSapId(req.user);
      const input = String(req.data?.input ?? '').trim();
      if (!input || input.length > 64) return { status: 'invalid-input' };
      let profile;
      try {
        profile = await khorosResolveUser(input);
      } catch (err) {
        cds.log('khoros').warn('setKhorosLink upstream error', { sapId, input, err: err.message });
        return { status: 'upstream-unavailable' };
      }
      if (!profile) return { status: 'not-found' };
      try {
        // Auto-provision the Users row if missing. #2730: use getOrProvisionDbUser
        // (tiered resolver) so null-sapId IAS/social/GitHub logins are found via
        // identity link. Replaces direct sapId guard + sapId SELECT + hand-rolled mint.
        const dbUser = await getOrProvisionDbUser(req, { sapId }, ['ID']);
        if (!dbUser) return req.reject(401, 'Unauthenticated');
        await UPDATE(dbUsers)
          .set({
            khorosId: profile.id,
            khorosLogin: profile.login,
            khorosAvatarUrl: profile.avatarUrl,
            khorosLinkedAt: new Date()
          })
          .where({ ID: dbUser.ID });
      } catch (err) {
        // @assert.unique.khorosId violation surfaces as a CAP error with
        // 'UNIQUE_CONSTRAINT_VIOLATION' code OR a message containing "unique"
        // — match defensively because the exact code differs between
        // SQLite (unit) and HANA (hybrid).
        if (/unique/i.test(err.message) || err.code === 'UNIQUE_CONSTRAINT_VIOLATION') {
          return { status: 'already-claimed' };
        }
        cds.log('khoros').error('setKhorosLink persist failed', { sapId, err: err.message });
        return { status: 'persist-failed' };
      }
      // Seed cache with exactly the shape getKhorosProfile reads back.
      await khorosCache.set(profile.id, {
        name: profile.name, rank: profile.rank, avatarUrl: profile.avatarUrl
      });
      cds.log('khoros').info('khoros linked', { sapId, khorosId: profile.id, khorosLogin: profile.login });
      return { status: 'ok', khorosId: profile.id, khorosLogin: profile.login, name: profile.name };
    });

    this.on('clearKhorosLink', async (req) => {
      // #2730: use tiered resolver so null-sapId identity-link users are found.
      // No provision needed (clear-only): resolveDbUserScoped, no-op on miss.
      const dbUser = await resolveDbUserScoped(req, ['ID', 'khorosId']);
      if (!dbUser) return { status: 'ok' };  // already unlinked (no row)
      const prevKhorosId = dbUser.khorosId;
      const sapId = resolveUserSapId(req.user); // for log only
      await UPDATE(dbUsers)
        .set({ khorosId: null, khorosLogin: null, khorosAvatarUrl: null, khorosLinkedAt: null })
        .where({ ID: dbUser.ID });
      if (prevKhorosId) await khorosCache.evict(prevKhorosId);
      cds.log('khoros').info('khoros unlinked', { sapId, khorosId: prevKhorosId });
      return { status: 'ok' };
    });

    this.on('getKhorosProfile', async (req) => {
      // #2730: use the tiered resolver so null-sapId identity-link users are found.
      const dbUser = await resolveDbUserScoped(req, ['ID', 'khorosId', 'khorosLogin', 'khorosAvatarUrl']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');
      if (!dbUser?.khorosId) return { linked: false };
      const persisted = {
        linked: true,
        khorosId: dbUser.khorosId,
        khorosLogin: dbUser.khorosLogin,
        avatarUrl: dbUser.khorosAvatarUrl || '',
        profileUrl: PROFILE_URL(dbUser.khorosId),
      };
      const cached = await khorosCache.get(dbUser.khorosId);
      if (cached) {
        return { ...persisted, name: cached.name, rank: cached.rank, avatarUrl: cached.avatarUrl || persisted.avatarUrl };
      }
      // Cache miss → refresh.
      let upstream = null;
      try {
        upstream = await khorosResolveUser(dbUser.khorosId);
      } catch (err) {
        cds.log('khoros').warn('getKhorosProfile upstream error', { userId: dbUser.ID, khorosId: dbUser.khorosId, err: err.message });
      }
      if (!upstream) {
        // Last-known-good: render the chip with persisted data, blank rank.
        cds.log('khoros').warn('getKhorosProfile upstream null', { userId: dbUser.ID, khorosId: dbUser.khorosId });
        return { ...persisted, name: dbUser.khorosLogin || '', rank: '' };
      }
      // Refresh cache + write back avatar if it drifted.
      await khorosCache.set(upstream.id, { name: upstream.name, rank: upstream.rank, avatarUrl: upstream.avatarUrl });
      if (upstream.avatarUrl && upstream.avatarUrl !== dbUser.khorosAvatarUrl) {
        await UPDATE(dbUsers).set({ khorosAvatarUrl: upstream.avatarUrl }).where({ ID: dbUser.ID });
      }
      return { ...persisted, name: upstream.name, rank: upstream.rank, avatarUrl: upstream.avatarUrl || persisted.avatarUrl };
    });

    // Phase 2 (#1105) + Phase 4 (#3373) — authenticated MCP curated tools
    this.on('get_my_tutorials',         mcpDev.handleGetMyTutorials);
    this.on('get_my_missions',          mcpDev.handleGetMyMissions);
    this.on('get_my_events',            mcpDev.handleGetMyEvents);
    this.on('get_my_completed_steps',   mcpDev.handleGetMyCompletedSteps);
    this.on('get_tutorial_step',        mcpDev.handleGetTutorialStep);
    this.on('complete_step',            mcpDev.handleCompleteStep);
    this.on('reset_tutorial_progress',  mcpDev.handleResetTutorialProgress);
    this.on('get_my_owned_tutorials',   mcpDev.handleGetMyOwnedTutorials);
    this.on('get_my_tutorial_feedback', mcpDev.handleGetMyTutorialFeedback);
    this.on('check_slug_available',     mcpDev.handleCheckSlugAvailable);
    this.on('search_taxonomy_tags',     mcpDev.handleSearchTaxonomyTags);
    this.on('get_my_memories',          mcpDev.handleGetMyMemories);
    this.on('manage_my_memories',       (req) => mcpDev.handleManageMyMemories(req, this._executeManageMyMemories));

    // #3477 Step 5 — Authenticated AI Prompt Optimizer MCP tool (/mcp-pat/api & internal forward).
    // Performs zero DB mutations: allows BOTH `read` and `write` PAT scopes as well as JWT/OAuth.
    const executeOptimizeSapPrompt = async (req, { rateLimitKey, dbUserId }) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }
      const rl = await reserveOptimizeQuota(rateLimitKey, OPTIMIZE_RATE_LIMIT_PER_HOUR);
      if (!rl.allowed) {
        return req.reject(429, `AI optimization quota reached (${OPTIMIZE_RATE_LIMIT_PER_HOUR}/hour). Retry after ${rl.retryAfterSec}s.`);
      }
      try {
        const res = await runOptimizePipeline(req.data || {}, { dbUserId });
        return {
          synthesisMode: res.synthesisMode,
          modelName: res.modelName,
          warning: res.warning,
          targetRuntime: res.targetRuntime,
          optimizedPromptMarkdown: res.optimizedPromptMarkdown,
          optimizedPromptXml: res.optimizedPromptXml,
          jouleBundle: res.jouleBundle,
          variables: res.variables,
          rationales: res.rationales,
          namingFixes: res.namingFixes.map((f) => ({
            kind: f.kind,
            confidence: f.confidence,
            matchedText: f.matchedText,
            replacementText: f.replacementText,
            firstMentionText: f.firstMentionText,
            canonicalName: f.canonicalName,
            requestId: f.requestId,
            line: f.line,
            column: f.column,
            source: f.source,
            applied: Boolean(f.applied),
          })),
          concepts: res.concepts,
          prerequisites: res.prerequisites,
          groundedFrom: res.groundedFrom,
          qualityScore: res.qualityScore,
          developerMemoriesApplied: res.developerMemoriesApplied,
        };
      } catch (err) {
        if (err?.status === 400) {
          rl.release();
          return req.reject(400, err.message);
        }
        throw err;
      }
    };

    this.on('optimize_sap_prompt', async (req) => {
      const uid = req.user?.id;
      if (!uid || uid === 'anonymous') {
        return req.reject(401, 'Authentication required for optimize_sap_prompt.');
      }
      const sapId = resolveUserSapId(req.user) || uid;
      let dbUserId = null;
      if (req.data?.includeDeveloperMemory) {
        try {
          const dbUser = await resolveDbUserScoped(req, ['ID']);
          dbUserId = dbUser?.ID ?? null;
        } catch {
          dbUserId = null;
        }
      }
      return executeOptimizeSapPrompt(req, { rateLimitKey: sapId, dbUserId });
    });

    this.on('optimizeSapPromptFor', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actor = await resolveActingPrincipal(req);
        return executeOptimizeSapPrompt(req, {
          rateLimitKey: actor.owner.ID,
          dbUserId: req.data?.includeDeveloperMemory ? actor.owner.ID : null,
        });
      }

      const { actingSapId } = req.data || {};
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(400, 'actingSapId is required — must be a real developer SAP ID');
      }

      let dbUserId = null;
      if (req.data?.includeDeveloperMemory) {
        const dbUser = await SELECT.one.from(dbUsers).columns('ID').where({ sapId: actingSapId });
        dbUserId = dbUser?.ID ?? null;
      }
      return executeOptimizeSapPrompt(req, { rateLimitKey: actingSapId, dbUserId });
    });

    // ── ABAP Cloud Playground persistent workspace handlers (issue #3664) ────

    this.on('getAbapWorkspaceIdentity', async (req) => {
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');
      const cfg = await getAbapWorkspaceConfig();
      return {
        dbUserId: dbUser.ID,
        enabled: cfg.enabled,
      };
    });

    this.on('getMyAbapWorkspaceStats', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      return getAbapWorkspaceStats(dbUser?.ID ?? null);
    });

    this.on('getMyAbapWorkspace', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      const ws = await getAbapWorkspace(dbUser?.ID ?? null);
      return {
        enabled: ws.enabled,
        exists: ws.exists,
        revision: ws.revision,
        starterId: ws.starterId,
        activeFile: ws.activeFile,
        isCustomized: ws.isCustomized,
        lastClient: ws.lastClient,
        expiresAt: ws.expiresAt,
        fileCount: ws.fileCount,
        maxFiles: ws.maxFiles,
        rawBytes: ws.rawBytes,
        maxRawBytes: ws.maxRawBytes,
        debounceMs: ws.debounceMs,
        filesJson: JSON.stringify(ws.files || []),
      };
    });

    this.on('saveMyAbapWorkspace', async (req) => {
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');

      let files;
      try {
        files = JSON.parse(String(req.data?.filesJson ?? ''));
      } catch {
        return {
          ok: false,
          revision: 0,
          fileCount: 0,
          rawBytes: 0,
          compressedBytes: 0,
          isCustomized: false,
          expiresAt: null,
          conflict: false,
          currentRevision: null,
          lastClient: null,
          ephemeralFallback: false,
          errorCode: 'invalid_files',
          message: 'filesJson must be valid JSON.',
        };
      }

      const res = await saveAbapWorkspace(dbUser.ID, {
        files,
        expectedRevision: req.data?.expectedRevision,
        client: 'web-ide',
        starterId: req.data?.starterId,
        activeFile: req.data?.activeFile,
      });

      return {
        ok: res.ok,
        revision: res.revision,
        fileCount: res.fileCount,
        rawBytes: res.rawBytes,
        compressedBytes: res.compressedBytes,
        isCustomized: res.isCustomized,
        expiresAt: res.expiresAt,
        conflict: res.conflict,
        currentRevision: res.currentRevision,
        lastClient: res.lastClient,
        ephemeralFallback: res.ephemeralFallback,
        errorCode: res.errorCode,
        message: res.message,
      };
    });

    this.on('keepAliveMyAbapWorkspace', async (req) => {
      const dbUser = await resolveDbUserScoped(req, ['ID']);
      if (!dbUser) {
        return { ok: false, expiresAt: null, expiryWarningSentAt: null };
      }
      return keepAliveAbapWorkspace(dbUser.ID);
    });

    this.on('resetMyAbapWorkspace', async (req) => {
      const dbUser = await getOrProvisionDbUser(req, { sapId: resolveUserSapId(req.user) }, ['ID']);
      if (!dbUser) return req.reject(401, 'Unauthenticated');
      const res = await resetAbapWorkspace(dbUser.ID, { notifyAdt: true });
      return {
        ok: res.ok,
        revision: res.revision,
        fileCount: res.fileCount,
        rawBytes: res.rawBytes,
        expiresAt: res.expiresAt,
        filesJson: res.filesJson,
      };
    });

    await super.init();
  }

  /**
   * Look up the user's current (non-SUPERSEDED) attempt number for a tutorial.
   * Returns 1 when no live TUTORIAL row exists yet — matches the schema default
   * and lets first-time users / new resets count their fresh attempt as 1.
   *
   * Used by Task 6 (#600) — getProgress, _getProgressForTutorial — to scope
   * step counts to the current attempt and ignore SUPERSEDED rows from prior
   * attempts.
   */
  async _getCurrentTutorialAttempt(dbUser, tutorial) {
    const { TaskRecords: dbTaskRecords } = cds.entities('com.sap.developers.ims');
    const row = await SELECT.one
      .from(dbTaskRecords)
      .columns('attemptNumber')
      .where({
        user_ID: dbUser.ID,
        taskLegacyId: tutorial.legacyId,
        taskType: 'TUTORIAL',
        status: { '!=': 'SUPERSEDED' },
      });
    return row?.attemptNumber ?? 1;
  }

  async _updateTutorialProgress(dbUser, tutorial, db) {
    const { Steps: dbSteps, TaskRecords: dbTaskRecords } =
      cds.entities('com.sap.developers.ims');

    const steps = await SELECT.from(dbSteps).where({ tutorial_ID: tutorial.ID });
    // [tutorial-step-pacing] Tutorial completion requires only NON-optional
    // steps (spec "Optional steps"). Exclude optional stepOrders' legacyIds
    // from the denominator set so (a) the required-step total shrinks by the
    // same amount as stepCount below, and (b) a reader who skips an optional
    // step is never short a completion record for it.
    const optionalStepNumbers = parseOptionalSteps(tutorial.optionalSteps);
    const requiredSteps = optionalStepNumbers.size > 0
      ? steps.filter(s => !optionalStepNumbers.has(s.stepOrder))
      : steps;
    const stepLegacyIds = requiredSteps.map(s => s.legacyId);

    // Look up the user's CURRENT (non-SUPERSEDED) TUTORIAL task record first
    // so we can scope step counts + new row inserts to its attemptNumber.
    // Without the SUPERSEDED filter we'd risk reviving a historical row and
    // miscounting step completions across attempts. See issue #600 Task 5.
    const existing = await SELECT.one.from(dbTaskRecords).where({
      user_ID: dbUser.ID,
      taskLegacyId: tutorial.legacyId,
      taskType: 'TUTORIAL',
      status: { '!=': 'SUPERSEDED' },
    });
    const currentAttempt = existing?.attemptNumber ?? 1;

    const completedStepRecords = await SELECT.from(dbTaskRecords).where({
      user_ID: dbUser.ID,
      taskType: 'STEP',
      status: 'COMPLETED',
      taskLegacyId: { in: stepLegacyIds },
      attemptNumber: currentAttempt,
    });

    // Prefer the authoritative stepCount from the parsed tutorial frontmatter
    // (set by publish-content). The DB Step row count is unreliable as a
    // denominator because completeStep lazily inserts Step rows, so the count
    // grows with each user click and a partially-completed tutorial can flip
    // to 100% before publish-content has populated the rest of the steps.
    // Fallback to DB count only when stepCount is null (e.g. tests, or
    // tutorials published before this column existed). See issue #89.
    const totalSteps = (typeof tutorial.stepCount === 'number' && tutorial.stepCount > 0)
      ? tutorial.stepCount - optionalStepNumbers.size
      : requiredSteps.length;

    const { progress, status } = calculateTutorialProgress(
      completedStepRecords, totalSteps
    );

    if (existing) {
      const priorStatus = existing.status;
      await UPDATE(dbTaskRecords, existing.ID).set(stampSubmissionId({
        progress, status,
        completionDate: status === 'COMPLETED' ? new Date().toISOString() : existing.completionDate
      }, existing));
      // PROD-only auto-send: fire on the edge → COMPLETED (not on repeat saves
      // of an already-complete tutorial). Re-read to hand the client the
      // persisted row (legacyId etc.). Gated + non-throwing inside the helper.
      if (status === 'COMPLETED' && priorStatus !== 'COMPLETED') {
        const [completed] = await SELECT.from(dbTaskRecords).where({ ID: existing.ID });
        await maybeAutoSendCompletion({ record: completed, priorStatus, db });
      }
    } else {
      const newLegacyId = await getNextLegacyId('TaskRecords', db);
      await INSERT.into(dbTaskRecords).entries(stampSubmissionId({
        user_ID: dbUser.ID,
        taskLegacyId: tutorial.legacyId,
        taskType: 'TUTORIAL',
        status, progress,
        // Stamp completionDate when a NEW row lands directly in COMPLETED — the
        // single-step-tutorial case (stepCount=1: one completeStep → 100% →
        // straight to COMPLETED with no prior IN_PROGRESS row). Without this the
        // row is COMPLETED with a null completionDate, and any date-windowed
        // consumer drops it: the Devtoberfest gameboard's withinWindow guard
        // excludes null-date completions (can't prove in-window), so single-step
        // tutorials scored 0 in the arcade while the schedule counted them
        // (issue: scavenger-hunt 3,000-pt arcade/schedule mismatch). The UPDATE
        // branch above already stamps it; this mirrors that + createTaskRecord.
        completionDate: status === 'COMPLETED' ? new Date().toISOString() : null,
        titleSnapshot: tutorial.title,
        legacyId: newLegacyId,
        attemptNumber: currentAttempt,
      }));
      // New row that lands directly in COMPLETED (single-step tutorial): treat
      // as a fresh completion (priorStatus null → not previously complete).
      if (status === 'COMPLETED') {
        const [completed] = await SELECT.from(dbTaskRecords).where({ legacyId: newLegacyId });
        await maybeAutoSendCompletion({ record: completed, priorStatus: null, db });
      }
    }

    // Recompute parent group(s)/mission(s) from the user's completion state.
    // Never throws (wrapped internally); covers completion AND regression.
    await rollUpParentsForCompletion({
      dbUser,
      task: { taskType: 'TUTORIAL', taskLegacyId: tutorial.legacyId, tutorialId: tutorial.ID },
      db,
    });
  }

  async _getProgressForTutorial(dbUser, tutorial, db) {
    const { Steps: dbSteps, TaskRecords: dbTaskRecords } =
      cds.entities('com.sap.developers.ims');

    const steps = await SELECT.from(dbSteps).where({ tutorial_ID: tutorial.ID });
    const stepLegacyIds = steps.map(s => s.legacyId);

    // Scope to the user's current (non-SUPERSEDED) attempt; ignores prior-
    // attempt SUPERSEDED step rows. See issue #600 Task 6.
    const currentAttempt = await this._getCurrentTutorialAttempt(dbUser, tutorial);
    const completedStepRecords = await SELECT.from(dbTaskRecords).where({
      user_ID: dbUser.ID,
      taskType: 'STEP',
      status: 'COMPLETED',
      taskLegacyId: { in: stepLegacyIds },
      attemptNumber: currentAttempt,
    });

    const completedSteps = completedStepRecords
      .map(r => {
        const step = steps.find(s => s.legacyId === r.taskLegacyId);
        return step?.stepOrder;
      })
      .filter(Boolean)
      .sort((a, b) => a - b);

    const points = completedSteps.length * 10;
    return { completedSteps, points };
  }
}
