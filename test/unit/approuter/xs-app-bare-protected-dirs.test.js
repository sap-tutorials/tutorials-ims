// Regression tests for bare (no trailing slash) XSUAA-protected static directory
// routes (e.g. /admin-ui, /qa, /prerelease) and the Admin Shell NoAccess screen.
//
// Why this matters:
//   With sap-approuter-rs serving authenticationType:"none" localDir routes in
//   Rust, any directory path missing a trailing slash that fell through to the
//   anonymous catch-all `^(.*)$` was served directly as `<dir>/index.html` with
//   200 OK instead of 301-redirecting to `/<dir>/`. For /admin-ui that both
//   bypassed XSUAA login AND left the browser URL at /admin-ui, causing UI5's
//   relative `./` resource root to 404 on /manifest.json and /Component.js
//   (blank white screen).

import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '../../..');
const xsApp = JSON.parse(readFileSync(path.join(ROOT, 'approuter/xs-app.json'), 'utf8'));

function findFirstMatchingRoute(reqPath) {
  return xsApp.routes.find((r) => new RegExp(r.source).test(reqPath));
}

describe('approuter/xs-app.json — bare XSUAA static directory protection', () => {
  const catchAllIdx = xsApp.routes.findIndex((r) => r.source === '^(.*)$');

  // Every XSUAA-protected `^/<dir>/(.*)$` static directory route must ALSO match
  // bare `/<dir>` and `/<dir>?query` before the anonymous catch-all, with the
  // exact same auth, IdP, scope, and cacheControl policy.
  const protectedSlashDirRoutes = xsApp.routes.filter(
    (r) =>
      r.localDir === 'static' &&
      r.authenticationType === 'xsuaa' &&
      /^\^\/[a-z0-9-]+\/\(\.\*\)\$$/.test(r.source),
  );

  it('discovers all expected XSUAA static directory routes (including /admin-ui, /qa, /prerelease)', () => {
    const prefixes = protectedSlashDirRoutes.map((r) => r.source.match(/^\^(\/[a-z0-9-]+)\//)[1]);
    expect(prefixes).toContain('/admin-ui');
    expect(prefixes).toContain('/qa');
    expect(prefixes).toContain('/prerelease');
    expect(prefixes).toContain('/data-inspector-ui');
    expect(prefixes).toContain('/scanner-ui');
  });

  it('routes every bare /<dir> and /<dir>?query to XSUAA before the anonymous catch-all', () => {
    expect(catchAllIdx).toBeGreaterThan(-1);

    for (const slashRoute of protectedSlashDirRoutes) {
      const dir = slashRoute.source.match(/^\^(\/[a-z0-9-]+)\//)[1];

      for (const sample of [dir, `${dir}?from=bookmark`]) {
        const matched = findFirstMatchingRoute(sample);
        const matchedIdx = xsApp.routes.indexOf(matched);
        expect(matched, `${sample} must match a route`).toBeTruthy();
        expect(matchedIdx, `${sample} must match before anonymous catch-all`).toBeLessThan(catchAllIdx);
        expect(matched.authenticationType, `${sample} must require xsuaa`).toBe('xsuaa');
        expect(matched.identityProvider, `${sample} must keep identityProvider`).toBe(slashRoute.identityProvider);
        expect(matched.dynamicIdentityProvider, `${sample} must keep dynamicIdentityProvider`).toBe(slashRoute.dynamicIdentityProvider);
        expect(matched.scope, `${sample} must keep scope`).toBe(slashRoute.scope);
        expect(matched.cacheControl, `${sample} must keep cacheControl`).toBe(slashRoute.cacheControl);

        // Target rewrite must preserve the bare directory path (no forced trailing slash)
        // so @sap/approuter's serve-static issues a 301 redirect to /<dir>/ after auth.
        const rewritten = sample.replace(new RegExp(matched.source), matched.target);
        expect(rewritten).toBe(sample);
      }

      // Segment boundary: `/<dir>-other` must NOT match the bare route.
      const sibling = findFirstMatchingRoute(`${dir}-other`);
      expect(sibling.source).not.toBe(`^${dir}(\\?.*)?$`);
    }
  });

  it('passes @sap/approuter xs-app.json schema validation', () => {
    const validators = require('../../../approuter/node_modules/@sap/approuter/lib/configuration/validators.js');
    expect(() =>
      validators.validateXsApp(
        { authenticationMethod: xsApp.authenticationMethod, routes: structuredClone(xsApp.routes) },
        undefined,
        fileURLToPath(new URL('../../../approuter/', import.meta.url)),
      ),
    ).not.toThrow();
  });

  it('redirects bare /admin-ui to /admin-ui/ (301) through serve-static after auth, preserving query string', async () => {
    const serveStatic = require('../../../approuter/node_modules/serve-static');
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'admin-ui-bare-'));
    mkdirSync(path.join(tmp, 'admin-ui'));
    writeFileSync(path.join(tmp, 'admin-ui', 'index.html'), '<h1>Admin Console</h1>');

    const handler = serveStatic(tmp, { cacheControl: false, fallthrough: false });
    const server = http.createServer((req, res) => {
      req.originalUrl = req.url;
      // Mirrors @sap/approuter static-resource-handler.js line 55 (`path.sep + url.pathname`)
      const pathname = new URL(req.url, 'http://localhost').pathname;
      req.url = '/' + pathname;
      handler(req, res, (err) => {
        res.statusCode = err?.status || 500;
        res.end(String(err));
      });
    });

    try {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();

      const get = (p) =>
        new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${port}${p}`, (res) => {
            res.resume();
            resolve({ status: res.statusCode, location: res.headers.location });
          }).on('error', reject);
        });

      const bare = await get('/admin-ui');
      expect(bare.status).toBe(301);
      expect(bare.location).toBe('/admin-ui/');

      const withQuery = await get('/admin-ui?foo=bar');
      expect(withQuery.status).toBe(301);
      expect(withQuery.location).toBe('/admin-ui/?foo=bar');
    } finally {
      server.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('admin-shell — friendly NoAccess screen and non-admin access gating', () => {
  const shellCtrl = readFileSync(path.join(ROOT, 'app/admin-shell/webapp/controller/Shell.controller.js'), 'utf8');
  const shellView = readFileSync(path.join(ROOT, 'app/admin-shell/webapp/view/Shell.view.xml'), 'utf8');
  const noAccessView = readFileSync(path.join(ROOT, 'app/admin-shell/webapp/view/NoAccess.view.xml'), 'utf8');
  const noAccessCtrl = readFileSync(path.join(ROOT, 'app/admin-shell/webapp/controller/NoAccess.controller.js'), 'utf8');
  const i18n = readFileSync(path.join(ROOT, 'app/admin-shell/webapp/i18n/i18n.properties'), 'utf8');

  it('hides admin shell chrome, clears nav groups, and guards routes for non-admins', () => {
    expect(shellCtrl).toMatch(/setProperty\(\s*"\/hasAccess"\s*,\s*false\s*\)/);
    expect(shellCtrl).toMatch(/setProperty\(\s*"\/sideExpanded"\s*,\s*false\s*\)/);
    expect(shellCtrl).toMatch(/setProperty\(\s*"\/groups"\s*,\s*\[\]\s*\)/);
    expect(shellCtrl).toMatch(/navTo\(\s*"noAccess"\s*,\s*\{\}\s*,\s*true\s*\)/);
    expect(shellCtrl).toMatch(/_attachNavRoleSync/);
    expect(shellCtrl).toMatch(/this\._sResolvedRole\s*===\s*"anonymous"\s*&&\s*sRouteName\s*!==\s*"noAccess"/);

    expect(shellView).toMatch(/id="sideNav"[^\n]*visible="\{viewModel>\/hasAccess\}"/);
    expect(shellView).toMatch(/id="pageSearchBtn"[\s\S]*?visible="\{viewModel>\/hasAccess\}"/);
    expect(shellView).toMatch(/id="notificationsBtn"[\s\S]*?visible="\{viewModel>\/hasAccess\}"/);
  });

  it('renders a friendly IllustratedMessage error screen with home, sign-out, and request-access actions', () => {
    expect(noAccessView).toContain('<IllustratedMessage');
    expect(noAccessView).toContain('noAccess.heading');
    expect(noAccessView).toContain('noAccess.body');
    expect(noAccessView).toContain('noAccess.backHome');
    expect(noAccessView).toContain('noAccess.signOut');
    expect(noAccessView).toContain('noAccess.requestAccess');
    expect(noAccessView).toContain('noAccess.teamsChannel');

    expect(noAccessCtrl).toMatch(/window\.location\.assign\(\s*"\/"\s*\)/);
    expect(noAccessCtrl).toMatch(/window\.location\.assign\(\s*"\/logout"\s*\)/);

    expect(i18n).toMatch(/^noAccess\.backHome=/m);
    expect(i18n).toMatch(/^noAccess\.signOut=/m);
  });
});
