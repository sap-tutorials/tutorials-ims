import cds from '@sap/cds';
import { resolveSubjectKeys } from './data-subject-resolver.js';
import { erasePrincipalAuthority } from './principal-registry.js';

const LOG = cds.log('anonymization-cascade');

const VALID_ACTIONS = new Set([
  'null-personal',
  'delete',
  'audit-only',
  'identity-replace'
]);

let cachedPlan = null;
let cachedDefs = null;

export function _resetPlanForTest() {
  cachedPlan = null;
  cachedDefs = null;
}

// Test seam: exposes cascadeDelete for direct invocation in unit tests.
// Mirrors the _resetPlanForTest convention — underscore prefix signals test-only use.
// DO NOT call from production code; use executeAnonymizationCascade instead.
export async function _cascadeDeleteForTest(user, step, db) {
  return cascadeDelete(user, step, db);
}

/**
 * Walk model definitions, return cascade plan for every @PersonalData entity.
 * Cached on first call; the same defs object reuses the cache.
 */
export function getCascadePlan(modelDefinitions) {
  if (cachedPlan && cachedDefs === modelDefinitions) return cachedPlan;

  const plan = [];
  for (const [name, def] of Object.entries(modelDefinitions)) {
    if (def.kind !== 'entity') continue;

    // CDS CSN can store @PersonalData in two shapes:
    //   - Nested object:  def['@PersonalData'] = { EntitySemantics, cascade }  (synthetic test mocks)
    //   - Flat keys:      def['@PersonalData.EntitySemantics'], def['@PersonalData.cascade']  (real CSN from cds.load/deploy)
    // We normalise both into a single `pd` descriptor.
    const pdNested = def['@PersonalData'];
    const pdEntitySemantics = def['@PersonalData.EntitySemantics'];
    if (!pdNested && !pdEntitySemantics) continue;

    const pd = pdNested
      ? pdNested
      : { EntitySemantics: pdEntitySemantics, cascade: def['@PersonalData.cascade'] };

    plan.push(buildPlanEntry(name, def, pd));
  }

  cachedPlan = plan;
  cachedDefs = modelDefinitions;
  return plan;
}

function buildPlanEntry(name, def, pd) {
  // Resolve DataSubjectID field
  let dataSubjectField = null;
  const personalFields = [];
  for (const [fieldName, el] of Object.entries(def.elements ?? {})) {
    if (el['@PersonalData.FieldSemantics'] === 'DataSubjectID') {
      dataSubjectField = el.type === 'cds.Association' ? `${fieldName}_ID` : fieldName;
    }
    if (el['@PersonalData.IsPotentiallyPersonal']) {
      personalFields.push(fieldName);
    }
  }

  // Validate
  if (!dataSubjectField) {
    LOG.warn(`Entity ${name} has @PersonalData but no FieldSemantics: 'DataSubjectID' field — skipping cascade.`);
    return { entityName: name, action: 'skip', dataSubjectField: null, personalFields };
  }

  // Resolve action
  const requested = pd.cascade ?? 'null-personal';
  if (!VALID_ACTIONS.has(requested)) {
    LOG.warn(`Entity ${name} has unknown @PersonalData.cascade='${requested}' — skipping cascade.`);
    return { entityName: name, action: 'skip', dataSubjectField, personalFields };
  }

  return { entityName: name, action: requested, dataSubjectField, personalFields };
}

// ── Cascade action execution order ──────────────────────────────────────────
// delete + audit-only run before null-personal so that FK references are still
// intact when deleting. identity-replace runs LAST so the other actions can
// resolve the user row if needed.

const ORDER = ['delete', 'audit-only', 'null-personal', 'identity-replace'];

const ACTIONS = {
  'null-personal':    cascadeNullPersonal,
  'delete':           cascadeDelete,
  'audit-only':       cascadeAuditOnly,
  'identity-replace': cascadeIdentityReplace
};

/**
 * Execute the full anonymization cascade for the given user.
 * Walks the plan derived from cds.model.definitions and dispatches each
 * entity to its action handler in ORDER sequence.
 *
 * @param {{ ID: string, sapId: string }} user
 * @param {object} db - connected CDS database service (unused directly; CQL
 *   globals (UPDATE/DELETE/SELECT) target the connected DB automatically)
 */
export async function executeAnonymizationCascade(user, db) {
  // cds.model can be null in vitest+CDS on Windows due to ESM module-singleton
  // divergence: cds.deploy() populates cds.db.model even when the top-level
  // cds.model stays null. Fall back to cds.db.model.definitions so the
  // orchestrator works in both runtime (cds.model set) and unit-test contexts.
  const definitions = (cds.model ?? cds.db?.model)?.definitions;
  if (!definitions) throw new Error('cds.model is not available — ensure the CDS model is loaded before calling executeAnonymizationCascade');
  const plan = getCascadePlan(definitions);
  const execute = async tx => {
    await erasePrincipalAuthority(user.ID, tx);
    const model = cds.entities('com.sap.developers.ims');
    for (const name of [
      'PATs',
      'AdminGrants',
      'UserIdentities',
      'TutorialFeedbackRelay',
      'PetSubmissions',
      'PuzzleProgress',
      'TutorialMonitors',
      'EventRegistrations',
      'CatGameAwards',
      'AbapPlaygroundWorkspaces',
    ]) {
      if (model[name]) await tx.run(cds.ql.DELETE.from(model[name]).where({ user_ID: user.ID }));
    }
    if (model.AccountMergeRequests) await tx.run(cds.ql.DELETE.from(model.AccountMergeRequests)
      .where({ requesterUser_ID: user.ID }).or({ targetUser_ID: user.ID }));
    const subjectTokens = [...new Set([
      user.ID,
      user.sapId,
      user.uuid,
      typeof user.email === 'string' ? user.email.trim() : null,
      typeof user.email === 'string' ? user.email.trim().toLowerCase() : null,
    ].filter(Boolean))];
    if (subjectTokens.length > 0) {
      if (model.ChannelSubmissions) {
        await tx.run(cds.ql.UPDATE(model.ChannelSubmissions).set({ submitterId: 'ANONYMIZED' }).where({ submitterId: { in: subjectTokens } }));
        await tx.run(cds.ql.UPDATE(model.ChannelSubmissions).set({ reviewerId: 'ANONYMIZED' }).where({ reviewerId: { in: subjectTokens } }));
      }
      if (model.KgOnDemandRequests) {
        await tx.run(cds.ql.DELETE.from(model.KgOnDemandRequests).where({ requestedBy: { in: subjectTokens } }));
      }
      for (const ent of Object.values(model)) {
        if (!ent?.elements || ent.query || ent.projection) continue;
        if (ent.elements.createdBy && !ent.elements.createdBy.virtual) {
          await tx.run(cds.ql.UPDATE(ent).set({ createdBy: 'ANONYMIZED' }).where({ createdBy: { in: subjectTokens } }));
        }
        if (ent.elements.modifiedBy && !ent.elements.modifiedBy.virtual) {
          await tx.run(cds.ql.UPDATE(ent).set({ modifiedBy: 'ANONYMIZED' }).where({ modifiedBy: { in: subjectTokens } }));
        }
      }
    }
    const sorted = [...plan].sort((a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action));
    for (const step of sorted) {
      if (step.action === 'skip') continue;
      await ACTIONS[step.action](user, step, tx);
    }
    // Privacy annotations may be absent in a standalone model projection.
    // The owner boundary must still scrub the identity, not only its grants.
    if (!sorted.some(step => step.action === 'identity-replace' && step.entityName === model.Users.name)) {
      await cascadeIdentityReplace(user, { entityName: model.Users.name }, tx);
    }
    await tx.run(cds.ql.UPDATE(model.Users).set({ anonymizedAt: new Date().toISOString(),
      githubLogin: null, pictureUrl: null, khorosId: null, khorosLogin: null, khorosAvatarUrl: null, khorosLinkedAt: null,
    }).where({ ID: user.ID }));
  };
  // Join a service request's existing transaction. Opening an independent
  // root here would deadlock SQLite and split the DSR/erasure commit on HANA.
  if (db.context) return execute(db);
  if (cds.context?.tx) return execute(db.tx(cds.context));
  return db.tx(execute);
}

async function cascadeNullPersonal(user, step, _db) {
  const resolved = await resolveSubjectKeys(user, step);
  if (!resolved) return;
  if (resolved.nested) {
    // Nested case: look up parent IDs first, then apply action on child entity.
    const parentRows = await SELECT.from(resolved.via).columns('ID').where({ user_ID: user.ID });
    const parentIds = parentRows.map(r => r.ID);
    if (!parentIds.length) return;
    const update = { [resolved.column]: null };
    for (const f of step.personalFields) update[f] = null;
    await UPDATE.entity(step.entityName).where({ [resolved.column]: { in: parentIds } }).set(update);
  } else {
    // Guard: empty candidate list (e.g. sapId + uuid both null) would produce
    // WHERE col IN () which is a SQL syntax error on HANA — skip and warn.
    if (!resolved.values?.length) {
      LOG.warn(`cascade: no data-subject candidates for ${step.entityName} (user ${user.ID}) - skipping; possible incomplete erasure`);
      return;
    }
    const update = { [resolved.column]: null };
    for (const f of step.personalFields) update[f] = null;
    await UPDATE.entity(step.entityName).where({ [resolved.column]: { in: resolved.values } }).set(update);
  }
}

async function cascadeDelete(user, step, _db) {
  const resolved = await resolveSubjectKeys(user, step);
  if (!resolved) return;
  if (resolved.nested) {
    // Nested case: look up parent IDs first, then delete child rows.
    const parentRows = await SELECT.from(resolved.via).columns('ID').where({ user_ID: user.ID });
    const parentIds = parentRows.map(r => r.ID);
    if (!parentIds.length) return;
    await DELETE.from(step.entityName).where({ [resolved.column]: { in: parentIds } });
  } else {
    // Guard: empty candidate list (e.g. sapId + uuid both null) would produce
    // WHERE col IN () which is a SQL syntax error on HANA — skip and warn.
    if (!resolved.values?.length) {
      LOG.warn(`cascade: no data-subject candidates for ${step.entityName} (user ${user.ID}) - skipping; possible incomplete erasure`);
      return;
    }
    await DELETE.from(step.entityName).where({ [resolved.column]: { in: resolved.values } });
  }
}

async function cascadeAuditOnly(user, step, _db) {
  const resolved = await resolveSubjectKeys(user, step);
  if (!resolved) return;
  if (resolved.nested) {
    // Nested case: look up parent IDs first, then apply action on child entity.
    const parentRows = await SELECT.from(resolved.via).columns('ID').where({ user_ID: user.ID });
    const parentIds = parentRows.map(r => r.ID);
    if (!parentIds.length) return;
    await UPDATE.entity(step.entityName)
      .where({ [resolved.column]: { in: parentIds } })
      .set({ createdBy: 'ANONYMIZED', modifiedBy: 'ANONYMIZED' });
  } else {
    // Guard: empty candidate list (e.g. sapId + uuid both null) would produce
    // WHERE col IN () which is a SQL syntax error on HANA — skip and warn.
    if (!resolved.values?.length) {
      LOG.warn(`cascade: no data-subject candidates for ${step.entityName} (user ${user.ID}) - skipping; possible incomplete erasure`);
      return;
    }
    await UPDATE.entity(step.entityName)
      .where({ [resolved.column]: { in: resolved.values } })
      .set({ createdBy: 'ANONYMIZED', modifiedBy: 'ANONYMIZED' });
  }
}

async function cascadeIdentityReplace(user, step, _db) {
  const { buildAnonymizationOps } = await import('./anonymization.js');
  const ops = buildAnonymizationOps(user);
  await UPDATE.entity(step.entityName, user.ID).set(ops.userUpdate);
}

