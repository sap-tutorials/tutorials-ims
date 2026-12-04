// srv/lib/secret-resolver.js
//
// Shared credstore-first secret resolver. Consolidates the
// "BTP Credential Store → process.env → in-memory TTL cache" pattern
// that previously lived inline in srv/lib/rebuild-trigger.js and
// srv/lib/mail-client.js, and extends it to the SUBMISSION_SALT_SECRET
// and CONTENT_API_KEY paths (PR follow-up to #592).
//
// Why a shared module:
// 1) Avoid bug drift — six near-identical inline implementations would
//    have to be kept in sync (warn-once windows, cache invalidation hooks,
//    fallback policy, etc.). Centralizing means one fix lands everywhere.
// 2) Symmetric admin-UI behavior — saving a value at /admin-ui/#secrets-display
//    should take effect on the next cache miss (or immediately for hot-flush
//    callers) regardless of which secret was rotated.
// 3) Unit-test ergonomics — one `_resetForTests()` + one mock surface,
//    instead of N module-level globals.
//
// Module-singleton multiplicity defense via globalThis Symbol — same pattern
// as srv/lib/credstore.js + srv/lib/mail-client.js. See the
// [feedback_module_singletons_in_vitest_cds] memory.

import { randomUUID } from 'node:crypto';
const DEFAULT_TTL_MS = 5 * 60 * 1000;

const STATE_KEY = Symbol.for('com.sap.developers.ims:secret-resolver');
const _state = (globalThis[STATE_KEY] ??= {
  // Map<alias, { value: string|null, expiresAt: number, warnedWindowAt: number }>
  cache: new Map(),
});
_state.activeUses ??= new Map();
_state.pendingLookups ??= new Map();
_state.untrackedResolutions ??= new Map();
_state.processNonce ??= randomUUID();
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function observation(kind, recordId = null) { return { kind, namespace: kind === 'credstore' ? (process.env.CREDSTORE_NAMESPACE || 'tutorials') : null, recordId, bindingIdentityVerified: false }; }
function count(map, alias, delta) { const next = (map.get(alias) || 0) + delta; if (next > 0) map.set(alias, next); else map.delete(alias); }

function entryFor(alias) {
  let entry = _state.cache.get(alias);
  if (!entry) {
    entry = { value: null, expiresAt: 0, warnedWindowAt: 0 };
    _state.cache.set(alias, entry);
  }
  return entry;
}

/**
 * Resolve a private cache entry by alias for string or tracked-use callers.
 *
 * Resolution order:
 *   1) In-memory cache (TTL = `opts.ttlMs` or 5 minutes)
 *   2) BTP Credential Store (via srv/lib/credstore.js readSecret)
 *   3) process.env[alias]
 *   4) null
 *
 * Credstore errors (binding missing, network blip, JWE decrypt failure)
 * are NOT thrown — they're warned once per TTL window per alias, then
 * the env fallback is tried. This matches the pre-existing behavior of
 * rebuild-trigger.js and mail-client.js so existing operational expectations
 * carry forward (admin UI saves visibly fail loudly on the credstore side
 * — see admin-service.js — but runtime READ failures degrade to env).
 *
 * @param {string} alias — credstore alias = env-var name (we use the same string for both)
 * @param {object} [opts]
 * @param {number} [opts.ttlMs] — cache TTL, default 5 min
 * @param {string} [opts.logTag] — prefix for the one-shot warning ("[rebuild-trigger]" etc.)
 * @returns {Promise<object>} — private value/source/epoch entry, not a public snapshot
 */
async function resolveEntry(alias, opts = {}) {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const logTag = opts.logTag ?? '[secret-resolver]';
  const entry = entryFor(alias);

  if (entry.value != null && Date.now() < entry.expiresAt) {
    entry.cacheEpoch ??= randomUUID(); entry.source ??= observation('unknown'); return entry;
  }

  count(_state.pendingLookups, alias, 1);
  try {
    // Dynamic import: credstore.js touches @sap/xsenv at import-time which
    // in some unit-test paths (no binding present) is fine but adds boot
    // latency we don't need to pay if the secret is unused. Existing
    // rebuild-trigger.js / mail-client.js do exactly this.
    let value = null, source = observation('credstore');
    try {
      const credstore = await import('./credstore.js');
      if ('readSecretRecord' in credstore && typeof credstore.readSecretRecord === 'function') {
        const record = await credstore.readSecretRecord(alias); value = record?.value ?? null;
        source = observation('credstore', typeof record?.source?.recordId === 'string' && UUID.test(record.source.recordId) ? record.source.recordId : null);
      } else value = await credstore.readSecret(alias); // Older/test boundary: no verified source metadata.
    } catch (_) {
      const now = Date.now();
      if (now - entry.warnedWindowAt > ttlMs) {
        console.warn(`${logTag} credstore lookup failed for ${alias} (falling back to env); details withheld`);
        entry.warnedWindowAt = now;
      }
    }
    if (value == null) { value = process.env[alias] ?? null; source = observation(value == null ? 'none' : 'env'); }
    const result = { value, source, cacheEpoch: value == null ? null : randomUUID(), expiresAt: value == null ? 0 : Date.now() + ttlMs, warnedWindowAt: entry.warnedWindowAt };
    if (value != null && _state.cache.get(alias) === entry) _state.cache.set(alias, result);
    return result;
  } finally { count(_state.pendingLookups, alias, -1); }
}

/** Compatibility entry point; the caller's later lifetime remains untracked. */
export async function resolveSecret(alias, opts = {}) {
  const entry = await resolveEntry(alias, opts); if (entry.value != null) count(_state.untrackedResolutions, alias, 1); return entry.value;
}
export async function withResolvedSecret(alias, action, opts = {}) {
  if (typeof action !== 'function') throw new TypeError('secret callback required');
  const entry = await resolveEntry(alias, opts);
  if (entry.value == null) return action(null, { cacheEpoch: null, source: observation('none') });
  return useEntry(alias, entry, action);
}
async function useEntry(alias, entry, action) {
  let use = _state.activeUses.get(entry.cacheEpoch);
  if (!use) { use = { alias, cacheEpoch: entry.cacheEpoch, source: { ...entry.source }, count: 0 }; _state.activeUses.set(entry.cacheEpoch, use); }
  use.count++;
  try { return await action(entry.value, { cacheEpoch: entry.cacheEpoch, source: { ...entry.source } }); }
  finally { if (--use.count === 0) _state.activeUses.delete(entry.cacheEpoch); }
}
function cacheMismatch() { return Object.assign(new Error('Cached secret state is not current; probe rejected.'), { code: 'SECRET_CACHE_NOT_CURRENT' }); }
function cachedEntry(alias, epoch) {
  const entry = _state.cache.get(alias);
  if (typeof epoch !== 'string' || !UUID.test(epoch) || !entry || entry.cacheEpoch !== epoch || entry.value == null || !(Date.now() < entry.expiresAt)) throw cacheMismatch();
  return entry;
}
/** Private cache-only callback. Never refresh/fallback just to satisfy a probe. */
export async function withCachedSecret(alias, expectedCacheEpoch, action) {
  if (typeof action !== 'function') throw new TypeError('secret callback required');
  const entry = cachedEntry(alias, expectedCacheEpoch), value = entry.value, source = JSON.stringify(entry.source);
  return useEntry(alias, entry, async (material, metadata) => {
    const result = await action(material, metadata);
    if (cachedEntry(alias, expectedCacheEpoch) !== entry || entry.value !== value || JSON.stringify(entry.source) !== source) throw cacheMismatch();
    return result;
  });
}
export function secretResolutionSnapshot(alias) {
  const entry = _state.cache.get(alias);
  return { processNonce: _state.processNonce, alias, cached: entry?.value != null && Date.now() < entry.expiresAt, cacheEpoch: entry?.cacheEpoch || null,
    source: entry?.source ? { ...entry.source } : null, pendingLookups: _state.pendingLookups.get(alias) || 0,
    activeUses: [..._state.activeUses.values()].filter(use => use.alias === alias).map(use => ({ cacheEpoch: use.cacheEpoch, source: { ...use.source }, count: use.count })),
    untrackedResolutions: _state.untrackedResolutions.get(alias) || 0, trackedWrappersOnly: true, poolDrainVerified: false, operationalReady: false };
}

/**
 * Force-flush a cached secret. Called from AdminService's setSecretValue /
 * rotateSecretValue / clearSecretValue handlers so a rotation via the admin
 * UI takes effect on the next call instead of waiting up to TTL for the
 * cache to expire.
 *
 * Idempotent — calling for an uncached alias is a no-op.
 */
export function invalidateSecret(alias) {
  _state.cache.delete(alias);
}

/** Test-only: clear all cached values + warn-windows. */
export function _resetForTests() {
  _state.cache.clear();
  _state.activeUses.clear(); _state.pendingLookups.clear(); _state.untrackedResolutions.clear();
}

/**
 * Test-only: prime the cache for an alias without going through credstore.
 * Use from `beforeEach` blocks instead of stubbing process.env, so tests
 * don't leak state into other vitest workers.
 *
 * Pass `value: null` to explicitly mark "no value reachable" — the resolver
 * will still fall through to env, so combine with `delete process.env[alias]`
 * to assert "neither source has a value" paths.
 */
export function _primeForTests(alias, value, { ttlMs = DEFAULT_TTL_MS } = {}) {
  if (value == null) {
    _state.cache.delete(alias);
    return;
  }
  _state.cache.set(alias, {
    value,
    expiresAt: Date.now() + ttlMs,
    warnedWindowAt: 0,
    cacheEpoch: randomUUID(), source: observation('test'),
  });
}
