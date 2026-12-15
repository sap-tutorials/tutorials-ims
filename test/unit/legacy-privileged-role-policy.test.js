// #3306 — PROVIDER_PRINCIPAL_MODE=legacy still enforces origin==='sap.default'
// for privileged roles on the request path (principalPolicyMiddleware).
import { describe, it, expect } from 'vitest';
import cds from '@sap/cds';
import { xsuaaUser } from '../helpers/provider-principal-fixtures.js';

cds.test('serve', '--project', '.', '--in-memory');

const { principalPolicyMiddleware } = await import('../../packages/core/principal-policy.js');

async function run(user) {
  const ctx = cds.EventContext.for({ user });
  await cds._with(ctx, () => new Promise((resolve) => {
    const req = { method: 'GET', path: '/x' };
    const res = { status() { return this; }, json() { resolve(); } };
    principalPolicyMiddleware(req, res, () => resolve());
  }));
}

describe('legacy mode privileged-role enforcement on the request path (#3306)', () => {
  it('strips privileged roles from a non-sap.default human token', async () => {
    delete process.env.PROVIDER_PRINCIPAL_MODE;
    const user = xsuaaUser({ origin: 'sap.custom', user_uuid: '22222222-2222-4222-8222-222222222222' });
    user.roles = { Admin: 1, 'Tutorial.Author': 1, 'authenticated-user': 1 };
    await run(user);
    expect(user.roles.Admin).toBeUndefined();
    expect(user.roles['Tutorial.Author']).toBeUndefined();
    expect(user.roles['authenticated-user']).toBe(1);
  });

  it('keeps privileged roles for a verified sap.default token (including C-users)', async () => {
    delete process.env.PROVIDER_PRINCIPAL_MODE;
    for (const user_uuid of ['P0009999001', 'C1234567']) {
      const user = xsuaaUser({ user_uuid });
      user.roles = { Admin: 1, 'Tutorial.Author': 1, 'authenticated-user': 1 };
      await run(user);
      expect(user.roles.Admin).toBe(1);
      expect(user.roles['Tutorial.Author']).toBe(1);
    }
  });
});
