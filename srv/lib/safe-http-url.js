// srv/lib/safe-http-url.js
//
// Shared HTTP(S) URL validator for Community Channels (#3613).
// Rejects non-HTTP(S) schemes (javascript:, data:, vbscript:, file:, etc.),
// protocol-relative URLs (//host), ASCII control characters, backslashes,
// missing hostnames, URLs over 2048 chars, and embedded credentials.

const MAX_URL_LENGTH = 2048;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BACKSLASH_RE = /[\u0000-\u001f\u007f\\]/;

/**
 * Parse and validate an absolute http(s) URL string.
 * Returns the trimmed URL string when valid, or null otherwise.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function parseSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return null;
  if (CONTROL_OR_BACKSLASH_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return trimmed;
}

/**
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isSafeHttpUrl(raw) {
  return parseSafeHttpUrl(raw) !== null;
}

/**
 * Validate channel URL fields (`url`, optional `feedUrl`, optional `relatedUrls`
 * as array or JSON-encoded array).
 *
 * @param {Record<string, unknown> | null | undefined} fields
 * @param {{ requireUrl?: boolean }} [opts]
 * @returns {{ ok: true, normalized: Record<string, unknown> } | { ok: false, field: string, message: string }}
 */
export function validateChannelUrls(fields, { requireUrl = false } = {}) {
  const src = fields && typeof fields === 'object' ? fields : {};
  const normalized = {};
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(src, k);

  if (requireUrl || hasOwn('url')) {
    const safeUrl = parseSafeHttpUrl(src.url);
    if (!safeUrl) {
      return {
        ok: false,
        field: 'url',
        message: 'Channel url must be a valid http(s) URL without credentials or control characters.',
      };
    }
    normalized.url = safeUrl;
  }

  if (hasOwn('feedUrl')) {
    if (src.feedUrl === null || src.feedUrl === undefined || src.feedUrl === '') {
      normalized.feedUrl = null;
    } else {
      const safeFeed = parseSafeHttpUrl(src.feedUrl);
      if (!safeFeed) {
        return {
          ok: false,
          field: 'feedUrl',
          message: 'Channel feedUrl must be a valid http(s) URL without credentials or control characters.',
        };
      }
      normalized.feedUrl = safeFeed;
    }
  }

  if (hasOwn('relatedUrls') && src.relatedUrls !== null && src.relatedUrls !== undefined) {
    let list;
    if (typeof src.relatedUrls === 'string') {
      if (src.relatedUrls === '') {
        list = [];
      } else {
        try {
          list = JSON.parse(src.relatedUrls);
        } catch {
          return {
            ok: false,
            field: 'relatedUrls',
            message: 'Channel relatedUrls must be an array of valid http(s) URLs.',
          };
        }
      }
    } else {
      list = src.relatedUrls;
    }

    if (!Array.isArray(list)) {
      return {
        ok: false,
        field: 'relatedUrls',
        message: 'Channel relatedUrls must be an array of valid http(s) URLs.',
      };
    }

    const cleanList = [];
    for (const entry of list) {
      const safeRelated = parseSafeHttpUrl(entry);
      if (!safeRelated) {
        return {
          ok: false,
          field: 'relatedUrls',
          message: 'Every entry in relatedUrls must be a valid http(s) URL without credentials or control characters.',
        };
      }
      cleanList.push(safeRelated);
    }
    normalized.relatedUrls = cleanList;
  }

  return { ok: true, normalized };
}
