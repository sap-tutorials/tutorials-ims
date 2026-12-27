// srv/lib/rate-limit/shared-limiter.js
//
// Cross-instance fixed-window rate limiter (issue: origin-side abuse
// protection, assuming Akamai Bot Manager removal). Generalizes the
// single-process srv/lib/ip-rate-limit.js: the counter is backed by the
// `cds-caching` plugin (store:"cds" in hybrid/prod = HANA container shared
// across CF instances; memory in base/unit) so limits hold when we scale out.
//
// ── Design ────────────────────────────────────────────────────────────────
//   Counter keyed by (routeClass, tier, clientKey). Value is a
//   {count, windowStart} record. The window is governed by `windowStart`
//   INSIDE the value — NOT by the cache TTL. The TTL is set to 2x the window
//   purely as garbage-collection so idle keys evaporate; a mid-window write
//   therefore does NOT slide the window (which a TTL-as-window design would).
//
//   Fail-open: any caching-store fault (cold connect, store outage) is
//   warned-once-per-minute and degrades to a per-instance in-memory Map —
//   same shape as the old ip-rate-limit.js. If even that path throws we allow
//   the request. A rate limiter must never take down the surface it protects.
//
// ── Known limitation (documented on purpose) ────────────────────────────────
//   cds-caching exposes get/set only — there is NO atomic incr. Concurrent
//   cross-instance updates therefore read-modify-write the same record and can
//   UNDER-count (two racers both read count=5, both write 6). The effective
//   limit is thus LOOSER than configured, never tighter — acceptable for rate
//   limiting (errs toward allowing). Do NOT reuse this counter for anything
//   requiring exactness (quotas, billing, dedup).

import cds from '@sap/cds';
export { clientIpFrom } from '../trusted-client-ip.js';

const LOG = cds.log('rate-limit');

// Key prefix inside the shared 'kg' caching namespace (kg-neighborhood-cache
// also lives there) — keeps rate-limit keys from colliding with cache entries
// and gives deleteByTag() a single tag to wipe all of them.
const KEY_PREFIX = 'rl';
const MAX_FALLBACK_ENTRIES = 5000;

// In-memory fallback + warn-window pinned to globalThis so module-singleton
// multiplicity (Vitest+CDS on Windows loads a file:// dup) shares ONE fallback
// Map across instances — same rationale as the feature-flags STATE cache.
const FALLBACK = (globalThis[Symbol.for('com.sap.developers.ims:rate-limit-fallback')] ??= {
  map: new Map(),
  warnedAt: 0,
});

let _cachePromise;
function cache() {
  if (!_cachePromise) _cachePromise = cds.connect.to('caching');
  return _cachePromise;
}

/** Test seam: drop the memoized caching connection. */
export function _resetConnectionForTest() {
  _cachePromise = undefined;
}

/** Test seam: clear the in-memory fallback counters + warn-window. */
export function _resetFallbackForTest() {
  FALLBACK.map.clear();
  FALLBACK.warnedAt = 0;
  FALLBACK.sweep = undefined;
  const optQuota = globalThis[Symbol.for('com.sap.developers.ims:prompt-optimizer-quota')];
  if (optQuota) {
    optQuota.buckets?.clear?.();
    optQuota.tails?.clear?.();
  }
}

export function _fallbackSizeForTest() { return FALLBACK.map.size; }

function makeKey({ routeClass, tier, clientKey }) {
  return `${KEY_PREFIX}:${routeClass}:${tier}:${clientKey}`;
}

// Pure fixed-window read-modify-decide over a {count, windowStart} record.
// Returns the (possibly new) record plus the decision. Never mutates its input
// beyond incrementing count on an allow.
function evaluate(rec, { windowMs, max, t }) {
  if (!rec || t - rec.windowStart >= (rec.windowMs ?? windowMs)) rec = { count: 0, windowStart: t, windowMs };
  rec.windowMs ??= windowMs;
  if (rec.count >= max) {
    const retryAfterSec = Math.max(1, Math.ceil((rec.windowStart + rec.windowMs - t) / 1000));
    return { rec, allowed: false, retryAfterSec, count: rec.count };
  }
  rec.count += 1;
  return { rec, allowed: true, retryAfterSec: 0, count: rec.count };
}

function fallbackCheck(key, { windowMs, max, t }) {
  const { map } = FALLBACK;
  FALLBACK.sweep ??= map.entries();
  for (let i = 0; i < 32; i++) {
    const item = FALLBACK.sweep.next();
    if (item.done) { FALLBACK.sweep = map.entries(); break; }
    const [k, v] = item.value;
    if (t - v.windowStart >= v.windowMs) map.delete(k);
  }
  if (!map.has(key) && map.size >= MAX_FALLBACK_ENTRIES) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000)), count: 0 };
  }
  const res = evaluate(map.get(key), { windowMs, max, t });
  map.set(key, res.rec);
  return res;
}

/**
 * Increment-and-check one counter. NEVER throws.
 *
 * @returns {Promise<{allowed:boolean, retryAfterSec:number, count:number, store:'cds'|'memory'}>}
 */
export async function checkRateLimit({ tier, clientKey, routeClass, windowMs, max, now = Date.now }) {
  const t = now();
  const key = makeKey({ routeClass, tier, clientKey });
  try {
    const c = await cache();
    const stored = await c.get(key);
    const res = evaluate(stored ?? null, { windowMs, max, t });
    // Only persist when the record actually changed (an allow, or a window
    // reset). A block within the same window leaves the record untouched, so
    // skipping the write saves a round-trip and can't lose state.
    if (res.allowed) {
      await c.set(key, res.rec, { ttl: Math.max(windowMs, res.rec.windowMs) * 2, tags: [{ value: KEY_PREFIX }] });
    }
    return { allowed: res.allowed, retryAfterSec: res.retryAfterSec, count: res.count, store: 'cds' };
  } catch (err) {
    const nowMs = Date.now();
    if (nowMs - FALLBACK.warnedAt > 60_000) {
      FALLBACK.warnedAt = nowMs;
      LOG.warn(`shared store unavailable; per-instance fallback in effect: ${err.message}`);
    }
    const res = fallbackCheck(key, { windowMs, max, t });
    return { allowed: res.allowed, retryAfterSec: res.retryAfterSec, count: res.count, store: 'memory' };
  }
}

// Test seam: exercise the pure window logic without a store.
export function _evaluateForTest(rec, opts) {
  return evaluate(rec, opts);
}
