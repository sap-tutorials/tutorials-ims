// test/unit/approuter/approuter-rs-config.test.js
// Verifies @sap-tutorials/approuter-rs Phase 2a configuration parity (#3523 PR 2/3):
//   - approuter/approuter-rs.toml delegates every custom server.js middleware prefix
//   - allowed_redirect_origins mirrors approuter/lib/redirect-allowlist.js (#752)
//   - bootstrap_rules mirror approuter/lib/legacy-redirects-loader.js (#639)
//   - /devtoberfest CSP splice and Phase 2a [img_cdn] enabled = false
//   - MTA safe-bypass defaults (.deploy/mta.yaml + mta.yaml = "true", deploy/dev.mtaext = "false")

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_HOSTS } from '../../../approuter/lib/redirect-allowlist.js';
import { MCP_AUTH_PREFIXES } from '../../../approuter/lib/mcp-auth-challenge.js';
import { MCP_MANIFEST_PATH } from '../../../approuter/lib/well-known-mcp-manifest.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const TOML_PATH = path.join(ROOT, 'approuter', 'approuter-rs.toml');
const APPROUTER_PKG_PATH = path.join(ROOT, 'approuter', 'package.json');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractTomlStringArray(toml, key) {
  const re = new RegExp(`${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`);
  const match = toml.match(re);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe('@sap-tutorials/approuter-rs Phase 2a configuration (#3523 PR 2/3)', () => {
  it('approuter/package.json depends on @sap-tutorials/approuter-rs@^0.1.2 and wraps node server.js', () => {
    const pkg = JSON.parse(fs.readFileSync(APPROUTER_PKG_PATH, 'utf8'));
    expect(pkg.dependencies?.['@sap-tutorials/approuter-rs']).toMatch(/^\^0\.1\.[2-9]/);
    expect(pkg.scripts?.start).toBe('sap-approuter-rs --config approuter-rs.toml -- node server.js');
  });

  it('approuter-rs.toml delegates every custom server.js middleware path to Node', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');
    const delegated = extractTomlStringArray(toml, 'delegate_prefixes');

    // Every middleware path in approuter/server.js insertMiddleware.first / beforeRequestHandler
    // not already in sap-xs-router's built-in RESERVED_AUTH_SEGMENTS / RESERVED_AUTH_PREFIXES:
    expect(delegated).toContain('/.well-known/mcp*');
    expect(MCP_MANIFEST_PATH.startsWith('/.well-known/mcp')).toBe(true);
    expect(delegated).toContain('/.well-known/security.txt');
    expect(delegated).toContain('/sitemap_*');
    expect(delegated).toContain('/search');
    expect(delegated).toContain('/mcp-oauth');
    expect(delegated).toContain('/img-cdn');
    for (const mcpPrefix of MCP_AUTH_PREFIXES) {
      expect(delegated).toContain(mcpPrefix);
    }
  });

  it('allowed_redirect_origins mirrors approuter/lib/redirect-allowlist.js ALLOWED_HOSTS', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');
    const origins = extractTomlStringArray(toml, 'allowed_redirect_origins');
    const expectedOrigins = [...ALLOWED_HOSTS].map((h) => `https://${h}`).sort();
    expect([...origins].sort()).toEqual(expectedOrigins);
  });

  it('configures /devtoberfest CSP splice, dynamic redirects + 3 bootstrap rules, and Phase 2a img_cdn disabled', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');

    // CSP splice for /devtoberfest selfie background removal
    expect(toml).toMatch(/\[\[csp_splices\]\]/);
    expect(toml).toMatch(/path_prefix\s*=\s*"\/devtoberfest"/);
    expect(toml).toMatch(/directive\s*=\s*"script-src"/);
    expect(toml).toMatch(/token\s*=\s*"'unsafe-eval'"/);

    // Dynamic redirects + batched hit-counter flushing
    expect(toml).toMatch(/\[redirects\]/);
    expect(toml).toMatch(/source_destination\s*=\s*"srv-api"/);
    expect(toml).toMatch(/fetch_path\s*=\s*"\/homepage\/redirectsActive"/);
    expect(toml).toMatch(/hits_path\s*=\s*"\/homepage\/recordRedirectHits"/);

    // 3 bootstrap rules matching approuter/lib/legacy-redirects-loader.js
    expect(toml).toContain('from_path = "/tutorial-navigator.html"');
    expect(toml).toContain('from_path = "/index.html"');
    expect(toml).toContain('from_path = "/groups.html"');

    // Phase 2a: img_cdn must stay disabled in Rust so Node handles /content/media-access & ?channel=
    expect(toml).toMatch(/\[img_cdn\]\s*\r?\nenabled\s*=\s*false/);
  });

  it('sets safe APPROUTER_RS_BYPASS="true" in .deploy/mta.yaml and mta.yaml, and overrides to "false" in deploy/dev.mtaext', () => {
    const deployMta = readText('.deploy/mta.yaml');
    const rootMta = readText('mta.yaml');
    const devMtaext = readText('deploy/dev.mtaext');

    expect(deployMta).toMatch(/APPROUTER_RS_BYPASS:\s*"true"/);
    expect(rootMta).toMatch(/APPROUTER_RS_BYPASS:\s*"true"/);
    expect(devMtaext).toMatch(/APPROUTER_RS_BYPASS:\s*"false"/);

    // approuter-rs.toml must NOT be ignored in MTA build-parameters
    expect(deployMta).not.toMatch(/ignore:[\s\S]*approuter-rs\.toml/);
    expect(rootMta).not.toMatch(/ignore:[\s\S]*approuter-rs\.toml/);
  });
});
