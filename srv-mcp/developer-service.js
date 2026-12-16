// srv-mcp/developer-service.js
//
// Thin handler for the authenticated MCP module.
//
// 5 READ tools: run locally via @tutorials/mcp handlers (self-contained SELECTs
// on shared HANA).
//
// 2 WRITE tools (complete_step, reset_tutorial_progress): forward to the deployed
// main tutorials-srv via the MainDeveloperService remote binding (Option A).
// Best-effort: if the remote service is unreachable, returns 503 gracefully;
// never crashes the srv-mcp process.
//
// Write-forward trust model (#1105 C1):
//   1. srv-mcp reads the developer's SAP ID from THEIR MCP token via resolveUserSapId.
//   2. srv-mcp calls main-srv with a CC token (from tutorials-xsuaa) + actingSapId.
//   3. main-srv accepts actingSapId ONLY on completeStepFor/resetTutorialProgressFor
//      actions gated by the InternalWrite scope (CC-only, never a browser user).
//   → Per-developer attribution is preserved; no IDOR.
//
// CC token source (Step F resolution): srv-mcp binds ONLY tutorials-xsuaa for
// inbound MCP-token validation (mcp-remote does authorization_code + PKCE against
// its default confidential client, secret omitted — a standalone public -mcp
// instance is not provisionable on the XSUAA `application` plan). The outbound
// client-credentials token (carrying the
// InternalWrite scope) is obtained from a BTP Destination — NOT a second XSUAA
// binding — because CAP Node.js has no equivalent of Java's
// `cds.security.xsuaa.binding` to disambiguate two bound XSUAA instances. The
// destination `tutorials-main-srv-api` (OAuth2ClientCredentials) supplies the main
// tutorials-srv /api URL + the CC token minted against tutorials-xsuaa; the Cloud
// SDK (@sap-cloud-sdk/connectivity) resolves it at runtime from the bound
// Destination Service. No client secret lives in source — the destination is
// created/managed in the BTP cockpit (see task-18-report.md §Step F).
//
// Remote binding: cds.requires.MainDeveloperService.credentials.destination =
// 'tutorials-main-srv-api' (hybrid + production); local dev falls back to a plain url.
//
// (#1105 Task 18 — srv-mcp C1 write-forward trust model)

import cds from '@sap/cds';

import {
  handleGetMyTutorials,
  handleGetMyMissions,
  handleGetMyEvents,
  handleGetMyCompletedSteps,
  handleGetTutorialStep,
  handleGetMyOwnedTutorials,
  handleGetMyTutorialFeedback,
  handleCheckSlugAvailable,
  handleSearchTaxonomyTags,
  handleGetMyMemories,
  handleManageMyMemories,
} from './lib/mcp-developer-tools.js';

// Workspace-first shim for resolveUserSapId — mirrors srv/lib/resolve-db-user.js.
// In local dev, resolves from the @tutorials/core workspace package;
// at CF deploy time, falls back to the bundled core.bundle.mjs.
// Do NOT import from both sources (split-module-state).
let resolveUserSapId;
let pinResolvedUser;
let isFlagEnabled;
try {
  ({ resolveUserSapId, pinResolvedUser } = await import('@tutorials/core/resolve-db-user.js'));
  ({ isFlagEnabled } = await import('@tutorials/core/feature-flags/db-flags.js'));
} catch {
  ({ resolveUserSapId, pinResolvedUser, isFlagEnabled } = await import('./lib/_shared/core.bundle.mjs'));
}

const LOG = cds.log('srv-mcp');

export default class McpDeveloperService extends cds.ApplicationService {

  async init() {
    // Tiered identity resolution (#2552). Runs AFTER CAP auth (req.user populated)
    // and BEFORE every handler. pinResolvedUser walks the three-tier resolver:
    // Tier 1 — XSUAA/IAS tokens with a sapId attribute (fast path, no DB);
    // Tier 2 — sapId fast-path with self-heal link;
    // Tier 3 — trusted-token email match for IAS social users (no SAP ID).
    // Pins resolved attrs (sapId / dbUserId) onto req.user so synchronous
    // resolveUserSapId calls in READ handlers get the right identity. Fail-open:
    // an unresolvable identity leaves the context unpinned; each handler's own
    // null/anonymous guard then rejects with 401.
    this.before('*', async (req) => {
      try {
        await pinResolvedUser(req.user);
      } catch (err) {
        LOG.warn('[srv-mcp] identity pin failed:', err?.message ?? err);
        // Non-fatal: fall through unpinned; handler null-guards still apply.
      }
    });

    // --- 5 READ tools — local SELECTs via @tutorials/mcp handlers ---

    this.on('get_my_tutorials',         handleGetMyTutorials);
    this.on('get_my_missions',          handleGetMyMissions);
    this.on('get_my_events',            handleGetMyEvents);
    this.on('get_my_completed_steps',   handleGetMyCompletedSteps);
    this.on('get_tutorial_step',        handleGetTutorialStep);
    this.on('get_my_owned_tutorials',   handleGetMyOwnedTutorials);
    this.on('get_my_tutorial_feedback', handleGetMyTutorialFeedback);
    this.on('check_slug_available',     handleCheckSlugAvailable);
    this.on('search_taxonomy_tags',     handleSearchTaxonomyTags);
    this.on('get_my_memories',          handleGetMyMemories);

    // --- 2 WRITE tools — forward to main tutorials-srv via remote binding ---

    // NOTE (#2552): write-forward tools require a canonical sapId as actingSapId
    // for the main-srv InternalWrite contract. A no-sapId (social) user resolves
    // for READS (via attr.dbUserId) but cannot write-forward yet → 401. Known
    // limitation, tracked for a follow-up main-srv actingId contract.

    this.on('complete_step', async (req) => {
      const lcSlug = String(req.data.slug || '').toLowerCase();
      const { Tutorials } = cds.entities('com.sap.developers.ims') ?? {};
      if (Tutorials && lcSlug) {
        const tutRows = await SELECT.from(Tutorials).columns('status', 'visibility').where`LOWER(slug) = ${lcSlug}`;
        const tut = tutRows?.find(r => (r.status ?? r.STATUS) !== 'INACTIVE') ?? tutRows?.[0] ?? null;
        if ((tut?.visibility ?? tut?.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease')) {
          return req.reject(404, `Tutorial not found: ${lcSlug}`);
        }
      }
      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actorToken = req.user.authInfo?.token?.jwt;
        const actingOwnerId = req.user.attr?.dbUserId;
        if (!actorToken || !actingOwnerId) return req.reject(403, 'Verified actor required.');
        return forwardWriteToMainSrv('completeStepFor', { actingOwnerId, actorToken, slug: req.data.slug, stepNumber: req.data.stepNumber }, req);
      }
      const actingSapId = resolveUserSapId(req.user);
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(401, 'Unauthenticated — cannot resolve developer SAP ID from MCP token');
      }
      return forwardWriteToMainSrv('completeStepFor', {
        actingSapId,
        slug: req.data.slug,
        stepNumber: req.data.stepNumber,
      }, req);
    });

    this.on('reset_tutorial_progress', async (req) => {
      const lcSlug = String(req.data.slug || '').toLowerCase();
      const { Tutorials } = cds.entities('com.sap.developers.ims') ?? {};
      if (Tutorials && lcSlug) {
        const tutRows = await SELECT.from(Tutorials).columns('status', 'visibility').where`LOWER(slug) = ${lcSlug}`;
        const tut = tutRows?.find(r => (r.status ?? r.STATUS) !== 'INACTIVE') ?? tutRows?.[0] ?? null;
        if ((tut?.visibility ?? tut?.VISIBILITY) === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease')) {
          return req.reject(404, `Tutorial not found: ${lcSlug}`);
        }
      }
      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actorToken = req.user.authInfo?.token?.jwt;
        const actingOwnerId = req.user.attr?.dbUserId;
        if (!actorToken || !actingOwnerId) return req.reject(403, 'Verified actor required.');
        return forwardWriteToMainSrv('resetTutorialProgressFor', { actingOwnerId, actorToken, slug: req.data.slug }, req);
      }
      const actingSapId = resolveUserSapId(req.user);
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(401, 'Unauthenticated — cannot resolve developer SAP ID from MCP token');
      }
      return forwardWriteToMainSrv('resetTutorialProgressFor', {
        actingSapId,
        slug: req.data.slug,
      }, req);
    });

    // #3476 — Joule Memory write-forward via MainDeveloperService.manageDeveloperMemoryFor
    this.on('manage_my_memories', (req) => handleManageMyMemories(req, async (r, parsed) => {
      // Fail fast with 503 when Joule Memory is disabled platform-wide (main-srv also enforces).
      // `clear_all` is exempt so developers always retain data-erasure rights.
      if (parsed.action !== 'clear_all') {
        const { ChatSettings } = cds.entities('com.sap.developers.ims') ?? {};
        if (ChatSettings) {
          const cfg = await SELECT.one.from(ChatSettings).columns('memoryEnabled');
          if (!cfg?.memoryEnabled) {
            return r.reject(503, 'Joule Memory is currently disabled.');
          }
        }
      }

      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actorToken = r.user.authInfo?.token?.jwt;
        const actingOwnerId = r.user.attr?.dbUserId;
        if (!actorToken || !actingOwnerId) return r.reject(403, 'Verified actor required.');
        return forwardWriteToMainSrv('manageDeveloperMemoryFor', {
          actingOwnerId,
          actorToken,
          action: parsed.action,
          category: parsed.category ?? null,
          content: parsed.content ?? null,
          memoryId: parsed.memoryId ?? null,
        }, r, { serviceLabel: 'memory', passClientErrors: true });
      }

      const actingSapId = resolveUserSapId(r.user);
      if (!actingSapId || actingSapId === 'anonymous') {
        return r.reject(401, 'Unauthenticated — cannot resolve developer SAP ID from MCP token');
      }

      return forwardWriteToMainSrv('manageDeveloperMemoryFor', {
        actingSapId,
        action: parsed.action,
        category: parsed.category ?? null,
        content: parsed.content ?? null,
        memoryId: parsed.memoryId ?? null,
      }, r, { serviceLabel: 'memory', passClientErrors: true });
    }));

    // #3477 Step 5 — Prompt Optimizer AI synthesis forward via MainDeveloperService.optimizeSapPromptFor.
    // tutorials-srv-mcp intentionally does not bind tutorials-aicore.
    this.on('optimize_sap_prompt', async (req) => {
      if (!isFlagEnabled('PROMPT_OPTIMIZER_ENABLED')) {
        return req.reject(503, 'Prompt Optimizer is currently disabled.');
      }

      const rawPrompt = String(req.data?.prompt || '').trim();
      if (!rawPrompt) {
        return req.reject(400, 'Prompt cannot be empty.');
      }

      const basePayload = {
        prompt: req.data.prompt,
        targetRuntime: req.data.targetRuntime ?? 'coding-agent',
        domains: req.data.domains ?? null,
        pillars: req.data.pillars ?? null,
        guardrails: req.data.guardrails ?? null,
        includeDeveloperMemory: Boolean(req.data.includeDeveloperMemory),
        jouleWizardJson: req.data.jouleWizardJson ?? null,
      };

      if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
        const actorToken = req.user.authInfo?.token?.jwt;
        const actingOwnerId = req.user.attr?.dbUserId;
        if (!actorToken || !actingOwnerId) return req.reject(403, 'Verified actor required.');
        return forwardWriteToMainSrv(
          'optimizeSapPromptFor',
          { actingOwnerId, actorToken, ...basePayload },
          req,
          { serviceLabel: 'prompt-optimizer', passClientErrors: true },
        );
      }

      const actingSapId = resolveUserSapId(req.user);
      if (!actingSapId || actingSapId === 'anonymous') {
        return req.reject(401, 'Unauthenticated — cannot resolve developer SAP ID from MCP token');
      }

      return forwardWriteToMainSrv(
        'optimizeSapPromptFor',
        { actingSapId, ...basePayload },
        req,
        { serviceLabel: 'prompt-optimizer', passClientErrors: true },
      );
    });

    await super.init();
  }
}

/**
 * Forward a write action to the deployed main tutorials-srv via the
 * MainDeveloperService remote binding. Uses the `completeStepFor` /
 * `resetTutorialProgressFor` actions which are gated by the InternalWrite scope
 * and accept an explicit `actingSapId` for per-developer attribution.
 *
 * Best-effort: wraps the remote connect/send in try/catch; if the remote service
 * is unreachable (connection refused, ETIMEDOUT, network partition) the handler
 * returns a graceful 503 rather than letting an unhandled error propagate.
 *
 * @param {string} event   - The *For action name on MainDeveloperService
 *   (e.g. 'completeStepFor', 'resetTutorialProgressFor').
 * @param {object} payload - Action payload including actingSapId.
 * @param {object} req     - CAP request object (provides req.reject).
 *
 * NOTE: mainSrv.send(event, payload) is the correct OData-V4 remote action call.
 * The old pattern mainSrv.send({event, data, user}) is incorrect — `user` is not
 * a supported key and CAP ignores it. The actingSapId travels in the action payload.
 *
 * The outbound request carries a client-credentials token (InternalWrite scope)
 * sourced from the `tutorials-main-srv-api` BTP Destination via the Cloud SDK —
 * see the module header. Until that destination is created in the target env, the
 * connect/send throws and this handler returns a graceful 503.
 */
/**
 * Distinguish genuine CAP/OData application-level 400/404 errors (e.g. Memory
 * not found, invalid argument) from raw HTTP transport/destination-routing 404s
 * (e.g. HTML or plain-text CF router 404s), which must degrade gracefully to 503.
 */
export function isODataApplicationClientError(err) {
  const status = Number(err?.status ?? err?.statusCode ?? err?.reason?.response?.status ?? err?.code);
  if (status !== 400 && status !== 404) return false;
  const resp = err?.reason?.response ?? err?.response;
  if (resp) {
    const ct = String(resp.headers?.['content-type'] ?? resp.headers?.['Content-Type'] ?? '').toLowerCase();
    const body = resp.data ?? resp.body;
    if (ct && !ct.includes('application/json')) return false;
    if (typeof body === 'string') return false;
    return Boolean(body && typeof body === 'object' && body.error && typeof body.error === 'object');
  }
  if (typeof err?.message === 'string' && /^\s*</.test(err.message)) return false;
  return Boolean(err?.status === status || err?.statusCode === status || err?.code === status);
}

async function forwardWriteToMainSrv(event, payload, req, { serviceLabel = 'progress', passClientErrors = false } = {}) {
  try {
    const mainSrv = await cds.connect.to('MainDeveloperService');
    const result = await mainSrv.send(event, payload);
    return result;
  } catch (err) {
    if (passClientErrors && isODataApplicationClientError(err)) {
      const status = Number(err?.status ?? err?.statusCode ?? err?.reason?.response?.status ?? err?.code);
      const odataMsg =
        err?.reason?.response?.data?.error?.message ??
        err?.response?.data?.error?.message ??
        err?.message ??
        'Request failed';
      return req.reject(status, odataMsg);
    }
    if (['capture', 'strict'].includes(process.env.PROVIDER_PRINCIPAL_MODE)) {
      LOG.warn('[srv-mcp] verified actor forwarding unavailable');
      return req.reject(503, `${serviceLabel} service temporarily unavailable`);
    }
    LOG.warn(`[srv-mcp] forward to main-srv failed (${event}):`, err.message ?? err);
    return req.reject(503, `${serviceLabel} service temporarily unavailable`);
  }
}
