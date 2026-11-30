import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportPKCS8, jwtVerify } from 'jose';
const { readRecord } = vi.hoisted(() => ({ readRecord: vi.fn() }));
vi.mock('../../packages/core/credstore.js', () => ({ readSecretRecord: readRecord }));
vi.mock('../../srv/lib/secret-resolver.js', () => import('../../packages/core/secret-resolver.js'));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
import * as resolver from '../../packages/core/secret-resolver.js';
import { getInstallationToken, withGithubToken, githubTokenSnapshot, invalidateInstallationToken, _resetForTests as resetApp, _primeForTests as primeApp } from '../../srv/lib/github-app-token.js';

const PRIVATE = 'TUTORIALS_APP_PRIVATE_KEY', OLD_ID = randomUUID(), NEW_ID = randomUUID();
const OLD_TOKEN = 'fixture-old-installation-token', NEW_TOKEN = 'fixture-new-installation-token';
let oldKey, newKey, oldPem, newPem;
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function response(token) { return { token, expires_at: new Date(Date.now() + 3600000).toISOString() }; }
beforeAll(async () => {
  oldKey = await generateKeyPair('RS256', { extractable: true }); newKey = await generateKeyPair('RS256', { extractable: true });
  oldPem = await exportPKCS8(oldKey.privateKey); newPem = await exportPKCS8(newKey.privateKey);
});
beforeEach(async () => {
  resolver._resetForTests(); resetApp(); readRecord.mockReset();
  vi.stubEnv('USE_GITHUB_APP', 'true'); vi.stubEnv(PRIVATE, '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
  readRecord.mockImplementation(async alias => ({ value: alias === PRIVATE ? oldPem : alias === 'TUTORIALS_APP_ID' ? '123' : '789', source: { recordId: OLD_ID, value: 'fixture-private-payload', bindingIdentityVerified: true } }));
  // Serial fake source config avoids the existing Vitest cold dynamic-import
  // mock race; the installation-token cache remains cold for mint tests.
  for (const alias of ['TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID', PRIVATE]) await resolver.resolveSecret(alias);
});
afterEach(() => { resetApp(); resolver._resetForTests(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('actual App signing-key mint lifetime and token/source association', () => {
  it('holds the old signing entry through signing/exchange body and keeps its association after source invalidation', async () => {
    const began = deferred(), body = deferred();
    vi.mocked(globalThis.fetch).mockImplementation(async (url, options) => {
      expect(url).toBe('https://api.github.com/app/installations/789/access_tokens');
      const { payload, protectedHeader } = await jwtVerify(options.headers.Authorization.slice(7), oldKey.publicKey);
      expect(protectedHeader.alg).toBe('RS256'); expect(payload.iss).toBe('123'); expect(payload.exp - payload.iat).toBeLessThanOrEqual(600);
      began.resolve(); return { ok: true, status: 201, json: () => body.promise };
    });
    const mint = getInstallationToken(); await began.promise;
    const old = resolver.secretResolutionSnapshot(PRIVATE).activeUses[0]; expect(old.count).toBe(1); expect(githubTokenSnapshot().pendingMints).toBe(1);
    resolver.invalidateSecret(PRIVATE); readRecord.mockResolvedValue({ value: newPem, source: { recordId: NEW_ID } }); await resolver.resolveSecret(PRIVATE);
    expect(resolver.secretResolutionSnapshot(PRIVATE).cacheEpoch).not.toBe(old.cacheEpoch);
    expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses[0].cacheEpoch).toBe(old.cacheEpoch);
    body.resolve(response(OLD_TOKEN)); expect(await mint).toBe(OLD_TOKEN); expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses).toEqual([]);
    expect(githubTokenSnapshot().signingKey).toEqual({ cacheEpoch: old.cacheEpoch, source: old.source });
    expect(githubTokenSnapshot()).toMatchObject({ identityVerified: false, poolDrainVerified: false, operationalReady: false });
    expect(await withGithubToken('GITHUB_DISPATCH_TOKEN', async (_token, metadata) => metadata.signingKey.cacheEpoch)).toBe(old.cacheEpoch);
  });
  it('keeps old token-use association while a new signing source produces a different cached token', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json(response(OLD_TOKEN))); await getInstallationToken();
    const held = deferred(), began = deferred();
    const use = withGithubToken('GITHUB_DISPATCH_TOKEN', async (_token, metadata) => { began.resolve(metadata); await held.promise; });
    const old = await began.promise; invalidateInstallationToken(); resolver.invalidateSecret(PRIVATE);
    readRecord.mockResolvedValue({ value: newPem, source: { recordId: NEW_ID } }); await resolver.resolveSecret(PRIVATE);
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, options) => {
      await jwtVerify(options.headers.Authorization.slice(7), newKey.publicKey); return Response.json(response(NEW_TOKEN));
    });
    expect(await getInstallationToken()).toBe(NEW_TOKEN);
    const state = githubTokenSnapshot(); expect(state.signingKey.source.recordId).toBe(NEW_ID);
    expect(state.activeUses[0].signingKey.cacheEpoch).toBe(old.signingKey.cacheEpoch); expect(state.signingKey.cacheEpoch).not.toBe(old.signingKey.cacheEpoch);
    held.resolve(); await use; expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('retains signing-key use for every concurrent mint until its own body finishes', async () => {
    const one = deferred(), two = deferred(), began = deferred(); let calls = 0;
    // Capture each response's own body promise, not the later shared call count.
    vi.mocked(globalThis.fetch).mockImplementation(async () => { const number = ++calls; if (number === 2) began.resolve(); return { ok: true, json: () => number === 1 ? one.promise : two.promise }; });
    const a = getInstallationToken(), b = getInstallationToken(); await began.promise;
    expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses[0].count).toBe(2);
    // Concurrent RSA signing does not promise request order for caller a vs b.
    one.resolve(response(OLD_TOKEN)); expect(await Promise.race([a, b])).toBe(OLD_TOKEN);
    expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses[0].count).toBe(1);
    two.resolve(response(NEW_TOKEN)); await Promise.all([a, b]); expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses).toEqual([]);
  });
  it('cleans up the key lifetime and fails open on body failure without private diagnostics', async () => {
    const began = deferred(), body = deferred();
    vi.mocked(globalThis.fetch).mockImplementation(async () => { began.resolve(); return { ok: true, json: () => body.promise }; });
    const mint = getInstallationToken(); await began.promise; expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses[0].count).toBe(1);
    body.reject(new Error('fixture-private-body')); expect(await mint).toBeNull();
    expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses).toEqual([]); expect(githubTokenSnapshot()).toMatchObject({ pendingMints: 0, signingKey: null });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('fixture-private-body');
  });
  it('keeps primed/older token provenance unknown and does not re-read a hot token signing key', async () => {
    primeApp(OLD_TOKEN, Date.now() + 3600000); const before = readRecord.mock.calls.length;
    expect(await getInstallationToken()).toBe(OLD_TOKEN); expect(githubTokenSnapshot().signingKey).toBeNull(); expect(readRecord).toHaveBeenCalledTimes(before);
    expect(resolver.secretResolutionSnapshot(PRIVATE).activeUses).toEqual([]); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('returns defensive metadata with no key, token, JWT or value-derived fingerprint', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json(response(OLD_TOKEN))); await getInstallationToken();
    const state = githubTokenSnapshot(), encoded = JSON.stringify(state);
    expect(encoded).not.toContain(oldPem); expect(encoded).not.toContain(OLD_TOKEN); expect(encoded).not.toContain('fixture-private-payload');
    state.signingKey.source.recordId = NEW_ID; expect(githubTokenSnapshot().signingKey.source.recordId).toBe(OLD_ID);
  });
});
