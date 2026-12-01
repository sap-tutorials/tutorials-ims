// Metadata-only job admission and atomic claims. No CF/GitHub client, material,
// process launcher, expired-claim takeover or generic status/JSON writer.
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';

const { SELECT, INSERT, UPDATE } = cds.ql;
const TARGETS = 'com.sap.developers.ims.ServiceKeyRotationTargets';
const JOBS = 'com.sap.developers.ims.ServiceKeyRotationJobs';
const RUNS = 'com.sap.developers.ims.CredentialRotationRuns';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TARGET_FIELDS = ['ID', 'cfApi', 'version', 'environment', 'profile', 'orgGuid', 'spaceGuid', 'serviceGuid', 'oldKeyGuid',
  'servicePlanGuid', 'serviceOfferingGuid', 'serviceBrokerGuid', 'serviceName', 'keyName'];
const ACTIVE = ['QUEUED', 'CLAIMED', 'ORIGINAL_VERIFIED', 'CREATE_RESERVED', 'CREATE_ACCEPTED', 'PREPARED', 'APPLYING', 'CUTOVER_VERIFIED', 'RECONCILIATION_REQUIRED'];
const ERRORS = new Set(['SCOPE_NOT_ADMITTED', 'SOURCE_CHANGED', 'QUOTA_UNVERIFIED', 'ORIGINAL_UNVERIFIED',
  'CREATION_UNCERTAIN', 'CREATION_JOB_FAILED', 'REPLACEMENT_UNVERIFIED', 'EXECUTION_FAILED', 'WORK_UNSETTLED']);
export class ServiceKeyJobError extends Error {
  constructor(code, status = 409) { super('Service-key job control refused the operation; inspect its status and code.'); this.code = code; this.status = status; }
}
function check(ok, code = 'JOB_CONFLICT', status = 409) { if (!ok) throw new ServiceKeyJobError(code, status); }
function uuid(value) { check(typeof value === 'string' && UUID.test(value), 'INVALID_JOB_INPUT', 400); }
function target(value) {
  check(value && Object.keys(value).sort().join(',') === [...TARGET_FIELDS].sort().join(','), 'INVALID_TARGET', 400);
  for (const field of TARGET_FIELDS.filter(field => field === 'ID' || field.endsWith('Guid'))) uuid(value[field]);
  check(value.environment === 'dev' && value.profile === 'aicore' && Number.isInteger(value.version) && value.version > 0, 'UNSUPPORTED_TARGET', 400);
  let api; try { api = new URL(value.cfApi); } catch { throw new ServiceKeyJobError('INVALID_TARGET', 400); }
  check(api.origin === value.cfApi && api.protocol === 'https:' && /^api\.cf\.[a-z0-9-]+\.hana\.ondemand\.com$/.test(api.hostname)
    && !api.port && !api.username && !api.password, 'INVALID_TARGET', 400);
  for (const field of ['serviceName', 'keyName']) check(typeof value[field] === 'string' && /^[A-Za-z0-9_. -]{1,120}$/.test(value[field]), 'INVALID_TARGET', 400);
  return Object.fromEntries(TARGET_FIELDS.map(field => [field, value[field]]));
}
function principal(value) { check(typeof value === 'string' && value.length > 0 && value.length <= 255 && !/[\r\n]/.test(value), 'JOB_ACTOR_REQUIRED', 403); }

export function createServiceKeyJobStore({ db, now = () => new Date() }) {
  check(db && typeof db.tx === 'function', 'JOB_CONTROL_UNAVAILABLE', 500);
  const stamp = () => { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime()), 'JOB_CONTROL_UNAVAILABLE', 500); return value.toISOString(); };
  const transaction = async fn => {
    try { return await db.tx(fn); }
    catch (error) { throw error instanceof ServiceKeyJobError ? error : new ServiceKeyJobError('JOB_CONTROL_UNAVAILABLE', 500); }
  };
  async function owned(tx, ID, claimId, actor) {
    uuid(ID); uuid(claimId); principal(actor);
    const row = await tx.run(SELECT.one.from(JOBS).where({ ID }).forUpdate());
    check(row && row.claimId === claimId && row.claimedBy === actor && row.status !== 'QUEUED', 'JOB_NOT_OWNED', 403);
    return row;
  }
  async function write(tx, row, fields) {
    check(await tx.run(UPDATE(JOBS).with({ ...fields, revision: row.revision + 1, updatedAt: stamp() }).where({ ID: row.ID, revision: row.revision })) === 1);
    return tx.run(SELECT.one.from(JOBS).where({ ID: row.ID }));
  }
  return {
    register: (value) => transaction(async tx => {
      const checked = target(value), before = await tx.run(SELECT.one.from(TARGETS).where({ ID: checked.ID }).forUpdate());
      check(!await tx.run(SELECT.one.from(TARGETS).where({ cfApi: checked.cfApi, serviceGuid: checked.serviceGuid, oldKeyGuid: checked.oldKeyGuid, ID: { '!=': checked.ID } })), 'DUPLICATE_TARGET');
      if (before) {
        if (JSON.stringify(target(before)) === JSON.stringify(checked)) return checked;
        check(checked.version > before.version && !await tx.run(SELECT.one.from(JOBS).where({ targetId: checked.ID, status: { in: ACTIVE } })), 'TARGET_BUSY');
        await tx.run(UPDATE(TARGETS).with(checked).where({ ID: checked.ID, version: before.version }));
      } else await tx.run(INSERT.into(TARGETS).entries(checked));
      return checked;
    }),
    enqueue: (targetId, actor) => transaction(async tx => {
      uuid(targetId); principal(actor);
      const row = await tx.run(SELECT.one.from(TARGETS).where({ ID: targetId }).forUpdate());
      check(row, 'TARGET_NOT_REGISTERED', 404); const snapshot = target(row);
      check(!await tx.run(SELECT.one.from(JOBS).where({ targetId, status: { in: ACTIVE } })), 'TARGET_BUSY');
      const ID = randomUUID(), at = stamp();
      await tx.run(INSERT.into(JOBS).entries({ ID, targetId, targetVersion: row.version, environment: row.environment,
        serviceName: row.serviceName, keyName: row.keyName, requestedBy: actor, createdAt: at, updatedAt: at,
        status: 'QUEUED', revision: 1, targetSnapshot: JSON.stringify(snapshot) }));
      return { ID, status: 'QUEUED' };
    }),
    claim: actor => transaction(async tx => {
      principal(actor);
      const row = await tx.run(SELECT.one.from(JOBS).where({ status: 'QUEUED' }).orderBy('createdAt', 'ID').forUpdate());
      if (!row) return null;
      const current = await tx.run(SELECT.one.from(TARGETS).where({ ID: row.targetId }));
      check(current && current.version === row.targetVersion && JSON.stringify(target(current)) === row.targetSnapshot, 'SOURCE_CHANGED');
      return write(tx, row, { status: 'CLAIMED', claimId: randomUUID(), claimedBy: actor });
    }),
    get: (ID, claimId, actor) => transaction(tx => owned(tx, ID, claimId, actor)),
    reserveCreation: (ID, claimId, actor) => transaction(async tx => {
      const row = await owned(tx, ID, claimId, actor);
      if (row.creationReservedAt) return { reserved: false };
      check(row.status === 'ORIGINAL_VERIFIED');
      await write(tx, row, { creationReservedAt: stamp(), status: 'CREATE_RESERVED' }); return { reserved: true };
    }),
    record: (ID, claimId, actor, event, { jobGuid = null, keyGuid = null, proofReference = null, errorCode = null } = {}) => transaction(async tx => {
      const row = await owned(tx, ID, claimId, actor);
      const fields = {};
      if (event === 'original-verified') { check(row.status === 'CLAIMED'); fields.status = 'ORIGINAL_VERIFIED'; }
      else if (event === 'creation-accepted') {
        uuid(jobGuid); check(row.creationReservedAt && (!row.creationJobGuid || row.creationJobGuid === jobGuid));
        check(['CREATE_RESERVED', 'CREATE_ACCEPTED', 'RECONCILIATION_REQUIRED'].includes(row.status));
        fields.creationJobGuid = jobGuid; fields.status = row.status === 'RECONCILIATION_REQUIRED' ? row.status : 'CREATE_ACCEPTED';
      } else if (event === 'replacement-prepared') {
        uuid(jobGuid); uuid(keyGuid); uuid(proofReference);
        const snapshot = target(JSON.parse(row.targetSnapshot));
        check(row.creationJobGuid === jobGuid && keyGuid !== snapshot.oldKeyGuid && (!row.replacementKeyGuid || row.replacementKeyGuid === keyGuid)
          && row.status === 'CREATE_ACCEPTED');
        fields.replacementKeyGuid = keyGuid; fields.proofReference = proofReference; fields.status = 'PREPARED';
      } else if (event === 'applying') { check(row.status === 'PREPARED'); fields.status = 'APPLYING'; }
      else if (event === 'cutover-verified') {
        check(row.status === 'APPLYING' && row.replacementKeyGuid);
        const run = await tx.run(SELECT.one.from(RUNS).where({ runId: ID }));
        check(run?.phase === 'cutover-verified' && run.environment === row.environment, 'CUTOVER_NOT_RECORDED');
        const state = JSON.parse(run.checkpoint), snapshot = target(JSON.parse(row.targetSnapshot));
        check(state.runId === ID && state.phase === run.phase && state.references.old === snapshot.oldKeyGuid
          && state.references.replacement === row.replacementKeyGuid && state.cutoverAt && !state.retiredAt && !state.pending, 'CUTOVER_NOT_RECORDED');
        fields.status = 'CUTOVER_VERIFIED';
      } else if (event === 'blocked' || event === 'failed') {
        check(ERRORS.has(errorCode), 'INVALID_JOB_INPUT', 400);
        check(!['CUTOVER_VERIFIED', 'FAILED', 'BLOCKED'].includes(row.status));
        fields.status = row.creationReservedAt ? 'RECONCILIATION_REQUIRED' : event === 'blocked' ? 'BLOCKED' : 'FAILED'; fields.errorCode = errorCode;
      } else throw new ServiceKeyJobError('INVALID_JOB_INPUT', 400);
      return write(tx, row, fields);
    }),
  };
}
