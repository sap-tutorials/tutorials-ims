import cds from '@sap/cds';
import { createAuditEmitter } from './lib/audit-event.js';

const LOG = cds.log('dpp-information-service');

export default class DppInformationService extends cds.ApplicationService {
  async init() {
    this.after('READ', '*', async (data, req) => {
      const rows = Array.isArray(data) ? data : data ? [data] : [];
      if (!rows.length) return;

      const entityShortName = req.target?.name?.split('.').pop() ?? '';
      await this._enrichBlockingDates(entityShortName, rows);

      const auditBinding = await cds.connect.to('audit-log').catch(() => null);
      const audit = createAuditEmitter(auditBinding, LOG);
      await audit('DataSubjectInformationRead', {
        entity: entityShortName,
        count: rows.length,
        by: req.user?.id ?? 'unknown',
      });
    });

    return super.init();
  }

  async _enrichBlockingDates(entityShortName, rows) {
    try {
      const { DpiRetentionStates } = cds.entities('com.sap.developers.ims');
      if (!DpiRetentionStates) return;

      const subjectIds = [
        ...new Set(
          rows
            .map((r) => (entityShortName === 'Users' ? r.ID : r.user_ID ?? r.authorId ?? r.tab_ID))
            .filter(Boolean)
        ),
      ];
      if (!subjectIds.length) return;

      const states = await SELECT.from(DpiRetentionStates).where({
        iLMObjectName: { in: [entityShortName, 'Users'] },
        dataSubjectId: { in: subjectIds },
      });
      if (!states.length) return;

      const byEntityAndSubject = new Map();
      const byUserSubject = new Map();
      for (const s of states) {
        if (s.iLMObjectName === entityShortName) {
          byEntityAndSubject.set(s.dataSubjectId, s);
        } else if (s.iLMObjectName === 'Users') {
          byUserSubject.set(s.dataSubjectId, s);
        }
      }

      for (const row of rows) {
        const subjectId =
          entityShortName === 'Users' ? row.ID : row.user_ID ?? row.authorId ?? row.tab_ID;
        if (!subjectId) continue;
        const state = byEntityAndSubject.get(subjectId) ?? byUserSubject.get(subjectId);
        if (state) {
          row.dppBlockingDate = state.dppBlockingDate ?? null;
          row.ilmEarliestDestructionDate = state.ilmEarliestDestructionDate ?? null;
        }
      }
    } catch (err) {
      LOG.warn('Failed to enrich DPI blocking dates (fail-open):', err?.message ?? err);
    }
  }
}
