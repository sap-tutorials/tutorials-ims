import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { obtainGitHubCredentialProof, verifyStableGitHubDrain } from '../../scripts/lib/credential-github-dispatch.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const FILE = '.github/workflows/proof.yml', REPO = 'fixture-org/fixture-repo', SHA = 'a'.repeat(40);
function harness() {
  const h = { runId: randomUUID(), intent: { id: randomUUID(), challenge: randomUUID(), operation: 'destination-new', targetId: 'github' },
    context: { manifestIdentity: 'b'.repeat(64), expectedReference: randomUUID() },
    github: { repository: REPO, repositoryId: '101', ownerId: '202', workflowRef: `${REPO}/${FILE}@refs/heads/DEV`, workflowSha: SHA, sha: SHA, ref: 'refs/heads/DEV' },
    sources: { workflow: FILE, ref: 'refs/heads/DEV', sha: SHA }, journal: vi.fn(async () => {}), assertLease: vi.fn(async () => true),
    now: () => new Date('2026-11-30T11:00:00.000Z') };
  h.ticket = { requestId: randomUUID(), expiresAt: '2026-11-30T11:02:00.000Z' };
  h.receipt = { runId: h.runId, manifestIdentity: h.context.manifestIdentity, intentId: h.intent.id, challenge: h.intent.challenge,
    reference: h.context.expectedReference, targetId: h.intent.targetId, operation: h.intent.operation, proofReference: randomUUID(), verified: true };
  h.run = { id: 303, run_attempt: 1, repository: { full_name: REPO, id: 101, owner: { id: 202 } }, path: FILE, head_sha: SHA,
    head_branch: 'DEV', event: 'workflow_dispatch', display_title: `Credential coordination proof ${h.ticket.requestId}`, status: 'queued', conclusion: null };
  h.receiver = { issue: vi.fn(async () => h.ticket), bindRun: vi.fn(async () => {}), wait: vi.fn(async () => h.receipt) };
  h.client = { scope: { repository: REPO, repositoryId: '101', ownerId: '202' }, verifySources: vi.fn(async () => {}),
    dispatch: vi.fn(async () => ({ runId: '303', runAttempt: '1' })), run: vi.fn(async () => ({ ...h.run })) };
  h.waitForRun = vi.fn(async () => { h.run.status = 'completed'; h.run.conclusion = 'success'; });
  return h;
}
describe('GitHub proof dispatch bridge', () => {
  it('journals before dispatch, binds the returned run, and requires proof plus an authoritative successful run', async () => {
    const h = harness(); expect(await obtainGitHubCredentialProof(h)).toEqual(h.receipt);
    expect(h.journal.mock.calls.map(([record]) => record.phase)).toEqual(['dispatch-requested', 'dispatch-bound', 'proof-verified']);
    expect(h.journal.mock.invocationCallOrder[0]).toBeLessThan(h.client.dispatch.mock.invocationCallOrder[0]);
    expect(h.client.dispatch).toHaveBeenCalledWith(FILE, 'refs/heads/DEV', h.ticket);
    expect(h.receiver.bindRun).toHaveBeenCalledWith(h.ticket.requestId, '303', '1'); expect(h.client.run).toHaveBeenCalledTimes(2);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([{ run_attempt: 2 }, { path: '.github/workflows/other.yml' }, { head_sha: 'c'.repeat(40) }, { head_branch: 'main' },
    { event: 'push' }, { display_title: 'unrelated' }, { repository: { full_name: REPO, id: 999, owner: { id: 202 } } }])('rejects an unrelated dispatch run %j', async change => {
    const h = harness(); Object.assign(h.run, change);
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_FAILED' }); expect(h.receiver.bindRun).not.toHaveBeenCalled();
  });
  it('does not dispatch if pre-dispatch journal fails', async () => {
    const h = harness(); h.journal.mockRejectedValue(new Error('fixture-private'));
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_FAILED' }); expect(h.client.dispatch).not.toHaveBeenCalled();
  });
  it('does not retry an uncertain dispatch', async () => {
    const h = harness(); h.client.dispatch.mockRejectedValue(new Error('fixture-private'));
    await expect(obtainGitHubCredentialProof(h)).rejects.toThrow(); expect(h.client.dispatch).toHaveBeenCalledTimes(1); expect(h.receiver.bindRun).not.toHaveBeenCalled();
  });
  it('does not trust a monitor success when the final API run failed', async () => {
    const h = harness(); h.waitForRun.mockImplementation(async () => { h.run.status = 'completed'; h.run.conclusion = 'failure'; return { status: 'completed', conclusion: 'success' }; });
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_FAILED' });
    expect(h.journal.mock.calls.some(([record]) => record.phase === 'proof-verified')).toBe(false);
  });
  it('blocks mismatched receipt challenges', async () => {
    const h = harness(); h.receipt.challenge = randomUUID(); await expect(obtainGitHubCredentialProof(h)).rejects.toThrow();
  });
  it('keeps expired/mismatched proof rejection handled while monitoring', async () => {
    const h = harness(); h.receiver.wait.mockRejectedValue(new Error('proof expired'));
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_FAILED' });
  });
  it('blocks mismatched source/client pins before dispatch', async () => {
    const h = harness(); h.sources.sha = 'd'.repeat(40);
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_SOURCE_DRIFT' }); expect(h.client.dispatch).not.toHaveBeenCalled();
  });
  it('rechecks lease before dispatch after journaling', async () => {
    const h = harness(); h.journal.mockImplementation(async () => h.assertLease.mockResolvedValue(false));
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' }); expect(h.client.dispatch).not.toHaveBeenCalled();
  });
  it('bounds a hung monitor by ticket expiry and aborts only the local wait', async () => {
    vi.useFakeTimers(); const h = harness(); h.waitForRun.mockImplementation(() => new Promise(() => {}));
    const pending = obtainGitHubCredentialProof(h), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
    await vi.advanceTimersByTimeAsync(120001); await rejected;
    expect(h.waitForRun.mock.calls[0][1].signal.aborted).toBe(true);
    expect(h.client.dispatch).toHaveBeenCalledTimes(1); expect(h.journal.mock.calls.some(([record]) => record.phase === 'proof-verified')).toBe(false);
  });
  it('does not bind or re-dispatch a run returned after the deadline', async () => {
    vi.useFakeTimers(); const h = harness(); let release;
    h.client.dispatch.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = obtainGitHubCredentialProof(h), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
    await vi.advanceTimersByTimeAsync(120001); await rejected;
    release({ runId: '303', runAttempt: '1' }); await vi.advanceTimersByTimeAsync(0);
    expect(h.receiver.bindRun).not.toHaveBeenCalled(); expect(h.client.dispatch).toHaveBeenCalledTimes(1);
    expect(h.journal.mock.calls.map(([record]) => record.phase)).toEqual(['dispatch-requested']);
  });
  it('bounds missing proof callbacks even when the API workflow completed successfully', async () => {
    vi.useFakeTimers(); const h = harness(); h.receiver.wait.mockImplementation(() => new Promise(() => {}));
    const pending = obtainGitHubCredentialProof(h), rejected = expect(pending).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
    await vi.advanceTimersByTimeAsync(120001); await rejected;
    expect(h.journal.mock.calls.some(([record]) => record.phase === 'proof-verified')).toBe(false);
  });
  it('rejects expired or overlong ticket lifetimes before dispatch', async () => {
    const h = harness(); h.ticket.expiresAt = '2026-11-30T11:00:00.000Z';
    await expect(obtainGitHubCredentialProof(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' }); expect(h.client.dispatch).not.toHaveBeenCalled();
    h.ticket.expiresAt = '2026-11-30T11:06:00.000Z'; await expect(obtainGitHubCredentialProof(h)).rejects.toThrow(); expect(h.client.dispatch).not.toHaveBeenCalled();
  });
});
function drain() {
  return { client: { listRuns: vi.fn(async () => []), run: vi.fn(async id => ({ id, path: FILE, status: 'completed' })) },
    workflows: [FILE], assertLease: vi.fn(async () => true), assertAdmissionClosed: vi.fn(async () => true), saveTracked: vi.fn(async () => {}),
    now: () => new Date('2026-11-30T11:00:00.000Z') };
}
describe('stable GitHub consumer drain', () => {
  it('checks all active statuses twice under closed admission without a recent-run cutoff', async () => {
    const h = drain(); expect(await verifyStableGitHubDrain(h)).toMatchObject({ verified: true, trackedRunIds: [] });
    expect(h.client.listRuns).toHaveBeenCalledTimes(10);
    expect(new Set(h.client.listRuns.mock.calls.map(([, status]) => status))).toEqual(new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']));
  });
  it.each(['queued', 'in_progress', 'waiting', 'pending', 'requested'])('tracks and blocks %s jobs regardless of age', async status => {
    const h = drain(); h.client.listRuns.mockImplementation(async (_, requested) => requested === status ? [{ id: 303, path: FILE, status }] : []);
    await expect(verifyStableGitHubDrain(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' }); expect(h.saveTracked).toHaveBeenCalledWith(['303']);
  });
  it('detects a job appearing in the second empty check', async () => {
    const h = drain(); let count = 0;
    h.client.listRuns.mockImplementation(async (_, status) => ++count === 6 ? [{ id: 303, path: FILE, status }] : []);
    await expect(verifyStableGitHubDrain(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
  });
  it('rechecks durable tracked run IDs even if list endpoints omit them', async () => {
    const h = drain(); h.priorTracked = ['303']; h.client.run.mockResolvedValue({ id: 303, path: FILE, status: 'in_progress' });
    await expect(verifyStableGitHubDrain(h)).rejects.toMatchObject({ code: 'GITHUB_PROOF_PENDING' });
  });
  it('blocks missing admission ownership and admission reopening', async () => {
    const h = drain(); h.assertAdmissionClosed = undefined; await expect(verifyStableGitHubDrain(h)).rejects.toThrow();
    const reopened = drain(); reopened.assertAdmissionClosed.mockResolvedValueOnce(true).mockResolvedValue(false);
    await expect(verifyStableGitHubDrain(reopened)).rejects.toMatchObject({ code: 'GITHUB_LEASE_REQUIRED' });
  });
  it('fails closed on list, tracking journal or unknown-status failures', async () => {
    const h = drain(); h.saveTracked.mockRejectedValue(new Error('fixture-private'));
    await expect(verifyStableGitHubDrain(h)).rejects.toMatchObject({ code: 'GITHUB_DRAIN_UNKNOWN' });
    const unknown = drain(); unknown.client.listRuns.mockResolvedValue([{ id: 303, path: FILE, status: 'unknown' }]);
    await expect(verifyStableGitHubDrain(unknown)).rejects.toMatchObject({ code: 'GITHUB_DRAIN_UNKNOWN' });
  });
});
