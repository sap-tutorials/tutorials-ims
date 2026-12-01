// Explicit DB service only. No cds.connect, hybrid profile/VCAP lookup, HTTP
// management surface, credential material, default database or raw SQL.
import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';

const { SELECT, INSERT, UPDATE } = cds.ql;
const SECRETS = 'com.sap.developers.ims.Secrets', HISTORY = 'com.sap.developers.ims.CredentialRotationTracking';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const STAGES = { 'tracking-new': 'cutover-reconciled', 'tracking-old': 'original-restored', 'tracking-complete': 'post-retirement-reconciled' };
const FIELDS = ['ID', 'key', 'lastRotatedAt', 'rotationOwner', 'expiresAt', 'modifiedAt'];
function check(ok, code = 'TRACKING_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function timestamp(value) {
  check(value === null || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19));
}
function expiry(value) { check(value === null || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value); }
function metadata(row) {
  check(row && UUID.test(row.ID) && typeof row.key === 'string');
  const value = Object.fromEntries(['lastRotatedAt', 'rotationOwner', 'expiresAt', 'modifiedAt'].map(key => [key, row[key] ?? null]));
  timestamp(value.lastRotatedAt); timestamp(value.modifiedAt); expiry(value.expiresAt);
  check(value.rotationOwner === null || typeof value.rotationOwner === 'string' && value.rotationOwner.length <= 120 && EMAIL.test(value.rotationOwner));
  return value;
}
function same(a, b) { return Object.keys(a).every(key => a[key] === b[key]); }
function snapshot(row, prefix) { return Object.fromEntries(['LastRotatedAt', 'RotationOwner', 'ExpiresAt', 'ModifiedAt'].map(key => [key[0].toLowerCase() + key.slice(1), row[`${prefix}${key}`] ?? null])); }
function flattened(value, prefix) { return Object.fromEntries(Object.entries(value).map(([key, item]) => [`${prefix}${key[0].toUpperCase()}${key.slice(1)}`, item])); }

export function createCredentialTrackingClient({ manifest, runId, references, targetId, db, scope, verifyBinding, assertOwnership, readProviderMetadata, executionApproval, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), identity = manifestIdentity(approved), target = approved.tracking.find(item => item.id === targetId);
  shape(scope, ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'databaseSchema', 'secretId']);
  check(target && scope.environment === target.environment && [scope.spaceGuid, scope.serviceGuid, scope.bindingGuid, scope.secretId, runId].every(value => typeof value === 'string' && UUID.test(value))
    && typeof scope.databaseSchema === 'string' && /^[A-Za-z0-9_]{1,127}$/.test(scope.databaseSchema)
    && target.resource === `${scope.serviceGuid}/${scope.databaseSchema}/Secrets/${scope.secretId}` && target.alias === approved.key
    && references && UUID.test(references.old) && UUID.test(references.replacement) && references.old !== references.replacement
    && db && typeof db.tx === 'function' && [verifyBinding, assertOwnership, readProviderMetadata, now].every(fn => typeof fn === 'function'));
  const pinned = structuredClone(scope), refs = structuredClone(references), key = { runId, targetId };
  const recordScope = { ...key, manifestIdentity: identity, ...pinned, alias: target.alias, oldReference: refs.old, replacementReference: refs.replacement };
  function date() { const value = now(); check(value instanceof Date && Number.isFinite(value.getTime())); return value; }
  async function guard() {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TRACKING_SCOPE_MISMATCH');
    check(hasCurrentExecutionApproval(approved, runId, executionApproval, date()), 'COORDINATION_SCOPE_NOT_CURRENT');
    check(await verifyBinding(db, structuredClone(pinned)) === true, 'TRACKING_SCOPE_MISMATCH');
    check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
  }
  function receipts(record) {
    check(typeof record.receipts === 'string' && Buffer.byteLength(record.receipts) <= 65536);
    const values = JSON.parse(record.receipts); check(Array.isArray(values) && values.length <= 64);
    for (const value of values) {
      shape(value, ['operation', 'intentId', 'challenge', 'reference', 'verifiedAt', 'proofReference']);
      check(Object.hasOwn(STAGES, value.operation) && [value.intentId, value.challenge, value.reference, value.proofReference].every(item => UUID.test(item)));
      check(value.reference === (value.operation === 'tracking-old' ? refs.old : refs.replacement)); timestamp(value.verifiedAt); check(value.verifiedAt !== null);
    }
    return values;
  }
  function validateRecord(row) {
    check(row && same(recordScope, row), 'TRACKING_CONFLICT');
    check(['baseline-recorded', ...Object.values(STAGES)].includes(row.stage));
    metadata({ ID: pinned.secretId, key: target.alias, ...snapshot(row, 'before') });
    metadata({ ID: pinned.secretId, key: target.alias, ...snapshot(row, 'expected') });
    timestamp(row.cutoverAt ?? null);
    const ledger = receipts(row), expected = snapshot(row, 'expected'), before = snapshot(row, 'before');
    if (row.stage === 'baseline-recorded') check(ledger.length === 0 && row.cutoverAt == null && same(before, expected));
    else {
      const operation = Object.keys(STAGES).find(name => STAGES[name] === row.stage);
      check(ledger.at(-1)?.operation === operation);
      if (operation === 'tracking-old') check(same({ lastRotatedAt: before.lastRotatedAt, rotationOwner: before.rotationOwner, expiresAt: before.expiresAt }, expected));
      else check(row.cutoverAt != null && expected.lastRotatedAt === row.cutoverAt && expected.rotationOwner === approved.owner);
    }
    return row;
  }
  async function load(tx) {
    // Duplicate aliases are ambiguous even when an individual UUID was supplied.
    const aliases = await tx.run(SELECT.from(SECRETS).columns('ID').where({ key: target.alias }));
    check(aliases.length === 1 && aliases[0].ID === pinned.secretId, 'TRACKING_CONFLICT');
    const secret = await tx.run(SELECT.one.from(SECRETS).columns(...FIELDS).where({ ID: pinned.secretId, key: target.alias }).forUpdate());
    check(secret && secret.ID === pinned.secretId && secret.key === target.alias, 'TRACKING_CONFLICT');
    const current = metadata(secret), record = await tx.run(SELECT.one.from(HISTORY).where(key).forUpdate());
    if (record) validateRecord(record);
    return { current, record };
  }
  async function transaction(fn) {
    try {
      await guard();
      const result = await db.tx(async tx => { await guard(); const value = await fn(tx); await guard(); return value; });
      await guard(); return result;
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'TRACKING_DATABASE_UNAVAILABLE'); }
  }
  function intentGuard(intent, context) {
    check(intent && context && Object.hasOwn(STAGES, intent.operation) && intent.targetId === targetId && UUID.test(intent.id) && UUID.test(intent.challenge)
      && context.runId === runId && context.manifestIdentity === identity && context.expectedReference === (intent.operation === 'tracking-old' ? refs.old : refs.replacement));
    check(intent.operation !== 'tracking-old' || context.retiredAt == null, 'FORWARD_RECOVERY_REQUIRED');
    if (intent.operation !== 'tracking-old') { timestamp(context.cutoverAt); check(context.cutoverAt !== null && Date.parse(context.cutoverAt) <= date().getTime(), 'CUTOVER_NOT_VERIFIED'); }
    check(intent.operation !== 'tracking-complete' || context.retiredAt != null, 'RETIREMENT_NOT_VERIFIED');
  }
  function receipt(intent, context, record) {
    const proof = receipts(record).findLast(value => value.operation === intent.operation);
    check(proof && record.stage === STAGES[intent.operation], 'TRACKING_UPDATE_UNVERIFIED');
    return { runId, manifestIdentity: identity, operation: intent.operation, targetId, intentId: intent.id, challenge: intent.challenge,
      reference: context.expectedReference, verifiedAt: date().toISOString(), proofReference: proof.proofReference, verified: true };
  }
  async function provider() {
    const value = await readProviderMetadata(refs.replacement);
    shape(value, ['reference', 'expiresAt', 'verifiedAt', 'proofReference']); expiry(value.expiresAt); timestamp(value.verifiedAt);
    check(value.reference === refs.replacement && UUID.test(value.proofReference) && value.verifiedAt !== null
      && Date.parse(value.verifiedAt) <= date().getTime() && date().getTime() - Date.parse(value.verifiedAt) <= 300000, 'TRACKING_PROVIDER_METADATA_REQUIRED');
    return value;
  }
  return {
    scope: Object.freeze(pinned),
    async prepare() {
      return transaction(async tx => {
        const { current, record } = await load(tx);
        if (record) { check(same(snapshot(record, 'expected'), current), 'TRACKING_CONFLICT'); return { recorded: true }; }
        await tx.run(INSERT.into(HISTORY).entries({ ...recordScope, ...flattened(current, 'before'), ...flattened(current, 'expected'), stage: 'baseline-recorded', cutoverAt: null, receipts: '[]' }));
        const verified = await tx.run(SELECT.one.from(HISTORY).where(key));
        check(verified, 'TRACKING_UPDATE_UNVERIFIED'); validateRecord(verified);
        check(same(current, snapshot(verified, 'before')), 'TRACKING_UPDATE_UNVERIFIED');
        return { recorded: true };
      });
    },
    async reconcile(intent, context) {
      intentGuard(intent, context);
      return transaction(async tx => {
        const { current, record } = await load(tx); check(record, 'TRACKING_BASELINE_REQUIRED');
        if (!same(snapshot(record, 'expected'), current)) return { state: 'conflict' };
        if (intent.operation !== 'tracking-old' && record.cutoverAt != null && record.cutoverAt !== context.cutoverAt) return { state: 'conflict' };
        if (record.stage === STAGES[intent.operation]) {
          check(intent.operation === 'tracking-old' || record.cutoverAt === context.cutoverAt, 'TRACKING_CONFLICT');
          return { state: 'applied', receipt: receipt(intent, context, record) };
        }
        const allowed = intent.operation === 'tracking-new' ? ['baseline-recorded'] : intent.operation === 'tracking-old' ? ['baseline-recorded', 'cutover-reconciled'] : ['cutover-reconciled'];
        return { state: allowed.includes(record.stage) ? 'not-applied' : 'conflict' };
      });
    },
    async execute(intent, context) {
      intentGuard(intent, context);
      return transaction(async tx => {
        const { current, record } = await load(tx); check(record, 'TRACKING_BASELINE_REQUIRED'); check(same(snapshot(record, 'expected'), current), 'TRACKING_CONFLICT');
        check(intent.operation === 'tracking-old' || record.cutoverAt == null || record.cutoverAt === context.cutoverAt, 'TRACKING_CONFLICT');
        if (record.stage === STAGES[intent.operation]) {
          check(intent.operation === 'tracking-old' || record.cutoverAt === context.cutoverAt, 'TRACKING_CONFLICT');
          return receipt(intent, context, record);
        }
        const allowed = intent.operation === 'tracking-new' ? ['baseline-recorded'] : intent.operation === 'tracking-old' ? ['baseline-recorded', 'cutover-reconciled'] : ['cutover-reconciled'];
        check(allowed.includes(record.stage), 'TRACKING_CONFLICT');
        let wanted;
        if (intent.operation === 'tracking-old') wanted = snapshot(record, 'before');
        else { const known = await provider(); wanted = { lastRotatedAt: context.cutoverAt, rotationOwner: approved.owner, expiresAt: known.expiresAt }; }
        const data = { lastRotatedAt: wanted.lastRotatedAt, rotationOwner: wanted.rotationOwner, expiresAt: wanted.expiresAt };
        await guard();
        const updated = await tx.run(UPDATE(SECRETS).with(data).where({ ID: pinned.secretId, key: target.alias, ...current }));
        check(updated === 1, 'TRACKING_CONFLICT');
        const verified = metadata(await tx.run(SELECT.one.from(SECRETS).columns(...FIELDS).where({ ID: pinned.secretId })));
        check(same(data, verified), 'TRACKING_UPDATE_UNVERIFIED');
        const proof = { operation: intent.operation, intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference, verifiedAt: date().toISOString(), proofReference: randomUUID() };
        const next = { ...record, ...flattened(verified, 'expected'), stage: STAGES[intent.operation], cutoverAt: intent.operation === 'tracking-old' ? record.cutoverAt : context.cutoverAt, receipts: JSON.stringify([...receipts(record), proof]) };
        validateRecord(next);
        check(await tx.run(UPDATE(HISTORY).with({ ...flattened(verified, 'expected'), stage: next.stage, cutoverAt: next.cutoverAt, receipts: next.receipts }).where(key)) === 1, 'TRACKING_UPDATE_UNVERIFIED');
        const stored = await tx.run(SELECT.one.from(HISTORY).where(key));
        check(stored && stored.stage === next.stage && stored.cutoverAt === next.cutoverAt && stored.receipts === next.receipts
          && same(snapshot(stored, 'expected'), verified), 'TRACKING_UPDATE_UNVERIFIED');
        validateRecord(stored); return receipt(intent, context, stored);
      });
    },
  };
}
