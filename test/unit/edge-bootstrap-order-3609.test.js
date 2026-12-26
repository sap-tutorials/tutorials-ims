// test/unit/edge-bootstrap-order-3609.test.js
// Regression & security tests for GitHub Issue #3609:
//   1. Express bootstrap ordering in srv/server.js: registerRateLimit(app) and
//      registerInputValidation(app) sit immediately after /health* probes and
//      AHEAD of custom Express routes (/api/*, /build/*, /content/*, /graph/*,
//      /feedback/*, /chat/stream, /a2a, /mcp*).
//   2. Prefix + exclude coverage: /mcp-auth and /mcp-admin covered in both
//      MOUNTS and FULL_MOUNTS; privileged /content/* CI write paths spared
//      while anonymous /content/validate-rule and public GETs remain protected;
//      /chat/stream and /a2a pre-parse does not re-consume the stream or loosen
//      their 64 KB inline cap.
//   3. Per-request MCP_AUTH_ENABLED kill switch in srv/server.js and
//      srv-mcp/server.js takes effect dynamically without re-mounting.
//   4. srv-mcp/server.js enforces bounded 256 KB JSON body/shape validation
//      and exits cleanly on uncaughtException outside VITEST.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cds from '@sap/cds';

const flagsState = vi.hoisted(() => ({
  RATE_LIMIT_ENABLED: false,
  INPUT_VALIDATION_ENABLED: false,
  MCP_AUTH_ENABLED: true,
}));

vi.mock('../../srv/lib/feature-flags/db-flags.js', () => ({
  isFlagEnabled: (key) => Boolean(flagsState[key]),
}));
vi.mock('../../srv/lib/metrics.js', () => ({ counter: () => {} }));
vi.mock('../../srv/lib/alerting.js', () => ({ raise: () => Promise.resolve() }));

import {
  register as registerRateLimit,
  MOUNTS as RATE_MOUNTS,
  CONTENT_PRIVILEGED_WRITE_EXCLUDE as RL_CONTENT_EXCLUDE,
} from '../../srv/lib/rate-limit/register.js';
import {
  _resetConnectionForTest,
  _resetFallbackForTest,
} from '../../srv/lib/rate-limit/shared-limiter.js';
import * as rlSettings from '../../srv/lib/runtime-config/rate-limit-settings.js';
import {
  register as registerInputValidation,
  SIZE_MOUNTS,
  FULL_MOUNTS,
  CONTENT_PRIVILEGED_WRITE_EXCLUDE as IV_CONTENT_EXCLUDE,
} from '../../srv/lib/input-validation/register.js';
import { _resetForTest as _resetIvCfg } from '../../srv/lib/runtime-config/input-validation-settings.js';
import {
  registerMcpAuthRoutes,
  MCP_AUTH_MAX_BODY_BYTES,
} from '../../srv-mcp/server.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function listenEphemeral(app) {
  return new Promise((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
    srv.on('error', reject);
  });
}

function makeDeepObject(depth) {
  const root = {};
  let cur = root;
  for (let i = 0; i < depth; i++) {
    cur.n = {};
    cur = cur.n;
  }
  return root;
}

describe('#3609 — srv/server.js bootstrap ordering & kill-switch structure', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'srv/server.js'), 'utf8');
  const srvMcpSrc = fs.readFileSync(path.join(ROOT, 'srv-mcp/server.js'), 'utf8');

  it('mounts registerRateLimit(app) then registerInputValidation(app) right after /health/db and ahead of all custom routes', () => {
    const bootStart = serverSrc.indexOf("cds.on('bootstrap', (app) => {");
    const servedStart = serverSrc.indexOf("cds.on('served', async () => {");
    expect(bootStart).toBeGreaterThan(-1);
    expect(servedStart).toBeGreaterThan(bootStart);

    const bootBody = serverSrc.slice(bootStart, servedStart);

    const healthDbIdx = bootBody.indexOf("app.get('/health/db'");
    const rlIdx = bootBody.indexOf('registerRateLimit(app);');
    const ivIdx = bootBody.indexOf('registerInputValidation(app);');

    expect(healthDbIdx).toBeGreaterThan(-1);
    expect(rlIdx).toBeGreaterThan(healthDbIdx);
    expect(ivIdx).toBeGreaterThan(rlIdx);

    // Only registered once in bootstrap (old bottom-of-bootstrap calls removed).
    expect(bootBody.lastIndexOf('registerRateLimit(app);')).toBe(rlIdx);
    expect(bootBody.lastIndexOf('registerInputValidation(app);')).toBe(ivIdx);

    // Every custom Express route / rewrite in bootstrap must come AFTER input validation.
    const mustFollow = [
      "app.post('/api/ui-event'",
      "app.get('/build/catalog'",
      "app.get('/graph/explore-data'",
      "app.post('/content/validate-rule'",
      "app.post('/feedback/submit'",
      "app.post('/chat/stream'",
      "app.post('/a2a'",
      "app.use('/mcp-auth'",
      "app.use('/mcp-pat'",
      "'/mcp/graph'",
      "app.post('/api/codecheck'",
      "app.use('/search'",
    ];
    for (const marker of mustFollow) {
      const idx = bootBody.indexOf(marker);
      expect(idx, `expected ${marker} in bootstrap`).toBeGreaterThan(ivIdx);
    }
  });

  it('evaluates MCP_AUTH_ENABLED per-request (no cold-boot if-block) in both srv/server.js and srv-mcp/server.js', () => {
    // Neither file may wrap app.use('/mcp-auth', ...) inside a bootstrap-time if (!isFlagEnabled('MCP_AUTH_ENABLED')).
    expect(serverSrc).not.toMatch(/if\s*\(\s*!isFlagEnabled\(['"]MCP_AUTH_ENABLED['"]\)\s*\)\s*\{\s*app\.use\(['"]\/mcp-auth['"]/);
    expect(srvMcpSrc).not.toMatch(/if\s*\(\s*!isFlagEnabled\(['"]MCP_AUTH_ENABLED['"]\)\s*\)\s*\{\s*app\.use\(['"]\/mcp-auth['"]/);

    // srv-mcp uncaughtException logs and schedules a clean exit outside VITEST.
    expect(srvMcpSrc).toContain("process.on('uncaughtException'");
    expect(srvMcpSrc).toContain('process.exit(1)');
  });
});

describe('#3609 — mount & exclude coverage in rate-limit and input-validation', () => {
  it('includes /mcp, /mcp-pat, /mcp-auth, and /mcp-admin in both RATE_MOUNTS and FULL_MOUNTS', () => {
    const rlPrefixes = new Map(RATE_MOUNTS.map((m) => [m.prefix, m.routeClass]));
    for (const p of ['/mcp', '/mcp-pat', '/mcp-auth', '/mcp-admin']) {
      expect(rlPrefixes.get(p), `rate-limit mount ${p}`).toBe('agentic');
    }

    const fullPrefixes = new Map(FULL_MOUNTS.map((m) => [m.prefix, m]));
    for (const p of ['/mcp', '/mcp-pat', '/mcp-auth', '/mcp-admin']) {
      expect(fullPrefixes.has(p), `input-validation FULL_MOUNTS ${p}`).toBe(true);
    }
    expect(fullPrefixes.get('/a2a')?.maxBytes).toBe(64 * 1024);
    expect(fullPrefixes.get('/chat/stream')?.maxBytes).toBe(64 * 1024);
  });

  it('spares all privileged CI/ops /content/* write paths while keeping /content/validate-rule and public GETs protected', () => {
    expect(RL_CONTENT_EXCLUDE.source).toBe(IV_CONTENT_EXCLUDE.source);
    expect(SIZE_MOUNTS.find((m) => m.prefix === '/content')?.exclude).toBe(IV_CONTENT_EXCLUDE);

    // Note: Express strips the '/content' mount prefix before testing exclude against req.path.
    const privilegedPaths = [
      '/publish',
      '/publish/begin',
      '/publish/append',
      '/publish/render-concepts',
      '/publish/render-topics',
      '/publish/render-channels',
      '/publish/commit',
      '/publish/abort',
      '/publish-monitor/event',
      '/publish-contributors',
      '/publish-contributors-bulk',
      '/publish-validation-rules',
      '/publish-validation-rules-bulk',
      '/rollback',
      '/image',
      '/attachment',
      '/pipeline-log',
      '/quarantine-events',
      '/orphan-purge',
      '/code-check-specs',
      '/assert-specs',
      '/validate-answer-specs',
      '/challenge-answers',
      '/staged-rules-vr-slugs',
      '/staged-rules-vr/some-slug',
    ];
    for (const p of privilegedPaths) {
      expect(IV_CONTENT_EXCLUDE.test(p), `should exclude privileged /content${p}`).toBe(true);
    }

    const publicOrLearnerPaths = [
      '/validate-rule',
      '/tutorials/my-slug',
      '/image-source',
      '/attachment-source',
      '/nav',
      '/concepts/cap',
      '/topics/btp',
    ];
    for (const p of publicOrLearnerPaths) {
      expect(IV_CONTENT_EXCLUDE.test(p), `must NOT exclude public /content${p}`).toBe(false);
    }
  });
});

describe('#3609 — live Express 5 integration: bootstrap order, stream reuse & dynamic MCP_AUTH_ENABLED', () => {
  let handle;
  let patSpy;

  beforeEach(async () => {
    flagsState.RATE_LIMIT_ENABLED = false;
    flagsState.INPUT_VALIDATION_ENABLED = false;
    flagsState.MCP_AUTH_ENABLED = true;
    _resetConnectionForTest();
    _resetFallbackForTest();
    rlSettings._resetForTest();
    _resetIvCfg();
    vi.spyOn(cds.connect, 'to').mockRejectedValue(new Error('no shared store in unit test'));

    patSpy = vi.fn((_req, _res, next) => next());

    // Mirror srv/server.js's exact bootstrap registration order.
    const app = express();
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));

    registerRateLimit(app);
    registerInputValidation(app);

    // Custom Express routes that previously sat ABOVE the guards:
    app.get('/build/catalog', (_req, res) => res.json({ ok: true, route: 'build' }));
    app.get('/graph/explore-data', (_req, res) => res.json({ ok: true, route: 'graph' }));
    app.post('/content/image', express.raw({ type: '*/*', limit: '25mb' }), (req, res) => {
      res.json({ ok: true, bytes: req.body?.length ?? 0 });
    });
    app.post('/content/validate-rule', express.json({ limit: '64kb' }), (req, res) => {
      res.json({ ok: true, body: req.body });
    });
    app.post('/api/codecheck', express.json({ limit: '96kb' }), (req, res) => {
      res.json({ ok: true, size: JSON.stringify(req.body).length });
    });
    app.post('/chat/stream', express.json({ limit: '64kb' }), (req, res) => {
      res.json({ ok: true, route: 'chat', body: req.body });
    });
    app.post('/a2a', express.json({ limit: '64kb' }), (req, res) => {
      res.json({ ok: true, route: 'a2a', body: req.body });
    });

    // Per-request MCP_AUTH_ENABLED kill switch + URL rewrites (mirrors srv/server.js:1475-1550)
    const mcpAuthKillSwitch = (_req, res, next) => {
      if (!flagsState.MCP_AUTH_ENABLED) {
        return res.status(503).send('Phase 2 MCP auth disabled');
      }
      return next();
    };
    app.use('/mcp-auth', mcpAuthKillSwitch);
    app.use('/mcp-pat', mcpAuthKillSwitch);

    app.use((req, _res, next) => {
      if (!req.url.startsWith('/mcp-auth/') && req.url !== '/mcp-auth') return next();
      const rest = req.url.slice('/mcp-auth'.length) || '/';
      req.url = '/mcp' + rest;
      if (req.originalUrl) req.originalUrl = req.url;
      next();
    });
    app.use((req, _res, next) => {
      if (!req.url.startsWith('/mcp-admin/') && req.url !== '/mcp-admin') return next();
      const rest = req.url.slice('/mcp-admin'.length) || '/';
      req.url = '/mcp/admin' + (rest === '/' ? '' : rest);
      if (req.originalUrl) req.originalUrl = req.url;
      next();
    });
    app.use((req, res, next) => {
      if (!req.url.startsWith('/mcp-pat/') && req.url !== '/mcp-pat') return next();
      return patSpy(req, res, () => {
        const rest = req.url.slice('/mcp-pat'.length) || '/';
        req.url = '/mcp' + rest;
        if (req.originalUrl) req.originalUrl = req.url;
        next();
      });
    });

    app.post('/mcp/graph', (req, res) => res.json({ ok: true, route: 'mcp-graph', body: req.body }));
    app.post('/mcp/admin', (req, res) => res.json({ ok: true, route: 'mcp-admin', body: req.body }));
    app.post('/mcp/api', (req, res) => res.json({ ok: true, route: 'mcp-api', body: req.body }));

    handle = await listenEphemeral(app);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (handle) await handle.close();
  });

  it('enforces rate limiting ahead of custom Express routes (/build/catalog, /chat/stream, /a2a, /mcp/graph, /mcp-pat, /mcp-auth, /mcp-admin)', async () => {
    flagsState.RATE_LIMIT_ENABLED = true;
    vi.spyOn(rlSettings, 'resolveRateLimitConfig').mockResolvedValue({
      windowMs: 60_000,
      limits: { build: 1, graph: 1, agentic: 2, content: 1, api: 1, default: 1 },
      tierMult: { anon: 1, auth: 1, trusted: 1 },
      abuseAlertPerMin: 500,
    });

    // /build/catalog: 1st allowed (200), 2nd rate-limited (429) BEFORE handler runs
    const b1 = await fetch(`${handle.baseUrl}/build/catalog`, { headers: { 'x-forwarded-for': '10.1.1.1' } });
    const b2 = await fetch(`${handle.baseUrl}/build/catalog`, { headers: { 'x-forwarded-for': '10.1.1.1' } });
    expect(b1.status).toBe(200);
    expect(b2.status).toBe(429);

    // Agentic bucket (max=2) shared across /chat/stream, /a2a, /mcp/graph, /mcp-pat, /mcp-auth, /mcp-admin
    const postJson = (urlPath, ip) =>
      fetch(`${handle.baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });

    expect((await postJson('/chat/stream', '10.1.1.2')).status).toBe(200);
    expect((await postJson('/a2a', '10.1.1.2')).status).toBe(200);
    expect((await postJson('/mcp/graph', '10.1.1.2')).status).toBe(429);
    expect((await postJson('/mcp-pat/api', '10.1.1.2')).status).toBe(429);
    expect((await postJson('/mcp-auth/api', '10.1.1.2')).status).toBe(429);
    expect((await postJson('/mcp-admin', '10.1.1.2')).status).toBe(429);

    // /health and privileged /content/image are NOT blocked even from an exhausted IP
    expect((await fetch(`${handle.baseUrl}/health`, { headers: { 'x-forwarded-for': '10.1.1.1' } })).status).toBe(200);
    const imgRes = await fetch(`${handle.baseUrl}/content/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-forwarded-for': '10.1.1.1' },
      body: Buffer.alloc(1024, 0x42),
    });
    expect(imgRes.status).toBe(200);
  });

  it('pre-parses /chat/stream and /a2a without hanging downstream express.json({ limit: "64kb" }) and preserves their 64 KB cap', async () => {
    flagsState.INPUT_VALIDATION_ENABLED = true;

    // 1. Valid JSON passes FULL_MOUNTS pre-parse AND downstream express.json({ limit: '64kb' }) cleanly.
    for (const p of ['/chat/stream', '/a2a', '/mcp/graph', '/mcp-auth/api', '/mcp-pat/api', '/mcp-admin']) {
      const r = await fetch(`${handle.baseUrl}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
      });
      expect(r.status, `valid POST ${p}`).toBe(200);
      const json = await r.json();
      expect(json.body).toEqual({ jsonrpc: '2.0', id: 7, method: 'tools/list' });
    }

    // 2. Deeply nested JSON (> 32 levels) is blocked with 400 invalid_body_shape on all agentic mounts.
    const deepPayload = JSON.stringify(makeDeepObject(36));
    for (const p of ['/chat/stream', '/a2a', '/mcp/graph', '/mcp-auth/api', '/mcp-pat/api', '/mcp-admin']) {
      const r = await fetch(`${handle.baseUrl}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: deepPayload,
      });
      expect(r.status, `deep POST ${p}`).toBe(400);
      const err = await r.json();
      expect(err).toEqual({ error: 'invalid_body_shape', reason: 'depth' });
    }

    // 3. 70 KB payload (> 64 KB, < 1 MiB) on /chat/stream and /a2a is STILL rejected with 413 (no loosening).
    const over64kb = JSON.stringify({ pad: 'x'.repeat(70 * 1024) });
    for (const p of ['/chat/stream', '/a2a']) {
      const r = await fetch(`${handle.baseUrl}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: over64kb,
      });
      expect(r.status, `70kb POST ${p}`).toBe(413);
    }

    // 4. /api/codecheck (96 KB inline limit) still accepts an 80 KB payload under SIZE_MOUNTS (1 MiB outer cap).
    const code80kb = JSON.stringify({ code: 'a'.repeat(80 * 1024) });
    const ccOk = await fetch(`${handle.baseUrl}/api/codecheck`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: code80kb,
    });
    expect(ccOk.status).toBe(200);

    // 5. Privileged /content/image accepts 2 MB (> 1 MiB maxBodyBytes), while /content/validate-rule > 1 MiB 413s.
    const bigImg = await fetch(`${handle.baseUrl}/content/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(1_500_000, 0xaa),
    });
    expect(bigImg.status).toBe(200);

    const bigRule = await fetch(`${handle.baseUrl}/content/validate-rule`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'z'.repeat(1_100_000) }),
    });
    expect(bigRule.status).toBe(413);
  });

  it('toggles MCP_AUTH_ENABLED dynamically per request on /mcp-auth and /mcp-pat without re-mounting', async () => {
    const call = (p) =>
      fetch(`${handle.baseUrl}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1 }),
      });

    // Warm ON → both 200
    expect((await call('/mcp-auth/api')).status).toBe(200);
    expect((await call('/mcp-pat/api')).status).toBe(200);
    expect(patSpy).toHaveBeenCalledTimes(1);

    // Flip OFF live → both immediately 503 BEFORE patMiddleware runs; anonymous /mcp/graph unaffected
    flagsState.MCP_AUTH_ENABLED = false;
    const offAuth = await call('/mcp-auth/api');
    const offPat = await call('/mcp-pat/api');
    expect(offAuth.status).toBe(503);
    expect(await offAuth.text()).toBe('Phase 2 MCP auth disabled');
    expect(offPat.status).toBe(503);
    expect(await offPat.text()).toBe('Phase 2 MCP auth disabled');
    expect(patSpy).toHaveBeenCalledTimes(1); // NOT incremented while disabled
    expect((await call('/mcp/graph')).status).toBe(200);

    // Flip ON live → both immediately recover to 200
    flagsState.MCP_AUTH_ENABLED = true;
    expect((await call('/mcp-auth/api')).status).toBe(200);
    expect((await call('/mcp-pat/api')).status).toBe(200);
    expect(patSpy).toHaveBeenCalledTimes(2);
  });
});

describe('#3609 — srv-mcp/server.js per-request kill switch & 256 KB body/shape guard', () => {
  let handle;
  let enabled;

  beforeEach(async () => {
    enabled = true;
    const app = express();
    registerMcpAuthRoutes(app, { isEnabled: () => enabled });
    app.post('/mcp/api', (req, res) => {
      res.json({ ok: true, url: req.url, body: req.body, validated: Boolean(req._mcpBodyValidated) });
    });
    handle = await listenEphemeral(app);
  });

  afterEach(async () => {
    if (handle) await handle.close();
  });

  it('toggles MCP_AUTH_ENABLED per request while keeping /healthz 200', async () => {
    expect((await fetch(`${handle.baseUrl}/healthz`)).status).toBe(200);

    const rOn = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(rOn.status).toBe(200);
    expect(await rOn.json()).toMatchObject({ ok: true, validated: true });

    enabled = false;
    const rOff = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(rOff.status).toBe(503);
    expect(await rOff.text()).toBe('Phase 2 MCP auth disabled');
    // Direct /mcp/api is also gated on srv-mcp
    const rDirectOff = await fetch(`${handle.baseUrl}/mcp/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3 }),
    });
    expect(rDirectOff.status).toBe(503);
    expect((await fetch(`${handle.baseUrl}/healthz`)).status).toBe(200);

    enabled = true;
    const rRecovered = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
    });
    expect(rRecovered.status).toBe(200);
  });

  it('rejects oversized (> 256 KB), malformed, and deeply nested JSON bodies on /mcp-auth/*', async () => {
    expect(MCP_AUTH_MAX_BODY_BYTES).toBe(256 * 1024);

    // Oversized body → 413
    const big = JSON.stringify({ pad: 'x'.repeat(MCP_AUTH_MAX_BODY_BYTES + 1024) });
    const r413 = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big,
    });
    expect(r413.status).toBe(413);
    expect(await r413.json()).toEqual({ error: 'payload_too_large', maxBytes: MCP_AUTH_MAX_BODY_BYTES });

    // Malformed JSON → 400 invalid_json
    const rBad = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc": "2.0", broken',
    });
    expect(rBad.status).toBe(400);
    expect(await rBad.json()).toEqual({ error: 'invalid_json' });

    // Deeply nested JSON (> 32 levels) → 400 invalid_body_shape
    const rDeep = await fetch(`${handle.baseUrl}/mcp-auth/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makeDeepObject(36)),
    });
    expect(rDeep.status).toBe(400);
    expect(await rDeep.json()).toEqual({ error: 'invalid_body_shape', reason: 'depth' });
  });
});
