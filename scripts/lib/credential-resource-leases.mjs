// Central native-DB ownership metadata only. No default DB, automatic takeover,
// force release, provider action, execution trigger or live authority registration.
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { coordinationLeaseIds } from './credential-resource-identity.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';
import { CoordinationError } from './credential-coordinator.mjs';

const { SELECT, INSERT, UPDATE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationResourceLeases', MAX = 2147483647;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function check(ok, code = 'RESOURCE_LEASE_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function duration(seconds) { check(Number.isInteger(seconds) && seconds >= 30 && seconds <= 300); }

export function createCredentialResourceLeases({ manifest, runId, actorId, db, controlScope, verifyControlBinding, authorizeAdmission,
  authorizeRegistration, authorizeRead, assertQuiescent, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), hash = manifestIdentity(approved), resources = coordinationLeaseIds(approved);
  shape(controlScope, ['controlId', 'environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'databaseSchema']);
  check([runId, actorId, controlScope.controlId, controlScope.spaceGuid, controlScope.serviceGuid, controlScope.bindingGuid].every(value => typeof value === 'string' && UUID.test(value))
    && ['dev', 'qa', 'prod'].includes(controlScope.environment) && typeof controlScope.databaseSchema === 'string' && /^[A-Za-z0-9_]{1,127}$/.test(controlScope.databaseSchema)
    && resources.length > 0 && resources.length <= 1024 && db && typeof db.tx === 'function'
    && [verifyControlBinding, authorizeAdmission, authorizeRegistration, authorizeRead, assertQuiescent, now].every(fn => typeof fn === 'function'));
  const control = structuredClone(controlScope);
  function date() { const time = now(); check(time instanceof Date && Number.isFinite(time.getTime())); return time; }
  function context(action, identity = null) { return { action, runId, manifestIdentity: hash, actorId, identity, resourceIds: [...resources] }; }
  async function guard(action, identity, executionApproval) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
    check(await verifyControlBinding(db, structuredClone(control)) === true);
    if (action === 'read') check(await authorizeRead(context(action)) === true);
    else if (action === 'register') check(await authorizeRegistration(context(action)) === true);
    else {
      const approval = identity && executionApproval ? { renewal: executionApproval.renewal, identity } : undefined;
      check(hasCurrentExecutionApproval(approved, runId, approval, date()), 'COORDINATION_SCOPE_NOT_CURRENT');
      check(await authorizeAdmission(context(action, identity)) === true, 'COORDINATION_OWNERSHIP_UNVERIFIED');
    }
  }
  async function transaction(action, identity, executionApproval, fn, finish = () => {}) {
    try {
      await guard(action, identity, executionApproval);
      const value = await db.tx(async tx => { await guard(action, identity, executionApproval); const result = await fn(tx); await guard(action, identity, executionApproval); finish(); return result; });
      await guard(action, identity, executionApproval); finish(); return value;
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RESOURCE_LEASE_UNAVAILABLE'); }
  }
  function validate(row, resourceId) {
    check(row && row.resourceId === resourceId && Object.entries(control).every(([key, value]) => row[key] === value));
    check(Number.isInteger(row.revision) && row.revision > 0 && row.revision <= MAX && Number.isInteger(row.leaseEpoch) && row.leaseEpoch >= 0 && row.leaseEpoch <= MAX
      && ['held', 'released'].includes(row.status));
    if (row.status === 'held') check([row.runId, row.actorId, row.leaseId].every(value => typeof value === 'string' && UUID.test(value))
      && /^[a-f0-9]{64}$/.test(row.manifestIdentity) && row.leaseEpoch > 0 && typeof row.expiresAt === 'string' && Number.isFinite(Date.parse(row.expiresAt)));
    else check([row.runId, row.actorId, row.leaseId, row.manifestIdentity, row.expiresAt].every(value => value == null));
    return row;
  }
  async function rows(tx, lock = true) {
    const result = [];
    for (const resourceId of resources) {
      let query = SELECT.one.from(TABLE).where({ resourceId }); if (lock) query = query.forUpdate();
      const row = await tx.run(query); check(row, 'RESOURCE_LEASE_NOT_REGISTERED'); result.push(validate(row, resourceId));
    }
    return result;
  }
  function owned(list, identity) {
    for (const row of list) {
      check(row.status === 'held' && row.runId === runId && row.manifestIdentity === hash && row.actorId === actorId
        && row.leaseId === identity.leaseId && row.leaseEpoch === identity.leaseEpoch, 'RESOURCE_LEASE_CONFLICT');
      check(Date.parse(row.expiresAt) > date().getTime(), 'RESOURCE_LEASE_EXPIRED');
    }
  }
  async function write(tx, row, data) {
    check(row.revision < MAX);
    check(await tx.run(UPDATE(TABLE).with({ ...data, revision: row.revision + 1 }).where({ resourceId: row.resourceId, revision: row.revision })) === 1, 'RESOURCE_LEASE_CONFLICT');
    const verified = validate(await tx.run(SELECT.one.from(TABLE).where({ resourceId: row.resourceId })), row.resourceId);
    check(verified.revision === row.revision + 1 && Object.entries(data).every(([key, value]) => verified[key] === value), 'RESOURCE_LEASE_UNAVAILABLE');
  }
  function handle(identity) {
    const pinned = Object.freeze({ ...identity });
    const active = (action, executionApproval, fn) => {
      let deadline = Infinity;
      return transaction(action, pinned, executionApproval, async tx => {
        const current = await rows(tx); owned(current, pinned); deadline = Math.min(...current.map(row => Date.parse(row.expiresAt)));
        return fn(tx, current);
      }, () => check(date().getTime() < deadline, 'RESOURCE_LEASE_EXPIRED'));
    };
    return {
      identity: pinned, resourceIds: Object.freeze([...resources]),
      assertOwned: ({ executionApproval } = {}) => active('assert', executionApproval, async () => true),
      renew: ({ seconds = 120, executionApproval } = {}) => active('renew', executionApproval, async (tx, current) => {
        duration(seconds);
        const expiresAt = new Date(date().getTime() + seconds * 1000).toISOString();
        for (const row of current) await write(tx, row, { expiresAt }); owned(current, pinned); return { identity: pinned, expiresAt };
      }),
      release: ({ executionApproval } = {}) => active('release', executionApproval, async (tx, current) => {
        check(await assertQuiescent(context('release', pinned)) === true, 'RESOURCE_LEASE_NOT_QUIESCENT');
        for (const row of current) await write(tx, row, { status: 'released', runId: null, manifestIdentity: null, actorId: null, leaseId: null, expiresAt: null });
        check(await assertQuiescent(context('release', pinned)) === true, 'RESOURCE_LEASE_NOT_QUIESCENT'); owned(current, pinned); return { released: true };
      }),
    };
  }
  return {
    resourceIds: Object.freeze([...resources]),
    register: () => transaction('register', null, null, async tx => {
      for (const resourceId of resources) {
        const row = await tx.run(SELECT.one.from(TABLE).where({ resourceId }).forUpdate());
        if (row) validate(row, resourceId);
        else { await tx.run(INSERT.into(TABLE).entries({ resourceId, ...control, revision: 1, leaseEpoch: 0, status: 'released' })); validate(await tx.run(SELECT.one.from(TABLE).where({ resourceId })), resourceId); }
      }
      return { registered: true };
    }),
    read: () => transaction('read', null, null, async tx => (await rows(tx, false)).map(row => ({ resourceId: row.resourceId, status: row.status,
      leaseEpoch: row.leaseEpoch, runId: row.runId, actorId: row.actorId, leaseId: row.leaseId, expiresAt: row.expiresAt,
      fencingRequired: row.status === 'held' && Date.parse(row.expiresAt) <= date().getTime() }))),
    async acquire({ seconds = 120 } = {}) {
      let identity, deadline = Infinity;
      try {
        duration(seconds);
        const result = await transaction('acquire', null, null, async tx => {
          const current = await rows(tx);
          for (const row of current) {
            if (row.status === 'held' && Date.parse(row.expiresAt) <= date().getTime()) throw new CoordinationError('RESOURCE_LEASE_FENCING_REQUIRED');
            check(row.status === 'released', 'RESOURCE_LEASE_CONFLICT');
          }
          const leaseEpoch = Math.max(...current.map(row => row.leaseEpoch)) + 1; check(leaseEpoch <= MAX);
          identity = { actorId, leaseId: randomUUID(), leaseEpoch };
          const expiresAt = new Date(date().getTime() + seconds * 1000).toISOString();
          deadline = Date.parse(expiresAt);
          for (const row of current) await write(tx, row, { status: 'held', runId, manifestIdentity: hash, ...identity, expiresAt });
          owned(await rows(tx), identity); return identity;
        }, () => check(date().getTime() < deadline, 'RESOURCE_LEASE_EXPIRED'));
        return handle(result);
      } catch (error) {
        if (identity) {
          try { await transaction('acquire', identity, null, async tx => { owned(await rows(tx), identity); }); return handle(identity); }
          catch { /* Never retry writes or adopt an unknown/expired holder. */ }
        }
        throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RESOURCE_LEASE_UNAVAILABLE');
      }
    },
  };
}
