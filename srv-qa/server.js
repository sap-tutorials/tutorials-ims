// srv-qa/server.js
import cds from '@sap/cds';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';

import { createContentHandlers } from './lib/content-store.js';
import { resolveSecret } from './lib/secret-resolver.js';
import { requireXsuaaScope } from './xsuaa-scope-middleware.js';
import { createSemaphore } from './preview-semaphore.js';
import { renderPreview, errorHtml } from './preview-renderer.js';

cds.on('bootstrap', (app) => {
  app.disable('x-powered-by');

  // [#MED-11] Enforce #3306 sap.default privileged-role stripping and principal
  // policy on all srv-qa CAP protocols (e.g. SearchService at /search), matching
  // srv/server.js. Custom Express content routes continue using requireXsuaaScope.
  if (cds.middlewares?.add) {
    let _coreModPromise = null;
    const loadCorePrincipal = () => {
      if (!_coreModPromise) {
        _coreModPromise = import('@tutorials/core/principal-policy.js')
          .catch(() => import('./lib/_shared/core.bundle.mjs'));
      }
      return _coreModPromise;
    };
    cds.middlewares.add((req, res, next) => {
      const user = cds.context?.user;
      if (!user || user._is_anonymous) return next();
      return loadCorePrincipal()
        .then((core) => core.principalPolicyMiddleware(req, res, next))
        .catch(next);
    }, { after: 'auth' });
  }

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', channel: 'qa' }));
  // #2975 readiness gate: the MTA sets srv-qa's CF startup health check to
  // http /health/ready (parity with tutorials-srv). srv-qa has NO scheduler,
  // so readiness here is DB-only: ready ⇔ the HANA connection answers a ping.
  // Dialect-safe: HANA rejects a bare `SELECT 1` (needs FROM DUMMY); SQLite
  // rejects FROM DUMMY. Without this route CF's probe 404s and srv-qa
  // crash-loops, aborting the whole MTA deploy (observed 2026-11-02).
  app.get('/health/ready', async (_req, res) => {
    let dbOk = false;
    if (cds.db) {
      const ping = cds.db.kind === 'hana' ? 'SELECT 1 FROM DUMMY' : 'SELECT 1';
      try { await cds.db.run(ping); dbOk = true; }
      catch (_err) { dbOk = false; }
    }
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ready' : 'not-ready',
      channel: 'qa',
      db: dbOk ? 'connected' : 'error',
      timestamp: new Date().toISOString(),
    });
  });
  app.get('/health/db', async (_req, res) => {
    try {
      await cds.db?.run(cds.db?.kind === 'hana' ? 'SELECT 1 FROM DUMMY' : 'SELECT 1');
      res.json({ status: 'ok', db: 'connected' });
    } catch (err) {
      console.error('[health/db][qa]', err.message);
      res.status(503).json({ status: 'degraded', db: 'error' });
    }
  });

  const { serveHandler, navHandler, hashesHandler, sourceHashesHandler, excludedSlugsHandler, publishHandler, rollbackHandler, beginHandler, appendHandler, commitHandler, abortHandler, contentAuthMiddleware, pipelineLogFailureHandler, quarantineIngestHandler, pageServeHandler } =
    createContentHandlers({ namespace: 'com.sap.developers.ims.qa', apiKeyEnv: 'CONTENT_API_KEY_QA', skipMetadataUpsert: true });

  // #2727 — point the Option-B content-delta flags at the QA namespace's
  // ImsConfig and warm them, mirroring the prod srv boot (srv/server.js). Before
  // this, the flag module hardcoded the prod namespace, which the QA CDS model
  // does not load, so isDeltaRead()/isDeltaWrite() were permanently fail-safe-OFF
  // and QA could never use the mutable ContentCurrent path. Fail-open: a read
  // fault leaves the safe defaults and MUST NOT crash QA boot. Skip the seed
  // under VITEST for the same reason as prod (tests set flag state explicitly).
  cds.once('served', async () => {
    try {
      // Workspace-first (local dev), bundle fallback at CF deploy — mirrors the
      // srv-qa/lib/content-store.js shim pattern.
      let flags;
      try { flags = await import('@tutorials/core/content-delta-flags.js'); }
      catch { flags = await import('./lib/_shared/core.bundle.mjs'); }
      flags.setContentDeltaNamespace('com.sap.developers.ims.qa');
      if (!process.env.VITEST) await flags.ensureContentDeltaDefaults();
      await flags.refreshContentDeltaFlags();
    } catch (err) {
      cds.log('content-delta-flags').warn('[qa] boot warm-up failed (non-fatal):', err.message);
    }
  });

  // GET handlers serve in-flight author content from -Contribution repos. The
  // approuter route /tutorials-qa/* enforces Tutorial.Author, but the public CF
  // URL of this srv must independently reject anonymous JWTs to prevent scope
  // bypass. requireXsuaaScope is a pass-through when no XSUAA binding is
  // present (unit tests / mocked-auth) — see xsuaa-scope-middleware.js.
  const requireAuthorScope = requireXsuaaScope('Tutorial.Author');

  // /content/hashes is special — it is consumed by TWO callers with DIFFERENT
  // auth shapes:
  //   1. The publish-content:qa CLI (scripts/lib/publish-client.ts) does a
  //      pre-publish hash diff AND a post-commit auto-verify. Both carry the
  //      CONTENT_API_KEY_QA bearer token (the same key used for POST publish).
  //   2. The author-preview shell calls it browser-side via the approuter,
  //      arriving with a Tutorial.Author-scoped XSUAA JWT.
  // The hashesAuth middleware below admits either: if the request bears the
  // bearer key (verified with the same timing-safe compare as
  // contentAuthMiddleware), short-circuit through; otherwise fall through to
  // the XSUAA scope check. /content/nav and /content/tutorials/* stay
  // XSUAA-only — the bearer key is a server-secret for CLI publish flows
  // only, not a substitute for user-scope authentication on read paths that
  // can be reached from a browser.
  //
  // The bearer key is sourced via resolveSecret (credstore-first, env
  // fallback, 5-min TTL cache) — SYMMETRIC with contentAuthMiddleware in
  // srv/lib/content-store.js. This is load-bearing: CONTENT_API_KEY_QA lives
  // only in the BTP Credential Store (not as a srv-qa env var), so reading
  // process.env directly here made the bearer branch dead and 401'd the
  // CI publish watchdog + CLI auto-verify while POST publish (which already
  // used resolveSecret) succeeded (#1383).
  async function hashesAuth(req, res, next) {
    try {
      const auth = req.headers.authorization;
      const apiKey = await resolveSecret('CONTENT_API_KEY_QA', { logTag: '[content-auth:CONTENT_API_KEY_QA]' });
      if (auth && auth.startsWith('Bearer ') && apiKey) {
        const provided = Buffer.from(auth.slice(7));
        const expected = Buffer.from(apiKey);
        // timingSafeEqual requires equal-length buffers — length check first,
        // then constant-time compare. Mirrors contentAuthMiddleware in
        // srv/lib/content-store.js so the two paths leak the same (zero)
        // information about the key on a wrong-key probe.
        if (provided.length === expected.length && timingSafeEqual(provided, expected)) {
          return next();
        }
      }
    } catch (err) {
      // Never leak the connection on a resolver throw — fall through to the
      // XSUAA scope check, which is the correct default for browser callers.
      console.warn(`[hashesAuth][qa] secret resolve failed, falling back to XSUAA: ${err.message ?? err}`);
    }
    return requireAuthorScope(req, res, next);
  }

  app.get('/content/nav', requireAuthorScope, navHandler);
  app.get('/content/hashes', hashesAuth, hashesHandler);
  // PR #591: source-of-truth markdown hashes for the daily drift workflow.
  // Same dual-auth shape as /content/hashes — drift workflow uses the bearer
  // key, browser-shell callers come in with XSUAA Tutorial.Author scope.
  app.get('/content/source-hashes', hashesAuth, sourceHashesHandler);
  // #2585 follow-up — mirrors prod; dual-auth like the other QA hash feeds.
  app.get('/content/excluded-slugs', hashesAuth, excludedSlugsHandler);
  app.get('/content/tutorials/*slug', requireAuthorScope, serveHandler);
  // #1659 Task 5 — QA-channel content PAGES. #1675: the AppRouter route
  // `^/tutorial-navigator-qa/` → `/content/pages/tutorial-navigator/` now
  // points here (xs-app.json), serving the QA tutorial navigator from the
  // `page-tutorial-navigator` BLOB. Other page keys stay dark (no route yet).
  // Gated by Tutorial.Author scope — mirrors how serveHandler is registered on
  // this app (QA content is always author-preview gated).
  app.get('/content/pages/*path', requireAuthorScope, pageServeHandler);
  // #1659 — bare /content/pages (homepage / empty remainder → page-index),
  // the empty-segment companion to the `*path` route above (the wildcard does
  // NOT match an empty segment, so it must be registered explicitly — same as
  // srv/server.js). Same handler, same Tutorial.Author gate.
  app.get('/content/pages', requireAuthorScope, pageServeHandler);
  // Legacy single-shot publish (kept for compatibility); CLI now uses the
  // chunked begin/append/commit pipeline by default (publish-content.ts via
  // scripts/lib/publish-client.ts). Spec: 2026-05-29-publish-content-hardening-design.md.
  app.post('/content/publish',         contentAuthMiddleware, express.json({ limit: '100mb' }), publishHandler);
  app.post('/content/publish/begin',   contentAuthMiddleware, express.json({ limit: '1mb' }),   beginHandler);
  app.post('/content/publish/append',  contentAuthMiddleware, express.json({ limit: '100mb' }), appendHandler);
  app.post('/content/publish/commit',  contentAuthMiddleware, express.json({ limit: '1mb' }),   commitHandler);
  app.post('/content/publish/abort',   contentAuthMiddleware, express.json({ limit: '1mb' }),   abortHandler);
  // CI QA rebuild-failure reporter (#observability) — mirrors the prod srv
  // endpoint. Writes a FAILED PipelineLog row in the QA namespace so QA build/
  // publish failures show up in the admin dashboard, not just a red CI run.
  app.post('/content/pipeline-log',    contentAuthMiddleware, express.json({ limit: '256kb' }), pipelineLogFailureHandler);
  // CI quarantine-snapshot reporter (#2585) — mirrors the prod srv endpoint.
  // A full QA rebuild posts its pre-publish quarantine snapshot into the QA
  // namespace (QuarantineSnapshots/QuarantineEvents, cloned in db-qa/schema.cds)
  // so QA parity matches prod. Handler resolves entities via the QA namespace.
  app.post('/content/quarantine-events', contentAuthMiddleware, express.json({ limit: '2mb' }), quarantineIngestHandler);
  app.post('/content/rollback', contentAuthMiddleware, express.json({ limit: '64kb' }), rollbackHandler);
  // NOTE (#1375): /content/validate-answer-specs is intentionally NOT
  // registered on srv-qa. The handler resolves entities from the prod
  // namespace `com.sap.developers.ims`, which the QA CDS model
  // (com.sap.developers.ims.qa) does not load — every POST 500'd during the
  // QA full rebuild. srv-qa also has no runtime reader of ValidateAnswerSpecs
  // (author preview re-parses rules.vr live; there's no /api/validate-answer
  // route here), so persisting these specs on QA was write-only dead weight.
  // The publish CLI skips this step for channel=qa (scripts/publish-content.ts),
  // and the route-drift guard allowlists it (check-srv-qa-route-drift.ts,
  // ALLOWLIST_ONLY_ON_SRV).

  const previewSemaphore = createSemaphore(Number(process.env.PREVIEW_MAX_CONCURRENT ?? 4));
  const PREVIEW_QUEUE_TIMEOUT_MS = Number(process.env.PREVIEW_QUEUE_TIMEOUT_MS ?? 10_000);

  app.post('/preview/render',
    requireAuthorScope,
    // #1102: 50 MB body cap accommodates base64-inlined tutorial screenshots
    // (Sage inlines relative image refs before POST so authors can preview
    // without a pre-preview commit). Base64 adds ~33% overhead — a 50 MB
    // request body corresponds to ~37 MB of raw image bytes.
    express.json({ limit: '50mb' }),
    async (req, res) => {
      const t0 = Date.now();
      let slot;
      try {
        slot = await previewSemaphore.acquire(PREVIEW_QUEUE_TIMEOUT_MS);
      } catch {
        res.status(503).json({ error: 'busy' });
        return;
      }
      try {
        const markdown = req.body?.markdown;
        if (typeof markdown !== 'string') {
          res.status(400).json({ error: 'expected JSON body { markdown: string, rulesVr?: string }' });
          return;
        }
        // [#655] Optional companion rules.vr content. Empty string treated
        // as omitted. Non-string with field present is a hard 400.
        const rulesVr = req.body?.rulesVr;
        if (rulesVr !== undefined && typeof rulesVr !== 'string') {
          res.status(400).json({ error: 'rulesVr must be a string when provided' });
          return;
        }

        // #3530 Track 1C: delegate zero-Hugo preview rendering to tutorials-publisher-rs
        // when RUST_PREVIEW_URL is configured (eliminates Hugo subprocess + 248 MB hugo/static).
        const rustPreviewUrl = (process.env.RUST_PREVIEW_URL || '').trim().replace(/\/+$/, '');
        if (rustPreviewUrl) {
          const apiKey = await resolveSecret('CONTENT_API_KEY', { logTag: '[srv-qa][preview]' });
          const upstream = await fetch(`${rustPreviewUrl}/content/preview/render`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(rulesVr !== undefined ? { markdown, rulesVr } : { markdown }),
            signal: AbortSignal.timeout(15_000),
          });
          if (!upstream.ok) {
            throw new Error(`tutorials-publisher-rs preview returned HTTP ${upstream.status}`);
          }
          const html = await upstream.text();
          const durationMs = Date.now() - t0;
          console.log(JSON.stringify({
            event: 'preview.render',
            engine: 'tutorials-renderer-rs',
            status: 'ok',
            ms: durationMs,
            bytes: Buffer.byteLength(html, 'utf8'),
            hasRulesVr: typeof rulesVr === 'string' && rulesVr.length > 0,
            totalMs: durationMs,
          }));
          res.set('Content-Type', 'text/html; charset=utf-8')
            .set('X-Render-Engine', 'tutorials-renderer-rs')
            .status(200)
            .send(html);
          return;
        }

        const { html, status, durationMs, bytes } = await renderPreview(markdown, rulesVr);
        console.log(JSON.stringify({
          event: 'preview.render',
          engine: 'hugo',
          status,
          ms: durationMs,
          bytes,
          hasRulesVr: typeof rulesVr === 'string' && rulesVr.length > 0,
          totalMs: Date.now() - t0,
        }));
        res.set('Content-Type', 'text/html; charset=utf-8').status(200).send(html);
      } catch (err) {
        console.error(JSON.stringify({ event: 'preview.render', status: 'server_error', ms: Date.now() - t0, error: err.message }));
        res.set('Content-Type', 'text/html; charset=utf-8').status(200)
          .send(errorHtml('Preview server error', err.message));
      } finally {
        slot.release();
      }
    }
  );
});

export default cds.server;
