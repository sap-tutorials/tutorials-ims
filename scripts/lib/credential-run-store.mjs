// Whole-run metadata persistence only. Explicit DB/authority callbacks; no default
// connection, public execution endpoint, credentials, hashes of values or SQL text.
import cds from '@sap/cds';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError, validateCoordinatedRun, requiredEvidence } from './credential-coordinator.mjs';
import { validateGitHubRunJournalState } from './credential-github-run-journal.mjs';
import { validateProviderJournal } from './credential-provider-journal.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';

const { SELECT, INSERT, UPDATE } = cds.ql;
const TABLE = 'com.sap.developers.ims.CredentialRotationRuns', SECRETS = 'com.sap.developers.ims.Secrets';
const JOURNALS = 'com.sap.developers.ims.CredentialRotationProofJournals';
const PROVIDER_JOURNALS = 'com.sap.developers.ims.CredentialRotationProviderJournals';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX = 1024 * 1024, MAX_REVISION = 2147483647;
function check(ok, code = 'RUN_STORE_INVALID_STATE') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function json(value) { const text = JSON.stringify(canonical(value)); check(Buffer.byteLength(text) <= MAX); return text; }
function parse(text) { check(typeof text === 'string' && Buffer.byteLength(text) <= MAX); return JSON.parse(text); }
function revision(value) { check(Number.isInteger(value) && value >= 0 && value <= MAX_REVISION); }

export function createCredentialRunStore({ manifest, runId, targetId, db, scope, verifyBinding, assertOwnership, authorizeRead, executionApproval, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved), target = approved.tracking.find(item => item.id === targetId);
  shape(scope, ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'databaseSchema', 'secretId']);
  check(target && scope.environment === target.environment && [runId, scope.spaceGuid, scope.serviceGuid, scope.bindingGuid, scope.secretId].every(value => typeof value === 'string' && UUID.test(value))
    && typeof scope.databaseSchema === 'string' && /^[A-Za-z0-9_]{1,127}$/.test(scope.databaseSchema)
    && target.resource === `${scope.serviceGuid}/${scope.databaseSchema}/Secrets/${scope.secretId}` && target.alias === approved.key
    && db && typeof db.tx === 'function' && [verifyBinding, assertOwnership, authorizeRead, now].every(fn => typeof fn === 'function'), 'RUN_STORE_SCOPE_MISMATCH');
  const pinned = structuredClone(scope), manifestText = json(approved), locator = { runId };
  const recordScope = { runId, targetId, manifestIdentity: identity, ...pinned, alias: target.alias };
  function date() { const time = now(); check(time instanceof Date && Number.isFinite(time.getTime())); return time; }
  async function guard(write) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'RUN_STORE_SCOPE_MISMATCH');
    check(await verifyBinding(db, structuredClone(pinned)) === true, 'RUN_STORE_SCOPE_MISMATCH');
    if (write) {
      check(hasCurrentExecutionApproval(approved, runId, executionApproval, date()), 'COORDINATION_SCOPE_NOT_CURRENT');
      check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
    } else check(await authorizeRead(db, structuredClone(pinned), runId) === true, 'RUN_STORE_READ_DENIED');
  }
  function state(value) {
    const checked = validateCoordinatedRun(value, approved);
    check(checked.runId === runId && checked.manifestIdentity === identity && checked.references.old !== checked.references.replacement);
    const timestamps = [checked.createdAt, checked.cutoverAt, checked.retiredAt, checked.pending?.startedAt, ...checked.receipts.map(receipt => receipt.verifiedAt)].filter(Boolean);
    check(timestamps.every(time => Date.parse(time) <= date().getTime()));
    if (checked.cutoverAt !== null) check(Date.parse(checked.cutoverAt) >= Date.parse(checked.createdAt)
      && requiredEvidence(approved, 'cutover').filter(item => item.operation !== 'tracking-new')
        .every(item => checked.receipts.some(receipt => receipt.operation === item.operation && receipt.targetId === item.targetId)));
    return checked;
  }
  function decode(row) {
    check(row && Object.entries(recordScope).every(([key, value]) => row[key] === value), 'RUN_STORE_SCOPE_MISMATCH');
    revision(row.revision); check(row.revision > 0);
    check(manifestIdentity(validateManifest(parse(row.manifest))) === identity);
    const checked = state(parse(row.checkpoint));
    check(row.phase === checked.phase && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt))
      && Date.parse(row.updatedAt) >= Date.parse(checked.createdAt) && Date.parse(row.updatedAt) <= date().getTime());
    return { revision: row.revision, state: checked };
  }
  function transition(before, after) {
    check(before.createdAt === after.createdAt && json(before.references) === json(after.references), 'RUN_STORE_CONFLICT');
    if (before.cutoverAt !== null) check(after.cutoverAt === before.cutoverAt, 'RUN_STORE_CONFLICT');
    if (before.direction === 'rollback') check(after.direction === 'rollback', 'RUN_STORE_CONFLICT');
    if (before.retiredAt !== null) {
      check(after.retiredAt === before.retiredAt && after.direction === 'forward', 'RUN_STORE_CONFLICT');
      const retired = value => value.receipts.find(receipt => receipt.operation === 'retire-old' && receipt.targetId === approved.provider.id);
      check(json(retired(before)) === json(retired(after)), 'RUN_STORE_CONFLICT');
    }
    check(!['completed', 'rolled-back'].includes(before.phase), 'RUN_STORE_CONFLICT');
  }
  async function transaction(write, fn) {
    try {
      await guard(write);
      const value = await db.tx(async tx => { await guard(write); const result = await fn(tx); await guard(write); return result; });
      await guard(write); return value;
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUN_STORE_UNAVAILABLE'); }
  }
  const api = {
    scope: Object.freeze(pinned),
    async load() {
      return transaction(false, async tx => {
        const row = await tx.run(SELECT.one.from(TABLE).where(locator));
        return row ? decode(row) : { revision: 0, state: null };
      });
    },
    async save(value, expectedRevision) {
      try {
        revision(expectedRevision); const candidate = state(value), payload = json(candidate);
        return await transaction(true, async tx => {
          const aliases = await tx.run(SELECT.from(SECRETS).columns('ID').where({ key: target.alias }));
          check(aliases.length === 1 && aliases[0].ID === pinned.secretId, 'RUN_STORE_SCOPE_MISMATCH');
          // The existing tracking row serializes the first insert as well as writes
          // when no run row exists yet; a local filesystem lock is not substituted.
          check(await tx.run(SELECT.one.from(SECRETS).columns('ID').where({ ID: pinned.secretId, key: target.alias }).forUpdate()), 'RUN_STORE_SCOPE_MISMATCH');
          const row = await tx.run(SELECT.one.from(TABLE).where(locator).forUpdate());
          if (row) {
            const current = decode(row);
            // Exact candidate/read-back can settle an acknowledged-or-lost write.
            // A stale different candidate never overwrites a newer checkpoint.
            if (json(current.state) === payload && (current.revision === expectedRevision || current.revision === expectedRevision + 1)) return current;
            check(current.revision === expectedRevision, 'RUN_STORE_CONFLICT'); transition(current.state, candidate);
          } else {
            check(expectedRevision === 0 && candidate.phase === 'prepared' && candidate.direction === 'forward' && candidate.pending === null
              && candidate.cutoverAt === null && candidate.retiredAt === null && candidate.receipts.length === 0, 'RUN_STORE_CONFLICT');
          }
          check(expectedRevision < MAX_REVISION);
          if (candidate.phase === 'completed') {
            const journals = await tx.run(SELECT.from(JOURNALS).where(locator));
            for (const journal of journals) {
              check(Object.entries(recordScope).every(([name, value]) => journal[name] === value), 'RUN_STORE_SCOPE_MISMATCH');
              const body = parse(journal.journal);
              const validated = validateGitHubRunJournalState({ runId, manifestIdentity: identity, repositoryId: journal.repositoryId, ownerId: journal.ownerId, workflows: body.scope?.workflows }, body);
              check(validated.pendingRequestIds.length === 0, 'RUN_STORE_CONFLICT');
            }
          }
          if (['completed', 'rolled-back'].includes(candidate.phase) && approved.provider.type === 'ai-core') {
            const journal = await tx.run(SELECT.one.from(PROVIDER_JOURNALS).where(locator));
            check(journal && Object.entries(recordScope).every(([name, value]) => journal[name] === value)
              && Number.isInteger(journal.revision) && journal.revision > 0 && journal.revision <= MAX_REVISION
              && typeof journal.updatedAt === 'string' && Number.isFinite(Date.parse(journal.updatedAt)) && Date.parse(journal.updatedAt) >= Date.parse(candidate.createdAt)
              && Date.parse(journal.updatedAt) <= date().getTime(), 'RUN_STORE_SCOPE_MISMATCH');
            const body = parse(journal.journal), validated = validateProviderJournal(body.scope, body);
            check(validated.scope.runId === runId && validated.scope.manifestIdentity === identity
              && validated.scope.native.serviceGuid === approved.provider.resource && validated.scope.native.environment === approved.provider.environment
              && Object.keys(candidate.references).every(name => validated.scope.references[name] === candidate.references[name])
              && validated.attempts.every(item => item.jobGuid !== null && Date.parse(item.startedAt) >= Date.parse(candidate.createdAt)
                && Date.parse(item.startedAt) <= date().getTime()), 'RUN_STORE_CONFLICT');
            const operation = candidate.phase === 'completed' ? 'retire-old' : 'remove-unused-replacement';
            const receipt = candidate.receipts.find(item => item.operation === operation && item.targetId === approved.provider.id);
            check(receipt && validated.attempts.some(item => item.operation === operation && item.intentId === receipt.intentId), 'RUN_STORE_CONFLICT');
          }
          const next = { ...recordScope, revision: expectedRevision + 1, phase: candidate.phase, updatedAt: date().toISOString(), manifest: manifestText, checkpoint: payload };
          await guard(true);
          if (row) check(await tx.run(UPDATE(TABLE).with({ revision: next.revision, phase: next.phase, updatedAt: next.updatedAt, checkpoint: payload }).where({ ...locator, revision: expectedRevision })) === 1, 'RUN_STORE_CONFLICT');
          else await tx.run(INSERT.into(TABLE).entries(next));
          const verified = await tx.run(SELECT.one.from(TABLE).where(locator));
          const restored = decode(verified);
          check(restored.revision === next.revision && json(restored.state) === payload, 'RUN_STORE_UNAVAILABLE');
          return restored;
        });
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUN_STORE_UNAVAILABLE'); }
    },
    async status() {
      const current = await api.load(), value = current.state;
      return { runId, manifestIdentity: identity, environment: pinned.environment, revision: current.revision,
        phase: value?.phase ?? 'not-recorded', completionRecorded: value?.phase === 'completed', operationalReady: false,
        cutoverAt: value?.cutoverAt ?? null, retiredAt: value?.retiredAt ?? null, receiptCount: value?.receipts.length ?? 0,
        pending: value?.pending ? { operation: value.pending.operation, targetId: value.pending.targetId, mayHaveExecuted: value.pending.mayHaveExecuted } : null };
    },
  };
  return api;
}
