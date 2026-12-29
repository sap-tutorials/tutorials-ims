import cds from '@sap/cds';
import { principalPolicyMiddleware, principalAuthMiddleware } from './lib/principal-policy.js';
import { registerAssociationBoundaryGuards } from './lib/cqn-association-boundary-guard.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripPrecompiledPluginRoots } from './lib/strip-precompiled-plugin-roots.js';
import { resolveSecret } from './lib/secret-resolver.js';
import { verifyServiceRequest } from './lib/abap-workspace-hmac.js';
import { getWorkspace as getAbapWorkspaceInternal, saveWorkspace as saveAbapWorkspaceInternal } from './lib/abap-workspace-store.js';
import { mediaAccess } from './lib/media-access.js';
import imageStore from './lib/image-store.cjs';
import { bustPublishedConceptsCache } from './lib/kg-published-concepts-cache.js';

import { autoPurgeOnce } from './lib/purge-stale-changelog.js';
import { resolveDeployEnvironment } from './lib/deploy-environment.js';
import { versionHandler } from './lib/version-handler.js';
import { homepagePreviewHandler } from './routes/homepage-preview.js';
import { qrcodeHandler } from './lib/qrcode-handler.js';
import { prizeBarcodeHandler } from './lib/prize-barcode-handler.js';
import { buildCatalogHandler } from './lib/build-catalog.js';
import { loadTechEdFeed } from './lib/teched-feed.js';
import { buildConceptsHandler } from './lib/build-concepts.js';
import { buildTopicClustersHandler } from './lib/build-topic-clusters.js';
import { buildTopicsGalleryHandler } from './lib/build-topics-gallery.js';
import { exploreDataHandler } from './lib/build-explore-data.js';
import { titlePathToMdFormat } from './lib/tag-md-format.js';
import { getSemaphoreMdMap } from './lib/semaphore-tags.js';
import { clustersDataHandler } from './lib/build-clusters-data.js';
import { graphPathHandler } from './lib/graph-path-route.js';
import { graphNodeDetailHandler } from './lib/graph-node-detail-route.js';
import { coCompletionsHandler } from './lib/co-completion.js';
import { recommendationsHandler } from './handlers/recommendations.js';
import { navigatorCatalogHandler, invalidateNavigatorCache } from './lib/navigator-catalog.js';
import { breadcrumbContextHandler } from './lib/breadcrumb-context.js';
import { missionDetailHandler } from './lib/branch/mission-detail.js';
import { decideHandler } from './lib/branch/decide.js';
import { getTagLabelMap } from './lib/tag-label-map.js';
import { myProgressHandler } from './lib/my-progress-handler.js';
import { basicAuthMiddleware } from './lib/tech-user-auth.js';
import { contentAuthMiddleware, contentStagingOrPublishAuthMiddleware, publishHandler, serveHandler, markdownServeHandler, pageServeHandler, authorServeHandler, advocateServeHandler, hashesHandler, sourceHashesHandler, excludedSlugsHandler, navHandler, preReleaseNavHandler, rollbackHandler, orphanPurgeHandler, invalidateRenderCache, beginHandler, appendHandler, commitHandler, abortHandler, pipelineLogFailureHandler, quarantineIngestHandler, snippetDepsHandler } from './lib/content-store.js';
import { recordPublishMonitorEvent } from './lib/publish-monitor.js';
import { imageSourceHandler } from './lib/image-source-handler.js';
import { imageIngestHandler } from './lib/image-ingest-handler.js';
import { attachmentSourceHandler } from './lib/attachment-source-handler.js';
import { attachmentIngestHandler } from './lib/attachment-ingest-handler.js';
import { bumpCacheGeneration } from './lib/content-cache-coherence.js';
import { conceptsIndexHandler } from './lib/concept-list-page.js';
import { puzzlePageHandler, puzzleIndexHandler } from './lib/puzzle-page.js';
import { renderConceptsHandler } from './lib/publish-concepts.js';
import { renderTopicsHandler } from './lib/publish-topics.js';
import { renderChannelsHandler } from './lib/publish-channels.js';
import { buildTopicsTreeHandler, buildTopicDetailHandler } from './lib/build-topics.js';
import { buildChannelDetailPayload } from './lib/build-channel-detail.js';
import { mediaDietMyPicksLogic } from './lib/media-diet-picks.js';
import { enforceIdCap, buildOpml, buildBookmarksHtml } from './lib/media-diet-export.js';
import { topicsIndexHandler } from './lib/topic-list-page.js';
import { resolveTopicBySlug } from './lib/topics-query.js';
import { repoCatalogReadHandler, repoCatalogWriteHandler } from './lib/repo-catalog.js';
import { modelJsonHandler } from './lib/model-json-handler.js';
import { kgStatsHandler } from './routes/kg-stats.js';
import * as advocatesPublic from './routes/advocates-public.js';
import * as devtoberfestPublic from './routes/devtoberfest-public.js';
import * as eventLogoPublic from './routes/event-logo-public.js';
import * as devtoberfestSchedule from './routes/devtoberfest-schedule.js';
import * as techedIcal from './routes/teched-ical.js';
import * as techedPublic from './routes/teched-public.js';
import * as devtoberfestScheduleCheck from './routes/devtoberfest-schedule-check.js';
import * as devtoberfestAuth from './routes/devtoberfest-auth.js';
import * as devtoberfestCatGame from './routes/devtoberfest-cat-game.js';
import * as alertsPublic from './routes/alerts-public.js';
import * as deployEvents from './routes/deploy-events.js';
import { invalidate as invalidateAlertsCache } from './lib/alerts-cache.js';
import { resolveUser, captureUserMiddleware } from './lib/resolve-user.js';
import { patMiddleware, pinPatUserToContext } from './lib/mcp-pat-middleware.js';
import makeComposeRouter, { flags as mcpFlags } from './lib/mcp-compose-router.js';
import { buildMcpManifest } from './mcp/mcp-manifest.js';
import { isFlagEnabled } from './lib/feature-flags/db-flags.js';
import { buildSystemPrompt } from './lib/chat-context.js';
import { createRateLimiter, RateLimitError } from './lib/chat-rate-limit.js';
import { createIpRateLimiter, ipRateLimitMiddleware } from './lib/ip-rate-limit.js';
import { clientIpFrom } from './lib/trusted-client-ip.js';
import { register as registerRateLimit } from './lib/rate-limit/register.js';
import { register as registerInputValidation } from './lib/input-validation/register.js';
import { streamChat } from './lib/chat-orchestrator.js';
import { buildChatInvocation } from './lib/chat-invocation.js';
import { computeEmbeddingStats } from './lib/embedding-stats.js';
import { registerExportsBridge, wireExportsBridge } from './exports/express-bridge.js';
import { exportSelectQueryHandler } from './lib/analytics-export-handler.js';
import { makeCodeCheckHandler } from './lib/code-check-handler.js';
import { defaultCallModel } from './lib/code-check-llm.js';
import { defaultLoadStepText } from './lib/code-check-step-loader.js';
import { defaultScanSubmission } from './lib/malware-scanner.js';
import { codeCheckSpecPublishHandler } from './lib/code-check-spec-publish.js';
import { assertSpecPublishHandler } from './lib/assert-spec-publish.js';
import { publishValidateAnswerSpecs } from './lib/validate-answer-spec-publish.js';
import { publishChallengeAnswers } from './lib/challenge-answer-publish.js';
import { publishContributors, publishContributorsBulk, contributorHashesHandler } from './lib/contributors-publish.js';
import {
  publishValidationRules,
  publishValidationRulesBulk,
  validationRuleHashesHandler,
  stagedRulesVrSlugsHandler,
  discardStagedRulesVrHandler,
} from './lib/validation-rules-publish.js';
import {
  checkValidationRuleHandler,
  checkValidationRuleQaHandler,
} from './lib/check-validation-rule-handler.js';
import { resolveSearchSettings } from './lib/runtime-config/search-settings.js';
import { resolveTenantSettings } from './lib/runtime-config/tenant-settings.js';
import { makeValidateAnswerHandler } from './lib/validate-answer-handler.js';
import { defaultLoadQuestion } from './lib/validate-answer-question-loader.js';
import { defaultLoadGradingContext } from './lib/grading-context-loader.js';
import { makeChallengeGradeHandler } from './lib/challenge-grade-handler.js';
import { defaultLoadChallengeAnswer } from './lib/challenge-grade-question-loader.js';
import { scheduleRebuild, checkFeatureFlag as checkRebuildTriggerFeatureFlag } from './lib/rebuild-trigger.js';
import { classifyRebuildMode, resolveSlugForEntity, resolveSlugsForTagRename, TAG_REVERSE_LOOKUP_CAP } from './lib/_classify-rebuild-mode.js';
import { handleUIEvent, checkFeatureFlag as checkUIEventFeatureFlag } from './lib/ui-event-handler.js';
import { provisionDbUser, resolveDbUser, resolveUserSapId, emailFromUser, pinResolvedUser, issuerSubjectFromUser } from './lib/resolve-db-user.js';
import { registerMigrationModeHandler } from './lib/migration-mode.js';
import { decodeBase64Upload } from './lib/decode-base64-upload.js';
import { uploadAndUpsertAdvocatePhoto } from './lib/advocate-photo-upsert.js';
import { renderMarkdown } from './lib/markdown.js';
import {
  decodeVsixBase64Upload,
  uploadSageReleaseAsset,
  getSageReleaseStream,
  normalizeSageVersion,
} from './lib/sage-release-store.js';
import { createCachedSageVersionEvaluator } from './lib/sage-version.js';
import { uploadPetSubmission, decodePhotoUpload } from './lib/petoberfest-upload.js';
import { fetchPetPhoto } from './lib/petoberfest-photo-store.js';
import { installDbWrap } from './lib/metrics-db-wrap.js';
import { wireDraftIntegrityPreflight } from './lib/draft-integrity-preflight.js';
import { isSchedulerReady, computeReadiness, dbPingSql } from './lib/scheduler-ready.js';
import './graphql-config.js';
import { makeA2aRouter } from './lib/a2a/rpc-router.js';
import { a2aIasAuthMiddleware } from './lib/a2a/ias-auth-mw.js';
import { buildAgentCard } from './lib/a2a/agent-card.js';
import { resolveA2aSettings } from './lib/runtime-config/a2a-settings.js';
import { provenanceHandler, jwksHandler } from './lib/provenance-handlers.js';
import { skillBundleHandler } from './lib/skill-bundle.js';

// #1182 — cds-caching resolve-guard fix. This module is evaluated by cds-serve
// AFTER `await cds.plugins` (so the cds-caching plugin has already pushed its
// `db/cache-store` + `db/statistics` roots into cds.env.roots under store:'cds'
// + metrics) but BEFORE cds-serve resolves the model (`await cds.load('*')` at
// @sap/cds/server.js:51). When a precompiled srv/csn.json is present (CF
// production), those plugin roots would tip CF's resolve-guard past
// `files.length === 1`, forcing a re-merge of every requires[].model onto the
// already-complete csn → "Duplicate definition" crash-loop (#1179 revert / #1182).
// The cds_caching entities are baked into srv/csn.json by the build task, so the
// runtime push is redundant there — we strip it. No-op in hybrid `cds watch` (no
// precompiled csn → roots kept for source compilation) and in dev/unit
// (store:'memory' → nothing pushed).
//
// WHY module-eval and NOT `cds.on('bootstrap')`: bootstrap does fire before
// model resolution (server.js:41 emit → :51 load), so a handler there would also
// work for the normal `cds serve` path. But the 'bootstrap' event is emitted ONLY
// by @sap/cds/server.js — a bare `cds.serve(...)` / `cds.load('*')` that bypasses
// cds.server never emits it (verified). Running at module-eval time ties the strip
// to server.js being imported, which is the same trigger cds-serve uses, without
// depending on the lifecycle event actually firing. Verified end-to-end: the
// hybrid boot test (test/hybrid/caching-cds-store-boot.test.js) and the CF-boot
// simulation both exercise this path.
{
  const { stripped } = stripPrecompiledPluginRoots(cds);
  if (stripped.length) {
    cds.log('caching').info(
      `#1182: stripped ${stripped.length} cds-caching-injected model root(s) — precompiled csn present, entities already baked in; guard preserved`,
    );
  }
}


// Late-bound POST /chat/stream handler. Registered in 'bootstrap' (before CAP
// mounts ChatService at /chat, which would otherwise swallow /chat/stream as
// an OData resource path). Set in 'served' once cds.middlewares are ready.
let chatStreamHandler = (req, res) => res.status(503).json({ error: 'service_starting' });

// Late-bound POST /a2a handler. Same pattern as chatStreamHandler — registered
// in 'bootstrap' before CAP mounts A2aService at /a2a, wired in 'served'. (#1220)
let a2aHandler = (req, res) => res.status(503).json({ jsonrpc: '2.0', error: { code: -32603, message: 'A2A not ready' }, id: req.body?.id ?? null });

// Same late-bound pattern for GET /admin/embeddings/stats. AdminService mounts
// at /admin, so its OData router would otherwise parse 'embeddings/stats' as
// resource AdminService.embeddings and return "Invalid resource path".
let embeddingsStatsHandler = (req, res) => res.status(503).json({ error: 'service_starting' });

// Late-bound router for AnalyticsService at /admin/analytics. AdminService's
// OData adapter is mounted at /admin and would otherwise intercept all
// /admin/analytics/* requests, returning "Invalid resource path AdminService.analytics".
// By reserving /admin/analytics/* here (before cds.serve mounts AdminService),
// express routes the longer prefix to this stub first. In 'served' we wire this
// variable to the real AnalyticsService OData adapter router so requests are
// handled correctly rather than falling through to AdminService.
let analyticsOdataRouter = (req, res, next) => res.status(503).json({ error: 'service_starting' });

// Late-bound router for DataPrivacyService at /admin/data-privacy. Same trap as
// /admin/analytics above: AdminService's OData adapter is mounted at /admin and
// would otherwise intercept /admin/data-privacy/* requests, returning
// "Invalid resource path AdminService.data-privacy". By reserving the longer
// /admin/data-privacy/* prefix here (before cds.serve mounts AdminService),
// express routes it to this stub first; in 'served' we wire this variable to the
// real DataPrivacyService OData adapter router (#977).
let dataPrivacyOdataRouter = (req, res, next) => res.status(503).json({ error: 'service_starting' });

// #805 — Late-bound Express handler for /admin/metrics/live. Same trap as
// /admin/analytics/* above: AdminService's OData adapter mounts at /admin
// and would otherwise intercept as "Invalid resource path AdminService.metrics.live".
// The stub returns 503 during boot; the third cds.on('served') handler
// (at bottom of this file) wires the real handler.
let metricsLiveHandler = (req, res) => res.status(503).json({ error: 'service_starting' });

// Per-request scope used by POST /feedback/submit to thread the originating
// client IP from the express handler to a srv.before('submitTutorialFeedback')
// hook. CAP 9.9.1 strictly validates action arguments and rejects unknown
// properties, so we cannot pass _clientIp on the action payload directly;
// AsyncLocalStorage gives us a request-safe sidechannel that survives async
// boundaries without leaking across concurrent requests.
const feedbackContext = new AsyncLocalStorage();

// Enable CAP index page and swagger UI in non-development environments when EXPOSE_CAP_UI is set
if (process.env.EXPOSE_CAP_UI === 'true') {
  cds.env.server.index = true;
  if (!cds.env.swagger) cds.env.swagger = { basePath: '/$api-docs', diagram: true };
}

// Scope express.static's directory-redirect disable to Windows only.
//
// Why: CAP serves app/ as static content via express.static. On Windows
// the filesystem is case-insensitive, so /admin/Tutorials matches the
// physical directory app/admin/tutorials/ and serve-static issues a 301
// → /admin/Tutorials/ which OData parses as Tutorials('') → UUID
// validation error (commit 5c1cdfb2).
//
// Why scoped: the original fix disabled redirects GLOBALLY for every
// express.static() call in the process — including the one inside
// swagger-ui-express. The swagger UI uses RELATIVE script src URLs
// (e.g. <script src="./swagger-ui-bundle.js">), so its HTML page at
// /$api-docs/admin needs the standard 301 → /$api-docs/admin/ redirect
// to resolve assets correctly. Without it, `./swagger-ui-bundle.js`
// resolves against the no-trailing-slash URL → /$api-docs/swagger-ui-bundle.js
// (one level too shallow) → 404 → approuter catch-all serves index.html
// → MIME mismatch errors in DevTools.
//
// Linux production doesn't have the case-insensitive-FS collision, so
// scoping the disable to Windows is safe in prod and restores
// swagger-ui-express on Cloud Foundry.
const _static = express.static;
express.static = function(root, options) {
  const isWindows = process.platform === 'win32';
  return _static(root, isWindows ? { redirect: false, ...options } : options);
};

// Helper: set ETag + Cache-Control on a pet photo response and send the buffer.
// Public route: ETag on sha256, 5-min cache w/ revalidation (permits fast takedown of hidden photos).
// Admin route: private, non-cacheable (photo may be in any moderation state).
function sendPetPhoto(res, p, { isPrivate = false } = {}) {
  res.setHeader('Content-Type', p.mimeType || 'image/webp');
  if (isPrivate) {
    res.setHeader('Cache-Control', 'private, no-store');
  } else {
    res.setHeader('ETag', `"${p.sha256}"`);
    res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
  }
  return res.send(p.buffer);
}

cds.on('bootstrap', (app) => {
  // #1105: copy the PAT synthetic user (req.user, tokenSource==='pat') onto
  // cds.context.user, immediately AFTER CAP's built-in `auth` middleware. The
  // /mcp-pat/* bootstrap middleware (below) authenticates the PAT and strips
  // the Bearer header so xsuaa/ias no-op; this step then re-asserts the PAT
  // identity inside the per-request ALS scope so @cap-js/mcp's checkAuthorization
  // (which reads cds.context.user) sees an authenticated user. No-op for
  // non-PAT requests. Registered here (bootstrap) before services are served.
  if (cds.middlewares?.add) {
    cds.middlewares.add(principalPolicyMiddleware, { after: 'auth' });
    cds.middlewares.add(pinPatUserToContext, { after: 'auth' });
  }

  // Block CAP index page and Swagger UI in production unless explicitly enabled
  if (process.env.EXPOSE_CAP_UI !== 'true' && process.env.NODE_ENV === 'production') {
    app.use((req, res, next) => {
      if (req.path === '/' || req.path.includes('$api-docs')) {
        return res.status(404).end();
      }
      next();
    });
  }

  // Strip trailing slashes from OData paths. The approuter (or browser)
  // may append a slash after XSUAA redirect; CAP's OData parser interprets
  // /admin/Tutorials/ as Tutorials('') which fails UUID validation.
  app.use((req, _res, next) => {
    if (req.path !== '/' && req.path.endsWith('/')) {
      req.url = req.url.replace(/\/(\?|$)/, '$1');
    }
    next();
  });

  // CORS: strict allowlist (issue #133). Previously this reflected any Origin
  // header with credentials when NODE_ENV !== 'production', but NODE_ENV is not
  // set in any deployment manifest, so the reflect-all branch was always live
  // in CF.
  // Phase 3 (#466): CORS allowlist resolved per-request from TenantSettings
  // (resolver caches the underlying string for 5s, so the new Set() cost is
  // microseconds × ~once-per-5s × N requests). Hardcoded localhost fallback
  // moved into the resolver's DEFAULTS.allowedCorsOrigins.
  app.use(async (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const { allowedCorsOrigins } = await resolveTenantSettings();
      const allowed = new Set(
        allowedCorsOrigins.split(',').map((s) => s.trim()).filter(Boolean)
      );
      if (allowed.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Vary', 'Origin');
      }
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/health/ready', async (req, res) => {
    let dbOk = false;
    if (cds.db) {
      try { await cds.db.run(dbPingSql(cds.db.kind)); dbOk = true; }
      catch (_err) { dbOk = false; }
    }
    // cds.db absent → dbOk stays false
    const r = computeReadiness({ schedulerArmed: isSchedulerReady(), dbOk });
    res.status(r.ready ? 200 : 503).json({ status: r.status, scheduler: r.scheduler, db: r.db, timestamp: new Date().toISOString() });
  });

  app.get('/health/db', async (req, res) => {
    try {
      await cds.db?.run(dbPingSql(cds.db?.kind));
      res.json({ status: 'ok', db: 'connected' });
    } catch (err) {
      console.error('[health/db]', err.message);
      res.status(503).json({ status: 'degraded', db: 'error' });
    }
  });

  // (#3609) Origin-side abuse protection MUST sit immediately after /health*
  // probes and BEFORE custom Express routes (/api/*, /build/*, /content/*,
  // /graph/*, /feedback/*, /chat/stream, /a2a, /mcp*) — Express runs routes in
  // registration order and custom handlers respond directly without next().
  // Flag-gated (RATE_LIMIT_ENABLED / INPUT_VALIDATION_ENABLED), default OFF,
  // fail-open; rate limiter sits ahead of input validator to shed floods first.
  registerRateLimit(app);
  registerInputValidation(app);

  // [#204] POST /api/ui-event — anonymous A/B telemetry batch endpoint.
  // Registered BEFORE basicAuthMiddleware because the tracker fires from
  // anonymous browser sessions (no XSUAA token, no basic auth). Behind
  // UI_EVENTS_ENABLED env flag (dormant by default = 503; tracker
  // self-disables on 503). 64 KB express limit matches sendBeacon's hard cap.
  // See srv/lib/ui-event-handler.js + docs/superpowers/specs/2026-06-04-ab-instrumentation-design.md.
  app.post('/api/ui-event', express.json({ limit: '64kb' }), handleUIEvent);

  // GET /version — unauthenticated build-metadata endpoint. Registered BEFORE
  // basicAuthMiddleware so monitors/humans can read it without a token. See
  // docs/superpowers/specs/2026-07-25-mta-versioning-design.md.
  app.get('/version', versionHandler);

  // (#3474) Shareable read-only stakeholder preview for WYSIWYG Homepage & Verb Hub
  // workspaces. Registered BEFORE basicAuthMiddleware because stakeholders open
  // tokenized URLs anonymously; token is SHA-256 verified against HomepagePreviewLinks
  // with per-IP rate limiting and Cache-Control: private, no-store + X-Robots-Tag: noindex.
  app.get('/preview/pages/:token', homepagePreviewHandler);

  app.use(basicAuthMiddleware);
  const _barcodeContextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _barcodeAuthMw    = principalAuthMiddleware()    || ((req, res, next) => next());
  app.get('/api/qrcode', _barcodeContextMw, _barcodeAuthMw, qrcodeHandler);
  // #2861 follow-up — /api/my-prize-barcode mints an identity-bearing QR for the
  // authenticated visitor. Mount CAP's context+auth middleware in front of the
  // handler (same pattern as /api/alerts/me and /admin/analytics/export) so the
  // XSUAA/IAS auth strategy runs and populates cds.context.user — the handler
  // resolves identity from cds.context.user (NOT req.user, which is unset on a
  // raw Express route). The `|| no-op` fallback only applies in unit harnesses
  // where cds.middlewares is unavailable.
  app.get('/api/my-prize-barcode', _barcodeContextMw, _barcodeAuthMw, prizeBarcodeHandler);
  app.get('/api/recommendations', _barcodeContextMw, _barcodeAuthMw, recommendationsHandler);
  app.get('/api/branches/decide', decideHandler);

  // channels-hub Phase 2 — signed-in media-diet picks derived from user completions.
  // XSUAA-gated in xs-app.json; resolveUserSapId extracts sapId from JWT user_uuid claim.
  app.get('/api/media-diet/my-picks', _barcodeContextMw, _barcodeAuthMw, async (req, res) => {
    try {
      const user = resolveUser(req, cds);
      if (!user || user._is_anonymous) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const sapId = resolveUserSapId(user);
      const db = await cds.connect.to('db');
      const result = await mediaDietMyPicksLogic(db, sapId);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(result);
    } catch (err) {
      cds.log('media-diet').error('my-picks failed', err);
      res.status(500).json({ channels: [], source: 'error' });
    }
  });

  // channels-hub Phase 2 — anon media-diet export (OPML / bookmarks / JSON).
  // authenticationType:none in xs-app.json. Cap: 50 ids.
  app.get('/api/media-diet/export', async (req, res) => {
    try {
      const rawIds = [].concat(req.query['ids[]'] || req.query.ids || []);
      const ids = enforceIdCap(rawIds.filter(Boolean));
      const format = String(req.query.format || 'json').toLowerCase();

      if (!ids.length) {
        if (format === 'opml') return res.type('text/xml').send(buildOpml([]));
        if (format === 'bookmarks') {
          res.setHeader('Content-Disposition', 'attachment; filename="channels.html"');
          return res.type('text/html').send(buildBookmarksHtml([]));
        }
        return res.json([]);
      }

      const { Channels } = cds.entities('com.sap.developers.ims');
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from(Channels)
          .columns('ID', 'name', 'url', 'feedUrl', 'ownerType', 'isSapOwned')
          .where({ ID: { in: ids }, isPublished: true }),
      );

      if (format === 'opml') {
        return res.type('text/xml').send(buildOpml(rows));
      }
      if (format === 'bookmarks') {
        res.setHeader('Content-Disposition', 'attachment; filename="channels.html"');
        return res.type('text/html').send(buildBookmarksHtml(rows));
      }
      return res.json(rows);
    } catch (err) {
      cds.log('media-diet').error('export failed', err);
      res.status(500).json({ error: 'Export failed' });
    }
  });

  app.get('/build/catalog', buildCatalogHandler);
  app.get('/build/kg-stats', kgStatsHandler);
  app.get('/build/concepts', buildConceptsHandler);
  app.get('/build/topic-clusters', buildTopicClustersHandler);
  app.get('/build/topics-gallery', buildTopicsGalleryHandler);
  app.get('/build/topics-tree', buildTopicsTreeHandler);
  app.get('/build/topics/:slug', buildTopicDetailHandler);
  // channels-hub Phase 2 — per-channel detail payload (Direction 2 crosswalk).
  app.get('/build/channel-detail/:slug', async (req, res) => {
    try {
      const db = await cds.connect.to('db');
      const slug = String(req.params.slug || '').toLowerCase();
      const payload = await buildChannelDetailPayload(db, slug);
      res.set('Cache-Control', 'public, max-age=60');
      res.status(payload.notFound ? 404 : 200).json(payload);
    } catch (err) {
      cds.log('build-channel-detail').error('failed', err);
      res.status(500).json({ error: 'Build channel detail query failed' });
    }
  });
  app.get('/graph/explore-data', exploreDataHandler);
  app.get('/graph/clusters-data', clustersDataHandler);
  app.get('/graph/path', graphPathHandler);
  app.get('/graph/node-detail', graphNodeDetailHandler);
  app.get('/build/co-completions', coCompletionsHandler);
  app.get('/build/mission/:slug', missionDetailHandler);
  app.get('/build/navigator', navigatorCatalogHandler);
  app.get('/build/tag-labels', async (_req, res) => {
    try {
      const map = await getTagLabelMap();
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(map);
    } catch (e) {
      console.error('[build/tag-labels]', e.message);
      res.status(500).json({ error: e.message });
    }
  });
  app.get('/build/breadcrumb-context', breadcrumbContextHandler);
  app.get('/build/slug-mapping', async (req, res) => {
    const { buildSlugMapping } = await import('./lib/slug-mapping.js');
    const mapping = await buildSlugMapping();
    // Shared, non-personalized feed — 60s edge cache like the other /build/* feeds.
    res.set('Cache-Control', 'public, max-age=60');
    res.json(mapping);
  });
  app.get('/build/repo-catalog', repoCatalogReadHandler);
  app.post('/build/repo-catalog', contentAuthMiddleware, express.json({ limit: '10mb' }), repoCatalogWriteHandler);

  // (#639) Build-time data for Hugo homepage shelves — consumed by fetch-tutorials.ts at build time.
  // Public, unauthenticated. Cache-Control 60s (Hugo fetches once per build, not per request).
  app.get('/build/homepage-shelves', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(SELECT.from('com.sap.developers.ims.HomepageShelves')
        .where({ isActive: true })
        .orderBy('verb', 'shelf', 'sortOrder'));
      // (#1726) Apply the admin link-health override at bake time. The Hugo
      // verb-page + directory-footer filters hide rows whose baked linkStatus
      // is BROKEN. linkStatusOverride is normally folded into linkStatus by the
      // nightly link-health job — but an admin who pins the override to silence
      // a false-BROKEN also triggers a catalog rebuild immediately, well before
      // that job runs. Without coalescing here, the rebuild bakes the stale
      // BROKEN status and the entry stays hidden until the next nightly run +
      // rebuild. Override wins; a null override leaves linkStatus untouched.
      const shelves = rows.map((r) =>
        r.linkStatusOverride ? { ...r, linkStatus: r.linkStatusOverride } : r);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ shelves, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/homepage-shelves]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // (#3474) Build-time WYSIWYG homepage & verb hub layouts feed — consumed by
  // scripts/fetch-homepage-layouts.ts during build:all to write hugo/data/homepage_layouts.json.
  // Public, unauthenticated, 60s Cache-Control (mirrors /build/homepage-shelves).
  app.get('/build/homepage-layouts', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const { ensureHomepageConfigRow } = await import('./lib/homepage-layout/layout-service-handlers.js');
      const { seedHomepageLayoutWorkspaces } = await import('./lib/homepage-layout/seed-homepage-layout.js');
      const { renderFullWorkspacePageHtml } = await import('./lib/homepage-layout/publish-page-layout.js');

      const cfg = await ensureHomepageConfigRow(db);
      const layoutEngineEnabled = cfg?.layoutEngineEnabled !== false;

      const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities('com.sap.developers.ims');
      let workspaces = await db.run(
        SELECT.from(HomepageLayoutWorkspaces).columns(
          'ID',
          'pageSlug',
          'publishedRevisionNumber',
          'publishedAt',
        ),
      );
      if (workspaces.length === 0) {
        await seedHomepageLayoutWorkspaces(db);
        workspaces = await db.run(
          SELECT.from(HomepageLayoutWorkspaces).columns(
            'ID',
            'pageSlug',
            'publishedRevisionNumber',
            'publishedAt',
          ),
        );
      }

      const pages = {};
      for (const ws of workspaces) {
        if (ws.publishedRevisionNumber == null) continue;
        const rev = await db.run(
          SELECT.one
            .from(HomepageLayoutRevisions)
            .columns('layoutJson', 'revisionNumber')
            .where({ workspace_ID: ws.ID, revisionNumber: ws.publishedRevisionNumber }),
        );
        if (!rev?.layoutJson) continue;
        try {
          const doc = JSON.parse(rev.layoutJson);
          const rendered = await renderFullWorkspacePageHtml(db, doc, {
            includeHidden: false,
            skipShellLookup: true,
          });
          pages[ws.pageSlug] = {
            document: doc,
            renderedHtml: rendered.articleHtml,
            resolvedCardsMap: rendered.resolvedCardsMap,
            publishedRevisionNumber: ws.publishedRevisionNumber,
            publishedAt: ws.publishedAt || null,
          };
        } catch (pageErr) {
          console.warn(`[build/homepage-layouts] skipping ${ws.pageSlug}: ${pageErr?.message ?? pageErr}`);
        }
      }

      res.set('Cache-Control', 'public, max-age=60');
      res.json({
        layoutEngineEnabled,
        pages,
        buildAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[build/homepage-layouts]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // (#759) Build-time data for the homepage explainer popovers. Mirrors
  // /build/homepage-shelves above — unauthenticated, 60s Cache-Control,
  // structured payload. Consumed by scripts/fetch-verb-definitions.ts
  // and scripts/fetch-shelf-definitions.ts at build time.
  //
  // NOTE: reads direct from raw entity, NOT through AdminService. The
  // route is anonymous; routing through AdminService would trip its
  // @requires: 'Admin' chain. Auto-init handlers (srv/admin-service.js)
  // are admin-side only — fresh subaccount with no seed import + no
  // admin read = empty array here. The fetcher script (next task)
  // treats empty-array as a warn-and-continue, matching the
  // /build/homepage-shelves precedent (plan Decision 6).
  app.get('/build/verb-definitions', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from('com.sap.developers.ims.VerbDefinitions').orderBy('sortOrder')
      );
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ verbs: rows, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/verb-definitions]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Build-time tag taxonomy feed — consumed by scripts/fetch-tags.ts at build
  // time so a downstream CI checker (tutorial-ci frontmatter-unknown-tag rule)
  // can validate tutorial frontmatter tags against the canonical taxonomy.
  // Mirrors /build/verb-definitions above: anonymous route (registered before
  // CDS auth), reads direct from the raw Tags entity (NOT through AdminService,
  // whose @requires chain would 403 an unauthenticated request), 60s
  // Cache-Control, 500s on error.
  //
  // Frontmatter tags use the IMS `category>value` slug (e.g.
  // "software-product>sap-hana-cloud"), which is the `mdFormat` virtual
  // derived from `titlePath` via titlePathToMdFormat (parity with TagUtil).
  // `ims.Tags.name` is the human display label — NOT the frontmatter key.
  // We SELECT titlePath, convert to mdFormat in JS, and emit a sorted,
  // deduplicated set of non-empty mdFormat strings.
  app.get('/build/tags', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from('com.sap.developers.ims.Tags').columns('titlePath')
      );
      const tags = [...new Set(
        rows.map((r) => titlePathToMdFormat(r.titlePath)).filter(Boolean)
      )].sort();
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ tags, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/tags]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // sm_tech_ids restoration: product-tag semaphore IDs keyed by the SAME
  // mdFormat slug /build/tags emits, so fetch-tutorials can join them onto
  // frontmatter tag slugs. Public, unauthenticated, 60s cache. Fail-closed
  // with a 500 so a build-time fetch failure falls back to "no meta" (the
  // caller treats a non-200 as an empty map).
  app.get('/build/tag-semaphore', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const map = await getSemaphoreMdMap(db);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ map, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/tag-semaphore]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Build-time data for Hugo /channels directory — consumed by
  // scripts/fetch-channels.ts at build time. Public, unauthenticated.
  // Cache-Control 60s. Filters to isPublished=true + linkStatus!='BROKEN'
  // (override wins). Array columns (focusAreas, tags, relatedUrls, aliases)
  // are parsed from JSON strings on HANA; SQLite returns them as arrays already.
  app.get('/build/channels', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from('com.sap.developers.ims.Channels')
          .where({ isPublished: true })
          .orderBy('category', 'name'),
      );
      const parseArr = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v ? JSON.parse(v) : []));
      // Explicit public projection — never spread the full row into an
      // anon feed (drops managed audit + internal curation columns:
      // sourceId, notes, aliases, contentHash, ingestBatch, lastChecked,
      // isFeatured, linkStatusOverride, createdBy/modifiedBy, …).
      const channels = rows
        .map((r) => ({
          name: r.name,
          url: r.url,
          purpose: r.purpose,
          category: r.category,
          subcategory: r.subcategory,
          platform: r.platform,
          isSapOwned: r.isSapOwned,
          ownerType: r.ownerType,
          ownerName: r.ownerName,
          status: r.status,
          editorialNote: r.editorialNote,
          linkStatus: r.linkStatusOverride || r.linkStatus,
          focusAreas: parseArr(r.focusAreas),
          tags: parseArr(r.tags),
          relatedUrls: parseArr(r.relatedUrls),
        }))
        .filter((r) => r.linkStatus !== 'BROKEN');
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ channels, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/channels]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // P2: editorial collections leading the /channels directory landing.
  // Consumed by scripts/fetch-channel-collections.ts at build time. Public, unauthenticated.
  // Cache-Control 60s. Filters to isPublished=true + authoringStatus='REVIEWED'
  // collections; items filtered to published channels with linkStatus!='BROKEN'
  // (override wins); collections ordered by sortOrder,title; items by sortOrder.
  app.get('/build/channel-collections', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const NS = 'com.sap.developers.ims';
      const cols = await db.run(
        SELECT.from(`${NS}.ChannelCollections`)
          .where({ isPublished: true, authoringStatus: 'REVIEWED' })
          .orderBy('sortOrder', 'title'),
      );
      const items = await db.run(
        SELECT.from(`${NS}.ChannelCollectionItems`).orderBy('sortOrder'),
      );
      const chans = await db.run(
        SELECT.from(`${NS}.Channels`).columns('ID', 'name', 'url', 'isPublished', 'linkStatus', 'linkStatusOverride'),
      );
      const chById = new Map(chans.map((c) => [c.ID, c]));
      const collections = cols.map((col) => ({
        slug: col.slug, title: col.title, intro: col.intro, sortOrder: col.sortOrder,
        items: items
          .filter((it) => it.collection_ID === col.ID)
          .map((it) => ({ ch: chById.get(it.channel_ID), blurb: it.blurb, sortOrder: it.sortOrder }))
          .filter((x) => x.ch && x.ch.isPublished && (x.ch.linkStatusOverride || x.ch.linkStatus) !== 'BROKEN')
          .map((x) => ({ url: x.ch.url, name: x.ch.name, blurb: x.blurb, sortOrder: x.sortOrder })),
      }));
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ collections, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/channel-collections]', err.message);
      res.status(500).json({ collections: [], error: String(err && err.message || err) });
    }
  });

  // Channel Atlas feed — build-time data for hugo/data/channel_atlas.json and
  // the /channels/atlas/ SPA. Extends /build/channels projection with:
  //   subscribers, githubStars, focusAreas (NCLOB parsed via parseArr),
  //   topicTags from REVIEWED ChannelTopicMap rows (phase-2 edges).
  // Public, unauthenticated. Cache-Control 60s.
  app.get('/build/channel-atlas', async (_req, res) => {
    try {
      const db = await cds.connect.to('db')
      const NS = 'com.sap.developers.ims'
      const rows = await db.run(
        SELECT.from(`${NS}.Channels`)
          .where({ isPublished: true })
          .columns('ID', 'name', 'url', 'purpose', 'ownerType', 'subscribers', 'githubStars', 'focusAreas')
          .orderBy('name'),
      )
      // Fetch REVIEWED ChannelTopicMap rows for phase-2 topic-tag edges.
      // Done as a separate SELECT — never mix BLOB/NCLOB reads with metadata (gotcha).
      const topicRows = await db.run(
        SELECT.from(`${NS}.ChannelTopicMap`)
          .where({ authoringStatus: 'REVIEWED' })
          .columns('channel_ID', 'topicTag'),
      )
      // Group topicTags by channel_ID for O(1) lookup in buildAtlasChannels.
      const topicsByChannel = new Map()
      for (const r of topicRows) {
        if (!topicsByChannel.has(r.channel_ID)) topicsByChannel.set(r.channel_ID, [])
        topicsByChannel.get(r.channel_ID).push(r.topicTag)
      }
      const { buildAtlasChannels } = await import('./lib/build-channel-atlas.js')
      const channels = buildAtlasChannels(rows, topicsByChannel)
      res.set('Cache-Control', 'public, max-age=60')
      res.json({ channels, buildAt: new Date().toISOString() })
    } catch (err) {
      console.error('[build/channel-atlas]', err.message)
      res.status(500).json({ error: err.message })
    }
  });

  // Build-time data for the Hugo /teched/ page (issue #2312) — consumed at
  // build time by a LATER unit's fetcher. Public, unauthenticated,
  // Cache-Control 60s. Sessions carry `venue` (BERLIN|VIRTUAL) so the page can
  // split Berlin vs Virtual. EXPLICIT public projection — never spread the full
  // row (drops sourceId, contentHash, lastExtractedHash, firstSeenAt,
  // lastSeenAt, pinUntil, createdBy/modifiedBy, …).
  app.get('/build/teched', async (req, res) => {
    try {
      const db = await cds.connect.to('db');
      // Optional scoping (the page fetches all and splits client-side, so these
      // are additive): ?venue=BERLIN|VIRTUAL; ?upcoming=true drops ended sessions.
      const feed = await loadTechEdFeed(db, {
        venue: req.query.venue,
        upcoming: String(req.query.upcoming || '').toLowerCase() === 'true',
      });
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ ...feed, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/teched]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Aggregate stats for the ecosystem-health radar at /channels/health/.
  // Consumed by scripts/fetch-channels-stats.ts at build time. Public, unauthenticated.
  // v1 uses ONLY reliably-populated fields: status, ownerType, category/subcategory,
  // isSapOwned, isPublished. Explicitly EXCLUDES linkStatus, lastChecked, updateFrequency.
  app.get('/build/channels-stats', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from('com.sap.developers.ims.Channels')
          .columns('status', 'ownerType', 'category', 'subcategory', 'isSapOwned', 'isPublished'),
      );
      const countBy = (key) => {
        const map = {};
        for (const r of rows) {
          const v = r[key] ?? '(unknown)';
          map[v] = (map[v] || 0) + 1;
        }
        return map;
      };
      res.set('Cache-Control', 'public, max-age=60');
      res.json({
        total: rows.length,
        publishedCount: rows.filter((r) => r.isPublished).length,
        byStatus: countBy('status'),
        byOwnerType: countBy('ownerType'),
        byCategory: countBy('category'),
        bySubcategory: countBy('subcategory'),
        sapVsCommunity: {
          sap: rows.filter((r) => r.isSapOwned).length,
          community: rows.filter((r) => !r.isSapOwned).length,
        },
        activeVsInactive: {
          active: rows.filter((r) => r.status === 'Active').length,
          inactive: rows.filter((r) => r.status !== 'Active').length,
        },
        buildAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[build/channels-stats]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // (#1032) Build-time data for Hugo featured topics carousel — consumed by
  // scripts/fetch-tutorials.ts at build time. Public, unauthenticated.
  // Cache-Control 60s (Hugo fetches once per build, not per request).
  app.get('/build/featured-topics', async (_req, res) => {
    try {
      const { readSnapshotForFeed } = await import('./lib/featured-topics-snapshot.js');
      const tx = cds.tx({});
      try {
        const { computedAt, slots, etag } = await readSnapshotForFeed(tx);
        res.set('Cache-Control', 'public, max-age=60');
        res.set('ETag', etag);
        res.json({ computedAt, etag, snapshot: slots, buildAt: new Date().toISOString() });
      } finally {
        await tx.commit();
      }
    } catch (err) {
      console.error('[build/featured-topics]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Featured curated tasks — consumed by Tutorial Navigator at build/runtime.
  // Public, unauthenticated. ETag + 304 support. 60s CDN/browser cache.
  app.get('/build/featured', async (req, res) => {
    try {
      const { getFeaturedPayload } = await import('./lib/featured-resolve.js');
      const db = await cds.connect.to('db');
      const payload = await getFeaturedPayload(db);
      res.set('Cache-Control', 'public, max-age=60');
      res.set('ETag', payload.etag);
      if (req.headers['if-none-match'] === payload.etag) {
        return res.status(304).end();
      }
      res.json({ ...payload, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/featured]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/build/shelf-definitions', async (_req, res) => {
    try {
      const db = await cds.connect.to('db');
      const rows = await db.run(
        SELECT.from('com.sap.developers.ims.ShelfDefinitions').orderBy('sortOrder')
      );
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ shelves: rows, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/shelf-definitions]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // (#3384 Phase 4) Public glossary feed merging hugo/data/glossary.yaml with
  // public-safe SAP Naming Center entries (never exposes author-only guidance).
  app.get('/build/glossary', async (_req, res) => {
    try {
      const { buildGlossaryFeed } = await import('./lib/naming/link-concepts-to-naming.js');
      const db = await cds.connect.to('db');
      const payload = await buildGlossaryFeed({ db });
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ ...payload, buildAt: new Date().toISOString() });
    } catch (err) {
      console.error('[build/glossary]', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Public read for the developer-advocates page (Task 4.4 of advocates impl).
  // Spec: docs/superpowers/specs/2026-06-17-developer-advocates-design.md
  advocatesPublic.register(app);
  devtoberfestPublic.register(app);
  eventLogoPublic.register(app);
  devtoberfestSchedule.register(app);
  techedIcal.register(app);
  techedPublic.register(app);
  devtoberfestScheduleCheck.register(app);
  devtoberfestAuth.register(app);
  devtoberfestCatGame.register(app);

  // /api/alerts (anonymous) + /api/alerts/me (authenticated).
  // Spec: docs/superpowers/specs/2026-06-26-548-alert-system-design.md
  // contextMw/authMw obtained lazily here (same pattern as
  // /admin/analytics/export and /admin/advocates/:slug/photo above) so the
  // /api/alerts/me handler sees cds.context.user populated by CAP's auth chain.
  const _alertsContextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _alertsAuthMw    = principalAuthMiddleware()    || ((req, res, next) => next());
  alertsPublic.register(app, { contextMw: _alertsContextMw, authMw: _alertsAuthMw });

  // Content persistence endpoints
  app.get('/content/nav', navHandler);
  app.get('/content/hashes', hashesHandler);
  // PR #591: source-of-truth markdown hashes for the daily drift workflow.
  // Public-read like /content/hashes; see srv/lib/content-store.js for the
  // rationale (rendered HTML is volatile-by-design, source markdown isn't).
  app.get('/content/source-hashes', sourceHashesHandler);
  // #2585 follow-up — DELETED/INACTIVE slugs for the publisher to skip. Public-
  // read like /content/source-hashes (safe: exposes only slugs + lifecycle state).
  app.get('/content/excluded-slugs', excludedSlugsHandler);
  // Sidecar hash feeds (#2464) — public-read like /content/hashes. The publish
  // client diffs these against locally-computed sidecar hashes to skip POSTing
  // contributors/validation-rules whose stored content is already current.
  app.get('/content/contributor-hashes', contributorHashesHandler);
  app.get('/content/validation-rule-hashes', validationRuleHashesHandler);
  // Snippet-deps manifest: snippet-key → [dependent slugs] map published by
  // fetch-tutorials. The rebuild workflow reads this to expand _snippets/ file
  // changes to the affected tutorial slugs (fail-open: returns {} when absent).
  app.get('/content/manifest/snippet-deps', snippetDepsHandler);
  // Public, anonymous Markdown alternate of a tutorial (#agent-readiness): the
  // "machine-readable layer" agents look for. Approuter maps ^/tutorials/<slug>.md$
  // here. Registered BEFORE the wildcard serveHandler so the `.md` suffix wins;
  // the regex capture (slug without `.md`) is placed on req.params.slug.
  app.get(/^\/content\/tutorials\/(.+)\.md$/, (req, res) => {
    req.params.slug = req.params[0];
    return markdownServeHandler(req, res);
  });
  // Signed provenance JWS endpoint (#2245). Registered BEFORE the *slug wildcard
  // below so `demo/provenance` is not swallowed as a slug. Public, read-only — no
  // auth; these are attestation/key-distribution endpoints.
  app.get('/content/tutorials/:slug/provenance', provenanceHandler);
  app.get('/content/tutorials/:slug/skill', skillBundleHandler);
  app.get('/content/tutorials/*slug', serveHandler);
  // Gated mount for ROLE_GATED (pre-release) tutorials (#3099).
  // Approuter route ^/tutorials-prerelease/(.*)$ (Task 5) rewrites to
  // /content/tutorials-prerelease/$1 and requires the Tutorial.PreRelease scope
  // (XSUAA-enforced). CAP serves it here with gated=true so ROLE_GATED slugs
  // bypass the public 404 gate and are served — but are never cached publicly.
  // The `gated` flag is passed via closure from this server-side mount, NOT via
  // any client-settable header, so it cannot be spoofed.
  //
  // _nav route: live gated nav feed — lists ONLY ROLE_GATED tutorials (#3168).
  // Registered BEFORE the *slug wildcard so `_nav` is not swallowed as a slug.
  // Cache-Control: private, no-store (never cached by shared/CDN caches).
  const prereleaseContext = cds.middlewares.context();
  const prereleaseAuth = principalAuthMiddleware();
  const requirePrerelease = (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const user = cds.context?.user;
    if (!user || user._is_anonymous) return res.status(401).json({ error: 'unauthenticated' });
    if (!user.is('Tutorial.PreRelease')) return res.status(403).json({ error: 'forbidden' });
    next();
  };
  app.get('/content/tutorials-prerelease/_nav', prereleaseContext, prereleaseAuth, requirePrerelease,
    (req, res) => preReleaseNavHandler(req, res, { gated: true }));
  app.get(/^\/content\/tutorials-prerelease\/(.+)\.md$/, prereleaseContext, prereleaseAuth, requirePrerelease,
    (req, res) => {
      req.params.slug = req.params[0];
      return markdownServeHandler(req, res, { gated: true });
    });
  app.get('/content/tutorials-prerelease/*slug', prereleaseContext, prereleaseAuth, requirePrerelease,
    (req, res) => serveHandler(req, res, { gated: true }));
  // Legacy AEM `.model.json` compatibility for SAP Discovery Center (#DC cards).
  // Approuter maps ^/tutorials/<slug>.model.json$ → here. See srv/lib/model-json.js.
  app.get('/content/tutorial-model/*slug', modelJsonHandler);
  // Concept landing pages (#446 Track 3-A). Concept HTML is stored in
  // ContentFiles with slugs prefixed `concept-<slug>` so the same publish/
  // serve plumbing handles both kinds without a schema change or kind
  // discriminator column.
  //
  // The wrapper canonicalises inbound paths to lowercase + strips `.html`
  // (mirroring the equivalent normalisation inside serveHandler) BEFORE
  // delegating — otherwise serveHandler's redirect paths would 301 to
  // `/tutorials/...` instead of `/concepts/...`. After canonicalisation
  // the lookup just rewrites params.slug to the `concept-<slug>` form.
  app.get('/content/concepts/:slug', (req, res) => {
    const raw = String(req.params.slug || '');
    // Strip .html suffix → 301 to canonical /concepts/<slug>
    if (/\.html$/i.test(raw)) {
      const stripped = raw.replace(/\.html$/i, '').toLowerCase();
      if (/^[a-z0-9][a-z0-9-]*$/.test(stripped)) {
        const qIdx = req.url.indexOf('?');
        const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
        res.setHeader('Location', `/concepts/${stripped}${query}`);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(301).end();
      }
    }
    // Mixed-case → 301 to canonical lowercase /concepts/<slug>
    const lower = raw.toLowerCase();
    if (raw && raw !== lower && /^[a-z0-9][a-z0-9-]*$/.test(lower)) {
      const qIdx = req.url.indexOf('?');
      const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
      res.setHeader('Location', `/concepts/${lower}${query}`);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(301).end();
    }
    // Canonical form — delegate to serveHandler with the concept- prefix.
    req.params.slug = `concept-${lower}`;
    return serveHandler(req, res);
  });
  // #1327 Task 2 — CAP-served /concepts/ LIST page (SSR top-100 + embedded JSON
  // for the concepts-filter island). Dark launch: no AppRouter route points
  // here yet (the /concepts/?$ flip lands in Task 5). Public, no auth — like
  // serveHandler.
  app.get('/content/concepts-index', conceptsIndexHandler);
  // #topics-scale Task 8 — CAP-served /topics/ detail pages (published topic-<slug>
  // BLOBs) and the /topics/ index page. Mirrors the /content/concepts/:slug +
  // /content/concepts-index pattern exactly: same serveHandler delegation, same
  // two-arg call signature, no live-render fallback (concepts has none).
  //
  // Topics adds a legacy/retired slug resolution step: resolveTopicBySlug checks
  // whether the slug is a renamed/retired tag and returns a redirectTo URL when it
  // is. Both !tag+redirectTo and tag+redirectTo cases 301 — the redirect takes
  // precedence whenever it is set, matching the brief spec.
  app.get('/content/topics/:slug', async (req, res) => {
    const raw = String(req.params.slug || '');
    // Strip .html suffix → 301 to canonical /topics/<slug>
    if (/\.html$/i.test(raw)) {
      const stripped = raw.replace(/\.html$/i, '').toLowerCase();
      if (/^[a-z0-9][a-z0-9-]*$/.test(stripped)) {
        const qIdx = req.url.indexOf('?');
        const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
        res.setHeader('Location', `/topics/${stripped}${query}`);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(301).end();
      }
    }
    // Mixed-case → 301 to canonical lowercase /topics/<slug>
    const lower = raw.toLowerCase();
    if (raw && raw !== lower && /^[a-z0-9][a-z0-9-]*$/.test(lower)) {
      const qIdx = req.url.indexOf('?');
      const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
      res.setHeader('Location', `/topics/${lower}${query}`);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(301).end();
    }
    // Legacy / retired slug resolution → 301 to canonical replacement
    try {
      const db = await cds.connect.to('db');
      const { redirectTo } = await resolveTopicBySlug(db, lower);
      if (redirectTo) {
        const qIdx = req.url.indexOf('?');
        const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
        res.setHeader('Location', `${redirectTo}${query}`);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(301).end();
      }
    } catch { /* fail-open to blob lookup */ }
    // Canonical form — delegate to serveHandler with the topic- prefix.
    req.params.slug = `topic-${lower}`;
    return serveHandler(req, res);
  });
  // channels-hub Phase 2 — BLOB serve for per-channel detail pages.
  // Mirrors /content/topics/:slug: lowercase canonicalize, prepend 'channel-' prefix,
  // delegate to serveHandler. No legacy-slug redirect needed (channel slugs are stable
  // since Phase 0 normalization).
  app.get('/content/channel-detail/:slug', (req, res) => {
    const raw = String(req.params.slug || '');
    const lower = raw.toLowerCase();
    if (raw && raw !== lower) {
      const qIdx = req.url.indexOf('?');
      const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
      res.setHeader('Location', `/channels/${lower}/${query}`);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(301).end();
    }
    req.params.slug = `channel-${lower}`;
    return serveHandler(req, res);
  });
  // Topics index page: /topics/ → CAP SSR (mirrors /content/concepts-index).
  app.get('/content/topics-index', topicsIndexHandler);
  // #1914 — CAP-served puzzle solver pages (/puzzles/<slug>/, dynamic slug).
  // The page is a thin island shell composed into the __shell__ chrome; the
  // `puzzle` island fetches grid/clue data from /puzzle-api at runtime. Serving
  // dynamically (vs the old one-.md-per-puzzle Hugo static path) means an
  // admin-created puzzle works immediately with no rebuild. Unknown slug → 404.
  // Public, no auth — like serveHandler. AppRouter maps /puzzles/<slug> here.
  app.get('/content/puzzles/:slug', puzzlePageHandler);
  // #1914 follow-up — CAP-served /puzzles/ SECTION INDEX (SSR card list of all
  // puzzles). Public, no auth. AppRouter maps bare /puzzles/ here.
  app.get('/content/puzzles-index', puzzleIndexHandler);
  // #1659 Phase C — CAP-served /authors/{login}/ pages (dynamic slug, unbounded
  // login → author-<login> BLOB). Dark launch: the AppRouter /authors/ flip
  // lands with this change. Public, no auth — like serveHandler.
  app.get('/content/authors/:login', authorServeHandler);
  // #1659 Phase C.2a — CAP-served per-advocate DETAIL pages
  // (/developer-advocates/<slug>/, dynamic slug → advocate-<slug> BLOB). The
  // /developer-advocates/ INDEX is page-developer-advocates (separate route).
  app.get('/content/developer-advocates/:slug', advocateServeHandler);
  // #1659 Task 5 — CAP-served content PAGES. Dark launch: no AppRouter route
  // points here yet (the per-page flips land in Phase 2). Public, no auth —
  // like serveHandler.
  // The bare /content/pages (and trailing-slash form) is the HOMEPAGE: the
  // `*path` wildcard below does NOT match an empty segment, so register it
  // explicitly. pageServeHandler resolves the empty remainder to page-index.
  app.get('/content/pages', pageServeHandler);
  app.get('/content/pages/*path', pageServeHandler);
  // Task 5: persist-tutorial-images — stream stored originals for the approuter.
  // Anonymous (no auth) like /content/tutorials/:slug.
  app.get('/content/image-source', imageSourceHandler);
  app.get('/content/media-access', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const access = await mediaAccess(req.query.u, 'image', imageStore);
    return res.status(access.status).json({ allowed: access.status === 200,
      privateChannel: access.privateChannel, fallbackChannel: access.fallbackChannel, mayPersist: access.mayPersist, cacheable: access.cacheable });
  });
  for (const [channel, role] of [['qa', 'Tutorial.Author'], ['prerelease', 'Tutorial.PreRelease']]) {
    const requireMediaRole = (req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!cds.context?.user?.is('authenticated-user')) return res.status(401).json({ error: 'unauthorized' });
      if (!cds.context?.user?.is(role)) return res.status(403).json({ error: 'forbidden' });
      return next();
    };
    // These mounts authenticate independently of AppRouter. Options are
    // server-controlled; query parameters cannot grant a private channel.
    const unavailable = (req, res) => res.status(503).json({ error: 'Media authentication unavailable' });
    const mediaContext = cds.middlewares?.context?.() || unavailable;
    const mediaAuth = principalAuthMiddleware() || unavailable;
    app.get(`/content/media-${channel}/image-source`, mediaContext, mediaAuth,
      requireMediaRole, (req, res) => imageSourceHandler(req, res, { privateChannel: channel }));
    app.get(`/content/media-${channel}/attachment-source`, mediaContext, mediaAuth,
      requireMediaRole, (req, res) => attachmentSourceHandler(req, res, { privateChannel: channel }));
  }
  // Bytes-in image ingest: the publish step (workstation/CI with GitHub access)
  // POSTs raw image bytes here so the srv never has to fetch GitHub itself
  // (its egress IP is anon-404'd by GitHub's raw CDN). Auth = CONTENT_API_KEY.
  app.post('/content/image', contentAuthMiddleware, express.raw({ type: '*/*', limit: '25mb' }), imageIngestHandler);
  app.get('/content/attachment-source', attachmentSourceHandler);
  app.post('/content/attachment', contentAuthMiddleware, express.raw({ type: '*/*', limit: '25mb' }), attachmentIngestHandler);
  app.post('/content/publish', contentAuthMiddleware, express.json({ limit: '100mb' }), publishHandler);
  app.post('/content/publish/begin',  contentAuthMiddleware, express.json({ limit: '1mb' }),   beginHandler);
  app.post('/content/publish/append', contentAuthMiddleware, express.json({ limit: '100mb' }), appendHandler);
  // #1327 Task 3 — render concept detail pages into an open publish session
  // (Thread B). Dark launch: no publish-content.ts caller yet (Task 5 wires
  // it). Auth like the other publish routes.
  app.post('/content/publish/render-concepts', contentAuthMiddleware, express.json({ limit: '1mb' }), renderConceptsHandler);
  // tag-tree-topics Task 7 — render topic detail pages alongside concepts.
  // Auth and sequencing mirror render-concepts exactly.
  app.post('/content/publish/render-topics', contentAuthMiddleware, express.json({ limit: '1mb' }), renderTopicsHandler);
  // channels-hub Phase 2 — render per-channel detail BLOBs into a publish session.
  // Mirrors render-topics exactly: prod-only (not registered on srv-qa — see
  // check-srv-qa-route-drift.ts ALLOWLIST_ONLY_ON_SRV), auth'd, sequenced after
  // render-topics and before commit.
  app.post('/content/publish/render-channels', contentAuthMiddleware, express.json({ limit: '1mb' }), renderChannelsHandler);
  app.post('/content/publish/commit', contentAuthMiddleware, express.json({ limit: '1mb' }),   commitHandler);
  app.post('/content/publish/abort',  contentAuthMiddleware, express.json({ limit: '1mb' }),   abortHandler);

  // CI rebuild-failure reporter (#observability): lets rebuild-content(-qa).yml
  // `if: failure()` steps record a FAILED PipelineLog row for failures that
  // happen in CI BEFORE content reaches the srv (Hugo build gate, verify-qa-
  // build, auth 503) — so they surface in the admin PipelineLog instead of only
  // going red in an unwatched CI tab. Same auth as /content/publish.
  app.post('/content/pipeline-log', contentAuthMiddleware, express.json({ limit: '256kb' }), pipelineLogFailureHandler);

  // Real-time Content Publishing Monitor event ingestion (#3447).
  // Both rebuild-content.yml (DEV/PROD) and rebuild-content-qa.yml (QA) POST
  // phase checkpoints, publish batch progress, and structured error logs here
  // so Admin-UI (AuthorService/AdminService) and SAGE (AuthorSageService) share
  // one live monitor backed by tutorials-hana.
  app.post('/content/publish-monitor/event', contentAuthMiddleware, express.json({ limit: '1mb' }), async (req, res) => {
    try {
      const result = await recordPublishMonitorEvent(req.body);
      res.status(200).json({ ok: true, ...result });
    } catch (err) {
      const code = Number.isInteger(err?.status) ? err.status : 500;
      if (code >= 500) {
        cds.log('publish-monitor').error('Failed to record publish monitor event:', err?.message ?? err);
      }
      res.status(code).json({ ok: false, error: err?.message ?? 'Failed to record publish monitor event' });
    }
  });

  // #2585 — CI full-rebuild quarantine snapshot. Same auth as /content/publish.
  app.post('/content/quarantine-events', contentAuthMiddleware, express.json({ limit: '2mb' }), quarantineIngestHandler);

  // Deploy lifecycle alerts (#deploy-alerts): scripts/deploy-mta.cjs pings this
  // at start/end/fail of a deploy → ANS. Same bearer auth (CONTENT_API_KEY) as
  // the other ops endpoints. Body parser is applied inside register().
  deployEvents.register(app, { authMw: contentAuthMiddleware });

  // Analytics Builder Phase 1 — streaming CSV export. Mounted later in this
  // bootstrap block (after contextMw/authMw are defined) so req.user is
  // populated by CAP's auth chain before the handler runs.
  app.post('/content/rollback', contentAuthMiddleware, express.json({ limit: '64kb' }), rollbackHandler);
  // Issue #orphan-purge — CI-only batched soft-delete. Same auth as /content/publish.
  app.post('/content/orphan-purge', contentAuthMiddleware, express.json({ limit: '1mb' }), orphanPurgeHandler);
  app.post('/content/code-check-specs', contentStagingOrPublishAuthMiddleware, express.json({ limit: '5mb' }), codeCheckSpecPublishHandler);
  app.post('/content/assert-specs', contentAuthMiddleware, express.json({ limit: '5mb' }), assertSpecPublishHandler);

  // Validate-answer specs publish endpoint (issue #209). Now uses
  // contentStagingOrPublishAuthMiddleware for symmetry with /content/code-check-specs
  // and /content/publish-validation-rules: staging keys may ONLY write stageOnly:true
  // for slugs owned by their repository; full publish requires CONTENT_API_KEY.
  app.post('/content/validate-answer-specs',
    contentStagingOrPublishAuthMiddleware,
    express.json({ limit: '5mb' }),
    publishValidateAnswerSpecs
  );

  // REPLACE-per-slug handler for ChallengeAnswers (challenge-widget freeText
  // reference answers, #2441). Same auth guard and body parser as the
  // validate-answer-specs sibling it mirrors.
  app.post('/content/challenge-answers',
    contentAuthMiddleware,
    express.json({ limit: '5mb' }),
    publishChallengeAnswers
  );

  // REPLACE-per-slug handler for TutorialContributors (WS2 #task-6).
  // Same auth guard and body parser as the validate-answer-specs sibling.
  app.post('/content/publish-contributors',
    contentAuthMiddleware,
    express.json({ limit: '1mb' }),
    publishContributors
  );

  // REPLACE-per-slug handler for TutorialValidationRules (WS3 #task-13).
  // Staging keys may ONLY write stageOnly:true for slugs owned by their repository.
  app.post('/content/publish-validation-rules',
    contentStagingOrPublishAuthMiddleware,
    express.json({ limit: '4mb' }),
    publishValidationRules
  );

  // Bulk REPLACE handlers (#2463) — collapse the per-file sidecar POST loop into
  // a handful of batched requests on full publishes. Same auth guard; larger
  // body limits since a batch carries many slugs. Body: { items: [{ slug, ... }] }.
  app.post('/content/publish-contributors-bulk',
    contentAuthMiddleware,
    express.json({ limit: '16mb' }),
    publishContributorsBulk
  );
  app.post('/content/publish-validation-rules-bulk',
    contentAuthMiddleware,
    express.json({ limit: '32mb' }),
    publishValidationRulesBulk
  );

  // [#3483] Staged single-repo rules.vr management:
  //   - GET  /content/staged-rules-vr-slugs  — lets publish-content.ts promote
  //     staged answers even when HTML/source hashes didn't change (#672).
  //   - DELETE /content/staged-rules-vr/:slug — lets tutorial-pr.yml discard
  //     abandoned staged answers when a PR is closed without merging.
  app.get('/content/staged-rules-vr-slugs',
    contentAuthMiddleware,
    stagedRulesVrSlugsHandler
  );
  app.delete('/content/staged-rules-vr/:slug',
    contentStagingOrPublishAuthMiddleware,
    discardStagedRulesVrHandler
  );

  // [#1729] Anonymous deterministic quiz validator for non-AI questions
  // (`single-choice`, `multiple-choice`, `exact-match`, `alpha-only`).
  // Covered by approuter's anonymous `^/content/(.*)$` route so learners
  // can validate step quizzes without signing in, while keeping reference
  // answers out of the public HTML `<script id="tutorial-data">`.
  const validateRuleIpLimiter = createIpRateLimiter({ windowMs: 60_000, max: 60 });
  app.post('/content/validate-rule',
    express.json({ limit: '64kb' }),
    ipRateLimitMiddleware(validateRuleIpLimiter, { logName: 'validate-rule-rate-limit' }),
    checkValidationRuleHandler
  );

  // #3664 — Internal HMAC-authenticated ABAP workspace bridge for abap-cloud-mcp
  // (keeps abap-cloud-mcp free of direct HANA bindings). Uses express.raw on PUT
  // so SHA-256 HMAC verification runs over exact wire bytes.
  const abapWorkspaceAuthMiddleware = async (req, res, next) => {
    try {
      const secret = await resolveSecret('ABAP_WORKSPACE_API_KEY', { logTag: '[abap-workspace:auth]' });
      if (!secret) {
        return res.status(503).json({
          ok: false,
          errorCode: 'not_configured',
          ephemeralFallback: true,
          message: 'ABAP workspace internal API key is not configured.',
        });
      }
      const ts = req.headers['x-abap-auth-ts'];
      const sig = req.headers['x-abap-auth-sig'];
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const valid = verifyServiceRequest(secret, {
        method: req.method,
        pathname: req.path,
        rawBody,
        ts: Array.isArray(ts) ? ts[0] : ts,
        sig: Array.isArray(sig) ? sig[0] : sig,
      });
      if (!valid) {
        return res.status(401).json({
          ok: false,
          errorCode: 'unauthorized',
          message: 'Invalid or expired ABAP workspace HMAC signature.',
        });
      }
      return next();
    } catch (err) {
      cds.log('abap-workspace').error('Internal auth middleware error:', err?.message ?? err);
      return res.status(500).json({ ok: false, errorCode: 'internal_error', message: 'Internal authentication error.' });
    }
  };

  app.get('/internal/abap-workspace/:userId', abapWorkspaceAuthMiddleware, async (req, res) => {
    const userId = String(req.params.userId || '').trim();
    if (!userId || userId.length > 128) {
      return res.status(400).json({ ok: false, errorCode: 'invalid_user', message: 'Invalid userId.' });
    }
    try {
      const ws = await getAbapWorkspaceInternal(userId);
      if (!ws.enabled) {
        return res.status(503).json({
          ok: false,
          enabled: false,
          ephemeralFallback: true,
          errorCode: 'disabled',
          message: 'ABAP workspace persistence is currently disabled.',
        });
      }
      return res.status(200).json({
        ok: true,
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
        files: ws.files,
      });
    } catch (err) {
      cds.log('abap-workspace').error('GET /internal/abap-workspace failed:', err?.message ?? err);
      return res.status(500).json({ ok: false, errorCode: 'internal_error', message: 'Failed to load workspace.' });
    }
  });

  app.put(
    '/internal/abap-workspace/:userId',
    express.raw({ type: '*/*', limit: '512kb' }),
    abapWorkspaceAuthMiddleware,
    async (req, res) => {
      const userId = String(req.params.userId || '').trim();
      if (!userId || userId.length > 128) {
        return res.status(400).json({ ok: false, errorCode: 'invalid_user', message: 'Invalid userId.' });
      }
      let body;
      try {
        const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
        body = JSON.parse(text);
      } catch {
        return res.status(400).json({
          ok: false,
          errorCode: 'invalid_json',
          message: 'Request body must be valid JSON.',
        });
      }
      if (!body || typeof body !== 'object') {
        return res.status(400).json({
          ok: false,
          errorCode: 'invalid_json',
          message: 'Request body must be a JSON object.',
        });
      }
      try {
        const result = await saveAbapWorkspaceInternal(userId, {
          files: body.files,
          expectedRevision: body.expectedRevision,
          client: body.client || 'vscode-adt',
          starterId: body.starterId,
          activeFile: body.activeFile,
        });
        const status = result.status || (result.ok ? 200 : 500);
        return res.status(status).json(result);
      } catch (err) {
        cds.log('abap-workspace').error('PUT /internal/abap-workspace failed:', err?.message ?? err);
        return res.status(500).json({ ok: false, errorCode: 'internal_error', message: 'Failed to save workspace.' });
      }
    }
  );

  // Tutorial feedback bridge. Express handler (rather than letting CAP expose
  // the action over OData) so we can derive the originating client IP from
  // X-Forwarded-For and inject it into req.data via AsyncLocalStorage + a
  // srv.before hook (see the 'served' handler below). CAP 9.9.1 strictly
  // validates action arguments and rejects unknown properties, so _clientIp
  // cannot ride on the action payload itself.
  app.post('/feedback/submit', express.json({ limit: '8kb' }), async (req, res) => {
    // Resolve credstore-first (env fallback), NOT process.env directly — the
    // hashing path (srv/lib/feedback-salt.js) reads the same alias via
    // resolveSecret(), so admin-UI rotations at /admin-ui/#secrets-display take
    // effect here without a `cf set-env … && cf restart`. Reading process.env
    // here defeated that: a credstore-only secret still 503'd the whole form (#1889).
    if (!(await resolveSecret('SUBMISSION_SALT_SECRET', { logTag: '[feedback-submit]' }))) {
      return res.status(503).json({ error: 'feedback service unavailable' });
    }
    const clientIp = clientIpFrom(req);

    await feedbackContext.run({ clientIp }, async () => {
      try {
        const dev = await cds.connect.to('DeveloperService');
        const result = await dev.send('submitTutorialFeedback', req.body || {});
        res.status(200).json({ submissionId: result.submissionId });
      } catch (e) {
        const code = Number(e.code);
        if (code === 400 || code === 429 || code === 503) {
          res.status(code).json({ error: e.message });
        } else {
          cds.log('feedback').error(e);
          res.status(500).json({ error: 'internal_error' });
        }
      }
    });
  });

  // #3149 Phase 3 — Public SAP Community thread discovery + mission-level
  // discussion rollup. Covered by the existing `^/feedback/(.*)$` anonymous
  // route in approuter/xs-app.json. Fail-open: returns an empty threads list
  // if Khoros is unreachable.
  app.get('/feedback/community-threads', async (req, res) => {
    const kind = String(req.query.kind || 'tutorial').trim().toLowerCase();
    const slug = String(req.query.slug || '').trim().toLowerCase();
    const title = String(req.query.title || '').trim();
    if (!slug || slug.length > 200) {
      return res.status(400).json({ error: 'slug query parameter is required' });
    }
    if (!['tutorial', 'mission'].includes(kind)) {
      return res.status(400).json({ error: "kind must be 'tutorial' or 'mission'" });
    }
    try {
      const { getTutorialCommunityDiscussions, getMissionCommunityDiscussions } =
        await import('./lib/khoros-discussions.js');
      const payload =
        kind === 'mission'
          ? await getMissionCommunityDiscussions({ slug, title })
          : await getTutorialCommunityDiscussions({ slug, title });
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      return res.status(200).json(payload);
    } catch (err) {
      cds.log('feedback').warn('community-threads lookup failed (fail-open):', err.message);
      return res.status(200).json({
        kind,
        slug,
        title: title || slug,
        canonicalThreadUrl: null,
        tutorialCanonicalThreads: [],
        searchUrl: `https://community.sap.com/t5/forums/searchpage/tab/message?q=${encodeURIComponent(title || slug)}`,
        askUrl: 'https://community.sap.com/t5/technology-q-a/qa-p/technology-questions',
        threads: [],
      });
    }
  });

  // Reserve POST /chat/stream BEFORE CAP mounts ChatService at /chat. The
  // OData router on /chat would otherwise interpret 'stream' as a resource
  // and return 404. Body parser runs here; auth + business logic are bound
  // lazily in 'served' via chatStreamHandler.
  app.post('/chat/stream', express.json({ limit: '64kb' }), (req, res, next) => chatStreamHandler(req, res, next));

  // FIX 7: host-header injection guard. Prefer trusted config (DB resolver or
  // VCAP_APPLICATION) over raw request headers. When falling back to headers,
  // mark the response non-cacheable and Vary on the spoofable headers.
  function a2aBaseUrlFallback(req) {
    try {
      const uris = JSON.parse(process.env.VCAP_APPLICATION || '{}').application_uris;
      if (Array.isArray(uris) && uris[0]) return `https://${uris[0]}`;
    } catch { /* fall through */ }
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    return `${proto}://${host}`;
  }

  // A2A Agent Card (public discovery) — served on the already-public
  // /.well-known/* approuter route. No secrets; matches A2A discovery model. (#1220)
  app.get('/.well-known/agent-card.json', async (req, res) => {
    const cfg = await resolveA2aSettings();
    const baseUrl = cfg.publicBaseUrl || a2aBaseUrlFallback(req);
    // Always mark private+no-store so a shared cache never serves a card
    // built from one client's Host header to another client.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'X-Forwarded-Host, Host');
    res.json(buildAgentCard({ baseUrl, tokenUrl: cfg.tokenUrl, enabled: cfg.enabled }));
  });

  // JWKS key-distribution for the signed provenance envelope (#2245). Public,
  // anonymous — clients verify JWS signatures with these public keys.
  app.get('/.well-known/tutorial-provenance/jwks.json', jwksHandler);

  // MCP discovery manifest (public, anonymous) — served on the already-public
  // /.well-known/* approuter route. Metadata only: advertises the anonymous
  // SearchService tier (/mcp/search) + its tools and points to the OAuth-gated
  // /mcp-auth/api tier via protected-resource metadata. No secrets, no new
  // invocation surface. (#agent-readiness)
  app.get('/.well-known/mcp.json', (req, res) => {
    const baseUrl = a2aBaseUrlFallback(req);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Vary', 'X-Forwarded-Host, Host');
    res.json(buildMcpManifest({ baseUrl }));
  });

  // A2A consumption guide (public). Read from disk with fs (NOT res.sendFile —
  // sendFile with a file:// URL path is unreliable on Windows). Served from
  // srv/mcp/ (NOT docs/) because docs/ is not packaged into the deployed srv
  // module — cds build copies the whole srv/ tree to gen/srv, so the guide must
  // live under srv/ to reach CF. Mirrors the deployed srv/mcp/prompts/*.md. (#1220)
  app.get('/.well-known/a2a-instructions.md', (_req, res) => {
    try {
      const p = fileURLToPath(new URL('./mcp/a2a-instructions.md', import.meta.url));
      res.type('text/markdown').send(readFileSync(p, 'utf8'));
    } catch (e) {
      cds.log('a2a').warn(`a2a-instructions.md unreadable — ${e.message}`);
      res.status(404).type('text/plain').send('A2A instructions not found');
    }
  });

  // GraphQL SDL (public). Serves the schema advertised on /api-docs/graphql/ and
  // hugo/data/api_endpoints.yaml. Same disk-read rationale as the a2a guide above:
  // scripts/emit-graphql-sdl.ts writes srv/graphql/schema.graphql (gitignored), which
  // cds build ships to gen/srv/srv/graphql/. Registered in bootstrap so it beats
  // graphql-config's `app.use('/graphql', …)` prefix mount ('served') for this exact
  // path. text/plain so browsers render it inline. (#2227)
  app.get('/graphql/schema.graphql', (_req, res) => {
    try {
      const p = fileURLToPath(new URL('./graphql/schema.graphql', import.meta.url));
      res.type('text/plain; charset=utf-8')
        .set('Cache-Control', 'public, max-age=3600')
        .send(readFileSync(p, 'utf8'));
    } catch (e) {
      cds.log('graphql').warn(`schema.graphql unreadable — ${e.message}`);
      res.status(404).type('text/plain').send('GraphQL SDL not available');
    }
  });

  // A2A JSON-RPC endpoint. Body parser here; the CAP auth chain wraps it in
  // 'served' (like /chat/stream) so cds.context.user is populated. Reserved in
  // bootstrap before CAP mounts A2aService at /a2a. (#1220)
  app.post('/a2a', express.json({ limit: '64kb' }), (req, res, next) => a2aHandler(req, res, next));

  // MCP_AUTH_ENABLED kill switch — evaluated per-request so toggling DB-backed
  // ImsConfig flag.mcp.auth takes effect within the flag cache TTL without a
  // process restart (#1105, #2060, #3609). Must sit BEFORE both /mcp-auth and
  // /mcp-pat rewrites/auth so disabling short-circuits the whole stack with 503.
  const mcpAuthKillSwitch = (_req, res, next) => {
    if (!isFlagEnabled('MCP_AUTH_ENABLED')) {
      return res.status(503).send('Phase 2 MCP auth disabled');
    }
    return next();
  };
  app.use('/mcp-auth', mcpAuthKillSwitch);
  app.use('/mcp-pat',  mcpAuthKillSwitch);

  // /mcp-auth/* (OAuth tier) → /mcp/* rewrite (Phase 2 #1105). The approuter
  // fronts /mcp-auth/* with authenticationType:'xsuaa' and forwards the real
  // user JWT verbatim; srv serves MCP at /mcp/<svc> (e.g. /mcp/api), so we
  // re-mount the path here. CAP's auth strategy picks up the forwarded JWT when
  // the request reaches the /mcp/api mount, enforcing @requires:'authenticated-user'
  // on the DeveloperService handlers. Root-level (not app.use('/mcp-auth',…)) for
  // the same re-dispatch reason as the PAT block below. No credential check here
  // — XSUAA already gated it at the approuter; anonymous JWTs are rejected by
  // CAP auth at the mount.
  app.use((req, _res, next) => {
    if (!req.url.startsWith('/mcp-auth/') && req.url !== '/mcp-auth') return next();
    const rest = req.url.slice('/mcp-auth'.length) || '/';
    req.url = '/mcp' + rest;
    if (req.originalUrl) req.originalUrl = req.url;
    next();
  });

  // [#MED-10] Canonicalize case on MCP / headless-PAT prefixes and MCP service
  // segment ONLY (preserving OData entity case after /admin-pat/, e.g. /admin-pat/Tutorials).
  app.use((req, _res, next) => {
    const qIdx = req.url.indexOf('?');
    const pathname = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    const query = qIdx >= 0 ? req.url.slice(qIdx) : '';
    let rewritten = pathname;
    const mcpMatch = pathname.match(/^\/(mcp(?:-pat|-admin|-auth)?)(?:\/([^/]+))?(\/.*)?$/i);
    if (mcpMatch) {
      const prefix = '/' + mcpMatch[1].toLowerCase();
      const seg = mcpMatch[2] ? '/' + mcpMatch[2].toLowerCase() : '';
      const tail = mcpMatch[3] || '';
      rewritten = prefix + seg + tail;
    } else if (/^\/admin-pat(?=\/|$)/i.test(pathname)) {
      rewritten = '/admin-pat' + pathname.slice('/admin-pat'.length);
    } else if (/^\/graphql-pat$/i.test(pathname)) {
      rewritten = '/graphql-pat';
    }
    if (rewritten !== pathname) {
      req.url = rewritten + query;
      if (req.originalUrl) req.originalUrl = req.url;
    }
    next();
  });

  async function enforceMcpAdminGate(req, res) {
    const f = mcpFlags();
    if (f.phase3 === false || f.adminTools === false) {
      res.status(503).send('Phase 3 admin MCP disabled');
      return false;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
      if (secFetchSite === 'cross-site') {
        res.status(403).json({
          jsonrpc: '2.0',
          error: { code: -32003, message: 'Forbidden: cross-site request rejected.' },
          id: null,
        });
        return false;
      }
      const origin = req.headers.origin;
      if (origin !== undefined) {
        let originHost = null;
        try {
          const parsed = new URL(String(origin));
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            originHost = parsed.host.toLowerCase();
          }
        } catch { /* invalid or "null" origin */ }
        const reqHost = String(req.headers.host || '').split(',')[0].trim().toLowerCase();
        const isSameHost = Boolean(originHost && reqHost && originHost === reqHost);
        if (!isSameHost) {
          const { allowedCorsOrigins } = await resolveTenantSettings();
          const allowed = new Set(
            String(allowedCorsOrigins || '').split(',').map((s) => s.trim()).filter(Boolean),
          );
          if (!allowed.has(origin)) {
            res.status(403).json({
              jsonrpc: '2.0',
              error: { code: -32003, message: 'Forbidden: untrusted Origin rejected.' },
              id: null,
            });
            return false;
          }
        }
      }
    }
    return true;
  }

  // /mcp-admin/* (OAuth tier, admin tools) → /mcp/admin/* rewrite (Phase 3 WS2 #1106).
  // [#MED-10] Also enforce the same kill-switch & Origin/Sec-Fetch-Site gate directly
  // on `/mcp/admin` so reaching srv bypassing `/mcp-admin` gets identical protection.
  app.use(async (req, res, next) => {
    const isAlias = req.url.startsWith('/mcp-admin/') || req.url.startsWith('/mcp-admin?') || req.url === '/mcp-admin';
    const isDirectMount = req.url.startsWith('/mcp/admin/') || req.url.startsWith('/mcp/admin?') || req.url === '/mcp/admin';
    if (!isAlias && !isDirectMount) return next();
    if (!(await enforceMcpAdminGate(req, res))) return;
    if (isAlias) {
      const rest = req.url.slice('/mcp-admin'.length) || '/';
      req.url = '/mcp/admin' + (rest === '/' ? '' : rest);
      if (req.originalUrl) req.originalUrl = req.url;
    }
    next();
  });

  // PAT middleware — resolves Bearer pat_... to synthetic req.user for the
  // /mcp-pat/* prefix, then rewrites the URL to the real MCP mount (Phase 2 #1105).
  //
  // Mounted at ROOT (not app.use('/mcp-pat', …)) on purpose: CAP mounts the MCP
  // adapter with app.use('/mcp/api', …) on the root app, so to re-dispatch there
  // we must rewrite req.url on the SAME (root) routing context. A middleware
  // mounted under '/mcp-pat' runs in a prefix-stripped sub-context and cannot
  // re-match the sibling '/mcp' mount — that produced a 404 (verified).
  //
  // We gate on the /mcp-pat/ prefix manually so a stray Bearer pat_ header on
  // /api or /chat is never misinterpreted. Services expose MCP at /mcp/<svc>
  // (e.g. DeveloperService at /mcp/api — see cap-mcp-shadowed-by-odata-shared-path);
  // /mcp-pat/api → /mcp/api, /mcp-pat/search → /mcp/search, etc.
  app.use((req, res, next) => {
    if (!req.url.startsWith('/mcp-pat/') && req.url !== '/mcp-pat') return next();
    // /mcp-pat/* is the PAT tier — a Bearer pat_ token is mandatory here. The
    // approuter fronts this route with authenticationType:'none' (the PAT, not
    // XSUAA, is the credential), so we must reject a missing/non-PAT credential
    // explicitly rather than letting it fall through to CAP's auth as anonymous.
    const authz = req.headers?.authorization;
    if (!authz || !authz.startsWith('Bearer pat_')) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Authorization error (401): PAT required on /mcp-pat/*.' },
        id: req.body?.id ?? null
      });
    }
    return patMiddleware(req, res, (err) => {
      if (err) return next(err);
      const rest = req.url.slice('/mcp-pat'.length) || '/'; // '/api', '/search', …
      req.url = '/mcp' + rest;
      if (req.originalUrl) req.originalUrl = req.url;
      next();
    });
  });

  // Headless admin PAT: recognize Bearer pat_ on /admin-pat/* and /graphql-pat,
  // rewrite to the real /admin + /graphql routers. Flag-gated, fully additive.
  // Mirrors the /mcp-pat block above — same root-mount rationale applies (#2574).
  app.use((req, res, next) => {
    const u = req.url;
    const isAdminPat = u.startsWith('/admin-pat/') || u === '/admin-pat';
    const isGqlPat = u === '/graphql-pat' || u.startsWith('/graphql-pat?');
    if (!isAdminPat && !isGqlPat) return next();
    if (!isFlagEnabled('PAT_ADMIN_SCOPE_ENABLED')) return next(); // flag off → path inert (404)
    const authz = req.headers?.authorization;
    if (!authz || !authz.startsWith('Bearer pat_')) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({ error: 'PAT required on headless admin routes' });
    }
    return patMiddleware(req, res, (err) => {
      if (err) return next(err);
      if (isAdminPat) {
        const rest = req.url.slice('/admin-pat'.length) || '/';
        req.url = '/admin' + rest;
      } else {
        req.url = '/graphql' + req.url.slice('/graphql-pat'.length); // preserves ?query
      }
      if (req.originalUrl) req.originalUrl = req.url;
      next();
    });
  });

  // Phase 3 (#1106): mount the compose router for R/P-bearing services at their
  // MCP path so it serves tools + resources + prompts instead of @cap-js/mcp's
  // plain (tools-only) adapter.
  //
  // WHY HERE (bootstrap, not 'served'): Express matches first-registered. CAP
  // mounts each service's @cap-js/mcp protocol adapter (/mcp/graph etc.) during
  // its own serve step — AFTER 'bootstrap' fires. Registering our router in
  // 'bootstrap' (same hook as the /mcp-auth and /mcp-pat rewrites above) wins
  // the route ahead of the plugin's autowired mount. Mounting in 'served' would
  // register after CAP's adapter and silently lose the race → tools-only
  // (Phase-2) behavior, which fails SAFE but fails this task.
  //
  // Lazy service resolution: cds.services.<Name> is not connected yet at
  // bootstrap. We defer the lookup + one-time compose-router build to the first
  // request (which can only arrive after 'served'). If the service never comes
  // up (e.g. KG disabled), we fall through to next() and CAP's plain adapter (or
  // a 404) handles it.
  //
  // Path derivation: hardcoded per-service MCP paths — KnowledgeGraphService's
  // @protocol pins {kind:'mcp', path:'/mcp/graph'}. WS2 adds /mcp/admin.
  // makeComposeRouter returns a bare express.Router — mount it DIRECTLY (no
  // .router unwrap; that's only for CAP's HttpAdapter instances).
  if (mcpFlags().phase3) {
    // [ [ mcpPath, serviceName ], … ] — Phase 3 R/P services. AdminService (WS2).
    const RP_MOUNTS = [['/mcp/graph', 'KnowledgeGraphService'], ['/mcp/admin', 'AdminService']];
    for (const [mcpPath, name] of RP_MOUNTS) {
      let composed = null; // built once, on first request
      app.use(mcpPath, (req, res, next) => {
        if (composed === null) {
          const srv = cds.services[name];
          if (!srv) return next(); // service not up → let CAP/plain adapter handle it
          const handlers = [
            ...(cds.middlewares?.before ?? []),
            makeComposeRouter(srv),
            ...(cds.middlewares?.after ?? []),
          ].flat(Infinity).filter(Boolean);
          const router = express.Router();
          router.use(...handlers);
          composed = router;
          cds.log('mcp-compose').info(`compose router mounted for ${name} at ${mcpPath}`);
        }
        return composed(req, res, next);
      });
    }
  } else {
    cds.log('mcp-compose').warn('MCP_PHASE3_ENABLED=false — compose router NOT mounted; @cap-js/mcp serves tools only');
  }

  // Same: reserve GET /admin/embeddings/stats BEFORE CAP mounts AdminService
  // at /admin. Auth + business logic bound lazily in 'served'.
  app.get('/admin/embeddings/stats', (req, res, next) => embeddingsStatsHandler(req, res, next));

  // #805 — Reserve /admin/metrics/live BEFORE CAP mounts AdminService.
  // The real handler is late-bound in cds.on('served') below.
  app.get('/admin/metrics/live', (req, res) => metricsLiveHandler(req, res));

  // Reserve ALL /admin/analytics/* requests BEFORE CAP mounts AdminService at /admin.
  // Without this reservation AdminService's OData router intercepts /admin/analytics/*
  // and returns "Invalid resource path AdminService.analytics". CDS will also mount
  // Analytics Builder Phase 1 — streaming CSV export. Mounted BEFORE the
  // /admin/analytics OData router (line below) so the POST .../export path
  // reaches our handler instead of being claimed by the OData layer (which
  // would 404 on unknown action paths). Same allowlist + admin scope as
  // runSelectQuery (handler enforces Admin via req.user.is). Bypasses
  // runSelectQuery's 5k row cap (capped at 100k / 60s wall-clock).
  const _exportContextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _exportAuthMw    = principalAuthMiddleware()    || ((req, res, next) => next());
  app.post('/admin/analytics/export',
    _exportContextMw, _exportAuthMw,
    express.json({ limit: '100kb' }),
    (req, res, next) => Promise.resolve(exportSelectQueryHandler(req, res)).catch(next));

  // Advocate photo upload — multipart/form-data REST endpoint (issue #417).
  // Replaces the base64-over-OData $batch shape with a canonical binary
  // upload, removing the ~25% base64 inflation and freeing the codebase
  // from the @cds.server.body_parser.limit: '8mb' annotation on
  // AdminService that the old path required.
  //
  // Reserved BEFORE CAP mounts AdminService at /admin (the OData adapter
  // would otherwise intercept /admin/advocates/* and return 'Invalid
  // resource path'). Same pattern as /admin/analytics/export above.
  //
  // Auth: cds.middlewares.auth() gates on the user being authenticated
  // (XSUAA in prod, mocked admin in tests). AdminService.@requires('Admin')
  // would normally enforce the scope at the service layer, but for a raw
  // express route we have to gate explicitly. Done inside the handler:
  // req.user.is('Admin') must be true. cds.middlewares.context() populates
  // req.user with the authenticated identity.
  //
  // Body: JSON base64 (NOT multipart/form-data). The multipart binary POST was
  // silently stalled/blocked by the Akamai edge on developers.sap.com while working
  // on the raw cfapps approuter URL; JSON rides the same xsuaa + CSRF path the admin
  // OData $batch uses through the CDN. base64 of a 5 MB image ≈ 6.7 MB → 8 MB parser
  // limit; decodeBase64Upload re-enforces the 5 MB decoded-byte cap. The photo now
  // arrives as the JSON field `photoBase64`.
  const _photoContextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _photoAuthMw    = principalAuthMiddleware()    || ((req, res, next) => next());
  app.post('/admin/advocates/:slug/photo',
    _photoContextMw, _photoAuthMw,
    // Capture the authenticated user onto req._capturedUser before the body parser
    // runs (see srv/lib/resolve-user.js) — retained from the multipart era so the
    // auth resolution order below is unaffected by any stream/body middleware.
    captureUserMiddleware(cds),
    express.json({ limit: '8mb' }),
    async (req, res) => {
      try {
        // Admin scope check. AdminService.@requires('Admin') applies to
        // OData ops served at /admin/<entity>; this REST route bypasses
        // CAP's service-layer gate so we enforce here.
        //
        // Resolution order (see srv/lib/resolve-user.js):
        //   1. req._capturedUser — stashed by captureUserMiddleware.
        //   2. cds.context.user — canonical CAP source.
        //   3. req.user — legacy fallback for mocked-auth / basic-auth.
        // First candidate with a real (non-anonymous) id wins.
        const user = resolveUser(req, cds);
        if (!user) {
          return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Authentication required' });
        }
        if (typeof user.is === 'function' && !user.is('Admin')) {
          return res.status(403).json({ error: 'FORBIDDEN', message: 'Admin scope required' });
        }
        const { slug } = req.params;
        if (!slug || typeof slug !== 'string') {
          return res.status(400).json({ error: 'BAD_SLUG', message: 'slug path param required' });
        }
        // JSON base64 → Buffer (5 MB decoded cap). Downstream processUpload does the
        // real image validation (MIME allow-list, dimensions, animated-GIF reject).
        const { buffer, mimeType } = decodeBase64Upload(req.body, { maxBytes: 5 * 1024 * 1024 });
        // Resolve slug → advocate ID (FK to upsert against).
        const db = await cds.connect.to('db');
        const { Advocates } = cds.entities('com.sap.developers.ims');
        const adv = await db.run(
          SELECT.one.from(Advocates).columns('ID', 'slug').where({ slug: slug.toLowerCase() }),
        );
        if (!adv) {
          return res.status(404).json({ error: 'NOT_FOUND', message: `no advocate with slug '${slug}'` });
        }
        const result = await uploadAndUpsertAdvocatePhoto({
          advocateID: adv.ID,
          slug: adv.slug,
          buffer,
          mimeType: mimeType || 'image/jpeg',
        });
        return res.json({
          slug: adv.slug,
          sizeBytes: result.sizeBytes,
          sha256: result.sha256,
          photoUrl: result.photoUrl,
        });
      } catch (e) {
        // decodeBase64Upload + processUpload throw typed/message errors: missing
        // field, invalid MIME, oversize, animated GIFs, unparseable bytes.
        const code = e.code === 'NOT_FOUND' ? 'NOT_FOUND'
                   : e.code === 'MISSING_FIELD' ? 'MISSING_FIELD'
                   : e.code === 'TOO_LARGE' || /too large/i.test(e.message) ? 'TOO_LARGE'
                   : /unsupported MIME/i.test(e.message) ? 'BAD_MIME'
                   : /animated/i.test(e.message) ? 'ANIMATED'
                   : e.code === 'BAD_IMAGE' || /invalid image/i.test(e.message) ? 'BAD_IMAGE'
                   : 'UPLOAD_FAILED';
        const status = code === 'NOT_FOUND' ? 404 : 400;
        return res.status(status).json({ error: code, message: e.message });
      }
    });

  // ── Issue #3344: SAGE VS Code extension upload (Admin) + download (Tutorial.Author / Admin) ──
  // Reserved BEFORE CAP mounts AdminService at /admin and DeveloperService at /api.
  app.post('/admin/sage-releases/:id/upload',
    _photoContextMw, _photoAuthMw,
    captureUserMiddleware(cds),
    express.json({ limit: '50mb' }),
    async (req, res) => {
      try {
        const user = resolveUser(req, cds);
        if (!user) {
          return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Authentication required' });
        }
        if (typeof user.is === 'function' && !user.is('Admin')) {
          return res.status(403).json({ error: 'FORBIDDEN', message: 'Admin scope required' });
        }
        const { id } = req.params;
        if (!id || typeof id !== 'string') {
          return res.status(400).json({ error: 'MISSING_ID', message: 'Release ID required' });
        }
        const { buffer, filename } = decodeVsixBase64Upload(req.body);
        const result = await uploadSageReleaseAsset({
          releaseId: id,
          buffer,
          filename,
        });
        return res.json(result);
      } catch (e) {
        const code = e.code || 'UPLOAD_FAILED';
        const status = code === 'NOT_FOUND' ? 404 : 400;
        return res.status(status).json({ error: code, message: e.message });
      }
    });

  const requireAuthorOrAdmin = (req, res) => {
    const user = resolveUser(req, cds);
    if (!user) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Sign in required' });
      return null;
    }
    if (!(user.is?.('Tutorial.Author') || user.is?.('Admin'))) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Tutorial.Author role required to download SAGE' });
      return null;
    }
    return user;
  };

  // Issue #3448: Anonymous SAGE version-check metadata endpoint (version,
  // required/recommended policy, release notes, SHA-256 hash). Cached in-memory
  // for 30s (and busted on AdminService writes/uploads) to avoid repeated DB/MD work.
  const evaluateCachedSageVersion = createCachedSageVersionEvaluator({
    loadRows: async () => {
      const db = await cds.connect.to('db');
      const { SageReleases } = cds.entities('com.sap.developers.ims');
      return db.run(
        SELECT.from(SageReleases)
          .columns('ID', 'version', 'title', 'releaseNotes', 'isLatest', 'isRequired', 'publishedAt', 'filename', 'byteSize', 'contentHash', 'hasAsset')
          .where({ hasAsset: true }),
      );
    },
    renderMarkdownFn: renderMarkdown,
    ttlMs: 30_000,
  });

  app.get('/api/sage/version', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const currentRaw = typeof req.query?.current === 'string' ? req.query.current : null;
      const payload = await evaluateCachedSageVersion(currentRaw);
      return res.json(payload);
    } catch (err) {
      return res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.get('/api/sage/releases',
    _photoContextMw, _photoAuthMw,
    captureUserMiddleware(cds),
    async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!requireAuthorOrAdmin(req, res)) return;
      try {
        const db = await cds.connect.to('db');
        const { SageReleases } = cds.entities('com.sap.developers.ims');
        const rows = await db.run(
          SELECT.from(SageReleases)
            .columns('ID', 'version', 'title', 'releaseNotes', 'isLatest', 'isRequired', 'publishedAt', 'filename', 'byteSize', 'contentHash', 'hasAsset')
            .where({ hasAsset: true })
            .orderBy({ isLatest: 'desc', publishedAt: 'desc', version: 'desc' }),
        );
        return res.json({
          releases: (rows || []).map((r) => ({
            id: r.ID,
            version: r.version,
            title: r.title || `SAGE ${r.version}`,
            releaseNotes: r.releaseNotes || '',
            releaseNotesHtml: renderMarkdown(r.releaseNotes),
            isLatest: Boolean(r.isLatest),
            isRequired: Boolean(r.isRequired),
            publishedAt: r.publishedAt,
            filename: r.filename || `sage-tutorial-extension-${r.version}.vsix`,
            byteSize: r.byteSize ?? null,
            contentHash: r.contentHash || null,
            downloadUrl: `/api/sage/releases/${encodeURIComponent(r.version)}/download`,
          })),
        });
      } catch (err) {
        return res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
      }
    });

  app.get('/api/sage/releases/:version/download',
    _photoContextMw, _photoAuthMw,
    captureUserMiddleware(cds),
    async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!requireAuthorOrAdmin(req, res)) return;
      try {
        const db = await cds.connect.to('db');
        const { SageReleases } = cds.entities('com.sap.developers.ims');
        const rawVersion = String(req.params.version || '').trim();
        let row = null;
        if (rawVersion.toLowerCase() === 'latest') {
          row = await db.run(
            SELECT.one.from(SageReleases)
              .where({ hasAsset: true })
              .orderBy({ isLatest: 'desc', publishedAt: 'desc', version: 'desc' }),
          );
        } else {
          let norm = rawVersion;
          try { norm = normalizeSageVersion(rawVersion); } catch { /* allow direct lookup */ }
          row = await db.run(
            SELECT.one.from(SageReleases)
              .where({ version: norm, hasAsset: true }),
          );
        }
        if (!row) {
          return res.status(404).json({ error: 'NOT_FOUND', message: 'Requested SAGE release not found' });
        }
        const got = await getSageReleaseStream(row);
        if (!got || !got.stream) {
          return res.status(404).json({ error: 'ASSET_MISSING', message: 'SAGE release binary not found in object store' });
        }
        const safeName = String(got.filename || row.filename || `sage-tutorial-extension-${row.version}.vsix`).replace(/["\r\n]/g, '');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (row.contentHash) {
          res.setHeader('X-Sage-Content-Hash', String(row.contentHash));
        }
        if (row.byteSize) {
          res.setHeader('Content-Length', String(row.byteSize));
        }
        got.stream.on('error', (err) => {
          if (!res.headersSent) {
            res.status(500).json({ error: 'STREAM_ERROR', message: err.message });
          } else {
            res.destroy(err);
          }
        });
        got.stream.pipe(res);
      } catch (err) {
        return res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
      }
    });

  // ── Petoberfest: JSON base64 upload (authenticated) + photo serve (public/admin) ──
  // Reserved BEFORE CAP mounts PetoberfestService at /petoberfest-api and
  // AdminService at /admin — same rationale as the advocate photo route above.
  //
  // Transport is JSON (NOT multipart/form-data): the multipart binary POST was silently
  // stalled/blocked by the Akamai edge on developers.sap.com while working fine on the raw
  // cfapps approuter URL. JSON rides the same xsuaa + CSRF path that /chat/stream and the
  // /api/* islands use successfully through the CDN. base64 of a 10 MB image ≈ 13.3 MB, so
  // the parser limit is 16 MB; decodePhotoUpload re-enforces the 10 MB decoded-byte cap.
  const _petCtxMw  = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _petAuthMw = principalAuthMiddleware()    || ((req, res, next) => next());

  app.post('/petoberfest-api/:slug/upload',
    _petCtxMw, _petAuthMw, captureUserMiddleware(cds), express.json({ limit: '16mb' }),
    async (req, res) => {
      try {
        const user = resolveUser(req, cds);
        if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Sign in to upload' });
        const { buffer, mimeType } = decodePhotoUpload(req.body);
        const db = await cds.connect.to('db');
        const out = await uploadPetSubmission(db, {
          slug: req.params.slug, user, buffer,
          mimeType: mimeType || 'application/octet-stream', petName: req.body?.petName,
        });
        if (out.duplicate) return res.status(409).json({ error: 'DUPLICATE', message: 'You already uploaded this photo' });
        return res.json({ id: out.id, awarded: out.awarded, moderation: out.moderation });
      } catch (e) {
        const code = e.code === 'NOT_FOUND' ? 'NOT_FOUND'
                   : e.code === 'MISSING_FIELD' ? 'MISSING_FIELD'
                   : e.code === 'TOO_LARGE' || /too large/i.test(e.message) ? 'TOO_LARGE'
                   : /unsupported MIME/i.test(e.message) ? 'BAD_MIME'
                   : /animated/i.test(e.message) ? 'ANIMATED'
                   : e.code === 'BAD_IMAGE' || /invalid image/i.test(e.message) ? 'BAD_IMAGE'
                   : 'UPLOAD_FAILED';
        const status = code === 'NOT_FOUND' ? 404 : e.code === 'UNAUTHENTICATED' ? 401 : 400;
        return res.status(status).json({ error: code, message: e.message });
      }
    });

  // Public photo serve — APPROVED only (404 otherwise so unapproved can't leak).
  app.get('/petoberfest-api/photo/:id', async (req, res) => {
    try {
      const db = await cds.connect.to('db');
      const size = req.query.size === 'thumb' ? 'thumb' : 'display';
      const p = await fetchPetPhoto(db, { id: req.params.id, size, requireApproved: true });
      if (!p) return res.status(404).end();
      return sendPetPhoto(res, p);
    } catch (e) { cds.log('petoberfest').error(e); return res.status(500).end(); }
  });

  // Admin photo serve — any moderation state (Author/Admin gated) for queue thumbnails.
  app.get('/admin/petoberfest/photo/:id',
    _petCtxMw, _petAuthMw,
    async (req, res) => {
      const user = resolveUser(req, cds);
      if (!user) return res.status(401).end();
      if (!(user.is?.('Admin') || user.is?.('Tutorial.Author'))) return res.status(403).end();
      try {
        const db = await cds.connect.to('db');
        const size = req.query.size === 'thumb' ? 'thumb' : 'display';
        const p = await fetchPetPhoto(db, { id: req.params.id, size, requireApproved: false });
        if (!p) return res.status(404).end();
        return sendPetPhoto(res, p, { isPrivate: true });
      } catch (e) { cds.log('petoberfest').error(e); return res.status(500).end(); }
    });

  // AnalyticsService at /admin/analytics (after this reservation), so calling next()
  // passes the request through to the AnalyticsService OData layer registered by CDS.
  app.use('/admin/analytics', (req, res, next) => analyticsOdataRouter(req, res, next));

  // #977 - Reserve /admin/data-privacy/* BEFORE CAP mounts DataPrivacyService.
  // Same trap/fix as /admin/analytics above: AdminService's OData adapter mounts
  // at /admin and would otherwise swallow /admin/data-privacy/* as
  // "Invalid resource path AdminService.data-privacy". Wired to the real adapter
  // in 'served'.
  app.use('/admin/data-privacy', (req, res, next) => dataPrivacyOdataRouter(req, res, next));

  // #977 - Rewrite bare GET /dpp/retention to /dpp/retention/iLMObjects so root
  // discovery probes and smoke checks hit the RetentionService REST adapter
  // (with full CAP auth enforcement) instead of falling through to 404.
  app.use('/dpp/retention', (req, _res, next) => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '')) {
      req.url = '/iLMObjects';
    }
    next();
  });

  // Reserve GET /admin/exports/exportLegacyData BEFORE CAP mounts ExportsService at
  // /admin/exports. Without this, AdminService's OData adapter (mounted at /admin)
  // would intercept the path first and return "Invalid resource path". Auth +
  // streaming logic are bound lazily in 'served' via wireExportsBridge().
  registerExportsBridge(app);

  // Reserve POST /api/codecheck and POST /api/validate-answer BEFORE CAP mounts
  // DeveloperService at /api. Without this, DeveloperService's OData adapter
  // (mounted at /api by `cds.serve`) intercepts /api/* path segments first and
  // returns "Invalid resource path" — the express handlers mounted in 'served'
  // never get a chance to match. Issue #314 surfaced the resulting 404.
  // Auth + context middlewares are looked up the same way the export bridge
  // above does — fall back to a no-op when CAP middlewares aren't yet wired.
  const _apiContextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const _apiAuthMw    = principalAuthMiddleware()    || ((req, res, next) => next());

  // AI code-check endpoint (issue #171, #3367). Body limit is 96 KB to accommodate
  // Base64 encoding overhead on a 20 KB single-file upload (~27 KB Base64 + JSON) —
  // the handler itself enforces the 20 KB decoded byte cap and runs the BTP Malware
  // Scanning Service gate before grading. Rate limits (30/hour per user, 5/5min per
  // step) are enforced inside the handler too.
  const codeCheckHandler = makeCodeCheckHandler({
    callModel: defaultCallModel,
    loadStepText: defaultLoadStepText,
    loadGradingContext: defaultLoadGradingContext,
    scanSubmission: defaultScanSubmission,
  });
  app.post('/api/codecheck',
    express.json({ limit: '96kb' }),
    _apiContextMw, _apiAuthMw,
    (req, res, next) => Promise.resolve(codeCheckHandler(req, res)).catch(next)
  );

  // AI free-text answer grader (issue #209). Same auth + rate-limit shape as
  // /api/codecheck. Body cap is smaller (5 KB inside the handler) — text
  // answers are smaller than code. defaultCallModel is reused as-is from
  // code-check-llm.js; only the schema differs (passed via dispatch).
  const validateAnswerHandler = makeValidateAnswerHandler({
    callModel: defaultCallModel,
    loadQuestion: defaultLoadQuestion,
    loadGradingContext: defaultLoadGradingContext,
  });
  app.post('/api/validate-answer',
    express.json({ limit: '64kb' }),
    _apiContextMw, _apiAuthMw,
    (req, res, next) => Promise.resolve(validateAnswerHandler(req, res)).catch(next)
  );

  // [#3483] Author-authenticated deterministic quiz validator for QA preview
  // (`/tutorials-qa/*`). Prefers `StagedRulesVrAnswers` over live Production
  // `TutorialValidationRules` so authors can verify PR quiz edits on QA while
  // Production learners continue grading against untouched live rows. Covered
  // by approuter's `^/author/(.*)$` route (xsuaa + sap.default + Tutorial.Author)
  // and reserved BEFORE CAP mounts AuthorService at /author.
  app.post('/author/validate-rule-qa',
    express.json({ limit: '64kb' }),
    _apiContextMw, _apiAuthMw,
    (req, res, next) => Promise.resolve(checkValidationRuleQaHandler(req, res)).catch(next)
  );

  // Challenge-widget freeText AI grader (#2441). Same auth + rate-limit shape
  // as /api/validate-answer, which it mirrors; gated on the flag.challengeWidget
  // ImsConfig kill switch inside the dispatch (fail-open). defaultCallModel is
  // reused as-is; the loader reads ChallengeAnswers. loadGradingContext (#3090)
  // is optional — ChatSettings.gradingContextEnabled gates its use inside dispatch.
  const challengeGradeHandler = makeChallengeGradeHandler({
    callModel: defaultCallModel,
    loadAnswer: defaultLoadChallengeAnswer,
    loadGradingContext: defaultLoadGradingContext,
  });
  app.post('/api/challenge-grade',
    express.json({ limit: '64kb' }),
    _apiContextMw, _apiAuthMw,
    (req, res, next) => Promise.resolve(challengeGradeHandler(req, res)).catch(next)
  );

  // Per-IP rate limit for the public /search endpoint. Mounted in 'bootstrap'
  // so it runs BEFORE CAP wires SearchService at /search.
  // Phase 3 (#466): Lazy rate-limiter — resolver returns DB-backed values
  // (with 5s cache). Refresh policy without replacing live counters.
  let _cachedLimiter = null;
  let _cachedLimiterAt = 0;
  const LIMITER_TTL_MS = 5_000;

  async function getSearchLimiter() {
    const now = Date.now();
    if (_cachedLimiter && (now - _cachedLimiterAt) < LIMITER_TTL_MS) return _cachedLimiter;
    const { rateLimitMax, rateLimitWindowMs } = await resolveSearchSettings();
    _cachedLimiter ??= createIpRateLimiter();
    _cachedLimiter.configure({ windowMs: rateLimitWindowMs, max: rateLimitMax });
    _cachedLimiterAt = now;
    return _cachedLimiter;
  }

  app.use('/search', async (req, res, next) => {
    const limiter = await getSearchLimiter();
    return ipRateLimitMiddleware(limiter, { logName: 'search-rate-limit' })(req, res, next);
  });
});

cds.on('served', async () => {
  const app = cds.app;
  const contextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const authMw = principalAuthMiddleware() || ((req, res, next) => next());

  // Inject client IP derived by POST /feedback/submit into req.data._clientIp
  // AFTER CAP's strict argument validation has run. The express bridge stashes
  // the IP in feedbackContext (AsyncLocalStorage) so the action payload stays
  // schema-clean while the rate-limit key still binds to the originating IP.
  // Idempotency guard: cds.test() can re-fire 'served' across test files; we
  // only need this hook installed once per process.
  if (!globalThis.__feedbackBeforeHookRegistered) {
    const dev = await cds.connect.to('DeveloperService');
    dev.before('submitTutorialFeedback', (req) => {
      const ctx = feedbackContext.getStore();
      if (ctx?.clientIp) req.data._clientIp = ctx.clientIp;
    });
    globalThis.__feedbackBeforeHookRegistered = true;
  }
  registerAssociationBoundaryGuards(cds.services);

  // Warm the Content Option-B delta flags (ImsConfig-backed) once at boot so the
  // synchronous hot-path getters (isDeltaRead/isDeltaWrite/isDeltaSkipCarryForward
  // in content-store.js et al.) return the real DB values before the first
  // request rather than the cold-cache fail-safe default. Fail-open: any read
  // fault leaves the safe defaults (all false → legacy ContentFiles path) and
  // MUST NOT crash boot.
  try {
    const { ensureContentDeltaDefaults, refreshContentDeltaFlags } = await import('./lib/content-delta-flags.js');
    // Seed absent flags to 'true' so the fast path defaults ON and survives
    // deploys (data, not env). Only fills missing keys — admin overrides stick.
    // Skip under the vitest harness: unit/hybrid tests rely on the resolver's
    // fail-safe-OFF default (legacy ContentFiles path) and set flag state
    // explicitly per case. Seeding all three 'true' at boot leaked into every
    // pre-existing content-store/publish/nav test — nav/hashes/catalog reads hit
    // the empty ContentCurrent and rollback replayed instead of clearing. VITEST
    // is set only by the test runner, never in CF or `cds watch`, so production
    // and local dev still default-ON.
    if (!process.env.VITEST) await ensureContentDeltaDefaults();
    await refreshContentDeltaFlags();
  } catch (err) {
    cds.log('content-delta-flags').warn('boot warm-up failed (non-fatal):', err.message);
  }

  // Warm the generic ImsConfig-backed feature flags (issue #2060) the same way:
  // seed any absent flag row to its DECLARED registry default, then warm the
  // 60s cache so the synchronous isFlagEnabled() getters (metrics, MCP, KG jobs,
  // homepage news relevance, freshness scan, etc.) return real DB values before
  // the first request rather than the cold-cache declared default. Fail-open:
  // any fault leaves the safe declared defaults and MUST NOT crash boot.
  try {
    const { ensureFeatureFlagDefaults, refreshFeatureFlags } = await import('./lib/feature-flags/db-flags.js');
    await ensureFeatureFlagDefaults();
    await refreshFeatureFlags();
  } catch (err) {
    cds.log('feature-flags').warn('boot warm-up failed (non-fatal):', err.message);
  }

  // #658 — one-shot purge of accumulated noise rows in sap.changelog.Changes
  // for entities whose @changelog annotation was retroactively dropped. Held
  // behind a JobLocks sentinel so it runs exactly once per CF deploy across
  // all instances. Failure here MUST NOT crash boot — it's a housekeeping
  // task, not a startup requirement.
  if (!globalThis.__changelogNoisePurgeAttempted) {
    globalThis.__changelogNoisePurgeAttempted = true;
    autoPurgeOnce({ version: 'v1' })
      .then((res) => {
        if (res.alreadyRan) {
          cds.log('purge-stale-changelog').debug('Purge sentinel already held');
        } else {
          cds.log('purge-stale-changelog').info(
            `Auto-purged ${res.deleted} stale changelog rows on first boot`,
          );
        }
      })
      .catch((err) => {
        cds.log('purge-stale-changelog').warn(
          'Auto-purge failed (non-fatal):',
          err.message,
        );
      });
  }

  // #1659: the post-deploy self-heal rebuild was RETIRED. It dispatched a
  // catalog-only content rebuild on first boot after each deploy to refresh the
  // approuter's ephemeral static — but that rebuild runs from `main` and pushes
  // via POST /admin/rebuild, CLOBBERING the freshly-deployed droplet static
  // (forcing a manual `cf restart` after every DEV deploy). It is now redundant:
  // content pages are served live from HANA/CAP (incl. the homepage flip in this
  // change), assets are deploy-shipped + retained (#1658), and the empty-concepts
  // incident it guarded is moot (concepts serve from HANA; build:deploy fails on
  // unset/localhost CAP_BASE_URL). Admin-write content refreshes still dispatch
  // via the rebuild-trigger path (unchanged) — only the deploy-triggered one is gone.

  // Bust the /build/navigator in-memory cache when admins write to entities that
  // shape the navigator response. Without this, the 5-minute TTL serves stale
  // mission/group data after CRUD via AdminService.
  if (!globalThis.__navigatorCacheInvalidatorRegistered) {
    const admin = await cds.connect.to('AdminService');
    // #429: classifier-driven rebuild. Each entity routes to a different
    // mode via classifyRebuildMode(); Steps + Tags added so their CRUD
    // also triggers a (slug-targeted or full+force-cap-refetch) rebuild.
    // Homepage entities (HomepageShelves/VerbDefinitions/ShelfDefinitions/
    // HomepageConfig) added so admin edits to Shelf/Verb Explainers + Shelf
    // Entries auto-dispatch a catalog-only rebuild instead of sitting baked
    // until some unrelated catalog write happens to fire one. All four are
    // classified catalog-only by classifyRebuildMode and are draft-enabled
    // (hook fires once per SAVE, not per draft patch). Their READ-time
    // auto-init INSERTs use the fully-qualified DB entity string → cds.db →
    // bypass this service hook, so no spurious rebuild on boot.
    const navInvalidatingEntities = ['Missions', 'Groups', 'CompletionPaths', 'CompletionPathItems', 'GroupPathItems', 'Tutorials', 'Steps', 'FeaturedTasks', 'Tags', 'Advocates', 'AdvocateTopics', 'AdvocateLinks', 'HomepageShelves', 'VerbDefinitions', 'ShelfDefinitions', 'HomepageConfig'];
    admin.after(['CREATE', 'UPDATE', 'DELETE'], navInvalidatingEntities, async (_data, req) => {
      // #429: migration-mode short-circuit. Bulk migration scripts set
      // x-migration-mode: true and dispatch one final rebuild at end-of-run.
      // Per-row triggers during a migration would dispatch hundreds of
      // workflow runs (all debounced into one full, but still wasteful).
      if (req.headers?.['x-migration-mode'] === 'true') return;

      try {
        invalidateNavigatorCache();
      } catch (err) {
        console.error('[navigator] cache invalidation failed', err);
      }
      try {
        const removed = invalidateRenderCache();
        if (removed > 0) {
          console.log(`[render-cache] invalidated ${removed} entries after admin write`);
        }
      } catch (err) {
        console.error('[render-cache] cache invalidation failed', err);
      }
      // #1592: the two invalidations above only clear THIS instance. Bump the
      // shared generation token so peer srv instances drop their local catalog
      // caches on their next serve (bounded by CATALOG_CACHE_CHECK_TTL_MS).
      // Fail-open — a caching outage just means peers self-heal on next write.
      try {
        await bumpCacheGeneration();
      } catch (err) {
        console.error('[catalog-cache] generation bump failed', err);
      }

      // [#174 PR 3, #429, #541] Schedule a rebuild. classifyRebuildMode routes the
      // entity to the cheapest valid mode (catalog-only/slug-targeted/full).
      const entityName = req.target?.name?.split('.').pop();
      if (!entityName) return;
      const { mode, forceCapRefetch, needsSlug, needsSlugsByTag } = classifyRebuildMode(entityName, 'crud');

      if (mode === 'none') {
        // #548 defensive: entity is runtime-served (e.g. Alerts) and must never
        // trigger a Hugo rebuild. Unreachable in v1 since such entities are not
        // in navInvalidatingEntities — kept as a forward-compat contract so a
        // later addition can't accidentally dispatch a rebuild.
        return;
      }

      // #541: Tag CRUD does a reverse-lookup to find affected tutorials. If
      // 1..TAG_REVERSE_LOOKUP_CAP slugs come back, dispatch slug-targeted per
      // slug (debounced into one workflow run with comma-separated `slugs`).
      // Otherwise (0 or >cap) fall back to full+force-cap-refetch — the pre-#541
      // behavior. Empty result usually means the tag has no tutorials yet.
      if (needsSlugsByTag) {
        const slugs = await resolveSlugsForTagRename(req.data?.ID);
        if (slugs.length >= 1 && slugs.length <= TAG_REVERSE_LOOKUP_CAP) {
          for (const s of slugs) {
            scheduleRebuild('admin-write', { mode: 'slug-targeted', slug: s }).catch(err => {
              console.error('[rebuild-trigger] scheduling failed', err);
            });
          }
          return;
        }
        // 0 or >cap → log + fall through to full+force-cap-refetch.
        if (slugs.length > TAG_REVERSE_LOOKUP_CAP) {
          console.log(`[rebuild-trigger] Tag id=${req.data?.ID} affects ${slugs.length} tutorials (>${TAG_REVERSE_LOOKUP_CAP} cap); using full+force-cap-refetch instead of N slug-targeted dispatches`);
        }
        scheduleRebuild('admin-write', { mode: 'full', forceCapRefetch: true }).catch(err => {
          console.error('[rebuild-trigger] scheduling failed', err);
        });
        return;
      }

      let slug = null;
      if (needsSlug) {
        slug = await resolveSlugForEntity(entityName, req.data);
        if (!slug) {
          console.warn(`[rebuild-trigger] slug lookup failed for ${entityName} (id=${req.data?.ID}); falling back to full mode`);
          scheduleRebuild('admin-write', { mode: 'full' }).catch(err => {
            console.error('[rebuild-trigger] scheduling failed', err);
          });
          return;
        }
      }

      scheduleRebuild('admin-write', { mode, slug, forceCapRefetch }).catch(err => {
        console.error('[rebuild-trigger] scheduling failed', err);
      });
    });

    // #429: bound-action hooks for catalog-affecting actions that don't go
    // through standard CRUD. The classifier returns 'catalog-only' or
    // 'full+force-cap-refetch' depending on the action; we don't need a slug
    // because no bound action targets a specific tutorial.
    const CATALOG_AFFECTING_ACTIONS = ['classifyCategories', 'setFeaturedOrder', 'commitTagImport', 'cleanupUnusedTags'];
    for (const actionName of CATALOG_AFFECTING_ACTIONS) {
      admin.after(actionName, async (_data, req) => {
        if (req.headers?.['x-migration-mode'] === 'true') return;
        const { mode, forceCapRefetch } = classifyRebuildMode(actionName, 'action');
        scheduleRebuild(`admin-action:${actionName}`, { mode, forceCapRefetch }).catch(err => {
          console.error('[rebuild-trigger] scheduling failed', err);
        });
      });
    }

    // Alerts admin writes: invalidate the in-memory alerts cache so the
    // next /api/alerts* fetch reflects the change within ~5s.
    admin.after(['CREATE', 'UPDATE', 'DELETE'], 'Alerts', () => {
      try {
        invalidateAlertsCache();
      } catch (err) {
        console.error('[alerts] cache invalidation failed', err);
      }
    });

    // #685: KnowledgeGraphService.Concepts writes trigger a catalog-only
    // rebuild so the /concepts/<slug>/ Hugo page generation + /build/concepts
    // payload pick up admin Publish/Unpublish (the bound actions) and inline
    // name/description edits (the UPDATE path). Lives on KG service, not
    // AdminService, so it needs its own hook. Pattern mirrors the admin.after
    // dispatch above — same x-migration-mode short-circuit, same classifier.
    const kg = await cds.connect.to('KnowledgeGraphService');
    kg.after(['CREATE', 'UPDATE', 'DELETE'], 'Concepts', async (_data, req) => {
      if (req.headers?.['x-migration-mode'] === 'true') return;
      // #1182: bust the PublishedConceptsWithAliases @cache on any concept
      // write (name/description edits change cached rows; publishedAt flips
      // change membership). Fire-and-forget, fail-open — never blocks the write.
      bustPublishedConceptsCache().catch(() => {});
      const entityName = req.target?.name?.split('.').pop();
      if (!entityName) return;
      const { mode, forceCapRefetch } = classifyRebuildMode(entityName, 'crud');
      if (mode === 'none') return;
      scheduleRebuild('kg-write', { mode, forceCapRefetch }).catch(err => {
        console.error('[rebuild-trigger] scheduling failed', err);
      });
    });
    const KG_CATALOG_ACTIONS = ['publishConcept', 'unpublishConcept'];
    for (const actionName of KG_CATALOG_ACTIONS) {
      kg.after(actionName, async (_data, req) => {
        if (req.headers?.['x-migration-mode'] === 'true') return;
        // #1182: publishConcept/unpublishConcept flip publishedAt — the
        // PublishedConceptsWithAliases `where` filter — so bust the pilot cache.
        bustPublishedConceptsCache().catch(() => {});
        const { mode, forceCapRefetch } = classifyRebuildMode(actionName, 'action');
        scheduleRebuild(`kg-action:${actionName}`, { mode, forceCapRefetch }).catch(err => {
          console.error('[rebuild-trigger] scheduling failed', err);
        });
      });
    }

    // #1182: publishAllConcepts (#1080 bulk publish) flips publishedAt on many
    // concepts via a db-layer UPDATE — bypassing both the Concepts CRUD hook and
    // the KG_CATALOG_ACTIONS loop above. Bust the PublishedConceptsWithAliases
    // @cache explicitly so the ⌘K palette reflects a bulk publish immediately.
    // Standalone (not added to KG_CATALOG_ACTIONS) so it does NOT gain that
    // loop's scheduleRebuild side effect — this action today only audits.
    kg.after('publishAllConcepts', async (_data, req) => {
      if (req.headers?.['x-migration-mode'] === 'true') return;
      bustPublishedConceptsCache().catch(() => {});
    });

    globalThis.__navigatorCacheInvalidatorRegistered = true;
  }

  // Skip @cap-js/change-tracking output for admin-authenticated bulk-migration
  // requests that send `x-migration-mode: true`. Sets `ct.skip` session var on
  // the DB tx; reset in paired after-handler. See spec #394.
  if (!globalThis.__migrationModeRegistered) {
    registerMigrationModeHandler();
    globalThis.__migrationModeRegistered = true;
  }

  // [#201] Register after-hooks that keep the categories facet cache warm
  // after admin writes to Missions, Groups, and Tutorials.
  if (!globalThis.__categoryHooksRegistered) {
    const { register: registerCategoryHooks } = await import('./handlers/categories-after-hooks.js');
    const adminSrv = await cds.connect.to('AdminService');
    registerCategoryHooks(adminSrv);
    globalThis.__categoryHooksRegistered = true;
  }

  // [#174 PR 3] Boot warning: check if rebuild-trigger feature flag is enabled.
  checkRebuildTriggerFeatureFlag();

  // [#204 PR 1] Boot warning: check if UI-event A/B telemetry flag is enabled.
  checkUIEventFeatureFlag();

  // [#204 PR 4] Seed canonical SavedQueries for the / vs /browse/ A/B
  // comparison runbook. Idempotent — safe to re-fire across cds.test() runs.
  // Wrapped in a try/catch so a seed failure can't crash boot; the surface
  // can still publish telemetry and admins can hand-author queries.
  if (!globalThis.__uiEventSavedQueriesSeeded) {
    globalThis.__uiEventSavedQueriesSeeded = true;
    try {
      const { seedUIEventSavedQueries } = await import('./lib/ui-event-saved-queries.js');
      const result = await seedUIEventSavedQueries(cds.db);
      if (result.inserted > 0) {
        console.log(`[ui-event-saved-queries] seeded ${result.inserted}/${result.total} canonical queries`);
      }
    } catch (err) {
      console.warn('[ui-event-saved-queries] seed failed (non-fatal):', err.message);
    }
  }

  // [#240] Seed canonical SavedQueries for AI-grading token-spend monitoring
  // (covers both /api/codecheck and /api/validate-answer). Idempotent;
  // non-fatal on seed failure (admins can hand-author these queries).
  if (!globalThis.__aiGradingSavedQueriesSeeded) {
    globalThis.__aiGradingSavedQueriesSeeded = true;
    try {
      const { seedAiGradingSavedQueries } = await import('./lib/ai-grading-saved-queries.js');
      const result = await seedAiGradingSavedQueries(cds.db);
      if (result.inserted > 0) {
        console.log(`[ai-grading-saved-queries] seeded ${result.inserted}/${result.total} canonical queries`);
      }
    } catch (err) {
      console.warn('[ai-grading-saved-queries] seed failed (non-fatal):', err.message);
    }
  }

  // Seed the HomepageShelves baseline (verb-page shelf entries + footer links,
  // including third-party content). Idempotent + non-destructive: inserts only
  // missing (verb,url) rows, never overwrites admin edits. Replaces the retired
  // seed CSV (whose .hdbtabledata full-replaced the table on deploy and wiped
  // curated/third-party rows) and the manual `seed:thirdparty` step. Non-fatal.
  if (!globalThis.__homepageShelvesSeeded) {
    globalThis.__homepageShelvesSeeded = true;
    try {
      const { seedHomepageShelves } = await import('./lib/homepage/seed-homepage-shelves.js');
      const result = await seedHomepageShelves(cds.db);
      if (result.inserted > 0) {
        console.log(`[homepage-shelves] seeded ${result.inserted}/${result.total} baseline entries`);
      }
    } catch (err) {
      console.warn('[homepage-shelves] seed failed (non-fatal):', err.message);
    }
  }

  // Seed the 8 WYSIWYG Homepage & Verb Hub layout workspaces (#3474).
  // Cold-start fixture rule (#3393): inserts only missing pageSlug rows; never
  // overwrites saved admin drafts or published revisions. Non-fatal.
  if (!globalThis.__homepageLayoutWorkspacesSeeded) {
    globalThis.__homepageLayoutWorkspacesSeeded = true;
    try {
      const { seedHomepageLayoutWorkspaces } = await import('./lib/homepage-layout/seed-homepage-layout.js');
      const result = await seedHomepageLayoutWorkspaces(cds.db);
      if (result.seeded > 0) {
        console.log(`[homepage-layout] seeded ${result.seeded}/${result.total} cold-start workspaces (${result.seededSlugs.join(', ')})`);
      }
    } catch (err) {
      console.warn('[homepage-layout] seed failed (non-fatal):', err.message);
    }
  }

  // Seed the canonical developers.sap.com Knowledge Graph Ontology (#3473).
  // Cold-start fixture rule: inserts only when OntologyWorkspaces has no row
  // for slug = 'core'; never overwrites admin revisions/diagrams. Non-fatal.
  if (!globalThis.__portalOntologySeeded) {
    globalThis.__portalOntologySeeded = true;
    try {
      const { seedPortalOntology } = await import('./lib/ontology/seed-portal-ontology.js');
      const result = await seedPortalOntology(cds.db);
      if (result.seeded) {
        console.log(
          `[portal-ontology] seeded canonical core ontology (${result.stats?.classCount ?? 0} classes, ${result.stats?.tripleCount ?? 0} triples)`
        );
      } else if (result.healedKge) {
        console.log('[portal-ontology] healed missing HANA KGE TBox graph for canonical core ontology');
      }
    } catch (err) {
      console.warn('[portal-ontology] seed failed (non-fatal):', err.message);
    }
  }

  // Seed baseline Category.seedDescription texts (tunes the embedding-based
  // category classifier). Idempotent + non-destructive: fills only rows whose
  // seedDescription is empty, never overwrites admin edits. Kept out of CSV so
  // deploys can't full-replace the admin-editable column. VITEST-gated: seeding
  // descriptions flips the classifier's embedding path ON, which would leak
  // into unit tests asserting the LLM/skip fallback (see memory
  // db-flag-boot-seed-leaks-into-vitest-harness). Non-fatal.
  if (!process.env.VITEST && !globalThis.__categorySeedDescriptionsSeeded) {
    globalThis.__categorySeedDescriptionsSeeded = true;
    try {
      const { seedCategoryDescriptions } = await import('./lib/seed-category-descriptions.js');
      const result = await seedCategoryDescriptions(cds.db);
      if (result.updated > 0) {
        console.log(`[category-seed-descriptions] seeded ${result.updated}/${result.total} category descriptions`);
      }
    } catch (err) {
      console.warn('[category-seed-descriptions] seed failed (non-fatal):', err.message);
    }
  }

  // #2615: classify which IdP the current user authenticated with, so the
  // client can target "Manage my Account" correctly. Two IdPs are reachable via
  // the /signin chooser: sap.default (SAP Universal ID / SAP ID Service →
  // account.sap.com) and sap.custom (the IAS tenant). Primary source is the
  // XSUAA SAML `origin` attribute (CAP copies non-standard token claims onto
  // user.attr); IAS-issued tokens may omit `origin`, so fall back to the token
  // issuer host — an *.accounts.ondemand.com issuer is the IAS tenant → treat as
  // sap.custom. Returns null when neither is determinable (client defaults to
  // the SAP account), so the link is never worse than the prior hardcode.
  function resolveIdentityProvider(user) {
    const origin = user?.attr?.origin;
    if (origin === 'sap.default' || origin === 'sap.custom') return origin;
    try {
      const isu = issuerSubjectFromUser(user);
      if (isu?.issuer) {
        const host = new URL(isu.issuer).hostname;
        if (host.endsWith('.accounts.ondemand.com')) return 'sap.custom';
        if (host.endsWith('.hana.ondemand.com')) return 'sap.default';
      }
    } catch { /* malformed issuer URL → fall through to null */ }
    return typeof origin === 'string' && origin ? origin : null;
  }

  app.get('/auth/user', contextMw, authMw, async (req, res) => {
    // #1268: coarse deploy environment (DEV/PROD/QA/LOCAL) for the admin
    // header. Derived from the CF space name — safe to expose to anonymous
    // callers (no PII; the space name is already visible in every app URL).
    const environment = resolveDeployEnvironment();
    const user = cds.context?.user;
    if (!user?.id || user.id === 'anonymous') {
      return res.status(401).json({ authenticated: false, environment });
    }
    // Issue #339 / SAGE-ownership: get-or-create the migrated Users row and
    // backfill firstName/lastName/email from JWT claims. The migrator copies
    // SAP_ID and pre-computed totals only — IMS Java JIT-fetched names from SAP
    // IDP and never persisted them, and never created rows for users present
    // only in legacy author tables. SAP ID Service has no SCIM bulk API, so
    // this per-request path (now provisioning, not just UPDATE-backfilling) is
    // the only way the row + profile get populated post-cutover. provisionDbUser
    // mints the row from THIS caller's claims when absent, so a browser login
    // fixes ownership resolution up-front (parity with the AuthorService read
    // handlers). Fire-and-forget; never block the response on this self-heal.
    //
    // Best-effort by design: this is NOT awaited, so the INSERT may still be in
    // flight when the response returns, and it runs against the request's
    // closing tx. Do not rely on the browser path having committed a row by the
    // time /auth/user responds — the RELIABLE provision is the awaited
    // provisionDbUser inside the AuthorService before('READ') handlers. This
    // call is a convenience so a browser login also warms the row; the
    // /auth/user response itself is unaffected (id/email/name all come straight
    // from the token, not this write).
    provisionDbUser(user).catch(err =>
      console.warn('[provision-user]', err.message));
    // Issue #566: fetch Khoros link state from the Users row. We need a DB read
    // here because the JWT never carries khorosId/khorosLogin/khorosAvatarUrl —
    // those are stored in HANA. Null for unlinked users; always emits the keys
    // so the frontend can distinguish null (unlinked) from undefined (old API).
    let khorosId = null;
    let khorosLogin = null;
    let khorosAvatarUrl = null;
    // #2628: login-provider profile picture (OIDC `picture` claim). The live
    // token claim is freshest (URLs rotate), so prefer it; fall back to the
    // value refreshUserPicture persisted on the Users row at login.
    let pictureUrl = user.attr?.picture || null;
    try {
      const dbUser = await resolveDbUser(user, ['khorosId', 'khorosLogin', 'khorosAvatarUrl', 'pictureUrl']);
      if (dbUser) {
        khorosId       = dbUser.khorosId       ?? null;
        khorosLogin    = dbUser.khorosLogin    ?? null;
        khorosAvatarUrl = dbUser.khorosAvatarUrl ?? null;
        if (!pictureUrl) pictureUrl = dbUser.pictureUrl ?? null;
      }
    } catch (err) {
      console.warn('[auth/user] khoros lookup failed (non-fatal):', err.message);
    }
    res.json({
      authenticated: true,
      id: user.id,
      userId: user.id,  // #777: explicit alias of id, kept stable as the Users.uuid value. The existing MyTutorialsView (db/views.cds) has empirically worked with `req.user.id === Users.uuid` for the email-only filter, so the new UNION view's `userId` column (also Users.uuid) accepts the same value.
      email: emailFromUser(user) || '',  // #2199: attr.email is unreliable; user.id is the email under XSUAA
      givenName: user.attr?.given_name || user.attr?.givenName || '',
      familyName: user.attr?.family_name || user.attr?.familyName || '',
      isAdmin: user.is?.('Admin') === true,
      isKgAdmin: user.is?.('KnowledgeGraph.Admin') === true,
      isAuthor: user.is?.('Tutorial.Author') === true,
      environment,
      // #2615: expose the originating IdP so the client can point "Manage my
      // Account" at the right place (SAP Universal ID vs the IAS tenant). The
      // /signin chooser issues sap_idp=sap.default | sap.custom; XSUAA surfaces
      // that as the SAML `origin` attribute on user.attr. IAS-issued tokens may
      // omit `origin`, so fall back to classifying the token issuer: an IAS
      // issuer host (*.accounts.ondemand.com) → 'sap.custom'. Null when neither
      // is determinable — the client treats null as the SAP-account default, so
      // the link is never worse than the previous hardcoded behavior.
      identityProvider: resolveIdentityProvider(user),
      khorosId,
      khorosLogin,
      khorosAvatarUrl,
      // #2628: login-provider picture + resolved avatar. Precedence per the
      // approved design: Khoros (SAP Community) avatar wins, login-provider
      // picture is the fallback. The client can also apply this itself, but a
      // server-resolved `avatarUrl` keeps the rule in one place.
      pictureUrl,
      avatarUrl: khorosAvatarUrl || pictureUrl || null,
    });
  });

  app.get('/health/auth', contextMw, authMw, (req, res) => {
    if (!req.user || req.user.id === 'anonymous') {
      return res.status(401).json({ authenticated: false });
    }
    const roles = req.user.roles ?? {};
    res.json({
      authenticated: true,
      user: req.user.id,
      scopes: Object.keys(roles),
      serverTime: new Date().toISOString()
    });
  });

  app.get('/build/my-progress', contextMw, authMw, (req, res, next) => {
    Promise.resolve(myProgressHandler(req, res)).catch(next);
  });

  const embeddingsStatsBusiness = async (req, res) => {
    const user = cds.context?.user;
    if (!user?.id || user.id === 'anonymous') {
      return res.status(401).json({ error: 'unauthenticated' });
    }
    if (!(user?.is && user.is('Admin'))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    try {
      const stats = await computeEmbeddingStats();
      res.json(stats);
    } catch (err) {
      cds.log('rag-stats').error(err.message);
      res.status(500).json({ error: 'stats_failed' });
    }
  };

  embeddingsStatsHandler = (req, res, next) => {
    contextMw(req, res, (err) => {
      if (err) return next(err);
      authMw(req, res, (err) => {
        if (err) return next(err);
        Promise.resolve(embeddingsStatsBusiness(req, res)).catch(next);
      });
    });
  };

  // Wire up the real AnalyticsService OData adapter to the stub registered in 'bootstrap'.
  // In CDS 9.x, cds.services.AnalyticsService._adapters._default IS the express Router/middleware
  // function (not a wrapper object with a .router property). Assign it directly.
  // CAP 10 change: `_adapters._default` is now the adapter INSTANCE (HttpAdapter) rather
  // than the router function — get the router via `.router`. Fall back to the CDS-9 shape
  // in case anything downstream still returns the raw router (defensive).
  // We must also wrap it with context + auth middlewares (the CDS 'before' middlewares that
  // cds.serve normally prepends) since our bootstrap stub bypassed them.
  const analyticsDefaultAdapter = cds.services.AnalyticsService?._adapters?._default;
  const analyticsAdapter = typeof analyticsDefaultAdapter === 'function'
    ? analyticsDefaultAdapter                      // CDS 9 shape
    : analyticsDefaultAdapter?.router;             // CDS 10 shape
  if (typeof analyticsAdapter === 'function') {
    analyticsOdataRouter = (req, res, next) => {
      contextMw(req, res, (err) => {
        if (err) return next(err);
        authMw(req, res, (err) => {
          if (err) return next(err);
          analyticsAdapter(req, res, next);
        });
      });
    };
  } else {
    cds.log('analytics').warn('AnalyticsService OData adapter not found — /admin/analytics may 404');
  }

  // #977 - Wire the real DataPrivacyService OData adapter to the stub reserved in
  // 'bootstrap'. Same CDS-9/CDS-10 adapter-shape handling and context+auth sandwich
  // as the AnalyticsService wire above.
  const dataPrivacyDefaultAdapter = cds.services.DataPrivacyService?._adapters?._default;
  const dataPrivacyAdapter = typeof dataPrivacyDefaultAdapter === 'function'
    ? dataPrivacyDefaultAdapter                    // CDS 9 shape
    : dataPrivacyDefaultAdapter?.router;           // CDS 10 shape
  if (typeof dataPrivacyAdapter === 'function') {
    dataPrivacyOdataRouter = (req, res, next) => {
      contextMw(req, res, (err) => {
        if (err) return next(err);
        authMw(req, res, (err) => {
          if (err) return next(err);
          dataPrivacyAdapter(req, res, next);
        });
      });
    };
  } else {
    cds.log('data-privacy').warn('DataPrivacyService OData adapter not found - /admin/data-privacy may 404');
  }

  // #805 — Wire the real /admin/metrics/live handler. Same context+auth
  // sandwich as embeddingsStatsHandler (Admin scope required — the endpoint
  // exposes in-memory operational data that isn't for public consumption).
  const metricsLiveBusiness = async (req, res) => {
    const user = cds.context?.user;
    if (!user?.id || user.id === 'anonymous') {
      return res.status(401).json({ error: 'unauthenticated' });
    }
    if (!(user?.is && user.is('Admin'))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    try {
      const metrics = await import('./lib/metrics.js');
      res.json({
        snapshot: metrics.snapshot(),
        instanceId: process.env.CF_INSTANCE_GUID || `local-${process.pid}`,
        uptimeSec: Math.round(process.uptime()),
        dbWrapEnabled: process.env.METRICS_DB_WRAP === 'true',
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      cds.log('metrics-live').error(err.message);
      res.status(500).json({ error: 'snapshot_failed' });
    }
  };
  metricsLiveHandler = (req, res, next) => {
    contextMw(req, res, (err) => {
      if (err) return next(err);
      authMw(req, res, (err) => {
        if (err) return next(err);
        Promise.resolve(metricsLiveBusiness(req, res)).catch(next);
      });
    });
  };

  // Wire the real streaming handler for GET /admin/exports/exportLegacyData now
  // that cds.middlewares (context + auth) are available.
  wireExportsBridge();

  // #958: registerJobs() call removed — CronService.init() owns the
  // scheduler lifecycle now.
});

cds.on('served', () => {
  const contextMw = cds.middlewares?.context?.() || ((req, res, next) => next());
  const authMw    = principalAuthMiddleware()    || ((req, res, next) => next());

  const rateLimiter = createRateLimiter();
  const SETTINGS_ID = '00000000-0000-0000-0000-00000000c8a7';

  const businessHandler = async (req, res) => {
      // 1) Kill switch — read fresh on every request via cds.ql
      const { ChatSettings } = cds.entities('com.sap.developers.ims');
      let settings;
      try {
        settings = await SELECT.one.from(ChatSettings).where({ ID: SETTINGS_ID });
      } catch (err) {
        cds.log('chat').warn('ChatSettings read failed; treating as disabled', err.message);
        res.status(503).json({ error: 'disabled' });
        return;
      }
      if (!settings || !settings.enabled || !settings.deploymentId) {
        res.status(503).json({ error: 'disabled' });
        return;
      }

      // 2) Auth — cds.context.user is populated by authMw above. Mirror the
      // canonical anonymous check at the /auth/user route above.
      const user = cds.context?.user;
      if (!user?.id || user.id === 'anonymous') {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }

      // 3) Rate limit
      try {
        rateLimiter.check(user.id, settings.maxRequestsPerUser ?? 100);
      } catch (err) {
        if (err instanceof RateLimitError) {
          res.status(429).json({ error: 'rate_limit', retryAfter: err.retryAfterSec });
          return;
        }
        throw err;
      }

      // SSE headers — only after all guards have passed so early-exit
      // 503/401/429 responses ship as application/json.
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      // 4) System prompt + stream
      const { messages = [], pageContext = { kind: 'generic' } } = req.body || {};

      const isAdmin = !!(user?.is && user.is('Admin'));
      const { system, tools, effectivePageContext, memoryRefMap, userMemoryState } = await buildChatInvocation({
        pageContext, user, settings, isAdmin
      });

      const abortController = new AbortController();
      req.on('close', () => abortController.abort());

      await streamChat({
        res,
        system,
        messages,
        deploymentId: settings.deploymentId,
        modelName: settings.modelName,
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        signal: abortController.signal,
        tools,
        user,
        pageContext: effectivePageContext,
        memoryRefMap,
        settings,
        userMemoryState
      });
  };

  // Compose the chain: contextMw → authMw → businessHandler. The body parser
  // already ran in 'bootstrap' before this dispatcher.
  chatStreamHandler = (req, res, next) => {
    contextMw(req, res, (err) => {
      if (err) return next(err);
      authMw(req, res, (err) => {
        if (err) return next(err);
        Promise.resolve(businessHandler(req, res)).catch(next);
      });
    });
  };

  cds.log('chat').info('POST /chat/stream registered');

  // Wire A2A router through context + ROUTE-SCOPED IAS auth. makeA2aRouter()
  // returns a router with router.post('/') which matches POST /a2a because
  // Express strips the base path when dispatching to the router. (#1220)
  //
  // Auth note (#2593 fix): /a2a uses a2aIasAuthMiddleware (IAS + XSUAA fallback,
  // validated in-process) instead of the generic CAP authMw. The service-wide
  // cds.requires.auth kind that #2593 added was removed because it broke every
  // XSUAA browser route; IAS validation is now scoped to this one M2M endpoint.
  // contextMw still runs first to establish cds.context; rpc-router.js rejects
  // anonymous (-32001/401) if the middleware leaves no authenticated user.
  const a2aRouter = makeA2aRouter();
  a2aHandler = (req, res, next) => {
    contextMw(req, res, (err) => {
      if (err) return next(err);
      a2aIasAuthMiddleware(req, res, (err) => {
        if (err) return next(err);
        a2aRouter(req, res, next);
      });
    });
  };
  cds.log('a2a').info('POST /a2a registered');
});

// #805 PR 2 (#909) — Passive wrapper on cds.db.run / cds.db.tx to observe HANA
// pool acquire-latency + tx wall-clock. Deliberately its own cds.on('served')
// handler so the wrapping code is isolated behind the METRICS_DB_WRAP flag.
// The wrapping logic itself lives in ./lib/metrics-db-wrap.js so it can be
// unit-tested without booting CAP.
//
// Gate: both METRICS_ENABLED !== 'false' AND METRICS_DB_WRAP === 'true'.
// This mirrors metrics.js's own kill-switch semantics (env var 'false' wins
// over 'true' or unset). When the wrapper isn't installed, cds.db.run and
// cds.db.tx retain their original bindings at zero cost — no promise-chain
// overhead per query.
//
// Guard: globalThis.__metricsDbWrapInstalled — cds.on('served') can re-fire
// under cds.test() when multiple test files import the runtime. Matches the
// __feedbackBeforeHookRegistered / navigatorCacheInvalidatorRegistered
// sentinel convention elsewhere in this file.
//
// Metrics emitted:
//   - db.acquire.ms       — histogram, every cds.db.run(...) observation
//   - db.tx.ms            — histogram, every db.tx(fn) end-to-end wall-clock
//   - db.tx.run.ms        — histogram, every tx.run(...) inside a tx callback
//   - db.pool.timeout     — counter, error.message matches /timeout|acquire/i
//
// Caveats (see spec § HANA pool acquire-latency):
//   - Timing conflates acquire time and query time — no driver hook separates
//     them. When the pool is starved, acquire dominates; when healthy, query
//     time dominates and blends into histogram noise. A p95 rise with
//     unchanged query mix is the exhaustion signal.
//   - The 3 cds.tx(...) sites (repo-catalog / category-classifier /
//     validate-answer-spec-publish) go un-instrumented in v1. Not pool-starving.
//   - Nested-tx short-circuit in @sap/cds/lib/srv/srv-tx.js means the outer
//     db.tx.ms observation can double-count against the wall-clock of an
//     already-active tx. Not a correctness issue — flagged so admin-tile
//     percentiles read as "acquire + tx pressure signal" not "unique samples."
wireDraftIntegrityPreflight(cds);

cds.on('served', () => {
  const installed = installDbWrap(cds);
  if (installed) {
    cds.log('metrics-db-wrap').info('METRICS_DB_WRAP enabled: cds.db.run / cds.db.tx wrapped');
  }
});

// Identity pin (#2552): before any handler on any application service, resolve
// the authenticated request to its Users row via the tiered (iss,sub) resolver
// and pin it onto cds.context.user (sapId → authInfo.token.userId; row PK →
// attr.dbUserId). This keeps the ~40 synchronous `resolveUserSapId` /
// resolveDbUser callsites unchanged while making IAS + social logins resolve.
// Fail-open: a resolution error is swallowed (WARN) and the request proceeds
// unpinned — each per-user handler keeps its own fail-closed null-guard.
cds.on('served', async () => {
  if (globalThis.__identityPinHookRegistered) return;
  for (const srv of Object.values(cds.services)) {
    if (!(srv instanceof cds.ApplicationService)) continue;
    // Skip the internal CronService: scheduled ticks are synthetic events with
    // no HTTP request, so `cds.tx(req)` dereferences `ctx.context._set` on a
    // non-EventContext and throws on EVERY tick (#2552). The pin is a no-op
    // there anyway — a cron tick's user is always system/anonymous. The throw
    // is fail-open (WARN) but spams the log and trips the scheduler-stall
    // canary (#2782) after a restart resets the canary clocks.
    if (srv.name === 'com.sap.developers.ims.CronService') continue;
    srv.before('*', async (req) => {
      // Only authenticated requests carry a resolvable identity; anonymous
      // and tech-user paths no-op inside pinResolvedUser.
      // Run the resolver's reads/writes on the REQUEST's own transaction
      // (cds.tx(req)) rather than letting the bare SELECT/INSERT globals open a
      // fresh ambient autocommit tx — on single-connection in-memory SQLite the
      // ambient tx deadlocks against a handler's own cds.tx(...) (#2552).
      try {
        await pinResolvedUser(req.user, cds.tx(req));
      } catch (err) {
        cds.log('identity-pin').warn('[before *] pin failed',
          { service: srv.name, msg: err?.message ?? err });
      }
    });
  }
  globalThis.__identityPinHookRegistered = true;
});

// #2524 — Gorouter session affinity for Socket.IO. The engine.io handshake is
// multi-request (HTTP polling → WS upgrade); if those requests land on
// different tutorials-srv instances the handshake flaps. Stamping a JSESSIONID
// cookie on the handshake response pins the client to one instance for the
// connection's lifetime. This is complementary to the Redis adapter (Task 1):
// affinity fixes handshake integrity; the adapter fixes cross-instance fan-out.
// Scoped to the engine.io handshake only — does not touch application cookies.
cds.on('ws:ready', () => {
  cds.io?.engine?.on('initial_headers', (headers /*, req */) => {
    headers['set-cookie'] = [
      `JSESSIONID=${randomUUID()}; Path=/; HttpOnly; SameSite=Lax`,
    ];
  });
});
