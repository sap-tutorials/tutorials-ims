import { describe, it, expect, vi } from 'vitest';
import {
  createAiAuthorState, validateAiAuthorState, runAiAuthor, replacementName, MINIMUM_OVERLAP_MS, LEASE_NAME, EXECUTOR_NAME,
} from '../../scripts/lib/credential-rotation-ai-author.mjs';
import { RotationError, parseArgs } from '../../scripts/credential-rotation.mjs';
import { generateCiProof, credentialFingerprint, CI_REPO, PROOF_WORKFLOW } from '../../scripts/credential-rotation-ci-proof.mjs';
import { CI_CONSUMERS, validateConsumerSources, validateProof, runGh, createGithubClient } from '../../scripts/lib/credential-rotation-github.mjs';
import { readFileSync } from 'node:fs';

const RUN = '11111111-1111-4111-8111-111111111111';
const SERVICE = '22222222-2222-4222-8222-222222222222';
const SPACE = '33333333-3333-4333-8333-333333333333';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const APP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const HANA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const LEASE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const EXECUTOR = '99999999-9999-4999-8999-999999999999';
const consumerDeletes = h => h.client.deleteKey.mock.calls.map(([k]) => k.guid).filter(id => id !== EXECUTOR);
const SHA = 'a'.repeat(40);
const CHALLENGE = 'b'.repeat(64);
const snapshot = Object.fromEntries([...CI_CONSUMERS, PROOF_WORKFLOW].map(path => [path, SHA]));
const context = { service: { guid: SERVICE }, space: { guid: SPACE } };
const raw = secret => ({
  'credential-type': 'binding-secret', clientid: 'test-only-client', clientsecret: secret,
  url: 'https://tutorial-system.authentication.eu10.hana.ondemand.com',
  serviceurls: { AI_API_URL: 'https://api.ai.prod.eu-central-1.aws.ml.hana.ondemand.com' },
});
const oldRaw = raw('test-only-original'), newRaw = raw('test-only-replacement'), otherRaw = raw('test-only-other');
const key = (guid, name, type = 'key', labels = {}) => ({ guid, name, type, metadata: { labels },
  last_operation: { state: 'succeeded' }, relationships: { service_instance: { data: { guid: SERVICE } } } });

function harness() {
  const resources = [key(OLD, 'tutorials-aicore-key'), key(OTHER, 'tutorials-dev'), key(HANA, 'hana-ai-core'), key(APP, 'app-binding', 'app')];
  const state = createAiAuthorState(context, resources, snapshot, RUN, new Date('2026-11-29T18:00:00.000Z'), true);
  const snapshots = [];
  let current = oldRaw;
  let time = new Date('2026-11-29T18:00:00.000Z');
  const proofs = new Map();
  let run = 10;
  const client = {
    bindings: vi.fn(async () => structuredClone(resources)), quota: vi.fn(async () => []), waitJob: vi.fn(async () => 'COMPLETE'),
    credentials: vi.fn(async k => {
      if ([HANA, LEASE, EXECUTOR].includes(k.guid)) throw new Error('HANA, lease, or executor credential must not be read');
      return k.guid === OLD ? oldRaw : k.guid === NEW ? newRaw : otherRaw;
    }),
    request: vi.fn(async (path, method, body) => {
      if (method === 'POST') {
        if (resources.some(k => k.name === body.name)) throw new RotationError('CF_REQUEST_FAILED', 'Duplicate key');
        resources.push(key(body.name === LEASE_NAME ? LEASE : body.name === EXECUTOR_NAME ? EXECUTOR : NEW, body.name, 'key', body.metadata.labels));
      }
      if (method === 'PATCH') Object.assign(resources.find(k => k.guid === path.split('/').at(-1)).metadata.labels, body.metadata.labels);
      return null;
    }),
    deleteKey: vi.fn(async k => { resources.splice(resources.findIndex(x => x.guid === k.guid), 1); }),
  };
  const github = {
    activeConsumers: vi.fn(async () => []), trackedConsumers: vi.fn(async () => []),
    updateSecret: vi.fn(value => { current = value; }),
    prove: vi.fn(async (ref, saveRef) => {
      ref.dispatched = true; ref.acknowledged = true; ref.dispatchAttempts = 1; ref.runId ??= String(++run); saveRef(ref);
      const proof = { version: 1, repository: CI_REPO, requestId: ref.requestId, challenge: ref.challenge, runId: ref.runId,
        sha: ref.sha, fingerprint: credentialFingerprint(current, ref.challenge), authenticated: true, tokenStatus: 200, apiStatus: 200, failureCode: null };
      proofs.set(ref.runId, proof); return proof;
    }),
    readProof: vi.fn(async ref => proofs.get(ref.runId)),
  };
  const probe = vi.fn(async (c, options = {}) => {
    const id = c.clientsecret === oldRaw.clientsecret ? OLD : c.clientsecret === newRaw.clientsecret ? NEW : OTHER;
    return { authenticated: resources.some(k => k.guid === id), tokenStatus: resources.some(k => k.guid === id) ? 200 : 401, ...(options.rejectionOnly ? {} : { apiStatus: 200 }) };
  });
  const execute = (extra = {}) => runAiAuthor({ client, github, context, trusted: { sha: SHA, snapshot }, state,
    save: value => { validateAiAuthorState(value, RUN); snapshots.push(structuredClone(value)); },
    now: () => time, sleep: async () => {}, probe, ...extra });
  return { state, resources, client, github, probe, snapshots, execute, advance: () => { time = new Date(time.getTime() + MINIMUM_OVERLAP_MS + 1); }, setCurrent: value => { current = value; }, current: () => current };
}

describe('CI identity proof', () => {
  const env = () => ({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: CI_REPO, GITHUB_REF: 'refs/heads/main', GITHUB_SHA: SHA,
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', ROTATION_REQUEST_ID: RUN, ROTATION_CHALLENGE: CHALLENGE,
    AICORE_CREDENTIALS_JSON: JSON.stringify(oldRaw) });
  it('creates a challenge-bound proof without exporting credentials or access tokens', async () => {
    const probe = vi.fn(async () => ({ authenticated: true, tokenStatus: 200, apiStatus: 200 }));
    const mask = vi.fn();
    const result = await generateCiProof(env(), { probe, mask });
    expect(result.fingerprint).toBe(credentialFingerprint(oldRaw, CHALLENGE));
    expect(JSON.stringify(result)).not.toContain(oldRaw.clientsecret);
    expect(mask).toHaveBeenCalledWith(oldRaw.clientsecret);
    expect(credentialFingerprint(oldRaw, 'c'.repeat(64))).not.toBe(result.fingerprint);
  });
  it.each([
    { GITHUB_REF: 'refs/heads/untrusted' }, { GITHUB_REPOSITORY: 'other/repo' },
    { ROTATION_REQUEST_ID: '../../unsafe' }, { ROTATION_CHALLENGE: 'invalid' }, { GITHUB_RUN_ATTEMPT: '2' },
  ])('rejects unsafe workflow context %j before probing', async change => {
    const probe = vi.fn();
    await expect(generateCiProof({ ...env(), ...change }, { probe })).rejects.toThrow(/approved main-branch/);
    expect(probe).not.toHaveBeenCalled();
  });
  it('records failure as identity-only evidence and never calls it a successful auth proof', async () => {
    const result = await generateCiProof(env(), { probe: async () => { throw new RotationError('AI_PROBE_FAILED', 'Body withheld'); } });
    expect(result).toMatchObject({ authenticated: false, failureCode: 'AI_PROBE_FAILED', tokenStatus: null, apiStatus: null });
    const ref = { requestId: RUN, challenge: CHALLENGE, sha: SHA, runId: '123' };
    expect(() => validateProof(result, ref)).toThrow(/did not pass/);
    expect(validateProof(result, ref, { identityOnly: true })).toBe(result);
  });
  it('rejects an artifact from another challenge, run, or revision', async () => {
    const result = await generateCiProof(env(), { probe: async () => ({ authenticated: true, tokenStatus: 200, apiStatus: 200 }) });
    const ref = { requestId: RUN, challenge: CHALLENGE, sha: SHA, runId: '123' };
    for (const changes of [{ challenge: 'd'.repeat(64) }, { runId: '456' }, { sha: 'b'.repeat(40) }]) {
      expect(() => validateProof({ ...result, ...changes }, ref)).toThrow(/mismatched/);
    }
    expect(() => validateProof({ ...result, clientsecret: oldRaw.clientsecret }, ref)).toThrow();
  });
});

describe('GitHub boundary and consumer scope', () => {
  const sources = () => Object.fromEntries([...CI_CONSUMERS, PROOF_WORKFLOW].map(path => [path, `jobs:\n  use:\n    steps:\n      - env:\n          CREDENTIALS: \u0024{{ secrets.AI_AUTHOR_AICORE_SERVICE_KEY }}\n` ]));
  it('requires exactly the reviewed consumers and rejects environment/reusable overrides', () => {
    expect(validateConsumerSources(sources())).toHaveLength(4);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/unreviewed.yml': sources()[CI_CONSUMERS[0]] })).toThrow(/unreviewed/);
    const changed = sources(); changed[CI_CONSUMERS[0]] += '    environment: prod\n';
    expect(() => validateConsumerSources(changed)).toThrow(/requires review/);
    const missing = sources(); delete missing[CI_CONSUMERS[0]];
    expect(() => validateConsumerSources(missing)).toThrow(/Expected exactly/);
  });
  it('recognizes bracket/case-insensitive access and refuses indirect forwarding', () => {
    const known = sources(); known[CI_CONSUMERS[0]] = known[CI_CONSUMERS[0]].replace('secrets.AI_AUTHOR_AICORE_SERVICE_KEY', "secrets['ai_author_aicore_service_key']");
    expect(validateConsumerSources(known)).toHaveLength(4);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/hidden.yml': known[CI_CONSUMERS[0]] })).toThrow(/unreviewed/);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/indirect.yml': 'jobs:\n  use:\n    uses: other/workflow@main\n    secrets: inherit\n' })).toThrow(/forwarding/);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/dynamic.yml': 'jobs:\n  use:\n    steps:\n      - run: echo "${{ secrets[inputs.key] }}"\n' })).toThrow(/Indirect/);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/all.yml': 'jobs:\n  use:\n    steps:\n      - run: echo "${{ toJSON(secrets) }}"\n' })).toThrow(/Indirect/);
    expect(() => validateConsumerSources({ ...sources(), '.github/workflows/quoted.yml': `jobs:\n  use:\n    steps:\n      - env:\n          KEY: "\u0024{{ '}}' && secrets.AI_AUTHOR_AICORE_SERVICE_KEY }}"\n` })).toThrow(/unreviewed/);
  });
  it('passes secret values only through captured stdin, with GitHub debugging disabled', () => {
    const execute = vi.fn(() => '');
    vi.stubEnv('GH_DEBUG', 'api');
    try {
      runGh(['secret', 'set', 'AI_AUTHOR_AICORE_SERVICE_KEY', '--repo', CI_REPO], JSON.stringify(newRaw), execute);
      const [command, args, options] = execute.mock.calls[0];
      expect(command).toBe('gh'); expect(args.join(' ')).not.toContain(newRaw.clientsecret);
      expect(options.input).toBe(JSON.stringify(newRaw)); expect(options.env.GH_DEBUG).toBeUndefined();
      execute.mockImplementation(() => { throw new Error(newRaw.clientsecret); });
      expect(() => runGh([], JSON.stringify(newRaw), execute)).toThrow('input withheld');
    } finally { vi.unstubAllEnvs(); }
  });
  it('rejects incomplete queue inventories instead of assuming jobs have drained', async () => {
    const client = createGithubClient({ gh: () => 'test-only-token', fetcher: async () => Response.json({ total_count: 1, workflow_runs: [] }) });
    await expect(client.activeConsumers()).rejects.toThrow(/incomplete/);
  });
  it('refuses other GitHub hosts and suppresses remote error bodies', async () => {
    const fetcher = vi.fn(async () => new Response('sensitive-test-marker', { status: 403 }));
    const client = createGithubClient({ gh: () => 'test-only-token', fetcher });
    await expect(client.request('https://attacker.invalid/repos/sap-tutorials/tutorials-ims/actions')).rejects.toThrow(/Rejected GitHub/);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(client.request('/repos/sap-tutorials/tutorials-ims/actions/secrets')).rejects.toThrow('body withheld');
  });
  it('pins verifier actions and never includes deploy/publish credentials or npm install', () => {
    const workflow = readFileSync('.github/workflows/credential-rotation-verify.yml', 'utf8');
    expect(workflow).not.toMatch(/secrets\.(CONTENT_API_KEY|CF_PASSWORD|TUTORIALS_APP_PRIVATE_KEY)/);
    expect(workflow).not.toMatch(/run:.*npm (ci|install)/);
    expect([...workflow.matchAll(/uses: ([^\s]+)/g)].every(([, value]) => /@[0-9a-f]{40}$/.test(value))).toBe(true);
    expect(workflow).toContain("github.ref == 'refs/heads/main'");
    expect(workflow).toContain('path: .credential-rotation/proof.json');
    expect(workflow).toContain('include-hidden-files: true');
  });
});

describe('real CI cutover and retirement', () => {
  it('requires explicit shared-CI confirmation and refuses canary retirement options', () => {
    expect(() => parseArgs(['--consumer', 'ai-author', '--apply', '--confirm', 'tutorial-system/dev'])).toThrow(/confirm-shared-ci/);
    expect(parseArgs(['--consumer', 'ai-author', '--apply', '--confirm', 'tutorial-system/dev', '--confirm-shared-ci', CI_REPO, '--confirm-write-coordination', 'lease-required']).action).toBe('apply');
    expect(() => parseArgs(['--retire', RUN, '--confirm', 'tutorial-system/dev'])).toThrow(/not valid for canary/);
  });
  it('identifies the exact old key, verifies the new CI secret, and retains the old key', async () => {
    const h = harness();
    await h.execute();
    expect(h.state.phase).toBe('cutover-verified');
    expect(h.state.originKey).toEqual({ guid: OLD, name: 'tutorials-aicore-key' });
    expect(h.current()).toBe(newRaw);
    expect(h.state.nextRotationDueAt).toBe('2026-12-29T18:00:00.000Z');
    expect(consumerDeletes(h)).toEqual([]);
    expect(h.resources.map(k => k.guid)).toEqual([OLD, OTHER, HANA, APP, LEASE, NEW]);
    expect(h.client.credentials.mock.calls.some(([k]) => k.guid === HANA)).toBe(false);
    expect(JSON.stringify(h.snapshots)).not.toMatch(/test-only-original|test-only-replacement|fingerprint/);
  });
  it('retires only the cryptographically identified old key after confirmed scope and drain', async () => {
    const h = harness(); await h.execute(); h.advance(); h.github.activeConsumers.mockClear();
    await h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' });
    expect(h.state.phase).toBe('completed');
    expect(h.state.evidence).toMatchObject({ oldCredentialsRejected: true, ciAfterRetirement: true, otherBindingsUnchanged: true });
    expect(consumerDeletes(h)).toEqual([OLD, LEASE]);
    expect(h.resources.map(k => k.guid)).toEqual([OTHER, HANA, APP, NEW]);
    expect(h.github.activeConsumers).toHaveBeenCalledTimes(2);
    expect(h.resources.find(k => k.guid === NEW).metadata.labels['tutorials.sap.com/rotation-state']).toBe('active');
  });
  it('refuses retirement before the minimum overlap or without CI-only confirmation', async () => {
    const h = harness(); await h.execute();
    await expect(h.execute({ action: 'retire' })).rejects.toThrow(/exact identified old key/);
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/at least 30 minutes/);
    expect(consumerDeletes(h)).toEqual([]);
  });
  it('retains both keys while consumer jobs are queued, waiting, or running', async () => {
    const h = harness(); await h.execute(); h.advance();
    h.github.activeConsumers.mockResolvedValue([{ id: '77', status: 'queued' }]);
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/still queued/);
    expect(consumerDeletes(h)).toEqual([]);
    expect(h.state.phase).toBe('cutover-verified');
  });
  it('does not overwrite a CI credential changed by another operator', async () => {
    const h = harness();
    const original = h.github.prove.getMockImplementation();
    h.github.prove.mockImplementation(async (...args) => {
      if (h.state.verification.kind === 'pre-switch') h.setCurrent(otherRaw);
      return original(...args);
    });
    await expect(h.execute()).rejects.toThrow(/changed unexpectedly/);
    expect(h.github.updateSecret).not.toHaveBeenCalled();
    expect(consumerDeletes(h)).toEqual([]);
  });
  it('does not create or revoke anything when mapping is ambiguous', async () => {
    const h = harness(); h.setCurrent(raw('test-only-unmatched'));
    await expect(h.execute()).rejects.toThrow(/exactly one/);
    expect(h.client.request.mock.calls.filter(([, method]) => method === 'POST').every(([, , body]) => [LEASE_NAME, EXECUTOR_NAME].includes(body?.name))).toBe(true);
    expect(h.github.updateSecret).not.toHaveBeenCalled();
  });
  it('blocks an already pending rotation before reading credentials or creating a key', async () => {
    const h = harness();
    h.resources.push(key(NEW, 'another-rotation', 'key', { 'tutorials.sap.com/rotation-consumer': 'ai-author', 'tutorials.sap.com/rotation-state': 'pending' }));
    await expect(h.execute()).rejects.toThrow(/Another pending CI rotation/);
    expect(h.client.credentials).not.toHaveBeenCalled();
    expect(h.client.request.mock.calls.filter(([, method]) => method === 'POST').every(([, , body]) => [LEASE_NAME, EXECUTOR_NAME].includes(body?.name))).toBe(true);
  });
  it('rolls back the CI secret and deletes only its replacement after a stable drain', async () => {
    const h = harness(); await h.execute();
    await h.execute({ action: 'rollback' });
    expect(h.current()).toBe(oldRaw);
    expect(h.state.phase).toBe('rolled-back');
    expect(consumerDeletes(h)).toEqual([NEW, LEASE]);
    expect(h.resources.map(k => k.guid)).toEqual([OLD, OTHER, HANA, APP]);
  });
  it('retains the replacement during rollback until jobs that may use it finish', async () => {
    const h = harness(); await h.execute();
    h.github.activeConsumers.mockResolvedValueOnce([{ id: '88', status: 'in_progress' }]);
    await expect(h.execute({ action: 'rollback' })).rejects.toThrow(/still queued/);
    expect(h.current()).toBe(oldRaw); expect(h.state.phase).toBe('rollback-draining');
    expect(consumerDeletes(h)).toEqual([]);
    await h.execute({ action: 'resume' });
    expect(h.state.phase).toBe('rolled-back');
  });
  it('reconciles an interrupted switch without writing another secret value blindly', async () => {
    const h = harness(); const original = h.github.updateSecret.getMockImplementation();
    h.github.updateSecret.mockImplementationOnce(value => { original(value); throw new RotationError('TEST', 'Lost write acknowledgment'); });
    await expect(h.execute()).rejects.toThrow('Lost write acknowledgment');
    expect(h.state.phase).toBe('switching');
    await expect(h.execute({ action: 'resume' })).rejects.toThrow(/global executor guard/);
    await h.execute({ action: 'resume', recoverExecutor: h.state.executor.invocationId, priorExecutionStopped: 'audit-complete' });
    expect(h.github.updateSecret).toHaveBeenCalledTimes(1);
    expect(h.state.phase).toBe('cutover-verified');
  });
  it('fails closed if deletion succeeded but the old rejection proof was interrupted', async () => {
    const h = harness(); await h.execute(); h.advance();
    const original = h.client.deleteKey.getMockImplementation();
    h.client.deleteKey.mockImplementationOnce(async k => { await original(k); throw new RotationError('TEST', 'Interrupted after deletion'); });
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/Interrupted/);
    await expect(h.execute({ action: 'resume' })).rejects.toThrow(/global executor guard/);
    await expect(h.execute({ action: 'resume', recoverExecutor: h.state.executor.invocationId, priorExecutionStopped: 'audit-complete' })).rejects.toThrow(/Keep the verified replacement active/);
    expect(h.current()).toBe(newRaw); expect(h.resources.some(k => k.guid === NEW)).toBe(true);
  });
  it('can resume final CI verification after the old rejection proof was saved', async () => {
    const h = harness(); await h.execute(); h.advance();
    const original = h.github.prove.getMockImplementation();
    let once = true;
    h.github.prove.mockImplementation(async (...args) => {
      if (h.state.verification.kind === 'post-retire' && once) { once = false; throw new RotationError('CI_AUTH_NOT_VERIFIED', 'Retry needed'); }
      return original(...args);
    });
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow('Retry needed');
    expect(h.state.evidence.oldCredentialsRejected).toBe(true);
    await h.execute({ action: 'resume' });
    expect(h.state.phase).toBe('completed'); expect(consumerDeletes(h)).toEqual([OLD, LEASE]);
  });
  it('refuses changed consumer source and forged completion checkpoints', async () => {
    const h = harness();
    await expect(h.execute({ trusted: { sha: SHA, snapshot: { ...snapshot, [CI_CONSUMERS[0]]: 'b'.repeat(40) } } })).rejects.toThrow(/source changed/);
    expect(h.client.credentials).not.toHaveBeenCalled();
    expect(() => validateAiAuthorState({ ...h.state, phase: 'completed' }, RUN)).toThrow(/inconsistent/);
    expect(() => validateAiAuthorState({ ...h.state, clientsecret: oldRaw.clientsecret }, RUN)).toThrow(/contents withheld/);
    expect(() => validateAiAuthorState({ ...h.state, retirementConfirmed: true }, RUN)).toThrow(/inconsistent/);
    expect(() => validateAiAuthorState({ ...h.state, pending: { action: 'delete-old', jobPath: null } }, RUN)).toThrow(/inconsistent/);
    expect(() => validateAiAuthorState({ ...h.state, pending: { action: 'delete-new', jobPath: null } }, RUN)).toThrow(/inconsistent/);
  });
  it('serializes independent operators through the persistent CF lease', async () => {
    const h = harness();
    const secondId = '12345678-1234-4234-8234-123456789abc';
    const second = createAiAuthorState(context, h.resources, snapshot, secondId, new Date(), true);
    await h.execute();
    await expect(h.execute({ state: second, save: value => validateAiAuthorState(value, secondId) })).rejects.toThrow(/Another run owns/);
    expect(h.github.updateSecret).toHaveBeenCalledTimes(1);
    expect(h.resources.filter(k => k.name === LEASE_NAME)).toHaveLength(1);
    expect(h.client.credentials.mock.calls.some(([k]) => k.guid === LEASE)).toBe(false);
  });
  it('detects a manual secret override during retirement drain before deleting its selected key', async () => {
    const h = harness(); await h.execute(); h.advance();
    h.github.activeConsumers.mockResolvedValueOnce([]).mockImplementationOnce(async () => { h.setCurrent(oldRaw); return []; });
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/changed during drain/);
    expect(consumerDeletes(h)).toEqual([]); expect(h.resources.some(k => k.guid === OLD)).toBe(true);
  });
  it('does not delete a replacement reselected by another writer during rollback drain', async () => {
    const h = harness(); await h.execute();
    h.github.activeConsumers.mockResolvedValueOnce([]).mockImplementationOnce(async () => { h.setCurrent(newRaw); return []; });
    await expect(h.execute({ action: 'rollback' })).rejects.toThrow(/changed during rollback drain/);
    expect(consumerDeletes(h)).toEqual([]); expect(h.resources.some(k => k.guid === NEW)).toBe(true);
  });
  it('keeps tracking an earlier consumer even if it disappears from later list results', async () => {
    const h = harness();
    h.github.activeConsumers.mockResolvedValueOnce([{ id: '77', status: 'waiting' }]);
    await h.execute(); h.advance();
    h.github.trackedConsumers.mockResolvedValue([{ id: '77', status: 'in_progress' }]);
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/still queued/);
    expect(h.state.trackedRuns).toContain('77'); expect(consumerDeletes(h)).toEqual([]);
  });
  it('blocks a concurrent rollback of the same UUID while retirement owns the invocation guard', async () => {
    const h = harness(); await h.execute(); h.advance();
    let signal, release;
    const entered = new Promise(resolve => { signal = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const original = h.github.prove.getMockImplementation();
    h.github.prove.mockImplementation(async (...args) => {
      const kind = h.state.verification.kind;
      const result = await original(...args);
      if (kind === 'pre-retire-final') { signal(); await gate; }
      return result;
    });
    const retiring = h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' });
    await entered;
    try {
      await expect(h.execute({ action: 'rollback' })).rejects.toThrow(/global executor guard/);
      expect(h.current()).toBe(newRaw);
    } finally { release(); }
    await retiring;
    expect(h.current()).toBe(newRaw); expect(h.state.phase).toBe('completed');
  });
  it('resumes rollback finalization after successful lease deletion without another secret write', async () => {
    const h = harness(); await h.execute();
    const original = h.client.deleteKey.getMockImplementation();
    let interrupted = false;
    h.client.deleteKey.mockImplementation(async (k, accepted) => {
      if (k.guid === LEASE && !interrupted) {
        interrupted = true; accepted(`/v3/jobs/${LEASE}`); await original(k);
        throw new RotationError('TEST', 'Interrupted after lease release');
      }
      return original(k);
    });
    await expect(h.execute({ action: 'rollback' })).rejects.toThrow(/Interrupted after lease/);
    expect(h.state.phase).toBe('rollback-finalizing'); expect(h.current()).toBe(oldRaw);
    h.github.updateSecret.mockClear(); h.client.credentials.mockClear();
    await h.execute({ action: 'resume' });
    expect(h.state.phase).toBe('rolled-back');
    expect(h.github.updateSecret).not.toHaveBeenCalled(); expect(h.client.credentials).not.toHaveBeenCalled();
  });
  it('permits a verified rollback after a terminally failed old-key deletion', async () => {
    const h = harness(); await h.execute(); h.advance();
    h.client.deleteKey.mockImplementationOnce(async (k, accepted) => {
      expect(k.guid).toBe(OLD); accepted(`/v3/jobs/${OLD}`);
      throw new RotationError('CF_JOB_FAILED', 'Deletion failed');
    });
    h.client.waitJob.mockResolvedValue('FAILED');
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/Deletion failed/);
    expect(h.resources.some(k => k.guid === OLD)).toBe(true);
    await h.execute({ action: 'rollback' });
    expect(h.state.phase).toBe('rolled-back'); expect(h.state.retirementConfirmed).toBe(false);
    expect(h.current()).toBe(oldRaw);
  });
  it('finalizes an already released executor without repeating consumer mutations', async () => {
    const h = harness(); await h.execute(); h.advance();
    const original = h.client.deleteKey.getMockImplementation();
    let interrupted = false;
    h.client.deleteKey.mockImplementation(async (k, accepted) => {
      if (k.guid === EXECUTOR && !interrupted) {
        interrupted = true; accepted(`/v3/jobs/${EXECUTOR}`); await original(k);
        throw new RotationError('TEST', 'Interrupted after executor release');
      }
      return original(k);
    });
    await expect(h.execute({ action: 'retire', confirmedKey: 'tutorials-aicore-key', confirmedConsumers: 'ci-only' })).rejects.toThrow(/executor release/);
    expect(h.state.phase).toBe('executor-cleanup');
    h.github.updateSecret.mockClear(); h.client.request.mockClear();
    await h.execute({ action: 'resume' });
    expect(h.state.phase).toBe('completed');
    expect(h.github.updateSecret).not.toHaveBeenCalled(); expect(h.client.request).not.toHaveBeenCalled();
  });
});
