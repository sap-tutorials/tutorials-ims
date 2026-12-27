import { describe, it, expect, beforeEach } from 'vitest';
import { createRateLimiter, RateLimitError, resetSharedRateLimiter } from '../srv/lib/chat-rate-limit.js';

describe('chat-rate-limit', () => {
  beforeEach(() => {
    resetSharedRateLimiter();
  });

  it('allows up to the limit then throws RateLimitError', () => {
    const rl = createRateLimiter();
    for (let i = 0; i < 3; i++) rl.check('user-a', 3);
    expect(() => rl.check('user-a', 3)).toThrow(/rate/i);
    expect(() => rl.check('user-a', 3)).toThrow(RateLimitError);
  });

  it('isolates counters per user', () => {
    const rl = createRateLimiter();
    rl.check('a', 1);
    expect(() => rl.check('a', 1)).toThrow();
    expect(() => rl.check('b', 1)).not.toThrow();
  });

  it('resets after the window expires', () => {
    let now = 1_000_000;
    const rl = createRateLimiter({ now: () => now });
    rl.check('a', 1);
    expect(() => rl.check('a', 1)).toThrow();
    now += 24 * 60 * 60 * 1000 + 1;
    expect(() => rl.check('a', 1)).not.toThrow();
  });

  it('reads the limit fresh on each call', () => {
    const rl = createRateLimiter();
    rl.check('a', 1);
    expect(() => rl.check('a', 5)).not.toThrow();
  });

  it('exposes a valid retryAfterSec for the Retry-After header contract', () => {
    expect.assertions(4);
    const rl = createRateLimiter();
    rl.check('u', 1);
    try {
      rl.check('u', 1);
    } catch (e) {
      expect(e).toBeInstanceOf(RateLimitError);
      expect(Number.isInteger(e.retryAfterSec)).toBe(true);
      expect(e.retryAfterSec).toBeGreaterThan(0);
      expect(e.retryAfterSec).toBeLessThanOrEqual(86400);
    }
  });

  it('shares one process-wide quota bucket across default createRateLimiter() instances (/chat/stream + /a2a, #3614)', () => {
    const chatLimiter = createRateLimiter();
    const a2aLimiter = createRateLimiter();
    chatLimiter.check('shared-user', 2);
    a2aLimiter.check('shared-user', 2);
    expect(() => chatLimiter.check('shared-user', 2)).toThrow(RateLimitError);
    expect(() => a2aLimiter.check('shared-user', 2)).toThrow(RateLimitError);

    resetSharedRateLimiter();
    expect(() => a2aLimiter.check('shared-user', 2)).not.toThrow();
  });

  it('keeps custom-window limiters isolated from the shared default bucket', () => {
    const sharedLimiter = createRateLimiter();
    const customLimiter = createRateLimiter({ windowMs: 60_000 });
    sharedLimiter.check('user-x', 1);
    expect(() => sharedLimiter.check('user-x', 1)).toThrow(RateLimitError);
    expect(() => customLimiter.check('user-x', 1)).not.toThrow();
  });
});
