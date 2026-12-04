import cds from '@sap/cds';
import { describe, it, expect } from 'vitest';
const { GET } = cds.test('serve', '--project', '.', '--in-memory');
describe('direct backend pre-release authorization', () => {
  it('denies anonymous navigation and content requests before reading private bytes', async () => {
    for (const path of ['/content/tutorials-prerelease/_nav', '/content/tutorials-prerelease/fixture-private']) {
      const response = await GET(path, { validateStatus: () => true });
      expect(response.status).toBe(401);
      expect(response.headers['cache-control']).toContain('no-store');
    }
  });
  it('denies an authenticated user without the distinct pre-release role', async () => {
    const response = await GET('/content/tutorials-prerelease/_nav', {
      auth: { username: 'alice', password: '' }, validateStatus: () => true,
    });
    expect(response.status).toBe(403);
    expect(response.headers['cache-control']).toContain('no-store');
  });
});
