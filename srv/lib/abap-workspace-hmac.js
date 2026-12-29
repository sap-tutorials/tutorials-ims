// srv/lib/abap-workspace-hmac.js
//
// Constant-time HMAC-SHA256 signing and verification helpers for ABAP Cloud
// persistent workspaces (#3664):
//   1. AppRouter → abap-cloud-mcp (`reentranceticket`): user identity tuple
//      `HMAC-SHA256(secret, "<userId>:<ts>")`
//   2. abap-cloud-mcp ↔ CAP (`/internal/abap-workspace/:userId` &
//      `/internal/adt/evict-user`): service request tuple
//      `HMAC-SHA256(secret, "<METHOD>:<pathname>:<ts>:<sha256Hex(rawBody)>")`
//
// Pure node:crypto, 300-second replay window, zero external dependencies.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_REPLAY_WINDOW_SEC = 300;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;

function parseUnixSeconds(ts) {
  if (typeof ts === 'number') {
    return Number.isSafeInteger(ts) && ts >= 0 ? ts : null;
  }
  if (typeof ts === 'string' && /^\d+$/.test(ts.trim())) {
    const n = Number.parseInt(ts.trim(), 10);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function isTimestampWithinWindow(ts, nowSec) {
  const parsedTs = parseUnixSeconds(ts);
  const parsedNow = parseUnixSeconds(nowSec);
  if (parsedTs === null || parsedNow === null) return false;
  return Math.abs(parsedNow - parsedTs) <= MAX_REPLAY_WINDOW_SEC;
}

function timingSafeHexEquals(expectedHex, actualHex) {
  if (typeof expectedHex !== 'string' || typeof actualHex !== 'string') return false;
  if (!HEX_SHA256_RE.test(expectedHex) || !HEX_SHA256_RE.test(actualHex)) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const b = Buffer.from(actualHex.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Compute lowercase hex SHA-256 digest of a raw body (Buffer, Uint8Array, or string).
 */
export function sha256Hex(rawBody = '') {
  const buf = rawBody == null
    ? Buffer.alloc(0)
    : Buffer.isBuffer(rawBody)
      ? rawBody
      : rawBody instanceof Uint8Array
        ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
        : Buffer.from(String(rawBody), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Sign canonical `Users.ID` identity forwarded from AppRouter to abap-cloud-mcp.
 *
 * @param {string} secret
 * @param {string} userId
 * @param {number} [tsSec]
 * @returns {{ userId: string, ts: string, sig: string }}
 */
export function signUserIdentity(secret, userId, tsSec = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || !secret) {
    throw new TypeError('signUserIdentity: non-empty secret is required');
  }
  if (typeof userId !== 'string' || !userId) {
    throw new TypeError('signUserIdentity: non-empty userId is required');
  }
  const ts = parseUnixSeconds(tsSec);
  if (ts === null) {
    throw new TypeError('signUserIdentity: tsSec must be a non-negative integer');
  }
  const sig = createHmac('sha256', secret)
    .update(`${userId}:${ts}`)
    .digest('hex');
  return { userId, ts: String(ts), sig };
}

/**
 * Verify signed `X-Abap-User-Id` / `X-Abap-User-Ts` / `X-Abap-User-Sig` headers.
 *
 * @param {string} secret
 * @param {{ userId?: string, ts?: string|number, sig?: string }} payload
 * @param {number} [nowSec]
 * @returns {boolean}
 */
export function verifyUserIdentity(secret, payload, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || !secret || !payload || typeof payload !== 'object') {
    return false;
  }
  const { userId, ts, sig } = payload;
  if (typeof userId !== 'string' || !userId || typeof sig !== 'string' || !sig) {
    return false;
  }
  if (!isTimestampWithinWindow(ts, nowSec)) {
    return false;
  }
  const parsedTs = parseUnixSeconds(ts);
  const expected = createHmac('sha256', secret)
    .update(`${userId}:${parsedTs}`)
    .digest('hex');
  return timingSafeHexEquals(expected, sig);
}

/**
 * Sign a service-to-service HTTP request (`abap-cloud-mcp` ↔ CAP).
 *
 * @param {string} secret
 * @param {string} method
 * @param {string} pathname
 * @param {string|Buffer|Uint8Array} [rawBody]
 * @param {number} [tsSec]
 * @returns {{ ts: string, sig: string }}
 */
export function signServiceRequest(secret, method, pathname, rawBody = '', tsSec = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || !secret) {
    throw new TypeError('signServiceRequest: non-empty secret is required');
  }
  if (typeof method !== 'string' || !method) {
    throw new TypeError('signServiceRequest: non-empty method is required');
  }
  if (typeof pathname !== 'string' || !pathname) {
    throw new TypeError('signServiceRequest: non-empty pathname is required');
  }
  const ts = parseUnixSeconds(tsSec);
  if (ts === null) {
    throw new TypeError('signServiceRequest: tsSec must be a non-negative integer');
  }
  const canonicalMethod = method.trim().toUpperCase();
  const bodyHash = sha256Hex(rawBody);
  const sig = createHmac('sha256', secret)
    .update(`${canonicalMethod}:${pathname}:${ts}:${bodyHash}`)
    .digest('hex');
  return { ts: String(ts), sig };
}

/**
 * Verify a signed service-to-service HTTP request (`X-Abap-Auth-Ts` & `X-Abap-Auth-Sig`).
 *
 * @param {string} secret
 * @param {{ method?: string, pathname?: string, rawBody?: string|Buffer|Uint8Array, ts?: string|number, sig?: string }} payload
 * @param {number} [nowSec]
 * @returns {boolean}
 */
export function verifyServiceRequest(secret, payload, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || !secret || !payload || typeof payload !== 'object') {
    return false;
  }
  const { method, pathname, rawBody = '', ts, sig } = payload;
  if (
    typeof method !== 'string' || !method ||
    typeof pathname !== 'string' || !pathname ||
    typeof sig !== 'string' || !sig
  ) {
    return false;
  }
  if (!isTimestampWithinWindow(ts, nowSec)) {
    return false;
  }
  const parsedTs = parseUnixSeconds(ts);
  const canonicalMethod = method.trim().toUpperCase();
  const bodyHash = sha256Hex(rawBody);
  const expected = createHmac('sha256', secret)
    .update(`${canonicalMethod}:${pathname}:${parsedTs}:${bodyHash}`)
    .digest('hex');
  return timingSafeHexEquals(expected, sig);
}
