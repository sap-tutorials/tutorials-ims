// Native metadata persistence, explicitly bound to an existing parent run.
// No default database, native CF request, credentials, public endpoint or fencing.
import cds from '@sap/cds';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError, validateCoordinatedRun } from './credential-coordinator.mjs';
import { validateProviderJournalScope, validateProviderJournal } from './credential-provider-journal.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';
const { SELECT, INSERT, UPDATE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationProviderJournals', PARENT = 'com.sap.developers.ims.CredentialRotationRuns';
const MAX = 1024 * 1024;
function check(ok, code = 'PROVIDER_JOURNAL_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function parse(value) { check(typeof value === 'string' && Buffer.byteLength(value) <= MAX); return JSON.parse(value); }
function text(value) { const result = JSON.stringify(value); check(Buffer.byteLength(result) <= MAX); return result; }
export function createCredentialProviderJournalStore({ manifest, runId, targetId, db, scope, provider, verifyBinding, verifyProviderScope,
  assertOwnership, authorizeRead, executionApproval, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved), target = approved.tracking.find(item => item.id === targetId);
  const logical = validateProviderJournalScope(provider);
  check(target && scope && Object.keys(scope).sort().join(',') === ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'databaseSchema', 'secretId'].sort().join(',')
    && scope.environment === target.environment && target.resource === `${scope.serviceGuid}/${scope.databaseSchema}/Secrets/${scope.secretId}` && target.alias === approved.key
    && approved.provider.type === 'ai-core' && approved.provider.environment === logical.native.environment && approved.provider.resource === logical.native.serviceGuid
    && logical.runId === runId && logical.manifestIdentity === identity
    && db && typeof db.tx === 'function' && [verifyBinding, verifyProviderScope, assertOwnership, authorizeRead, now].every(fn => typeof fn === 'function'));
  for (const name of ['spaceGuid', 'serviceGuid', 'bindingGuid', 'secretId']) check(typeof scope[name] === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(scope[name]));
  check(typeof scope.databaseSchema === 'string' && /^[A-Za-z0-9_]{1,127}$/.test(scope.databaseSchema));
  const physical = structuredClone(scope), home = { runId, targetId, manifestIdentity: identity, ...physical, alias: target.alias }, key = { runId };
  const empty = validateProviderJournal(logical, { version: 1, scope: logical, attempts: [] });
  function date() { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }
  async function guard(write) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
    check(await verifyBinding(db, structuredClone(physical)) === true && await verifyProviderScope(structuredClone(logical)) === true);
    if (write) {
      check(hasCurrentExecutionApproval(approved, runId, executionApproval, date()), 'COORDINATION_SCOPE_NOT_CURRENT');
      check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
    } else check(await authorizeRead(db, structuredClone(physical), structuredClone(logical)) === true, 'PROVIDER_JOURNAL_READ_DENIED');
  }
  async function parent(tx, write) {
    let query = SELECT.one.from(PARENT).where(key); if (write) query = query.forUpdate();
    const row = await tx.run(query); check(row, 'PROVIDER_JOURNAL_PARENT_REQUIRED');
    check(Object.entries(home).every(([name, value]) => row[name] === value) && manifestIdentity(validateManifest(parse(row.manifest))) === identity);
    const state = validateCoordinatedRun(parse(row.checkpoint), approved);
    check(state.runId === runId && row.phase === state.phase && Number.isInteger(row.revision) && row.revision > 0
      && Object.keys(logical.references).every(name => state.references[name] === logical.references[name]));
    check([state.createdAt, state.cutoverAt, state.retiredAt, state.pending?.startedAt, ...state.receipts.map(item => item.verifiedAt)].filter(Boolean).every(value => Date.parse(value) <= date().getTime()));
    if (write) check(!['completed', 'rolled-back'].includes(state.phase), 'PROVIDER_JOURNAL_CONFLICT');
    return state;
  }
  function decode(row, state = null) {
    check(row && Object.entries(home).every(([name, value]) => row[name] === value)
      && Number.isInteger(row.revision) && row.revision > 0 && row.revision <= 2147483647
      && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt)) && Date.parse(row.updatedAt) <= date().getTime());
    const value = validateProviderJournal(logical, parse(row.journal)); check(value.attempts.every(item => Date.parse(item.startedAt) <= date().getTime()));
    if (state) check(Date.parse(row.updatedAt) >= Date.parse(state.createdAt) && value.attempts.every(item => Date.parse(item.startedAt) >= Date.parse(state.createdAt)));
    return value;
  }
  async function transaction(write, fn) {
    try { await guard(write); const result = await db.tx(async tx => { await guard(write); const state = await parent(tx, write); const value = await fn(tx, state); await guard(write); return value; }); await guard(write); return result; }
    catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'PROVIDER_JOURNAL_UNAVAILABLE'); }
  }
  async function change(tx, row, candidate) {
    check(row.revision < 2147483647);
    check(await tx.run(UPDATE(TABLE).with({ revision: row.revision + 1, updatedAt: date().toISOString(), journal: text(candidate) }).where({ ...key, revision: row.revision })) === 1, 'PROVIDER_JOURNAL_CONFLICT');
    const next = await tx.run(SELECT.one.from(TABLE).where(key)); check(next?.revision === row.revision + 1 && text(decode(next)) === text(candidate), 'PROVIDER_JOURNAL_UNAVAILABLE'); return decode(next);
  }
  function pending(state, keyGuid) {
    const operation = keyGuid === logical.native.oldKeyGuid ? 'retire-old' : keyGuid === logical.native.replacementKeyGuid ? 'remove-unused-replacement' : null;
    check(operation && state.pending?.operation === operation && state.pending.targetId === approved.provider.id && state.pending.mayHaveExecuted === true, 'PROVIDER_JOURNAL_CONFLICT');
    check(state.retiredAt === null && state.direction === (operation === 'retire-old' ? 'forward' : 'rollback'), 'PROVIDER_JOURNAL_CONFLICT');
    return state.pending;
  }
  return {
    scope: Object.freeze({ ...logical, native: Object.freeze(logical.native), pins: Object.freeze(logical.pins), references: Object.freeze(logical.references) }),
    async initialize() {
      return transaction(true, async (tx, state) => {
        const row = await tx.run(SELECT.one.from(TABLE).where(key).forUpdate()); if (row) return decode(row, state);
        check(state.phase === 'prepared' && state.direction === 'forward' && state.pending === null && state.receipts.length === 0 && state.cutoverAt === null && state.retiredAt === null, 'PROVIDER_JOURNAL_CONFLICT');
        await tx.run(INSERT.into(TABLE).entries({ ...home, revision: 1, updatedAt: date().toISOString(), journal: text(empty) }));
        const next = await tx.run(SELECT.one.from(TABLE).where(key)); check(next?.revision === 1 && text(decode(next)) === text(empty), 'PROVIDER_JOURNAL_UNAVAILABLE'); return decode(next);
      });
    },
    async read() { return transaction(false, async (tx, state) => { const row = await tx.run(SELECT.one.from(TABLE).where(key)); check(row, 'PROVIDER_JOURNAL_NOT_INITIALIZED'); return decode(row, state); }); },
    async reserveDeletion(keyGuid) {
      // A lost reservation reply never grants dispatch, even if it committed.
      // A later caller sees the immutable attempt and receives no retry ticket.
      return transaction(true, async (tx, state) => {
        const intent = pending(state, keyGuid), row = await tx.run(SELECT.one.from(TABLE).where(key).forUpdate()); check(row, 'PROVIDER_JOURNAL_NOT_INITIALIZED');
        const before = decode(row, state), existing = before.attempts.find(item => item.keyGuid === keyGuid);
        if (existing) { check(existing.intentId === intent.id, 'PROVIDER_JOURNAL_CONFLICT'); return false; }
        const next = validateProviderJournal(logical, { ...before, attempts: [...before.attempts, { intentId: intent.id, operation: intent.operation, keyGuid, startedAt: date().toISOString(), jobGuid: null }] });
        await change(tx, row, next); return true;
      });
    },
    async recordJob(keyGuid, jobGuid) {
      let candidate, revision;
      try {
        check(typeof jobGuid === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(jobGuid));
        return await transaction(true, async (tx, state) => {
          const intent = pending(state, keyGuid), row = await tx.run(SELECT.one.from(TABLE).where(key).forUpdate()); check(row, 'PROVIDER_JOURNAL_NOT_INITIALIZED');
          const before = decode(row, state), attempt = before.attempts.find(item => item.keyGuid === keyGuid);
          check(attempt && attempt.intentId === intent.id && (attempt.jobGuid === null || attempt.jobGuid === jobGuid), 'PROVIDER_JOURNAL_CONFLICT');
          if (attempt.jobGuid === jobGuid) return before;
          candidate = validateProviderJournal(logical, { ...before, attempts: before.attempts.map(item => item === attempt ? { ...item, jobGuid } : item) });
          revision = row.revision + 1; return change(tx, row, candidate);
        });
      } catch (error) {
        if (candidate) try { return await transaction(true, async (tx, state) => { const row = await tx.run(SELECT.one.from(TABLE).where(key)); check(row?.revision === revision && text(decode(row, state)) === text(candidate), 'PROVIDER_JOURNAL_CONFLICT'); return decode(row, state); }); } catch { /* Never repeat mutation or adopt a changed revision. */ }
        throw new CoordinationError(error instanceof CoordinationError ? error.code : 'PROVIDER_JOURNAL_UNAVAILABLE');
      }
    },
  };
}
