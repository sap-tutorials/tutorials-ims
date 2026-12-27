import cds from '@sap/cds';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateSelect } = require('./analytics-sql-validator.cjs');

const ACCOMPLISHMENT_ENTITY_NAMES = [
  'TaskRecords',
  'Tutorials',
  'Missions',
  'Groups',
  'Tasks',
  'Steps',
  'Checkpoints',
  'CompletionPaths',
  'CompletionPathItems',
  'Events',
  'EventRegistrations',
  'Accomplishments',
  'AccomplishmentRecords',
  'Prizes',
  'PrizeRecords',
  'Tags',
  'TutorialTags',
  'MissionTags',
];

export const ACCOMPLISHMENT_ALLOWED_TABLES = new Set([
  'DUMMY',
  ...ACCOMPLISHMENT_ENTITY_NAMES.flatMap((name) => [
    name,
    `com_sap_developers_ims_${name}`,
    `COM_SAP_DEVELOPERS_IMS_${name.toUpperCase()}`,
  ]),
]);

export function validateRule(rule) {
  if (!rule || typeof rule !== 'string' || rule.trim().length === 0) return false;
  try {
    validateSelect(rule, ACCOMPLISHMENT_ALLOWED_TABLES);
    return true;
  } catch {
    return false;
  }
}

export async function evaluateRules(accomplishments, userId, db) {
  const awarded = [];

  for (const acc of accomplishments) {
    if (!acc?.rule || typeof acc.rule !== 'string' || acc.rule.trim().length === 0) continue;
    let safeSql;
    try {
      ({ sql: safeSql } = validateSelect(acc.rule, ACCOMPLISHMENT_ALLOWED_TABLES));
    } catch {
      continue;
    }

    try {
      // [#MED-07] Execute ONLY the canonical re-emitted SQL, never raw input text.
      const rows = await db.run(safeSql, [userId]);
      const score = rows?.[0]?.score ?? rows?.[0]?.SCORE ?? 0;
      if (Number(score) >= 100) {
        awarded.push(acc.ID);
      }
    } catch (err) {
      const logger = cds.log('accomplishment-evaluator');
      logger.warn(`Rule evaluation failed for accomplishment ${acc.ID}:`, err.message);
    }
  }

  return awarded;
}
