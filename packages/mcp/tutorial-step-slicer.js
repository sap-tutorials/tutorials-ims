// Shared step-HTML slicer.
// Three consumers:
//   1. DeveloperService.get_tutorial_step (authenticated MCP)
//   2. SearchService.get_tutorial_step (anonymous MCP)
//   3. srv/lib/code-check-step-loader.defaultLoadStepText (Joule checkStepCode)
//   4. srv/lib/chat-context.js server-side fallback
//
// Contract: identical output shape for all callers; slicing is a pure function of
// (slug, activeManifestVersion, HANA BLOB). Cache invalidates on content publish
// via subscription to the existing `content.published` cds event.

import cds from '@sap/cds';
import { gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import * as cheerio from 'cheerio';
import * as metrics from '@tutorials/core/metrics.js';
import { isFlagEnabled } from '@tutorials/core/feature-flags/db-flags.js';
import { parseMarkdownSteps } from '@tutorials/core/tutorial-markdown-steps.js';
import { absolutizeImagePaths } from '@tutorials/core/tutorial-markdown.js';
import { filterVariants } from './option-filter.js';
import { canReadTutorial } from '../../srv/lib/tutorial-authorization.js';
import { collectTroubleshootEntries } from '../../scripts/parsers/blockquote-troubleshoot-collect.js';
// `renderDirectivesAsText` lives in scripts/parsers/directives.ts. Imported
// statically (same as collectTroubleshootEntries above): esbuild inlines it into
// srv/lib/_shared/mcp.bundle.mjs at bundle time, so CF runtime never needs the
// scripts/parsers/ source on disk. A dynamic import('./_shared/parsers.bundle.mjs')
// was tried (#3029 pattern) but that path is relative to packages/mcp/ — where no
// _shared/ dir is ever emitted — so esbuild could not resolve it and the bundle build
// failed. Static import avoids the runtime-path problem entirely.
import { renderDirectivesAsText } from '../../scripts/parsers/directives.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('mcp-slicer');

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
    || process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
  );
}

function getNativeStepSlicer() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.sliceTutorialSteps === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeStepSlicerLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeStepSlicerActiveForTest() {
  return getNativeStepSlicer() !== null;
}

// Step-slice cache, backed by the shared `caching` service (cds-caching plugin,
// issue #1180 — replaces the former hand-rolled lru-cache). TTL 30 min; the
// store owns eviction (no more max-200 ceiling to tune), and in prod a shared
// store gives cross-instance coherence for free.
//
// Cache key: `slice:<slug>::<version>` — version-aware, so a content publish
// that bumps ContentManifest.version orphans old keys automatically. Each entry
// is tagged `slice-slug:<slug>` so `invalidateSlug` is a single deleteByTag.
//
// Value shape: the parsed step map is stored as an ARRAY of [stepNumber, step]
// entries (`stepsEntries`), NOT a live Map — a serializing store (Redis/HANA in
// prod) cannot round-trip a Map. `loadAndParse` rebuilds the Map on read.
const TTL_MS = 30 * 60 * 1000;

function sliceKey(slug, version) {
  return `slice:${slug}::${version}`;
}
// Markdown-slice cache key (#2244). Distinct namespace from the HTML slice so
// the two representations don't collide; shares the per-slug tag below so a
// single `content.published` invalidation clears both.
function mdSliceKey(slug, version) {
  return `slice-md:${slug}::${version}`;
}
function slugTag(slug) {
  return `slice-slug:${slug}`;
}

// Memoized connection to the caching service (same pattern as
// kg-neighborhood-cache.js / mcp-pat-middleware.js, #1177/#1180).
let _cachePromise;
function cache() {
  if (!_cachePromise) _cachePromise = cds.connect.to('caching');
  return _cachePromise;
}

async function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Readable) {
    const chunks = [];
    for await (const chunk of data) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  return Buffer.from(data);
}

function stripHtml(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Parse gzipped tutorial HTML BLOB into a step Map (`stepNumber -> { html, text, title }`).
 * Uses native `@sap-tutorials/cap-native` `sliceTutorialSteps(gzBuf)` directly on the
 * compressed BLOB when available (skipping `gunzipSync` + `cheerio.load`), with seamless
 * fallback to `gunzipSync` + Cheerio.
 */
export function parseHtmlStepsFromGzip(gzBuf, slug = '') {
  const native = getNativeStepSlicer();
  if (native) {
    try {
      const raw = native.sliceTutorialSteps(gzBuf);
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.steps) ? raw.steps : null);
      if (list) {
        const steps = new Map();
        for (const s of list) {
          const stepNumber = Number(s?.stepNumber);
          if (!Number.isFinite(stepNumber)) continue;
          const stepHtml = typeof s.html === 'string' ? s.html : '';
          const text = typeof s.text === 'string' ? s.text : stripHtml(stepHtml);
          const rawTitle = typeof s.title === 'string' ? s.title : (typeof s.stepTitle === 'string' ? s.stepTitle : '');
          steps.set(stepNumber, { html: stepHtml, text, title: rawTitle.trim() });
        }
        return steps;
      }
    } catch {
      // Fall back seamlessly to gunzipSync + Cheerio
    }
  }

  let html;
  try {
    html = gunzipSync(gzBuf).toString('utf8');
  } catch (err) {
    if (slug) LOG.warn(`slicer: gunzip failed for ${slug}`, err.message);
    metrics.counter('mcp.slice[outcome=error]');
    return null;
  }

  const $ = cheerio.load(html);
  const steps = new Map();
  const sections = $('section.step[data-step-number]');
  sections.each((_, el) => {
    const $el = $(el);
    const stepNumber = parseInt($el.attr('data-step-number'), 10);
    if (!Number.isFinite(stepNumber)) return;
    const title = $el.find('h2.step-title').first().text().trim();
    const stepHtml = $.html($el);
    steps.set(stepNumber, { html: stepHtml, text: stripHtml(stepHtml), title });
  });
  return steps;
}

async function getActiveVersion() {
  const { ContentManifest } = cds.entities(NS);
  const [row] = await SELECT.from(ContentManifest)
    .where({ status: 'ACTIVE' })
    .columns('version');
  return row?.version ?? null;
}

async function loadAndParse(slug, user) {
  if (!isFlagEnabled('KG_STEP_SLICER_ENABLED')) return null;
  if (!await canReadTutorial(slug, user)) return null;

  const version = await getActiveVersion();
  if (!version) return null;

  const cacheKey = sliceKey(slug, version);
  // Fail-open on cache read: any caching-service fault → treat as miss and
  // fall through to the DB path rather than erroring.
  let hit;
  try {
    hit = await (await cache()).get(cacheKey);
  } catch (err) {
    LOG.warn(`slicer: cache get failed for ${slug}, treating as miss: ${err.message}`);
    hit = null;
  }
  if (hit) {
    metrics.counter('mcp.slice[outcome=hit]');
    // Rebuild the live Map from the serializable entries array.
    return { steps: new Map(hit.stepsEntries), totalSteps: hit.totalSteps };
  }

  const { ContentFiles } = cds.entities(NS);
  const [meta] = await SELECT.from(ContentFiles)
    .where({ version, slug })
    .columns('slug', 'mimeType');
  if (!meta) return null;

  // BLOB read: raw db.run() on HANA per the LOB-locator gotcha; CDS QL works on SQLite.
  let blobRow;
  try {
    blobRow = await SELECT.one.from(ContentFiles)
      .where({ version, slug })
      .columns('content');
  } catch (err) {
    LOG.warn(`slicer: BLOB fetch failed for ${slug}`, err.message);
    metrics.counter('mcp.slice[outcome=error]');
    return null;
  }

  const buffer = await toBuffer(blobRow.content);
  const steps = parseHtmlStepsFromGzip(buffer, slug);
  if (!steps) return null;

  if (steps.size === 0) {
    LOG.warn(`slicer: no <section class="step"> found for ${slug}; content may be malformed`);
    metrics.counter('mcp.slice[outcome=error]');
    return null;
  }

  const result = { steps, totalSteps: steps.size };
  // Store a serializable snapshot (entries array, not the live Map) tagged for
  // per-slug invalidation. Fail-open: a store fault just means the next read
  // misses and re-parses.
  try {
    await (await cache()).set(
      cacheKey,
      { stepsEntries: [...steps.entries()], totalSteps: steps.size },
      { ttl: TTL_MS, tags: [{ value: slugTag(slug) }] },
    );
  } catch (err) {
    LOG.warn(`slicer: cache set failed for ${slug}, entry not cached: ${err.message}`);
  }
  metrics.counter('mcp.slice[outcome=miss]');
  return result;
}

export async function sliceStep(slug, stepNumber, user) {
  const parsed = await loadAndParse(slug, user);
  if (!parsed) return null;
  const step = parsed.steps.get(stepNumber);
  if (!step) return null;
  return { html: step.html, text: step.text, stepTitle: step.title, totalSteps: parsed.totalSteps };
}

// --- Markdown slice (#2244) -------------------------------------------------
//
// Per-step SOURCE markdown, sliced to the same parser-v2 `###` step numbering
// the HTML slice uses so the two agree on totalSteps/titles. Backs the MCP
// `get_tutorial_step(format='markdown')` path; the HTML slice above is left
// untouched for its non-tool consumers (Joule checkStepCode, chat-context.js).
//
// Sourced from ContentFiles.sourceContent (the captured upstream `.md`),
// normalized like the `/tutorials/<slug>.md` serve path: image-directive
// comments stripped (in the pure parser) and relative image paths absolutized
// via RepoCatalog provenance (#2235) here.

/** RepoCatalog {repo, branch} for a slug. CDS QL is fine — only small string
 *  columns, no BLOB. Fail-open to nulls (image paths stay relative). */
async function getRepoProvenance(slug) {
  try {
    const { RepoCatalog } = cds.entities(NS);
    if (!RepoCatalog) return { repo: null, branch: null };
    const row = await SELECT.one.from(RepoCatalog)
      // MCP handler lowercases via lcSlug before sliceStepMarkdown →
      // loadAndParseMarkdown → getRepoProvenance.
      // slug-canonical: caller-canonicalizes
      .where({ slug })
      .columns('repo', 'branch');
    return { repo: row?.repo ?? null, branch: row?.branch ?? null };
  } catch (err) {
    LOG.warn(`slicer: repo-provenance lookup failed for ${slug}: ${err.message}`);
    return { repo: null, branch: null };
  }
}

async function loadAndParseMarkdown(slug, user) {
  if (!isFlagEnabled('KG_STEP_SLICER_ENABLED')) return null;
  if (!await canReadTutorial(slug, user)) return null;

  const version = await getActiveVersion();
  if (!version) return null;

  const cacheKey = mdSliceKey(slug, version);
  let hit;
  try {
    hit = await (await cache()).get(cacheKey);
  } catch (err) {
    LOG.warn(`slicer: md cache get failed for ${slug}, treating as miss: ${err.message}`);
    hit = null;
  }
  if (hit) {
    metrics.counter('mcp.slice.md[outcome=hit]');
    return { steps: new Map(hit.stepsEntries), totalSteps: hit.totalSteps };
  }

  const { ContentFiles } = cds.entities(NS);
  // Single-column BLOB read (no metadata alongside) — safe via CDS QL on HANA,
  // same pattern as the HTML read above.
  let blobRow;
  try {
    blobRow = await SELECT.one.from(ContentFiles)
      .where({ version, slug })
      .columns('sourceContent');
  } catch (err) {
    LOG.warn(`slicer: md source fetch failed for ${slug}`, err.message);
    metrics.counter('mcp.slice.md[outcome=error]');
    return null;
  }
  if (!blobRow || blobRow.sourceContent == null) return null;

  let markdown;
  try {
    markdown = gunzipSync(await toBuffer(blobRow.sourceContent)).toString('utf8');
  } catch (err) {
    LOG.warn(`slicer: md gunzip failed for ${slug}`, err.message);
    metrics.counter('mcp.slice.md[outcome=error]');
    return null;
  }

  const parsedSteps = parseMarkdownSteps(markdown);
  if (parsedSteps.length === 0) {
    LOG.warn(`slicer: no markdown steps parsed for ${slug}; source may be malformed`);
    metrics.counter('mcp.slice.md[outcome=error]');
    return null;
  }

  const { repo, branch } = await getRepoProvenance(slug);
  const steps = new Map();
  for (const s of parsedSteps) {
    const md = renderDirectivesAsText(absolutizeImagePaths(s.markdown, { slug, repo, branch }));
    const entry = { markdown: md, text: s.text, title: s.title };
    // [tutorial-step-pacing] carried through to handleGetTutorialStep's
    // response (spec "Pacing data in machine consumers").
    if (s.timeMinutes !== undefined) entry.timeMinutes = s.timeMinutes;
    if (s.optional) entry.optional = true;
    // [tutorial-callout-enhancements] Collect troubleshoot entries from source markdown.
    const troubleshootEntries = collectTroubleshootEntries(s.markdown, s.number);
    if (troubleshootEntries.length > 0) entry.troubleshootEntries = troubleshootEntries;
    steps.set(s.number, entry);
  }

  const result = { steps, totalSteps: steps.size };
  try {
    await (await cache()).set(
      cacheKey,
      { stepsEntries: [...steps.entries()], totalSteps: steps.size },
      { ttl: TTL_MS, tags: [{ value: slugTag(slug) }] },
    );
  } catch (err) {
    LOG.warn(`slicer: md cache set failed for ${slug}, entry not cached: ${err.message}`);
  }
  metrics.counter('mcp.slice.md[outcome=miss]');
  return result;
}

/** Per-step source markdown. Shape mirrors sliceStep but carries `markdown`
 *  instead of `html`. Returns null on unknown slug / out-of-range step /
 *  missing source.
 *
 *  @param {string} slug
 *  @param {number} stepNumber
 *  @param {Record<string,string>} [variants]  Optional variant preference map,
 *    e.g. `{ runtime: 'java' }`. When provided, OPTION blocks in the markdown
 *    are filtered so that only the matching variant's content is returned
 *    (unmatched groups fall back to all variants with labelled headers). */
export async function sliceStepMarkdown(slug, stepNumber, variants, user) {
  const parsed = await loadAndParseMarkdown(slug, user);
  if (!parsed) return null;
  const step = parsed.steps.get(stepNumber);
  if (!step) return null;
  let md = step.markdown;
  if (variants && typeof variants === 'object' && Object.keys(variants).length > 0) {
    md = filterVariants(md, variants);
  }
  const result = { markdown: md, text: step.text, stepTitle: step.title, totalSteps: parsed.totalSteps };
  if (step.timeMinutes !== undefined) result.timeMinutes = step.timeMinutes;
  if (step.optional) result.optional = true;
  if (step.troubleshootEntries?.length) result.troubleshootEntries = step.troubleshootEntries;
  return result;
}

export async function sliceAllSteps(slug, user) {
  const parsed = await loadAndParse(slug, user);
  if (!parsed) return null;
  return [...parsed.steps.entries()]
    .sort(([a], [b]) => a - b)
    .map(([stepNumber, { title }]) => ({ stepNumber, title }));
}

/** Invalidate every cached slice (all versions) for one slug via its tag.
 *  Async — a single deleteByTag replaces the former key-prefix walk. Fail-open:
 *  a fault is logged; stale entries then expire via TTL. */
export async function invalidateSlug(slug) {
  try {
    await (await cache()).deleteByTag(slugTag(slug));
  } catch (err) {
    LOG.warn(`slicer: invalidate failed for ${slug}, relying on TTL: ${err.message}`);
  }
}

/** Test seam: reset the memoized connection so a test booting a fresh cds
 *  runtime doesn't reuse a stale service handle. */
export function _resetConnection() {
  _cachePromise = undefined;
}

// Subscribe to content-publish events for automatic invalidation.
cds.on('served', () => {
  cds.on('content.published', ({ slug }) => {
    if (slug) invalidateSlug(slug).catch(() => {});
  });
});

// Re-export filterVariants so consumers can import it from this module or
// from the srv/lib re-export shim without needing to know about option-filter.js.
export { filterVariants };
