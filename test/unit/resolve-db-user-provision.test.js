// test/unit/resolve-db-user-provision.test.js
//
// End-to-end dedup scenario for provisionDbUser — uses a real in-memory SQLite
// db (cds.test()) to verify that the IAS attr.email fallback in tokenEmail
// prevents a second Users row from being minted for the same human (issue #2651).
import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';

// Boot CAP with in-memory SQLite once for this file.
// SELECT / INSERT / DELETE become globals via cds.test().
cds.test('serve', '--project', '.', '--in-memory');

const { provisionDbUser } = await import('../../packages/core/resolve-db-user.js');

describe('provisionDbUser — IAS dedup (issue #2651)', () => {
  let db;
  let Users;

  beforeAll(async () => {
    db = await cds.connect.to('db');
    ({ Users } = cds.entities('com.sap.developers.ims'));
  });

  // #3306: replaces the #2651 "IAS login reuses an email-matching row" behaviour.
  // A first-time login from a different provider must NOT attach to an existing
  // row on email alone; it mints its own row and the user links explicitly via
  // the verified /me/merge flow.
  it('first-time IAS login does NOT adopt an existing row that shares its email', async () => {
    const { UserIdentities } = cds.entities('com.sap.developers.ims');
    const preId = cds.utils.uuid();
    await INSERT.into(Users).entries({
      ID: preId,
      uuid: cds.utils.uuid(),
      email: 'merge.me@example.com',
      sapId: 'I809764',
      legacyId: 900001,
    });

    const user = {
      id: 'merge.me@example.com',
      attr: { email: 'merge.me@example.com' },
      authInfo: { token: { payload: {
        iss: 'https://atxgsg7zi.accounts.ondemand.com',
        sub: 'ias-uuid-abc123',
      } } },
    };

    const row = await provisionDbUser(user);

    expect(row).toBeTruthy();
    expect(row.ID).not.toBe(preId);       // its own row
    expect(row.sapId).toBeNull();         // and no SAP ID borrowed from the other row

    // No identity link was attached to the pre-existing SAP row.
    const preLinks = await SELECT.from(UserIdentities).where({ user_ID: preId });
    expect(preLinks.length).toBe(0);
    // The new row is bound to this login only.
    const links = await SELECT.from(UserIdentities).where({ user_ID: row.ID });
    expect(links.map(l => l.subject)).toEqual(['ias-uuid-abc123']);

    // A repeat login resolves to the same new row via the (iss,sub) link.
    expect((await provisionDbUser(user)).ID).toBe(row.ID);
  });
});
