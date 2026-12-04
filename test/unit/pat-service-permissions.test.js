import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import cds from '@sap/cds';

// Load the service without app annotations: its own authorization policy
// must protect lifecycle fields even in a different packaging/model context.
describe('PAT service authorization without UI capability annotations', () => {
  let service, db, tokenID, context;
  const tokenTable = 'com.sap.developers.ims.PATs';

  beforeAll(async () => {
    const model = cds.linked(await cds.load('srv/pat-service.cds'));
    cds.model = model;
    db = await cds.deploy(model).to('sqlite::memory:');
    service = await cds.serve('PatService').from(model);
    const userID = cds.utils.uuid();
    tokenID = cds.utils.uuid();
    const email = 'pat-permissions@example.invalid';
    context = { user: new cds.User({ id: email, roles: ['authenticated-user'], attr: { dbUserId: userID } }) };
    await db.run(cds.ql.INSERT.into('com.sap.developers.ims.Users').entries({
      ID: userID, uuid: cds.utils.uuid(), email, sapId: email
    }));
    await db.run(cds.ql.INSERT.into(tokenTable).entries({
      ID: tokenID, user_ID: userID, name: 'revoked', hashHex: 'f'.repeat(64),
      scopes: ['read'], expiresAt: new Date(0).toISOString(), revokedAt: new Date(0).toISOString()
    }));
  });

  afterAll(async () => { await db?.disconnect(); });

  it('allows owner metadata reads', async () => {
    const rows = await service.tx(context, tx => tx.run(
      cds.ql.SELECT.from('PatService.MyPATs').where({ ID: tokenID })
    ));
    expect(rows).toHaveLength(1);
  });

  it('rejects reactivation, authority extension, creation, and deletion', async () => {
    for (const query of [
      cds.ql.UPDATE('PatService.MyPATs').set({ scopes: ['read', 'write'], expiresAt: null, revokedAt: null }).where({ ID: tokenID }),
      cds.ql.INSERT.into('PatService.MyPATs').entries({ ID: cds.utils.uuid(), name: 'bypass', scopes: ['write'] }),
      cds.ql.DELETE.from('PatService.MyPATs').where({ ID: tokenID })
    ]) {
      await expect(service.tx(context, tx => tx.run(query))).rejects.toMatchObject({ code: 403 });
    }
    const row = await db.run(cds.ql.SELECT.one.from(tokenTable).where({ ID: tokenID }));
    expect(row.scopes).toEqual(['read']);
    expect(row.expiresAt).toBeTruthy();
    expect(row.revokedAt).toBeTruthy();
  });
});
