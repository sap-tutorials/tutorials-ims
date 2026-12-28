// test/unit/approuter-mcp-route.test.js
//
// Guards the anonymous /mcp/* route in the approuter. The route must:
//   1. Exist (send MCP traffic to srv-api).
//   2. Be anonymous (`authenticationType: none`) — Phase 1 MCP has no auth.
//   3. Not overlap `/mcp-auth/*` — that namespace is RESERVED for Phase 2.
//
// (#912 Task 13)

import { expect, describe, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const XS_APP_PATH = path.join(process.cwd(), 'approuter', 'xs-app.json');
const xsapp = JSON.parse(fs.readFileSync(XS_APP_PATH, 'utf8'));

function findMcpRoute() {
  return xsapp.routes.find((r) => typeof r.source === 'string' && /^\^\/mcp\//.test(r.source));
}

describe('approuter /mcp/* route (#912)', () => {
  it('registers /mcp/{search,graph,homepage} on srv-mcp-public-api and /mcp/* fallback on srv-api (#3531)', () => {
    const publicRoute = xsapp.routes.find((r) => r.source === '^/mcp/(search|graph|homepage)(.*)$');
    const fallbackRoute = xsapp.routes.find((r) => r.source === '^/mcp/(.*)$');
    expect(publicRoute, 'no /mcp/(search|graph|homepage) route in approuter/xs-app.json').toBeDefined();
    expect(publicRoute.destination).toBe('srv-mcp-public-api');
    expect(publicRoute.authenticationType).toBe('none');
    expect(publicRoute.csrfProtection).toBe(false);
    expect(fallbackRoute, 'no /mcp/* fallback route in approuter/xs-app.json').toBeDefined();
    expect(fallbackRoute.destination).toBe('srv-api');
  });

  it('registers /mcp/abap on srv-mcp-abap-api ahead of /mcp/* fallback (#3643)', () => {
    const abapIdx = xsapp.routes.findIndex((r) => r.source === '^/mcp/abap(.*)$');
    const fallbackIdx = xsapp.routes.findIndex((r) => r.source === '^/mcp/(.*)$');
    expect(abapIdx, 'no /mcp/abap route in approuter/xs-app.json').toBeGreaterThan(-1);
    expect(abapIdx).toBeLessThan(fallbackIdx);
    const abapRoute = xsapp.routes[abapIdx];
    expect(abapRoute.destination).toBe('srv-mcp-abap-api');
    expect(abapRoute.authenticationType).toBe('none');
    expect(abapRoute.csrfProtection).toBe(false);
  });

  it('registers /sap/bc/adt/* and /sap/public/bc/icf/logoff on srv-mcp-abap-api ahead of catch-all (#3644)', () => {
    const catchAllIdx = xsapp.routes.findIndex((r) => r.source === '^(.*)$');
    expect(catchAllIdx).toBeGreaterThan(-1);

    for (const [source, target] of [
      ['^/sap/bc/adt/(.*)$', '/sap/bc/adt/$1'],
      ['^/sap/public/bc/icf/logoff(.*)$', '/sap/public/bc/icf/logoff$1'],
    ]) {
      const idx = xsapp.routes.findIndex((r) => r.source === source);
      expect(idx, `missing ${source} route in approuter/xs-app.json`).toBeGreaterThan(-1);
      expect(idx).toBeLessThan(catchAllIdx);
      const route = xsapp.routes[idx];
      expect(route.target).toBe(target);
      expect(route.destination).toBe('srv-mcp-abap-api');
      expect(route.authenticationType).toBe('none');
      expect(route.csrfProtection).toBe(false);
    }
  });

  it('keeps /mcp-pat/admin on CAP srv-api ahead of /mcp-pat/{api,search,graph,homepage} (#3531)', () => {
    const adminIdx = xsapp.routes.findIndex((r) => r.source === '^/mcp-pat/admin(.*)$');
    const patPublicIdx = xsapp.routes.findIndex((r) => r.source === '^/mcp-pat/(api|search|graph|homepage)(.*)$');
    expect(adminIdx).toBeGreaterThan(-1);
    expect(patPublicIdx).toBeGreaterThan(adminIdx);
    expect(xsapp.routes[adminIdx].destination).toBe('srv-api');
    expect(xsapp.routes[patPublicIdx].destination).toBe('srv-mcp-public-api');
  });

  it('is anonymous (authenticationType: none)', () => {
    const route = findMcpRoute();
    expect(route.authenticationType).toBe('none');
  });

  it('does not match the reserved /mcp-auth/* namespace', () => {
    const route = findMcpRoute();
    // Simplest guard — source string must not mention 'mcp-auth', and its
    // regex must fail against a sample /mcp-auth path.
    expect(route.source).not.toMatch(/mcp-auth/);
    const rx = new RegExp(route.source);
    expect(rx.test('/mcp-auth/something'), '/mcp/* route must not swallow /mcp-auth/*').toBe(false);
    expect(rx.test('/mcp/search'), '/mcp/* route must accept /mcp/search').toBe(true);
  });

  it('is ordered before the catch-all ^(.*)$ route', () => {
    const mcpIdx = xsapp.routes.findIndex((r) => typeof r.source === 'string' && /^\^\/mcp\//.test(r.source));
    const catchAllIdx = xsapp.routes.findIndex((r) => r.source === '^(.*)$');
    expect(mcpIdx).toBeGreaterThan(-1);
    expect(catchAllIdx).toBeGreaterThan(-1);
    expect(mcpIdx, 'the /mcp/* route must be listed before the catch-all').toBeLessThan(catchAllIdx);
  });

  // The OAuth discovery docs (#1105) are NOT served via xs-app.json static
  // routes anymore — they are generated dynamically at runtime by the
  // wellKnownOAuthHandler middleware in server.js (registered first in
  // insertMiddleware.first, so it intercepts before xs-app routing). This
  // replaced the build-time-substitution approach, which shipped
  // unsubstituted ${…} placeholders. See approuter/lib/well-known-oauth.js
  // and test/unit/well-known-oauth.test.js. Assert the dead static routes are
  // GONE so nobody re-adds a shadowed/stale copy.
  it('does NOT declare static xs-app routes for the OAuth discovery docs', () => {
    const authServer = xsapp.routes.find((r) => r.source === '^/.well-known/oauth-authorization-server$');
    const protRes = xsapp.routes.find((r) => r.source === '^/.well-known/oauth-protected-resource$');
    expect(authServer, 'oauth-authorization-server is served dynamically, not via a static xs-app route').toBeUndefined();
    expect(protRes, 'oauth-protected-resource is served dynamically, not via a static xs-app route').toBeUndefined();
  });

  it('mounts /mcp-pat/* anonymous with csrfProtection false', () => {
    const route = xsapp.routes.find((r) => r.source === '^/mcp-pat/(.*)$');
    expect(route).toBeDefined();
    expect(route.authenticationType).toBe('none');
    expect(route.csrfProtection).toBe(false);
  });

  // T12 (#1105): /mcp-auth/* was flipped to authenticationType: 'none' —
  // PKCE / token-exchange is handled inside srv-mcp itself; the approuter
  // no longer gates the route with XSUAA, and the Tutorial.MCP scope guard
  // was removed so unauthenticated PKCE challenge requests can reach the
  // service. The scope is checked by srv-mcp after the token exchange.
  it('mounts /mcp-auth/* as anonymous (no XSUAA gate, no scope)', () => {
    const route = xsapp.routes.find((r) => r.source === '^/mcp-auth/(.*)$');
    expect(route).toBeDefined();
    expect(route.authenticationType).toBe('none');
    expect(route.csrfProtection).toBe(false);
    expect(route.scope).toBeUndefined();
  });

  it('orders /mcp-auth/* AFTER /mcp-pat/* AFTER /mcp/*', () => {
    const idxAnon = xsapp.routes.findIndex((r) => r.source === '^/mcp/(.*)$');
    const idxPat = xsapp.routes.findIndex((r) => r.source === '^/mcp-pat/(.*)$');
    const idxAuth = xsapp.routes.findIndex((r) => r.source === '^/mcp-auth/(.*)$');
    expect(idxAnon).toBeGreaterThanOrEqual(0);
    expect(idxPat).toBeGreaterThan(idxAnon);
    expect(idxAuth).toBeGreaterThan(idxPat);
  });
});
