import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TARGET, POLICY, RotationError, parseArgs, assertTarget, createCfClient, runCf,
  keyName, assertOwnedKey, validateCredentials, probeCredentials,
  createState, validateState, stateStore, runCanary,
} from '../../scripts/credential-rotation.mjs';

const RUN = '11111111-1111-4111-8111-111111111111';
const SERVICE = '22222222-2222-4222-8222-222222222222';
const SPACE = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EXISTING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const APP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const context = { org: { guid: ORG }, space: { guid: SPACE }, service: { guid: SERVICE } };
const targetOutput = `API endpoint:   ${TARGET.api}\nAPI version: 3.235.0\norg: tutorial-system\nspace: dev`;
const credentials = role => ({
  'credential-type': 'binding-secret', clientid: 'canary-test-client', clientsecret: `canary-test-only-${role}`,
  url: 'https://tutorial-system.authentication.eu10.hana.ondemand.com',
  serviceurls: { AI_API_URL: 'https://api.ai.prod.eu-central-1.aws.ml.hana.ondemand.com/v2' },
});
function binding(guid, name, type = 'key', labels = {}) {
  return { guid, name, type, last_operation: { state: 'succeeded' }, relationships: { service_instance: { data: { guid: SERVICE } } }, metadata: { labels } };
}
function harness() {
  const resources = [binding(EXISTING, 'existing-ci-key'), binding(APP, 'existing-app', 'app')];
  const state = createState(context, resources, RUN);
  const snapshots = [];
  const client = {
    guard: vi.fn(), quota: vi.fn(async () => []), waitJob: vi.fn(async () => 'COMPLETE'),
    bindings: vi.fn(async () => structuredClone(resources)),
    createKey: vi.fn(async (s, role) => {
      resources.push(binding(role === 'a' ? A : B, keyName(s.runId, role), 'key', {
        'tutorials.sap.com/rotation-run': s.runId, 'tutorials.sap.com/rotation-role': role,
      }));
    }),
    deleteKey: vi.fn(async key => { resources.splice(resources.findIndex(k => k.guid === key.guid), 1); }),
    credentials: vi.fn(async key => credentials(key.guid === A ? 'a' : 'b')),
  };
  const probe = vi.fn(async creds => ({ authenticated: resources.some(k => k.guid === (creds.clientsecret.endsWith('-a') ? A : B)) }));
  const save = value => snapshots.push(structuredClone(value));
  const execute = extra => runCanary({ client, context, state, save, probe, sleep: async () => {}, ...extra });
  return { resources, state, snapshots, client, probe, save, execute };
}

describe('rotation CLI guards', () => {
  it('defaults to a read-only DEV plan', () => {
    expect(parseArgs([])).toMatchObject({ env: 'dev', action: 'plan', consumer: 'ai-core-canary' });
    expect(POLICY).toEqual({ maximumAgeDays: 30, targetRotationAgeDays: 21 });
  });
  it.each(['--apply', '--resume', '--abort'])('requires confirmation for %s', action => {
    const args = action === '--apply' ? [action] : [action, RUN];
    expect(() => parseArgs(args)).toThrow(/require --confirm/);
  });
  it('accepts a confirmed canary and refuses shared-CI mutations', () => {
    expect(parseArgs(['--apply', '--confirm', 'tutorial-system/dev']).action).toBe('apply');
    expect(() => parseArgs(['--consumer', 'ai-author', '--apply', '--confirm', 'tutorial-system/dev'])).toThrow(/Shared CI rotation/);
  });
  it.each([
    ['--env', 'prod'], ['--env', 'qa'], ['--consumer', 'anything'],
    ['--resume', '../../foreign'], ['--apply', '--plan'], ['--unknown'],
    ['--env', 'dev', '--env', 'dev'], ['--confirm'],
  ])('refuses unsafe or ambiguous options %j', (...args) => {
    expect(() => parseArgs(args)).toThrow();
  });
  it('refuses a wrong API, org, or space without retargeting', () => {
    expect(() => assertTarget(targetOutput)).not.toThrow();
    for (const output of [targetOutput.replace('space: dev', 'space: prod'), targetOutput.replace('org: tutorial-system', 'org: another'), targetOutput.replace('eu10-005', 'eu20')]) {
      expect(() => assertTarget(output)).toThrow(/CF must already target/);
    }
  });
});

describe('CF client boundaries', () => {
  it('disables inherited CF tracing and captures all child output', () => {
    const execute = vi.fn(() => 'bearer test-only-token\n');
    vi.stubEnv('CF_TRACE', 'trace-with-sensitive-test-marker.log');
    try {
      expect(runCf(['oauth-token'], execute)).toBe('bearer test-only-token');
      expect(execute.mock.calls[0][2]).toMatchObject({
        stdio: ['ignore', 'pipe', 'pipe'], env: { CF_TRACE: 'false', CF_COLOR: 'false' },
      });
      execute.mockImplementation(() => { throw Object.assign(new Error('sensitive-test-marker'), { stdout: 'sensitive-test-marker', stderr: 'sensitive-test-marker' }); });
      expect(() => runCf(['oauth-token'], execute)).toThrow('Raw output withheld');
    } finally { vi.unstubAllEnvs(); }
  });
  it('checks target before fetching or reading a token', async () => {
    const cf = vi.fn(() => targetOutput.replace('space: dev', 'space: prod'));
    const fetcher = vi.fn();
    await expect(createCfClient({ cf, fetcher }).request('/v3/service_instances')).rejects.toThrow(/CF must already target/);
    expect(cf).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not reveal remote error payloads or exception messages', async () => {
    const cf = args => args[0] === 'target' ? targetOutput : 'bearer test-only-token';
    const fetcher = vi.fn().mockResolvedValue(new Response('sensitive-test-marker', { status: 403 }));
    await expect(createCfClient({ cf, fetcher }).request('/v3/service_instances')).rejects.toThrow('HTTP 403; body withheld');
    fetcher.mockRejectedValue(new Error('sensitive-test-marker'));
    await expect(createCfClient({ cf, fetcher }).request('/v3/service_instances')).rejects.toThrow('raw details withheld');
  });
  it('follows all list pages but never follows cross-origin pagination', async () => {
    const cf = args => args[0] === 'target' ? targetOutput : 'bearer test-only-token';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ resources: [{ guid: A }], pagination: { next: { href: `${TARGET.api}/v3/service_credential_bindings?page=2` } } }))
      .mockResolvedValueOnce(Response.json({ resources: [{ guid: B }], pagination: { next: null } }));
    expect(await createCfClient({ cf, fetcher }).list('/v3/service_credential_bindings')).toEqual([{ guid: A }, { guid: B }]);
    fetcher.mockResolvedValueOnce(Response.json({ resources: [], pagination: { next: { href: 'https://attacker.invalid/v3/services' } } }));
    await expect(createCfClient({ cf, fetcher }).list('/v3/service_credential_bindings')).rejects.toThrow(/Rejected CF API URL/);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('waits for an asynchronous broker job without exposing its response', async () => {
    const cf = args => args[0] === 'target' ? targetOutput : 'bearer test-only-token';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 202, headers: { location: `${TARGET.api}/v3/jobs/${A}` } }))
      .mockResolvedValueOnce(Response.json({ state: 'PROCESSING' }))
      .mockResolvedValueOnce(Response.json({ state: 'COMPLETE' }));
    const sleep = vi.fn(async () => {});
    await expect(createCfClient({ cf, fetcher, sleep }).request('/v3/service_credential_bindings', 'POST', { type: 'key' })).resolves.toBeNull();
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetcher.mock.calls.every(([, options]) => options.redirect === 'manual')).toBe(true);
  });
  it('refuses external asynchronous job URLs', async () => {
    const cf = args => args[0] === 'target' ? targetOutput : 'bearer test-only-token';
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 202, headers: { location: `https://attacker.invalid/v3/jobs/${A}` } }));
    await expect(createCfClient({ cf, fetcher }).request('/v3/service_credential_bindings', 'POST', {})).rejects.toThrow(/Rejected CF job URL/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('checkpoints a job before polling, supports POLLING, and preserves failure for reconciliation', async () => {
    const cf = args => args[0] === 'target' ? targetOutput : 'bearer test-only-token';
    const accepted = vi.fn();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 202, headers: { location: `${TARGET.api}/v3/jobs/${A}` } }))
      .mockImplementationOnce(async () => {
        expect(accepted).toHaveBeenCalledWith(`/v3/jobs/${A}`);
        return Response.json({ state: 'POLLING' });
      })
      .mockResolvedValueOnce(Response.json({ state: 'FAILED', errors: [{ detail: 'sensitive-test-marker' }] }));
    await expect(createCfClient({ cf, fetcher, sleep: async () => {} }).request('/v3/service_credential_bindings', 'POST', { type: 'key' }, accepted)).rejects.toThrow('job details withheld');
  });
});

describe('credential and endpoint validation', () => {
  it('accepts only binding secrets and approved HTTPS endpoints', () => {
    expect(validateCredentials(credentials('a')).api).toMatch(/\/v2$/);
    expect(() => validateCredentials({ ...credentials('a'), 'credential-type': 'instance-secret' })).toThrow(/requires binding-secret/);
    expect(() => validateCredentials({ ...credentials('a'), 'credential-type': 'x509' })).toThrow(/requires binding-secret/);
  });
  it.each([
    'http://tutorial-system.authentication.eu10.hana.ondemand.com',
    'https://tutorial-system.authentication.eu10.hana.ondemand.com.attacker.invalid',
    'https://user:password@tutorial-system.authentication.eu10.hana.ondemand.com',
    'https://tutorial-system.authentication.eu10.hana.ondemand.com:444',
    'https://tutorial-system.authentication.eu10.hana.ondemand.com/?redirect=bad',
    'https://127.0.0.1', 'not-a-url',
  ])('rejects unsafe authentication URL %s', url => {
    expect(() => validateCredentials({ ...credentials('a'), url })).toThrow();
  });
  it('validates the AI API independently of the OAuth endpoint', () => {
    expect(() => validateCredentials({ ...credentials('a'), serviceurls: { AI_API_URL: 'https://attacker.invalid/v2' } })).toThrow();
    expect(() => validateCredentials({ ...credentials('a'), serviceurls: { AI_API_URL: `${credentials('a').serviceurls.AI_API_URL}/other` } })).toThrow();
  });
  it('normalizes documented root or versioned AI API URLs to exactly one /v2', () => {
    const root = credentials('a').serviceurls.AI_API_URL.replace('/v2', '');
    for (const value of [root, `${root}/`, `${root}/v2`, `${root}/v2/`]) {
      expect(validateCredentials({ ...credentials('a'), serviceurls: { AI_API_URL: value } }).api).toBe(`${root}/v2`);
    }
  });
  it('freshly mints a token and probes a read-only AI Core endpoint', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'test-only-access-token' })).mockResolvedValueOnce(Response.json({ resources: [] }));
    const result = await probeCredentials(validateCredentials(credentials('a')), { fetcher });
    expect(result).toEqual({ authenticated: true, tokenStatus: 200, apiStatus: 200 });
    expect(fetcher.mock.calls[0][1].body.get('grant_type')).toBe('client_credentials');
    expect(fetcher.mock.calls[1][0]).toMatch(/\/admin\/resourceGroups$/);
    expect(JSON.stringify(result)).not.toContain('test-only-access-token');
  });
  it('accepts only an explicit invalid_client as revocation evidence', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ error: 'invalid_client' }, { status: 401 }));
    expect(await probeCredentials(validateCredentials(credentials('a')), { fetcher, rejectionOnly: true })).toEqual({ authenticated: false, tokenStatus: 401 });
    fetcher.mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 503 }));
    await expect(probeCredentials(validateCredentials(credentials('a')), { fetcher, rejectionOnly: true })).rejects.toThrow(/did not authenticate/);
    fetcher.mockRejectedValueOnce(new Error('sensitive-test-marker'));
    await expect(probeCredentials(validateCredentials(credentials('a')), { fetcher, rejectionOnly: true })).rejects.toThrow(/raw details withheld/);
  });
  it('does not leak malformed response bodies or treat redirects as authentication', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('sensitive-test-marker', { status: 200 }));
    await expect(probeCredentials(validateCredentials(credentials('a')), { fetcher })).rejects.toThrow('body withheld');
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'sensitive-test-marker' }, { status: 302 }));
    await expect(probeCredentials(validateCredentials(credentials('a')), { fetcher })).rejects.toThrow('HTTP 302');
    expect(fetcher.mock.calls.every(([, options]) => options.redirect === 'manual')).toBe(true);
  });
});

describe('canary workflow', () => {
  it('verifies overlap, rejects old credentials, preserves existing resources, and cleans up', async () => {
    const h = harness();
    await h.execute();
    expect(h.state.phase).toBe('completed');
    expect(Object.values(h.state.evidence).every(Boolean)).toBe(true);
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP]);
    expect(h.client.deleteKey.mock.calls.map(([key]) => key.guid)).toEqual([A, B]);
    expect(h.client.credentials.mock.calls.every(([key]) => [A, B].includes(key.guid))).toBe(true);
    expect(h.probe.mock.calls.filter(([creds]) => creds.clientsecret.endsWith('-b')).length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(h.snapshots)).not.toContain('canary-test-only');
  });
  it('does nothing when resuming an already completed run', async () => {
    const h = harness();
    await h.execute();
    h.client.createKey.mockClear(); h.client.deleteKey.mockClear();
    await h.execute();
    expect(h.client.createKey).not.toHaveBeenCalled();
    expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it('stops on failed replacement verification without retiring A or any existing key', async () => {
    const h = harness();
    h.probe.mockImplementation(async creds => ({ authenticated: creds.clientsecret.endsWith('-a') }));
    await expect(h.execute()).rejects.toThrow(/did not authenticate/);
    expect(h.client.deleteKey).not.toHaveBeenCalled();
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP, A, B]);
    await h.execute({ abort: true });
    expect(h.state.phase).toBe('aborted');
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP]);
  });
  it('reconciles a successful create whose response/checkpoint was interrupted', async () => {
    const h = harness();
    const original = h.client.createKey.getMockImplementation();
    h.client.createKey.mockImplementationOnce(async (...args) => { await original(...args); throw new RotationError('TEST', 'Interrupted'); });
    await expect(h.execute()).rejects.toThrow('Interrupted');
    expect(h.state.keys.a).toBeNull();
    await h.execute();
    expect(h.client.createKey.mock.calls.map(([, role]) => role)).toEqual(['a', 'b']);
    expect(h.state.phase).toBe('completed');
  });
  it('re-verifies the replacement after a failed retirement, without duplicate creation', async () => {
    const h = harness();
    h.client.deleteKey.mockImplementationOnce(async (_key, onAccepted) => {
      onAccepted(`/v3/jobs/${A}`);
      throw new RotationError('TEST', 'Interrupted before delete');
    });
    h.client.waitJob.mockResolvedValueOnce('FAILED');
    await expect(h.execute()).rejects.toThrow('Interrupted before delete');
    h.probe.mockClear();
    await h.execute();
    expect(h.client.createKey).toHaveBeenCalledTimes(2);
    expect(h.probe.mock.calls.filter(([creds]) => creds.clientsecret.endsWith('-b')).length).toBeGreaterThanOrEqual(3);
    expect(h.state.phase).toBe('completed');
  });
  it('never invents a revocation proof after interruption following deletion', async () => {
    const h = harness();
    const original = h.client.deleteKey.getMockImplementation();
    h.client.deleteKey.mockImplementationOnce(async key => { await original(key); throw new RotationError('TEST', 'Interrupted after delete'); });
    await expect(h.execute()).rejects.toThrow('Interrupted after delete');
    await expect(h.execute()).rejects.toThrow(/No false revocation verdict/);
    expect(h.state.evidence.oldCredentialsRejected).toBe(false);
    await h.execute({ abort: true });
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP]);
  });
  it('finishes cleanup after interruption deleting B without recreating keys', async () => {
    const h = harness();
    const original = h.client.deleteKey.getMockImplementation();
    h.client.deleteKey.mockImplementation(async key => { await original(key); if (key.guid === B) throw new RotationError('TEST', 'Interrupted'); });
    await expect(h.execute()).rejects.toThrow('Interrupted');
    expect(h.state.phase).toBe('cleaning-up');
    await h.execute();
    expect(h.client.createKey).toHaveBeenCalledTimes(2);
    expect(h.state.phase).toBe('completed');
  });
  it('refuses ownership mismatches even when the canary name matches', async () => {
    const h = harness();
    h.resources.push(binding(A, keyName(RUN, 'a')));
    await expect(h.execute()).rejects.toThrow(/not owned/);
    expect(h.client.credentials).not.toHaveBeenCalled();
    expect(h.client.deleteKey).not.toHaveBeenCalled();
    expect(() => assertOwnedKey(binding(A, 'existing-ci-key'), h.state, 'a')).toThrow(/not owned/);
  });
  it('refuses identical credentials before any retirement', async () => {
    const h = harness();
    h.client.credentials.mockResolvedValue(credentials('a'));
    h.probe.mockResolvedValue({ authenticated: true });
    await expect(h.execute()).rejects.toThrow(/not independent/);
    expect(h.client.deleteKey).not.toHaveBeenCalled();
  });
  it('does not claim success when original credentials continue working', async () => {
    const h = harness();
    h.probe.mockResolvedValue({ authenticated: true });
    await expect(h.execute()).rejects.toThrow(/still authenticate/);
    expect(h.state.evidence.oldCredentialsRejected).toBe(false);
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP, B]);
  });
  it('refuses a changed checkpoint service before any operation', async () => {
    const h = harness();
    await expect(h.execute({ context: { ...context, service: { guid: EXISTING } } })).rejects.toThrow(/no longer matches/);
    expect(h.client.bindings).not.toHaveBeenCalled();
  });
  it('fails closed on quota exhaustion before creating a key', async () => {
    const h = harness();
    h.client.quota.mockRejectedValue(new RotationError('QUOTA_EXCEEDED', 'Quota exceeded'));
    await expect(h.execute()).rejects.toThrow('Quota exceeded');
    expect(h.client.createKey).not.toHaveBeenCalled();
  });
  it('does not abort or resubmit when an accepted create is still pending and invisible', async () => {
    const h = harness();
    h.client.createKey.mockImplementationOnce(async (_state, _role, onAccepted) => {
      onAccepted(`/v3/jobs/${A}`);
      throw new RotationError('CF_JOB_TIMEOUT', 'Pending creation');
    });
    h.client.waitJob.mockRejectedValue(new RotationError('CF_JOB_TIMEOUT', 'Still pending'));
    await expect(h.execute()).rejects.toThrow('Pending creation');
    await expect(h.execute({ abort: true })).rejects.toThrow('Still pending');
    expect(h.state.phase).not.toBe('aborted');
    expect(h.state.pending.jobPath).toBe(`/v3/jobs/${A}`);
    expect(h.client.createKey).toHaveBeenCalledTimes(1);
    h.client.waitJob.mockResolvedValue('COMPLETE');
    h.resources.push(binding(A, keyName(RUN, 'a'), 'key', {
      'tutorials.sap.com/rotation-run': RUN, 'tutorials.sap.com/rotation-role': 'a',
    }));
    await h.execute({ abort: true });
    expect(h.state.phase).toBe('aborted');
    expect(h.resources.map(k => k.guid)).toEqual([EXISTING, APP]);
  });
  it('does not declare cleanup complete when an unacknowledged create is missing', async () => {
    const h = harness();
    h.client.createKey.mockRejectedValue(new RotationError('TEST', 'Connection lost'));
    await expect(h.execute()).rejects.toThrow('Connection lost');
    await expect(h.execute({ abort: true })).rejects.toThrow(/not reconciled/);
    expect(h.state.phase).not.toBe('aborted');
    expect(h.client.createKey).toHaveBeenCalledTimes(1);
  });
  it('allows cleanup of a terminally failed create without creating another key', async () => {
    const h = harness();
    h.client.createKey.mockImplementationOnce(async (_state, _role, onAccepted) => {
      onAccepted(`/v3/jobs/${A}`);
      throw new RotationError('CF_JOB_FAILED', 'Failed creation');
    });
    h.client.waitJob.mockResolvedValue('FAILED');
    await expect(h.execute()).rejects.toThrow('Failed creation');
    await expect(h.execute()).rejects.toThrow(/Pending broker operation failed/);
    await h.execute({ abort: true });
    expect(h.state.phase).toBe('aborted');
    expect(h.client.createKey).toHaveBeenCalledTimes(1);
  });
  it('refuses cleanup if the original unexpectedly reappears after the recorded proof', async () => {
    const h = harness();
    const original = h.client.deleteKey.getMockImplementation();
    h.client.deleteKey.mockImplementation(async key => { if (key.guid === B) throw new RotationError('TEST', 'Interrupted'); await original(key); });
    await expect(h.execute()).rejects.toThrow('Interrupted');
    h.state.pending = null;
    h.resources.push(binding(A, keyName(RUN, 'a'), 'key', {
      'tutorials.sap.com/rotation-run': RUN, 'tutorials.sap.com/rotation-role': 'a',
    }));
    await expect(h.execute()).rejects.toThrow(/reappeared/);
  });
  it('detects baseline changes after cleaning only its own canaries', async () => {
    const h = harness();
    const original = h.client.deleteKey.getMockImplementation();
    h.client.deleteKey.mockImplementation(async key => {
      await original(key);
      if (key.guid === B) h.resources.splice(h.resources.findIndex(k => k.guid === APP), 1);
    });
    await expect(h.execute()).rejects.toThrow(/inventory changed/);
    expect(h.state.evidence.baselineUnchanged).toBe(false);
    expect(h.client.deleteKey.mock.calls.map(([key]) => key.guid)).toEqual([A, B]);
  });
});

describe('metadata checkpoints', () => {
  it('rejects arbitrary data and wrong-run/path injection without reflecting values', () => {
    const state = createState(context, [], RUN);
    expect(validateState(state, RUN)).toBe(state);
    expect(() => validateState({ ...state, clientsecret: 'sensitive-test-marker' }, RUN)).toThrow(/schema; raw contents withheld/);
    expect(() => validateState(state, A)).toThrow();
    expect(() => validateState({ ...state, keys: { a: '../../foreign', b: null } }, RUN)).toThrow();
    expect(() => keyName('../../foreign', 'a')).toThrow();
  });
  it('rejects completion/cleanup without proof, duplicate key GUIDs, and baseline overlap', () => {
    const state = createState(context, [], RUN);
    expect(() => validateState({ ...state, phase: 'cleaning-up' }, RUN)).toThrow(/inconsistent/);
    expect(() => validateState({ ...state, phase: 'completed' }, RUN)).toThrow(/inconsistent/);
    expect(() => validateState({ ...state, keys: { a: A, b: A } }, RUN)).toThrow(/inconsistent/);
    expect(() => validateState({ ...state, keys: { a: A, b: null }, baseline: [A] }, RUN)).toThrow(/inconsistent/);
    expect(() => validateState({ ...state, pending: { action: 'create', role: 'a', jobPath: 'https://attacker.invalid' } }, RUN)).toThrow(/pending operation/);
  });
  it('writes only metadata atomically and releases its local run lock', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'credential-rotation-test-'));
    try {
      const store = stateStore(directory);
      const state = createState(context, [binding(EXISTING, 'existing')], RUN);
      await store.locked(RUN, async () => {
        store.save(state);
        await expect(store.locked(RUN, async () => {})).rejects.toThrow(/Run is locked/);
      });
      expect(store.read(RUN)).toEqual(state);
      expect(readdirSync(directory)).toEqual([`${RUN}.json`]);
      expect(readFileSync(join(directory, `${RUN}.json`), 'utf8')).not.toMatch(/clientsecret|access_token|canary-test-only/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
