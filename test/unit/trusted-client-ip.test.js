import { describe, it, expect, afterEach, vi } from 'vitest';
import helper from '../../packages/core/trusted-client-ip.cjs';
import { clientIpFrom } from '../../srv/lib/trusted-client-ip.js';
import { createIpRateLimiter, ipRateLimitMiddleware, IpRateLimitError } from '../../srv/lib/ip-rate-limit.js';

const { trustedClientIp } = helper;
const policy = { trustedProxyChain: [['10.20.0.0/24'], ['192.0.2.0/24']] };
const request = (xff, peer = '10.20.0.3') => ({
  socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': xff }, ip: 'attacker-controlled',
});

afterEach(() => vi.unstubAllEnvs());

describe('verified client IP attribution', () => {
  it('ignores arbitrary prefixes while separating verified clients behind an LB', () => {
    expect(trustedClientIp(request('spoof, 198.51.100.4, 192.0.2.8'), policy)).toBe('198.51.100.4');
    expect(trustedClientIp(request('other-spoof, 198.51.100.4, 192.0.2.8'), policy)).toBe('198.51.100.4');
    expect(trustedClientIp(request('spoof, 198.51.100.5, 192.0.2.8'), policy)).toBe('198.51.100.5');
    expect(trustedClientIp(request(`${'spoof,'.repeat(1000)} 198.51.100.4, 192.0.2.8`), policy)).toBe('198.51.100.4');
  });

  it.each([
    [request('198.51.100.4, 192.0.2.8'), {}],
    [request('198.51.100.4, 192.0.2.8', '10.99.0.3'), policy],
    [request('198.51.100.4, 203.0.113.8'), policy],
    [request('198.51.100.4'), policy],
    [request('bad, 192.0.2.8'), policy],
    [request(['198.51.100.4', '192.0.2.8']), policy],
    [request('198.51.100.4, 192.0.2.8'), { trustedProxyChain: [['0.0.0.0/0']] }],
    [request('198.51.100.4, 192.0.2.8'), { trustedProxyChain: [['garbage']] }],
  ])('uses socket peer on unverified/malformed input %#', (req, options) => {
    expect(trustedClientIp(req, options)).toBe(req.socket.remoteAddress);
  });

  it('never accepts req.ip or caller-supplied True-Client-IP as proof', () => {
    const req = request('198.51.100.4');
    req.headers['true-client-ip'] = '198.51.100.99';
    expect(trustedClientIp(req)).toBe('10.20.0.3');
    expect(trustedClientIp({ headers: req.headers, ip: '198.51.100.99' }, policy)).toBe('unknown');
  });

  it('canonicalizes IPv6 and IPv4-mapped IPv6 identities', () => {
    expect(trustedClientIp(request('', '::ffff:198.51.100.4'))).toBe('198.51.100.4');
    expect(trustedClientIp(request('', '2001:0db8:0:0:0:0:0:1'))).toBe('2001:db8::1');
    expect(trustedClientIp(request('2001:0db8:0:0:0:0:0:2', '2001:db8::1'), {
      trustedProxyChain: [['2001:db8::/64']],
    })).toBe('2001:db8::2');
  });

  it('CAP wrappers use the same explicit policy for HTTP and MCP contexts', () => {
    vi.stubEnv('TRUSTED_PROXY_CHAIN', JSON.stringify(policy.trustedProxyChain));
    const req = request('spoof, 198.51.100.4, 192.0.2.8');
    expect(clientIpFrom({ http: { req } })).toBe('198.51.100.4');
    expect(clientIpFrom({ _: { req } })).toBe('198.51.100.4');
    vi.stubEnv('TRUSTED_PROXY_CHAIN', 'not-json');
    expect(clientIpFrom(req)).toBe('10.20.0.3');
  });

  it('spoofed prefixes cannot reset middleware identity', () => {
    vi.stubEnv('TRUSTED_PROXY_CHAIN', JSON.stringify(policy.trustedProxyChain));
    const mw = ipRateLimitMiddleware(createIpRateLimiter({ max: 1 }));
    const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    mw(request('spoof, 198.51.100.4, 192.0.2.8'), res, next);
    mw(request('new-spoof, 198.51.100.4, 192.0.2.8'), res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(429);
  });
});

describe('bounded fixed-window counters', () => {
  it('refreshes configuration without resetting counters or shortening active windows', () => {
    let t = 0;
    const limiter = createIpRateLimiter({ max: 1, windowMs: 60_000, now: () => t });
    limiter.check('client');
    t = 5001;
    limiter.configure({ max: 1, windowMs: 1000 });
    expect(() => limiter.check('client')).toThrow(IpRateLimitError);
    limiter.configure({ max: 0, windowMs: NaN });
    expect(() => limiter.check('client')).toThrow(IpRateLimitError);
    t = 60_000;
    expect(() => limiter.check('client')).not.toThrow();
  });

  it('bounds cardinality and never evicts active limits to admit rotating identities', () => {
    let t = 0;
    const limiter = createIpRateLimiter({ max: 1, maxEntries: 4, now: () => t });
    for (let i = 0; i < 4; i++) limiter.check(`client-${i}`);
    for (let i = 4; i < 100; i++) expect(() => limiter.check(`client-${i}`)).toThrow(IpRateLimitError);
    expect(limiter.size).toBe(4);
    expect(() => limiter.check('client-0')).toThrow(IpRateLimitError);
    t = 60_000;
    expect(() => limiter.check('new-client')).not.toThrow();
    expect(limiter.size).toBeLessThanOrEqual(4);
  });
});
