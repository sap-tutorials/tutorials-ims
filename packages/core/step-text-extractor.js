import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import * as cheerio from 'cheerio';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
    || process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
  );
}

function getNativeStepTextExtractor() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.extractStepText === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

/**
 * Test-only hook to inspect or override native addon resolution.
 * @param {(() => any) | null} [loader]
 */
export function _setNativeStepTextExtractorLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeStepTextExtractorActiveForTest() {
  return getNativeStepTextExtractor() !== null;
}

export const MAX_CHUNK_CHARS = 8000;

/**
 * Decompress a gzipped HTML buffer and return per-step text records.
 * Handles both Hugo parser formats:
 *   v1 — `<div class="accordion-content" data-step="N">`
 *   v2 — `<section data-step="N">`
 *
 * Returns `[]` for malformed input or HTML without step markers.
 *
 * @param {Buffer} gzBuffer
 * @returns {Array<{stepNumber: number, text: string, charCount: number}>}
 */
export function extractStepText(gzBuffer) {
  const native = getNativeStepTextExtractor();
  if (native) {
    try {
      const res = native.extractStepText(gzBuffer, MAX_CHUNK_CHARS);
      if (Array.isArray(res)) return res;
    } catch {
      // Fall back seamlessly to Cheerio JS path on native failure
    }
  }

  let html;
  try {
    html = gunzipSync(gzBuffer).toString('utf8');
  } catch {
    return [];
  }

  // cheerio.load() never throws on string input — it tolerates malformed markup
  const $ = cheerio.load(html);

  // Match only root-level data-step containers; nested data-step attributes
  // (e.g. validation mount, "Done" button inside the wrapper) must not become
  // independent records. See hugo/layouts/shortcodes/tutorial-step.html.
  const nodes = $('[data-step]').filter((_, el) => $(el).parents('[data-step]').length === 0);
  if (nodes.length === 0) return [];

  const out = [];
  nodes.each((_, el) => {
    const num = Number($(el).attr('data-step'));
    if (!Number.isInteger(num) || num < 1) return;
    const raw = $(el).text();
    const text = truncateAtSentence(normalise(raw), MAX_CHUNK_CHARS);
    if (!text) return;
    out.push({ stepNumber: num, text, charCount: text.length });
  });
  return out;
}

function normalise(s) {
  return s.replace(/\s+/g, ' ').trim();
}

function truncateAtSentence(s, max) {
  if (s.length <= max) return s;
  const slice = s.slice(0, max);
  const lastDot = slice.lastIndexOf('.');
  if (lastDot > max * 0.5) return slice.slice(0, lastDot + 1).trimEnd();
  return slice.trimEnd();
}
