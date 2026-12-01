// Internal coordination protocol, tested with explicit fake adapters. No SDK/client,
// environment credential lookup, live CLI entry point, or operational approval bypass.
import { randomUUID } from 'node:crypto';
import { assessManifest, manifestIdentity, validateManifest } from './credential-manifest.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PHASES = ['prepared', 'propagation-verified', 'cutover-verified', 'retiring', 'retirement-verified', 'completed', 'reconciliation-required', 'recovery-required', 'rolling-back', 'rolled-back'];
const FRESH_MS = 300000;
const ERROR_CODES = new Set([
  'INVALID_COORDINATION_CHECKPOINT', 'INVALID_COORDINATION_STAGE', 'COORDINATION_SCOPE_TOO_LARGE',
  'CUTOVER_PHASE_INVALID', 'CUTOVER_EVIDENCE_REQUIRED', 'COORDINATION_ADAPTER_REQUIRED',
  'COORDINATION_ALREADY_TERMINAL', 'UNAPPROVED_COORDINATION_TARGET', 'PENDING_STEP_MISMATCH',
  'COORDINATED_RUNNER_NOT_REGISTERED',
  'SERVICE_KEY_JOB_FAILED',
  'COORDINATION_SCOPE_NOT_CURRENT', 'COORDINATION_OWNERSHIP_LOST', 'COORDINATION_OWNERSHIP_UNVERIFIED',
  'COORDINATION_DIRECTION_CONFLICT', 'NO_PENDING_STEP',
  'RUN_LOCKED',
  'PROVIDER_REFERENCES_NOT_VERIFIED', 'DESTINATION_NOT_VERIFIED',
  'INVALID_WRITE_VERSION', 'CONDITIONAL_RETRY_NOT_ALLOWED',
  'CREDSTORE_INVALID_BINDING', 'CREDSTORE_UNSAFE_RUNTIME', 'CREDSTORE_TRANSPORT_FAILED',
  'CREDSTORE_INVALID_RESPONSE', 'CREDSTORE_PRECONDITION_FAILED', 'CREDSTORE_UPDATE_UNVERIFIED',
  'CREDSTORE_MATERIAL_UNAVAILABLE', 'CREDSTORE_SCOPE_MISMATCH',
  'GITHUB_SCOPE_MISMATCH', 'GITHUB_UNSAFE_RUNTIME', 'GITHUB_LEASE_REQUIRED', 'GITHUB_AUTH_UNAVAILABLE',
  'GITHUB_REQUEST_FAILED', 'GITHUB_INVALID_RESPONSE', 'GITHUB_REQUEST_UNCERTAIN', 'GITHUB_SECRET_MISSING',
  'GITHUB_SOURCE_DRIFT', 'GITHUB_DISPATCH_UNCERTAIN', 'GITHUB_DRAIN_UNKNOWN', 'GITHUB_UPDATE_UNCERTAIN',
  'GITHUB_PROOF_FAILED', 'GITHUB_PROOF_PENDING', 'GITHUB_CONFLICT',
  'TRACKING_SCOPE_MISMATCH', 'TRACKING_DATABASE_UNAVAILABLE', 'TRACKING_CONFLICT',
  'TRACKING_BASELINE_REQUIRED', 'TRACKING_UPDATE_UNVERIFIED', 'TRACKING_PROVIDER_METADATA_REQUIRED',
  'RUN_STORE_CONFLICT', 'RUN_STORE_UNAVAILABLE', 'RUN_STORE_INVALID_STATE',
  'RUN_STORE_SCOPE_MISMATCH', 'RUN_STORE_READ_DENIED',
  'PROOF_JOURNAL_SCOPE_MISMATCH', 'PROOF_JOURNAL_UNAVAILABLE', 'PROOF_JOURNAL_CONFLICT',
  'PROOF_JOURNAL_PARENT_REQUIRED', 'PROOF_JOURNAL_NOT_INITIALIZED', 'PROOF_JOURNAL_READ_DENIED',
  'RESOURCE_LEASE_SCOPE_MISMATCH', 'RESOURCE_LEASE_UNAVAILABLE', 'RESOURCE_LEASE_CONFLICT',
  'RESOURCE_LEASE_NOT_REGISTERED', 'RESOURCE_LEASE_EXPIRED', 'RESOURCE_LEASE_FENCING_REQUIRED',
  'RESOURCE_LEASE_NOT_QUIESCENT',
  'LEASE_SUPERVISION_LOST', 'LEASE_ACTION_BUSY', 'LEASE_WORK_UNSETTLED',
  'RUNTIME_SCOPE_MISMATCH', 'RUNTIME_PROOF_INVALID', 'RUNTIME_PROOF_MISMATCH',
  'RUNTIME_PROOF_EXPIRED', 'RUNTIME_INSTANCE_DRIFT',
  'RUNTIME_STATE_UNINITIALIZED', 'RUNTIME_STATE_BUSY', 'RUNTIME_SOURCE_CONFLICT',
  'RUNTIME_ADMISSION_LOST',
  'AICORE_SCOPE_MISMATCH', 'AICORE_ADMISSION_LOST', 'AICORE_MATERIAL_UNAVAILABLE',
  'AICORE_AUTH_UNVERIFIED', 'AICORE_DELETE_UNCERTAIN', 'AICORE_WORK_UNSETTLED',
  'AICORE_CF_UNSAFE_RUNTIME', 'AICORE_CF_AUTH_UNAVAILABLE', 'AICORE_CF_REQUEST_FAILED',
  'AICORE_CF_INVALID_RESPONSE', 'AICORE_CF_SCOPE_DRIFT',
  'PROVIDER_JOURNAL_SCOPE_MISMATCH', 'PROVIDER_JOURNAL_UNAVAILABLE', 'PROVIDER_JOURNAL_CONFLICT',
  'PROVIDER_JOURNAL_NOT_INITIALIZED', 'PROVIDER_JOURNAL_PARENT_REQUIRED', 'PROVIDER_JOURNAL_READ_DENIED',
  'AICORE_MATERIAL_SESSION_UNAVAILABLE', 'AICORE_MATERIAL_SESSION_EXPIRED',
  'AICORE_MATERIAL_SESSION_CLOSED', 'AICORE_MATERIAL_SESSION_BUSY', 'AICORE_MATERIAL_SESSION_CONFLICT',
  'RETIREMENT_NOT_READY', 'COMPLETION_NOT_READY', 'ROLLBACK_NOT_READY', 'FORWARD_RECOVERY_REQUIRED',
  'ORIGINAL_NOT_VERIFIED', 'CUTOVER_NOT_VERIFIED', 'RETIREMENT_NOT_VERIFIED', 'INVALID_ADAPTER_RESULT',
  'COORDINATION_RECONCILIATION_REQUIRED', 'INVALID_ADAPTER_PROOF', 'COORDINATION_STEP_FAILED',
]);

export class CoordinationError extends Error {
  constructor(code) { super('Coordination cannot proceed; inspect the secret-free checkpoint and blocker codes.'); this.code = ERROR_CODES.has(code) ? code : 'COORDINATION_STEP_FAILED'; }
}
function check(ok, code = 'INVALID_COORDINATION_CHECKPOINT') { if (!ok) throw new CoordinationError(code); }
function shape(value, keys) {
  check(value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).sort().join(',') === [...keys].sort().join(','));
}
function uuid(value) { check(typeof value === 'string' && UUID.test(value)); }
function date(value) { check(typeof value === 'string' && DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value); }
function time(now) { check(now instanceof Date && Number.isFinite(now.getTime())); return now.getTime(); }
function writeVersion(value, operation, targetId, manifest) {
  shape(value, ['kind', 'etag']);
  check(value.kind === 'credstore-etag' && typeof value.etag === 'string' && /^"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"$/i.test(value.etag)
    && ['destination-new', 'destination-old'].includes(operation)
    && manifest.destinations.some(target => target.id === targetId && target.type === 'credstore'), 'INVALID_WRITE_VERSION');
}
function sameWriteVersion(left, right) { return left?.kind === right?.kind && left?.etag === right?.etag; }
function fresh(stamp, now) { return stamp != null && Date.parse(stamp) <= time(now) && time(now) - Date.parse(stamp) <= FRESH_MS; }

export function requiredEvidence(manifest, stage) {
  const m = validateManifest(manifest);
  const suffix = stage === 'cutover' ? 'new' : stage === 'rollback' ? 'old' : stage === 'completion' ? 'post-retire' : null;
  check(suffix, 'INVALID_COORDINATION_STAGE');
  const result = [{ operation: `provider-${suffix}`, targetId: m.provider.id }];
  if (stage === 'cutover') result.unshift({ operation: 'provider-old', targetId: m.provider.id });
  for (const target of m.destinations) result.push({ operation: `destination-${suffix}`, targetId: target.id });
  for (const consumer of m.consumers) {
    for (const instance of consumer.instances) {
      check(result.length < 5000, 'COORDINATION_SCOPE_TOO_LARGE');
      result.push({ operation: `consumer-${suffix}`, targetId: `${consumer.id}/${instance}` });
    }
    if (stage !== 'completion') result.push({ operation: `drain-${suffix}`, targetId: consumer.id });
  }
  if (stage === 'completion') result.push({ operation: 'old-rejected', targetId: m.provider.id });
  for (const target of m.tracking) result.push({ operation: stage === 'completion' ? 'tracking-complete' : `tracking-${suffix}`, targetId: target.id });
  if (stage === 'completion') result.push({ operation: 'cleanup', targetId: m.provider.id });
  check(result.length <= 5000, 'COORDINATION_SCOPE_TOO_LARGE');
  return result;
}
function allowedOperations(manifest) {
  return [...['cutover', 'completion', 'rollback'].flatMap(stage => requiredEvidence(manifest, stage)),
    { operation: 'retire-old', targetId: manifest.provider.id }, { operation: 'remove-unused-replacement', targetId: manifest.provider.id }];
}
function expectedReference(state, operation) {
  return operation === 'old-rejected' || operation === 'retire-old' || operation.endsWith('-old') ? state.references.old : state.references.replacement;
}
function receiptFor(state, { operation, targetId }) { return state.receipts.find(receipt => receipt.operation === operation && receipt.targetId === targetId); }
function receiptShape(receipt, state, allowed) {
  shape(receipt, ['runId', 'manifestIdentity', 'operation', 'targetId', 'intentId', 'challenge', 'reference', 'verifiedAt', 'proofReference', 'verified']);
  check(receipt.runId === state.runId && receipt.manifestIdentity === state.manifestIdentity
    && allowed.some(item => item.operation === receipt.operation && item.targetId === receipt.targetId)
    && receipt.reference === expectedReference(state, receipt.operation) && receipt.verified === true);
  uuid(receipt.intentId); uuid(receipt.challenge); uuid(receipt.proofReference); date(receipt.verifiedAt);
  check(Date.parse(receipt.verifiedAt) >= Date.parse(state.createdAt));
}

export function createCoordinatedRun(manifest, runId, references, now = new Date()) {
  const state = { version: 2, runId, manifestIdentity: manifestIdentity(manifest), direction: 'forward', phase: 'prepared', createdAt: new Date(time(now)).toISOString(),
    references: structuredClone(references), cutoverAt: null, retiredAt: null, pending: null, receipts: [] };
  return validateCoordinatedRun(state, manifest);
}
export function validateCoordinatedRun(state, manifest) {
  shape(state, ['version', 'runId', 'manifestIdentity', 'direction', 'phase', 'createdAt', 'references', 'cutoverAt', 'retiredAt', 'pending', 'receipts']);
  check(state.version === 2 && state.manifestIdentity === manifestIdentity(manifest) && PHASES.includes(state.phase) && ['forward', 'rollback'].includes(state.direction));
  uuid(state.runId); date(state.createdAt);
  shape(state.references, ['old', 'replacement']); uuid(state.references.old); uuid(state.references.replacement);
  check(state.references.old !== state.references.replacement);
  for (const field of ['cutoverAt', 'retiredAt']) if (state[field] !== null) { date(state[field]); check(Date.parse(state[field]) >= Date.parse(state.createdAt)); }
  const allowed = allowedOperations(manifest);
  check(Array.isArray(state.receipts) && state.receipts.length <= allowed.length);
  state.receipts.forEach(receipt => receiptShape(receipt, state, allowed));
  check(new Set(state.receipts.map(receipt => `${receipt.operation}:${receipt.targetId}`)).size === state.receipts.length);
  if (state.pending !== null) {
    shape(state.pending, ['id', 'challenge', 'operation', 'targetId', 'startedAt', 'mayHaveExecuted', 'writeVersion']);
    uuid(state.pending.id); uuid(state.pending.challenge); date(state.pending.startedAt);
    check(Date.parse(state.pending.startedAt) >= Date.parse(state.createdAt)
      && allowed.some(item => item.operation === state.pending.operation && item.targetId === state.pending.targetId));
    check(typeof state.pending.mayHaveExecuted === 'boolean');
    if (state.pending.writeVersion !== null) writeVersion(state.pending.writeVersion, state.pending.operation, state.pending.targetId, manifest);
  }
  if (state.retiredAt !== null) {
    const retired = receiptFor(state, { operation: 'retire-old', targetId: manifest.provider.id });
    check(state.direction === 'forward' && state.cutoverAt !== null && retired?.verifiedAt === state.retiredAt && Date.parse(state.retiredAt) >= Date.parse(state.cutoverAt));
  }
  if (state.phase === 'completed') {
    const cleanup = receiptFor(state, { operation: 'cleanup', targetId: manifest.provider.id });
    check(state.pending === null && state.retiredAt !== null && cleanup
      && requiredEvidence(manifest, 'completion').every(item => Date.parse(receiptFor(state, item)?.verifiedAt) >= Date.parse(state.retiredAt)
        && Date.parse(receiptFor(state, item)?.verifiedAt) <= Date.parse(cleanup.verifiedAt)));
  }
  if (state.phase === 'rolled-back') {
    const removed = receiptFor(state, { operation: 'remove-unused-replacement', targetId: manifest.provider.id });
    check(state.direction === 'rollback' && state.pending === null && state.retiredAt === null && removed
      && requiredEvidence(manifest, 'rollback').every(item => Date.parse(receiptFor(state, item)?.verifiedAt) <= Date.parse(removed.verifiedAt)));
  }
  return structuredClone(state);
}
function scopeBlockers(manifest, observation, now, runId, executionApproval) {
  const report = assessManifest(manifest, { observation, now });
  return report.blockers.filter(item => !['COORDINATED_ADAPTER_NOT_INTEGRATED', 'DEV_ACCEPTANCE_NOT_RECORDED'].includes(item.code)
    && !(item.code === 'APPROVAL_NOT_CURRENT' && hasCurrentExecutionApproval(manifest, runId, executionApproval, now)));
}
function evidenceBlockers(state, manifest, stage, now, omit = []) {
  const blockers = [];
  for (const item of requiredEvidence(manifest, stage).filter(item => !omit.includes(item.operation))) {
    const receipt = receiptFor(state, item);
    if (!receipt) blockers.push({ code: 'EVIDENCE_MISSING', target: `${item.operation}:${item.targetId}` });
    else if (!fresh(receipt.verifiedAt, now)) blockers.push({ code: 'EVIDENCE_NOT_CURRENT', target: `${item.operation}:${item.targetId}` });
    else if (stage === 'completion' && Date.parse(receipt.verifiedAt) < Date.parse(state.retiredAt)) blockers.push({ code: 'EVIDENCE_PRECEDES_RETIREMENT', target: `${item.operation}:${item.targetId}` });
  }
  return blockers;
}
function result(blockers) {
  // Eligibility describes the internal protocol only, not authenticated discovery,
  // trusted-adapter installation or approved live acceptance. No runner is enabled.
  return { eligible: blockers.length === 0, operationalReady: false, blockers };
}
export function retirementReadiness(state, manifest, { observation, approval, executionApproval, now = new Date() } = {}) {
  validateCoordinatedRun(state, manifest);
  const blockers = [...scopeBlockers(manifest, observation, now, state.runId, executionApproval), ...evidenceBlockers(state, manifest, 'cutover', now)];
  if (state.pending) blockers.push({ code: 'SIDE_EFFECT_UNSETTLED', target: state.pending.targetId });
  if (!state.cutoverAt) blockers.push({ code: 'CUTOVER_NOT_VERIFIED', target: null });
  else if (time(now) - Date.parse(state.cutoverAt) < manifest.continuity.minimumOverlapSeconds * 1000) blockers.push({ code: 'OVERLAP_NOT_ELAPSED', target: null });
  if (state.retiredAt || state.direction === 'rollback' || ['rolled-back', 'completed'].includes(state.phase)) blockers.push({ code: 'RETIREMENT_PHASE_INVALID', target: null });
  let approved = false;
  if (approval) {
    try {
      shape(approval, ['runId', 'manifestIdentity', 'reference', 'approvedAt', 'expiresAt']);
      uuid(approval.reference); date(approval.approvedAt); date(approval.expiresAt);
      approved = approval.runId === state.runId && approval.manifestIdentity === state.manifestIdentity
        && Date.parse(approval.approvedAt) <= time(now) && Date.parse(approval.expiresAt) > time(now)
        && Date.parse(approval.expiresAt) > Date.parse(approval.approvedAt);
    } catch { approved = false; }
  }
  if (!approved) blockers.push({ code: 'RETIREMENT_APPROVAL_REQUIRED', target: null });
  return result(blockers);
}
export function completionReadiness(state, manifest, { observation, executionApproval, now = new Date(), omitCleanup = false } = {}) {
  validateCoordinatedRun(state, manifest);
  const blockers = [...scopeBlockers(manifest, observation, now, state.runId, executionApproval), ...evidenceBlockers(state, manifest, 'completion', now, omitCleanup ? ['cleanup'] : [])];
  if (!state.retiredAt) blockers.push({ code: 'RETIREMENT_NOT_VERIFIED', target: null });
  if (state.pending) blockers.push({ code: 'SIDE_EFFECT_UNSETTLED', target: state.pending.targetId });
  return result(blockers);
}
export function rollbackReadiness(state, manifest, { observation, executionApproval, now = new Date() } = {}) {
  validateCoordinatedRun(state, manifest);
  const blockers = [...scopeBlockers(manifest, observation, now, state.runId, executionApproval), ...evidenceBlockers(state, manifest, 'rollback', now)];
  if (state.retiredAt) blockers.push({ code: 'FORWARD_RECOVERY_REQUIRED', target: null });
  if (state.pending) blockers.push({ code: state.pending.operation === 'retire-old' ? 'RETIREMENT_UNCERTAIN' : 'SIDE_EFFECT_UNSETTLED', target: state.pending.targetId });
  return result(blockers);
}
export function markCutoverVerified(state, manifest, { observation, executionApproval, now = new Date() } = {}) {
  validateCoordinatedRun(state, manifest);
  check(!state.pending && !state.retiredAt && state.direction === 'forward', 'CUTOVER_PHASE_INVALID');
  check(scopeBlockers(manifest, observation, now, state.runId, executionApproval).length === 0
    && evidenceBlockers(state, manifest, 'cutover', now, ['tracking-new']).length === 0, 'CUTOVER_EVIDENCE_REQUIRED');
  state.cutoverAt ??= new Date(time(now)).toISOString();
  state.phase = 'propagation-verified';
  return validateCoordinatedRun(state, manifest);
}

export async function executeCoordinatedStep({ state, manifest, observation, operation, targetId, adapter, save, assertOwnership, approval, executionApproval, reconcileOnly = false, now = () => new Date() }) {
  validateCoordinatedRun(state, manifest);
  check(adapter && typeof adapter.execute === 'function' && typeof adapter.reconcile === 'function'
    && typeof save === 'function' && typeof assertOwnership === 'function', 'COORDINATION_ADAPTER_REQUIRED');
  check(!['completed', 'rolled-back'].includes(state.phase), 'COORDINATION_ALREADY_TERMINAL');
  check(allowedOperations(manifest).some(item => item.operation === operation && item.targetId === targetId), 'UNAPPROVED_COORDINATION_TARGET');
  check(!state.pending || state.pending.operation === operation && state.pending.targetId === targetId, 'PENDING_STEP_MISMATCH');
  const rollbackOperation = operation.endsWith('-old') && operation !== 'retire-old' || operation === 'remove-unused-replacement';
  check(state.direction !== 'rollback' || rollbackOperation, 'COORDINATION_DIRECTION_CONFLICT');
  check(typeof reconcileOnly === 'boolean' && (!reconcileOnly || state.pending), 'NO_PENDING_STEP');
  const persist = (value = state) => save(validateCoordinatedRun(value, manifest));
  const guard = async () => {
    try {
      check(scopeBlockers(manifest, observation, now(), state.runId, executionApproval).length === 0, 'COORDINATION_SCOPE_NOT_CURRENT');
      check(await assertOwnership() === true, 'COORDINATION_OWNERSHIP_LOST');
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'COORDINATION_OWNERSHIP_UNVERIFIED'); }
  };
  const prerequisites = () => {
    const settled = { ...state, pending: null };
    const currentProof = name => fresh(receiptFor(state, { operation: name, targetId: manifest.provider.id })?.verifiedAt, now());
    if (operation === 'destination-new' || operation === 'consumer-new') {
      check((currentProof('provider-new') || state.retiredAt && currentProof('provider-post-retire'))
        && (state.retiredAt || currentProof('provider-old')), 'PROVIDER_REFERENCES_NOT_VERIFIED');
    }
    if (operation.startsWith('consumer-')) {
      const consumer = manifest.consumers.find(item => item.instances.some(instance => `${item.id}/${instance}` === targetId));
      const destinationOps = operation === 'consumer-old' ? ['destination-old']
        : operation === 'consumer-post-retire' ? ['destination-post-retire'] : state.retiredAt ? ['destination-new', 'destination-post-retire'] : ['destination-new'];
      check(consumer.destinations.every(id => destinationOps.some(name => fresh(receiptFor(state, { operation: name, targetId: id })?.verifiedAt, now()))), 'DESTINATION_NOT_VERIFIED');
    }
    if (operation === 'retire-old') check(retirementReadiness(settled, manifest, { observation, approval, executionApproval, now: now() }).eligible, 'RETIREMENT_NOT_READY');
    if (operation === 'cleanup') check(completionReadiness(settled, manifest, { observation, executionApproval, now: now(), omitCleanup: true }).eligible, 'COMPLETION_NOT_READY');
    if (operation === 'remove-unused-replacement') check(rollbackReadiness(settled, manifest, { observation, executionApproval, now: now() }).eligible, 'ROLLBACK_NOT_READY');
    if (operation.endsWith('-old') && operation !== 'retire-old') {
      check(!state.retiredAt, 'FORWARD_RECOVERY_REQUIRED');
      if (operation !== 'provider-old') check(fresh(receiptFor(state, { operation: 'provider-old', targetId: manifest.provider.id })?.verifiedAt, now()), 'ORIGINAL_NOT_VERIFIED');
    }
    if (operation.startsWith('tracking-new')) check(state.cutoverAt !== null, 'CUTOVER_NOT_VERIFIED');
    if (operation.includes('post-retire') || ['old-rejected', 'tracking-complete'].includes(operation)) check(state.retiredAt !== null, 'RETIREMENT_NOT_VERIFIED');
    if (operation === 'tracking-complete') check(scopeBlockers(manifest, observation, now(), state.runId, executionApproval).length === 0
      && evidenceBlockers(settled, manifest, 'completion', now(), ['tracking-complete', 'cleanup']).length === 0, 'COMPLETION_NOT_READY');
    if (operation === 'tracking-old') check(scopeBlockers(manifest, observation, now(), state.runId, executionApproval).length === 0
      && evidenceBlockers(settled, manifest, 'rollback', now(), ['tracking-old']).length === 0, 'ROLLBACK_NOT_READY');
  };
  await guard();
  const resumed = Boolean(state.pending);
  if (!resumed) prerequisites();
  if (rollbackOperation && operation !== 'provider-old') { state.direction = 'rollback'; state.phase = 'rolling-back'; }
  state.pending = state.pending ? { ...state.pending, challenge: randomUUID() }
    : { id: randomUUID(), challenge: randomUUID(), operation, targetId, startedAt: new Date(time(now())).toISOString(), mayHaveExecuted: false, writeVersion: null };
  try {
    await persist();
    const intent = structuredClone(state.pending);
    const context = { runId: state.runId, manifestIdentity: state.manifestIdentity, expectedReference: expectedReference(state, operation), cutoverAt: state.cutoverAt,
      retiredAt: state.retiredAt, mayHaveExecuted: intent.mayHaveExecuted, writeVersion: structuredClone(intent.writeVersion) };
    let outcome = await adapter.reconcile(intent, context);
    check(outcome && Object.getPrototypeOf(outcome) === Object.prototype && ['not-applied', 'applied', 'conflict', 'unknown', 'retry-conditional'].includes(outcome.state), 'INVALID_ADAPTER_RESULT');
    const hasVersion = Object.hasOwn(outcome, 'writeVersion');
    shape(outcome, outcome.state === 'applied' ? ['state', 'receipt'] : hasVersion ? ['state', 'writeVersion'] : ['state']);
    if (hasVersion) writeVersion(outcome.writeVersion, operation, targetId, manifest);
    check(!['conflict', 'unknown'].includes(outcome.state), 'COORDINATION_RECONCILIATION_REQUIRED');
    if (outcome.state === 'retry-conditional') check(resumed && intent.mayHaveExecuted && intent.writeVersion && hasVersion
      && sameWriteVersion(intent.writeVersion, outcome.writeVersion), 'CONDITIONAL_RETRY_NOT_ALLOWED');
    await guard();
    if (outcome.state === 'not-applied' || outcome.state === 'retry-conditional') {
      if (reconcileOnly) {
        check(outcome.state !== 'retry-conditional', 'COORDINATION_RECONCILIATION_REQUIRED');
        const next = { ...state, pending: null };
        await persist(next); Object.assign(state, next);
        return validateCoordinatedRun(state, manifest);
      }
      prerequisites();
      if (hasVersion) {
        check(!intent.writeVersion || sameWriteVersion(intent.writeVersion, outcome.writeVersion), 'INVALID_WRITE_VERSION');
        state.pending.writeVersion = structuredClone(outcome.writeVersion);
      }
      if (['destination-new', 'destination-old'].includes(operation) && manifest.destinations.some(target => target.id === targetId && target.type === 'credstore')) {
        check(state.pending.writeVersion !== null, 'INVALID_WRITE_VERSION');
      }
      state.pending.mayHaveExecuted = true;
      await persist();
      await guard();
      context.writeVersion = structuredClone(state.pending.writeVersion);
      outcome = { state: 'applied', receipt: await adapter.execute(intent, context) };
    }
    await guard();
    const receipt = outcome.receipt;
    receiptShape(receipt, state, allowedOperations(manifest));
    check(receipt.intentId === intent.id && receipt.challenge === intent.challenge && receipt.operation === operation
      && receipt.targetId === targetId && fresh(receipt.verifiedAt, now()) && Date.parse(receipt.verifiedAt) >= Date.parse(intent.startedAt), 'INVALID_ADAPTER_PROOF');
    // Commit a candidate atomically. If saving fails, retain the original intent
    // in memory and on disk rather than forgetting an uncertain external effect.
    const next = { ...state, receipts: [...state.receipts.filter(existing => existing.operation !== operation || existing.targetId !== targetId), structuredClone(receipt)], pending: null };
    if (operation === 'retire-old') { next.retiredAt = receipt.verifiedAt; next.phase = 'retiring'; }
    else if (operation === 'old-rejected') next.phase = 'retirement-verified';
    else if (operation === 'cleanup') {
      check(completionReadiness(next, manifest, { observation, executionApproval, now: now() }).eligible, 'COMPLETION_NOT_READY');
      next.phase = 'completed';
    } else if (operation === 'remove-unused-replacement') next.phase = 'rolled-back';
    else if (rollbackOperation && operation !== 'provider-old') next.phase = 'rolling-back';
    else if (!next.retiredAt && next.cutoverAt && requiredEvidence(manifest, 'cutover').every(item => receiptFor(next, item))) next.phase = 'cutover-verified';
    await persist(next);
    Object.assign(state, next);
    return validateCoordinatedRun(state, manifest);
  } catch (error) {
    // Never retain a cause, error message, response body or adapter payload.
    state.phase = state.retiredAt ? 'recovery-required' : 'reconciliation-required';
    try { await persist(); } catch { /* Last durable intent remains the recovery boundary. */ }
    throw new CoordinationError(error instanceof CoordinationError ? error.code : 'COORDINATION_STEP_FAILED');
  }
}
