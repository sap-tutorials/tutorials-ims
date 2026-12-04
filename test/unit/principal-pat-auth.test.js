import cds from '@sap/cds';
import { randomBytes, createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { patMiddleware, pinPatUserToContext } from '../../srv/lib/mcp-pat-middleware.js';
import { applyPrincipalPolicy } from '../../packages/core/principal-policy.js';
const previous = { db: cds.db, model: cds.model, mode: process.env.PROVIDER_PRINCIPAL_MODE };
let db, owner, binding, grant, pat, token;
const entities = () => cds.entities('com.sap.developers.ims');
beforeAll(async () => {
  db = await cds.deploy(await cds.load(['db/schema.cds', 'db/mcp-pats.cds'])).to('sqlite::memory:');
  cds.db = db;
  cds.model = db.model;
  process.env.PROVIDER_PRINCIPAL_MODE = 'strict';
});
beforeEach(async () => {
  const model = entities();
  for (const name of ['PATs', 'AdminGrants', 'PrincipalRoleGrants', 'VerifiedPrincipals', 'Users']) await db.run(cds.ql.DELETE.from(model[name]));
  owner = { ID: cds.utils.uuid(), uuid: cds.utils.uuid(), sapId: 'I654321' };
  binding = { ID: cds.utils.uuid(), user_ID: owner.ID, kind: 'xsuaa', issuer: 'https://fixture.example.invalid', zoneId: 'fixture', origin: 'sap.default', principalId: owner.sapId };
  grant = { ID: cds.utils.uuid(), principal_ID: binding.ID, role: 'Admin', approvedAt: new Date().toISOString(), approvedBy: cds.utils.uuid(), reason: 'Fixture approval' };
  token = 'pat_' + randomBytes(4).toString('hex') + '_' + randomBytes(36).toString('base64url');
  pat = { ID: cds.utils.uuid(), user_ID: owner.ID, principal_ID: binding.ID, name: 'fixture', hashHex: createHash('sha256').update(token).digest('hex'), scopes: ['read', 'admin'], expiresAt: new Date(Date.now() + 60000).toISOString() };
  for (const [name, row] of [['Users', owner], ['VerifiedPrincipals', binding], ['PrincipalRoleGrants', grant], ['PATs', pat]]) await db.run(cds.ql.INSERT.into(model[name]).entries(row));
});
afterAll(async () => {
  await db.disconnect();
  cds.db = previous.db;
  cds.model = previous.model;
  if (previous.mode === undefined) delete process.env.PROVIDER_PRINCIPAL_MODE;
  else process.env.PROVIDER_PRINCIPAL_MODE = previous.mode;
});
async function authenticate() {
  const req = { headers: { authorization: 'Bearer ' + token } };
  const res = { code: 200, status(value) { this.code = value; return this; }, setHeader() {}, json() { return this; } };
  let accepted = false;
  await patMiddleware(req, res, () => { accepted = true; });
  return { req, res, accepted };
}
describe('principal-bound PAT authorization', () => {
  it('requires a current Admin approval and sees revocation immediately', async () => {
    const first = await authenticate();
    expect(first.accepted).toBe(true);
    expect(first.req.user.is('Admin')).toBe(true);
    await db.run(cds.ql.UPDATE(entities().PrincipalRoleGrants).set({ revokedAt: new Date().toISOString() }).where({ ID: grant.ID }));
    const next = await authenticate();
    expect(next.accepted).toBe(true);
    expect(next.req.user.is('Admin')).toBe(false);
    expect(next.req.user.is('pat-read')).toBe(true);
  });
  it('rejects revoked bindings even while the PAT itself remains valid', async () => {
    expect((await authenticate()).accepted).toBe(true);
    await db.run(cds.ql.UPDATE(entities().VerifiedPrincipals).set({ revokedAt: new Date().toISOString() }).where({ ID: binding.ID }));
    const denied = await authenticate();
    expect(denied.accepted).toBe(false);
    expect(denied.res.code).toBe(401);
  });
  it('rejects unbound legacy credentials and owner/binding mismatches', async () => {
    for (const principal_ID of [null, cds.utils.uuid()]) {
      await db.run(cds.ql.UPDATE(entities().PATs).set({ principal_ID }).where({ ID: pat.ID }));
      expect((await authenticate()).accepted).toBe(false);
    }
  });
  it('pins only server-validated ownership before the shared policy runs', async () => {
    const result = await authenticate();
    await cds.tx({ user: new cds.User.Anonymous() }, async () => {
      pinPatUserToContext(result.req, {}, () => {});
      await applyPrincipalPolicy(result.req.user);
      expect(result.req.user.attr.dbUserId).toBe(owner.ID);
      expect(result.req.user.is('Admin')).toBe(true);
    });
  });
});
