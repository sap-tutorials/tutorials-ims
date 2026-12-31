// srv/lib/rss-parse.js
//
// Shared RSS-parse helper. Extracted from srv/lib/homepage-rss-fetcher.js
// (#639) so it can be reused by the Community Blog Posts fetcher (#1033).
//
// The one behavioural change from the original: this version also extracts
// the item-level and channel-level <language> element, needed by #1033's
// English-only filter. Existing callers can ignore the new field.

import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
    || process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
  );
}

function getNativeRssParser() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.parseRssXml === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeRssParserLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeRssParserActiveForTest() {
  return getNativeRssParser() !== null;
}

/**
 * Parse RSS <item> blocks from an XML string.
 *
 * @param {string} xml            Raw XML string (already fetched)
 * @param {object} [opts]
 * @param {object} [opts.log]     Optional logger — .warn is called on unparseable pubDate
 * @returns {Array<{
 *   title: string,
 *   link: string,
 *   publishedAt: string|null,
 *   description: string|null,
 *   language: string|null,
 * }>}
 */
export function parseRss(xml, { log } = {}) {
  const native = getNativeRssParser();
  if (native) {
    try {
      const raw = native.parseRssXml(xml);
      const rawItems = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : null);
      if (rawItems) {
        if (Array.isArray(raw?.warnings) && log?.warn) {
          for (const w of raw.warnings) log.warn(w);
        }
        let warnedPubDates = false;
        const mapped = [];
        for (const it of rawItems) {
          const title = typeof it?.title === 'string' ? it.title.trim() : '';
          const link = typeof it?.link === 'string' ? it.link.trim() : '';
          if (!title || !link) continue;
          let publishedAt = it.publishedAt ?? null;
          if (!publishedAt && it.pubDate) {
            const parsed = new Date(it.pubDate);
            if (!isNaN(parsed.getTime())) {
              publishedAt = parsed.toISOString();
            } else if (log?.warn) {
              log.warn(`rss-parse: unparseable pubDate "${it.pubDate}"`);
              warnedPubDates = true;
            }
          }
          mapped.push({
            title,
            link,
            publishedAt,
            description: it.description || null,
            author: it.author || null,
            language: it.language ? String(it.language).trim().toLowerCase() : null,
            guid: it.guid || null,
            categories: Array.isArray(it.categories) ? it.categories : [],
          });
        }
        // Native parseRssXml omits raw unparseable <pubDate> strings; emit parity
        // warning logs when an item has publishedAt===null and raw XML carried a
        // non-empty unparseable <pubDate>.
        if (!warnedPubDates && log?.warn && mapped.some((it) => it.publishedAt === null)) {
          const pubDateRe = /<pubDate>([\s\S]*?)<\/pubDate>/gi;
          let dm;
          while ((dm = pubDateRe.exec(xml)) !== null) {
            const rawDate = dm[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
            if (rawDate && isNaN(new Date(rawDate).getTime())) {
              log.warn(`rss-parse: unparseable pubDate "${rawDate}"`);
            }
          }
        }
        return mapped;
      }
    } catch {
      // Fall back seamlessly to JS RSS parser
    }
  }
  // Channel-level <language> — used as fallback when items omit their own.
  // <language> lives directly under <channel>; grab the first occurrence
  // OUTSIDE of any <item> block.
  const channelLangRaw = (() => {
    // Strip <item>...</item> blocks before looking for the channel language,
    // otherwise an item-level language would win.
    const stripped = xml.replace(/<item\b[^>]*>[\s\S]*?<\/item>/gi, '');
    const m = stripped.match(/<language>([\s\S]*?)<\/language>/i);
    return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim().toLowerCase() : null;
  })();

  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const title = (block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]
      ?.replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const link  = (block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]
      ?.replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const date  = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]
      ?.trim();
    const desc  = (block.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]
      ?.replace(/<!\[CDATA\[|\]\]>/g, '').trim();

    // dc:creator is the Dublin-Core author element used by SAP Community's RSS.
    // Standard RSS <author> is an email address (per spec) which SAP Community
    // never populates. We accept both — dc:creator wins when present.
    const authorRaw =
      (block.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/i) || [])[1] ??
      (block.match(/<author>([\s\S]*?)<\/author>/i) || [])[1];
    const author = authorRaw?.replace(/<!\[CDATA\[|\]\]>/g, '').trim() || null;

    const itemLangRaw = (block.match(/<language>([\s\S]*?)<\/language>/i) || [])[1]
      ?.replace(/<!\[CDATA\[|\]\]>/g, '').trim().toLowerCase();
    const language = itemLangRaw || channelLangRaw || null;

    // (#1034) <guid> — stable RSS item identifier when present. Falls back
    // to null; the news cron canonicalizes <link> when guid is missing.
    const guid = (block.match(/<guid\b[^>]*>([\s\S]*?)<\/guid>/i) || [])[1]
      ?.replace(/<!\[CDATA\[|\]\]>/g, '').trim() || null;

    // (#1034) <category> — zero or more tags per item. Empty array when absent.
    const categories = [];
    const catRe = /<category\b[^>]*>([\s\S]*?)<\/category>/gi;
    let catM;
    while ((catM = catRe.exec(block)) !== null) {
      const c = catM[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
      if (c) categories.push(c);
    }

    // Drop incomplete items (title and link are required)
    if (!title || !link) continue;

    let publishedAt = null;
    if (date) {
      const parsed = new Date(date);
      if (!isNaN(parsed.getTime())) {
        publishedAt = parsed.toISOString();
      } else if (log?.warn) {
        log.warn(`rss-parse: unparseable pubDate "${date}"`);
      }
    }

    items.push({
      title,
      link,
      publishedAt,
      description: desc || null,
      author,
      language,
      guid,
      categories,
    });
  }
  return items;
}

/**
 * Browser-shaped User-Agent used when fetching SAP Community feeds.
 *
 * Cloudflare returns HTTP 403 to the default Node fetch UA on the
 * community.sap.com feeds. A common desktop-browser UA (plus the
 * client-hint / Sec-Fetch headers below) passes the challenge. This is a
 * facts-of-life constant, not admin-editable — if the challenge shape ever
 * shifts, bump the constant.
 *
 * History: Chrome/120 passed as of 2026-07-07 but was 403'ing across all
 * three feeds by 2026-07-12 as Cloudflare tightened its bot check. Bumped
 * to Chrome/150 (matching the real desktop-Edge traffic hitting this app)
 * and paired with matching Sec-CH-UA / Sec-Fetch client hints so the
 * request fingerprint is internally consistent — a modern Chrome UA with
 * no client hints is itself a bot tell.
 */
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';

/**
 * Header set to use with safeFetch when hitting SAP Community RSS.
 *
 * Beyond UA + Accept, we send the browser client-hint (`Sec-CH-UA*`) and
 * fetch-metadata (`Sec-Fetch-*`) headers a real Chrome sends on a top-level
 * navigation. Cloudflare's challenge cross-checks these against the UA;
 * a Chrome UA arriving without them reads as an automated client and gets
 * the 403. `Accept-Language: en` also nudges the English feed variant.
 */
export const RSS_FETCH_HEADERS = Object.freeze({
  'User-Agent': BROWSER_UA,
  Accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-CH-UA': '"Not;A=Brand";v="8", "Chromium";v="150", "Google Chrome";v="150"',
  'Sec-CH-UA-Mobile': '?0',
  'Sec-CH-UA-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
});
