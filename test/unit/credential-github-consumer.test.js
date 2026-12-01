import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createGitHubRunJournal } from '../../scripts/lib/credential-github-run-journal.mjs';
import { createGitHubConsumerAdapter } from '../../scripts/lib/credential-github-consumer.mjs';
import { obtainGitHubCredentialProof } from '../../scripts/lib/credential-github-dispatch.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { CoordinationError, createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
vi.mock('../../scripts/lib/credential-github-dispatch.mjs', async importOriginal => ({ ...await importOriginal(), obtainGitHubCredentialProof: vi.fn() }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
const REPO = 'fixture-org/fixture-repo', FILE = '.github/workflows/consumer.yml', EXTRA = '.github/workflows/verifier.yml', SHA = 'a'.repeat(40);
const NOW = new Date('2026-11-30T11:00:00.000Z');
function history(scope) {
  const h = { value: { version: 1, scope: structuredClone(scope), pendingRequestIds: [], bindings: [], trackedRunIds: [] },
    lease: vi.fn(async () => true), events: vi.fn(async () => {}) };
  h.storage = { read: vi.fn(async () => structuredClone(h.value)), update: vi.fn(async (scope, transform) => { h.value = transform(h.value); return structuredClone(h.value); }) };
  h.journal = createGitHubRunJournal({ scope, storage: h.storage, assertLease: h.lease, journal: h.events }); return h;
}
function ticket(scope, intent = { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'ci/workflow' }) {
  const requestId = randomUUID();
  return { version: 1, requestId, audience: `https://fixture.example.test/credential-proofs/${requestId}`, runId: scope.runId,
    manifestIdentity: scope.manifestIdentity, operation: intent.operation, targetId: intent.targetId, intentId: intent.id,
    challenge: intent.challenge, reference: randomUUID(), nonce: 'A'.repeat(43), expiresAt: '2026-11-30T11:02:00.000Z', requireAuthentication: true };
}
function journalHarness() { return history({ runId: randomUUID(), manifestIdentity: 'b'.repeat(64), repositoryId: '101', ownerId: '202', workflows: [FILE, EXTRA].sort() }); }
describe('shared metadata-only GitHub proof-run journal', () => {
  it('durably records pending request before downstream dispatch journaling', async () => {
    const h = journalHarness(), t = ticket(h.journal.scope); await h.journal.record({ phase: 'dispatch-requested', ticket: t });
    expect((await h.journal.read()).pendingRequestIds).toEqual([t.requestId]);
    expect(h.storage.update.mock.invocationCallOrder[0]).toBeLessThan(h.events.mock.invocationCallOrder[0]);
  });
  it('binds a pending request exactly once and retains all run IDs', async () => {
    const h = journalHarness(), t = ticket(h.journal.scope);
    await h.journal.record({ phase: 'dispatch-requested', ticket: t });
    await h.journal.record({ phase: 'dispatch-bound', ticket: t, runId: '303', runAttempt: '1' });
    await h.journal.record({ phase: 'proof-verified', requestId: t.requestId, proofReference: randomUUID() });
    expect(h.value).toMatchObject({ pendingRequestIds: [], bindings: [{ requestId: t.requestId, runId: '303', runAttempt: '1' }], trackedRunIds: ['303'] });
    await expect(h.journal.record({ phase: 'dispatch-bound', ticket: t, runId: '404', runAttempt: '1' })).rejects.toThrow();
  });
  it('retains pending uncertainty across storage/observer failures and restart', async () => {
    const h = journalHarness(), t = ticket(h.journal.scope); h.events.mockRejectedValue(new Error('fixture-private'));
    await expect(h.journal.record({ phase: 'dispatch-requested', ticket: t })).rejects.toMatchObject({ code: 'GITHUB_DRAIN_UNKNOWN' });
    const reopened = createGitHubRunJournal({ scope: h.journal.scope, storage: h.storage, assertLease: h.lease, journal: async () => {} });
    expect((await reopened.read()).pendingRequestIds).toEqual([t.requestId]);
    h.storage.update.mockRejectedValue(new Error('fixture-private'));
    await expect(reopened.record({ phase: 'dispatch-bound', ticket: t, runId: '303', runAttempt: '1' })).rejects.toThrow();
    expect((await reopened.read()).pendingRequestIds).toEqual([t.requestId]);
  });
  it('merges discovered runs without losing an intervening proof binding', async () => {
    const h = journalHarness(); h.value.trackedRunIds = ['303']; await h.journal.track(['404']);
    expect(h.value.trackedRunIds).toEqual(['303', '404']);
  });
  it.each(['scope', 'extra', 'duplicate', 'untracked', 'missing'])('rejects malformed or wrong-scope history: %s', async bad => {
    const h = journalHarness();
    if (bad === 'scope') h.value.scope.ownerId = '999';
    if (bad === 'extra') h.value.secret = 'fixture-private';
    if (bad === 'duplicate') h.value.trackedRunIds = ['303', '303'];
    if (bad === 'untracked') h.value.bindings = [{ requestId: randomUUID(), runId: '303', runAttempt: '1' }];
    if (bad === 'missing') h.value = null;
    await expect(h.journal.read()).rejects.toMatchObject({ code: 'GITHUB_DRAIN_UNKNOWN' });
  });
  it('rejects secret-bearing events/tickets, unknown phases and unbound proofs', async () => {
    const h = journalHarness(), t = ticket(h.journal.scope);
    for (const event of [{ phase: 'dispatch-requested', ticket: { ...t, secret: 'fixture-private' } },
      { phase: 'proof-verified', requestId: t.requestId, proofReference: randomUUID() }, { phase: 'unknown', requestId: t.requestId, proofReference: randomUUID() }]) {
      await expect(h.journal.record(event)).rejects.toThrow();
    }
    expect(h.events).not.toHaveBeenCalled();
  });
  it('requires an atomic storage interface and fresh shared lease', async () => {
    const h = journalHarness(); expect(() => createGitHubRunJournal({ scope: h.journal.scope, storage: { read: vi.fn() }, assertLease: h.lease, journal: h.events })).toThrow();
    h.lease.mockResolvedValue(false); await expect(h.journal.track(['303'])).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' }); expect(h.storage.update).not.toHaveBeenCalled();
  });
});
function harness() {
  const manifest = { version: 1, id: 'fixture-ci', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: REPO, alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `${REPO}/${FILE}`, destinations: ['github'], instances: ['workflow'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), references: { old: randomUUID(), replacement: randomUUID() }, consumerId: 'ci',
    github: { repository: REPO, repositoryId: '101', ownerId: '202', workflowRef: `${REPO}/${FILE}@refs/heads/DEV`, ref: 'refs/heads/DEV', sha: SHA, workflowSha: SHA },
    sources: { workflow: FILE, ref: 'refs/heads/DEV', sha: SHA, files: { [FILE]: SHA, [EXTRA]: 'c'.repeat(40) } },
    assertLease: vi.fn(async () => true), assertExclusiveWriter: vi.fn(async () => true), assertAdmissionClosed: vi.fn(async () => true),
    readMaterial: vi.fn(async () => 'fixture-private-credential'), waitForRun: vi.fn(), receiver: {}, clock: NOW };
  h.now = () => h.clock;
  h.history = history({ runId: h.runId, manifestIdentity: manifestIdentity(manifest), repositoryId: '101', ownerId: '202', workflows: [FILE, EXTRA].sort() }); h.runJournal = h.history.journal;
  h.client = { scope: { repository: REPO, repositoryId: '101', ownerId: '202' }, verifySources: vi.fn(async () => {}),
    secretMetadata: vi.fn(async () => ({ name: 'CONTENT_API_KEY', updatedAt: NOW.toISOString() })), listRuns: vi.fn(async () => []),
    run: vi.fn(async id => ({ id, path: FILE, status: 'completed' })), updateSecret: vi.fn() };
  let nextRun = 303;
  obtainGitHubCredentialProof.mockImplementation(async ({ intent, context, journal }) => {
    const t = ticket(h.runJournal.scope, intent), runId = String(nextRun++);
    await journal({ phase: 'dispatch-requested', ticket: t }); await journal({ phase: 'dispatch-bound', ticket: t, runId, runAttempt: '1' });
    const receipt = { runId: h.runId, manifestIdentity: context.manifestIdentity, operation: intent.operation, targetId: intent.targetId,
      intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference, verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true };
    await journal({ phase: 'proof-verified', requestId: t.requestId, proofReference: receipt.proofReference }); return receipt;
  });
  h.intent = { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'ci/workflow' };
  h.context = { runId: h.runId, manifestIdentity: manifestIdentity(manifest), expectedReference: h.references.replacement, retiredAt: null };
  h.adapter = createGitHubConsumerAdapter(h); return h;
}
describe('coordinator CI consumer/drain receipts', () => {
  it('uses the actual approved workflow and stores only core proof/run metadata', async () => {
    const h = harness(); const result = await h.adapter.reconcile(h.intent, h.context);
    expect(result).toMatchObject({ state: 'applied', receipt: { targetId: 'ci/workflow', reference: h.references.replacement, verified: true } });
    expect(obtainGitHubCredentialProof.mock.calls[0][0].github.workflowRef).toBe(h.github.workflowRef);
    expect(h.history.value.trackedRunIds).toEqual(['303']); expect(JSON.stringify(h.history.value)).not.toContain('fixture-private-credential'); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('binds empty stable drain to the exact core challenge and reference', async () => {
    const h = harness(); await h.adapter.execute(h.intent, h.context); h.intent.operation = 'drain-new'; h.intent.targetId = 'ci';
    expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ operation: 'drain-new', targetId: 'ci', intentId: h.intent.id, challenge: h.intent.challenge, reference: h.references.replacement });
    expect(h.client.listRuns).toHaveBeenCalledTimes(20); expect(h.client.run).toHaveBeenCalledWith('303');
  });
  it('blocks unresolved dispatch even with an empty visible queue', async () => {
    const h = harness(); h.history.value.pendingRequestIds.push(randomUUID()); h.intent.operation = 'drain-new'; h.intent.targetId = 'ci';
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_DISPATCH_UNCERTAIN' }); expect(h.client.listRuns).not.toHaveBeenCalled();
  });
  it('detects a bound proof run added after an empty scan', async () => {
    const h = harness(); h.intent.operation = 'drain-new'; h.intent.targetId = 'ci';
    let guards = 0; h.client.verifySources.mockImplementation(async () => { if (++guards === 2) h.history.value.trackedRunIds.push('999'); });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
  });
  it('invalidates consumer proof on secret metadata drift', async () => {
    const h = harness(); h.client.secretMetadata.mockResolvedValueOnce({ name: 'CONTENT_API_KEY', updatedAt: 'older' });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_CONFLICT' });
  });
  it.each(['assertLease', 'assertExclusiveWriter', 'assertAdmissionClosed'])('requires %s without attempting store mutation', async name => {
    const h = harness(); h[name].mockResolvedValue(false); await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' });
    expect(obtainGitHubCredentialProof).not.toHaveBeenCalled(); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('refuses to label one workflow proof as several job instances or another workflow', () => {
    const h = harness(); h.manifest.consumers[0].instances.push('second-job'); expect(() => createGitHubConsumerAdapter(h)).toThrow();
    h.manifest.consumers[0].instances = ['workflow']; h.github.workflowRef = `${REPO}/${EXTRA}@refs/heads/DEV`; expect(() => createGitHubConsumerAdapter(h)).toThrow();
  });
  it('rejects an omitted shared-journal workflow and unsupported destination scope', () => {
    const h = harness(); h.sources.files = { [FILE]: SHA }; expect(() => createGitHubConsumerAdapter(h)).toThrow();
    h.manifest.destinations[0].type = 'github-environment-secret'; expect(() => createGitHubConsumerAdapter(h)).toThrow();
  });
  it('verifies rollback before retirement and refuses retired-original proof', async () => {
    const h = harness(); h.intent.operation = 'consumer-old'; h.context.expectedReference = h.references.old;
    expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ reference: h.references.old });
    h.context.retiredAt = NOW.toISOString(); await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
    h.intent.operation = 'consumer-post-retire'; h.context.expectedReference = h.references.replacement;
    expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ operation: 'consumer-post-retire', reference: h.references.replacement });
  });
  it('rejects expired approval before and after source checks', async () => {
    const h = harness(); h.clock = new Date('2026-12-02T11:00:00.000Z'); await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(obtainGitHubCredentialProof).not.toHaveBeenCalled();
    h.clock = NOW; h.client.verifySources.mockImplementation(async () => { h.clock = new Date('2026-12-02T11:00:00.000Z'); });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toThrow(); expect(obtainGitHubCredentialProof).not.toHaveBeenCalled();
  });
  it('integrates actual core consumer/drain intents and does not report completion', async () => {
    const h = harness(), state = createCoordinatedRun(h.manifest, h.runId, h.references, NOW), saved = [];
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    for (const [operation, targetId, reference] of [['provider-old', 'provider', h.references.old], ['provider-new', 'provider', h.references.replacement], ['destination-new', 'github', h.references.replacement]]) {
      state.receipts.push({ runId: h.runId, manifestIdentity: state.manifestIdentity, operation, targetId, intentId: randomUUID(), challenge: randomUUID(), reference,
        verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true });
    }
    const step = (operation, targetId) => executeCoordinatedStep({ state, manifest: h.manifest, observation, operation, targetId, adapter: h.adapter,
      save: async value => saved.push(structuredClone(value)), assertOwnership: async () => true, now: h.now });
    await step('consumer-new', 'ci/workflow'); await step('drain-new', 'ci');
    expect(state.pending).toBeNull(); expect(state.receipts).toHaveLength(5); expect(state.phase).not.toBe('completed');
    expect(JSON.stringify(saved)).not.toContain('fixture-private-credential'); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('retains unresolved dispatch after proof failure and blocks drain', async () => {
    const h = harness(); obtainGitHubCredentialProof.mockImplementation(async ({ intent, journal }) => {
      await journal({ phase: 'dispatch-requested', ticket: ticket(h.runJournal.scope, intent) }); throw new CoordinationError('GITHUB_DISPATCH_UNCERTAIN');
    });
    await expect(h.adapter.reconcile(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_DISPATCH_UNCERTAIN' });
    expect(h.history.value.pendingRequestIds).toHaveLength(1); h.intent.operation = 'drain-new'; h.intent.targetId = 'ci';
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_DISPATCH_UNCERTAIN' });
  });
});
