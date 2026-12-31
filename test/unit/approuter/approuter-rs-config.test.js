// test/unit/approuter/approuter-rs-config.test.js
// Verifies @sap-tutorials/approuter-rs Phase 2a configuration parity (#3523 PR 2/3):
//   - approuter/approuter-rs.toml delegates every custom server.js middleware prefix
//   - allowed_redirect_origins mirrors approuter/lib/redirect-allowlist.js (#752)
//   - bootstrap_rules and polling/flush intervals mirror legacy-redirects-loader.js & hit-counter.js (#639)
//   - /devtoberfest CSP splice and Phase 2a [img_cdn] enabled = false
//   - MTA descriptors parsed with js-yaml: safe-bypass defaults + approuter-rs.toml not ignored
//   - Local dev start:approuter keeps APPROUTER_RS_BYPASS=true for local server.js mode

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { ALLOWED_HOSTS } from '../../../approuter/lib/redirect-allowlist.js';
import { MCP_AUTH_PREFIXES } from '../../../approuter/lib/mcp-auth-challenge.js';
import { MCP_MANIFEST_PATH } from '../../../approuter/lib/well-known-mcp-manifest.js';
import { SECURITY_TXT, SECURITY_TXT_PATH } from '../../../approuter/lib/security-txt.js';
import { NAVIGATOR_PATH } from '../../../approuter/lib/search-redirect.js';
import { CANONICAL_SITEMAP } from '../../../approuter/lib/sitemap-index-redirect.js';
import { BASE as MCP_OAUTH_BASE } from '../../../approuter/lib/mcp-consent.js';
import {
  ABAP_ADT_REENTRANCE_PATH,
  ABAP_ADT_VIRTUALHOST_PATH,
  MAX_BODY_BYTES as ABAP_ADT_MAX_BODY_BYTES,
} from '../../../approuter/lib/abap-adt-proxy.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const TOML_PATH = path.join(ROOT, 'approuter', 'approuter-rs.toml');
const APPROUTER_PKG_PATH = path.join(ROOT, 'approuter', 'package.json');
const ROOT_PKG_PATH = path.join(ROOT, 'package.json');

function loadYaml(relPath) {
  return parseYaml(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function findApprouterModule(doc) {
  return (doc?.modules || []).find((m) => m.name === 'tutorials-approuter');
}

function extractTomlStringArray(toml, key) {
  const re = new RegExp(`${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`);
  const match = toml.match(re);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function extractTomlSection(toml, header) {
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\[${escaped}\\]\\r?\\n([\\s\\S]*?)(?=\\r?\\n\\[|(?![\\s\\S]))`, 'm');
  const match = toml.match(re);
  if (!match) return null;
  const obj = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const kv = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const [, k, raw] = kv;
    if (raw.startsWith('"') && raw.endsWith('"')) obj[k] = JSON.parse(raw);
    else if (raw === 'true' || raw === 'false') obj[k] = raw === 'true';
    else if (/^\d+$/.test(raw)) obj[k] = Number(raw);
    else if (raw.startsWith('[') && raw.endsWith(']')) {
      obj[k] = [...raw.slice(1, -1).matchAll(/"((?:\\.|[^"\\])*)"/g)].map((x) => JSON.parse(`"${x[1]}"`));
    } else obj[k] = raw;
  }
  return obj;
}

function extractTomlTableBlocks(toml, header) {
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\[\\[${escaped}\\]\\]\\r?\\n([\\s\\S]*?)(?=\\r?\\n\\[|(?![\\s\\S]))`, 'gm');
  const blocks = [];
  for (const m of toml.matchAll(re)) {
    const obj = {};
    for (const line of m[1].split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const kv = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
      if (!kv) continue;
      const [, k, raw] = kv;
      if (raw.startsWith('"') && raw.endsWith('"')) obj[k] = JSON.parse(raw);
      else if (raw === 'true' || raw === 'false') obj[k] = raw === 'true';
      else if (/^\d+$/.test(raw)) obj[k] = Number(raw);
      else if (raw.startsWith('[') && raw.endsWith(']')) {
        obj[k] = [...raw.slice(1, -1).matchAll(/"((?:\\.|[^"\\])*)"/g)].map((x) => JSON.parse(`"${x[1]}"`));
      } else obj[k] = raw;
    }
    blocks.push(obj);
  }
  return blocks;
}

describe('@sap-tutorials/approuter-rs Phase 2a configuration (#3523 PR 2/3)', () => {
  it('approuter/package.json depends on @sap-tutorials/approuter-rs@^0.1.2 and keeps start:node + local bypass', () => {
    const pkg = JSON.parse(fs.readFileSync(APPROUTER_PKG_PATH, 'utf8'));
    expect(pkg.dependencies?.['@sap-tutorials/approuter-rs']).toMatch(/^\^0\.1\.[2-9]/);
    expect(pkg.scripts?.start).toBe('sap-approuter-rs --config approuter-rs.toml -- node server.js');
    expect(pkg.scripts?.['start:node']).toBe('node server.js');

    const rootPkg = JSON.parse(fs.readFileSync(ROOT_PKG_PATH, 'utf8'));
    expect(rootPkg.scripts?.['start:approuter']).toContain('APPROUTER_RS_BYPASS=true');
  });

  it('approuter-rs.toml delegates auth-sensitive custom server.js middleware paths to Node and serves stateless/ADT routes natively in Rust', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');
    const delegated = extractTomlStringArray(toml, 'delegate_prefixes');

    // Auth-sensitive & MCP/private-media custom handlers remain delegated to Node:
    expect(delegated).toContain('/.well-known/mcp*');
    expect(MCP_MANIFEST_PATH.startsWith('/.well-known/mcp')).toBe(true);
    expect(delegated).toContain(MCP_OAUTH_BASE);
    // Phase 2b (#3533): public /img-cdn runs in Rust sap-img-cdn with /content/media-access auth;
    // private-channel media routes always remain delegated to Node for XSUAA role checks.
    expect(delegated).toContain('/media-qa');
    expect(delegated).toContain('/media-prerelease');
    expect(delegated).not.toContain('/img-cdn');
    for (const mcpPrefix of MCP_AUTH_PREFIXES) {
      expect(delegated).toContain(mcpPrefix);
    }
    // Session reentrance MUST stay delegated to Node; general ADT & stateless routes run in Rust.
    expect(delegated).toContain(ABAP_ADT_REENTRANCE_PATH);
    expect(delegated).not.toContain('/sap/bc/adt');
    expect(delegated).not.toContain('/sap/public/bc/icf/logoff');
    expect(delegated).not.toContain(ABAP_ADT_VIRTUALHOST_PATH);
    expect(delegated).not.toContain(SECURITY_TXT_PATH);
    expect(delegated).not.toContain('/sitemap_*');
    expect(delegated).not.toContain('/search');
  });

  it('configures [[passthrough_proxies]] for SAP ADT matching approuter/lib/abap-adt-proxy.js', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');
    const proxies = extractTomlTableBlocks(toml, 'passthrough_proxies');
    expect(proxies).toHaveLength(1);
    expect(proxies[0]).toEqual({
      path_prefixes: ['/sap/bc/adt', '/sap/public/bc/icf/logoff'],
      exclude_paths: [ABAP_ADT_REENTRANCE_PATH],
      destination: 'srv-mcp-abap-api',
      preserve_set_cookie: true,
      strip_header_prefixes: ['x-abap-user-', 'x-abap-auth-'],
      max_body_bytes: ABAP_ADT_MAX_BODY_BYTES,
      timeout_secs: 30,
      hmac_secret_env: 'ABAP_WORKSPACE_HMAC_SECRET',
      virtualhost_path: ABAP_ADT_VIRTUALHOST_PATH,
    });
  });

  it('configures [stateless_routes] matching search-redirect.js, sitemap-index-redirect.js, and security-txt.js', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');

    expect(extractTomlSection(toml, 'stateless_routes.search_redirect')).toEqual({
      enabled: true,
      path: '/search',
      target: NAVIGATOR_PATH,
      status_code: 301,
    });

    expect(extractTomlSection(toml, 'stateless_routes.sitemap_index_redirect')).toEqual({
      enabled: true,
      prefix: '/sitemap_',
      target: CANONICAL_SITEMAP,
      status_code: 301,
    });

    expect(extractTomlSection(toml, 'stateless_routes.security_txt')).toEqual({
      enabled: true,
      path: SECURITY_TXT_PATH,
      body: SECURITY_TXT,
      cache_control: 'public, max-age=3600',
    });
  });

  it('allowed_redirect_origins mirrors approuter/lib/redirect-allowlist.js ALLOWED_HOSTS', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');
    const origins = extractTomlStringArray(toml, 'allowed_redirect_origins');
    const expectedOrigins = [...ALLOWED_HOSTS].map((h) => `https://${h}`).sort();
    expect([...origins].sort()).toEqual(expectedOrigins);
  });

  it('configures /devtoberfest CSP splice, dynamic redirects + exact 3 bootstrap rules, and Phase 2a img_cdn disabled', () => {
    const toml = fs.readFileSync(TOML_PATH, 'utf8');

    // CSP splice for /devtoberfest selfie background removal
    const splices = extractTomlTableBlocks(toml, 'csp_splices');
    expect(splices).toEqual([
      { path_prefix: '/devtoberfest', directive: 'script-src', token: "'unsafe-eval'" },
    ]);

    // Dynamic redirects + batched hit-counter flushing intervals match loader (3600s, 5s) & hit-counter (60s)
    expect(toml).toMatch(/\[redirects\]/);
    expect(toml).toMatch(/source_destination\s*=\s*"srv-api"/);
    expect(toml).toMatch(/fetch_path\s*=\s*"\/homepage\/redirectsActive"/);
    expect(toml).toMatch(/hits_path\s*=\s*"\/homepage\/recordRedirectHits"/);
    expect(toml).toMatch(/refresh_interval_secs\s*=\s*3600\b/);
    expect(toml).toMatch(/hits_flush_interval_secs\s*=\s*60\b/);
    expect(toml).toMatch(/timeout_secs\s*=\s*5\b/);

    // Exact 3 bootstrap rules matching approuter/lib/legacy-redirects-loader.js BOOTSTRAP_MAP
    const bootstrapRules = extractTomlTableBlocks(toml, 'redirects.bootstrap_rules');
    expect(bootstrapRules).toEqual([
      { id: 'b1', from_path: '/tutorial-navigator.html', to_path: '/tutorial-navigator/', status_code: 301, is_regex: false },
      { id: 'b2', from_path: '/index.html', to_path: '/', status_code: 301, is_regex: false },
      { id: 'b3', from_path: '/groups.html', to_path: '/missions/', status_code: 301, is_regex: false },
    ]);

    // Phase 2b (#3533): native Rust img_cdn enabled with pre-cache /content/media-access auth
    expect(toml).toMatch(/\[img_cdn\]\s*\r?\nenabled\s*=\s*true/);
    expect(toml).toMatch(/authorize_destination\s*=\s*"srv-api"/);
    expect(toml).toMatch(/authorize_path\s*=\s*"\/content\/media-access"/);
  });

  it('sets safe APPROUTER_RS_BYPASS="true" in .deploy/mta.yaml and mta.yaml, overrides to "false" in deploy/dev.mtaext, and does not ignore approuter-rs.toml', () => {
    const deployMta = findApprouterModule(loadYaml('.deploy/mta.yaml'));
    const rootMta = findApprouterModule(loadYaml('mta.yaml'));
    const devMtaext = findApprouterModule(loadYaml('deploy/dev.mtaext'));

    expect(deployMta?.properties?.APPROUTER_RS_BYPASS).toBe('true');
    expect(rootMta?.properties?.APPROUTER_RS_BYPASS).toBe('true');
    expect(devMtaext?.properties?.APPROUTER_RS_BYPASS).toBe('false');

    // Verify approuter-rs.toml is not excluded by build-parameters.ignore in either MTA descriptor
    for (const mod of [deployMta, rootMta]) {
      const ignores = mod?.['build-parameters']?.ignore || [];
      expect(Array.isArray(ignores)).toBe(true);
      for (const pattern of ignores) {
        expect(pattern).not.toMatch(/approuter-rs\.toml|\*\.toml/i);
      }
    }
  });
});
