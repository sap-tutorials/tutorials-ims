// test/unit/redirects-endpoints.test.js
// Tests for HomepageService redirect endpoints (#639):
//   redirectsActive()           → array of RedirectRow (isActive=true rows only)
//   recordRedirectHits(hits)    → Integer (count of updated rows)

import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';

cds.test('serve', '--project', '.', '--in-memory');

describe('Redirect endpoints', () => {
  let svc;
  beforeAll(async () => {
    svc = await cds.connect.to('HomepageService');
  });

  it('redirectsActive returns active rows only', async () => {
    const rows = await svc.send('redirectsActive', {});
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThanOrEqual(3);  // 3 seed rows from Task 2

    // Insert an inactive row and confirm it doesn't appear in the result.
    const db = await cds.connect.to('db');
    const inactiveId = cds.utils.uuid();
    await db.run(INSERT.into('com.sap.developers.ims.LegacyRedirects').entries({
      ID: inactiveId,
      fromPath: '/__test_inactive__.html',
      toPath: '/never/',
      statusCode: 301,
      isPattern: false,
      isActive: false
    }));
    const rows2 = await svc.send('redirectsActive', {});
    expect(rows2.find(r => r.ID === inactiveId)).toBeUndefined();
  });

  it('recordRedirectHits increments hitCount on existing rows', async () => {
    const db = await cds.connect.to('db');
    const before = await db.run(SELECT.one.from('com.sap.developers.ims.LegacyRedirects')
      .where({ fromPath: '/index.html' }));
    expect(before).toBeTruthy();

    const updated = await svc.send('recordRedirectHits', { hits: [{ id: before.ID, count: 7 }] });
    expect(updated).toBe(1);

    const after = await db.run(SELECT.one.from('com.sap.developers.ims.LegacyRedirects')
      .where({ fromPath: '/index.html' }));
    expect(after.hitCount).toBe((before.hitCount || 0) + 7);
  });

  it('recordRedirectHits ignores invalid hits (missing id, zero/negative count)', async () => {
    const updated = await svc.send('recordRedirectHits', {
      hits: [
        { id: '00000000-0000-0000-0000-000000000000', count: 5 },  // nonexistent ID — skipped
        { count: 3 },                                               // missing id — skipped
        { id: 'xxx', count: 0 },                                    // zero count — skipped
        { id: 'xxx', count: -5 }                                    // negative — skipped
      ]
    });
    expect(updated).toBe(0);
  });

  it('recordRedirectHits returns 0 on empty hits array', async () => {
    const updated = await svc.send('recordRedirectHits', { hits: [] });
    expect(updated).toBe(0);
  });

  it('recordRedirectHits rejects batches exceeding 500 entries (#3611)', async () => {
    const oversized = Array.from({ length: 501 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      count: 1,
    }));
    await expect(svc.send('recordRedirectHits', { hits: oversized }))
      .rejects.toMatchObject({ code: 400 });
  });

  it('recordRedirectHits rejects non-safe-integer counts, dedupes ids, and clamps count <= 10_000 and hitCount <= INT32_MAX (#3611)', async () => {
    const db = await cds.connect.to('db');
    const idClamp = cds.utils.uuid();
    const idOverflow = cds.utils.uuid();
    await db.run(INSERT.into('com.sap.developers.ims.LegacyRedirects').entries([
      {
        ID: idClamp,
        fromPath: '/__test_clamp__.html',
        toPath: '/clamp/',
        statusCode: 301,
        isPattern: false,
        isActive: true,
        hitCount: 0,
      },
      {
        ID: idOverflow,
        fromPath: '/__test_overflow__.html',
        toPath: '/overflow/',
        statusCode: 301,
        isPattern: false,
        isActive: true,
        hitCount: 2_147_483_640,
      },
    ]));

    // Non-integer floats bypass CDS Integer check on JS send() and are ignored
    // by our Number.isSafeInteger guard; duplicate idClamp entries are
    // deduplicated and clamped to 10_000 total; idOverflow clamps at 2_147_483_647.
    expect(await svc.send('recordRedirectHits', {
      hits: [{ id: idClamp, count: 1.5 }],
    })).toBe(0);

    const updated = await svc.send('recordRedirectHits', {
      hits: [
        { id: idClamp, count: 8_000 },
        { id: idClamp, count: 9_000 },
        { id: idOverflow, count: 500 },
      ],
    });
    expect(updated).toBe(2);

    const afterClamp = await db.run(SELECT.one.from('com.sap.developers.ims.LegacyRedirects').where({ ID: idClamp }));
    const afterOverflow = await db.run(SELECT.one.from('com.sap.developers.ims.LegacyRedirects').where({ ID: idOverflow }));
    expect(afterClamp.hitCount).toBe(10_000);
    expect(afterOverflow.hitCount).toBe(2_147_483_647);
  });

  it('recordRedirectHits enforces optional token when REQUIRE_REDIRECT_HITS_AUTH=true (#3611)', async () => {
    const db = await cds.connect.to('db');
    const row = await db.run(SELECT.one.from('com.sap.developers.ims.LegacyRedirects').where({ fromPath: '/index.html' }));
    const prevRequire = process.env.REQUIRE_REDIRECT_HITS_AUTH;
    const prevToken = process.env.REDIRECT_HITS_TOKEN;
    process.env.REQUIRE_REDIRECT_HITS_AUTH = 'true';
    process.env.REDIRECT_HITS_TOKEN = 'secret-redirect-token';
    try {
      await expect(svc.send({ event: 'recordRedirectHits', data: { hits: [{ id: row.ID, count: 1 }] }, headers: {} }))
        .rejects.toMatchObject({ code: 401 });
      await expect(svc.send({
        event: 'recordRedirectHits',
        data: { hits: [{ id: row.ID, count: 1 }] },
        headers: { 'x-redirect-hits-token': 'wrong-token' },
      })).rejects.toMatchObject({ code: 403 });
      const ok = await svc.send({
        event: 'recordRedirectHits',
        data: { hits: [{ id: row.ID, count: 2 }] },
        headers: { authorization: 'Bearer secret-redirect-token' },
      });
      expect(ok).toBe(1);
    } finally {
      if (prevRequire === undefined) delete process.env.REQUIRE_REDIRECT_HITS_AUTH;
      else process.env.REQUIRE_REDIRECT_HITS_AUTH = prevRequire;
      if (prevToken === undefined) delete process.env.REDIRECT_HITS_TOKEN;
      else process.env.REDIRECT_HITS_TOKEN = prevToken;
    }
  });
});
