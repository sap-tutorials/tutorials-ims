// srv/lib/prompt-optimizer/quota.js
//
// [#NEW-01] Serialized pre-execution quota reservation for paid Prompt Optimizer
// AI synthesis calls. Combines an in-process per-subject promise mutex + exact
// rolling-window reservation counter (preventing concurrent cache get/set races)
// with the shared cds-caching counter across instances.

import { checkRateLimit } from '../rate-limit/shared-limiter.js';

const MAX_TRACKED_USERS = 5000;
const WINDOW_MS = 60 * 60 * 1000;

const STATE = (globalThis[Symbol.for('com.sap.developers.ims:prompt-optimizer-quota')] ??= {
  buckets: new Map(),
  tails: new Map(),
});

function evictExpired(arr, now) {
  while (arr.length > 0 && now - arr[0].ts >= WINDOW_MS) {
    arr.shift();
  }
}

function sweepStaleBuckets(now) {
  for (const [k, arr] of STATE.buckets) {
    evictExpired(arr, now);
    if (arr.length === 0) STATE.buckets.delete(k);
  }
}

export async function reserveOptimizeQuota(clientKey, maxPerHour) {
  const key = String(clientKey || 'anonymous');
  const prev = STATE.tails.get(key) || Promise.resolve();
  let releaseLock;
  const gate = new Promise((resolve) => { releaseLock = resolve; });
  const tail = prev.then(() => gate);
  STATE.tails.set(key, tail);

  await prev;
  try {
    const now = Date.now();
    let arr = STATE.buckets.get(key);
    if (arr) {
      evictExpired(arr, now);
      if (arr.length === 0) {
        STATE.buckets.delete(key);
        arr = undefined;
      }
    }
    if (!arr && STATE.buckets.size >= MAX_TRACKED_USERS) {
      sweepStaleBuckets(now);
      if (STATE.buckets.size >= MAX_TRACKED_USERS) {
        return { allowed: false, retryAfterSec: 60, release: () => {} };
      }
    }
    if (arr && arr.length >= maxPerHour) {
      const retryAfterSec = Math.max(1, Math.ceil((WINDOW_MS - (now - arr[0].ts)) / 1000));
      return { allowed: false, retryAfterSec, release: () => {} };
    }

    const rl = await checkRateLimit({
      tier: 'auth',
      clientKey: key,
      routeClass: 'promptOptimizerOptimize',
      windowMs: WINDOW_MS,
      max: maxPerHour,
    });
    if (!rl.allowed) {
      return { allowed: false, retryAfterSec: rl.retryAfterSec, release: () => {} };
    }

    const token = Symbol('opt-slot');
    const bucket = arr || [];
    bucket.push({ ts: now, token });
    STATE.buckets.set(key, bucket);

    const release = () => {
      const cur = STATE.buckets.get(key);
      if (!cur) return;
      const idx = cur.findIndex((entry) => entry.token === token);
      if (idx >= 0) cur.splice(idx, 1);
      if (cur.length === 0) STATE.buckets.delete(key);
    };

    return { allowed: true, retryAfterSec: 0, release };
  } finally {
    releaseLock();
    if (STATE.tails.get(key) === tail) {
      STATE.tails.delete(key);
    }
  }
}

export function _resetOptimizeQuotaForTest() {
  STATE.buckets.clear();
  STATE.tails.clear();
}
