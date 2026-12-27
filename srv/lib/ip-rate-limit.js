// Per-IP fixed-window rate limiter for unauthenticated routes (e.g. /search).
// Single-process in-memory; adequate for current single-instance deployment.
// On scale-out, replace with a shared store (Redis / HANA table) or accept
// drift across instances.
import { clientIpFrom } from './trusted-client-ip.js';

const DEFAULT_WINDOW_MS = 60 * 1000;
const DEFAULT_MAX = 60;
const DEFAULT_MAX_ENTRIES = 5000;

export class IpRateLimitError extends Error {
  constructor(retryAfterSec) {
    super('rate_limit');
    this.name = 'IpRateLimitError';
    this.code = 'RATE_LIMIT';
    this.retryAfterSec = retryAfterSec;
  }
}

export function createIpRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  max = DEFAULT_MAX,
  maxEntries = DEFAULT_MAX_ENTRIES,
  now = () => Date.now()
} = {}) {
  const counters = new Map();
  let sweep = counters.entries();

  function configure(config = {}) {
    if (Number.isFinite(config.windowMs) && config.windowMs > 0) windowMs = config.windowMs;
    if (Number.isFinite(config.max) && config.max > 0) max = config.max;
  }

  return {
    configure,
    get size() { return counters.size; },
    check(ip) {
      const t = now();
      // Bounded work and cardinality. Never evict a live counter to admit a new
      // identity: rotating IPs must not reset someone else's active quota.
      for (let i = 0; i < 32; i++) {
        const item = sweep.next();
        if (item.done) { sweep = counters.entries(); break; }
        const [key, value] = item.value;
        if (t - value.windowStart >= value.windowMs) counters.delete(key);
      }
      let entry = counters.get(ip);
      if (!entry || t - entry.windowStart >= entry.windowMs) {
        if (!entry && counters.size >= maxEntries) throw new IpRateLimitError(Math.ceil(windowMs / 1000));
        entry = { count: 0, windowStart: t, windowMs };
        counters.set(ip, entry);
      }
      if (entry.count >= max) {
        const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + entry.windowMs - t) / 1000));
        throw new IpRateLimitError(retryAfterSec);
      }
      entry.count += 1;
    }
  };
}

// Express middleware factory using verified proxy-chain attribution.
export function ipRateLimitMiddleware(limiter, { logName = 'rate-limit' } = {}) {
  return (req, res, next) => {
    const clientIp = clientIpFrom(req);
    try {
      limiter.check(clientIp);
      return next();
    } catch (err) {
      if (err instanceof IpRateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSec));
        return res.status(429).json({ error: 'rate_limit', retryAfter: err.retryAfterSec });
      }
      return next(err);
    }
  };
}
