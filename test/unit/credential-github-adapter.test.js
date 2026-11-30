import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createGitHubRepositorySecretAdapter } from '../../scripts/lib/credential-github-adapter.mjs';
import { obtainGitHubCredentialProof } from '../../scripts/lib/credential-github-dispatch.mjs';
import { CoordinationError, createCoordinatedRun, executeCoordinatedStep } from '../../scripts/lib/credential-coordinator.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';

vi.mock('../../scripts/lib/credential-github-dispatch.mjs', () => ({ obtainGitHubCredentialProof: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const REPO = 'fixture-org/fixture-repo', FILE = '.github/workflows/proof.yml', SHA = 'a'.repeat(40);
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });
function harness() {
  const manifest = { version: 1, id: 'fixture-github', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: REPO, alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: `${REPO}/${FILE}`, destinations: ['github'], instances: ['fixture-job'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' } };
  const h = { manifest, runId: randomUUID(), references: { old: randomUUID(), replacement: randomUUID() }, targetId: 'github',
    github: { repository: REPO, repositoryId: '101', ownerId: '202', workflowRef: `${REPO}/${FILE}@refs/heads/DEV`, sha: SHA, workflowSha: SHA },
    sources: { workflow: FILE, ref: 'refs/heads/DEV', sha: SHA, files: { [FILE]: SHA } }, journal: vi.fn(async () => {}), assertLease: vi.fn(async () => true),
    assertExclusiveWriter: vi.fn(async () => true), assertAdmissionClosed: vi.fn(async () => true), waitForRun: vi.fn(),
    receiver: { issue: vi.fn(), bindRun: vi.fn(), wait: vi.fn() }, value: 'fixture-old', updatedAt: '2026-11-30T11:00:00Z',
    clock: new Date('2026-11-30T11:01:01.000Z') };
  h.now = () => h.clock;
  h.intent = { id: randomUUID(), challenge: randomUUID(), operation: 'destination-new', targetId: 'github' };
  h.context = { runId: h.runId, manifestIdentity: manifestIdentity(manifest), expectedReference: h.references.replacement, retiredAt: null, mayHaveExecuted: false };
  h.runJournal = { scope: { runId: h.runId, manifestIdentity: h.context.manifestIdentity, repositoryId: '101', ownerId: '202', workflows: [FILE] }, record: vi.fn(async () => {}) };
  h.readMaterial = vi.fn(async ref => ref === h.references.old ? 'fixture-old' : 'fixture-new');
  h.client = { scope: { repository: REPO, repositoryId: '101', ownerId: '202' }, verifySources: vi.fn(async () => {}), dispatch: vi.fn(), run: vi.fn(),
    secretMetadata: vi.fn(async () => ({ name: 'CONTENT_API_KEY', updatedAt: h.updatedAt })),
    updateSecret: vi.fn(async (alias, value) => { h.value = value; h.updatedAt = '2026-11-30T11:01:00Z'; }) };
  obtainGitHubCredentialProof.mockImplementation(async ({ material, context, intent }) => {
    if (material !== h.value) throw new CoordinationError('GITHUB_PROOF_FAILED');
    return { runId: h.runId, manifestIdentity: context.manifestIdentity, operation: intent.operation, targetId: intent.targetId,
      intentId: intent.id, challenge: intent.challenge, reference: context.expectedReference, verifiedAt: '2026-11-30T11:01:01.000Z', proofReference: randomUUID(), verified: true };
  });
  h.adapter = createGitHubRepositorySecretAdapter(h); return h;
}
describe('coordinated GitHub repository-secret adapter', () => {
  function core(h) {
    const now = () => new Date('2026-11-30T11:01:01.000Z'), state = createCoordinatedRun(h.manifest, h.runId, h.references, now());
    const observation = { version: 1, observedAt: now().toISOString(), provider: structuredClone(h.manifest.provider),
      destinations: structuredClone(h.manifest.destinations), consumers: structuredClone(h.manifest.consumers), tracking: structuredClone(h.manifest.tracking), gaps: [] };
    for (const [operation, reference] of [['provider-old', h.references.old], ['provider-new', h.references.replacement]]) {
      state.receipts.push({ runId: h.runId, manifestIdentity: state.manifestIdentity, operation, targetId: 'provider', intentId: randomUUID(),
        challenge: randomUUID(), reference, verifiedAt: now().toISOString(), proofReference: randomUUID(), verified: true });
    }
    const saved = [], step = () => executeCoordinatedStep({ state, manifest: h.manifest, observation, operation: 'destination-new', targetId: 'github',
      adapter: h.adapter, save: async value => saved.push(structuredClone(value)), assertOwnership: async () => true, now });
    return { state, saved, step };
  }
  it('integrates with the real core intent/receipt checkpoint without claiming completion', async () => {
    const h = harness(), c = core(h); await c.step();
    expect(c.state.pending).toBeNull(); expect(c.state.receipts).toHaveLength(3);
    expect(c.state.receipts.at(-1)).toMatchObject({ operation: 'destination-new', targetId: 'github', reference: h.references.replacement });
    expect(c.saved.some(state => state.pending?.mayHaveExecuted === true)).toBe(true);
    expect(c.state.phase).not.toBe('completed'); expect(JSON.stringify(c.saved)).not.toContain('fixture-new');
  });
  it('preserves core uncertainty across a lost write reply and reconciles without rewriting', async () => {
    const h = harness(), c = core(h); h.client.updateSecret.mockImplementation(async () => { h.value = 'fixture-new'; throw new Error('fixture-private'); });
    await expect(c.step()).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
    expect(c.state.pending.mayHaveExecuted).toBe(true); expect(c.state.phase).toBe('reconciliation-required');
    await c.step(); expect(c.state.pending).toBeNull(); expect(h.client.updateSecret).toHaveBeenCalledTimes(1);
  });
  it('keeps core pending if an uncertain write still shows the old value', async () => {
    const h = harness(), c = core(h); h.client.updateSecret.mockRejectedValue(new Error('fixture-private'));
    await expect(c.step()).rejects.toThrow(); await expect(c.step()).rejects.toMatchObject({ code: 'COORDINATION_RECONCILIATION_REQUIRED' });
    expect(c.state.pending.mayHaveExecuted).toBe(true); expect(h.client.updateSecret).toHaveBeenCalledTimes(1);
  });
  it('proves the old value before authorizing an initial write', async () => {
    const h = harness(); expect(await h.adapter.reconcile(h.intent, h.context)).toEqual({ state: 'not-applied' });
    expect(h.client.updateSecret).not.toHaveBeenCalled(); expect(obtainGitHubCredentialProof).toHaveBeenCalledTimes(2);
    expect(obtainGitHubCredentialProof.mock.calls.every(([request]) => request.journal === h.runJournal.record)).toBe(true);
  });
  it('requires the same shared run-journal scope as consumer drain', () => {
    const h = harness(); expect(() => createGitHubRepositorySecretAdapter({ ...h, runJournal: undefined })).toThrow();
    h.runJournal.scope.ownerId = '999'; expect(() => createGitHubRepositorySecretAdapter(h)).toThrow();
  });
  it('writes only after durable intent and returns an authenticated replacement receipt', async () => {
    const h = harness(); const receipt = await h.adapter.execute(h.intent, h.context);
    expect(receipt).toMatchObject({ reference: h.references.replacement, intentId: h.intent.id, verified: true });
    expect(h.client.updateSecret).toHaveBeenCalledWith('CONTENT_API_KEY', 'fixture-new', { name: 'CONTENT_API_KEY', updatedAt: '2026-11-30T11:00:00Z' });
    expect(h.journal.mock.invocationCallOrder[0]).toBeLessThan(h.client.updateSecret.mock.invocationCallOrder[0]);
    expect(JSON.stringify(h.journal.mock.calls)).not.toContain('fixture-old'); expect(JSON.stringify(h.journal.mock.calls)).not.toContain('fixture-new');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('reconciles already-applied replacement without another write', async () => {
    const h = harness(); h.value = 'fixture-new'; h.context.mayHaveExecuted = true;
    expect(await h.adapter.reconcile(h.intent, h.context)).toMatchObject({ state: 'applied', receipt: { reference: h.references.replacement } });
    expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('does not retry or read-only abort an uncertain write even if the old value is proven', async () => {
    const h = harness(); h.context.mayHaveExecuted = true;
    expect(await h.adapter.reconcile(h.intent, h.context)).toEqual({ state: 'unknown' });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_CONFLICT' }); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('keeps an unrelated current value unknown without overwriting it', async () => {
    const h = harness(); h.value = 'fixture-unrelated';
    expect(await h.adapter.reconcile(h.intent, h.context)).toEqual({ state: 'unknown' });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toThrow(); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('blocks metadata drift during proof without treating timestamps as identity', async () => {
    const h = harness(); h.client.secretMetadata.mockResolvedValueOnce({ name: 'CONTENT_API_KEY', updatedAt: 'old' });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_CONFLICT' }); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('does not write if durable intent fails', async () => {
    const h = harness(); h.journal.mockRejectedValue(new Error('fixture-private-material'));
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' }); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('does not return success for an acknowledged but ineffective write', async () => {
    const h = harness(); h.client.updateSecret.mockResolvedValue(undefined);
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_PROOF_FAILED' }); expect(h.value).toBe('fixture-old');
  });
  it('recovers a lost write reply only by proving the replacement, not rewriting', async () => {
    const h = harness(); h.client.updateSecret.mockImplementation(async () => { h.value = 'fixture-new'; throw new Error('fixture-private-material'); });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_UPDATE_UNCERTAIN' });
    h.context.mayHaveExecuted = true;
    expect(await h.adapter.reconcile(h.intent, h.context)).toMatchObject({ state: 'applied' }); expect(h.client.updateSecret).toHaveBeenCalledTimes(1);
  });
  it('restores the old credential with its own authenticated receipt before retirement', async () => {
    const h = harness(); h.value = 'fixture-new'; h.intent.operation = 'destination-old'; h.context.expectedReference = h.references.old;
    expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ operation: 'destination-old', reference: h.references.old }); expect(h.value).toBe('fixture-old');
  });
  it('never restores retired material and never writes in post-retirement verification', async () => {
    const h = harness(); h.context.retiredAt = '2026-11-30T11:00:00.000Z'; h.intent.operation = 'destination-old'; h.context.expectedReference = h.references.old;
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
    h.intent.operation = 'destination-post-retire'; h.context.expectedReference = h.references.replacement;
    expect(await h.adapter.reconcile(h.intent, h.context)).toEqual({ state: 'unknown' }); expect(h.client.updateSecret).not.toHaveBeenCalled();
    expect(h.readMaterial).not.toHaveBeenCalledWith(h.references.old);
  });
  it.each(['assertLease', 'assertExclusiveWriter', 'assertAdmissionClosed'])('requires %s for every operation', async guard => {
    const h = harness(); h[guard].mockResolvedValue(false);
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' }); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('rejects scope drift and unsupported org/environment targets', async () => {
    const h = harness(); h.client.scope.repositoryId = '999'; await expect(h.adapter.execute(h.intent, h.context)).rejects.toThrow();
    h.manifest.destinations[0].type = 'github-environment-secret'; expect(() => createGitHubRepositorySecretAdapter(h)).toThrow();
  });
  it('retains dispatch uncertainty instead of trying an alternate proof', async () => {
    const h = harness(); obtainGitHubCredentialProof.mockRejectedValue(new CoordinationError('GITHUB_DISPATCH_UNCERTAIN'));
    await expect(h.adapter.reconcile(h.intent, h.context)).rejects.toMatchObject({ code: 'GITHUB_DISPATCH_UNCERTAIN' });
    expect(obtainGitHubCredentialProof).toHaveBeenCalledTimes(1); expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
  it('rejects expired approval before proof/write and rechecks after source inspection', async () => {
    const h = harness(); h.clock = new Date('2026-12-01T11:00:00.000Z');
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(obtainGitHubCredentialProof).not.toHaveBeenCalled(); expect(h.client.updateSecret).not.toHaveBeenCalled();
    h.clock = new Date('2026-11-30T11:01:01.000Z'); h.client.verifySources.mockImplementation(async () => { h.clock = new Date('2026-12-01T11:00:00.000Z'); });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'COORDINATION_SCOPE_NOT_CURRENT' });
    expect(h.client.updateSecret).not.toHaveBeenCalled();
  });
});
