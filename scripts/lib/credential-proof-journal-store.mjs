// Atomic native-DB backing for the logical GitHub run journal. Explicit authority,
// DB and scope only; no listener, default connection, secret writer or provisioning.
import cds from '@sap/cds';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError, validateCoordinatedRun } from './credential-coordinator.mjs';
import { validateGitHubRunJournalState } from './credential-github-run-journal.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';

const { SELECT, INSERT, UPDATE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationProofJournals', PARENT = 'com.sap.developers.ims.CredentialRotationRuns';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX = 1024 * 1024, MAX_REVISION = 2147483647;
function check(ok, code = 'PROOF_JOURNAL_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function parse(value) { check(typeof value === 'string' && Buffer.byteLength(value) <= MAX); return JSON.parse(value); }
function text(value) { const data = JSON.stringify(value); check(Buffer.byteLength(data) <= MAX); return data; }

export function createCredentialProofJournalStore({ manifest, runId, targetId, db, scope, github, verifyBinding, verifyGitHubScope,
  assertOwnership, authorizeRead, executionApproval, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved), target = approved.tracking.find(item => item.id === targetId);
  shape(scope, ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'databaseSchema', 'secretId']);
  shape(github, ['repository', 'repositoryId', 'ownerId', 'workflows']);
  check(target && scope.environment === target.environment && [runId, scope.spaceGuid, scope.serviceGuid, scope.bindingGuid, scope.secretId].every(value => typeof value === 'string' && UUID.test(value))
    && typeof scope.databaseSchema === 'string' && /^[A-Za-z0-9_]{1,127}$/.test(scope.databaseSchema)
    && target.resource === `${scope.serviceGuid}/${scope.databaseSchema}/Secrets/${scope.secretId}` && target.alias === approved.key
    && typeof github.repository === 'string' && /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(github.repository) && Array.isArray(github.workflows)
    && approved.destinations.some(item => item.type === 'github-repository-secret' && item.resource === github.repository)
    && db && typeof db.tx === 'function' && [verifyBinding, verifyGitHubScope, assertOwnership, authorizeRead, now].every(fn => typeof fn === 'function'));
  const physical = structuredClone(scope), pins = structuredClone(github); pins.workflows.sort();
  const logical = { runId, manifestIdentity: identity, repositoryId: pins.repositoryId, ownerId: pins.ownerId, workflows: pins.workflows };
  const empty = validateGitHubRunJournalState(logical, { version: 1, scope: logical, pendingRequestIds: [], bindings: [], trackedRunIds: [] });
  const home = { runId, targetId, manifestIdentity: identity, ...physical, alias: target.alias };
  const rowScope = { ...home, repositoryId: pins.repositoryId, repository: pins.repository, ownerId: pins.ownerId }, key = { runId, repositoryId: pins.repositoryId };
  function date() { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }
  function requested(value) { validateGitHubRunJournalState(value, empty); }
  async function guard(write) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
    check(await verifyBinding(db, structuredClone(physical)) === true);
    check(await verifyGitHubScope(structuredClone(pins), identity) === true);
    if (write) {
      check(hasCurrentExecutionApproval(approved, runId, executionApproval, date()), 'COORDINATION_SCOPE_NOT_CURRENT');
      check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
    } else check(await authorizeRead(db, structuredClone(physical), logical) === true, 'PROOF_JOURNAL_READ_DENIED');
  }
  async function parent(tx, write) {
    let query = SELECT.one.from(PARENT).where({ runId }); if (write) query = query.forUpdate();
    const row = await tx.run(query); check(row, 'PROOF_JOURNAL_PARENT_REQUIRED');
    check(Object.entries(home).every(([name, value]) => row[name] === value));
    check(manifestIdentity(validateManifest(parse(row.manifest))) === identity);
    const state = validateCoordinatedRun(parse(row.checkpoint), approved);
    check(state.runId === runId && row.phase === state.phase && Number.isInteger(row.revision) && row.revision > 0);
    check([state.createdAt, state.cutoverAt, state.retiredAt, state.pending?.startedAt, ...state.receipts.map(item => item.verifiedAt)].filter(Boolean).every(value => Date.parse(value) <= date().getTime()));
    if (write) check(!['completed', 'rolled-back'].includes(state.phase), 'PROOF_JOURNAL_CONFLICT');
    return state;
  }
  function decode(row) {
    check(row && Object.entries(rowScope).every(([name, value]) => row[name] === value));
    check(Number.isInteger(row.revision) && row.revision > 0 && row.revision <= MAX_REVISION
      && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt)) && Date.parse(row.updatedAt) <= date().getTime());
    return validateGitHubRunJournalState(logical, parse(row.journal));
  }
  async function transaction(write, fn) {
    try {
      await guard(write);
      const result = await db.tx(async tx => { await guard(write); const state = await parent(tx, write); const value = await fn(tx, state); await guard(write); return value; });
      await guard(write); return result;
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'PROOF_JOURNAL_UNAVAILABLE'); }
  }
  function monotonic(before, after) {
    check(before.trackedRunIds.every(id => after.trackedRunIds.includes(id)), 'PROOF_JOURNAL_CONFLICT');
    check(before.bindings.every(item => after.bindings.some(next => next.requestId === item.requestId && next.runId === item.runId && next.runAttempt === item.runAttempt)), 'PROOF_JOURNAL_CONFLICT');
    check(before.pendingRequestIds.every(id => after.pendingRequestIds.includes(id) || after.bindings.some(item => item.requestId === id)), 'PROOF_JOURNAL_CONFLICT');
    check(after.bindings.every(item => before.bindings.some(previous => previous.requestId === item.requestId) || before.pendingRequestIds.includes(item.requestId)), 'PROOF_JOURNAL_CONFLICT');
  }
  return {
    scope: Object.freeze({ ...logical, workflows: Object.freeze([...logical.workflows]) }),
    async initialize() {
      return transaction(true, async (tx, state) => {
        const row = await tx.run(SELECT.one.from(TABLE).where(key).forUpdate());
        if (row) return decode(row);
        check(state.phase === 'prepared' && state.direction === 'forward' && state.pending === null && state.receipts.length === 0 && state.cutoverAt === null && state.retiredAt === null, 'PROOF_JOURNAL_CONFLICT');
        await tx.run(INSERT.into(TABLE).entries({ ...rowScope, revision: 1, updatedAt: date().toISOString(), journal: text(empty) }));
        const verified = await tx.run(SELECT.one.from(TABLE).where(key)); check(verified?.revision === 1 && text(decode(verified)) === text(empty), 'PROOF_JOURNAL_UNAVAILABLE');
        return decode(verified);
      });
    },
    async read(value) {
      requested(value);
      return transaction(false, async tx => { const row = await tx.run(SELECT.one.from(TABLE).where(key)); check(row, 'PROOF_JOURNAL_NOT_INITIALIZED'); return decode(row); });
    },
    async update(value, transform) {
      let candidate, writtenRevision;
      try {
        requested(value); check(typeof transform === 'function');
        return await transaction(true, async tx => {
          const row = await tx.run(SELECT.one.from(TABLE).where(key).forUpdate()); check(row, 'PROOF_JOURNAL_NOT_INITIALIZED');
          const before = decode(row), next = validateGitHubRunJournalState(logical, transform(structuredClone(before))); monotonic(before, next);
          check(row.revision < MAX_REVISION);
          candidate = text(next); writtenRevision = row.revision + 1;
          check(await tx.run(UPDATE(TABLE).with({ journal: candidate, revision: writtenRevision, updatedAt: date().toISOString() }).where({ ...key, revision: row.revision })) === 1, 'PROOF_JOURNAL_CONFLICT');
          const verified = await tx.run(SELECT.one.from(TABLE).where(key)); check(verified?.revision === writtenRevision && text(decode(verified)) === candidate, 'PROOF_JOURNAL_UNAVAILABLE');
          return decode(verified);
        });
      } catch (error) {
        // Resolve only exact committed read-back under fresh write authority. Do
        // not re-run a transform or resend a dispatch after an ambiguous reply.
        if (candidate) {
          try {
            return await transaction(true, async tx => {
              const row = await tx.run(SELECT.one.from(TABLE).where(key));
              check(row?.revision === writtenRevision && text(decode(row)) === candidate, 'PROOF_JOURNAL_CONFLICT'); return decode(row);
            });
          } catch { /* Preserve uncertainty; never overwrite an intervening update. */ }
        }
        throw new CoordinationError(error instanceof CoordinationError ? error.code : 'PROOF_JOURNAL_UNAVAILABLE');
      }
    },
  };
}
