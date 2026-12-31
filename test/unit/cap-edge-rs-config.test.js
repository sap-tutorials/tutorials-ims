// test/unit/cap-edge-rs-config.test.js
// Verifies @sap-tutorials/cap-edge-rs configuration parity (#3523 PR 3/3):
//   - package.json & srv-qa/package.json declare @sap-tutorials/cap-edge-rs@^0.1.2 + start:edge
//   - srv/cap-edge.toml table & column names match db/schema.cds, db/_content-shape.cds, and
//     cds-caching's real HANA table (PLUGIN_CDS_CACHING_CACHESTORE) + Keyv key (kg:content-cache-generation)
//   - srv-qa/cap-edge.toml has ZERO [[blob_routes]] so private -Contribution content NEVER
//     bypasses srv-qa/server.js's requireAuthorScope (Tutorial.Author XSUAA gate)
//   - Pre-V8 [[rate_limits]] ceilings stay strictly above CAP trusted-tier budgets and do not
//     constrain CI /content/publish/* under the public /content/tutorials/ bucket
//   - MTA descriptors (.deploy/mta.yaml + mta.yaml) default CAP_EDGE_RS_BYPASS="true" and copy
//     cap-edge.toml; deploy/dev.mtaext overrides CAP_EDGE_RS_BYPASS="false" on both srv and srv-qa
//   - bumpCacheGeneration() fires non-blocking fail-open POST /_edge/invalidate ONLY when
//     CAP_EDGE_RS_BYPASS==='false' (with AbortSignal timeout, handles hanging/missing fetch)
//   - srv/admin-service.js calls bumpCacheGeneration() on Tutorials DELETE and status/visibility UPDATE

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { DEFAULT_CONFIG as RATE_LIMIT_DEFAULTS } from '../../srv/lib/runtime-config/rate-limit-settings.js';
import { DEFAULT_CONFIG as INPUT_VAL_DEFAULTS } from '../../srv/lib/runtime-config/input-validation-settings.js';
import { FULL_MOUNTS } from '../../srv/lib/input-validation/register.js';
import { BASELINE_GQL_MAX_DEPTH, BASELINE_GQL_MAX_COMPLEXITY } from '../../srv/lib/graphql-guard.js';
import { IN_SCOPE_PAGES, mimeTypeForPageKey } from '../../packages/core/page-key-map.js';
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

/**
 * Minimal structured TOML parser covering the flat keys, [table], [table.subtable],
 * and [[array_of_tables]] constructs used in cap-edge.toml.
 */
function parseSimpleToml(raw) {
  const root = {};
  let current = root;
  const parseValue = (val) => {
    const trimmed = val.trim();
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) return JSON.parse(trimmed);
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      return [...trimmed.slice(1, -1).matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
    }
    return trimmed;
  };
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const arrHdr = line.match(/^\[\[([A-Za-z0-9_.-]+)\]\]$/);
    if (arrHdr) {
      const key = arrHdr[1];
      if (!Array.isArray(root[key])) root[key] = [];
      const obj = {};
      root[key].push(obj);
      current = obj;
      continue;
    }
    const tblHdr = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (tblHdr) {
      const parts = tblHdr[1].split('.');
      if (parts.length === 2 && Array.isArray(root[parts[0]]) && root[parts[0]].length > 0) {
        const parent = root[parts[0]][root[parts[0]].length - 1];
        parent[parts[1]] = parent[parts[1]] || {};
        current = parent[parts[1]];
      } else {
        let target = root;
        for (const p of parts) {
          target[p] = target[p] || {};
          target = target[p];
        }
        current = target;
      }
      continue;
    }
    const qkv = line.match(/^"((?:\\.|[^"\\])*)"\s*=\s*(.+)$/);
    if (qkv) {
      current[JSON.parse(`"${qkv[1]}"`)] = parseValue(qkv[2]);
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (kv) current[kv[1]] = parseValue(kv[2]);
  }
  return root;
}

describe('@sap-tutorials/cap-edge-rs configuration (#3523 PR 3/3)', () => {
  it('package.json and srv-qa/package.json declare @sap-tutorials/cap-edge-rs@^0.1.2 and start:edge while keeping start=cds-serve', () => {
    for (const rel of ['package.json', 'srv-qa/package.json']) {
      const pkg = JSON.parse(readText(rel));
      expect(pkg.dependencies?.['@sap-tutorials/cap-edge-rs']).toMatch(/^\^0\.(?:1\.(?:[2-9]|\d{2,})|[2-9]\.\d+)/);
      expect(pkg.scripts?.start).toBe('cds-serve');
      expect(pkg.scripts?.['start:edge']).toContain('sap-cap-edge-rs --config cap-edge.toml -- npx cds-serve');
      expect(pkg.scripts?.['start:edge']).toContain('chmodSync');
    }
  });

  it('srv/cap-edge.toml matches real HANA tables/columns in db/schema.cds, db/_content-shape.cds, and cds-caching', () => {
    const cfg = parseSimpleToml(readText('srv/cap-edge.toml'));
    const prodSchema = readText('db/schema.cds');
    const contentShape = readText('db/_content-shape.cds');
    const rootPkg = JSON.parse(readText('package.json'));

    expect(prodSchema).toContain('namespace com.sap.developers.ims;');
    expect(prodSchema).toMatch(/entity\s+ContentCurrent\b/);
    expect(prodSchema).toMatch(/entity\s+ContentFiles\b/);
    expect(prodSchema).toMatch(/entity\s+Tutorials\b/);
    expect(prodSchema).toMatch(/\bvisibility\s*:/);
    expect(prodSchema).toMatch(/\bstatus\s*:/);
    expect(contentShape).toMatch(/\bkey\s+slug\s*:/);
    expect(contentShape).toMatch(/\bcontent\s*:\s*LargeBinary/);
    expect(contentShape).toMatch(/\bcontentHash\s*:/);
    expect(contentShape).toMatch(/\bmimeType\s*:/);

    expect(cfg.cache_max_bytes).toBe(67108864);
    expect(cfg.cache_ttl_secs).toBe(300);
    expect(cfg.max_concurrent_db_reads).toBe(32);

    // Four BLOB routes: /content/tutorials/, allow-listed /content/pages/, /content/concepts/, and /content/topics/
    expect(cfg.blob_routes).toHaveLength(4);
    const route = cfg.blob_routes[0];
    const pagesRoute = cfg.blob_routes[1];
    const conceptsRoute = cfg.blob_routes[2];
    const topicsRoute = cfg.blob_routes[3];
    expect(pagesRoute.path_prefix).toBe('/content/pages/');
    expect(pagesRoute.passthrough_on_miss).toBe(true);
    expect(pagesRoute.stored_gzip).toBe(true);
    expect(conceptsRoute.path_prefix).toBe('/content/concepts/');
    expect(conceptsRoute.key_prefix).toBe('concept-');
    expect(conceptsRoute.passthrough_suffixes).toContain('.html');
    expect(conceptsRoute.passthrough_on_miss).toBe(true);
    expect(topicsRoute.path_prefix).toBe('/content/topics/');
    expect(topicsRoute.key_prefix).toBe('topic-');
    expect(topicsRoute.passthrough_suffixes).toContain('.html');
    expect(topicsRoute.passthrough_on_miss).toBe(true);

    // Off-heap [[proxy_cache]] rules: public read-only routes only; /api/alerts MUST be exact=true
    // so authenticated /api/alerts/me never matches, and /build/catalog MUST NOT be cached because
    // buildCatalogHandler varies on x-api-key (ROLE_GATED tutorials).
    expect(cfg.proxy_cache_max_bytes).toBe(67108864);
    const pcByPrefix = new Map((cfg.proxy_cache || []).map((r) => [r.path_prefix, r]));
    expect(pcByPrefix.get('/content/nav')?.exact).toBe(true);
    expect(pcByPrefix.get('/api/ChatConfig')?.exact).toBe(true);
    expect(pcByPrefix.get('/api/alerts')?.exact).toBe(true);
    expect(pcByPrefix.has('/api/alerts/me')).toBe(false);
    expect(pcByPrefix.has('/build/catalog')).toBe(false);
    expect(pcByPrefix.get('/.well-known/tutorial-provenance/jwks.json')?.exact).toBe(true);
    expect(pcByPrefix.get('/build/tags')?.exact).toBe(true);
    expect(pcByPrefix.get('/build/tag-labels')?.exact).toBe(true);
    expect(pcByPrefix.get('/build/channels')?.exact).toBe(true);
    expect(pcByPrefix.get('/build/topics-tree')?.exact).toBe(true);
    expect(pcByPrefix.get('/build/homepage-shelves')?.exact).toBe(true);
    expect(pcByPrefix.get('/graphql/schema.graphql')?.exact).toBe(true);
    expect(pcByPrefix.get('/graph/explore-data')?.exact).toBe(true);
    expect(pcByPrefix.get('/content/image-source')?.exact).toBe(true);
    expect(pcByPrefix.get('/content/image-source')?.compress).toBe(false);

    // /content/pages/ mime_map covers every non-HTML SEO/LLM feed matching mimeTypeForPageKey()
    for (const page of IN_SCOPE_PAGES.filter((p) => p.mimeType !== 'text/html')) {
      expect(pagesRoute.key_map?.[page.route]).toBe(page.key);
      expect(pagesRoute.mime_map?.[page.key]).toBe(`${mimeTypeForPageKey(page.key)}; charset=utf-8`);
    }

    // [json_waf] and [graphql_guard] pre-V8 ceilings match input-validation & graphql-guard defaults
    expect(cfg.json_waf?.enabled).toBe(true);
    expect(cfg.json_waf?.path_prefixes).toEqual(FULL_MOUNTS.map((m) => m.prefix));
    expect(cfg.json_waf?.max_body_bytes).toBe(INPUT_VAL_DEFAULTS.maxBodyBytes);
    expect(cfg.json_waf?.max_depth).toBe(INPUT_VAL_DEFAULTS.maxJsonDepth);
    expect(cfg.json_waf?.max_keys).toBe(INPUT_VAL_DEFAULTS.maxJsonKeys);
    expect(cfg.json_waf?.max_array_len).toBe(INPUT_VAL_DEFAULTS.maxArrayLen);

    expect(cfg.graphql_guard?.enabled).toBe(true);
    expect(cfg.graphql_guard?.public_paths).toEqual(['/graphql/public']);
    expect(cfg.graphql_guard?.auth_paths).toEqual(['/graphql']);
    expect(cfg.graphql_guard?.max_depth).toBe(BASELINE_GQL_MAX_DEPTH);
    expect(cfg.graphql_guard?.max_complexity).toBe(BASELINE_GQL_MAX_COMPLEXITY);
    expect(cfg.graphql_guard?.block_introspection_on_public).toBe(false);
    expect(route.path_prefix).toBe('/content/tutorials/');
    expect(route.table).toBe('COM_SAP_DEVELOPERS_IMS_CONTENTCURRENT');
    expect(route.fallback_table).toBe('COM_SAP_DEVELOPERS_IMS_CONTENTFILES');
    expect(route.fallback_version_column).toBe('VERSION');
    expect(route.key_column).toBe('SLUG');
    expect(route.blob_column).toBe('CONTENT');
    expect(route.hash_column).toBe('CONTENTHASH');
    expect(route.mime_column).toBe('MIMETYPE');
    expect(route.stored_gzip).toBe(true);
    expect(route.lowercase_canonical_redirect).toBe(false);
    expect(route.visibility_table).toBe('COM_SAP_DEVELOPERS_IMS_TUTORIALS');
    expect(route.visibility_key_column).toBe('SLUG');
    expect(route.visibility_column).toBe('VISIBILITY');
    expect(route.bypass_visibility_values).toContain('ROLE_GATED');
    expect(route.status_column).toBe('STATUS');
    expect(route.bypass_status_values).toContain('INACTIVE');
    expect(route.passthrough_prefixes).toEqual(
      expect.arrayContaining(['group-', 'mission-', 'concept-', 'topic-', 'puzzle-', 'channel-', '__']),
    );
    expect(route.passthrough_suffixes).toEqual(
      expect.arrayContaining(['.md', '.html', '/provenance', '/skill']),
    );
    expect(route.passthrough_accept_types).toContain('text/markdown');
    expect(route.response_headers?.Link).toBe('</tutorials/{key}.md>; rel="alternate"; type="text/markdown"');

    // Coherence poller targets real cds-caching table plugin.cds_caching.CacheStore
    // and Keyv's namespaced key `<caching.namespace>:<GEN_KEY>`
    const cachingNs = rootPkg.cds?.requires?.caching?.namespace;
    expect(cachingNs).toBe('kg');
    expect(cfg.coherence).toEqual({
      enabled: true,
      table: 'PLUGIN_CDS_CACHING_CACHESTORE',
      key_column: 'ID',
      value_column: 'VALUE',
      generation_key: `${cachingNs}:${coherence.GEN_KEY}`,
      poll_interval_secs: 5,
      invalidate_endpoint: '/_edge/invalidate',
    });
  });

  it('srv-qa/cap-edge.toml defines ZERO [[blob_routes]] so private QA content never bypasses requireAuthorScope', () => {
    const qaServer = readText('srv-qa/server.js');
    expect(qaServer).toContain("app.get('/content/tutorials/*slug', requireAuthorScope, serveHandler)");

    const qaCfg = parseSimpleToml(readText('srv-qa/cap-edge.toml'));
    expect(qaCfg.blob_routes ?? []).toEqual([]);
    expect(qaCfg.proxy_cache ?? []).toEqual([]);
    expect(qaCfg.coherence?.enabled).toBe(false);
    expect(qaCfg.coherence?.invalidate_endpoint).toBe('/_edge/invalidate');
    expect(Array.isArray(qaCfg.rate_limits) && qaCfg.rate_limits.length).toBeGreaterThan(0);
  });

  it('pre-V8 [[rate_limits]] ceilings stay strictly above CAP trusted-tier budgets and keep /content/publish/ out of the tutorial bucket', () => {
    const cfg = parseSimpleToml(readText('srv/cap-edge.toml'));
    const byPrefix = new Map((cfg.rate_limits || []).map((r) => [r.path_prefix, r]));
    const trustedMult = RATE_LIMIT_DEFAULTS.tierMult.trusted;

    // Must not use broad /content/ prefix that would capture CI /content/publish/*
    expect(byPrefix.has('/content/')).toBe(false);
    expect(byPrefix.get('/content/tutorials/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.content * trustedMult);
    expect(byPrefix.get('/content/pages/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.page * trustedMult);
    expect(byPrefix.get('/build/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.build * trustedMult);
    expect(byPrefix.get('/graph/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.graph * trustedMult);
    expect(byPrefix.get('/search/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.search * trustedMult);
    expect(byPrefix.get('/prompt-optimizer-api/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.promptOptimizer * trustedMult);
    expect(byPrefix.get('/feedback/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.feedback * trustedMult);
    expect(byPrefix.get('/')?.requests_per_minute).toBeGreaterThan(RATE_LIMIT_DEFAULTS.limits.default * trustedMult);
  });

  it('MTA descriptors wire start:edge, copy cap-edge.toml, disable Redis 6 Cluster RL, default CAP_EDGE_RS_BYPASS="true", and override bypass to "false" in deploy/dev.mtaext', () => {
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
      expect(srv?.properties?.CAP_EDGE_DISABLE_REDIS_RATE_LIMIT).toBe('true');
      expect(srv?.['build-parameters']?.commands).toContain('cp ../../srv/cap-edge.toml ./cap-edge.toml');
      expect(srv?.['build-parameters']?.commands).toContain('npm install --omit=dev --os=linux --cpu=x64 --libc=glibc');

      expect(srvQa?.parameters?.command, `${label} tutorials-srv-qa command`).toBe('npm run start:edge');
      expect(srvQa?.properties?.CAP_EDGE_RS_BYPASS, `${label} tutorials-srv-qa bypass`).toBe('true');
      expect(srvQa?.properties?.CAP_EDGE_HANA_SERVICE).toBe('tutorials-hana-qa');
      expect(srvQa?.properties?.CAP_READINESS_PATH).toBe('/health/ready');
      expect(srvQa?.properties?.CAP_EDGE_DISABLE_REDIS_RATE_LIMIT).toBe('true');
      expect(srvQa?.['build-parameters']?.commands).toContain('cp ../../srv-qa/cap-edge.toml ./cap-edge.toml');
    }

    expect(findModule(devExt, 'tutorials-srv')?.properties?.CAP_EDGE_RS_BYPASS).toBe('false');
    expect(findModule(devExt, 'tutorials-srv-qa')?.properties?.CAP_EDGE_RS_BYPASS).toBe('false');
    // DEV soak enables distributed Redis 6 Cluster Mode rate limiting (#3533, cap-edge-rs >= 0.1.3)
    expect(findModule(devExt, 'tutorials-srv')?.properties?.CAP_EDGE_DISABLE_REDIS_RATE_LIMIT).toBe('false');
    expect(findModule(devExt, 'tutorials-srv-qa')?.properties?.CAP_EDGE_DISABLE_REDIS_RATE_LIMIT).toBe('false');
  });

  it('srv/admin-service.js invalidates content/edge caches on Tutorials soft-delete and status/visibility updates', () => {
    const adminSrc = readText('srv/admin-service.js');
    expect(adminSrc).toMatch(/import\s+\{[^}]*bumpCacheGeneration[^}]*\}\s+from\s+'\.\/lib\/content-cache-coherence\.js'/);
    expect(adminSrc).toMatch(/this\.on\('DELETE',\s*'Tutorials'[\s\S]*?bumpCacheGeneration\(\)/);
    expect(adminSrc).toMatch(/this\.after\('UPDATE',\s*'Tutorials'[\s\S]*?'visibility'[\s\S]*?bumpCacheGeneration\(\)/);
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

  it('fires non-blocking POST with AbortSignal when CAP_EDGE_RS_BYPASS==="false" and never blocks on a hanging fetch', async () => {
    const neverSettlingFetch = vi.fn(() => new Promise(() => {}));
    coherence._setCachingForTest({ async get() {}, async set() {} });
    coherence._setEdgeInvalidateFetchForTest(neverSettlingFetch);
    process.env.CAP_EDGE_RS_BYPASS = 'false';
    process.env.CAP_EDGE_EXTERNAL_PORT = '9090';

    const token = await coherence.bumpCacheGeneration();
    expect(token).toMatch(/^\d+-/);
    expect(neverSettlingFetch).toHaveBeenCalledTimes(1);
    const [url, init] = neverSettlingFetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:9090/_edge/invalidate');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ all: true }));
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('fails open when local invalidate rejects or throws synchronously', async () => {
    coherence._setCachingForTest({ async get() {}, async set() {} });
    process.env.CAP_EDGE_RS_BYPASS = 'false';

    coherence._setEdgeInvalidateFetchForTest(vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await expect(coherence.bumpCacheGeneration()).resolves.toMatch(/^\d+-/);

    coherence._setEdgeInvalidateFetchForTest(vi.fn(() => { throw new Error('sync boom'); }));
    await expect(coherence.bumpCacheGeneration()).resolves.toMatch(/^\d+-/);
  });
});
