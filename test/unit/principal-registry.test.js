import cds from '@sap/cds';
import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { xsuaaUser, iasUser } from '../helpers/provider-principal-fixtures.js';
import { ensurePrincipalUser, findPrincipalUser, activePrincipalRoles, erasePrincipalAuthority } from '../../packages/core/principal-registry.js';
import { applyPrincipalPolicy } from '../../packages/core/principal-policy.js';
import { handlePrincipalGrant } from '../../srv/lib/principal-grant-actions.js';
import { executeAnonymizationCascade } from '../../srv/lib/anonymization-cascade.js';
import { resetCounters } from '../../packages/core/legacy-id.js';

const NS = 'com.sap.developers.ims';
let db;
const previousModel = cds.model;
const previousDb = cds.db;
const previousKeyring = process.env.PRINCIPAL_FINGERPRINT_KEYRING;
vi.mock('../../packages/core/secret-resolver.js', () => ({
  withResolvedSecret: (_alias, callback) => callback(process.env.PRINCIPAL_FINGERPRINT_KEYRING),
}));
const model = () => cds.entities(NS);
const rows = entity => db.run(cds.ql.SELECT.from(entity));

async function seedUser(values = {}) {
  const user = { ID: cds.utils.uuid(), uuid: cds.utils.uuid(), email: 'shared@example.invalid', ...values };
  await db.run(cds.ql.INSERT.into(model().Users).entries(user));
  return user;
}

async function seedGrant(binding, role = 'Admin', values = {}) {
  const grant = { ID: cds.utils.uuid(), principal_ID: binding.ID, role,
    approvedAt: new Date().toISOString(), approvedBy: binding.ID, reason: 'Fixture approval',
    revokedAt: null, ...values };
  await db.run(cds.ql.INSERT.into(model().PrincipalRoleGrants).entries(grant));
  return grant;
}

beforeAll(async () => {
  process.env.PRINCIPAL_FINGERPRINT_KEYRING = JSON.stringify({ active: 'fixture', keys: { fixture: randomBytes(32).toString('base64') } });
  const csn = await cds.load(['db/schema.cds', 'db/mcp-pats.cds', 'db/account-merge.cds']);
  db = await cds.deploy(csn).to('sqlite::memory:');
  cds.model = db.model;
  cds.db = db;
}, 30000);

beforeEach(async () => {
  const { PrincipalRoleGrants, VerifiedPrincipals, PrincipalErasureDecisions, UserIdentities, Users } = model();
  for (const name of ['PATs', 'AdminGrants', 'AccountMergeRequests']) await db.run(cds.ql.DELETE.from(model()[name]));
  for (const entity of [PrincipalRoleGrants, VerifiedPrincipals, PrincipalErasureDecisions, UserIdentities, Users]) {
    await db.run(cds.ql.DELETE.from(entity));
  }
  resetCounters();
});

afterAll(async () => {
  if (previousKeyring === undefined) delete process.env.PRINCIPAL_FINGERPRINT_KEYRING;
  else process.env.PRINCIPAL_FINGERPRINT_KEYRING = previousKeyring;
  await db?.disconnect?.();
  cds.model = previousModel;
  cds.db = previousDb;
});

describe('durable principal registry', () => {
  it('keeps the migrated SAP owner and UUID despite a conflicting native-subject link', async () => {
    const expected = await seedUser({ sapId: 'P0009999001' });
    const wrong = await seedUser({ sapId: 'I654321' });
    await db.run(cds.ql.INSERT.into(model().UserIdentities).entries({ ID: cds.utils.uuid(),
      user_ID: wrong.ID, issuer: 'https://fixture.authentication.eu10.hana.ondemand.com/oauth/token',
      subject: 'shared@example.invalid' }));
    const result = await ensurePrincipalUser(xsuaaUser({ sub: 'shared@example.invalid' }), { database: db });
    expect(result.owner.ID).toBe(expected.ID);
    expect(result.owner.uuid).toBe(expected.uuid);
    expect(result.binding.user_ID).toBe(expected.ID);
    expect(await rows(model().UserIdentities)).toHaveLength(1);
  });

  it('gives same-email, same-subject alternatives independent owners', async () => {
    const migrated = await seedUser({ sapId: 'P0009999001' });
    const a = await ensurePrincipalUser(xsuaaUser({ origin: 'sap.custom', sub: 'shared-native',
      user_uuid: '22222222-2222-4222-8222-222222222222' }), { database: db });
    const b = await ensurePrincipalUser(xsuaaUser({ origin: 'sap.custom', sub: 'shared-native',
      user_uuid: '33333333-3333-4333-8333-333333333333' }), { database: db });
    expect(a.owner.ID).not.toBe(migrated.ID);
    expect(b.owner.ID).not.toBe(migrated.ID);
    expect(a.owner.ID).not.toBe(b.owner.ID);
    expect(a.owner.sapId).toBeNull();
    expect(b.owner.sapId).toBeNull();
    expect(await rows(model().VerifiedPrincipals)).toHaveLength(2);
    expect(await rows(model().UserIdentities)).toHaveLength(0);
  });

  it('commits one owner and binding for concurrent registration', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      ensurePrincipalUser(xsuaaUser({ origin: 'sap.custom',
        user_uuid: '22222222-2222-4222-8222-222222222222' }), { database: db })));
    expect(new Set(results.map(result => result.owner.ID)).size).toBe(1);
    expect(new Set(results.map(result => result.binding.ID)).size).toBe(1);
    expect(await rows(model().Users)).toHaveLength(1);
    expect(await rows(model().VerifiedPrincipals)).toHaveLength(1);
  });

  it('rolls back a losing owner and reads the winning binding in a fresh transaction', async () => {
    const user = xsuaaUser();
    let first = true, candidateID, winner;
    const database = {
      async tx(callback) {
        if (!first) return db.tx(callback);
        first = false;
        try {
          return await db.tx(tx => callback({ constructor: tx.constructor,
            run(query) {
              if (query.INSERT && JSON.stringify(query.INSERT.into).includes('VerifiedPrincipals')) {
                throw Object.assign(new Error('unique constraint fixture'), { code: 301 });
              }
              if (query.INSERT && JSON.stringify(query.INSERT.into).includes('.Users')) {
                candidateID = query.INSERT.entries[0].ID;
              }
              return tx.run(query);
            },
          }));
        } catch (error) {
          winner = await ensurePrincipalUser(user, { database: db });
          throw error;
        }
      },
    };
    const result = await ensurePrincipalUser(user, { database });
    expect(candidateID).toBeTruthy();
    expect(result.owner.ID).toBe(winner.owner.ID);
    expect(result.owner.ID).not.toBe(candidateID);
    expect(await rows(model().Users)).toHaveLength(1);
    expect(await rows(model().VerifiedPrincipals)).toHaveLength(1);
  });

  it('uses fresh owner and binding IDs after erasure and removes old grants', async () => {
    const now = Date.now();
    const user = xsuaaUser({ iat: Math.floor(now / 1000) - 60 });
    const before = await ensurePrincipalUser(user, { database: db });
    await seedGrant(before.binding);
    await db.tx(async tx => {
      await erasePrincipalAuthority(before.owner.ID, tx, { now });
      await tx.run(cds.ql.UPDATE(model().Users).set({ sapId: null, anonymizedAt: new Date(now).toISOString() }).where({ ID: before.owner.ID }));
    });
    expect(await rows(model().VerifiedPrincipals)).toHaveLength(0);
    expect(await rows(model().PrincipalRoleGrants)).toHaveLength(0);
    await expect(ensurePrincipalUser(user, { database: db, explicitRegistration: true })).rejects.toMatchObject({ code: 'FRESH_LOGIN_REQUIRED' });
    const fresh = xsuaaUser({ iat: Math.floor(now / 1000) + 1 });
    await expect(ensurePrincipalUser(fresh, { database: db })).rejects.toMatchObject({ code: 'FRESH_REGISTRATION_REQUIRED' });
    const after = await ensurePrincipalUser(fresh, { database: db, explicitRegistration: true });
    expect(after.owner.ID).not.toBe(before.owner.ID);
    expect(after.owner.uuid).not.toBe(before.owner.uuid);
    expect(after.binding.ID).not.toBe(before.binding.ID);
    expect(await activePrincipalRoles(after.binding, { runner: db })).toEqual(new Set());
    await expect(ensurePrincipalUser(user, { database: db })).rejects.toMatchObject({ code: 'FRESH_LOGIN_REQUIRED' });
    expect(await rows(model().Users)).toHaveLength(2);
    const markers = await rows(model().PrincipalErasureDecisions);
    expect(markers.length).toBeGreaterThan(0);
    expect(JSON.stringify(markers)).not.toContain('P0009999001');
  });

  it('cannot reprovision around a revoked binding', async () => {
    const user = xsuaaUser(), result = await ensurePrincipalUser(user, { database: db });
    await seedGrant(result.binding);
    await db.run(cds.ql.UPDATE(model().VerifiedPrincipals).set({ revokedAt: new Date().toISOString() }).where({ ID: result.binding.ID }));
    await expect(ensurePrincipalUser(user, { database: db })).rejects.toMatchObject({ status: 403 });
    expect(await activePrincipalRoles(result.binding, { runner: db })).toEqual(new Set());
    expect(await rows(model().Users)).toHaveLength(1);
  });

  it('fails closed on a broken owner link rather than falling back to email', async () => {
    const user = xsuaaUser(), result = await ensurePrincipalUser(user, { database: db });
    const runner = { run(query) {
      if (query.SELECT.from.ref[0].endsWith('.VerifiedPrincipals')) return Promise.resolve({ ...result.binding, user_ID: cds.utils.uuid() });
      if (query.SELECT.from.ref[0].endsWith('.Users')) return Promise.resolve(null);
      return db.run(query);
    } };
    await expect(findPrincipalUser(user, runner)).rejects.toMatchObject({ status: 503 });
  });

  it('reads revocation and expiry on every authority check', async () => {
    const result = await ensurePrincipalUser(xsuaaUser(), { database: db });
    const now = Date.now(), grant = await seedGrant(result.binding, 'Admin', { expiresAt: new Date(now + 1000).toISOString() });
    expect(await activePrincipalRoles(result.binding, { runner: db, now })).toEqual(new Set(['Admin']));
    expect(await activePrincipalRoles(result.binding, { runner: db, now: now + 1000 })).toEqual(new Set());
    await db.run(cds.ql.UPDATE(model().PrincipalRoleGrants).set({ revokedAt: new Date(now).toISOString() }).where({ ID: grant.ID }));
    expect(await activePrincipalRoles(result.binding, { runner: db, now })).toEqual(new Set());
  });

  it('rejects an invalid privileged IAS grant even if it exists in storage', async () => {
    const result = await ensurePrincipalUser(iasUser(), { database: db });
    await seedGrant(result.binding, 'Admin');
    await seedGrant(result.binding, 'Tutorial.PreRelease');
    expect(await activePrincipalRoles(result.binding, { runner: db })).toEqual(new Set(['Tutorial.PreRelease']));
  });

  it('requires current approvals AND native scopes, and discards IdP owner attributes', async () => {
    const actor = xsuaaUser({}, ['Admin', 'ContentAuthor']);
    actor.attr.dbUserId = cds.utils.uuid();
    actor.attr.sapId = 'I654321';
    const result = await applyPrincipalPolicy(actor, { mode: 'strict', database: db });
    expect(actor.is('Admin')).toBe(false);
    expect(actor.attr.dbUserId).toBe(result.owner.ID);
    await seedGrant(result.binding);
    await applyPrincipalPolicy(actor, { mode: 'strict', database: db });
    expect(actor.is('Admin')).toBe(true);
    expect(actor.is('ContentAuthor')).toBe(false);
    await db.run(cds.ql.UPDATE(model().PrincipalRoleGrants).set({ revokedAt: new Date().toISOString() }).where({ principal_ID: result.binding.ID }));
    await applyPrincipalPolicy(actor, { mode: 'strict', database: db });
    expect(actor.is('Admin')).toBe(false);
  });

  it('blocks old SAP tokens even when the erased owner had no registry binding', async () => {
    const owner = await seedUser({ sapId: 'P0009999001' });
    const now = Date.now();
    await db.tx(tx => erasePrincipalAuthority(owner.ID, tx, { now }));
    await expect(ensurePrincipalUser(xsuaaUser({ iat: Math.floor(now / 1000) - 1 }), { database: db }))
      .rejects.toMatchObject({ code: 'FRESH_LOGIN_REQUIRED' });
  });

  it('rolls back erasure markers and grant removals together', async () => {
    const actor = xsuaaUser(), before = await ensurePrincipalUser(actor, { database: db });
    await seedGrant(before.binding);
    await expect(db.tx(async tx => {
      await erasePrincipalAuthority(before.owner.ID, tx);
      throw new Error('fixture rollback');
    })).rejects.toThrow('fixture rollback');
    expect(await rows(model().PrincipalErasureDecisions)).toHaveLength(0);
    expect(await activePrincipalRoles(before.binding, { runner: db })).toEqual(new Set(['Admin']));
  });

  it('requires SAP-default administrator approval and refuses alternative privileged grants', async () => {
    const admin = xsuaaUser({}, ['Admin']);
    const target = await ensurePrincipalUser(xsuaaUser({ user_uuid: 'I654321' }), { database: db });
    const request = (actor, data) => ({ user: actor, data, reject(status, message) { throw Object.assign(new Error(message), { status }); } });
    const data = { principalId: target.binding.ID, role: 'ContentAuthor', reason: 'Fixture approved assignment', expiresAt: new Date(Date.now() + 86400000).toISOString() };
    await handlePrincipalGrant(request(admin, data));
    expect(await activePrincipalRoles(target.binding, { runner: db })).toEqual(new Set(['ContentAuthor']));
    await handlePrincipalGrant(request(admin, data), true);
    expect(await activePrincipalRoles(target.binding, { runner: db })).toEqual(new Set());
    const alternative = await ensurePrincipalUser(iasUser(), { database: db });
    await expect(handlePrincipalGrant(request(admin, { ...data, principalId: alternative.binding.ID }))).rejects.toMatchObject({ status: 403 });
  });

  it('fails closed when a retired erasure-key version is removed', async () => {
    const ring = process.env.PRINCIPAL_FINGERPRINT_KEYRING;
    const actor = xsuaaUser(), owner = await ensurePrincipalUser(actor, { database: db });
    await db.tx(tx => erasePrincipalAuthority(owner.owner.ID, tx));
    try {
      process.env.PRINCIPAL_FINGERPRINT_KEYRING = JSON.stringify({ active: 'next', keys: { next: randomBytes(32).toString('base64') } });
      await expect(ensurePrincipalUser(xsuaaUser({ user_uuid: 'I654321' }), { database: db })).rejects.toMatchObject({ status: 503 });
    } finally { process.env.PRINCIPAL_FINGERPRINT_KEYRING = ring; }
  });

  it('erases alternative-owner credentials, links and pending merges with the profile', async () => {
    const actor = iasUser({ iat: Math.floor(Date.now() / 1000) - 10 });
    const before = await ensurePrincipalUser(actor, { database: db });
    const other = await seedUser({ sapId: 'I654321' });
    await seedGrant(before.binding, 'Tutorial.PreRelease');
    for (const [entity, values] of [
      ['PATs', { user_ID: before.owner.ID, principal_ID: before.binding.ID, name: 'fixture', hashHex: randomBytes(32).toString('hex') }],
      ['AdminGrants', { user_ID: before.owner.ID, grantedBy: 'fixture', expiresAt: new Date(Date.now() + 1000).toISOString() }],
      ['UserIdentities', { user_ID: before.owner.ID, issuer: 'https://fixture.example.invalid', subject: 'fixture' }],
      ['AccountMergeRequests', { requesterUser_ID: other.ID, targetUser_ID: before.owner.ID, tokenHashHex: randomBytes(32).toString('hex') }],
    ]) await db.run(cds.ql.INSERT.into(model()[entity]).entries({ ID: cds.utils.uuid(), ...values }));
    await db.tx(async tx => {
      // Exercise the existing-request transaction path, not only a standalone
      // registry helper. The profile and all security cleanup share this tx.
      await tx.run(cds.ql.SELECT.one.from(model().Users).where({ ID: before.owner.ID }));
      await executeAnonymizationCascade(before.owner, tx);
    });
    for (const name of ['PATs', 'AdminGrants', 'UserIdentities', 'AccountMergeRequests', 'VerifiedPrincipals', 'PrincipalRoleGrants']) expect(await rows(model()[name])).toHaveLength(0);
    const erased = await db.run(cds.ql.SELECT.one.from(model().Users).where({ ID: before.owner.ID }));
    expect(erased.anonymizedAt).toBeTruthy();
    expect(erased.email).toBeNull();
    expect(erased.uuid).not.toBe(before.owner.uuid);
    await expect(ensurePrincipalUser(actor, { database: db })).rejects.toMatchObject({ code: 'FRESH_LOGIN_REQUIRED' });
  });
});
