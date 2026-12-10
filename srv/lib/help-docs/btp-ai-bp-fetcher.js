// srv/lib/help-docs/btp-ai-bp-fetcher.js
//
// #3388: SAP Business AI Platform Best Practices (btp-ai-bp.docs.sap)
// narrative-docs fetcher (fifth HelpDocs source).
//
// Two-step unauthenticated HTTP flow against the live Docusaurus site:
//   1. GET https://btp-ai-bp.docs.sap/sitemap.xml → <loc> entries under /docs/
//      (skipping /docs/category/* index pages and /docs/glossary).
//   2. GET https://btp-ai-bp.docs.sap/<sourceId> → SSR-rendered Docusaurus HTML
//      containing <h1>, <meta name="description">, breadcrumb hierarchy,
//      <article> overview prose, and <ul class="table-of-contents"> headings.
//
// Sitemap-fetch failure propagates so the orchestrator records
// `perSource['btp-ai-bp'].fetcherRejected = true`; per-page failures are
// logged and skipped so a single broken page never aborts the source.

const SYM = Symbol.for('com.sap.developers.ims.btp-ai-bp-fetcher');
globalThis[SYM] ??= { mockFetcher: null };

export const SITEMAP_URL = 'https://btp-ai-bp.docs.sap/sitemap.xml';
export const SITE_BASE = 'https://btp-ai-bp.docs.sap';
const PER_PAGE_TIMEOUT_MS = 30_000;
const DESCRIPTION_MAX_CHARS = 2000;
const MIN_BODY_CHARS = 200;

export function _setMockFetcher(fn) { globalThis[SYM].mockFetcher = fn; }
export function _resetForTests() { globalThis[SYM].mockFetcher = null; }

/**
 * @typedef {Object} HelpDocRow
 * @property {'btp-ai-bp'} source
 * @property {string} sourceId       — URL path without leading slash, e.g. 'docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents'
 * @property {string} title
 * @property {string} description    — stripped body first 2000 chars
 * @property {string} url            — canonical https://btp-ai-bp.docs.sap/docs/... URL
 * @property {'btp-ai'} product
 * @property {string|null} section   — breadcrumb parent trail (e.g. 'Technical View > Agentic AI') or null
 */

/**
 * Fetch SAP Business AI Platform Best Practices docs via sitemap.xml + per-page HTML.
 *
 * @param {Object} [opts]
 * @param {Set<string>} [opts.seenSourceIds]
 * @param {number} [opts.limit]
 * @returns {Promise<HelpDocRow[]>}
 */
export async function fetchBtpAiBpCorpus({
  seenSourceIds = null,
  limit = null,
} = {}) {
  const sitemapXml = await fetchSitemap();
  const docUrls = extractDocUrlsFromSitemap(sitemapXml);

  const rows = [];
  for (const url of docUrls) {
    if (limit != null && rows.length >= limit) break;

    const sourceId = url.slice(`${SITE_BASE}/`.length).replace(/\/+$/, '');
    if (!sourceId) continue;
    if (seenSourceIds && seenSourceIds.has(sourceId)) continue;

    let html;
    try {
      html = await fetchPageHtml(url);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('btp-ai-bp-fetcher: page fetch failed', {
        sourceId,
        status: err?.status,
        message: err?.message,
      });
      continue;
    }

    const parsed = parseDocHtml(html);
    if (!parsed.title) continue;
    if (parsed.description.length < MIN_BODY_CHARS) continue;

    rows.push({
      source: 'btp-ai-bp',
      sourceId,
      title: parsed.title,
      description: parsed.description.slice(0, DESCRIPTION_MAX_CHARS),
      url: `${SITE_BASE}/${sourceId}`,
      product: 'btp-ai',
      section: parsed.section,
    });
  }
  return rows;
}

export function extractDocUrlsFromSitemap(xml) {
  const text = String(xml || '');
  const urls = [];
  const seen = new Set();
  const locRe = /<loc>\s*(https:\/\/btp-ai-bp\.docs\.sap\/docs\/[^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = locRe.exec(text)) !== null) {
    const clean = m[1].replace(/\/+$/, '');
    if (clean.startsWith(`${SITE_BASE}/docs/category/`)) continue;
    if (clean === `${SITE_BASE}/docs/glossary`) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    urls.push(clean);
  }
  return urls;
}

export function parseDocHtml(html) {
  const raw = String(html || '');

  const h1Match = raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleMatch = raw.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
  const rawTitle = h1Match
    ? stripTagsAndEntities(h1Match[1])
    : ogTitleMatch
      ? decodeEntities(ogTitleMatch[1]).replace(/\s*\|\s*SAP Business AI Platform Best Practices\s*$/i, '').trim()
      : '';

  const breadcrumbs = [...raw.matchAll(/<span[^>]+itemprop=["']name["'][^>]*>([\s\S]*?)<\/span>/gi)]
    .map(m => stripTagsAndEntities(m[1]))
    .filter(Boolean);
  const section = breadcrumbs.length >= 2
    ? breadcrumbs.slice(0, -1).join(' > ').slice(0, 500)
    : null;

  const metaDescMatch = raw.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);
  const metaDesc = metaDescMatch ? decodeEntities(metaDescMatch[1]).trim() : '';

  const articleMatch = raw.match(/<div[^>]+class=["'][^"']*theme-doc-markdown[^"']*["'][^>]*>([\s\S]*?)<\/article>/i)
    || raw.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const articleText = articleMatch ? stripTagsAndEntities(articleMatch[1]) : '';

  const tocMatch = raw.match(/<ul[^>]+class=["'][^"']*table-of-contents[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);
  const tocText = tocMatch ? stripTagsAndEntities(tocMatch[1]) : '';

  const description = [metaDesc, articleText, tocText]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: rawTitle,
    section,
    description,
  };
}

async function fetchSitemap() {
  const mock = globalThis[SYM].mockFetcher;
  if (mock) return mock(SITEMAP_URL);
  const res = await fetch(SITEMAP_URL, {
    headers: { 'Accept': 'application/xml,text/xml,*/*', 'User-Agent': 'sap-tutorials-fetch-help-docs' },
    signal: AbortSignal.timeout(PER_PAGE_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`btp-ai-bp.docs.sap sitemap ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

async function fetchPageHtml(url) {
  const mock = globalThis[SYM].mockFetcher;
  if (mock) return mock(url);
  const res = await fetch(url, {
    headers: { 'Accept': 'text/html', 'User-Agent': 'sap-tutorials-fetch-help-docs' },
    signal: AbortSignal.timeout(PER_PAGE_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`btp-ai-bp.docs.sap page ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x27;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u200b/g, '');
}

function stripTagsAndEntities(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}
