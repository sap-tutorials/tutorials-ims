// test/load/lib/hmac.js
// Pure HMAC canonical-string and header builder matching
// srv/lib/rate-limit/agent-identity.js (trusted rate-limit tier).
//
// Kept free of `node:` imports and ES2018 object spread ({...x}) so it runs
// identically under k6 0.51.0's bundled Babel transpiler and Node/Vitest.

/**
 * Extract Express-style `req.originalUrl` (path + optional query string) from
 * a full HTTP(S) URL without relying on a global `URL` constructor.
 */
export function extractRequestPath(url) {
  var s = String(url || '');
  var stripped = s.replace(/^https?:\/\/[^/]+/i, '');
  if (!stripped || stripped.charAt(0) !== '/') return '/' + stripped;
  return stripped;
}

/**
 * Canonical string signed by srv/lib/rate-limit/agent-identity.js:
 *   `${keyId}\n${METHOD}\n${path}\n${ts}`
 */
export function buildCanonical(keyId, method, url, ts) {
  var k = String(keyId || 'default');
  var m = String(method || 'GET').toUpperCase();
  var p = extractRequestPath(url);
  return k + '\n' + m + '\n' + p + '\n' + String(ts);
}

/**
 * Build trusted-tier HMAC headers when `secret` is non-empty, or `null` when
 * unset (anonymous fallback for local smoke runs).
 *
 * `signHexFn(secret, canonical)` must return a lowercase hex HMAC-SHA256 digest
 * (in k6: `(s, msg) => crypto.hmac('sha256', s, msg, 'hex')`).
 */
export function buildAgentHeaders(url, method, keyId, secret, signHexFn, nowMs) {
  if (!secret) return null;
  var effectiveKeyId = String(keyId || 'k6-load-test');
  var ts = String(typeof nowMs === 'number' ? nowMs : Date.now());
  var canonical = buildCanonical(effectiveKeyId, method, url, ts);
  var sig = signHexFn(secret, canonical);
  return {
    'x-agent-key-id': effectiveKeyId,
    'x-agent-timestamp': ts,
    'x-agent-signature': sig,
  };
}
