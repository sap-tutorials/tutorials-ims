import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { reserveAnonymousEmbedding as reserve, _resetAnonymousEmbeddingBudgetForTest as reset } from '../../packages/core/anonymous-embedding-budget.js';

beforeEach(() => reset());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reset(); });

it('cannot be disabled by zero, negative, or malformed configuration', () => {
  vi.stubEnv('ANON_EMBEDDING_MAX', '0');
  vi.stubEnv('ANON_EMBEDDING_WINDOW_MS', '-1');
  for (let i = 0; i < 60; i++) reserve();
  expect(() => reserve()).toThrow('budget exhausted');
  vi.stubEnv('ANON_EMBEDDING_MAX', 'NaN');
  expect(() => reserve()).toThrow('budget exhausted');
});

it('keeps a live global counter across config refreshes and respects the original window', () => {
  let t = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => t);
  vi.stubEnv('ANON_EMBEDDING_MAX', '1');
  reserve();
  t = 5001;
  vi.stubEnv('ANON_EMBEDDING_WINDOW_MS', '1000');
  expect(() => reserve()).toThrow('budget exhausted');
  t = 60_000;
  expect(() => reserve()).not.toThrow();
});

it('synchronous reservations cannot overrun the cap under concurrent callers', async () => {
  vi.stubEnv('ANON_EMBEDDING_MAX', '2');
  const results = await Promise.allSettled(Array.from({ length: 50 }, async () => reserve()));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
});
