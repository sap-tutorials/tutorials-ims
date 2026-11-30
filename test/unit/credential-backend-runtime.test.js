import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportPKCS8 } from 'jose';
import { buildSync } from 'esbuild';

const { readRecord, raise } = vi.hoisted(() => ({ readRecord: vi.fn(), raise: vi.fn().mockResolvedValue({}) }));
vi.mock('../../packages/core/credstore.js', () => ({ readSecretRecord: readRecord }));
vi.mock('../../srv/lib/secret-resolver.js', () => import('../../packages/core/secret-resolver.js'));
vi.mock('../../srv/lib/runtime-config/tenant-settings.js', () => ({ resolveTenantSettings: vi.fn().mockResolvedValue({ rebuildTargetEnv: 'dev' }) }));
vi.mock('../../srv/lib/alerting.js', () => ({ raise }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
import * as resolver from '../../packages/core/secret-resolver.js';
import { withGithubToken, githubTokenSnapshot, getInstallationToken, invalidateInstallationToken, _resetForTests as resetApp, _primeForTests as primeApp } from '../../srv/lib/github-app-token.js';
import { scheduleRebuild, _resetForTests as resetRebuild } from '../../srv/lib/rebuild-trigger.js';

const ALIAS = 'GITHUB_DISPATCH_TOKEN', KEY = 'fixture-private-pat', APP = 'fixture-private-app-token', NEW = 'fixture-replacement-token', ID = randomUUID();
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function record(value, id = ID) { return { value, source: { recordId: id, value: KEY, bindingIdentityVerified: true } }; }
function tick() { return new Promise(resolve => setImmediate(resolve)); }
beforeEach(() => {
  resolver._resetForTests(); resetApp(); resetRebuild({ debounceMs: 1 }); readRecord.mockReset(); raise.mockClear();
  readRecord.mockImplementation(async alias => alias === ALIAS ? record(KEY) : null);
  vi.stubEnv(ALIAS, ''); vi.stubEnv('USE_GITHUB_APP', 'false');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
  vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { resetRebuild(); resetApp(); resolver._resetForTests(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('current-source backend resolver and selected GitHub token lifetimes', () => {
  it('preserves cache/value semantics while exposing only opaque unverified source metadata', async () => {
    expect(await resolver.resolveSecret(ALIAS)).toBe(KEY); expect(await resolver.resolveSecret(ALIAS)).toBe(KEY);
    expect(readRecord).toHaveBeenCalledOnce(); const state = resolver.secretResolutionSnapshot(ALIAS);
    expect(state.source).toEqual({ kind: 'credstore', namespace: 'tutorials', recordId: ID, bindingIdentityVerified: false });
    expect(state.untrackedResolutions).toBe(2); expect(JSON.stringify(state)).not.toContain(KEY);
    state.source.recordId = randomUUID(); expect(resolver.secretResolutionSnapshot(ALIAS).source.recordId).toBe(ID);
  });
  it('preserves an old active epoch across invalidation and refuses late re-cache', async () => {
    const lookup = deferred(), held = deferred(), began = deferred(); readRecord.mockImplementationOnce(async () => { await lookup.promise; return record(KEY); });
    const work = resolver.withResolvedSecret(ALIAS, async (value, metadata) => { expect(value).toBe(KEY); began.resolve(metadata); await held.promise; });
    expect(resolver.secretResolutionSnapshot(ALIAS).pendingLookups).toBe(1); resolver.invalidateSecret(ALIAS);
    readRecord.mockResolvedValue(record(NEW, randomUUID())); await resolver.resolveSecret(ALIAS); const current = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    lookup.resolve(); const old = await began.promise; const state = resolver.secretResolutionSnapshot(ALIAS);
    expect(state.cacheEpoch).toBe(current); expect(state.activeUses[0].cacheEpoch).toBe(old.cacheEpoch); expect(old.cacheEpoch).not.toBe(current);
    held.resolve(); await work; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
  it('preserves empty-string and env/null fallback differences while hiding private failures', async () => {
    readRecord.mockResolvedValue(record('')); vi.stubEnv(ALIAS, NEW); expect(await resolver.resolveSecret(ALIAS)).toBe('');
    resolver.invalidateSecret(ALIAS); readRecord.mockRejectedValue(new Error(KEY)); expect(await resolver.withResolvedSecret(ALIAS, value => value)).toBe(NEW);
    expect(resolver.secretResolutionSnapshot(ALIAS).source).toMatchObject({ kind: 'env', recordId: null });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(KEY);
    resolver.invalidateSecret(ALIAS); vi.stubEnv(ALIAS, ''); readRecord.mockResolvedValue(null);
    expect(await resolver.resolveSecret(ALIAS)).toBe('');
  });
  it('counts awaited failures/concurrent use and never claims binding or pool proof', async () => {
    await resolver.resolveSecret(ALIAS); const held = deferred(), first = deferred(), second = deferred();
    const a = resolver.withResolvedSecret(ALIAS, async () => { first.resolve(); await held.promise; }); await first.promise;
    const b = resolver.withResolvedSecret(ALIAS, async () => { second.resolve(); await held.promise; throw new Error('fixture failure'); }); await second.promise;
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].count).toBe(2);
    const failure = expect(b).rejects.toThrow('fixture failure'); held.resolve(); await a; await failure;
    expect(resolver.secretResolutionSnapshot(ALIAS)).toMatchObject({ activeUses: [], poolDrainVerified: false, operationalReady: false });
  });
  it('tracks the actual App token, not the PAT alias, through cache invalidation', async () => {
    vi.stubEnv('USE_GITHUB_APP', 'true'); primeApp(APP, Date.now() + 3600000); const held = deferred(), began = deferred();
    const work = withGithubToken(ALIAS, async (token, metadata) => { expect(token).toBe(APP); began.resolve(metadata); await held.promise; });
    const old = await began.promise; expect(old.sourceKind).toBe('github-app-installation-token'); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
    invalidateInstallationToken(); primeApp(NEW, Date.now() + 3600000); expect(await withGithubToken(ALIAS, value => value)).toBe(NEW);
    expect(githubTokenSnapshot().activeUses[0].cacheEpoch).toBe(old.cacheEpoch); expect(githubTokenSnapshot().cacheEpoch).not.toBe(old.cacheEpoch);
    expect(JSON.stringify(githubTokenSnapshot())).not.toContain(APP); held.resolve(); await work; expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('uses the tracked PAT fallback only when App credentials are unavailable', async () => {
    vi.stubEnv('USE_GITHUB_APP', 'true'); const held = deferred(), began = deferred();
    const work = withGithubToken(ALIAS, async (token, metadata) => { expect(token).toBe(KEY); began.resolve(metadata); await held.promise; });
    expect((await began.promise).sourceKind).toBe('resolver'); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].count).toBe(1);
    expect(githubTokenSnapshot().activeUses).toEqual([]); held.resolve(); await work;
  });
  it('does not publish a late pre-invalidation installation mint into the new cache', async () => {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true }), pem = await exportPKCS8(privateKey);
    readRecord.mockImplementation(async alias => record(alias === 'TUTORIALS_APP_PRIVATE_KEY' ? pem : alias === 'TUTORIALS_APP_INSTALLATION_ID' ? '789' : '123'));
    // Prime source config serially to avoid the existing Vitest cold dynamic-import
    // mock race; the installation-token cache under test remains cold.
    for (const alias of ['TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID', 'TUTORIALS_APP_PRIVATE_KEY']) await resolver.resolveSecret(alias);
    const reply = deferred(), began = deferred(); vi.mocked(globalThis.fetch).mockImplementationOnce(async () => { began.resolve(); return reply.promise; });
    const pending = getInstallationToken();
    const step = await Promise.race([began.promise.then(() => 'fetch-started'), pending.then(value => value ? 'returned-token' : 'returned-null')]);
    expect({ step, warnings: vi.mocked(console.warn).mock.calls, aliases: readRecord.mock.calls.map(([alias]) => alias) }).toEqual({ step: 'fetch-started', warnings: [],
      aliases: ['TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID', 'TUTORIALS_APP_PRIVATE_KEY'] });
    invalidateInstallationToken();
    vi.mocked(globalThis.fetch).mockResolvedValue(Response.json({ token: NEW, expires_at: new Date(Date.now() + 3600000).toISOString() }));
    expect(await getInstallationToken()).toBe(NEW); const epoch = githubTokenSnapshot().cacheEpoch;
    reply.resolve(Response.json({ token: APP, expires_at: new Date(Date.now() + 3600000).toISOString() })); expect(await pending).toBe(APP);
    expect(githubTokenSnapshot().cacheEpoch).toBe(epoch); expect(await getInstallationToken()).toBe(NEW);
  });
  it('does not include private App-exchange bodies in diagnostics', async () => {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true }), pem = await exportPKCS8(privateKey);
    readRecord.mockImplementation(async alias => record(alias === 'TUTORIALS_APP_PRIVATE_KEY' ? pem : '123'));
    for (const alias of ['TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID', 'TUTORIALS_APP_PRIVATE_KEY']) await resolver.resolveSecret(alias);
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(APP, { status: 403 })); expect(await getInstallationToken()).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(APP);
  });
  it('captures new fallback exports in a current-source CF-style core bundle without executing it', () => {
    const output = buildSync({ entryPoints: ['packages/core/index.js'], outfile: 'core-check.mjs', bundle: true, platform: 'node', format: 'esm', write: false, metafile: true,
      external: ['@sap/*', '@cap-js/*', '@sap-ai-sdk/*', 'node:*', 'hdb', '@sap/hana-client', 'cheerio'],
      banner: { js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);" } });
    expect(output.metafile.outputs['core-check.mjs'].exports).toEqual(expect.arrayContaining(['withResolvedSecret', 'secretResolutionSnapshot', 'readSecretRecord']));
  });
});

describe('actual debounced backend dispatch use/body boundary', () => {
  it('keeps PAT use active through the real dispatch response body without changing payload/ref', async () => {
    const began = deferred(); let controller; const body = new ReadableStream({ start(value) { controller = value; value.enqueue(new Uint8Array([1])); } });
    vi.mocked(globalThis.fetch).mockImplementation(async (url, options) => {
      expect(url).toContain('/rebuild-content.yml/dispatches'); expect(options.headers.Authorization).toBe(`Bearer ${KEY}`);
      expect(JSON.parse(options.body)).toMatchObject({ ref: 'main', inputs: { environment: 'dev', mode: 'catalog-only' } }); began.resolve(); return new Response(body);
    });
    await scheduleRebuild('fixture', { mode: 'catalog-only' }); await began.promise;
    const old = resolver.secretResolutionSnapshot(ALIAS).activeUses[0]; expect(old.count).toBe(1);
    resolver.invalidateSecret(ALIAS); readRecord.mockResolvedValue(record(NEW, randomUUID())); await resolver.resolveSecret(ALIAS);
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].cacheEpoch).toBe(old.cacheEpoch);
    controller.close(); await tick(); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
  it('wraps App-token dispatch lifetime rather than recording a fictitious PAT consumer', async () => {
    vi.stubEnv('USE_GITHUB_APP', 'true'); primeApp(APP, Date.now() + 3600000); const began = deferred(), body = deferred();
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, options) => { expect(options.headers.Authorization).toBe(`Bearer ${APP}`); began.resolve(); return { ok: true, status: 204, arrayBuffer: () => body.promise }; });
    await scheduleRebuild('fixture'); await began.promise; expect(githubTokenSnapshot().activeUses[0].count).toBe(1);
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]); body.resolve(new ArrayBuffer(0)); await tick(); expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('keeps save fail-open and persists only safe dispatch diagnostics in alerts', async () => {
    const began = deferred(); vi.mocked(globalThis.fetch).mockImplementation(async () => { began.resolve(); return new Response(`Authorization: Bearer ${KEY}`, { status: 403 }); });
    await scheduleRebuild('fixture'); await began.promise; await tick();
    expect(raise).toHaveBeenCalledOnce(); expect(raise.mock.calls[0][0].body).toContain('HTTP 403'); expect(JSON.stringify(raise.mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(KEY); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
});
