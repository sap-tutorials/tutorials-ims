// #977 — Unit tests for custom BTP DPI services:
//   - sap.dpp.InformationService (/dpp/information)
//   - sap.ilm.RetentionService   (/dpp/retention)

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { _resetPlanForTest } from '../../srv/lib/anonymization-cascade.js';
import DppInformationService from '../../srv/dpp-information-service.js';
import DppRetentionService, { ILM_OBJECTS } from '../../srv/dpp-retention-service.js';

let db;
let infoSrv;
let retSrv;

const NS = 'com.sap.developers.ims';

beforeAll(async () => {
  process.env.PRINCIPAL_FINGERPRINT_KEYRING ??= JSON.stringify({
    active: 'k1',
    keys: { k1: Buffer.alloc(32, 7).toString('base64') },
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
  // Stop CAP queue/scheduling work before SQLite closes, so no background
  // console RPC reaches a Vitest worker after its environment is torn down.
  await cds.emit('shutdown');
  await cds.db?.disconnect();
});

beforeEach(async () => {
  _resetPlanForTest();
  const entities = cds.entities(NS);
  for (const name of [
    'DpiRetentionStates',
    'PrivacyProtectionActions',
    'DeveloperEnvironmentLinks',
    'DeveloperEnvironmentTabs',
    'CodeCheckSubmissions',
    'ValidateAnswerSubmissions',
    'AuthorAiRequests',
    'AnalyticsQueryHistory',
    'TaskRecords',
    'UserMetaData',
    'UserLearningPreferences',
    'PrizeRecords',
    'AccomplishmentRecords',
    'SessionFavorites',
    'Users',
  ]) {
    if (entities[name]) {
      await DELETE.from(entities[name]);
    }
  }
});

async function seedSubjectFixture(userId = 'dpi-user-1') {
  const entities = cds.entities(NS);
  await INSERT.into(entities.Users).entries({
    ID: userId,
    uuid: '11111111-2222-3333-4444-555555555555',
    sapId: 'I809999',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    displayName: 'Ada Lovelace',
    githubLogin: 'ada-lovelace',
  });

  await INSERT.into(entities.TaskRecords).entries({
    ID: 'tr-1',
    user_ID: userId,
    taskLegacyId: 101,
    taskType: 'TUTORIAL',
    status: 'COMPLETED',
    progress: 100,
    completionDate: '2025-01-15T10:00:00.000Z',
    createdAt: '2025-01-15T10:00:00.000Z',
    createdBy: 'I809999',
    modifiedBy: 'I809999',
  });

  await INSERT.into(entities.CodeCheckSubmissions).entries({
    ID: 'cc-1',
    user_ID: userId,
    tutorialSlug: 'cap-basics',
    stepNumber: 1,
    submittedCode: 'const x = 42;',
    verdict: 'pass',
    createdAt: '2025-01-10T10:00:00.000Z',
  });

  await INSERT.into(entities.AuthorAiRequests).entries({
    ID: 'ai-1',
    authorId: 'I809999',
    user_ID: userId,
    feature: 'os-variants',
    sourceMarkdown: '# Step 1',
    variants: '[]',
    createdAt: '2025-01-12T10:00:00.000Z',
  });

  await INSERT.into(entities.DeveloperEnvironmentTabs).entries({
    ID: 'tab-1',
    user_ID: userId,
    tabName: 'BTP Links',
    tabOrder: 1,
  });

  await INSERT.into(entities.DeveloperEnvironmentLinks).entries({
    ID: 'link-1',
    tab_ID: 'tab-1',
    title: 'Cockpit',
    url: 'https://cockpit.btp.cloud.sap',
    linkOrder: 1,
  });
}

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

describe('sap.ilm.RetentionService (/dpp/retention)', () => {
  it('rejects unauthenticated calls with 401 (@requires enforced)', async () => {
    await expect(retSrv.run(SELECT.from(retSrv.entities.iLMObjects))).rejects.toMatchObject({
      code: 401,
    });
    await expect(infoSrv.run(SELECT.from(infoSrv.entities.Users))).rejects.toMatchObject({
      code: 401,
    });
    await expect(retSrv.send('organizationAttributeValues', {})).rejects.toMatchObject({
      code: 401,
    });
  });

  it('organizationAttributeValues returns subject-independent value help', async () => {
    const result = await asDpiAdmin(retSrv, (tx) => tx.send('organizationAttributeValues', {}));
    expect(result).toEqual([{
      organizationAttributeValue: 'SAP_DEVELOPERS',
      organizationAttributeValueDescription: 'SAP Developer Tutorials',
    }]);
  });

  it('READ iLMObjects returns all 12 retention-managed ILM objects including #977 baselines', async () => {
    const res = await asDpiAdmin(retSrv, (tx) => tx.run(SELECT.from(retSrv.entities.iLMObjects)));
    expect(Array.isArray(res)).toBe(true);
    const names = res.map((o) => o.iLMObjectName);
    expect(names).toContain('TaskRecords');
    expect(names).toContain('AuthorAiRequests');
    expect(names).toContain('AnalyticsQueryHistory');
    expect(names.length).toBe(Object.keys(ILM_OBJECTS).length);
    for (const obj of res) {
      expect(obj.iLMObjectType).toBe('Transaction');
      expect(obj.dataSubjectBlockingConfiguration.dataSubjectEndOfBusinessEndPoint).toBe(
        '/dpp/retention/dataSubjectEndOfBusiness'
      );
      expect(obj.dataSubjectRoles).toEqual([{ dataSubjectRoleName: 'Developer' }]);
    }
  });

  it('READ i18n-files returns properties file list and text bundle', async () => {
    const files = await asDpiAdmin(retSrv, (tx) =>
      tx.run(SELECT.from(retSrv.entities['i18n-files']))
    );
    expect(files.map((f) => f.file)).toContain('i18n.properties');
  });

  it('dataSubjectInformation returns display name and email for requested Users', async () => {
    await seedSubjectFixture('dpi-user-info');
    const info = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectInformation', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
        dataSubjects: [{ dataSubjectId: 'dpi-user-info' }],
      })
    );
    expect(info).toEqual([
      {
        dataSubjectId: 'dpi-user-info',
        emailId: 'ada@example.com',
        name: 'Ada Lovelace',
      },
    ]);
  });

  it('dataSubjectEndOfBusiness and dataSubjectLatestRetentionStartDates report business timestamps', async () => {
    await seedSubjectFixture('dpi-user-eob');

    const eob = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectEndOfBusiness', {
        applicationName: 'tutorials',
        iLMObjectName: 'TaskRecords',
        dataSubjectRoleName: 'Developer',
        dataSubjectId: 'dpi-user-eob',
      })
    );
    expect(eob.dataSubjectExpired).toBe(true);
    expect(eob.dataSubjectNotExpiredReason).toBe('');

    const startDates = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectLatestRetentionStartDates', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
        dataSubjectId: 'dpi-user-eob',
        organizationAttributeName: 'application',
        organizationAttributeValue: 'SAP_DEVELOPERS',
        referenceDateName: 'completionDate',
        iLMObjectName: 'TaskRecords',
        retentionSet: [{ retentionSetId: 'rs-1', conditionSet: [] }],
      })
    );
    expect(startDates).toEqual([
      {
        retentionSetId: 'rs-1',
        retentionStartDate: '2025-01-15T10:00:00',
      },
    ]);
  });

  it('dataSubjectsEndOfResidence and Confirmation classify subjects against retentionStartDate', async () => {
    await seedSubjectFixture('dpi-user-res');

    const res = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectsEndOfResidence', {
        applicationName: 'tutorials',
        iLMObjectName: 'TaskRecords',
        dataSubjectRoleName: 'Developer',
        referenceDates: [
          {
            referenceDateName: 'completionDate',
            organizationAttributeResidenceSet: [
              {
                organizationAttributeName: 'application',
                organizationAttributeValue: 'SAP_DEVELOPERS',
                residenceSet: [{ retentionStartDate: '2026-01-01T00:00:00Z', conditionSet: [] }],
              },
            ],
          },
        ],
      })
    );
    expect(res.success).toEqual([{ dataSubjectId: 'dpi-user-res' }]);
    expect(res.nonConfirmCondition).toEqual([]);

    const confirmed = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectsEndOfResidenceConfirmation', {
        applicationName: 'tutorials',
        iLMObjectName: 'TaskRecords',
        dataSubjectRoleName: 'Developer',
        dataSubjects: [{ dataSubjectId: 'dpi-user-res' }, { dataSubjectId: 'user-with-no-rows' }],
        referenceDates: [
          {
            referenceDateName: 'completionDate',
            organizationAttributeResidenceSet: [
              {
                organizationAttributeName: 'application',
                organizationAttributeValue: 'SAP_DEVELOPERS',
                residenceSet: [{ retentionStartDate: '2026-01-01T00:00:00Z', conditionSet: [] }],
              },
            ],
          },
        ],
      })
    );
    expect(confirmed).toEqual([
      { dataSubjectId: 'dpi-user-res' },
      { dataSubjectId: 'user-with-no-rows' },
    ]);
  });

  it('blocks ILM object instances with future maxDeletionDate and surfaces blocking dates in InformationService', async () => {
    await seedSubjectFixture('dpi-user-block');

    const count = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectILMObjectInstanceBlocking', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
        iLMObjectName: 'CodeCheckSubmissions',
        dataSubjectId: 'dpi-user-block',
        maxDeletionDate: '2099-12-31',
      })
    );
    expect(count).toBe(1);

    const rows = await asDpiAdmin(infoSrv, (tx) =>
      tx.run(SELECT.from(infoSrv.entities.CodeCheckSubmissions).where({ ID: 'cc-1' }))
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].dppBlockingDate).toBeTruthy();
    expect(rows[0].ilmEarliestDestructionDate).toBe('2099-12-31');
  });

  it('destroys blocked DataSubjects via executeAnonymizationCascade (preserving anonymized TaskRecords)', async () => {
    await seedSubjectFixture('dpi-user-destroy');

    // Block with past maxDeletionDate triggers immediate cascade destruction
    const res = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectBlocking', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
        dataSubjectId: 'dpi-user-destroy',
        maxDeletionDate: '2020-01-01',
      })
    );
    expect(res).toBe('1');

    const entities = cds.entities(NS);
    const userAfter = await SELECT.one.from(entities.Users).where({ ID: 'dpi-user-destroy' });
    expect(userAfter.sapId).toBeNull();
    expect(userAfter.email).toBeNull();
    expect(userAfter.displayName).toBe('ANONYMIZED');
    expect(userAfter.anonymizedAt).toBeTruthy();

    // TaskRecords preserved with anonymized audit fields
    const trAfter = await SELECT.one.from(entities.TaskRecords).where({ ID: 'tr-1' });
    expect(trAfter).toBeTruthy();
    expect(trAfter.createdBy).toBe('ANONYMIZED');
    expect(trAfter.modifiedBy).toBe('ANONYMIZED');

    // Detail rows cascade-deleted (including authorId-keyed AuthorAiRequests and nested Links)
    const ccAfter = await SELECT.from(entities.CodeCheckSubmissions).where({ ID: 'cc-1' });
    const aiAfter = await SELECT.from(entities.AuthorAiRequests).where({ ID: 'ai-1' });
    const linksAfter = await SELECT.from(entities.DeveloperEnvironmentLinks).where({ ID: 'link-1' });
    expect(ccAfter).toHaveLength(0);
    expect(aiAfter).toHaveLength(0);
    expect(linksAfter).toHaveLength(0);

    // PrivacyProtectionActions audit record created
    const auditRows = await SELECT.from(entities.PrivacyProtectionActions).where({
      userUuid: '11111111-2222-3333-4444-555555555555',
    });
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].actionType).toBe('ANONYMIZE');
    expect(auditRows[0].dsrRequestNumber).toBe('DPI-RETENTION');
  });

  it('dataSubjectsDestroying destroys blocked users whose earliest destruction date has arrived', async () => {
    await seedSubjectFixture('dpi-user-scheduled');
    const entities = cds.entities(NS);

    // Block with a future date first
    await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectBlocking', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
        dataSubjectId: 'dpi-user-scheduled',
        maxDeletionDate: '2099-12-31',
      })
    );

    // Fast-forward the stored ilmEarliestDestructionDate to the past
    await UPDATE(entities.DpiRetentionStates)
      .set({ ilmEarliestDestructionDate: '2020-01-01' })
      .where({ iLMObjectName: 'Users', dataSubjectId: 'dpi-user-scheduled' });

    const msg = await asDpiAdmin(retSrv, (tx) =>
      tx.send('dataSubjectsDestroying', {
        applicationName: 'tutorials',
        dataSubjectRoleName: 'Developer',
      })
    );
    expect(msg).toBe('Destroyed 1 records');

    const userAfter = await SELECT.one.from(entities.Users).where({ ID: 'dpi-user-scheduled' });
    expect(userAfter.displayName).toBe('ANONYMIZED');
    expect(userAfter.anonymizedAt).toBeTruthy();
  });
});
