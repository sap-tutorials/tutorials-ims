import { describe, it, expect } from 'vitest';
import { fetchWithRetry } from './smoke.config.js';

const baseUrl = process.env.SMOKE_APPROUTER_URL || process.env.SMOKE_BASE_URL;

describe.skipIf(!baseUrl)('graphql smoke (#996)', () => {
  it('public endpoint returns GraphQL data', async () => {
    const r = await fetchWithRetry(`${baseUrl}/graphql/public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: '{ __typename }'
      })
    });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.errors ?? []).toEqual([]);
    expect(j.data?.__typename).toBeTruthy();
  });

  it('search catalog query returns a count', async () => {
    const r = await fetchWithRetry(`${baseUrl}/graphql/public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: '{ SearchService { SearchableItems(top: 1) { totalCount } } }'
      })
    });
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.errors ?? []).toEqual([]);
    expect(j.data?.SearchService?.SearchableItems?.totalCount).toBeGreaterThanOrEqual(0);
  });

  it('production stack traces are not leaked', async () => {
    const r = await fetchWithRetry(`${baseUrl}/graphql/public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ NonExistent { foo } }' })
    });
    const j = await r.json();
    expect(j.errors).toEqual(expect.any(Array));
    expect(j.errors.length).toBeGreaterThan(0);
    const text = JSON.stringify(j.errors);
    expect(text).not.toMatch(/at Object\.<anonymous>/);
    expect(text).not.toMatch(/node_modules/);
  });
});
