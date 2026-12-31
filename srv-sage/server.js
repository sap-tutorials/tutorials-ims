// srv-sage/server.js
//
// Thin CAP server for the dedicated IAS-authenticated SAGE author module.
// Mirrors srv-mcp/server.js shape: ESM, cds.on('bootstrap', ...), export default cds.server.
//
// Registers:
//   - x-powered-by disable
//   - /healthz endpoint
//   - POST /preview/render (Task 5 — ported from srv-qa; IAS authenticated-user gate)
//
// No /mcp-auth rewrite; no MCP adapter.
//
// (#task-2 — srv-sage app skeleton; task-5 — preview render endpoint)
//
// INTEGRATION TEST NOTE (Task 4 carry-forward):
//   The `authenticated-user` gate on /preview/render relies on IAS token validation,
//   which cannot be exercised in the mono-repo unit harness (mocked auth). A deployed
//   integration smoke test is needed to verify that:
//     (a) a valid IAS bearer token is accepted (HTTP 200)
//     (b) a request without an IAS token is rejected (HTTP 401/403)
//   See task-5-report.md for the TODO. Test with SMOKE_SRV_URL pointed at the deployed
//   tutorials-srv-sage CF app.

import cds from '@sap/cds';
import authorSageImplementation from './author-sage-service.js';
import { principalPolicyMiddleware } from './lib/principal-policy.js';
import {
  evaluateSageVersion,
  createCachedSageVersionEvaluator,
  normalizeSageVersion,
  createSageVersionGateMiddleware,
  renderMarkdown,
} from './lib/sage-version.js';
import { createRequire } from 'node:module';
import express from 'express';

import { createSemaphore } from './preview-semaphore.js';
import { renderPreview, errorHtml } from './preview-renderer.js';
import { previewIasAuthMiddleware } from './preview-auth-mw.js';
import { resolveSecret } from './lib/secret-resolver.js';

const require = createRequire(import.meta.url);
const attachmentStore = require('./lib/attachment-store.cjs');

// Process-level safety net. Unhandled promise rejections under Node 22 default
// to a non-zero exit — a single rejected promise must not take the whole
// instance down, so unhandledRejection logs and keeps serving. Conversely, a
// synchronous uncaughtException leaves process state undefined (#3616): log
// diagnostics and perform a bounded graceful shutdown so Cloud Foundry restarts
// a clean instance.
// Registered at module top-level so coverage starts before `cds.server` boots.
const UNCAUGHT_SHUTDOWN_TIMEOUT_MS = 250;
let activeServer = null;
let shuttingDownOnUncaught = false;

cds.on('listening', ({ server }) => {
  activeServer = server ?? null;
});

export function handleUncaughtException(err, {
  log = cds.log('sage'),
  server = activeServer ?? cds.app?.server,
  exit = process.exit,
  isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test'),
  timeoutMs = UNCAUGHT_SHUTDOWN_TIMEOUT_MS,
} = {}) {
  const error = err instanceof Error ? err : new Error(String(err));
  log.error('uncaughtException (shutting down) —', error);
  if (isTestEnv) return;
  process.exitCode = 1;
  if (shuttingDownOnUncaught) return;
  shuttingDownOnUncaught = true;
  const finish = () => {
    shuttingDownOnUncaught = false;
    exit(1);
  };
  const timer = setTimeout(finish, timeoutMs);
  timer.unref?.();
  if (server && typeof server.close === 'function') {
    try {
      server.close(() => {
        clearTimeout(timer);
        finish();
      });
    } catch {
      // Fallback timer will still terminate the process.
    }
  }
}

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  cds.log('sage').error('unhandledRejection (survived, not exiting) —', err);
});
process.on('uncaughtException', (err) => {
  handleUncaughtException(err);
});

const previewSemaphore = createSemaphore(Number(process.env.PREVIEW_MAX_CONCURRENT ?? 4));
const PREVIEW_QUEUE_TIMEOUT_MS = Number(process.env.PREVIEW_QUEUE_TIMEOUT_MS ?? 10_000);
const RUST_PREVIEW_TIMEOUT_MS = Number(process.env.RUST_PREVIEW_TIMEOUT_MS ?? 15_000);

/**
 * Factory for the POST /preview/render Express handler (exported for unit tests).
 * When RUST_PREVIEW_URL is configured, delegates zero-Hugo preview rendering to
 * tutorials-publisher-rs (`POST ${rustPreviewUrl}/content/preview/render`) and
 * fails open seamlessly to local Hugo `renderPreview` on any timeout, network
 * error, or non-2xx response (#3530 Track 1C).
 */
export function createPreviewRenderHandler({
  renderPreviewFn = renderPreview,
  resolveSecretFn = resolveSecret,
  fetchFn = globalThis.fetch,
  semaphore = previewSemaphore,
  queueTimeoutMs = PREVIEW_QUEUE_TIMEOUT_MS,
  rustTimeoutMs = RUST_PREVIEW_TIMEOUT_MS,
  getRustPreviewUrl = () => process.env.RUST_PREVIEW_URL || '',
} = {}) {
  return async (req, res) => {
    const t0 = Date.now();
    let slot;
    try {
      slot = await semaphore.acquire(queueTimeoutMs);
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
      // when RUST_PREVIEW_URL is configured. Fail open to local Hugo on any error.
      const rustPreviewUrl = String(getRustPreviewUrl() || '').trim().replace(/\/+$/, '');
      if (rustPreviewUrl) {
        try {
          const apiKey = await resolveSecretFn('CONTENT_API_KEY', { logTag: '[srv-sage][preview]' });
          const upstream = await fetchFn(`${rustPreviewUrl}/content/preview/render`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(rulesVr !== undefined ? { markdown, rulesVr } : { markdown }),
            signal: AbortSignal.timeout(rustTimeoutMs),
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
            channel: 'sage',
            hasRulesVr: typeof rulesVr === 'string' && rulesVr.length > 0,
            totalMs: durationMs,
          }));
          res.set('Content-Type', 'text/html; charset=utf-8')
            .set('X-Render-Engine', 'tutorials-renderer-rs')
            .status(200)
            .send(html);
          return;
        } catch (rustErr) {
          console.warn(JSON.stringify({
            event: 'preview.render',
            engine: 'tutorials-renderer-rs',
            status: 'fallback_to_hugo',
            channel: 'sage',
            ms: Date.now() - t0,
            error: rustErr?.message ?? String(rustErr),
          }));
        }
      }

      const { html, status, durationMs, bytes } = await renderPreviewFn(markdown, rulesVr);
      console.log(JSON.stringify({
        event: 'preview.render',
        engine: 'hugo',
        status,
        ms: durationMs,
        bytes,
        channel: 'sage',
        hasRulesVr: typeof rulesVr === 'string' && rulesVr.length > 0,
        totalMs: Date.now() - t0,
      }));
      res.set('Content-Type', 'text/html; charset=utf-8')
        .set('X-Render-Engine', 'hugo')
        .status(200)
        .send(html);
    } catch (err) {
      console.error(JSON.stringify({ event: 'preview.render', status: 'server_error', channel: 'sage', ms: Date.now() - t0, error: err.message }));
      res.set('Content-Type', 'text/html; charset=utf-8').status(200)
        .send(errorHtml('Preview server error', err.message));
    } finally {
      slot.release();
    }
  };
}

cds.on('bootstrap', (app) => {
  cds.middlewares.add(principalPolicyMiddleware, { after: 'auth' });
  app.disable('x-powered-by');

  const LOG = cds.log('sage');

  const loadSageReleaseRows = async () => {
    const db = await cds.connect.to('db');
    const { SageReleases } = cds.entities('com.sap.developers.ims');
    return db.run(
      SELECT.from(SageReleases)
        .columns('ID', 'version', 'title', 'releaseNotes', 'isLatest', 'isRequired', 'publishedAt', 'filename', 'byteSize', 'contentHash', 'hasAsset')
        .where({ hasAsset: true }),
    );
  };

  // Lightweight projection for the HTTP 426 gate (avoids reading releaseNotes NCLOB).
  const loadSageVersionSummaryRows = async () => {
    const db = await cds.connect.to('db');
    const { SageReleases } = cds.entities('com.sap.developers.ims');
    return db.run(
      SELECT.from(SageReleases)
        .columns('version', 'isLatest', 'isRequired', 'publishedAt', 'hasAsset')
        .where({ hasAsset: true }),
    );
  };

  const evaluateCachedSageVersion = createCachedSageVersionEvaluator({
    loadRows: loadSageReleaseRows,
    renderMarkdownFn: renderMarkdown,
    ttlMs: 30_000,
  });

  // Issue #3448: Server-side defense-in-depth HTTP 426 gate for clients that
  // send X-Sage-Version below minRequiredVersion. Exempts /healthz,
  // /api/sage/version, and /api/sage/releases/* so blocked clients can always
  // check release notes and download the required upgrade.
  const sageVersionGate = createSageVersionGateMiddleware({
    loadSummary: async () => {
      const rows = await loadSageVersionSummaryRows();
      const summary = evaluateSageVersion(rows, null);
      return {
        latestVersion: summary.latestVersion,
        minRequiredVersion: summary.minRequiredVersion,
      };
    },
    log: LOG,
  });
  app.use(sageVersionGate);

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', channel: 'sage' }));

  // Issue #3448: Anonymous SAGE version-check metadata endpoint so SAGE can
  // detect required or recommended updates at startup even before sign-in.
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

  // Issue #3448: Author-gated .vsix binary download directly from srv-sage
  // using SAGE's own IAS (+XSUAA fallback) bearer token so the extension can
  // automate download, SHA-256 verification, and VS Code VSIX installation.
  app.get('/api/sage/releases/:version/download',
    previewIasAuthMiddleware,
    async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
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
        if (!row || !row.sourceUrl) {
          return res.status(404).json({ error: 'NOT_FOUND', message: 'Requested SAGE release not found' });
        }
        const got = await attachmentStore.getStream(row.sourceUrl);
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

  // POST /preview/render — same contract as srv-qa's /preview/render.
  // Body: { markdown: string, rulesVr?: string }
  // Response: text/html (rendered tutorial page or errorHtml on parse/render failure).
  app.post('/preview/render',
    // IAS auth guard — route-scoped IAS bearer validation. This route is mounted
    // in cds.on('bootstrap') on the raw Express app, OUTSIDE CAP's service-level
    // auth middleware, so CAP never populates req.user here. The previous
    // `if (!req.user?.id)` check therefore rejected EVERY request (even with a
    // valid IAS bearer) — author ops worked because they are CAP services, but
    // preview 401'd. previewIasAuthMiddleware validates the IAS bearer itself
    // (CAP ias-auth factory, XSUAA fallback) and fails closed on anonymous.
    // Placed BEFORE express.json() so an unauthenticated 50 MB body is never
    // buffered.
    previewIasAuthMiddleware,
    // #1102: 50 MB body cap accommodates base64-inlined tutorial screenshots
    // (Sage inlines relative image refs before POST so authors can preview
    // without a pre-preview commit). Base64 adds ~33% overhead — a 50 MB
    // request body corresponds to ~37 MB of raw image bytes.
    express.json({ limit: '50mb' }),
    createPreviewRenderHandler(),
  );
});

// The isolated build copies handlers into srv/, while the compiled @source
// retains srv-sage/. Bind the implementation explicitly: sibling discovery
// would silently select generic handlers and omit author/ownership checks.
export default function startSageServer(options) {
  return cds.server({
    ...options,
    service: 'AuthorSageService',
    with: authorSageImplementation,
  });
}
