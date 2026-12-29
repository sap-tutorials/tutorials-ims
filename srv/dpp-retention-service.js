import cds from '@sap/cds';
import { executeAnonymizationCascade } from './lib/anonymization-cascade.js';
import { resolveSubjectKeys } from './lib/data-subject-resolver.js';
import { createAuditEmitter } from './lib/audit-event.js';

const LOG = cds.log('dpp-retention-service');

const DATA_SUBJECT_ROLE = 'Developer';
const DEFAULT_ORG_ATTRIBUTE_NAME = 'application';
const DEFAULT_ORG_ATTRIBUTE_VALUE = 'SAP_DEVELOPERS';

// Registry of retention-managed ILM objects exposed by /dpp/retention/iLMObjects.
// Covers the 11 genuine user-owned DataSubjectDetails entities plus
// AnalyticsQueryHistory (the 3rd baseline entity required by #977).
export const ILM_OBJECTS = {
  TaskRecords: {
    entityName: 'com.sap.developers.ims.TaskRecords',
    description: 'Tutorial, mission, and group completion records',
    referenceDates: [
      { referenceDateName: 'completionDate', referenceDateDescription: 'Completion Date' },
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'audit-only',
    dataSubjectField: 'user_ID',
  },
  AuthorAiRequests: {
    entityName: 'com.sap.developers.ims.AuthorAiRequests',
    description: 'Author AI assistance request logs',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'delete',
    dataSubjectField: 'authorId',
  },
  AnalyticsQueryHistory: {
    entityName: 'com.sap.developers.ims.AnalyticsQueryHistory',
    description: 'Admin analytics SQL query execution history (90-day retention)',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'delete',
    dataSubjectField: 'createdBy',
  },
  CodeCheckSubmissions: {
    entityName: 'com.sap.developers.ims.CodeCheckSubmissions',
    description: 'Learner AI code-check submissions',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  ValidateAnswerSubmissions: {
    entityName: 'com.sap.developers.ims.ValidateAnswerSubmissions',
    description: 'Learner AI free-text answer validation submissions',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  UserMetaData: {
    entityName: 'com.sap.developers.ims.UserMetaData',
    description: 'User key-value metadata records',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: null,
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  UserLearningPreferences: {
    entityName: 'com.sap.developers.ims.UserLearningPreferences',
    description: 'User learning and event region preferences',
    referenceDates: [
      { referenceDateName: 'modifiedAt', referenceDateDescription: 'Modified At' },
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'modifiedAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  PrizeRecords: {
    entityName: 'com.sap.developers.ims.PrizeRecords',
    description: 'User event prize records',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: null,
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  AccomplishmentRecords: {
    entityName: 'com.sap.developers.ims.AccomplishmentRecords',
    description: 'User awarded accomplishment records',
    referenceDates: [
      { referenceDateName: 'awardedAt', referenceDateDescription: 'Awarded At' },
    ],
    defaultRefDate: 'awardedAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  DeveloperEnvironmentTabs: {
    entityName: 'com.sap.developers.ims.DeveloperEnvironmentTabs',
    description: 'User developer environment tabs',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: null,
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  DeveloperEnvironmentLinks: {
    entityName: 'com.sap.developers.ims.DeveloperEnvironmentLinks',
    description: 'User developer environment links',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: null,
    cascade: 'delete',
    dataSubjectField: 'tab_ID',
  },
  SessionFavorites: {
    entityName: 'com.sap.developers.ims.SessionFavorites',
    description: 'User favorited event sessions',
    referenceDates: [
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'createdAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  DeveloperMemorySettings: {
    entityName: 'com.sap.developers.ims.DeveloperMemorySettings',
    description: 'User Joule Memory preferences',
    referenceDates: [
      { referenceDateName: 'modifiedAt', referenceDateDescription: 'Modified At' },
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'modifiedAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  DeveloperMemories: {
    entityName: 'com.sap.developers.ims.DeveloperMemories',
    description: 'User Joule Memory profile facts',
    referenceDates: [
      { referenceDateName: 'modifiedAt', referenceDateDescription: 'Modified At' },
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'modifiedAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
  },
  AbapPlaygroundWorkspaces: {
    entityName: 'com.sap.developers.ims.AbapPlaygroundWorkspaces',
    description: 'User persistent ABAP Cloud Playground workspaces',
    referenceDates: [
      { referenceDateName: 'lastAccessedAt', referenceDateDescription: 'Last Accessed At' },
      { referenceDateName: 'modifiedAt', referenceDateDescription: 'Modified At' },
      { referenceDateName: 'createdAt', referenceDateDescription: 'Created At' },
    ],
    defaultRefDate: 'lastAccessedAt',
    cascade: 'delete',
    dataSubjectField: 'user_ID',
    // HANA-safe scalar columns only — never select bundleGzip BLOB via CDS QL
    selectColumns: ['ID', 'user_ID', 'lastAccessedAt', 'modifiedAt', 'createdAt'],
  },
};

const I18N_BUNDLE = [
  'EARLIEST_DESTRUCTION_DATE=Earliest Destruction Date',
  'LATEST_DESTRUCTION_DATE=Latest Destruction Date',
  'RECORD_BLOCKED=Record Blocked',
  'INFORMATION_DATA_SUBJECT_DETAILS=Data Subject Details',
  'INFORMATION_DETAILS=Personal Data Details',
].join('\n') + '\n';

function buildBaseUrl(req) {
  if (cds.env.app?.url) return cds.env.app.url.replace(/\/$/, '');
  const vcap = process.env.VCAP_APPLICATION && JSON.parse(process.env.VCAP_APPLICATION);
  if (vcap?.application_uris?.[0]) {
    return `https://${vcap.application_uris[0].replace(/^https?:\/\//, '')}`;
  }
  const httpReq = req?._req || req?.req;
  if (httpReq?.get) {
    const protocol = httpReq.protocol || 'https';
    return `${protocol}://${httpReq.get('host')}`;
  }
  return 'http://localhost:4004';
}

function todayDateStr() {
  return new Date().toISOString().substring(0, 10);
}

function toDateStr(dateLike) {
  if (!dateLike) return todayDateStr();
  const parsed = new Date(dateLike);
  if (Number.isNaN(parsed.getTime())) return todayDateStr();
  return parsed.toISOString().substring(0, 10);
}

function isFutureDate(dateLike) {
  const target = toDateStr(dateLike);
  return target > todayDateStr();
}

export default class DppRetentionService extends cds.ApplicationService {
  async init() {
    const { iLMObjects } = this.entities;

    // Handle /dpp/retention/iLMObjects/<name>/isILMObjectEnabled check endpoint
    this.prepend(() =>
      this.on('READ', iLMObjects, async (req, next) => {
        const keyFromData = req.data?.iLMObjectName ?? req.params?.[0]?.iLMObjectName ?? req.params?.[0];
        const selectCols = req.query?.SELECT?.columns;
        const asksEnabledOnly =
          Array.isArray(selectCols) &&
          selectCols.some((c) => c?.ref?.[0] === 'isILMObjectEnabled');
        if (keyFromData && asksEnabledOnly) {
          if (!ILM_OBJECTS[keyFromData]) {
            return req.reject(404, `Unknown ILM object: ${keyFromData}`);
          }
          return { isILMObjectEnabled: true };
        }
        return next();
      })
    );

    // Handle GET /dpp/retention/iLMObjects discovery endpoint
    this.on('READ', iLMObjects, async (req) => {
      const keyName = req.data?.iLMObjectName ?? req.params?.[0]?.iLMObjectName ?? req.params?.[0];
      if (keyName) {
        if (!ILM_OBJECTS[keyName]) {
          return req.reject(404, `Unknown ILM object: ${keyName}`);
        }
        return this._buildILMObjectDescriptor(keyName, ILM_OBJECTS[keyName], req);
      }

      const list = Object.entries(ILM_OBJECTS).map(([name, meta]) =>
        this._buildILMObjectDescriptor(name, meta, req)
      );
      return req.reply(list);
    });

    // Handle GET /dpp/retention/i18n-files and /dpp/retention/i18n-files/<file>
    this.on('READ', this.entities['i18n-files'], async (req) => {
      const file = req.data?.file ?? req.params?.[0]?.file ?? req.params?.[0];
      if (!file) {
        return [
          { file: 'i18n.properties' },
          { file: 'i18n_en.properties' },
          { file: 'i18n_de.properties' },
          { file: 'i18n_fr.properties' },
          { file: 'i18n_es.properties' },
        ];
      }
      if (req.res?.set && req.res?.end) {
        req.res.set('Content-Type', 'text/plain');
        req.res.set('Content-disposition', `attachment; filename=${file}`);
        req.res.status(200);
        req.res.end(I18N_BUNDLE);
        return;
      }
      return { file, content: I18N_BUNDLE };
    });

    // Validate iLMObjectName and dataSubjectRoleName on retention actions
    this.before('*', (req) => {
      if (req.data?.iLMObjectName && !ILM_OBJECTS[req.data.iLMObjectName]) {
        return req.error({
          status: 400,
          code: 'ILM_OBJECT_DOES_NOT_EXIST',
          message: `ILM_OBJECT_DOES_NOT_EXIST: ${req.data.iLMObjectName}`,
          target: 'iLMObjectName',
          args: [req.data.iLMObjectName],
        });
      }
      if (
        req.data?.dataSubjectRoleName &&
        req.data.dataSubjectRoleName !== DATA_SUBJECT_ROLE
      ) {
        return req.error({
          status: 400,
          code: 'DATA_SUBJECT_ROLE_NOT_EXISTING',
          message: `Unsupported dataSubjectRoleName: ${req.data.dataSubjectRoleName}`,
          target: 'dataSubjectRoleName',
        });
      }
    });

    this.on('organizationAttributeValues', () => [{
      organizationAttributeValue: DEFAULT_ORG_ATTRIBUTE_VALUE,
      organizationAttributeValueDescription: 'SAP Developer Tutorials',
    }]);
    this.on('dataSubjectEndOfBusiness', this._onDataSubjectEndOfBusiness.bind(this));
    this.on('dataSubjectOrganizationAttributeValues', this._onDataSubjectOrgAttributeValues.bind(this));
    this.on('dataSubjectLatestRetentionStartDates', this._onDataSubjectLatestRetentionStartDates.bind(this));
    this.on('dataSubjectILMObjectInstanceBlocking', this._onDataSubjectILMObjectInstanceBlocking.bind(this));
    this.on('dataSubjectsILMObjectInstancesDestroying', this._onDataSubjectsILMObjectInstancesDestroying.bind(this));
    this.on('dataSubjectBlocking', this._onDataSubjectBlocking.bind(this));
    this.on('dataSubjectBlockingAsyncCallback', this._onDataSubjectBlockingAsyncCallback.bind(this));
    this.on('dataSubjectsDestroying', this._onDataSubjectsDestroying.bind(this));
    this.on('dataSubjectsEndOfResidence', this._onDataSubjectsEndOfResidence.bind(this));
    this.on('dataSubjectsEndOfResidenceConfirmation', this._onDataSubjectsEndOfResidenceConfirmation.bind(this));
    this.on('dataSubjectInformation', this._onDataSubjectInformation.bind(this));

    return super.init();
  }

  _buildILMObjectDescriptor(name, meta, req) {
    return {
      iLMObjectName: name,
      iLMObjectType: 'Transaction',
      iLMObjectDescription: meta.description,
      iLMObjectBaseURL: buildBaseUrl(req),
      iLMObjectCheckEndPoint: `${this.path}/iLMObjects/${name}/isILMObjectEnabled`,
      organizationAttributeName: DEFAULT_ORG_ATTRIBUTE_NAME,
      referenceDates: meta.referenceDates,
      dataSubjectBlockingConfiguration: {
        dataSubjectEndOfBusinessEndPoint: `${this.path}/dataSubjectEndOfBusiness`,
        dataSubjectOrganizationAttributesEndPoint: `${this.path}/dataSubjectOrganizationAttributeValues`,
        dataSubjectLastRetentionStartDatesEndPoint: `${this.path}/dataSubjectLatestRetentionStartDates`,
        dataSubjectsEndOfResidenceEndPoint: `${this.path}/dataSubjectsEndOfResidence`,
        dataSubjectsEndOfResidenceConfirmationEndPoint: `${this.path}/dataSubjectsEndOfResidenceConfirmation`,
        dataSubjectILMObjectBlockingEndPoint: `${this.path}/dataSubjectILMObjectInstanceBlocking`,
        dataSubjectsILMObjectDestroyingEndPoint: `${this.path}/dataSubjectsILMObjectInstancesDestroying`,
      },
      dataSubjectRoles: [{ dataSubjectRoleName: DATA_SUBJECT_ROLE }],
    };
  }

  async _findUser(dataSubjectId) {
    if (!dataSubjectId) return null;
    const { Users } = cds.entities('com.sap.developers.ims');
    let user = await SELECT.one.from(Users).where({ ID: dataSubjectId });
    if (!user) {
      user = await SELECT.one.from(Users).where({ uuid: dataSubjectId });
    }
    if (!user) {
      user = await SELECT.one.from(Users).where({ sapId: dataSubjectId });
    }
    return user ?? null;
  }

  async _resolveEntityFilter(iLMObjectName, dataSubjectId, userRow = null) {
    const meta = ILM_OBJECTS[iLMObjectName];
    if (!meta) return null;
    const user = userRow ?? (await this._findUser(dataSubjectId));

    if (meta.dataSubjectField === 'tab_ID') {
      const ownerId = user?.ID ?? dataSubjectId;
      const tabs = await SELECT.from('com.sap.developers.ims.DeveloperEnvironmentTabs')
        .columns('ID')
        .where({ user_ID: ownerId });
      const tabIds = tabs.map((t) => t.ID);
      if (!tabIds.length) return { column: 'tab_ID', values: [] };
      return { column: 'tab_ID', values: tabIds };
    }

    if (meta.dataSubjectField === 'authorId') {
      if (user) {
        const resolved = await resolveSubjectKeys(user, {
          entityName: meta.entityName,
          dataSubjectField: 'authorId',
        });
        const values = [...new Set([...(resolved?.values ?? []), dataSubjectId].filter(Boolean))];
        return { column: 'authorId', values, userIdFallback: user.ID };
      }
      return { column: 'authorId', values: [dataSubjectId].filter(Boolean) };
    }

    if (meta.dataSubjectField === 'createdBy') {
      const values = [
        ...new Set([dataSubjectId, user?.ID, user?.sapId, user?.uuid, user?.email].filter(Boolean)),
      ];
      return { column: 'createdBy', values };
    }

    const ownerId = user?.ID ?? dataSubjectId;
    return { column: meta.dataSubjectField, values: [ownerId].filter(Boolean) };
  }

  async _selectEntityRowsForSubject(iLMObjectName, dataSubjectId, columns = ['*']) {
    const meta = ILM_OBJECTS[iLMObjectName];
    if (!meta) return [];
    const effectiveColumns =
      columns.length === 1 && columns[0] === '*' && Array.isArray(meta.selectColumns)
        ? meta.selectColumns
        : columns;
    const user = await this._findUser(dataSubjectId);
    const filter = await this._resolveEntityFilter(iLMObjectName, dataSubjectId, user);
    if (!filter || !filter.values?.length) return [];

    if (iLMObjectName === 'AuthorAiRequests' && filter.userIdFallback) {
      const byAuthor = await SELECT.from(meta.entityName)
        .columns(effectiveColumns)
        .where({ authorId: { in: filter.values } });
      const byUser = await SELECT.from(meta.entityName)
        .columns(effectiveColumns)
        .where({ user_ID: filter.userIdFallback });
      const seen = new Set();
      const merged = [];
      for (const row of [...byAuthor, ...byUser]) {
        const key = row.ID ?? JSON.stringify(row);
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(row);
        }
      }
      return merged;
    }

    return SELECT.from(meta.entityName)
      .columns(effectiveColumns)
      .where({ [filter.column]: { in: filter.values } });
  }

  async _getLatestReferenceDateForSubject(iLMObjectName, dataSubjectId, requestedRefDate) {
    const meta = ILM_OBJECTS[iLMObjectName];
    const rows = await this._selectEntityRowsForSubject(iLMObjectName, dataSubjectId);
    if (!rows.length) return { count: 0, latestDate: null };

    const refField = requestedRefDate || meta.defaultRefDate;
    let latestMs = null;
    for (const r of rows) {
      const candidate =
        (refField && r[refField]) ?? r.completionDate ?? r.awardedAt ?? r.modifiedAt ?? r.createdAt;
      if (candidate) {
        const ms = new Date(candidate).getTime();
        if (!Number.isNaN(ms) && (latestMs === null || ms > latestMs)) {
          latestMs = ms;
        }
      }
    }

    // Fallback to parent Users timestamps for child tables without managed timestamps
    if (latestMs === null) {
      const user = await this._findUser(dataSubjectId);
      const fallback = user?.modifiedAt ?? user?.createdAt ?? new Date().toISOString();
      const ms = new Date(fallback).getTime();
      if (!Number.isNaN(ms)) latestMs = ms;
    }

    return {
      count: rows.length,
      latestDate: latestMs !== null ? new Date(latestMs).toISOString() : new Date().toISOString(),
    };
  }

  async _onDataSubjectEndOfBusiness(req) {
    const { iLMObjectName, dataSubjectId } = req.data;
    const { count, latestDate } = await this._getLatestReferenceDateForSubject(
      iLMObjectName,
      dataSubjectId
    );
    if (count === 0 || !latestDate) {
      if (req.res) req.res.statusCode = 204;
      return;
    }
    const expired = new Date().toISOString() >= new Date(latestDate).toISOString();
    return {
      dataSubjectExpired: expired,
      dataSubjectNotExpiredReason: expired
        ? ''
        : `Developer ${dataSubjectId} has active ${iLMObjectName} business until ${latestDate}`,
    };
  }

  async _onDataSubjectOrgAttributeValues(req) {
    const { iLMObjectName, dataSubjectId } = req.data;
    const rows = await this._selectEntityRowsForSubject(iLMObjectName, dataSubjectId);
    if (!rows.length) {
      if (req.res) req.res.statusCode = 204;
      return;
    }
    return [{ organizationAttributeValue: DEFAULT_ORG_ATTRIBUTE_VALUE }];
  }

  async _onDataSubjectLatestRetentionStartDates(req) {
    const { iLMObjectName, dataSubjectId, referenceDateName, retentionSet = [] } = req.data;
    const { count, latestDate } = await this._getLatestReferenceDateForSubject(
      iLMObjectName,
      dataSubjectId,
      referenceDateName
    );
    if (count === 0 || !latestDate) {
      if (req.res) req.res.statusCode = 204;
      return;
    }
    const formatted = new Date(latestDate).toISOString().substring(0, 19);
    const list = (retentionSet.length ? retentionSet : [{ retentionSetId: 'default' }]).map(
      (rule) => ({
        retentionSetId: rule.retentionSetId,
        retentionStartDate: formatted,
      })
    );
    return req.reply(list);
  }

  async _upsertRetentionState({
    iLMObjectName,
    dataSubjectId,
    dataSubjectRoleName = DATA_SUBJECT_ROLE,
    dppBlockingDate,
    ilmEarliestDestructionDate,
    blockedRecordCount,
  }) {
    const { DpiRetentionStates } = cds.entities('com.sap.developers.ims');
    const existing = await SELECT.one
      .from(DpiRetentionStates)
      .where({ iLMObjectName, dataSubjectId });
    const now = new Date().toISOString();
    if (existing) {
      await UPDATE(DpiRetentionStates)
        .set({
          dataSubjectRoleName,
          dppBlockingDate,
          ilmEarliestDestructionDate,
          blockedRecordCount,
          updatedAt: now,
        })
        .where({ iLMObjectName, dataSubjectId });
    } else {
      await INSERT.into(DpiRetentionStates).entries({
        iLMObjectName,
        dataSubjectId,
        dataSubjectRoleName,
        dppBlockingDate,
        ilmEarliestDestructionDate,
        blockedRecordCount,
        updatedAt: now,
      });
    }
  }

  async _destroyILMObjectInstancesForSubject(iLMObjectName, dataSubjectId) {
    const meta = ILM_OBJECTS[iLMObjectName];
    if (!meta) return 0;
    const user = await this._findUser(dataSubjectId);
    const filter = await this._resolveEntityFilter(iLMObjectName, dataSubjectId, user);
    if (!filter || !filter.values?.length) return 0;

    const rows = await this._selectEntityRowsForSubject(iLMObjectName, dataSubjectId);
    if (!rows.length) return 0;

    if (meta.cascade === 'audit-only') {
      await UPDATE.entity(meta.entityName)
        .where({ [filter.column]: { in: filter.values } })
        .set({ createdBy: 'ANONYMIZED', modifiedBy: 'ANONYMIZED' });
    } else {
      await DELETE.from(meta.entityName).where({ [filter.column]: { in: filter.values } });
      if (iLMObjectName === 'AuthorAiRequests' && filter.userIdFallback) {
        await DELETE.from(meta.entityName).where({ user_ID: filter.userIdFallback });
      }
    }

    const { DpiRetentionStates } = cds.entities('com.sap.developers.ims');
    await DELETE.from(DpiRetentionStates).where({
      iLMObjectName,
      dataSubjectId: { in: [dataSubjectId, user?.ID].filter(Boolean) },
    });

    return rows.length;
  }

  async _onDataSubjectILMObjectInstanceBlocking(req) {
    const { iLMObjectName, dataSubjectRoleName, dataSubjectId, maxDeletionDate } = req.data;
    const rows = await this._selectEntityRowsForSubject(iLMObjectName, dataSubjectId);
    if (!rows.length) {
      if (req.res) req.res.statusCode = 204;
      return;
    }

    const user = await this._findUser(dataSubjectId);
    const canonicalSubjectId = user?.ID ?? dataSubjectId;

    if (isFutureDate(maxDeletionDate)) {
      await this._upsertRetentionState({
        iLMObjectName,
        dataSubjectId: canonicalSubjectId,
        dataSubjectRoleName: dataSubjectRoleName || DATA_SUBJECT_ROLE,
        dppBlockingDate: todayDateStr(),
        ilmEarliestDestructionDate: toDateStr(maxDeletionDate),
        blockedRecordCount: rows.length,
      });
    } else {
      await this._destroyILMObjectInstancesForSubject(iLMObjectName, canonicalSubjectId);
    }

    if (req.res?.status) req.res.status(200);
    return rows.length;
  }

  async _onDataSubjectsILMObjectInstancesDestroying(req) {
    const { iLMObjectName } = req.data;
    const { DpiRetentionStates } = cds.entities('com.sap.developers.ims');
    const dueStates = await SELECT.from(DpiRetentionStates).where({
      iLMObjectName,
      ilmEarliestDestructionDate: { '<=': todayDateStr() },
    });

    let destroyedCount = 0;
    for (const state of dueStates) {
      destroyedCount += await this._destroyILMObjectInstancesForSubject(
        iLMObjectName,
        state.dataSubjectId
      );
      await DELETE.from(DpiRetentionStates).where({
        iLMObjectName,
        dataSubjectId: state.dataSubjectId,
      });
    }

    if (req.res) req.res.statusCode = 202;
    return `Processed ${destroyedCount} ${iLMObjectName} records`;
  }

  async _executeSubjectDestruction(user, req) {
    await executeAnonymizationCascade(user, cds.db);

    const { PrivacyProtectionActions, DpiRetentionStates } = cds.entities(
      'com.sap.developers.ims'
    );
    if (PrivacyProtectionActions) {
      const now = new Date().toISOString();
      await INSERT.into(PrivacyProtectionActions).entries({
        userUuid: user.uuid ?? user.ID,
        actionType: 'ANONYMIZE',
        requestedAt: now,
        completedAt: now,
        status: 'COMPLETED',
        dsrRequestNumber: 'DPI-RETENTION',
        createdBy: req?.user?.id ?? 'dpi-retention',
      });
    }
    if (DpiRetentionStates) {
      await DELETE.from(DpiRetentionStates).where({ dataSubjectId: user.ID });
    }

    const auditBinding = await cds.connect.to('audit-log').catch(() => null);
    const audit = createAuditEmitter(auditBinding, LOG);
    await audit('DataSubjectDestruction', {
      subjectId: user.ID,
      by: req?.user?.id ?? 'dpi-retention',
    });
  }

  async _onDataSubjectBlocking(req) {
    const { dataSubjectRoleName, dataSubjectId, maxDeletionDate } = req.data;
    const user = await this._findUser(dataSubjectId);
    if (!user) {
      if (req.res) req.res.statusCode = 204;
      return;
    }

    if (isFutureDate(maxDeletionDate)) {
      await this._upsertRetentionState({
        iLMObjectName: 'Users',
        dataSubjectId: user.ID,
        dataSubjectRoleName: dataSubjectRoleName || DATA_SUBJECT_ROLE,
        dppBlockingDate: todayDateStr(),
        ilmEarliestDestructionDate: toDateStr(maxDeletionDate),
        blockedRecordCount: 1,
      });

      const auditBinding = await cds.connect.to('audit-log').catch(() => null);
      const audit = createAuditEmitter(auditBinding, LOG);
      await audit('DataSubjectBlocked', {
        subjectId: user.ID,
        maxDeletionDate: toDateStr(maxDeletionDate),
        by: req?.user?.id ?? 'dpi-retention',
      });
    } else {
      await this._executeSubjectDestruction(user, req);
    }

    if (req.res?.status) req.res.status(200);
    return '1';
  }

  async _onDataSubjectBlockingAsyncCallback(req) {
    const { requestId, status, requestType } = req.data;
    LOG.info('Received DPI async callback', { requestId, status, requestType });
    if (req.res?.status) req.res.status(200);
    return 'OK';
  }

  async _onDataSubjectsDestroying(req) {
    const { DpiRetentionStates } = cds.entities('com.sap.developers.ims');
    const dueUsers = await SELECT.from(DpiRetentionStates).where({
      iLMObjectName: 'Users',
      ilmEarliestDestructionDate: { '<=': todayDateStr() },
    });

    let destroyed = 0;
    for (const state of dueUsers) {
      const user = await this._findUser(state.dataSubjectId);
      if (user) {
        await this._executeSubjectDestruction(user, req);
        destroyed += 1;
      } else {
        await DELETE.from(DpiRetentionStates).where({
          iLMObjectName: 'Users',
          dataSubjectId: state.dataSubjectId,
        });
      }
    }

    if (req.res) req.res.statusCode = 200;
    return `Destroyed ${destroyed} records`;
  }

  _extractLatestCutoff(referenceDates = []) {
    let cutoff = null;
    for (const ref of referenceDates) {
      for (const orgSet of ref.organizationAttributeResidenceSet ?? []) {
        for (const resSet of orgSet.residenceSet ?? []) {
          if (resSet.retentionStartDate) {
            const ts = new Date(resSet.retentionStartDate).toISOString();
            if (!cutoff || ts > cutoff) cutoff = ts;
          }
        }
      }
    }
    return cutoff;
  }

  async _onDataSubjectsEndOfResidence(req) {
    const { iLMObjectName, referenceDates = [] } = req.data;
    const meta = ILM_OBJECTS[iLMObjectName];
    const cutoff = this._extractLatestCutoff(referenceDates) ?? new Date().toISOString();

    const allRows = Array.isArray(meta.selectColumns)
      ? await SELECT.from(meta.entityName).columns(meta.selectColumns)
      : await SELECT.from(meta.entityName);
    const bySubject = new Map();
    for (const row of allRows) {
      const subjectId = row[meta.dataSubjectField] ?? row.user_ID;
      if (!subjectId) continue;
      const dateStr =
        (meta.defaultRefDate && row[meta.defaultRefDate]) ??
        row.completionDate ??
        row.awardedAt ??
        row.modifiedAt ??
        row.createdAt ??
        '1970-01-01T00:00:00.000Z';
      const prev = bySubject.get(subjectId);
      if (!prev || dateStr > prev) {
        bySubject.set(subjectId, dateStr);
      }
    }

    const success = [];
    const nonConfirmCondition = [];
    for (const [subjectId, maxDate] of bySubject.entries()) {
      if (new Date(maxDate).toISOString() < cutoff) {
        success.push({ dataSubjectId: String(subjectId) });
      } else {
        nonConfirmCondition.push({ dataSubjectId: String(subjectId) });
      }
    }

    return { success, nonConfirmCondition };
  }

  async _onDataSubjectsEndOfResidenceConfirmation(req) {
    const { iLMObjectName, dataSubjects = [], referenceDates = [] } = req.data;
    if (!dataSubjects.length) return [];
    const cutoff = this._extractLatestCutoff(referenceDates) ?? new Date().toISOString();

    const confirmed = [];
    for (const ds of dataSubjects) {
      const id = ds.dataSubjectId;
      if (!id) continue;
      const { count, latestDate } = await this._getLatestReferenceDateForSubject(iLMObjectName, id);
      if (count === 0 || !latestDate || new Date(latestDate).toISOString() < cutoff) {
        confirmed.push({ dataSubjectId: id });
      }
    }
    return req.reply(confirmed);
  }

  async _onDataSubjectInformation(req) {
    const { dataSubjects = [] } = req.data;
    const ids = dataSubjects.map((d) => d.dataSubjectId).filter(Boolean);
    if (!ids.length) return req.reply([]);

    const { Users } = cds.entities('com.sap.developers.ims');
    const users = await SELECT.from(Users)
      .columns('ID', 'email', 'displayName', 'firstName', 'lastName')
      .where({ ID: { in: ids } });

    const info = users.map((u) => ({
      dataSubjectId: u.ID,
      emailId: u.email ?? '',
      name:
        u.displayName ??
        ([u.firstName, u.lastName].filter(Boolean).join(' ') || u.ID),
    }));
    return req.reply(info);
  }
}
