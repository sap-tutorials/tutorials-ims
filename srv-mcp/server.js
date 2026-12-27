// srv-mcp/server.js
//
// Thin CAP server for the dedicated authenticated MCP module.
// Mirrors srv-qa/server.js: ESM, cds.on('bootstrap', ...), export default cds.server.
//
// Registers:
//   - x-powered-by disable
//   - /healthz endpoint
//   - Per-request MCP_AUTH_ENABLED kill-switch (from @tutorials/core feature-flags)
//   - Bounded POST body-size (256 KB) + iterative JSON shape guard (#3609)
//   - /mcp-auth/* → /mcp/* URL rewrite (so AppRouter xsuaa-gated route
//     forwarded with user JWT hits the @cap-js/mcp adapter at /mcp/api)
//
// @cap-js/mcp auto-mounts {kind:'mcp'} services during CAP serve —
// no hand-mounting needed here.
//
// (#1105 Task 11 — srv-mcp dedicated authenticated MCP module; #3609 hardening)

import cds from '@sap/cds';
import express from 'express';
import { principalPolicyMiddleware } from './lib/principal-policy.js';
import { isFlagEnabled, refreshFeatureFlags } from './lib/db-flags.js';

export const MCP_AUTH_MAX_BODY_BYTES = 256 * 1024;
const MCP_SHAPE_LIMITS = Object.freeze({
  maxJsonDepth: 32,
  maxJsonKeys: 10_000,
  maxArrayLen: 50_000,
});
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const JSON_CT = /application\/(json|[\w.+-]*\+json)\b/i;

// Process-level safety net (#2828, #3609).
// - unhandledRejection stays non-exiting so a transient HANA/network rejection
//   in an unguarded async path logs full context without taking the instance down.
// - uncaughtException leaves V8 state undefined; log the stack and flush-exit
//   after 1s so Cloud Logging captures the root cause and CF replaces the process.
process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  cds.log('mcp').error('unhandledRejection (survived, not exiting) —', err);
});
process.on('uncaughtException', (err) => {
  cds.log('mcp').error('uncaughtException (exiting cleanly) —', err);
  if (!process.env.VITEST) {
    setTimeout(() => process.exit(1), 1_000).unref();
  }
});

// Iterative JSON shape check so deeply nested payloads cannot overflow the stack.
function validateMcpJsonShape(root, limits = MCP_SHAPE_LIMITS) {
  if (root === null || typeof root !== 'object') return { ok: true };
  let totalKeys = 0;
  const stack = [{ node: root, depth: 1 }];
  while (stack.length) {
    const { node, depth } = stack.pop();
    if (depth > limits.maxJsonDepth) return { ok: false, reason: 'depth' };
    if (Array.isArray(node)) {
      if (node.length > limits.maxArrayLen) return { ok: false, reason: 'array' };
      for (let i = 0; i < node.length; i++) {
        const c = node[i];
        if (c !== null && typeof c === 'object') stack.push({ node: c, depth: depth + 1 });
      }
    } else {
      const keys = Object.keys(node);
      totalKeys += keys.length;
      if (totalKeys > limits.maxJsonKeys) return { ok: false, reason: 'keys' };
      for (let i = 0; i < keys.length; i++) {
        const c = node[keys[i]];
        if (c !== null && typeof c === 'object') stack.push({ node: c, depth: depth + 1 });
      }
    }
  }
  return { ok: true };
}

export function mcpBodyGuardMiddleware({
  maxBytes = MCP_AUTH_MAX_BODY_BYTES,
  shapeLimits = MCP_SHAPE_LIMITS,
} = {}) {
  const jsonParser = express.json({ limit: maxBytes, strict: false });
  return function mcpBodyGuard(req, res, next) {
    if (!WRITE_METHODS.has(req.method)) return next();

    const clen = Number(req.headers?.['content-length']);
    if (Number.isFinite(clen) && clen > maxBytes) {
      return res.status(413).json({ error: 'payload_too_large', maxBytes });
    }

    if (!JSON_CT.test(String(req.headers?.['content-type'] || ''))) return next();
    if (req._mcpBodyValidated) return next();

    const finishShapeCheck = () => {
      const r = validateMcpJsonShape(req.body, shapeLimits);
      if (!r.ok) {
        return res.status(400).json({ error: 'invalid_body_shape', reason: r.reason });
      }
      req._mcpBodyValidated = true;
      return next();
    };

    if (req.body !== undefined && req.body !== null && typeof req.body === 'object') {
      return finishShapeCheck();
    }

    return jsonParser(req, res, (err) => {
      if (err) {
        if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
          return res.status(413).json({ error: 'payload_too_large', maxBytes });
        }
        return res.status(400).json({ error: 'invalid_json' });
      }
      return finishShapeCheck();
    });
  };
}

export function registerMcpAuthRoutes(
  app,
  {
    isEnabled = () => isFlagEnabled('MCP_AUTH_ENABLED'),
    maxBodyBytes = MCP_AUTH_MAX_BODY_BYTES,
  } = {}
) {
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', channel: 'mcp' }));

  // Per-request MCP_AUTH_ENABLED kill switch (#3609) — evaluated on every
  // /mcp-auth and /mcp request so toggling ImsConfig flag.mcp.auth takes effect
  // within the flag cache TTL without a CF process restart.
  const killSwitch = (_req, res, next) => {
    if (!isEnabled()) {
      return res.status(503).send('Phase 2 MCP auth disabled');
    }
    return next();
  };
  app.use('/mcp-auth', killSwitch);
  app.use('/mcp', killSwitch);

  // Bounded POST body-size + JSON depth/shape guard before URL rewrite and
  // @cap-js/mcp dispatch (toNodeHandler reuses pre-parsed req.body).
  const bodyGuard = mcpBodyGuardMiddleware({ maxBytes: maxBodyBytes });
  app.use('/mcp-auth', bodyGuard);
  app.use('/mcp', bodyGuard);

  // /mcp-auth/* (OAuth tier) → /mcp/* rewrite (Phase 2 #1105). The approuter
  // fronts /mcp-auth/* with authenticationType:'xsuaa' and forwards the real
  // user JWT verbatim; srv-mcp serves MCP at /mcp/<svc> (e.g. /mcp/api), so we
  // re-mount the path here. CAP's auth strategy picks up the forwarded JWT when
  // the request reaches the /mcp/api mount, enforcing @requires:'authenticated-user'
  // on the DeveloperService handlers. Root-level (not app.use('/mcp-auth',…)) so
  // req.url re-dispatches onto the sibling /mcp mount.
  app.use((req, _res, next) => {
    if (!req.url.startsWith('/mcp-auth/') && req.url !== '/mcp-auth') return next();
    const rest = req.url.slice('/mcp-auth'.length) || '/';
    req.url = '/mcp' + rest;
    if (req.originalUrl) req.originalUrl = req.url;
    next();
  });
}

cds.on('bootstrap', (app) => {
  if (cds.middlewares?.add) {
    cds.middlewares.add(principalPolicyMiddleware, { after: 'auth' });
  }
  registerMcpAuthRoutes(app);
});

cds.once('served', () => {
  if (!process.env.VITEST) {
    refreshFeatureFlags().catch(() => {});
  }
});

export default cds.server;
