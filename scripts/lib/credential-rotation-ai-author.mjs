import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { TARGET, POLICY, RotationError, createCfClient, stateStore, validateCredentials, probeCredentials, assertOperationalRotationAllowed } from '../credential-rotation.mjs';
import { CI_REPO, UUID_PATTERN, HEX_PATTERN, credentialFingerprint } from '../credential-rotation-ci-proof.mjs';
import { CI_CONSUMERS, createGithubClient } from './credential-rotation-github.mjs';

const RUN_LABEL = 'tutorials.sap.com/rotation-run';
const CONSUMER_LABEL = 'tutorials.sap.com/rotation-consumer';
const STATE_LABEL = 'tutorials.sap.com/rotation-state';
const CI_LOCK = '747cd252-b9d0-4b45-bb58-9ff9f551cfd5';
export const MINIMUM_OVERLAP_MS = 30 * 60 * 1000;
export const LEASE_NAME = 'tutorials-ai-author-rotation-lease';
export const EXECUTOR_NAME = 'tutorials-ai-author-rotation-executor';
const PHASES = ['created', 'mapped', 'new-key-ready', 'switching', 'cutover-verified', 'retiring', 'finishing', 'executor-cleanup', 'completed', 'rolling-back', 'rollback-draining', 'rollback-finalizing', 'rollback-executor-cleanup', 'rolled-back'];
const EVIDENCE = ['mappingVerified', 'replacementVerified', 'ciCutoverVerified', 'oldCredentialsRejected', 'ciAfterRetirement', 'otherBindingsUnchanged', 'rollbackVerified'];
const PROOF_KINDS = ['mapping', 'pre-switch', 'post-switch', 'pre-retire', 'pre-retire-final', 'post-retire', 'pre-rollback', 'post-rollback', 'pre-rollback-delete'];
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function fail(code, message) { throw new RotationError(code, message); }
function guid(value) { if (!UUID_PATTERN.test(value)) fail('INVALID_CHECKPOINT', 'Invalid resource identifier.'); return value; }
export const replacementName = runId => `tutorials-ai-author-${guid(runId)}`;

export function createAiAuthorState(context, baseline, snapshot, runId = randomUUID(), now = new Date(), coordinationConfirmed = false) {
  return {
    version: 2, runId, env: 'dev', consumer: 'ai-author', serviceGuid: context.service.guid, spaceGuid: context.space.guid,
    startedAt: now.toISOString(), updatedAt: now.toISOString(), phase: 'created', originKey: null, newKeyGuid: null,
    originProof: null, verification: null, snapshot, baseline: baseline.map(key => guid(key.guid)).sort(), pending: null,
    cutoverAt: null, nextRotationDueAt: null, retirementConfirmed: false,
    leaseGuid: null, coordinationConfirmed, trackedRuns: [],
    executor: null, secretWritePending: false,
    evidence: Object.fromEntries(EVIDENCE.map(key => [key, false])),
  };
}
function validateReference(ref, pending = false) {
  const fields = ['requestId', 'challenge', 'runId', 'sha', ...(pending ? ['dispatched', 'acknowledged', 'dispatchAttempts'] : [])];
  if (!ref || Object.keys(ref).sort().join(',') !== fields.sort().join(',')
    || !UUID_PATTERN.test(ref.requestId) || !HEX_PATTERN.test(ref.challenge) || !SHA.test(ref.sha)
    || !(pending && ref.runId === null) && !/^[1-9][0-9]*$/.test(ref.runId)
    || pending && (typeof ref.dispatched !== 'boolean' || typeof ref.acknowledged !== 'boolean'
      || !Number.isInteger(ref.dispatchAttempts) || ref.dispatchAttempts < 0 || ref.dispatchAttempts > 2
      || !ref.dispatched && (ref.acknowledged || ref.dispatchAttempts !== 0 || ref.runId !== null)
      || ref.dispatched && ref.dispatchAttempts === 0)) fail('INVALID_CHECKPOINT', 'Invalid CI verification reference.');
}
export function validateAiAuthorState(s, runId) {
  const fields = ['version', 'runId', 'env', 'consumer', 'serviceGuid', 'spaceGuid', 'startedAt', 'updatedAt', 'phase', 'originKey', 'newKeyGuid', 'originProof', 'verification', 'snapshot', 'baseline', 'pending', 'cutoverAt', 'nextRotationDueAt', 'retirementConfirmed', 'evidence', 'leaseGuid', 'coordinationConfirmed', 'trackedRuns', 'executor', 'secretWritePending'];
  if (!s || Object.keys(s).sort().join(',') !== fields.sort().join(',') || s.version !== 2 || s.runId !== runId
    || s.env !== 'dev' || s.consumer !== 'ai-author' || !PHASES.includes(s.phase) || !Array.isArray(s.baseline)
    || typeof s.retirementConfirmed !== 'boolean' || typeof s.secretWritePending !== 'boolean' || s.coordinationConfirmed !== true || !Array.isArray(s.trackedRuns)
    || s.trackedRuns.some(id => typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id)) || !s.evidence
    || Object.keys(s.evidence).sort().join(',') !== [...EVIDENCE].sort().join(',')
    || Object.values(s.evidence).some(value => typeof value !== 'boolean')) fail('INVALID_CHECKPOINT', 'Invalid real-CI checkpoint schema; contents withheld.');
  [s.runId, s.serviceGuid, s.spaceGuid, ...s.baseline, ...(s.newKeyGuid ? [s.newKeyGuid] : []), ...(s.leaseGuid ? [s.leaseGuid] : [])].forEach(guid);
  if (s.leaseGuid && (s.baseline.includes(s.leaseGuid) || s.leaseGuid === s.newKeyGuid)) fail('INVALID_CHECKPOINT', 'Lease must be a separate tool-owned resource.');
  if (s.executor !== null) {
    if (!s.executor || Object.keys(s.executor).sort().join(',') !== 'cleanupStarted,guid,invocationId,jobPath' || typeof s.executor.cleanupStarted !== 'boolean'
      || !UUID_PATTERN.test(s.executor.invocationId) || s.executor.guid !== null && !UUID_PATTERN.test(s.executor.guid)
      || s.executor.jobPath !== null && !/^\/v3\/jobs\/[0-9a-f-]{36}$/.test(s.executor.jobPath)) fail('INVALID_CHECKPOINT', 'Invalid executor metadata.');
  }
  if ([s.startedAt, s.updatedAt].some(value => !DATE.test(value) || !Number.isFinite(Date.parse(value)))
    || [s.cutoverAt, s.nextRotationDueAt].some(value => value !== null && (!DATE.test(value) || !Number.isFinite(Date.parse(value))))) fail('INVALID_CHECKPOINT', 'Invalid rotation timestamps.');
  if (s.originKey !== null) {
    if (Object.keys(s.originKey).sort().join(',') !== 'guid,name' || !NAME.test(s.originKey.name)) fail('INVALID_CHECKPOINT', 'Invalid original-key metadata.');
    guid(s.originKey.guid);
    if (!s.baseline.includes(s.originKey.guid) || s.originKey.guid === s.newKeyGuid) fail('INVALID_CHECKPOINT', 'Original-key baseline is inconsistent.');
  }
  if (s.newKeyGuid && s.baseline.includes(s.newKeyGuid)) fail('INVALID_CHECKPOINT', 'Replacement must not be an existing baseline key.');
  if (s.originProof !== null) validateReference(s.originProof);
  if (s.verification !== null) {
    if (Object.keys(s.verification).sort().join(',') !== 'kind,ref' || !PROOF_KINDS.includes(s.verification.kind)) fail('INVALID_CHECKPOINT', 'Invalid pending verification.');
    validateReference(s.verification.ref, true);
  }
  if (!s.snapshot || Object.keys(s.snapshot).sort().join(',') !== [...CI_CONSUMERS, '.github/workflows/credential-rotation-verify.yml'].sort().join(',')
    || Object.values(s.snapshot).some(value => !SHA.test(value))) fail('INVALID_CHECKPOINT', 'Invalid reviewed consumer snapshot.');
  if (s.pending !== null && (!s.pending || Object.keys(s.pending).sort().join(',') !== 'action,jobPath'
    || !['create', 'create-lease', 'delete-lease', 'delete-old', 'delete-new'].includes(s.pending.action)
    || s.pending.jobPath !== null && !/^\/v3\/jobs\/[0-9a-f-]{36}$/.test(s.pending.jobPath))) fail('INVALID_CHECKPOINT', 'Invalid pending broker operation.');
  const e = s.evidence;
  if (e.mappingVerified && (!s.originKey || !s.originProof)
    || ['mapped', 'new-key-ready', 'switching', 'cutover-verified', 'retiring', 'finishing', 'executor-cleanup', 'completed'].includes(s.phase) && !s.leaseGuid
    || e.replacementVerified && (!e.mappingVerified || !s.newKeyGuid)
    || e.ciCutoverVerified && (!e.replacementVerified || !s.cutoverAt || !s.nextRotationDueAt)
    || e.oldCredentialsRejected && (!e.ciCutoverVerified || !s.retirementConfirmed)
    || e.ciAfterRetirement && !e.oldCredentialsRejected
    || ['mapped', 'new-key-ready', 'switching', 'cutover-verified', 'retiring', 'finishing', 'executor-cleanup', 'completed'].includes(s.phase) && !e.mappingVerified
    || ['new-key-ready', 'switching', 'cutover-verified', 'retiring', 'finishing', 'executor-cleanup', 'completed'].includes(s.phase) && !e.replacementVerified
    || ['cutover-verified', 'retiring', 'finishing', 'executor-cleanup', 'completed'].includes(s.phase) && !e.ciCutoverVerified
    || s.phase === 'retiring' && !s.retirementConfirmed
    || s.phase === 'finishing' && (!e.oldCredentialsRejected || !e.ciAfterRetirement)
    || s.retirementConfirmed && !['retiring', 'finishing', 'executor-cleanup', 'completed'].includes(s.phase)
    || s.pending?.action === 'create' && !e.mappingVerified
    || s.pending?.action === 'delete-old' && (s.phase !== 'retiring' || !s.retirementConfirmed)
    || s.pending?.action === 'delete-new' && (s.phase !== 'rollback-draining' || !e.rollbackVerified)
    || s.pending?.action === 'delete-lease' && !['finishing', 'rollback-draining', 'rollback-finalizing'].includes(s.phase)
    || ['executor-cleanup', 'completed'].includes(s.phase) && (!e.oldCredentialsRejected || !e.ciAfterRetirement || !e.otherBindingsUnchanged || s.pending || s.verification || s.secretWritePending)
    || s.phase === 'rollback-finalizing' && !e.rollbackVerified
    || ['rollback-executor-cleanup', 'rolled-back'].includes(s.phase) && (!e.rollbackVerified || s.pending || s.verification || s.secretWritePending)
    || ['completed', 'rolled-back'].includes(s.phase) && s.executor) fail('INVALID_CHECKPOINT', 'CI phase and verification evidence are inconsistent.');
  return s;
}
export function assertReplacement(key, s) {
  if (!key || key.type !== 'key' || key.name !== replacementName(s.runId)
    || key.relationships?.service_instance?.data?.guid !== s.serviceGuid || key.metadata?.labels?.[RUN_LABEL] !== s.runId
    || key.metadata?.labels?.[CONSUMER_LABEL] !== 'ai-author' || s.newKeyGuid && s.newKeyGuid !== key.guid) {
    fail('OWNERSHIP_MISMATCH', 'Replacement key is not owned by this CI rotation.');
  }
  guid(key.guid);
}

export async function runAiAuthor(args) {
  const { client, github, state: s, save, recoverExecutor, priorExecutionStopped } = args;
  validateAiAuthorState(s, s.runId);
  if (s.serviceGuid !== args.context.service.guid || s.spaceGuid !== args.context.space.guid) fail('CONTEXT_CHANGED', 'CI checkpoint no longer matches DEV.');
  if (JSON.stringify(Object.entries(args.trusted.snapshot).sort()) !== JSON.stringify(Object.entries(s.snapshot).sort())) fail('CI_SCOPE_CHANGED', 'Reviewed consumer source changed.');
  if (['completed', 'rolled-back'].includes(s.phase)) return s;
  async function executorKey() {
    const matches = (await client.bindings(s.serviceGuid)).filter(key => key.name === EXECUTOR_NAME);
    if (matches.length > 1) fail('EXECUTOR_CONFLICT', 'Multiple executor resources found.');
    return matches[0] ?? null;
  }
  function owned(key, invocationId) {
    return key?.type === 'key' && key.relationships?.service_instance?.data?.guid === s.serviceGuid
      && key.metadata?.labels?.[RUN_LABEL] === s.runId && key.metadata?.labels?.['tutorials.sap.com/rotation-invocation'] === invocationId
      && key.metadata?.labels?.['tutorials.sap.com/rotation-role'] === 'executor';
  }
  let existing = await executorKey();
  // Native cleanup phase is published only after the prior invocation has no
  // remaining business writes or unsettled mutation requests.
  if (existing && s.executor && owned(existing, s.executor.invocationId)
    && existing.metadata.labels['tutorials.sap.com/rotation-executor-phase'] === 'cleanup') {
    if (!['succeeded', 'failed'].includes(existing.last_operation?.state)) fail('EXECUTOR_CLEANUP_PENDING', 'Prior executor cleanup is still pending; resume after it settles.');
    await client.deleteKey(existing); existing = await executorKey();
    if (existing) fail('EXECUTOR_CLEANUP_PENDING', 'Prior executor cleanup has not completed.');
    s.executor = null; save(s);
  } else if (!existing && s.executor?.cleanupStarted) { s.executor = null; save(s); }
  if (recoverExecutor) {
    if (priorExecutionStopped !== 'audit-complete' || !UUID_PATTERN.test(recoverExecutor)
      || existing && !owned(existing, recoverExecutor) || !existing && s.executor?.invocationId !== recoverExecutor) fail('EXECUTOR_RECOVERY_REFUSED', 'Recovery requires the exact owning invocation and audited stopped/settled execution.');
    if (s.pending?.jobPath) await client.waitJob(s.pending.jobPath);
    if (s.executor?.jobPath) await client.waitJob(s.executor.jobPath);
    if (existing) await client.deleteKey(existing);
    existing = await executorKey();
    if (existing) fail('EXECUTOR_HELD', 'Prior executor deletion has not completed.');
    s.executor = null; s.secretWritePending = false; save(s);
  }
  if (existing) fail('EXECUTOR_HELD', 'An invocation already owns the global executor guard, even for this same run. Stop/audit its owner before explicit recovery.');
  if (['executor-cleanup', 'rollback-executor-cleanup'].includes(s.phase)) {
    s.executor = null; s.phase = s.phase === 'executor-cleanup' ? 'completed' : 'rolled-back'; save(s); return s;
  }
  if (s.pending?.jobPath) await client.waitJob(s.pending.jobPath);
  if ((s.executor || s.secretWritePending || s.pending && !s.pending.jobPath) && !recoverExecutor) fail('EXECUTOR_UNCERTAIN', 'Prior execution/mutation must be stopped and audited before executor recovery.');
  const invocationId = randomUUID();
  await client.quota(args.context, s.leaseGuid ? 1 : 3);
  s.executor = { invocationId, guid: null, jobPath: null, cleanupStarted: false }; save(s);
  await client.request('/v3/service_credential_bindings', 'POST', {
    type: 'key', name: EXECUTOR_NAME, relationships: { service_instance: { data: { guid: s.serviceGuid } } },
    metadata: { labels: { [RUN_LABEL]: s.runId, 'tutorials.sap.com/rotation-role': 'executor', 'tutorials.sap.com/rotation-invocation': invocationId, 'tutorials.sap.com/rotation-executor-phase': 'active' } },
  }, jobPath => { s.executor.jobPath = jobPath; save(s); });
  const executor = await executorKey();
  if (!owned(executor, invocationId) || executor.last_operation?.state !== 'succeeded') fail('EXECUTOR_NOT_READY', 'Executor guard is not exclusively owned and ready.');
  s.executor.guid = executor.guid; s.executor.jobPath = null; save(s);
  const assertExecution = async () => {
    const key = await executorKey();
    if (!owned(key, invocationId) || key.metadata.labels['tutorials.sap.com/rotation-executor-phase'] !== 'active') fail('EXECUTOR_LOST', 'This invocation lost its execution guard; mutation refused.');
  };
  const guardedClient = { ...client,
    request: async (path, method, ...rest) => { if (method && method !== 'GET') await assertExecution(); return client.request(path, method, ...rest); },
    deleteKey: async (...values) => { await assertExecution(); return client.deleteKey(...values); },
  };
  const guardedGithub = { ...github, updateSecret: async value => { await assertExecution(); return github.updateSecret(value); } };
  try {
    return await runAiAuthorLocked({ ...args, client: guardedClient, github: guardedGithub, executorGuid: executor.guid });
  } finally {
    // Never unlock an uncertain mutating request: a late write could undo recovery.
    let settled = !s.pending;
    if (s.pending?.jobPath) {
      try { await client.waitJob(s.pending.jobPath); settled = true; } catch { settled = false; }
    }
    if (settled && !s.secretWritePending) {
      await assertExecution();
      await client.request(`/v3/service_credential_bindings/${guid(executor.guid)}`, 'PATCH', { metadata: { labels: { 'tutorials.sap.com/rotation-executor-phase': 'cleanup' } } });
      s.executor.cleanupStarted = true; save(s);
      await client.deleteKey(executor, jobPath => { s.executor.jobPath = jobPath; save(s); });
      if (await executorKey()) fail('EXECUTOR_CLEANUP_FAILED', 'Executor guard remains; audit before recovery.');
      s.executor = null;
      if (s.phase === 'executor-cleanup') s.phase = 'completed';
      if (s.phase === 'rollback-executor-cleanup') s.phase = 'rolled-back';
      save(s);
    }
  }
}

async function runAiAuthorLocked({ client, github, context, trusted, state: s, save, action = 'apply', confirmedKey, confirmedConsumers, executorGuid, now = () => new Date(), sleep = delay, probe = probeCredentials, log = () => {} }) {
  validateAiAuthorState(s, s.runId);
  if (s.serviceGuid !== context.service.guid || s.spaceGuid !== context.space.guid) fail('CONTEXT_CHANGED', 'CI checkpoint no longer matches the approved DEV instance.');
  if (JSON.stringify(Object.entries(trusted.snapshot).sort()) !== JSON.stringify(Object.entries(s.snapshot).sort())) fail('CI_SCOPE_CHANGED', 'Reviewed consumer source changed; stop and review before continuing.');
  if (['completed', 'rolled-back'].includes(s.phase)) return s;
  const checkpoint = phase => { s.phase = phase; s.updatedAt = now().toISOString(); save(s); log({ runId: s.runId, phase }); };
  const reference = proof => Object.fromEntries(['requestId', 'challenge', 'runId', 'sha'].map(key => [key, proof[key]]));
  async function proof(kind, identityOnly = false) {
    if (!s.verification) {
      s.verification = { kind, ref: { requestId: randomUUID(), challenge: randomBytes(32).toString('hex'), runId: null, sha: trusted.sha, dispatched: false, acknowledged: false, dispatchAttempts: 0 } };
      save(s);
    }
    if (s.verification.kind !== kind) fail('VERIFICATION_PENDING', 'Another verification is pending; resume the same phase first.');
    try {
      const result = await github.prove(s.verification.ref, ref => { s.verification.ref = ref; save(s); }, { identityOnly });
      s.verification = null; save(s);
      return result;
    } catch (error) {
      if (error instanceof RotationError && ['CI_VERIFICATION_FAILED', 'CI_AUTH_NOT_VERIFIED', 'CI_DISPATCH_UNCERTAIN'].includes(error.code)) { s.verification = null; save(s); }
      throw error;
    }
  }
  async function findNew() {
    const matches = (await client.bindings(s.serviceGuid)).filter(key => key.name === replacementName(s.runId));
    if (matches.length > 1) fail('OWNERSHIP_MISMATCH', 'Duplicate replacement key names.');
    if (!matches.length) return null;
    assertReplacement(matches[0], s); return matches[0];
  }
  async function findOld() {
    if (!s.originKey) return null;
    const key = (await client.bindings(s.serviceGuid)).find(key => key.guid === s.originKey.guid);
    if (key && (key.type !== 'key' || key.name !== s.originKey.name || key.relationships?.service_instance?.data?.guid !== s.serviceGuid)) fail('OWNERSHIP_MISMATCH', 'Original key no longer matches the cryptographically identified resource.');
    return key ?? null;
  }
  async function findLease() {
    const keys = (await client.bindings(s.serviceGuid)).filter(key => key.name === LEASE_NAME);
    if (keys.length > 1) fail('LEASE_CONFLICT', 'Multiple lease resources found.');
    const key = keys[0];
    if (!key) return null;
    if (key.type !== 'key' || key.relationships?.service_instance?.data?.guid !== s.serviceGuid
      || key.metadata?.labels?.[RUN_LABEL] !== s.runId || key.metadata?.labels?.['tutorials.sap.com/rotation-role'] !== 'lease'
      || s.leaseGuid && s.leaseGuid !== key.guid) fail('LEASE_HELD', 'Another run owns the shared CF lease. Resume or roll back its owner; do not override it.');
    return key;
  }
  async function acquireLease() {
    let key = await findLease();
    if (!key) {
      if (s.leaseGuid) fail('LEASE_LOST', 'Shared lease disappeared unexpectedly; stop secret writes and investigate.');
      await client.quota(context, 2); begin('create-lease');
      await client.request('/v3/service_credential_bindings', 'POST', {
        type: 'key', name: LEASE_NAME, relationships: { service_instance: { data: { guid: s.serviceGuid } } },
        metadata: { labels: { [RUN_LABEL]: s.runId, 'tutorials.sap.com/rotation-role': 'lease' } },
      }, accepted);
      key = await findLease();
    }
    if (key?.last_operation?.state !== 'succeeded') fail('LEASE_NOT_READY', 'Shared lease creation has not completed.');
    s.leaseGuid = key.guid; s.pending = null; save(s);
  }
  async function noCompetingRotation() {
    const others = (await client.bindings(s.serviceGuid)).filter(key => key.metadata?.labels?.[CONSUMER_LABEL] === 'ai-author'
      && key.metadata?.labels?.[STATE_LABEL] === 'pending' && key.name !== replacementName(s.runId));
    if (others.length) fail('CONCURRENT_ROTATION', 'Another pending CI rotation exists. Use one operator and finish or roll back that run first.');
  }
  function begin(action) { s.pending = { action, jobPath: null }; save(s); }
  function accepted(jobPath) { s.pending.jobPath = jobPath; save(s); }
  async function reconcile() {
    if (!s.pending) return;
    const operation = s.pending.action;
    if (s.pending.jobPath) {
      const result = await client.waitJob(s.pending.jobPath);
      if (result === 'FAILED') {
        if (['create', 'create-lease'].includes(operation) && action !== 'rollback') fail('CF_JOB_FAILED', 'Key/lease creation failed; roll back to clean up.');
        s.pending = null; save(s); return;
      }
    }
    const key = operation === 'delete-old' ? await findOld() : operation.includes('lease') ? await findLease() : await findNew();
    if (operation === 'create' && key?.last_operation?.state === 'succeeded') s.newKeyGuid = key.guid;
    else if (operation === 'create-lease' && key?.last_operation?.state === 'succeeded') s.leaseGuid = key.guid;
    else if (!(!['create', 'create-lease'].includes(operation) && !key)) fail('OPERATION_UNCERTAIN', 'Broker operation is unresolved; do not discard the checkpoint or start another rotation.');
    s.pending = null; save(s);
  }
  async function ensureNew() {
    let key = await findNew();
    if (!key) {
      if (s.newKeyGuid) fail('REPLACEMENT_MISSING', 'Recorded replacement disappeared; refusing to recreate it.');
      await noCompetingRotation(); await client.quota(context, 1); begin('create');
      await client.request('/v3/service_credential_bindings', 'POST', {
        type: 'key', name: replacementName(s.runId), relationships: { service_instance: { data: { guid: s.serviceGuid } } },
        metadata: { labels: { [RUN_LABEL]: s.runId, [CONSUMER_LABEL]: 'ai-author', [STATE_LABEL]: 'pending' } },
      }, accepted);
      key = await findNew();
    }
    if (key?.last_operation?.state !== 'succeeded') fail('REPLACEMENT_NOT_READY', 'Replacement creation is not complete.');
    s.newKeyGuid = key.guid; s.pending = null; save(s); return key;
  }
  async function authenticate(raw) {
    if (!(await probe(validateCredentials(raw))).authenticated) fail('AUTH_FAILED', 'Credential did not authenticate; no retirement authorized.');
  }
  function matches(raw, result) { return credentialFingerprint(raw, result.challenge) === result.fingerprint; }
  async function oldCredentials() {
    const key = await findOld();
    if (!key) fail('ORIGINAL_MISSING', 'Original key has been removed; rollback or fresh old-credential proof is unavailable. Replacement must remain active.');
    const raw = await client.credentials(key);
    if (!matches(raw, await github.readProof(s.originProof))) fail('ORIGINAL_CHANGED', 'Original credentials no longer match the trusted mapping proof.');
    await authenticate(raw); return raw;
  }
  async function remove(key, operation) {
    begin(operation); await client.deleteKey(key, accepted);
    if ((await client.bindings(s.serviceGuid)).some(item => item.guid === key.guid)) fail('CLEANUP_FAILED', 'Key remains after broker deletion.');
    s.pending = null; save(s);
  }
  async function drain() {
    const track = runs => { s.trackedRuns = [...new Set([...s.trackedRuns, ...runs.map(run => run.id)])]; save(s); };
    const first = await github.activeConsumers(); track(first);
    if (first.length || (await github.trackedConsumers(s.trackedRuns)).length) fail('DRAIN_PENDING', 'CI consumer runs are still queued/running/waiting. Keep both keys valid and retry later; no jobs cancelled.');
    await sleep(5000);
    const second = await github.activeConsumers(); track(second);
    if (second.length || (await github.trackedConsumers(s.trackedRuns)).length) fail('DRAIN_PENDING', 'Consumer queue changed during the stable drain check. Retry later.');
  }
  async function checkBaseline(expected) {
    const actual = (await client.bindings(s.serviceGuid)).map(key => key.guid).sort();
    if (JSON.stringify(actual) !== JSON.stringify([...expected, executorGuid].sort())) fail('BASELINE_CHANGED', 'Other bindings changed during rotation; review before retirement/cleanup.');
  }
  async function finishRetirement(replacement) {
    await authenticate(replacement);
    if (!matches(replacement, await proof('post-retire'))) fail('POST_RETIREMENT_FAILED', 'Post-retirement CI verification did not pass; do not delete the active replacement.');
    s.evidence.ciAfterRetirement = true;
    await checkBaseline([...s.baseline.filter(id => id !== s.originKey.guid), s.newKeyGuid, ...((await findLease()) ? [s.leaseGuid] : [])]);
    s.evidence.otherBindingsUnchanged = true;
    await client.request(`/v3/service_credential_bindings/${guid(s.newKeyGuid)}`, 'PATCH', { metadata: {
      labels: { [STATE_LABEL]: 'active' }, annotations: {
        'tutorials.sap.com/rotation-verified-at': s.cutoverAt,
        'tutorials.sap.com/rotation-due-at': s.nextRotationDueAt,
        'tutorials.sap.com/rotation-max-age-days': String(POLICY.maximumAgeDays),
      },
    } });
    checkpoint('finishing');
    const lease = await findLease();
    if (lease) await remove(lease, 'delete-lease');
    await checkBaseline([...s.baseline.filter(id => id !== s.originKey.guid), s.newKeyGuid]);
    checkpoint('executor-cleanup'); return s;
  }
  await reconcile();
  if (['finishing', 'rollback-finalizing'].includes(s.phase)) {
    // Consumer writes ended before unused lease release. Never re-enter them
    // if only lease/executor cleanup was interrupted.
    const lease = (await client.bindings(s.serviceGuid)).find(key => key.guid === s.leaseGuid);
    if (lease) {
      if (lease.name !== LEASE_NAME || lease.metadata?.labels?.[RUN_LABEL] !== s.runId
        || lease.metadata?.labels?.['tutorials.sap.com/rotation-role'] !== 'lease') fail('OWNERSHIP_MISMATCH', 'Finalization lease is not owned by this run.');
      await remove(lease, 'delete-lease');
    }
    s.verification = null;
    checkpoint(s.phase === 'finishing' ? 'executor-cleanup' : 'rollback-executor-cleanup');
    return s;
  }
  const rollbackMode = action === 'rollback' || s.phase.startsWith('rollback') || s.phase === 'rolling-back';
  if (rollbackMode) {
    const lease = await findLease();
    if (!lease && (s.originProof || s.newKeyGuid) && s.phase !== 'rollback-draining') fail('LEASE_LOST', 'Rollback requires the existing shared lease; do not overwrite another operator.');
    if (lease) { s.leaseGuid = lease.guid; save(s); }
  } else if (s.phase !== 'finishing') await acquireLease();
  // Finish a dispatched read-only job before resuming with a new, fresh challenge.
  if (s.verification) {
    if (action === 'rollback') { s.verification = null; save(s); }
  }
  if (s.verification) {
    try { await github.prove(s.verification.ref, ref => { s.verification.ref = ref; save(s); }, { identityOnly: true }); }
    catch (error) {
      if (!(error instanceof RotationError) || !['CI_VERIFICATION_FAILED', 'CI_DISPATCH_UNCERTAIN'].includes(error.code)) throw error;
      s.verification = null; save(s);
      if (action !== 'rollback') throw error;
    }
    s.verification = null; save(s);
  }
  if (action === 'rollback' || s.phase.startsWith('rollback') || s.phase === 'rolling-back') {
    // A pending read-only proof cannot modify credentials. Do not reuse it for another phase.
    s.verification = null; save(s);
    if (!s.originProof) {
      if (s.newKeyGuid || await findNew()) fail('INVALID_CHECKPOINT', 'Cannot discard an unmapped replacement.');
      s.evidence.rollbackVerified = true; checkpoint('rollback-finalizing');
      const lease = await findLease(); if (lease) await remove(lease, 'delete-lease');
      checkpoint('rollback-executor-cleanup'); return s;
    }
    const old = await oldCredentials();
    const key = await findNew();
    const replacement = key ? await client.credentials(key) : null;
    const current = await proof('pre-rollback', true);
    if (!matches(old, current) && (!replacement || !matches(replacement, current))) fail('CI_SECRET_CONFLICT', 'CI secret was changed by another operator; refusing to overwrite it.');
    if (!await findLease()) fail('LEASE_LOST', 'Rollback secret write requires the shared lease.');
    s.retirementConfirmed = false;
    checkpoint('rolling-back');
    if (!matches(old, current)) { s.secretWritePending = true; save(s); await github.updateSecret(old); }
    s.secretWritePending = false; save(s);
    if (!matches(old, await proof('post-rollback'))) fail('ROLLBACK_NOT_VERIFIED', 'CI rollback did not verify; both keys retained.');
    s.evidence.rollbackVerified = true; checkpoint('rollback-draining');
    await drain();
    if (!matches(old, await proof('pre-rollback-delete'))) fail('CI_SECRET_CONFLICT', 'CI secret changed during rollback drain; no key deleted.');
    if ((await github.trackedConsumers(s.trackedRuns)).length) fail('DRAIN_PENDING', 'A tracked consumer restarted; keep both keys valid.');
    if (!await findLease()) fail('LEASE_LOST', 'Rollback cleanup requires the shared lease.');
    if (key) { assertReplacement(key, s); await remove(key, 'delete-new'); }
    await checkBaseline([...s.baseline, ...((await findLease()) ? [s.leaseGuid] : [])]);
    checkpoint('rollback-finalizing');
    const lease = await findLease(); if (lease) await remove(lease, 'delete-lease');
    await checkBaseline(s.baseline);
    s.verification = null; checkpoint('rollback-executor-cleanup'); return s;
  }
  if (['retiring', 'finishing'].includes(s.phase) && !await findOld()) {
    if (!s.evidence.oldCredentialsRejected) fail('REVOCATION_PROOF_LOST', 'Original was deleted before its rejection proof was saved. Keep the verified replacement active; retirement requires manual audit review, not rollback or a false success verdict.');
    const key = await findNew();
    if (!key) fail('REPLACEMENT_MISSING', 'Active replacement is missing after retirement.');
    return finishRetirement(await client.credentials(key));
  }
  if (!s.evidence.mappingVerified) {
    await noCompetingRotation();
    if (!await findLease()) fail('LEASE_LOST', 'Shared lease is not held; no secret write authorized.');
    // A blocked run may have waited behind another operator. Establish its baseline
    // only after it exclusively owns the lease, before any consumer credential changes.
    s.baseline = (await client.bindings(s.serviceGuid)).filter(key => ![s.leaseGuid, executorGuid].includes(key.guid)).map(key => guid(key.guid)).sort(); save(s);
    s.trackedRuns = [...new Set([...s.trackedRuns, ...(await github.activeConsumers()).map(run => run.id)])]; save(s);
    const current = await proof('mapping');
    const candidates = (await client.bindings(s.serviceGuid)).filter(key => key.type === 'key' && ![LEASE_NAME, EXECUTOR_NAME].includes(key.name)
      && (['tutorials-dev', 'tutorials-aicore-key'].includes(key.name) || key.name.startsWith('tutorials-ai-author-')));
    const matching = [];
    for (const key of candidates) {
      const raw = await client.credentials(key);
      if (matches(raw, current)) matching.push(key);
    }
    if (matching.length !== 1) fail('CI_MAPPING_AMBIGUOUS', 'CI secret did not identify exactly one approved candidate key; no consumer credential changed or existing key revoked. Roll back to release the unused lease.');
    s.originKey = { guid: matching[0].guid, name: matching[0].name }; s.originProof = reference(current);
    s.evidence.mappingVerified = true; checkpoint('mapped');
  }
  const old = await oldCredentials();
  const key = await ensureNew();
  const replacement = await client.credentials(key);
  await authenticate(replacement);
  const a = validateCredentials(old), b = validateCredentials(replacement);
  if (a.url !== b.url || a.api !== b.api || a.clientid === b.clientid && a.clientsecret === b.clientsecret) fail('NOT_INDEPENDENT', 'Replacement is not independently revocable on the same endpoints.');
  if (!s.evidence.replacementVerified) { s.evidence.replacementVerified = true; checkpoint('new-key-ready'); }
  if (!s.evidence.ciCutoverVerified) {
    const current = await proof('pre-switch');
    if (!matches(old, current) && !matches(replacement, current)) fail('CI_SECRET_CONFLICT', 'CI secret changed unexpectedly; no overwrite or retirement.');
    await noCompetingRotation();
    if (!await findLease()) fail('LEASE_LOST', 'Shared lease is not held; secret write refused.');
    s.trackedRuns = [...new Set([...s.trackedRuns, ...(await github.activeConsumers()).map(run => run.id)])]; save(s);
    checkpoint('switching');
    if (!matches(replacement, current)) { s.secretWritePending = true; save(s); await github.updateSecret(replacement); }
    s.secretWritePending = false; save(s);
    if (!matches(replacement, await proof('post-switch'))) fail('CUTOVER_NOT_VERIFIED', 'New CI credential did not verify; old key retained. Use rollback if needed.');
    s.cutoverAt = now().toISOString();
    s.nextRotationDueAt = new Date(now().getTime() + POLICY.maximumAgeDays * 86_400_000).toISOString();
    s.evidence.ciCutoverVerified = true; checkpoint('cutover-verified');
    s.trackedRuns = [...new Set([...s.trackedRuns, ...(await github.activeConsumers()).map(run => run.id)])]; save(s);
  }
  if (action !== 'retire' && s.phase !== 'retiring') return s;
  if (!s.retirementConfirmed) {
    if (confirmedKey !== s.originKey.name || confirmedConsumers !== 'ci-only') fail('RETIREMENT_CONFIRMATION_REQUIRED', 'Retirement requires the exact identified old key name and confirmation that it has only the reviewed CI consumers.');
  }
  if (now().getTime() - Date.parse(s.cutoverAt) < MINIMUM_OVERLAP_MS) fail('OVERLAP_NOT_ELAPSED', 'Keep the old key valid for at least 30 minutes after verified cutover, then drain the consumer queue.');
  await noCompetingRotation();
  if (!matches(replacement, await proof('pre-retire'))) fail('CI_SECRET_CONFLICT', 'CI no longer uses this replacement; refusing retirement.');
  await drain();
  if (!matches(replacement, await proof('pre-retire-final'))) fail('CI_SECRET_CONFLICT', 'CI secret changed during drain; old key remains valid.');
  if ((await github.trackedConsumers(s.trackedRuns)).length) fail('DRAIN_PENDING', 'A tracked consumer restarted; keep both keys valid.');
  if (!await findLease()) fail('LEASE_LOST', 'Shared lease is not held; retirement refused.');
  await checkBaseline([...s.baseline, s.newKeyGuid, s.leaseGuid]);
  s.retirementConfirmed = true; checkpoint('retiring');
  await remove(await findOld(), 'delete-old');
  let rejected = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (!(await probe(a, { rejectionOnly: true })).authenticated) { rejected = true; break; }
    if (attempt < 9) await sleep(3000);
  }
  if (!rejected) fail('REVOCATION_NOT_CONFIRMED', 'Old credentials still authenticate; replacement remains active for investigation.');
  s.evidence.oldCredentialsRejected = true; save(s);
  return finishRetirement(replacement);
}

export async function mainAiAuthor(options) {
  if (options.action === 'abort') fail('USE_ROLLBACK', 'Use --rollback for real CI; never blindly delete its active replacement.');
  assertOperationalRotationAllowed({ ...options, consumer: 'ai-author' });
  const client = createCfClient(), github = createGithubClient();
  const context = await client.context();
  let trusted;
  try { trusted = await github.preflight(); }
  catch (error) {
    if (options.action !== 'plan' || !(error instanceof RotationError)) throw error;
    console.log(JSON.stringify({ action: 'plan', consumer: 'ai-author', target: TARGET, policy: POLICY, status: 'blocked', blockers: [error.message] })); return;
  }
  if (options.action === 'plan') {
    console.log(JSON.stringify({ action: 'plan', target: TARGET, repository: CI_REPO, consumer: 'ai-author', policy: POLICY,
      consumers: CI_CONSUMERS, quota: await client.quota(context, 3), status: 'blocked',
      blockers: ['Complete-scope propagation, HANA reconciliation and everywhere-verification acceptance are not implemented.'],
      note: 'Metadata plan only. Real cutover/resume/retirement is disabled; legacy completed runs retain only their original scoped evidence.' }, null, 2)); return;
  }
  const store = stateStore(undefined, validateAiAuthorState);
  const runId = options.runId ?? randomUUID();
  console.log(JSON.stringify({ runId, consumer: 'ai-author', checkpoint: `.credential-rotation/${runId}.json` }));
  const result = await store.locked(CI_LOCK, () => store.locked(runId, async () => {
    const state = options.runId ? store.read(runId) : createAiAuthorState(context, await client.bindings(context.service.guid), trusted.snapshot, runId, new Date(), options['confirm-write-coordination'] === 'lease-required');
    if (!options.runId) store.save(state);
    return runAiAuthor({ client, github, context, trusted, state, save: value => store.save(value), action: options.action,
      confirmedKey: options['confirm-current-key'], confirmedConsumers: options['confirm-consumers'],
      recoverExecutor: options['recover-executor'], priorExecutionStopped: options['confirm-prior-execution-stopped'],
      log: value => console.log(JSON.stringify(value)) });
  }));
  console.log(JSON.stringify({ runId: result.runId, phase: result.phase, oldKeyName: result.originKey?.name,
    nextRotationDueAt: result.nextRotationDueAt, evidence: result.evidence,
    note: result.phase === 'cutover-verified' ? 'Old key retained. After 30 minutes and consumer drain, explicitly confirm CI-only scope and retire it.' : undefined }));
}
