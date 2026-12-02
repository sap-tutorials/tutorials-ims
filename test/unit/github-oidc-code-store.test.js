import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
const { createCodeStore, connectionOptions } = createRequire(import.meta.url)('../../approuter/lib/github-oidc-code-store.js');

describe('OIDC issued-code store', () => {
  it('stores only hashes with expiry and permits one consumer across two instances', async () => {
    const markers = new Set();
    const redis = {
      set: vi.fn(async key => { if (markers.has(key)) return null; markers.add(key); return 'OK'; }),
      eval: vi.fn(async (_script, _count, key) => markers.delete(key) ? 1 : 0),
    };
    const first = createCodeStore(async () => redis);
    const second = createCodeStore(async () => redis);
    await first.issue('synthetic-code', 'https://issuer.invalid', 300);
    expect(redis.set.mock.calls[0][0]).not.toContain('synthetic-code');
    expect(redis.set.mock.calls[0].slice(1)).toEqual(['1', 'EX', 300, 'NX']);
    expect(await second.consume('synthetic-code', 'https://other-issuer.invalid')).toBe(false);
    const consumed = await Promise.all([first.consume('synthetic-code', 'https://issuer.invalid'), second.consume('synthetic-code', 'https://issuer.invalid')]);
    expect(consumed.filter(Boolean)).toHaveLength(1);
    expect(await first.consume('synthetic-code', 'https://issuer.invalid')).toBe(false);
  });
  it('does not restore acceptance when the store is unavailable', async () => {
    const store = createCodeStore(async () => { throw new Error('unavailable'); });
    await expect(store.issue('code', 'issuer', 300)).rejects.toThrow();
    await expect(store.consume('code', 'issuer')).rejects.toThrow();
  });
  it('preserves TLS certificate validation in supported binding shapes', () => {
    const { options } = connectionOptions({ hostname: 'redis.invalid', port: 6380, password: 'synthetic',
      tls: JSON.stringify({ server_ca: 'synthetic-ca', rejectUnauthorized: false }) });
    expect(options.tls).toMatchObject({ servername: 'redis.invalid', ca: 'synthetic-ca', rejectUnauthorized: true });
    expect(options.enableOfflineQueue).toBe(false);
    expect(options.protocol).toBe(2);
    expect(connectionOptions({ uri: 'rediss://user:synthetic@redis.invalid:6380' }).options.tls.rejectUnauthorized).toBe(true);
  });
});
