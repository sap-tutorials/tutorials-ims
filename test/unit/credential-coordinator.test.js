import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  CoordinationError, createCoordinatedRun, validateCoordinatedRun, requiredEvidence,
  executeCoordinatedStep, markCutoverVerified, retirementReadiness, completionReadiness, rollbackReadiness,
} from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled in coordinator tests'); }) }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled in coordinator tests')); });
afterEach(() => { vi.restoreAllMocks(); });

const RUN = '11111111-1111-4111-8111-111111111111';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = new Date('2026-11-30T07:00:00.000Z');
function harness() {
  const manifest = {
    version: 1, id: 'isolated-publish', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-owner-approval', approvedAt: '2026-11-30T06:00:00.000Z', expiresAt: '2026-12-01T06:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [
      { id: 'store', type: 'credstore', environment: 'dev', resource: 'fixture-store/tutorials', alias: 'CONTENT_API_KEY' },
      { id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' },
    ],
    consumers: [
      { id: 'runtime', type: 'runtime-app', environment: 'dev', resource: 'fixture-app', destinations: ['store'], instances: ['instance-0', 'instance-1'] },
      { id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-workflow', destinations: ['github'], instances: ['fixture-ref'] },
    ],
    tracking: [{ id: 'hana', type: 'cap-metadata', environment: 'dev', resource: 'fixture-srv/admin/Secrets', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' },
  };
  const observation = { version: 1, observedAt: NOW.toISOString(), provider: structuredClone(manifest.provider),
    ...Object.fromEntries(['destinations', 'consumers', 'tracking'].map(key => [key, structuredClone(manifest[key])])), gaps: [] };
  const h = { manifest, observation, state: createCoordinatedRun(manifest, RUN, { old: OLD, replacement: NEW }, NOW), clock: new Date(NOW), saved: [], effects: new Map() };
  h.world = { provider: new Map([[OLD, true], [NEW, true]]), destinations: new Map([['store', OLD], ['github', OLD]]),
    versions: new Map([['store', `"${randomUUID()}"`]]),
    consumers: new Map([['runtime/instance-0', OLD], ['runtime/instance-1', OLD], ['ci/fixture-ref', OLD]]),
    metadata: { reference: OLD, lastRotatedAt: '2026-11-20T07:00:00.000Z', status: 'original' }, cleanup: false };
  h.originalMetadata = structuredClone(h.world.metadata);
  h.save = vi.fn(value => { h.saved.push(structuredClone(value)); });
  h.owner = vi.fn(async () => true);
  h.receipt = (intent, context, extra = {}) => ({ runId: context.runId, manifestIdentity: context.manifestIdentity,
    operation: intent.operation, targetId: intent.targetId, intentId: intent.id, challenge: intent.challenge,
    reference: context.expectedReference, verifiedAt: h.clock.toISOString(), proofReference: randomUUID(), verified: true, ...extra });
  // These are fake prepared-provider authentication proofs, not auto-generated
  // by createCoordinatedRun. Live providers must issue their own trusted proofs.
  for (const [operation, reference] of [['provider-old', OLD], ['provider-new', NEW]]) {
    const intent = { id: randomUUID(), challenge: randomUUID(), operation, targetId: 'provider' };
    h.state.receipts.push(h.receipt(intent, { runId: RUN, manifestIdentity: h.state.manifestIdentity, expectedReference: reference }));
  }
  const readOnly = new Set(['provider-old', 'provider-new', 'provider-post-retire', 'destination-post-retire', 'consumer-post-retire', 'old-rejected']);
  h.valid = (intent, context) => {
    const { operation, targetId } = intent;
    if (operation.startsWith('provider-')) return h.world.provider.get(context.expectedReference) === true;
    if (operation.startsWith('destination-')) return h.world.destinations.get(targetId) === context.expectedReference;
    if (operation.startsWith('consumer-')) return h.world.consumers.get(targetId) === context.expectedReference;
    if (operation.startsWith('tracking-')) return h.world.metadata.reference === context.expectedReference
      && (operation === 'tracking-old' ? h.world.metadata.lastRotatedAt === h.originalMetadata.lastRotatedAt : h.world.metadata.lastRotatedAt === h.state.cutoverAt);
    if (operation === 'old-rejected' || operation === 'retire-old') return h.world.provider.get(OLD) === false;
    if (operation === 'remove-unused-replacement') return h.world.provider.get(OLD) === true && h.world.provider.get(NEW) === false;
    if (operation === 'cleanup') return h.world.cleanup && h.world.provider.get(NEW) === true;
    return !h.world.activeJobs;
  };
  h.adapter = {
    reconcile: vi.fn(async (intent, context) => !h.effects.has(intent.id)
      ? intent.targetId === 'store' && ['destination-new', 'destination-old'].includes(intent.operation)
        ? { state: 'not-applied', writeVersion: { kind: 'credstore-etag', etag: h.world.versions.get('store') } } : { state: 'not-applied' }
      : h.valid(intent, context) ? { state: 'applied', receipt: h.receipt(intent, context) }
      : readOnly.has(intent.operation) ? { state: 'not-applied' } : { state: 'conflict' }),
    execute: vi.fn(async (intent, context) => {
      const { operation, targetId } = intent;
      if (targetId === 'store' && ['destination-new', 'destination-old'].includes(operation)) {
        expect(context.writeVersion.etag).toBe(h.world.versions.get('store'));
        h.world.versions.set('store', `"${randomUUID()}"`);
      }
      if (['destination-new', 'destination-old'].includes(operation)) h.world.destinations.set(targetId, context.expectedReference);
      if (['consumer-new', 'consumer-old'].includes(operation)) h.world.consumers.set(targetId, context.expectedReference);
      if (operation === 'tracking-new') h.world.metadata = { reference: NEW, lastRotatedAt: context.cutoverAt, status: 'cutover' };
      if (operation === 'tracking-complete') h.world.metadata.status = 'post-retirement-verified';
      if (operation === 'tracking-old') h.world.metadata = structuredClone(h.originalMetadata);
      if (operation === 'retire-old') h.world.provider.set(OLD, false);
      if (operation === 'old-rejected') expect(h.world.provider.get(OLD)).toBe(false);
      if (operation === 'cleanup') h.world.cleanup = true;
      if (operation === 'remove-unused-replacement') h.world.provider.set(NEW, false);
      h.effects.set(intent.id, { operation, targetId });
      return h.receipt(intent, context, { verified: h.valid(intent, context) });
    }),
  };
  h.run = (operation, targetId, extra = {}) => executeCoordinatedStep({ state: h.state, manifest, observation,
    operation, targetId, adapter: h.adapter, save: h.save, assertOwnership: h.owner, now: () => new Date(h.clock), ...extra });
  h.advance = seconds => { h.clock = new Date(h.clock.getTime() + seconds * 1000); observation.observedAt = h.clock.toISOString(); };
  h.approval = () => ({ runId: RUN, manifestIdentity: h.state.manifestIdentity, reference: randomUUID(), approvedAt: h.clock.toISOString(), expiresAt: new Date(h.clock.getTime() + 300000).toISOString() });
  h.prove = async stage => {
    const evidence = requiredEvidence(manifest, stage);
    for (const item of evidence.filter(item => item.operation !== 'tracking-new' && item.operation !== 'cleanup')) await h.run(item.operation, item.targetId);
    if (stage === 'cutover') {
      markCutoverVerified(h.state, manifest, { observation, now: h.clock });
      h.save(h.state);
      for (const item of evidence.filter(item => item.operation === 'tracking-new')) await h.run(item.operation, item.targetId);
    }
  };
  return h;
}

describe('secret-free coordinator protocol', () => {
  it('requires explicit adapters and storage without fetching environment credentials', async () => {
    const h = harness();
    await expect(h.run('destination-new', 'store', { adapter: undefined })).rejects.toMatchObject({ code: 'COORDINATION_ADAPTER_REQUIRED' });
    expect(globalThis.fetch).not.toHaveBeenCalled(); expect(h.save).not.toHaveBeenCalled();
  });
  it('saves intent before adapter access and binds successful proof to run/scope/challenge', async () => {
    const h = harness();
    h.adapter.execute.mockImplementationOnce(async (intent, context) => {
      expect(h.saved.at(-1).pending).toMatchObject({ id: intent.id, challenge: intent.challenge, operation: 'destination-new', targetId: 'store' });
      return h.receipt(intent, context);
    });
    await h.run('destination-new', 'store');
    expect(h.state.pending).toBeNull(); expect(h.state.receipts.find(r => r.operation === 'destination-new').runId).toBe(RUN);
  });
  it('does not permit a blind Credential Store write or an unconditioned retry capability', async () => {
    const h = harness(); h.adapter.reconcile.mockResolvedValueOnce({ state: 'not-applied' });
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'INVALID_WRITE_VERSION' });
    expect(h.adapter.execute).not.toHaveBeenCalled();
    const second = harness(); second.adapter.reconcile.mockResolvedValueOnce({ state: 'retry-conditional', writeVersion: { kind: 'credstore-etag', etag: second.world.versions.get('store') } });
    await expect(second.run('destination-new', 'store')).rejects.toMatchObject({ code: 'CONDITIONAL_RETRY_NOT_ALLOWED' });
    expect(second.adapter.execute).not.toHaveBeenCalled();
  });
  it('rejects a changed saved condition on resume instead of re-snapshotting a newer version', async () => {
    const h = harness(); h.adapter.execute.mockRejectedValueOnce(new Error('synthetic pending update'));
    await expect(h.run('destination-new', 'store')).rejects.toThrow();
    const original = h.state.pending.writeVersion.etag;
    h.adapter.reconcile.mockResolvedValueOnce({ state: 'retry-conditional', writeVersion: { kind: 'credstore-etag', etag: `"${randomUUID()}"` } });
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'CONDITIONAL_RETRY_NOT_ALLOWED' });
    expect(h.state.pending.writeVersion.etag).toBe(original); expect(h.adapter.execute).toHaveBeenCalledTimes(1);
  });
  it('rejects unknown targets and scope/instance drift before adapter access', async () => {
    const h = harness();
    await expect(h.run('destination-new', 'foreign-store')).rejects.toMatchObject({ code: 'UNAPPROVED_COORDINATION_TARGET' });
    h.observation.consumers[0].instances.push('unreviewed-instance');
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.adapter.execute).not.toHaveBeenCalled(); expect(h.adapter.reconcile).not.toHaveBeenCalled();
  });
  it('fails closed on expired manifest approval without attempting adapter access or rewriting scope identity', async () => {
    const h = harness(), identity = h.state.manifestIdentity; h.advance(86400);
    await expect(h.run('provider-new', 'provider')).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.state.manifestIdentity).toBe(identity); expect(h.state.pending).toBeNull();
    expect(h.adapter.reconcile).not.toHaveBeenCalled(); expect(h.adapter.execute).not.toHaveBeenCalled();
  });
  it('requires old/replacement provider authentication before propagation and destination proof before consumer reload', async () => {
    for (const missing of ['provider-old', 'provider-new']) {
      const h = harness(); h.state.receipts = h.state.receipts.filter(r => r.operation !== missing);
      await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'PROVIDER_REFERENCES_NOT_VERIFIED' });
      expect(h.adapter.execute).not.toHaveBeenCalled();
    }
    const h = harness();
    await expect(h.run('consumer-new', 'runtime/instance-0')).rejects.toMatchObject({ code: 'DESTINATION_NOT_VERIFIED' });
    expect(h.adapter.execute).not.toHaveBeenCalled();
  });
  it.each([
    r => { r.verified = false; }, r => { r.runId = OLD; }, r => { r.manifestIdentity = 'f'.repeat(64); },
    r => { r.reference = OLD; }, r => { r.challenge = randomUUID(); }, r => { r.intentId = randomUUID(); },
    r => { r.verifiedAt = '2026-11-30T07:01:00.000Z'; }, r => { r.value = 'sensitive-test-marker'; },
    r => { r.fingerprint = 'sensitive-test-marker'; },
  ])('rejects unsuccessful, mismatched, stale or credential-bearing receipts', async change => {
    const h = harness();
    h.adapter.execute.mockImplementationOnce(async (intent, context) => { const receipt = h.receipt(intent, context); change(receipt); return receipt; });
    await expect(h.run('destination-new', 'store')).rejects.toBeInstanceOf(CoordinationError);
    expect(h.state.pending).not.toBeNull(); expect(h.state.phase).toBe('reconciliation-required');
    expect(JSON.stringify(h.saved)).not.toContain('sensitive-test-marker');
  });
  it('sanitizes external errors and untrusted error codes, including ownership errors before intent creation', async () => {
    const h = harness();
    h.owner.mockRejectedValueOnce(new Error('sensitive-test-marker'));
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_UNVERIFIED' });
    h.adapter.execute.mockRejectedValueOnce(new Error('sensitive-test-marker'));
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    expect(JSON.stringify(new CoordinationError('sensitive-test-marker'))).not.toContain('sensitive-test-marker');
    expect(JSON.stringify(h.saved)).not.toContain('sensitive-test-marker');
  });
  it('never saves unknown checkpoint fields or accepts a fabricated terminal state', () => {
    const h = harness();
    expect(() => validateCoordinatedRun({ ...h.state, secret: 'sensitive-test-marker' }, h.manifest)).toThrow();
    expect(() => validateCoordinatedRun({ ...h.state, phase: 'completed' }, h.manifest)).toThrow();
    expect(() => validateCoordinatedRun({ ...h.state, phase: 'rolled-back' }, h.manifest)).toThrow();
  });
});

describe('retirement and full completion predicates', () => {
  it('requires every store, instance, drain and tracking proof, overlap and explicit run-bound approval', async () => {
    const h = harness(); await h.prove('cutover');
    expect(retirementReadiness(h.state, h.manifest, { observation: h.observation, approval: h.approval(), now: h.clock }).eligible).toBe(false);
    const originalCutover = h.state.cutoverAt;
    h.advance(1800); await h.prove('cutover');
    expect(h.state.cutoverAt).toBe(originalCutover);
    expect(h.world.metadata.lastRotatedAt).toBe(originalCutover);
    const approval = h.approval();
    expect(retirementReadiness(h.state, h.manifest, { observation: h.observation, approval, now: h.clock })).toMatchObject({ eligible: true, operationalReady: false });
    for (const required of requiredEvidence(h.manifest, 'cutover')) {
      const incomplete = { ...h.state, receipts: h.state.receipts.filter(r => r.operation !== required.operation || r.targetId !== required.targetId) };
      expect(retirementReadiness(incomplete, h.manifest, { observation: h.observation, approval, now: h.clock }).eligible).toBe(false);
    }
    await expect(h.run('retire-old', 'provider', { approval: { ...approval, runId: OLD } })).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' });
    expect(h.world.provider.get(OLD)).toBe(true);
  });
  it('rejects stale evidence and expired approval before old-key deletion', async () => {
    const h = harness(); await h.prove('cutover'); const approval = h.approval(); h.advance(1800);
    await expect(h.run('retire-old', 'provider', { approval })).rejects.toMatchObject({ code: 'RETIREMENT_NOT_READY' });
    expect(h.world.provider.get(OLD)).toBe(true);
  });
  it('marks completion only after old rejection, fresh post-retirement consumers, final tracking and cleanup', async () => {
    const h = harness(); await h.prove('cutover'); h.advance(1800); await h.prove('cutover');
    await h.run('retire-old', 'provider', { approval: h.approval() });
    expect(completionReadiness(h.state, h.manifest, { observation: h.observation, now: h.clock }).eligible).toBe(false);
    await expect(h.run('cleanup', 'provider')).rejects.toMatchObject({ code: 'COMPLETION_NOT_READY' });
    await h.prove('completion');
    for (const required of requiredEvidence(h.manifest, 'completion').filter(item => item.operation !== 'cleanup')) {
      const incomplete = { ...h.state, receipts: h.state.receipts.filter(r => r.operation !== required.operation || r.targetId !== required.targetId) };
      expect(completionReadiness(incomplete, h.manifest, { observation: h.observation, now: h.clock }).eligible).toBe(false);
    }
    await h.run('cleanup', 'provider');
    expect(h.state.phase).toBe('completed'); expect(h.world.provider.get(NEW)).toBe(true);
    expect(h.world.metadata.status).toBe('post-retirement-verified'); expect(h.world.cleanup).toBe(true);
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_ALREADY_TERMINAL' });
  });
  it('preserves overlap on tracking failure after store and consumer cutover', async () => {
    const h = harness();
    for (const item of requiredEvidence(h.manifest, 'cutover').filter(x => x.operation !== 'tracking-new')) await h.run(item.operation, item.targetId);
    markCutoverVerified(h.state, h.manifest, { observation: h.observation, now: h.clock });
    h.adapter.execute.mockRejectedValueOnce(new Error('synthetic tracking outage'));
    await expect(h.run('tracking-new', 'hana')).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    expect([...h.world.provider.values()]).toEqual([true, true]);
    expect(retirementReadiness(h.state, h.manifest, { observation: h.observation, approval: h.approval(), now: h.clock }).eligible).toBe(false);
  });
});

describe('partial effects and safe recovery', () => {
  const writeTargets = [
    ['destination-new', 'store'], ['destination-new', 'github'], ['tracking-new', 'hana'],
    ['tracking-complete', 'hana'], ['destination-old', 'store'], ['destination-old', 'github'], ['tracking-old', 'hana'],
  ];
  async function prepareWrite(h, operation) {
    if (operation === 'tracking-new' || operation.endsWith('-old')) await h.prove('cutover');
    if (operation.endsWith('-old')) await h.prove('rollback');
    if (operation === 'tracking-complete') {
      await h.prove('cutover'); h.advance(1800); await h.prove('cutover');
      await h.run('retire-old', 'provider', { approval: h.approval() });
      for (const item of requiredEvidence(h.manifest, 'completion').filter(x => !['tracking-complete', 'cleanup'].includes(x.operation))) await h.run(item.operation, item.targetId);
    }
  }
  it.each(writeTargets)('does not access adapters if intent saving fails before %s/%s', async (operation, targetId) => {
    const h = harness(); await prepareWrite(h, operation);
    const previousCalls = h.adapter.execute.mock.calls.length;
    const previousReads = h.adapter.reconcile.mock.calls.length;
    let fail = true;
    const save = value => { if (fail) { fail = false; throw new Error('synthetic intent-save interruption'); } h.save(value); };
    await expect(h.run(operation, targetId, { save })).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    expect(h.adapter.execute).toHaveBeenCalledTimes(previousCalls); expect(h.adapter.reconcile).toHaveBeenCalledTimes(previousReads);
    expect(h.state.pending).toMatchObject({ operation, targetId });
  });
  it.each(writeTargets)('reconciles %s/%s after a side effect but before its receipt is saved', async (operation, targetId) => {
    const h = harness(); await prepareWrite(h, operation);
    const previousCalls = h.adapter.execute.mock.calls.length;
    let fail = true;
    const save = value => { if (!value.pending && fail) { fail = false; throw new Error('synthetic receipt-save interruption'); } h.save(value); };
    await expect(h.run(operation, targetId, { save })).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    const id = h.state.pending.id, challenge = h.state.pending.challenge;
    h.state = structuredClone(h.saved.at(-1));
    await h.run(operation, targetId);
    expect(h.adapter.execute).toHaveBeenCalledTimes(previousCalls + 1);
    const receipt = h.state.receipts.find(r => r.operation === operation && r.targetId === targetId);
    expect(receipt.intentId).toBe(id); expect(receipt.challenge).not.toBe(challenge);
  });
  it('reconciles a write interrupted before its receipt without writing it twice', async () => {
    const h = harness(); let crash = true;
    const save = vi.fn(value => { if (!value.pending && value.receipts.length && crash) { crash = false; throw new Error('synthetic save interruption'); } h.save(value); });
    await expect(h.run('destination-new', 'store', { save })).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    const firstIntent = h.state.pending; const calls = h.adapter.execute.mock.calls.length;
    h.state = structuredClone(h.saved.at(-1));
    await h.run('destination-new', 'store');
    expect(h.adapter.execute).toHaveBeenCalledTimes(calls);
    const receipt = h.state.receipts.find(r => r.operation === 'destination-new');
    expect(receipt.intentId).toBe(firstIntent.id);
    expect(receipt.challenge).not.toBe(firstIntent.challenge);
    expect(h.state.pending).toBeNull();
  });
  it.each(['conflict', 'unknown'])('does not overwrite or retire on reconciliation state %s', async status => {
    const h = harness(); h.adapter.reconcile.mockResolvedValueOnce({ state: status });
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.adapter.execute).not.toHaveBeenCalled(); expect(h.world.destinations.get('store')).toBe(OLD);
  });
  it('preserves an unrelated concurrent store write instead of overwriting it', async () => {
    const h = harness(), other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    h.world.destinations.set('store', other); h.adapter.reconcile.mockResolvedValueOnce({ state: 'conflict' });
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.world.destinations.get('store')).toBe(other); expect(h.adapter.execute).not.toHaveBeenCalled();
  });
  it('retains pending intent while a late write is unknown; does not infer not-applied from the old current value', async () => {
    const h = harness(); h.adapter.execute.mockRejectedValueOnce(new Error('synthetic request still unsettled remotely'));
    await expect(h.run('destination-new', 'store')).rejects.toThrow();
    h.adapter.reconcile.mockResolvedValueOnce({ state: 'unknown' });
    await expect(h.run('destination-new', 'store', { reconcileOnly: true })).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(h.state.pending).not.toBeNull(); expect(h.world.destinations.get('store')).toBe(OLD);
  });
  it('can settle a definitively unapplied pending write read-only before choosing rollback', async () => {
    const h = harness(); h.adapter.execute.mockRejectedValueOnce(new Error('synthetic request failed before write'));
    await expect(h.run('destination-new', 'store')).rejects.toThrow();
    const before = h.adapter.execute.mock.calls.length;
    await h.run('destination-new', 'store', { reconcileOnly: true });
    expect(h.adapter.execute).toHaveBeenCalledTimes(before); expect(h.state.pending).toBeNull();
    expect(h.world.destinations.get('store')).toBe(OLD);
  });
  it('blocks a lost owner or scope change between reconciliation and mutation', async () => {
    const h = harness(); h.owner.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' });
    expect(h.adapter.execute).not.toHaveBeenCalled();
    const second = harness(); second.adapter.reconcile.mockImplementationOnce(async () => { second.observation.consumers[0].instances.push('new-instance'); return { state: 'not-applied' }; });
    await expect(second.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(second.adapter.execute).not.toHaveBeenCalled();
  });
  it('restores all fake stores/instances and original metadata before replacement cleanup; cannot switch direction mid-rollback', async () => {
    const h = harness(); await h.prove('cutover'); await h.prove('rollback');
    expect([...h.world.destinations.values()]).toEqual([OLD, OLD]); expect([...h.world.consumers.values()]).toEqual([OLD, OLD, OLD]);
    expect(h.world.metadata).toEqual(h.originalMetadata);
    await expect(h.run('destination-new', 'store')).rejects.toMatchObject({ code: 'COORDINATION_DIRECTION_CONFLICT' });
    expect(rollbackReadiness(h.state, h.manifest, { observation: h.observation, now: h.clock }).eligible).toBe(true);
    for (const required of requiredEvidence(h.manifest, 'rollback')) {
      const incomplete = { ...h.state, receipts: h.state.receipts.filter(r => r.operation !== required.operation || r.targetId !== required.targetId) };
      expect(rollbackReadiness(incomplete, h.manifest, { observation: h.observation, now: h.clock }).eligible).toBe(false);
    }
    await h.run('remove-unused-replacement', 'provider'); expect(h.state.phase).toBe('rolled-back');
    expect(h.world.provider.get(OLD)).toBe(true); expect(h.world.provider.get(NEW)).toBe(false);
  });
  it('requires forward recovery after irreversible retirement and preserves the replacement on final metadata failure', async () => {
    const h = harness(); await h.prove('cutover'); h.advance(1800); await h.prove('cutover');
    await h.run('retire-old', 'provider', { approval: h.approval() });
    for (const item of requiredEvidence(h.manifest, 'completion').filter(x => !['tracking-complete', 'cleanup'].includes(x.operation))) await h.run(item.operation, item.targetId);
    h.adapter.execute.mockRejectedValueOnce(new Error('synthetic post-retirement metadata outage'));
    await expect(h.run('tracking-complete', 'hana')).rejects.toThrow(); expect(h.state.phase).toBe('recovery-required');
    expect(rollbackReadiness(h.state, h.manifest, { observation: h.observation, now: h.clock }).blockers).toContainEqual({ code: 'FORWARD_RECOVERY_REQUIRED', target: null });
    expect(h.world.provider.get(NEW)).toBe(true);
  });
  it('recovers a stale post-retirement instance without restoring or removing the active replacement', async () => {
    const h = harness(); await h.prove('cutover'); h.advance(1800); await h.prove('cutover');
    await h.run('retire-old', 'provider', { approval: h.approval() });
    await h.run('provider-post-retire', 'provider'); await h.run('destination-post-retire', 'store');
    h.world.consumers.set('runtime/instance-1', OLD);
    await expect(h.run('consumer-post-retire', 'runtime/instance-1')).rejects.toThrow();
    expect(h.state.phase).toBe('recovery-required');
    await h.run('consumer-post-retire', 'runtime/instance-1', { reconcileOnly: true });
    await expect(h.run('remove-unused-replacement', 'provider')).rejects.toMatchObject({ code: 'ROLLBACK_NOT_READY' });
    await h.run('consumer-new', 'runtime/instance-1');
    await h.prove('completion'); await h.run('cleanup', 'provider');
    expect(h.state.phase).toBe('completed'); expect(h.world.provider.get(NEW)).toBe(true); expect(h.world.provider.get(OLD)).toBe(false);
  });
  it('does not allow rollback while an interrupted retirement is unsettled', async () => {
    const h = harness(); await h.prove('cutover'); h.advance(1800); await h.prove('cutover');
    h.adapter.execute.mockImplementationOnce(async (intent, context) => { h.world.provider.set(OLD, false); h.effects.set(intent.id, {}); throw new Error('synthetic lost retirement response'); });
    await expect(h.run('retire-old', 'provider', { approval: h.approval() })).rejects.toThrow();
    expect(rollbackReadiness(h.state, h.manifest, { observation: h.observation, now: h.clock }).blockers).toContainEqual({ code: 'RETIREMENT_UNCERTAIN', target: 'provider' });
    await expect(h.run('destination-old', 'store')).rejects.toMatchObject({ code: 'PENDING_STEP_MISMATCH' });
    h.advance(600);
    await h.run('retire-old', 'provider', { reconcileOnly: true });
    expect(h.state.retiredAt).not.toBeNull(); expect(h.world.provider.get(NEW)).toBe(true);
  });
});
