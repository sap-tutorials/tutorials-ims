// test/unit/abap-workspace-dpp-merge.test.js
//
// Unit tests for Wave 2 (#3664) DPP retention/information/erasure and
// account merge support for AbapPlaygroundWorkspaces.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import cds from '@sap/cds';
import DppInformationService from '../../srv/dpp-information-service.js';
import DppRetentionService, { ILM_OBJECTS } from '../../srv/dpp-retention-service.js';
import {
  getCascadePlan,
  executeAnonymizationCascade,
  _resetPlanForTest,
} from '../../srv/lib/anonymization-cascade.js';
import { mergeAccounts } from '../../srv/lib/account-merge.js';

const NS = 'com.sap.developers.ims';

let db;
let infoSrv;
let retSrv;

async function asDpiAdmin(srv, fn) {
  const user = new cds.User({
    id: 'dpi-admin',
    roles: {
      Admin: 1,
      PersonalDataManagerUser: 1,
      DataRetentionManagerUser: 1,
    },
  });
  return srv.tx({ user }, (tx) => fn(tx));
}

describe('ABAP Playground Workspaces — DPP & Account Merge (#3664)', () => {
  beforeAll(async () => {
    process.env.PRINCIPAL_FINGERPRINT_KEYRING ??= JSON.stringify({
      active: 'k1',
      keys: { k1: Buffer.alloc(32, 9).toString('base64') },
    });
    const model = await cds.load(['db', 'srv']);
    cds.model = cds.compile.for.nodejs(model);
    db = await cds.deploy(model).to('sqlite::memory:');

    infoSrv = new DppInformationService(
      'sap.dpp.InformationService',
      cds.model,
      cds.env.requires?.['sap.dpp.InformationService'] ?? {}
    );
    await infoSrv.init();

    retSrv = new DppRetentionService(
      'sap.ilm.RetentionService',
      cds.model,
      cds.env.requires?.['sap.ilm.RetentionService'] ?? {}
    );
    await retSrv.init();
  });

  afterAll(async () => {
    await cds.emit('shutdown');
    await cds.db?.disconnect();
  });

  beforeEach(async () => {
    _resetPlanForTest();
    const entities = cds.entities(NS);
    for (const name of [
      'DpiRetentionStates',
      'PrivacyProtectionActions',
      'AbapPlaygroundWorkspaces',
      'SecondaryAccounts',
      'PrimaryAccounts',
      'Users',
    ]) {
      if (entities[name]) await DELETE.from(entities[name]);
    }
  });

  async function seedUser({ id = cds.utils.uuid(), uuid = cds.utils.uuid(), sapId, email, displayName = 'Test Dev' } = {}) {
    const { Users } = cds.entities(NS);
    const resolvedSapId = sapId ?? `S-${id.slice(0, 8)}`;
    await INSERT.into(Users).entries({
      ID: id,
      uuid,
      sapId: resolvedSapId,
      email: email ?? `${resolvedSapId.toLowerCase()}@example.com`,
      displayName,
      firstName: 'Test',
      lastName: 'Dev',
    });
    return { ID: id, uuid, sapId: resolvedSapId };
  }

  async function seedWorkspace(userId, overrides = {}) {
    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const id = overrides.ID ?? cds.utils.uuid();
    const bundleGzip = gzipSync(Buffer.from(JSON.stringify({ v: 1, files: [{ name: 'zcl_test.clas.abap', content: 'CLASS zcl_test.' }] }), 'utf8'));
    await INSERT.into(AbapPlaygroundWorkspaces).entries({
      ID: id,
      user_ID: userId,
      revision: 3,
      starterId: 'default',
      activeFile: 'zcl_test.clas.abap',
      fileCount: 2,
      rawBytes: 4096,
      compressedBytes: bundleGzip.length,
      objectSummaryJson: JSON.stringify([{ type: 'CLAS', name: 'ZCL_TEST', file: 'zcl_test.clas.abap', active: true, bytes: 15 }]),
      lastClient: 'adt-vscode',
      isCustomized: true,
      lastAccessedAt: '2026-11-10T12:00:00.000Z',
      expiresAt: '2026-12-10T12:00:00.000Z',
      expiryWarningSentAt: null,
      flushesToday: 1,
      flushDay: '2026-11-10',
      bundleGzip,
      ...overrides,
    });
    return id;
  }

  it('registers AbapPlaygroundWorkspaces in ILM_OBJECTS with user_ID, lastAccessedAt, and cascade delete', async () => {
    expect(ILM_OBJECTS.AbapPlaygroundWorkspaces).toBeDefined();
    expect(ILM_OBJECTS.AbapPlaygroundWorkspaces).toMatchObject({
      entityName: 'com.sap.developers.ims.AbapPlaygroundWorkspaces',
      dataSubjectField: 'user_ID',
      defaultRefDate: 'lastAccessedAt',
      cascade: 'delete',
    });
    expect(ILM_OBJECTS.AbapPlaygroundWorkspaces.referenceDates.map((r) => r.referenceDateName)).toContain('lastAccessedAt');
    expect(ILM_OBJECTS.AbapPlaygroundWorkspaces.selectColumns).not.toContain('bundleGzip');

    // Verify /dpp/retention/iLMObjects discovery includes AbapPlaygroundWorkspaces
    const res = await asDpiAdmin(retSrv, (tx) => tx.run(SELECT.from(retSrv.entities.iLMObjects)));
    const names = res.map((o) => o.iLMObjectName);
    expect(names).toContain('AbapPlaygroundWorkspaces');
  });

  it('exposes metadata-only AbapPlaygroundWorkspaces projection in DppInformationService without bundleGzip', async () => {
    const def = infoSrv.entities.AbapPlaygroundWorkspaces;
    expect(def).toBeDefined();
    expect(def.elements.bundleGzip).toBeUndefined();
    expect(def.elements.fileCount).toBeDefined();
    expect(def.elements.rawBytes).toBeDefined();
    expect(def.elements.lastAccessedAt).toBeDefined();
    expect(def.elements.expiresAt).toBeDefined();
    expect(def.elements.objectSummaryJson).toBeDefined();

    const u = await seedUser();
    const wsId = await seedWorkspace(u.ID);

    const rows = await asDpiAdmin(infoSrv, (tx) =>
      tx.run(SELECT.from(infoSrv.entities.AbapPlaygroundWorkspaces).where({ ID: wsId }))
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ID: wsId,
      user_ID: u.ID,
      fileCount: 2,
      rawBytes: 4096,
      lastClient: 'adt-vscode',
      isCustomized: true,
    });
    expect(rows[0].bundleGzip).toBeUndefined();
  });

  it('anonymization cascade includes AbapPlaygroundWorkspaces and deletes only the erased user workspace', async () => {
    const plan = getCascadePlan(cds.model.definitions);
    const entry = plan.find((p) => p.entityName === 'com.sap.developers.ims.AbapPlaygroundWorkspaces');
    expect(entry).toEqual({
      entityName: 'com.sap.developers.ims.AbapPlaygroundWorkspaces',
      action: 'delete',
      dataSubjectField: 'user_ID',
      personalFields: ['objectSummaryJson'],
    });

    const erasedUser = await seedUser({ sapId: 'I100001' });
    const otherUser = await seedUser({ sapId: 'I100002' });
    await seedWorkspace(erasedUser.ID);
    const otherWsId = await seedWorkspace(otherUser.ID);

    await executeAnonymizationCascade(erasedUser, db);

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const remaining = await SELECT.from(AbapPlaygroundWorkspaces).columns('ID', 'user_ID');
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toEqual({ ID: otherWsId, user_ID: otherUser.ID });
  });

  it('mergeAccounts transfers workspace from secondary to primary when primary has none', async () => {
    const primary = await seedUser({ sapId: 'I200001' });
    const secondary = await seedUser({ sapId: 'I200002' });
    const secWsId = await seedWorkspace(secondary.ID, { revision: 7, activeFile: 'zcl_sec.clas.abap' });

    const res = await mergeAccounts(primary.uuid, secondary.uuid);
    expect(res.status).toBe('MERGED');
    expect(res.movedCounts.abapPlaygroundWorkspaces).toBe(1);

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const primaryWs = await SELECT.one
      .from(AbapPlaygroundWorkspaces)
      .columns('ID', 'user_ID', 'revision', 'activeFile')
      .where({ user_ID: primary.ID });
    expect(primaryWs).toEqual({
      ID: secWsId,
      user_ID: primary.ID,
      revision: 7,
      activeFile: 'zcl_sec.clas.abap',
    });

    const secRows = await SELECT.from(AbapPlaygroundWorkspaces)
      .columns('ID')
      .where({ user_ID: secondary.ID });
    expect(secRows).toHaveLength(0);
  });

  it('mergeAccounts keeps primary workspace and deletes secondary workspace when both exist', async () => {
    const primary = await seedUser({ sapId: 'I300001' });
    const secondary = await seedUser({ sapId: 'I300002' });
    const priWsId = await seedWorkspace(primary.ID, { revision: 9, activeFile: 'zcl_primary.clas.abap' });
    await seedWorkspace(secondary.ID, { revision: 4, activeFile: 'zcl_secondary.clas.abap' });

    const res = await mergeAccounts(primary.uuid, secondary.uuid);
    expect(res.status).toBe('MERGED');
    expect(res.movedCounts.abapPlaygroundWorkspaces).toBe(0);

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const allRows = await SELECT.from(AbapPlaygroundWorkspaces)
      .columns('ID', 'user_ID', 'revision', 'activeFile');
    expect(allRows).toHaveLength(1);
    expect(allRows[0]).toEqual({
      ID: priWsId,
      user_ID: primary.ID,
      revision: 9,
      activeFile: 'zcl_primary.clas.abap',
    });
  });
});
