// Hard, synchronous per-process spend ceiling, shared by all public embedding
// paths (HTTP + MCP), independent of IP and per-route configuration refreshes.
// Scale-out multiplies this ceiling by process count; a fleet-wide exact quota
// requires an atomic shared reservation service, not cache get/set counters.
const state = (globalThis[Symbol.for('ims.anonymousEmbeddingBudget')] ??= {
  count: 0,
  windowStart: null,
  windowMs: 60_000,
});

function positive(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function reserveAnonymousEmbedding() {
  const t = Date.now();
  const windowMs = positive(process.env.ANON_EMBEDDING_WINDOW_MS, 60_000);
  const max = positive(process.env.ANON_EMBEDDING_MAX, 60);
  if (state.windowStart === null || t - state.windowStart >= state.windowMs) {
    state.count = 0;
    state.windowStart = t;
    state.windowMs = windowMs;
  }
  if (state.count >= max) {
    const err = new Error('Anonymous embedding budget exhausted');
    err.code = 'RATE_LIMIT';
    err.retryAfterSec = Math.max(1, Math.ceil((state.windowStart + state.windowMs - t) / 1000));
    throw err;
  }
  state.count += 1;
}

export function _resetAnonymousEmbeddingBudgetForTest() {
  state.count = 0;
  state.windowStart = null;
}
