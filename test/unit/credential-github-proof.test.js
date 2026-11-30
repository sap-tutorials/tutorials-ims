import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createGitHubOIDCVerifier, createGitHubProofReceiver, buildGitHubCredentialProof, sendGitHubCredentialProof } from '../../scripts/lib/credential-github-proof.mjs';
import { obtainGitHubCredentialProof } from '../../scripts/lib/credential-github-dispatch.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';
import { createGitHubRunJournal } from '../../scripts/lib/credential-github-run-journal.mjs';
import { createGitHubConsumerAdapter } from '../../scripts/lib/credential-github-consumer.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled in proof tests'); }) }));
const RUN = '11111111-1111-4111-8111-111111111111', REF = '22222222-2222-4222-8222-222222222222';
const SECRET = 'fixture-private-credential-only', BASE = 'https://fixture-runner.example.test';
const START = Date.parse('2026-11-30T11:00:00.000Z');
let pair, otherPair, resolver, receivers;
beforeAll(async () => {
  pair = await generateKeyPair('RS256'); otherPair = await generateKeyPair('RS256');
  resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'fixture-key', alg: 'RS256', use: 'sig' }] });
});
beforeEach(() => {
  receivers = []; vi.stubEnv('DEBUG', ''); vi.stubEnv('NODE_DEBUG', ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled in proof tests'));
});
afterEach(() => { receivers.forEach(receiver => receiver.close()); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function harness(options = {}) {
  const manifest = {
    version: 1, id: 'fixture-proof', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-org/fixture-repo/.github/workflows/proof.yml', destinations: ['github'], instances: ['fixture-job'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' },
  };
  const h = { manifest, clock: START, github: { repository: 'fixture-org/fixture-repo', repositoryId: '101', ownerId: '202',
    workflowRef: 'fixture-org/fixture-repo/.github/workflows/proof.yml@refs/heads/DEV', workflowSha: 'a'.repeat(40), sha: 'b'.repeat(40), ref: 'refs/heads/DEV',
    subject: 'repo:fixture-org/fixture-repo:ref:refs/heads/DEV', runId: '303', runAttempt: '1', runnerEnvironment: 'github-hosted', environment: null, jobWorkflowRef: null, jobWorkflowSha: null } };
  h.now = () => new Date(h.clock); h.authorize = vi.fn(async () => true);
  h.verifier = createGitHubOIDCVerifier({ keyResolver: resolver, now: h.now });
  h.receiver = createGitHubProofReceiver({ receiverOrigin: BASE, authorize: h.authorize, verifier: h.verifier, now: h.now, ...options }); receivers.push(h.receiver);
  h.issue = extra => h.receiver.issue({ manifest, runId: RUN, intent: { id: randomUUID(), challenge: randomUUID(), operation: 'destination-new', targetId: 'github' },
    reference: REF, github: h.github, secret: SECRET, requireAuthentication: true, ...extra });
  h.body = (ticket, extra = {}) => buildGitHubCredentialProof({ ticket, secret: SECRET, probe: async () => true, now: h.now, ...extra });
  h.token = async (ticket, changes = {}, key = pair.privateKey, header = {}) => {
    const claims = { repository: h.github.repository, repository_id: h.github.repositoryId, repository_owner_id: h.github.ownerId,
      workflow_ref: h.github.workflowRef, workflow_sha: h.github.workflowSha, sha: h.github.sha, ref: h.github.ref,
      run_id: h.github.runId ?? '303', run_attempt: h.github.runAttempt ?? '1', runner_environment: h.github.runnerEnvironment,
      event_name: 'workflow_dispatch', ref_type: 'branch', iss: 'https://token.actions.githubusercontent.com', aud: ticket.audience,
      sub: h.github.subject, iat: Math.floor(h.clock / 1000), nbf: Math.floor(h.clock / 1000) - 5, exp: Math.floor(h.clock / 1000) + 240, jti: randomUUID(), ...changes };
    for (const [name, value] of [['environment', h.github.environment], ['job_workflow_ref', h.github.jobWorkflowRef], ['job_workflow_sha', h.github.jobWorkflowSha]]) if (value !== null) claims[name] = value;
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture-key', ...header }).sign(key);
  };
  return h;
}

describe('ephemeral GitHub credential proof receiver', () => {
  it('connects a signed actual-workflow consumer proof and shared run history to a core drain receipt', async () => {
    const h = harness(); h.github.workflowSha = h.github.sha;
    const scope = { runId: RUN, manifestIdentity: manifestIdentity(h.manifest), repositoryId: '101', ownerId: '202', workflows: ['.github/workflows/proof.yml'] };
    let stored = { version: 1, scope, pendingRequestIds: [], bindings: [], trackedRunIds: [] }, ticket, completed = false;
    const journal = createGitHubRunJournal({ scope, assertLease: async () => true, journal: async () => {}, storage: {
      read: async () => structuredClone(stored), update: async (scope, transform) => { stored = transform(stored); return structuredClone(stored); } } });
    const client = { scope: { repository: h.github.repository, repositoryId: '101', ownerId: '202' }, verifySources: async () => {},
      secretMetadata: async () => ({ name: 'CONTENT_API_KEY', updatedAt: '2026-11-30T10:00:00Z' }), listRuns: async () => [],
      dispatch: async (workflow, ref, value) => { ticket = value; return { runId: '303', runAttempt: '1' }; },
      run: async () => ({ id: 303, run_attempt: 1, repository: { full_name: h.github.repository, id: 101, owner: { id: 202 } },
        path: '.github/workflows/proof.yml', head_sha: h.github.sha, head_branch: 'DEV', event: 'workflow_dispatch',
        display_title: `Credential coordination proof ${ticket.requestId}`, status: completed ? 'completed' : 'queued', conclusion: completed ? 'success' : null }) };
    const adapter = createGitHubConsumerAdapter({ manifest: h.manifest, runId: RUN, references: { old: randomUUID(), replacement: REF }, consumerId: 'ci',
      client, receiver: h.receiver, github: h.github, sources: { workflow: '.github/workflows/proof.yml', ref: h.github.ref, sha: h.github.sha, files: { '.github/workflows/proof.yml': 'c'.repeat(40) } },
      runJournal: journal, readMaterial: async () => SECRET, assertLease: async () => true, assertExclusiveWriter: async () => true, assertAdmissionClosed: async () => true,
      now: h.now, waitForRun: async () => { await h.receiver.submit(ticket.requestId, await h.token(ticket), await h.body(ticket)); completed = true; } });
    const context = { runId: RUN, manifestIdentity: scope.manifestIdentity, expectedReference: REF, retiredAt: null };
    const intent = { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'ci/fixture-job' };
    expect(await adapter.reconcile(intent, context)).toMatchObject({ state: 'applied', receipt: { targetId: 'ci/fixture-job', reference: REF } });
    expect(stored.pendingRequestIds).toEqual([]); expect(stored.trackedRunIds).toEqual(['303']);
    expect(await adapter.execute({ ...intent, operation: 'drain-new', targetId: 'ci' }, context)).toMatchObject({ operation: 'drain-new', targetId: 'ci', reference: REF, verified: true });
    expect(JSON.stringify(stored)).not.toContain(SECRET); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('connects a dispatched API run to a real local signed OIDC callback and core receipt', async () => {
    const h = harness(); h.github.workflowSha = h.github.sha;
    const intent = { id: randomUUID(), challenge: randomUUID(), operation: 'destination-new', targetId: 'github' };
    let ticket, completed = false;
    const client = { scope: { repository: h.github.repository, repositoryId: '101', ownerId: '202' }, verifySources: vi.fn(async () => {}),
      dispatch: vi.fn(async (workflow, ref, value) => { ticket = value; expect(workflow).toBe('.github/workflows/proof.yml'); return { runId: '303', runAttempt: '1' }; }),
      run: vi.fn(async () => ({ id: 303, run_attempt: 1, repository: { full_name: h.github.repository, id: 101, owner: { id: 202 } },
        path: '.github/workflows/proof.yml', head_sha: h.github.sha, head_branch: 'DEV', event: 'workflow_dispatch',
        display_title: `Credential coordination proof ${ticket.requestId}`, status: completed ? 'completed' : 'queued', conclusion: completed ? 'success' : null })) };
    const journal = vi.fn(async () => {});
    const receipt = await obtainGitHubCredentialProof({ receiver: h.receiver, client, manifest: h.manifest, runId: RUN, intent,
      context: { manifestIdentity: manifestIdentity(h.manifest), expectedReference: REF },
      github: h.github, sources: { workflow: '.github/workflows/proof.yml', ref: h.github.ref, sha: h.github.sha }, material: SECRET,
      journal, assertLease: async () => true, now: h.now, waitForRun: async () => {
        await h.receiver.submit(ticket.requestId, await h.token(ticket), await h.body(ticket)); completed = true;
      } });
    expect(receipt).toMatchObject({ runId: RUN, intentId: intent.id, challenge: intent.challenge, verified: true });
    expect(JSON.stringify(journal.mock.calls)).not.toContain(SECRET); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('accepts signed/pinned OIDC plus an in-memory comparison and returns only core metadata', async () => {
    const h = harness(), ticket = await h.issue(), body = await h.body(ticket), token = await h.token(ticket);
    const waiting = h.receiver.wait(ticket.requestId);
    expect(await h.receiver.submit(ticket.requestId, token, body)).toEqual({ accepted: true, requestId: ticket.requestId });
    const receipt = await waiting;
    expect(receipt).toMatchObject({ runId: RUN, manifestIdentity: ticket.manifestIdentity, intentId: ticket.intentId, challenge: ticket.challenge, reference: REF, verified: true });
    expect(JSON.stringify(ticket)).not.toContain(SECRET); expect(JSON.stringify(receipt)).not.toContain(SECRET);
    expect(JSON.stringify(receipt)).not.toContain(body.comparison); expect(JSON.stringify(receipt)).not.toContain(token);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([
    { repository: 'fork-org/fixture-repo' }, { repository_id: '999' }, { repository_owner_id: '999' },
    { workflow_ref: 'fixture-org/fixture-repo/.github/workflows/other.yml@refs/heads/DEV' },
    { workflow_sha: 'c'.repeat(40) }, { sha: 'c'.repeat(40) }, { ref: 'refs/heads/main' },
    { run_id: '404' }, { run_attempt: '2' }, { runner_environment: 'self-hosted' }, { event_name: 'pull_request' },
    { head_ref: 'fork-branch' }, { iss: 'https://untrusted.example.test' }, { aud: 'https://untrusted.example.test' },
    { sub: 'repo:other/repo:ref:refs/heads/DEV' }, { exp: Math.floor(START / 1000) - 1 },
    { iat: Math.floor(START / 1000) + 30 }, { environment: 'production' },
    { job_workflow_ref: 'other/other/.github/workflows/other.yml@main', job_workflow_sha: 'c'.repeat(40) },
  ])('rejects mismatched/expired/fork identity claims without consuming a valid request', async claims => {
    const h = harness(), ticket = await h.issue(), body = await h.body(ticket);
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket, claims), body)).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
    await h.receiver.submit(ticket.requestId, await h.token(ticket), body);
  });
  it('rejects forged signatures and attacker-supplied signing-key URLs', async () => {
    const h = harness(), ticket = await h.issue(), body = await h.body(ticket);
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket, {}, otherPair.privateKey), body)).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket, {}, pair.privateKey, { jku: 'https://untrusted.example.test/keys' }), body)).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
  });
  it('rechecks token expiry after an asynchronous signing-key lookup', async () => {
    const h = harness(), ticket = await h.issue(), token = await h.token(ticket);
    const verifier = createGitHubOIDCVerifier({ now: h.now, keyResolver: async (...args) => { h.clock += 241000; return resolver(...args); } });
    await expect(verifier(token, ticket.audience, h.github)).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
  });
  it('requires a true verifier result, not a decoder that returns false', async () => {
    const h = harness({ verifier: async () => false }), ticket = await h.issue();
    await expect(h.receiver.submit(ticket.requestId, 'fixture-token-not-for-network', await h.body(ticket))).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
  });
  it('consumes mismatched comparison/failed authentication, and rejects replay of a successful challenge', async () => {
    const h = harness(), first = await h.issue();
    await expect(h.receiver.submit(first.requestId, await h.token(first), await h.body(first, { secret: 'fixture-wrong-material' }))).rejects.toMatchObject({ code: 'PROOF_MISMATCH' });
    const second = await h.issue();
    await expect(h.receiver.submit(second.requestId, await h.token(second), await h.body(second, { probe: async () => false }))).rejects.toMatchObject({ code: 'PROOF_MISMATCH' });
    const third = await h.issue(), token = await h.token(third), body = await h.body(third);
    await h.receiver.submit(third.requestId, token, body);
    await expect(h.receiver.submit(third.requestId, token, body)).rejects.toMatchObject({ code: 'PROOF_REPLAY' });
  });
  it('binds the reported authentication result into the transient comparison rather than trusting a flipped flag', async () => {
    const h = harness(), ticket = await h.issue(), body = await h.body(ticket, { probe: async () => false });
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket), { ...body, authenticated: true })).rejects.toMatchObject({ code: 'PROOF_MISMATCH' });
  });
  it('allows only one of simultaneous authorized submissions to consume a nonce', async () => {
    const h = harness(), ticket = await h.issue(), token = await h.token(ticket), body = await h.body(ticket);
    const result = await Promise.allSettled([h.receiver.submit(ticket.requestId, token, body), h.receiver.submit(ticket.requestId, token, body)]);
    expect(result.filter(x => x.status === 'fulfilled')).toHaveLength(1); expect(result.filter(x => x.status === 'rejected')).toHaveLength(1);
  });
  it('binds an allocated request to one authenticated dispatched run before accepting the job', async () => {
    const h = harness(); h.github.runId = null; h.github.runAttempt = null;
    const ticket = await h.issue(), body = await h.body(ticket);
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket), body)).rejects.toMatchObject({ code: 'PROOF_UNBOUND_RUN' });
    await h.receiver.bindRun(ticket.requestId, '303', '1');
    expect(h.authorize.mock.calls.find(call => call[2] === 'bind-run')[1]).toMatchObject({ runId: '303', runAttempt: '1' });
    await expect(h.receiver.bindRun(ticket.requestId, '404', '1')).rejects.toMatchObject({ code: 'PROOF_UNBOUND_RUN' });
    await h.receiver.submit(ticket.requestId, await h.token(ticket), body);
  });
  it('supports exact immutable subject/environment/reusable pins without permissive fallback', async () => {
    const h = harness(); h.github.subject = 'repo:fixture-org@202/fixture-repo@101:environment:fixture-dev'; h.github.environment = 'fixture-dev';
    h.github.jobWorkflowRef = 'fixture-org/shared/.github/workflows/proof.yml@refs/heads/DEV'; h.github.jobWorkflowSha = 'd'.repeat(40);
    const ticket = await h.issue(); await h.receiver.submit(ticket.requestId, await h.token(ticket), await h.body(ticket));
  });
  it('does not turn a dedicated store verifier into an unrelated workflow consumer proof', async () => {
    const h = harness();
    await expect(h.issue({ intent: { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'ci/fixture-job' }, requireAuthentication: false })).rejects.toMatchObject({ code: 'PROOF_INVALID' });
    h.manifest.consumers[0].resource = 'fixture-org/fixture-repo/.github/workflows/other.yml';
    await expect(h.issue({ intent: { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'ci/fixture-job' } })).rejects.toMatchObject({ code: 'PROOF_INVALID' });
  });
  it('expires pending requests and invalidates them on receiver close/restart', async () => {
    const h = harness({ ttlSeconds: 1 }), ticket = await h.issue();
    h.clock += 1001; expect(() => h.receiver.wait(ticket.requestId)).toThrow();
    h.clock = START; const next = await h.issue(); h.receiver.close();
    expect(() => h.receiver.wait(next.requestId)).toThrow();
    const fresh = harness(); expect(() => fresh.receiver.wait(next.requestId)).toThrow();
  });
  it('enforces capacity after asynchronous admission and honors revoked ownership', async () => {
    const h = harness({ capacity: 1 }); const result = await Promise.allSettled([h.issue(), h.issue()]);
    expect(result.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    const ticket = result.find(x => x.status === 'fulfilled').value;
    h.authorize.mockResolvedValueOnce(false);
    await expect(h.receiver.submit(ticket.requestId, await h.token(ticket), await h.body(ticket))).rejects.toMatchObject({ code: 'PROOF_UNAUTHORIZED' });
  });
  it('does not expose raw tokens, values, input fields or errors in HTTP failures', async () => {
    const h = harness(), ticket = await h.issue(), token = await h.token(ticket), body = await h.body(ticket);
    const request = new Request(ticket.audience, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...body, value: SECRET }) });
    const response = await h.receiver.handle(request), text = await response.text();
    expect(response.status).toBe(409); expect(text).not.toContain(SECRET); expect(text).not.toContain(token); expect(text).not.toContain(body.comparison);
    const oversized = new Request(ticket.audience, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: 'x'.repeat(9000) });
    expect((await h.receiver.handle(oversized)).status).toBe(409);
  });
});

describe('private ephemeral proof sender', () => {
  it('uses a pinned HTTPS origin, private Bearer/header/body and no artifact or management-credential interface', async () => {
    const h = harness(), ticket = await h.issue(), getToken = vi.fn(async audience => { expect(audience).toBe(ticket.audience); return h.token(ticket); });
    const transport = vi.fn(async (url, init) => { expect(init.redirect).toBe('manual'); expect(init.body).not.toContain(SECRET); return h.receiver.handle(new Request(url, init)); });
    const sent = await sendGitHubCredentialProof({ ticket, secret: SECRET, probe: async () => true, receiverOrigin: BASE, getToken, fetcher: transport, now: h.now });
    expect(sent).toEqual({ sent: true, requestId: ticket.requestId }); expect((await h.receiver.wait(ticket.requestId)).verified).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('rejects an unapproved origin before obtaining a token or probing a credential', async () => {
    const h = harness(), ticket = await h.issue(), getToken = vi.fn(), probe = vi.fn();
    await expect(sendGitHubCredentialProof({ ticket, secret: SECRET, receiverOrigin: 'https://untrusted.example.test', getToken, probe, now: h.now })).rejects.toThrow();
    expect(getToken).not.toHaveBeenCalled(); expect(probe).not.toHaveBeenCalled();
  });
  it('sanitizes probe/transport errors and refuses debug or disabled TLS', async () => {
    const h = harness(), ticket = await h.issue();
    try { await h.body(ticket, { probe: async () => { throw new Error(SECRET); } }); } catch (error) { expect(JSON.stringify(error)).not.toContain(SECRET); }
    vi.stubEnv('NODE_DEBUG', 'http'); await expect(h.body(ticket)).rejects.toThrow();
    vi.stubEnv('NODE_DEBUG', ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0'); await expect(h.body(ticket)).rejects.toThrow();
  });
});
