const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const SHARED_STORE_KEY = Symbol.for('com.sap.developers.ims:chat-rate-limit');

function getSharedStore() {
  if (!(globalThis[SHARED_STORE_KEY] instanceof Map)) {
    globalThis[SHARED_STORE_KEY] = new Map();
  }
  return globalThis[SHARED_STORE_KEY];
}

export function resetSharedRateLimiter() {
  getSharedStore().clear();
}

export class RateLimitError extends Error {
  constructor(retryAfterSec) {
    super('rate_limit');
    this.name = 'RateLimitError';
    this.code = 'RATE_LIMIT';
    this.retryAfterSec = retryAfterSec;
  }
}

export function createRateLimiter(options) {
  const hasCustomOptions =
    options !== undefined &&
    options !== null &&
    (options.now !== undefined || options.windowMs !== undefined || options.store !== undefined);
  const { now = () => Date.now(), windowMs = DEFAULT_WINDOW_MS, store } = options ?? {};
  // [#3614] Default call sites (/chat/stream + /a2a) share one process-wide
  // per-user quota store; callers supplying custom windowMs/now/store stay isolated.
  const counters = store instanceof Map ? store : hasCustomOptions ? new Map() : getSharedStore();

  return {
    check(userId, limit) {
      const t = now();
      let entry = counters.get(userId);
      // Reset before checking so an expired window never triggers the limit.
      if (!entry || t - entry.windowStart >= windowMs) {
        entry = { count: 0, windowStart: t };
        counters.set(userId, entry);
      }
      if (entry.count >= limit) {
        const retryAfterSec = Math.ceil((entry.windowStart + windowMs - t) / 1000);
        throw new RateLimitError(retryAfterSec);
      }
      entry.count += 1;
    },
    reset() {
      counters.clear();
    }
  };
}
