import { describe, it, expect } from 'vitest';
import { SRV_URL, fetchWithRetry } from './smoke.config.js';

describe.skipIf(!process.env.SMOKE_SRV_URL)('GraphQL registry boundary', () => {
  it('does not publish identity or grant types in the served SDL', async () => {
    const response = await fetchWithRetry(SRV_URL + '/graphql/schema.graphql');
    expect(response.status).toBe(200);
    const schema = await response.text();
    expect(schema).toContain('DeveloperService');
    for (const name of ['VerifiedPrincipals', 'PrincipalRoleGrants', 'PrincipalErasureDecisions', 'verifiedPrincipals', 'anonymizedAt']) expect(schema).not.toContain(name);
  });
  it.each(['/graphql/_plugin', '/graphql/_plugin/developer'])('blocks the internal adapter at %s', async path => {
    const response = await fetchWithRetry(SRV_URL + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '{ __typename }' }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });
});
