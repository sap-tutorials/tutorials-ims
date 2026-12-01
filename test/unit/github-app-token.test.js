import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPair, exportPKCS8, jwtVerify, importSPKI, exportSPKI } from 'jose';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import * as imageSecrets from '../../packages/core/secret-resolver.js';
const require = createRequire(import.meta.url);
const { createGithubTokenResolver } = require('../../packages/core/github-app-token.cjs');

// secret-resolver is the only dependency — mock it so no credstore/env needed.
vi.mock('../../srv/lib/secret-resolver.js', () => {
  const resolveSecret = vi.fn();
  return { resolveSecret, withResolvedSecret: async (alias, action, opts) => action(await resolveSecret(alias, opts), { cacheEpoch: null, source: null }) };
});
import { resolveSecret } from '../../srv/lib/secret-resolver.js';
import {
  getInstallationToken, resolveGithubToken,
  invalidateInstallationToken, _resetForTests,
} from '../../srv/lib/github-app-token.js';

let publicPem, privatePem;
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; vi.useRealTimers(); vi.restoreAllMocks(); imageSecrets._resetForTests(); });
beforeEach(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  publicPem = await exportSPKI(publicKey);
  privatePem = await exportPKCS8(privateKey);
  _resetForTests();
  resolveSecret.mockReset();
  delete process.env.USE_GITHUB_APP;
});

function primeAppCreds() {
  resolveSecret.mockImplementation(async (alias) => {
    if (alias === 'TUTORIALS_APP_ID') return '123456';
    if (alias === 'TUTORIALS_APP_INSTALLATION_ID') return '789';
    if (alias === 'TUTORIALS_APP_PRIVATE_KEY') return privatePem;
    return null;
  });
}

it('mints an installation token with a correctly-signed RS256 App JWT', async () => {
  primeAppCreds();
  let sentAuthHeader, sentUrl;
  global.fetch = vi.fn(async (url, init) => {
    sentUrl = url; sentAuthHeader = init.headers.Authorization;
    return { ok: true, status: 201, json: async () => ({
      token: 'ghs_installationtoken', expires_at: new Date(Date.now() + 3600_000).toISOString(),
    }) };
  });

  const tok = await getInstallationToken();
  expect(tok).toBe('ghs_installationtoken');
  expect(sentUrl).toBe('https://api.github.com/app/installations/789/access_tokens');

  const jwt = sentAuthHeader.replace('Bearer ', '');
  const pub = await importSPKI(publicPem, 'RS256');
  const { payload, protectedHeader } = await jwtVerify(jwt, pub);
  expect(protectedHeader.alg).toBe('RS256');
  expect(payload.iss).toBe('123456');
  expect(payload.exp - payload.iat).toBeLessThanOrEqual(600);
});

// #1154 field bug: GitHub App private keys download in PKCS#1 format
// (RSA PEM label). jose's importPKCS8 only accepts
// PKCS#8, so the runtime mint failed-open to the PAT on the real key.
// The module must accept BOTH formats. This test uses a real PKCS#1 key
// (as GitHub delivers) and asserts a valid JWT is still minted + verifiable.
it('mints from a PKCS#1 (BEGIN RSA PRIVATE KEY) key as GitHub delivers it', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },   // GitHub's format
  });
  expect(privateKey.startsWith('-----BEGIN RSA PRIVATE KEY-----')).toBe(true);
  resolveSecret.mockImplementation(async (alias) => {
    if (alias === 'TUTORIALS_APP_ID') return '123456';
    if (alias === 'TUTORIALS_APP_INSTALLATION_ID') return '789';
    if (alias === 'TUTORIALS_APP_PRIVATE_KEY') return privateKey;
    return null;
  });
  let sentAuthHeader;
  global.fetch = vi.fn(async (url, init) => {
    sentAuthHeader = init.headers.Authorization;
    return { ok: true, status: 201, json: async () => ({
      token: 'ghs_pkcs1', expires_at: new Date(Date.now() + 3600_000).toISOString(),
    }) };
  });

  const tok = await getInstallationToken();
  expect(tok).toBe('ghs_pkcs1');   // fails (null) before the fix — mint threw + fell open
  const jwt = sentAuthHeader.replace('Bearer ', '');
  const pub = await importSPKI(publicKey, 'RS256');
  const { payload, protectedHeader } = await jwtVerify(jwt, pub);
  expect(protectedHeader.alg).toBe('RS256');
  expect(payload.iss).toBe('123456');
});

// #1154 field bug #2: the admin Secrets UI collapsed the pasted PEM's
// newlines to spaces, so the stored value is a single line
// containing PEM markers and the base64 body on one line.
// OpenSSL's createPrivateKey then throws DECODER routines::unsupported.
// The module must reconstruct a valid multi-line PEM from the mangled form.
it('mints from a whitespace-mangled single-line PEM (admin-UI newline stripping)', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  // Reproduce exactly what was stored: all newlines → single spaces.
  const mangled = privateKey.replace(/\r?\n/g, ' ').trim();
  expect(mangled.includes('\n')).toBe(false);
  resolveSecret.mockImplementation(async (alias) => {
    if (alias === 'TUTORIALS_APP_ID') return '123456';
    if (alias === 'TUTORIALS_APP_INSTALLATION_ID') return '789';
    if (alias === 'TUTORIALS_APP_PRIVATE_KEY') return mangled;
    return null;
  });
  let sentAuthHeader;
  global.fetch = vi.fn(async (url, init) => {
    sentAuthHeader = init.headers.Authorization;
    return { ok: true, status: 201, json: async () => ({
      token: 'ghs_mangled', expires_at: new Date(Date.now() + 3600_000).toISOString(),
    }) };
  });

  const tok = await getInstallationToken();
  expect(tok).toBe('ghs_mangled');   // null before the fix — createPrivateKey threw
  const jwt = sentAuthHeader.replace('Bearer ', '');
  const pub = await importSPKI(publicKey, 'RS256');
  const { payload } = await jwtVerify(jwt, pub);
  expect(payload.iss).toBe('123456');
});

it('caches the token — second call within TTL does not re-POST', async () => {
  primeAppCreds();
  const fetchMock = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({
    token: 'ghs_cached', expires_at: new Date(Date.now() + 3600_000).toISOString(),
  }) }));
  global.fetch = fetchMock;
  await getInstallationToken();
  await getInstallationToken();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('re-mints when cached token is within 5 min of expiry', async () => {
  primeAppCreds();
  const fetchMock = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({
    token: 'ghs_fresh', expires_at: new Date(Date.now() + 3600_000).toISOString(),
  }) }));
  global.fetch = fetchMock;
  await getInstallationToken();
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 55 * 60 * 1000);
  const tok = await getInstallationToken();
  expect(tok).toBe('ghs_fresh');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('fails open to null on non-2xx', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => ({ ok: false, status: 403, text: async () => 'forbidden' }));
  expect(await getInstallationToken()).toBeNull();
});

it('fails open to null when App creds are missing', async () => {
  resolveSecret.mockResolvedValue(null);
  global.fetch = vi.fn();
  expect(await getInstallationToken()).toBeNull();
  expect(global.fetch).not.toHaveBeenCalled();
});

it('resolveGithubToken returns PAT (no mint) when USE_GITHUB_APP is off', async () => {
  resolveSecret.mockImplementation(async (a) => a === 'MY_PAT' ? 'pat-value' : null);
  global.fetch = vi.fn();
  const tok = await resolveGithubToken('MY_PAT');
  expect(tok).toBe('pat-value');
  expect(global.fetch).not.toHaveBeenCalled();
});

it('resolveGithubToken prefers App token when USE_GITHUB_APP=true', async () => {
  process.env.USE_GITHUB_APP = 'true';
  primeAppCreds();
  global.fetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({
    token: 'ghs_app', expires_at: new Date(Date.now() + 3600_000).toISOString(),
  }) }));
  expect(await resolveGithubToken('TUTORIALS_GITHUB_TOKEN')).toBe('ghs_app');
});

it('resolveGithubToken falls back to PAT when App token is null even with flag on', async () => {
  process.env.USE_GITHUB_APP = 'true';
  resolveSecret.mockImplementation(async (a) => a === 'TUTORIALS_GITHUB_TOKEN' ? 'pat-fallback' : null);
  global.fetch = vi.fn();   // creds missing → getInstallationToken returns null without fetch
  expect(await resolveGithubToken('TUTORIALS_GITHUB_TOKEN')).toBe('pat-fallback');
});

const PRIVATE_IMAGE = 'https://raw.githubusercontent.com/sap-tutorials/abap-core-development-Contribution/main/tutorials/slug/image.png';
function imageResolver(env = {}, warn = vi.fn()) {
  return createGithubTokenResolver({ resolveSecret, env, warn });
}
function mintResponse(token = 'ghs_image', expiresIn = 3600_000) {
  return { ok: true, status: 201, json: async () => ({
    token, expires_at: new Date(Date.now() + expiresIn).toISOString(),
  }) };
}

it('scopes image tokens to Contents read and exactly the source repository with no PAT', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => mintResponse());
  expect(await imageResolver().resolveImageGithubToken(PRIVATE_IMAGE)).toBe('ghs_image');
  const init = global.fetch.mock.calls[0][1];
  expect(JSON.parse(init.body)).toEqual({
    repositories: ['abap-core-development-Contribution'], permissions: { contents: 'read' },
  });
  expect(init.redirect).toBe('error');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(resolveSecret.mock.calls.map(([alias]) => alias)).not.toContain('TUTORIALS_GITHUB_TOKEN');
});

it('holds tracked App credential callbacks through the exchange', async () => {
  const active = new Set();
  const tracked = vi.fn(async (alias, action) => {
    active.add(alias);
    try { return await action({ TUTORIALS_APP_ID: '123', TUTORIALS_APP_INSTALLATION_ID: '456',
      TUTORIALS_APP_PRIVATE_KEY: privatePem }[alias]); } finally { active.delete(alias); }
  });
  global.fetch = vi.fn(async () => {
    expect(active.size).toBe(3);
    return mintResponse();
  });
  const resolver = createGithubTokenResolver({ resolveSecret, withResolvedSecret: tracked, env: {}, warn: vi.fn() });
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('ghs_image');
  expect(active.size).toBe(0);
  expect(tracked).toHaveBeenCalledTimes(3);
  expect(resolveSecret).not.toHaveBeenCalled();
});

it.each(['success', 'body-failure'])('tracks the real image signing-key epoch until body completion after rotation: %s', async outcome => {
  imageSecrets._resetForTests();
  imageSecrets._primeForTests('TUTORIALS_APP_ID', '123');
  imageSecrets._primeForTests('TUTORIALS_APP_INSTALLATION_ID', '456');
  imageSecrets._primeForTests('TUTORIALS_APP_PRIVATE_KEY', privatePem);
  let signalStarted, finishBody, failBody;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const body = new Promise((resolve, reject) => { finishBody = resolve; failBody = reject; });
  global.fetch = vi.fn(async () => { signalStarted(); return { ok: true, json: () => body }; });
  const resolver = createGithubTokenResolver({ resolveSecret: imageSecrets.resolveSecret,
    withResolvedSecret: imageSecrets.withResolvedSecret, env: {}, warn: vi.fn() });
  const pending = resolver.resolveImageGithubToken(PRIVATE_IMAGE);
  await started;
  const held = imageSecrets.secretResolutionSnapshot('TUTORIALS_APP_PRIVATE_KEY');
  expect(held.activeUses).toHaveLength(1);
  expect(held.untrackedResolutions).toBe(0);
  imageSecrets.invalidateSecret('TUTORIALS_APP_PRIVATE_KEY');
  invalidateInstallationToken();
  expect(imageSecrets.secretResolutionSnapshot('TUTORIALS_APP_PRIVATE_KEY').activeUses[0].cacheEpoch)
    .toBe(held.activeUses[0].cacheEpoch);
  if (outcome === 'success') finishBody({ token: 'stale-token', expires_at: new Date(Date.now() + 3600000).toISOString() });
  else failBody(new Error('private-response-body'));
  expect(await pending).toBeNull();
  expect(imageSecrets.secretResolutionSnapshot('TUTORIALS_APP_PRIVATE_KEY').activeUses).toEqual([]);
});

it('never reuses a builder write token or another repository image token', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => mintResponse(`token-${global.fetch.mock.calls.length}`));
  expect(await getInstallationToken()).toBe('token-1');
  const resolver = imageResolver();
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('token-2');
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE.replace('abap-core-development-Contribution', 'other-Contribution'))).toBe('token-3');
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('token-2');
  expect(global.fetch).toHaveBeenCalledTimes(3);
});

it('coalesces concurrent image requests and refreshes five minutes before expiry', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => mintResponse(`token-${global.fetch.mock.calls.length}`));
  const resolver = imageResolver();
  expect(await Promise.all(Array.from({ length: 22 }, () => resolver.resolveImageGithubToken(PRIVATE_IMAGE))))
    .toEqual(Array(22).fill('token-1'));
  expect(global.fetch).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 55 * 60 * 1000);
  expect(await Promise.all(Array.from({ length: 22 }, () => resolver.resolveImageGithubToken(PRIVATE_IMAGE))))
    .toEqual(Array(22).fill('token-2'));
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('observes changed App credentials on cache hits, including another runtime copy', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => mintResponse(`token-${global.fetch.mock.calls.length}`));
  expect(await imageResolver().resolveImageGithubToken(PRIVATE_IMAGE)).toBe('token-1');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  privatePem = privateKey;
  expect(await imageResolver().resolveImageGithubToken(PRIVATE_IMAGE)).toBe('token-2');
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('invalidating App credentials discards in-flight mint results across consumers', async () => {
  primeAppCreds();
  let finishExchange;
  let exchangeStarted;
  const started = new Promise(resolve => { exchangeStarted = resolve; });
  global.fetch = vi.fn(() => { exchangeStarted(); return new Promise(resolve => { finishExchange = resolve; }); });
  const resolver = imageResolver();
  const pending = resolver.resolveImageGithubToken(PRIVATE_IMAGE);
  await started;
  invalidateInstallationToken();
  finishExchange(mintResponse('old-key-token'));
  expect(await pending).toBeNull();
  global.fetch = vi.fn(async () => mintResponse('new-key-token'));
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('new-key-token');
});

it('rejects removed credentials rather than serving a cached token', async () => {
  primeAppCreds();
  global.fetch = vi.fn(async () => mintResponse());
  const resolver = imageResolver();
  await resolver.resolveImageGithubToken(PRIVATE_IMAGE);
  resolveSecret.mockResolvedValue(null);
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('does not reuse an expired token when its refresh exchange fails', async () => {
  primeAppCreds();
  global.fetch = vi.fn().mockResolvedValueOnce(mintResponse())
    .mockResolvedValueOnce({ ok: false, status: 503 });
  const resolver = imageResolver();
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('ghs_image');
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 60 * 60 * 1000);
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('invalid image mode fails without resolving any credential', async () => {
  expect(await imageResolver({ IMG_GITHUB_AUTH_MODE: 'typo' }).resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
  expect(resolveSecret).not.toHaveBeenCalled();
});

it('App failure never implicitly resolves a PAT; explicit fallback and rollback do', async () => {
  resolveSecret.mockImplementation(async alias => alias === 'TUTORIALS_GITHUB_TOKEN' ? 'rollback-pat' : null);
  global.fetch = vi.fn();
  expect(await imageResolver().resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
  expect(resolveSecret.mock.calls.map(([alias]) => alias)).not.toContain('TUTORIALS_GITHUB_TOKEN');
  expect(await imageResolver({ IMG_GITHUB_AUTH_MODE: 'app-with-pat-fallback' }).resolveImageGithubToken(PRIVATE_IMAGE)).toBe('rollback-pat');
  resolveSecret.mockClear();
  expect(await imageResolver({ IMG_GITHUB_AUTH_MODE: 'pat' }).resolveImageGithubToken(PRIVATE_IMAGE)).toBe('rollback-pat');
  expect(resolveSecret).toHaveBeenCalledTimes(1);
  expect(global.fetch).not.toHaveBeenCalled();
});

it('explicit fallback also handles a failed App exchange without exposing its body', async () => {
  primeAppCreds();
  const appCreds = resolveSecret.getMockImplementation();
  resolveSecret.mockImplementation(alias => alias === 'IMAGE_PAT' ? 'pat' : appCreds(alias));
  const warn = vi.fn();
  const text = vi.fn(async () => 'secret-token-and-key');
  global.fetch = vi.fn(async () => ({ ok: false, status: 401, text }));
  expect(await imageResolver({ IMG_GITHUB_AUTH_MODE: 'app-with-pat-fallback' }, warn)
    .resolveImageGithubToken(PRIVATE_IMAGE, { tokenAlias: 'IMAGE_PAT' })).toBe('pat');
  expect(warn).toHaveBeenCalledWith('[github-app-token] Installation-token exchange HTTP 401');
  expect(text).not.toHaveBeenCalled();
});

it.each([null, 'invalid', new Date(Date.now() + 60000).toISOString()])('rejects missing, invalid or already-expiring expires_at: %s', async expiry => {
  primeAppCreds();
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ token: 'tok', expires_at: expiry }) }));
  expect(await imageResolver().resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
});

it('mint exceptions report a safe diagnostic and allow a later retry', async () => {
  primeAppCreds();
  const warn = vi.fn();
  global.fetch = vi.fn().mockRejectedValueOnce(new Error('private-key-or-token')).mockResolvedValueOnce(mintResponse());
  const resolver = imageResolver({}, warn);
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBeNull();
  expect(warn.mock.calls.flat().join(' ')).not.toContain('private-key-or-token');
  expect(await resolver.resolveImageGithubToken(PRIVATE_IMAGE)).toBe('ghs_image');
});

it.each([
  'https://raw.githubusercontent.com/another-org/repo/main/file.png',
  'http://raw.githubusercontent.com/sap-tutorials/repo/main/file.png',
  'https://github.com/sap-tutorials/repo/main/file.png',
  'https://raw.githubusercontent.com/sap-tutorials/repo',
  'https://raw.githubusercontent.com:8443/sap-tutorials/repo/main/file.png',
  'https://user:password@raw.githubusercontent.com/sap-tutorials/repo/main/file.png',
])('does not resolve credentials for unsupported sources: %s', async url => {
  global.fetch = vi.fn();
  expect(await imageResolver().resolveImageGithubToken(url)).toBeNull();
  expect(resolveSecret).not.toHaveBeenCalled();
  expect(global.fetch).not.toHaveBeenCalled();
});
