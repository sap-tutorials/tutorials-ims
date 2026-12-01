// Controlled-runner lifecycle. All clients, ownership and authority are explicit;
// importing this module never discovers credentials or grants operational access.
import { validateManifest, manifestIdentity, assessManifest } from './credential-manifest.mjs';
import { hasCurrentExecutionApproval } from './credential-execution-approval.mjs';
import { CoordinationError, createCoordinatedRun, validateCoordinatedRun, requiredEvidence,
  executeCoordinatedStep, markCutoverVerified, retirementReadiness } from './credential-coordinator.mjs';
import { createCredentialLeaseSupervisor } from './credential-lease-supervisor.mjs';
import { createCredentialRunStore } from './credential-run-store.mjs';
import { createCredentialTrackingClient } from './credential-tracking-client.mjs';
import { createCredentialStoreAdapter } from './credential-credstore-adapter.mjs';
import { createGitHubRepositorySecretAdapter } from './credential-github-adapter.mjs';
import { createGitHubConsumerAdapter } from './credential-github-consumer.mjs';
import { createRuntimeVerificationAdapter } from './credential-runtime-verification.mjs';
import { createAiCoreLifecycleAdapter } from './credential-aicore-adapter.mjs';

function check(ok, code = 'COORDINATION_ADAPTER_REQUIRED') { if (!ok) throw new CoordinationError(code); }
function same(left, right) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

// Compose the existing native adapters, not a second implementation of their
// write/proof/recovery rules. The host supplies admitted clients and pinned bindings.
export function createPreparedCoordinatedExecution(options) {
  const { bindings, manifest, runId, references, now = () => new Date(), executionApproval } = options;
  const approved = validateManifest(manifest);
  check(approved.provider.type === 'ai-core' && bindings?.provider && bindings?.runStore);
  const common = { manifest: approved, runId, references, now, executionApproval };
  return createCoordinatedExecution({ ...options, getExecutionApproval: options.getExecutionApproval ?? (async () => executionApproval),
    readOnlyOperations: requiredEvidence(approved, 'cutover').filter(item => item.operation.startsWith('provider-')
      || approved.consumers.some(consumer => consumer.type === 'runtime-app' && (item.targetId === consumer.id
        || consumer.instances.some(instance => item.targetId === `${consumer.id}/${instance}`)))),
    runStore: ({ assertOwnership, getCurrentExecutionApproval }) => createCredentialRunStore({ ...bindings.runStore, ...common, assertOwnership, executionApproval: getCurrentExecutionApproval }),
    adapters: ({ assertOwnership, runNative, getCurrentExecutionApproval }) => {
      const current = { ...common, executionApproval: getCurrentExecutionApproval };
      const admitted = fn => {
        check(typeof fn === 'function');
        return (...args) => runNative(() => fn(...args));
      };
      const cancelable = fn => {
        check(typeof fn === 'function');
        return (...args) => runNative(signal => {
          const options = args[1] ?? {};
          args[1] = { ...options, signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal };
          return fn(...args);
        });
      };
      const client = (value, methods) => {
        check(value); const wrapped = Object.create(value);
        for (const method of methods) {
          check(typeof value[method] === 'function');
          Object.defineProperty(wrapped, method, { value: (method === 'probe' ? cancelable : admitted)((...args) => value[method](...args)) });
        }
        return wrapped;
      };
      const provider = bindings.provider;
      const adapters = { provider: createAiCoreLifecycleAdapter({ ...provider, ...current,
        client: client(provider.client, ['readSnapshot', 'deleteKey', 'isWorkQuiescent']),
        readMaterial: admitted(provider.readMaterial), assertAdmission: admitted(provider.assertAdmission), fetcher: cancelable(provider.fetcher) }),
        destinations: {}, consumers: {}, tracking: {} };
      for (const target of approved.destinations) {
        const factory = target.type === 'credstore' ? createCredentialStoreAdapter
          : target.type === 'github-repository-secret' ? createGitHubRepositorySecretAdapter : null;
        const binding = bindings.destinations?.[target.id]; check(factory && binding);
        const guards = target.type === 'credstore' ? {} : { ...Object.fromEntries(['assertLease', 'assertExclusiveWriter', 'assertAdmissionClosed'].map(name => [name, admitted(binding[name])])),
          waitForRun: cancelable(binding.waitForRun), receiver: client(binding.receiver, ['issue', 'bindRun', 'wait']),
          journal: admitted(binding.journal), runJournal: client(binding.runJournal, ['read', 'record', 'track']) };
        adapters.destinations[target.id] = factory({ ...binding, ...current, ...guards, targetId: target.id,
          client: client(binding.client, target.type === 'credstore' ? ['read', 'update'] : ['secretMetadata', 'verifySources', 'updateSecret', 'dispatch', 'run']), readMaterial: admitted(binding.readMaterial) });
      }
      for (const consumer of approved.consumers) {
        const factory = consumer.type === 'runtime-app' ? createRuntimeVerificationAdapter
          : consumer.type === 'ci-workflow' ? createGitHubConsumerAdapter : null;
        const binding = bindings.consumers?.[consumer.id]; check(factory && binding);
        const guards = consumer.type === 'runtime-app' ? { verifyAuthenticatedResponse: admitted(binding.verifyAuthenticatedResponse) }
          : { ...Object.fromEntries(['assertLease', 'assertExclusiveWriter', 'assertAdmissionClosed'].map(name => [name, admitted(binding[name])])),
            waitForRun: cancelable(binding.waitForRun), receiver: client(binding.receiver, ['issue', 'bindRun', 'wait']),
            runJournal: client(binding.runJournal, ['read', 'record', 'track']) };
        adapters.consumers[consumer.id] = factory({ ...binding, ...current, ...guards, consumerId: consumer.id,
          assertOwnership, readMaterial: admitted(binding.readMaterial),
          client: client(binding.client, consumer.type === 'runtime-app' ? ['verifyScope', 'readInstances', 'probe'] : ['secretMetadata', 'verifySources', 'dispatch', 'run', 'listRuns']) });
      }
      for (const target of approved.tracking) {
        const binding = bindings.tracking?.[target.id]; check(target.type === 'cap-metadata' && binding);
        adapters.tracking[target.id] = createCredentialTrackingClient({ ...binding, ...current, targetId: target.id,
          assertOwnership, readProviderMetadata: admitted(binding.readProviderMetadata) });
      }
      return adapters;
    }, now });
}

export function createCoordinatedExecution({ manifest, runId, references, runStore, lease, adapters,
  readObservation, authorizeAction, initialize, getExecutionApproval, readOnlyOperations = [], supervision = {}, operationSeconds = 600, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), hash = manifestIdentity(approved);
  const initial = createCoordinatedRun(approved, runId, references, now());
  let activeSession = null, currentExecutionApproval;
  const assertActiveOwnership = async () => { const selected = activeSession; check(selected, 'LEASE_WORK_UNSETTLED'); await selected.guard(); check(activeSession === selected && !selected.signal.aborted, 'LEASE_WORK_UNSETTLED'); return true; };
  const runNative = async fn => {
    const selected = activeSession; check(selected, 'LEASE_WORK_UNSETTLED');
    const outcome = await selected.runRequest(async signal => {
      await selected.guard(); check(activeSession === selected && !signal.aborted, 'LEASE_WORK_UNSETTLED');
      // Preserve native error type privately until its adapter classifies it.
      // Supervision failures remain sanitized; this transient envelope is never
      // returned to the CLI, logged, saved or used as a coordinator receipt.
      let outcome;
      try { outcome = { value: await fn(signal) }; } catch (error) { outcome = { error }; }
      check(activeSession === selected && !signal.aborted, 'LEASE_WORK_UNSETTLED'); await selected.guard(); return outcome;
    }, { seconds: operationSeconds });
    if (Object.hasOwn(outcome, 'error')) throw outcome.error;
    return outcome.value;
  };
  const construction = { assertOwnership: assertActiveOwnership, runNative, getCurrentExecutionApproval: () => currentExecutionApproval };
  if (typeof runStore === 'function') runStore = runStore(construction);
  if (typeof adapters === 'function') adapters = adapters(construction);
  check(runStore && ['load', 'save'].every(name => typeof runStore[name] === 'function')
    && [readObservation, authorizeAction, initialize, getExecutionApproval, now].every(fn => typeof fn === 'function')
    && Number.isInteger(operationSeconds) && operationSeconds >= 1 && operationSeconds <= 900);
  // Resolve the entire approved operation set at construction. No target is skipped
  // and ambiguous prefix matches (e.g. consumer IDs containing '/') are not used.
  const routes = new Map();
  for (const stage of ['cutover', 'rollback', 'completion']) {
    for (const item of requiredEvidence(approved, stage)) {
      let adapter;
      if (item.operation.startsWith('provider-') || ['old-rejected', 'cleanup'].includes(item.operation)) adapter = adapters?.provider;
      else if (item.operation.startsWith('destination-')) adapter = adapters?.destinations?.[item.targetId];
      else if (item.operation.startsWith('tracking-')) adapter = adapters?.tracking?.[item.targetId];
      else {
        const consumer = approved.consumers.find(value => value.id === item.targetId
          || value.instances.some(instance => `${value.id}/${instance}` === item.targetId));
        adapter = adapters?.consumers?.[consumer?.id];
      }
      check(adapter && ['reconcile', 'execute'].every(name => typeof adapter[name] === 'function'));
      routes.set(`${item.operation}:${item.targetId}`, adapter);
    }
  }
  for (const operation of ['retire-old', 'remove-unused-replacement']) routes.set(`${operation}:${approved.provider.id}`, adapters.provider);
  check(Array.isArray(readOnlyOperations) && readOnlyOperations.every(item =>
    ['provider-old', 'provider-new'].includes(item.operation) && item.targetId === approved.provider.id
    || ['consumer-new', 'drain-new'].includes(item.operation) && approved.consumers.some(consumer => consumer.type === 'runtime-app'
      && (item.targetId === consumer.id || consumer.instances.some(instance => `${consumer.id}/${instance}` === item.targetId)))));
  const readOnly = new Set(readOnlyOperations.map(item => `${item.operation}:${item.targetId}`));
  for (const target of approved.tracking) check(typeof adapters.tracking[target.id].prepare === 'function');
  const parentController = new AbortController(); let parentBoundary = null;
  const supervisor = createCredentialLeaseSupervisor({ ...supervision, lease, getExecutionApproval, now, signal: parentController.signal });
  let state = null, revision = null, busy = false, storageUncertain = false;

  function decode(current) {
    check(current && Number.isInteger(current.revision) && current.revision >= 0, 'RUN_STORE_INVALID_STATE');
    if (current.state === null) check(current.revision === 0, 'RUN_STORE_INVALID_STATE');
    else {
      const value = validateCoordinatedRun(current.state, approved);
      check(current.revision > 0 && value.runId === runId && same(value.references, initial.references), 'RUN_STORE_SCOPE_MISMATCH');
    }
    return current;
  }
  function summary() {
    return { runId, manifestIdentity: hash, revision, phase: state?.phase ?? 'not-recorded',
      direction: state?.direction ?? null, cutoverAt: state?.cutoverAt ?? null, retiredAt: state?.retiredAt ?? null,
      completionRecorded: state?.phase === 'completed', operationalReady: false,
      pending: state?.pending ? { operation: state.pending.operation, targetId: state.pending.targetId, mayHaveExecuted: state.pending.mayHaveExecuted } : null };
  }
  async function lifecycle(action, approval) {
    check(['apply', 'resume', 'retire', 'rollback'].includes(action), 'INVALID_COORDINATION_STAGE');
    check(!busy, 'LEASE_ACTION_BUSY'); busy = true;
    try {
      return await supervisor.run(async session => {
        let observation;
        const executionApproval = () => currentExecutionApproval;
        const publicContext = () => ({ action, runId, manifestIdentity: hash, identity: supervisor.identity,
          direction: state?.direction ?? initial.direction, retiredAt: state?.retiredAt ?? null,
          approval: approval == null ? null : structuredClone(approval) });
        const guard = async () => {
          check(!session.signal.aborted, 'LEASE_SUPERVISION_LOST');
          if (parentBoundary) {
            check(!parentBoundary.signal.aborted, 'LEASE_WORK_UNSETTLED');
            check(await parentBoundary.assertAdmission() === true && !parentBoundary.signal.aborted, 'COORDINATION_SCOPE_NOT_CURRENT');
          }
          currentExecutionApproval = await session.runRequest(() => getExecutionApproval());
          // This is authenticated host admission, including accepted executable
          // scope and operator authority; a manifest/receipt boolean is insufficient.
          check(await session.runRequest(signal => authorizeAction(publicContext(), { signal })) === true, 'COORDINATION_SCOPE_NOT_CURRENT');
          const current = await session.runRequest(signal => readObservation({ runId, manifestIdentity: hash, signal }));
          const report = assessManifest(approved, { observation: current, now: now() });
          check(report.blockers.every(item => ['COORDINATED_ADAPTER_NOT_INTEGRATED', 'DEV_ACCEPTANCE_NOT_RECORDED'].includes(item.code)
            || item.code === 'APPROVAL_NOT_CURRENT' && hasCurrentExecutionApproval(approved, runId, executionApproval, now())), 'COORDINATION_SCOPE_NOT_CURRENT');
          if (!observation) observation = structuredClone(current);
          else { for (const key of Object.keys(observation)) delete observation[key]; Object.assign(observation, structuredClone(current)); }
          await session.assertOwnership(); return true;
        };
        const load = async () => decode(await session.runRequest(() => runStore.load()));
        const save = async candidate => {
          check(!storageUncertain, 'RUN_STORE_UNAVAILABLE');
          const checked = validateCoordinatedRun(candidate, approved), expected = revision;
          await guard();
          let saved;
          try { saved = decode(await session.runRequest(() => runStore.save(checked, expected))); }
          catch (error) {
            // Only exact read-back can settle a lost save acknowledgement. Never
            // adopt a newer different checkpoint, increment locally or repeat a write.
            storageUncertain = true;
            if (!session.signal.aborted) {
              try {
                const current = await load();
                if ([expected, expected + 1].includes(current.revision) && same(current.state, checked)) { saved = current; storageUncertain = false; }
              } catch { /* Preserve the last durable boundary; no second write. */ }
            }
            if (!saved) throw error;
          }
          if (![expected, expected + 1].includes(saved.revision) || !same(saved.state, checked)) {
            storageUncertain = true; throw new CoordinationError('RUN_STORE_CONFLICT');
          }
          revision = saved.revision;
        };
        const step = async (item, { verifyOnly = false, reconcileOnly = false } = {}) => {
          await guard();
          const adapter = routes.get(`${item.operation}:${item.targetId}`);
          check(adapter);
          const supervised = {
            reconcile: (intent, context) => session.runRequest(async signal => {
              const result = await adapter.reconcile(intent, { ...context, signal });
              check(!verifyOnly || result?.state === 'applied', 'COORDINATION_RECONCILIATION_REQUIRED');
              return result;
            }, { seconds: operationSeconds }),
            execute: (intent, context) => session.runRequest(signal => {
              check(!verifyOnly, 'COORDINATION_RECONCILIATION_REQUIRED');
              return adapter.execute(intent, { ...context, signal });
            }, { seconds: operationSeconds }),
          };
          await executeCoordinatedStep({ state, manifest: approved, observation, ...item, adapter: supervised,
            save, assertOwnership: guard, approval, executionApproval, reconcileOnly, now });
        };
        const evidence = async (stage, verifyOnly = false) => {
          const items = requiredEvidence(approved, stage);
          for (const item of items.filter(value => !value.operation.startsWith('tracking-') && value.operation !== 'cleanup')) await step(item, { verifyOnly });
          if (stage === 'cutover') {
            await guard(); markCutoverVerified(state, approved, { observation, executionApproval, now: now() }); await save(state);
          }
          for (const item of items.filter(value => value.operation.startsWith('tracking-'))) await step(item, { verifyOnly });
          if (stage === 'completion') await step({ operation: 'cleanup', targetId: approved.provider.id });
        };

        activeSession = { ...session, guard };
        // Deny admission before persistence, baseline setup or adapter access.
        await guard(); const current = await load(); state = current.state == null ? null : structuredClone(current.state); revision = current.revision;
        await guard(); storageUncertain = false;
        if (action === 'apply') {
          check(state === null, 'RUN_STORE_CONFLICT'); state = structuredClone(initial); await save(state);
        } else check(state !== null, 'RUN_STORE_INVALID_STATE');
        check(action !== 'rollback' || state.retiredAt === null, 'FORWARD_RECOVERY_REQUIRED');
        check(action !== 'retire' || state.direction === 'forward', 'COORDINATION_DIRECTION_CONFLICT');
        if (['completed', 'rolled-back'].includes(state.phase)) return summary();

        await session.runRequest(signal => initialize({ runId, manifestIdentity: hash, references: structuredClone(state.references), signal }));
        for (const target of approved.tracking) {
          await guard(); await session.runRequest(signal => adapters.tracking[target.id].prepare({ signal }));
        }
        if (state.pending) {
          const pending = { operation: state.pending.operation, targetId: state.pending.targetId };
          // A rollback request cannot restart an interrupted forward write/deletion.
          if (action === 'rollback' && readOnly.has(`${pending.operation}:${pending.targetId}`)) {
            // Only installed verification-only adapters are eligible. CI dispatch,
            // destination writes and provider deletion uncertainty are never cleared.
            await guard(); const next = { ...state, pending: null }; await save(next); Object.assign(state, next);
          } else await step(pending, { reconcileOnly: action === 'rollback', verifyOnly: action === 'retire' && pending.operation !== 'retire-old' });
        }
        check(action !== 'rollback' || state.retiredAt === null, 'FORWARD_RECOVERY_REQUIRED');
        if (['completed', 'rolled-back'].includes(state.phase)) return summary();
        if (state.retiredAt) { await evidence('completion'); return summary(); }
        if (action === 'rollback' || state.direction === 'rollback') {
          await evidence('rollback'); await step({ operation: 'remove-unused-replacement', targetId: approved.provider.id }); return summary();
        }
        if (action === 'retire') {
          check(state.cutoverAt !== null, 'CUTOVER_NOT_VERIFIED');
          // Re-prove every cutover target without repairing/reloading anything as
          // part of retirement. An old/foreign destination or stale peer stops here.
          await evidence('cutover', true); await guard();
          const ready = retirementReadiness(state, approved, { observation, approval, executionApproval, now: now() });
          if (!ready.eligible) return { ...summary(), nextAction: 'retire', blockers: ready.blockers };
          await step({ operation: 'retire-old', targetId: approved.provider.id });
          await evidence('completion'); return summary();
        }
        await evidence('cutover'); return { ...summary(), nextAction: 'retire' };
      });
    } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'COORDINATION_STEP_FAILED'); }
    finally { activeSession = null; busy = false; }
  }
  return Object.freeze({
    runId, manifestIdentity: hash,
    bindExecutionBoundary(boundary) {
      check(!busy && parentBoundary === null && boundary?.signal instanceof AbortSignal && typeof boundary.assertAdmission === 'function', 'LEASE_WORK_UNSETTLED');
      parentBoundary = Object.freeze({ signal: boundary.signal, assertAdmission: boundary.assertAdmission });
      const abort = () => parentController.abort(); boundary.signal.addEventListener('abort', abort, { once: true });
      if (boundary.signal.aborted) abort();
    },
    apply: () => lifecycle('apply'), resume: approval => lifecycle('resume', approval),
    retire: approval => lifecycle('retire', approval), rollback: () => lifecycle('rollback'),
    async status() {
      check(!busy, 'LEASE_ACTION_BUSY');
      try { const value = decode(await runStore.load()); return { ...value, operationalReady: false }; }
      catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'RUN_STORE_UNAVAILABLE'); }
    },
    supervisionStatus: () => supervisor.status(),
    // No automatic release, reacquisition, expired-lease takeover or external
    // fencing claim. The approved host retains its native lease/release authority.
  });
}
