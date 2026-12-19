// test/unit/cap-edge-rs-config.test.js
// Verifies @sap-tutorials/cap-edge-rs configuration parity (#3523 PR 3/3):
//   - package.json & srv-qa/package.json declare @sap-tutorials/cap-edge-rs@^0.1.2 + start:edge
//   - srv/cap-edge.toml uses prod namespace tables (COM_SAP_DEVELOPERS_IMS_*) + CDS_CACHING_CACHE coherence
//   - srv-qa/cap-edge.toml uses QA namespace tables (COM_SAP_DEVELOPERS_IMS_QA_*) + coherence poller disabled
//   - Both keep /content/pages/ passthrough, lowercase_canonical_redirect=false, ROLE_GATED + INACTIVE guards,
//     passthrough prefixes/suffixes/Accept:text/markdown, and markdown alternate Link header
//   - Pre-V8 [[rate_limits]] ceilings stay strictly above CAP trusted-tier budgets (limit * tierMult.trusted)
//   - MTA descriptors (.deploy/mta.yaml + mta.yaml) default CAP_EDGE_RS_BYPASS="true" and copy cap-edge.toml;
//     deploy/dev.mtaext overrides CAP_EDGE_RS_BYPASS="false" on both tutorials-srv and tutorials-srv-qa
//   - bumpCacheGeneration() fires non-blocking fail-open POST /_edge/invalidate ONLY when CAP_EDGE_RS_BYPASS==='false'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { DEFAULT_CONFIG as RATE_LIMIT_DEFAULTS } from '../../srv/lib/runtime-config/rate-limit-settings.js';
import * as coherence from '../../packages/content/content-cache-coherence.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function loadYaml(rel) {
  return parseYaml(readText(rel));
}

function findModule(doc, name) {
  return (doc?.modules || []).find((m) => m.name === name);
}

function extractTomlStringArray(toml, key) {
  const re = new RegExp(`${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`);
  const m = toml.match(re);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

function extractRateLimits(toml) {
  const blocks = [];
  const re = /\[\[rate_limits\]\]([\s\S]*?)(?=\n\[|$)/g;
  for (const m of toml.matchAll(re)) {
    const obj = {};
    for (const line of m[1].split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const kv = t.match(/^([a-z0-9_]+)\s*=\s*(.+)$/);
      if (!kv) continue;
      const [, k, v] = kv;
      obj[k] = v.startsWith('"') ? v.slice(1, -1) : Number(v);
    }
    blocks.push(obj);
  }
  return blocks;
}

describe('@sap-tutorials/cap-edge-rs configuration (#3523 PR 3/3)', () => {
  it('package.json and srv-qa/package.json declare @sap-tutorials/cap-edge-rs@^0.1.2 and start:edge while keeping start=cds-serve', () => {
    for (const rel of ['package.json', 'srv-qa/package.json']) {
      const pkg = JSON.parse(readText(rel));
      expect(pkg.dependencies?.['@sap-tutorials/cap-edge-rs']).toMatch(/^\^0\.1\.[2-9]/);
      expect(pkg.scripts?.start).toBe('cds-serve');
      expect(pkg.scripts?.['start:edge']).toBe('sap-cap-edge-rs --config cap-edge.toml -- npx cds-serve');
    }
  });

  it('srv/cap-edge.toml targets prod HANA namespace, ROLE_GATED+INACTIVE guards, subroute/Accept passthroughs, and coherence poller', () => {
    const toml = readText('srv/cap-edge.toml');
    const prodSchema = readText('db/schema.cds');
    expect(prodSchema).toContain('namespace com.sap.developers.ims;');

    expect(toml).toContain('path_prefix = "/content/tutorials/"');
    expect(toml).not.toContain('path_prefix = "/content/pages/"');
    expect(toml).toContain('table = "COM_SAP_DEVELOPERS_IMS_CONTENTCURRENT"');
    expect(toml).toContain('fallback_table = "COM_SAP_DEVELOPERS_IMS_CONTENTFILES"');
    expect(toml).toContain('fallback_version_column = "VERSION"');
    expect(toml).toContain('visibility_table = "COM_SAP_DEVELOPERS_IMS_TUTORIALS"');
    expect(toml).toContain('visibility_key_column = "SLUG"');
    expect(toml).toContain('visibility_column = "VISIBILITY"');
    expect(toml).toContain('status_column = "STATUS"');
    expect(toml).toContain('lowercase_canonical_redirect = false');

    expect(extractTomlStringArray(toml, 'bypass_visibility_values')).toContain('ROLE_GATED');
    expect(extractTomlStringArray(toml, 'bypass_status_values')).toContain('INACTIVE');
    expect(extractTomlStringArray(toml, 'passthrough_prefixes')).toEqual(
      expect.arrayContaining(['group-', 'mission-', 'concept-', 'topic-', 'puzzle-', 'channel-', '__']),
    );
    expect(extractTomlStringArray(toml, 'passthrough_suffixes')).toEqual(
      expect.arrayContaining(['.md', '.html', '/provenance', '/skill']),
    );
    expect(extractTomlStringArray(toml, 'passthrough_accept_types')).toContain('text/markdown');
    expect(toml).toContain('Link = "</tutorials/{key}.md>; rel=\\"alternate\\"; type=\\"text/markdown\\""');

    // Coherence poller enabled on prod srv against CDS_CACHING_CACHE
    expect(toml).toMatch(/\[coherence\][\s\S]*enabled\s*=\s*true/);
    expect(toml).toContain('table = "CDS_CACHING_CACHE"');
    expect(toml).toContain(`generation_key = "${coherence.GEN_KEY}"`);
    expect(toml).toContain('invalidate_endpoint = "/_edge/invalidate"');
  });

  it('srv-qa/cap-edge.toml targets QA HANA namespace (com.sap.developers.ims.qa) and disables HANA coherence poller', () => {
    const toml = readText('srv-qa/cap-edge.toml');
    const qaSchema = readText('db-qa/schema.cds');
    expect(qaSchema).toContain('namespace com.sap.developers.ims.qa;');

    expect(toml).toContain('table = "COM_SAP_DEVELOPERS_IMS_QA_CONTENTCURRENT"');
    expect(toml).toContain('fallback_table = "COM_SAP_DEVELOPERS_IMS_QA_CONTENTFILES"');
    expect(toml).toContain('visibility_table = "COM_SAP_DEVELOPERS_IMS_QA_TUTORIALS"');
    expect(toml).toContain('lowercase_canonical_redirect = false');
    expect(toml).toMatch(/\[coherence\][\s\S]*enabled\s*=\s*false/);
    expect(toml).toContain('invalidate_endpoint = "/_edge/invalidate"');
  });

  it('pre-V8 [[rate_limits]] ceilings stay strictly above CAP trusted-tier budgets', () => {
    const toml = readText('srv/cap-edge.toml');
    const rules = extractRateLimits(toml);
    const byPrefix = new Map(rules.map((r) => [r.path_prefix, r]));
    const trustedMult = RATE_LIMIT_DEFAULTS.tierMult.trusted;

    expect(byPrefix.get('/content/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.content * trustedMult);
    expect(byPrefix.get('/build/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.build * trustedMult);
    expect(byPrefix.get('/graph/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.graph * trustedMult);
    expect(byPrefix.get('/search/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.search * trustedMult);
    expect(byPrefix.get('/prompt-optimizer-api/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.promptOptimizer * trustedMult);
    expect(byPrefix.get('/feedback/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.feedback * trustedMult);
    expect(byPrefix.get('/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.default * trustedMult);
  });

  it('MTA descriptors wire start:edge, copy cap-edge.toml, default CAP_EDGE_RS_BYPASS="true", and override to "false" in deploy/dev.mtaext', () => {
    const deployMta = loadYaml('.deploy/mta.yaml');
    const rootMta = loadYaml('mta.yaml');
    const devExt = loadYaml('deploy/dev.mtaext');

    for (const [label, doc] of [['.deploy/mta.yaml', deployMta], ['mta.yaml', rootMta]]) {
      const srv = findModule(doc, 'tutorials-srv');
      const srvQa = findModule(doc, 'tutorials-srv-qa');

      expect(srv?.parameters?.command, `${label} tutorials-srv command`).toBe('npm run start:edge');
      expect(srv?.properties?.CAP_EDGE_RS_BYPASS, `${label} tutorials-srv bypass`).toBe('true');
      expect(srv?.properties?.CAP_EDGE_HANA_SERVICE).toBe('tutorials-hana');
      expect(srv?.properties?.CAP_READINESS_PATH).toBe('/health/ready');
      expect(srv?.['build-parameters']?.commands).toContain('cp ../../srv/cap-edge.toml ./cap-edge.toml');

      expect(srvQa?.parameters?.command, `${label} tutorials-srv-qa command`).toBe('npm run start:edge');
      expect(srvQa?.properties?.CAP_EDGE_RS_BYPASS, `${label} tutorials-srv-qa bypass`).toBe('true');
      expect(srvQa?.properties?.CAP_EDGE_HANA_SERVICE).toBe('tutorials-hana-qa');
      expect(srvQa?.properties?.CAP_READINESS_PATH).toBe('/health/ready');
      expect(srvQa?.['build-parameters']?.commands).toContain('cp ../../srv-qa/cap-edge.toml ./cap-edge.toml');
    }

    expect(findModule(devExt, 'tutorials-srv')?.properties?.CAP_EDGE_RS_BYPASS).toBe('false');
    expect(findModule(devExt, 'tutorials-srv-qa')?.properties?.CAP_EDGE_RS_BYPASS).toBe('false');
  });
});

describe('content-cache-coherence local cap-edge-rs invalidation (#3523 PR 3/3)', () => {
  const origBypass = process.env.CAP_EDGE_RS_BYPASS;
  const origPort = process.env.CAP_EDGE_EXTERNAL_PORT;

  beforeEach(() => {
    coherence._resetForTest();
    delete process.env.CAP_EDGE_RS_BYPASS;
    delete process.env.CAP_EDGE_EXTERNAL_PORT;
  });

  afterEach(() => {
    coherence._resetForTest();
    if (origBypass === undefined) delete process.env.CAP_EDGE_RS_BYPASS;
    else process.env.CAP_EDGE_RS_BYPASS = origBypass;
    if (origPort === undefined) delete process.env.CAP_EDGE_EXTERNAL_PORT;
    else process.env.CAP_EDGE_EXTERNAL_PORT = origPort;
  });

  it('does NOT call /_edge/invalidate when CAP_EDGE_RS_BYPASS is unset or "true"', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    coherence._setCachingForTest({ async get() {}, async set() {} });
    coherence._setEdgeInvalidateFetchForTest(fetchSpy);

    await coherence.bumpCacheGeneration();
    expect(fetchSpy).not.toHaveBeenCalled();

    process.env.CAP_EDGE_RS_BYPASS = 'true';
    await coherence.bumpCacheGeneration();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fires non-blocking POST http://127.0.0.1:<port>/_edge/invalidate when CAP_EDGE_RS_BYPASS==="false" and fails open on error', async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new Error('edge not reachable'));
    coherence._setCachingForTest({ async get() {}, async set() {} });
    coherence._setEdgeInvalidateFetchForTest(fetchSpy);
    process.env.CAP_EDGE_RS_BYPASS = 'false';
    process.env.CAP_EDGE_EXTERNAL_PORT = '9090';

    await expect(coherence.bumpCacheGeneration()).resolves.toMatch(/^\d+-/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:9090/_edge/invalidate',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      }),
    );
  });
});
