import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
const { readRecord, createTransport } = vi.hoisted(() => ({ readRecord: vi.fn(), createTransport: vi.fn() }));
vi.mock('../../packages/core/credstore.js', () => ({ readSecretRecord: readRecord }));
vi.mock('../../srv/lib/secret-resolver.js', () => import('../../packages/core/secret-resolver.js'));
vi.mock('nodemailer', () => ({ createTransport, default: { createTransport } }));
vi.mock('@sap/cds', () => ({ default: { log: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }), entities: () => { throw new Error('Database disabled'); } } }));
vi.mock('@sap/xsenv', () => ({ default: { loadEnv: vi.fn(), serviceCredentials: () => { throw new Error('Bindings disabled'); } } }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
import * as resolver from '../../packages/core/secret-resolver.js';
import { withCachedInstallationToken, withGithubToken, githubTokenSnapshot, invalidateInstallationToken, _resetForTests as resetApp, _primeForTests as primeApp } from '../../srv/lib/github-app-token.js';
import { withCachedMailTransport, mailTransportSnapshot, _resetForTests as resetMail, _getTransporterForTests } from '../../srv/lib/mail-client.js';
const TOKEN = 'fixture-cached-installation-token', NEW = 'fixture-new-token', PASSWORD = 'fixture-private-smtp-password';
let clock;
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  resolver._resetForTests(); resetApp(); resetMail(); readRecord.mockReset(); createTransport.mockReset();
  clock = Date.parse('2026-11-30T12:00:00.000Z'); vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.stubEnv('USE_GITHUB_APP', 'true'); for (const alias of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_FROM', 'SMTP_PASS']) vi.stubEnv(alias, '');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
  readRecord.mockImplementation(async alias => ({ value: ({ SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'fixture', SMTP_FROM: 'from@example.test', SMTP_PASS: PASSWORD })[alias] ?? null, source: { recordId: randomUUID() } }));
  createTransport.mockImplementation(() => ({ sendMail: vi.fn(), verify: vi.fn().mockResolvedValue(true), close: vi.fn() }));
});
afterEach(() => { resetApp(); resetMail(); resolver._resetForTests(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('actual cached installation-token holder access', () => {
  it('uses only the selected token, without config lookup, private-key resolution, mint or fallback', async () => {
    primeApp(TOKEN, clock + 3600000); const epoch = githubTokenSnapshot().cacheEpoch;
    expect(await withCachedInstallationToken(epoch, async (token, metadata) => { expect(token).toBe(TOKEN); expect(metadata.cacheEpoch).toBe(epoch); return true; })).toBe(true);
    expect(readRecord).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled(); expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('rejects missing/wrong/expired token cache before invoking the probe', async () => {
    const probe = vi.fn(); await expect(withCachedInstallationToken(randomUUID(), probe)).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' });
    primeApp(TOKEN, clock + 1000); const epoch = githubTokenSnapshot().cacheEpoch;
    await expect(withCachedInstallationToken(randomUUID(), probe)).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' });
    clock += 1000; await expect(withCachedInstallationToken(epoch, probe)).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' });
    expect(probe).not.toHaveBeenCalled(); expect(readRecord).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('tracks the old cache holder until its late callback settles and rejects after invalidation', async () => {
    primeApp(TOKEN, clock + 3600000); const epoch = githubTokenSnapshot().cacheEpoch, held = deferred(), began = deferred();
    const work = withCachedInstallationToken(epoch, async token => { expect(token).toBe(TOKEN); began.resolve(); await held.promise; return true; });
    await began.promise; invalidateInstallationToken(); primeApp(NEW, clock + 3600000); expect(githubTokenSnapshot().activeUses[0].cacheEpoch).toBe(epoch);
    const rejected = expect(work).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' }); held.resolve(); await rejected; expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('rejects expiry during a callback and keeps failure/metadata private', async () => {
    primeApp(TOKEN, clock + 1000); const epoch = githubTokenSnapshot().cacheEpoch;
    await expect(withCachedInstallationToken(epoch, async () => { clock += 1000; return true; })).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' });
    primeApp(TOKEN, clock + 3600000); await expect(withCachedInstallationToken(githubTokenSnapshot().cacheEpoch, async () => { throw new Error('fixture failure'); })).rejects.toThrow('fixture failure');
    expect(githubTokenSnapshot()).toMatchObject({ activeUses: [], identityVerified: false, poolDrainVerified: false, operationalReady: false });
    expect(JSON.stringify(githubTokenSnapshot())).not.toContain(TOKEN);
  });
  it.each(['token', 'expiry', 'generation', 'signingKey'])('rejects unchanged-epoch %s drift', async field => {
    primeApp(TOKEN, clock + 3600000); const epoch = githubTokenSnapshot().cacheEpoch;
    await expect(withCachedInstallationToken(epoch, async () => {
      const state = globalThis[Symbol.for('com.sap.developers.ims:github-app-token')];
      if (field === 'token') state.token = NEW;
      if (field === 'expiry') state.expiresAt++;
      if (field === 'generation') state.generation++;
      if (field === 'signingKey') state.signingKey = { cacheEpoch: randomUUID(), source: { kind: 'test' } };
      return true;
    })).rejects.toMatchObject({ code: 'TOKEN_CACHE_NOT_CURRENT' });
    expect(githubTokenSnapshot().activeUses).toEqual([]); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('keeps the observed signing-key association from an actual fake mint and copies it defensively', async () => {
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    readRecord.mockImplementation(async alias => ({ value: ({ TUTORIALS_APP_ID: '123', TUTORIALS_APP_INSTALLATION_ID: '456', TUTORIALS_APP_PRIVATE_KEY: pem })[alias], source: { kind: 'credstore', recordId: randomUUID() } }));
    globalThis.fetch.mockResolvedValue({ ok: true, json: async () => ({ token: TOKEN, expires_at: new Date(clock + 3600000).toISOString() }) });
    // Warm configuration imports serially, leaving the installation-token cache cold.
    await resolver.resolveSecret('TUTORIALS_APP_ID'); await resolver.resolveSecret('TUTORIALS_APP_INSTALLATION_ID');
    await withGithubToken('GITHUB_DISPATCH_TOKEN', async () => true); const snapshot = githubTokenSnapshot();
    expect(snapshot.signingKey.source.kind).toBe('credstore'); readRecord.mockClear(); globalThis.fetch.mockClear();
    await withCachedInstallationToken(snapshot.cacheEpoch, async (token, metadata) => {
      expect(token).toBe(TOKEN); expect(metadata.signingKey).toEqual(snapshot.signingKey);
      metadata.signingKey.source.recordId = 'changed';
    });
    expect(githubTokenSnapshot().signingKey).toEqual(snapshot.signingKey);
    expect(readRecord).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('counts concurrent callbacks independently until both settle', async () => {
    primeApp(TOKEN, clock + 3600000); const epoch = githubTokenSnapshot().cacheEpoch, first = deferred(), second = deferred();
    const a = withCachedInstallationToken(epoch, () => first.promise), b = withCachedInstallationToken(epoch, () => second.promise);
    expect(githubTokenSnapshot().activeUses[0].count).toBe(2); first.resolve(true); await a;
    expect(githubTokenSnapshot().activeUses[0].count).toBe(1); second.resolve(true); await b; expect(githubTokenSnapshot().activeUses).toEqual([]);
  });
  it('rejects invalid callbacks before cache access', async () => {
    await expect(withCachedInstallationToken(randomUUID(), null)).rejects.toThrow(TypeError);
    expect(readRecord).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('actual cached SMTP transport holder access', () => {
  it('uses the existing selected transport without resolver lookup, reconstruction or automatic verify/send/close', async () => {
    const transport = await _getTransporterForTests(), state = mailTransportSnapshot(); readRecord.mockClear(); createTransport.mockClear();
    expect(await withCachedMailTransport(state.transportEpoch, async (selected, metadata) => { expect(selected).toBe(transport); expect(metadata.sources).toEqual(state.sources); return true; })).toBe(true);
    expect(readRecord).not.toHaveBeenCalled(); expect(createTransport).not.toHaveBeenCalled(); expect(transport.verify).not.toHaveBeenCalled(); expect(transport.sendMail).not.toHaveBeenCalled(); expect(transport.close).not.toHaveBeenCalled();
  });
  it('rejects missing/wrong/expired transports without rebuilding or falling back to bindings', async () => {
    const probe = vi.fn(); await expect(withCachedMailTransport(randomUUID(), probe)).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' });
    await _getTransporterForTests(); const epoch = mailTransportSnapshot().transportEpoch; readRecord.mockClear(); createTransport.mockClear();
    await expect(withCachedMailTransport(randomUUID(), probe)).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' });
    clock += 300000; await expect(withCachedMailTransport(epoch, probe)).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' });
    expect(probe).not.toHaveBeenCalled(); expect(readRecord).not.toHaveBeenCalled(); expect(createTransport).not.toHaveBeenCalled();
  });
  it('keeps the old holder while a new transport is constructed, then rejects its late result', async () => {
    const transport = await _getTransporterForTests(), epoch = mailTransportSnapshot().transportEpoch, held = deferred(), began = deferred();
    const work = withCachedMailTransport(epoch, async selected => { expect(selected).toBe(transport); began.resolve(); await held.promise; return true; });
    await began.promise; clock += 300001; await _getTransporterForTests(); expect(mailTransportSnapshot().activeSends[0].transportEpoch).toBe(epoch);
    const rejected = expect(work).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' }); held.resolve(); await rejected;
    expect(mailTransportSnapshot().activeSends).toEqual([]); expect(transport.close).not.toHaveBeenCalled();
  });
  it('returns defensive observations, cleans up failed callbacks and never declares auth/pool/SMTP delivery proof', async () => {
    await _getTransporterForTests(); const epoch = mailTransportSnapshot().transportEpoch;
    await withCachedMailTransport(epoch, async (_transport, metadata) => { metadata.sources.SMTP_PASS.source.recordId = 'changed'; });
    expect(mailTransportSnapshot().sources.SMTP_PASS.source.recordId).not.toBe('changed');
    await expect(withCachedMailTransport(epoch, async () => { throw new Error('fixture failure'); })).rejects.toThrow('fixture failure');
    expect(mailTransportSnapshot()).toMatchObject({ activeSends: [], poolDrainVerified: false, identityVerified: false, operationalReady: false });
    expect(JSON.stringify(mailTransportSnapshot())).not.toContain(PASSWORD);
  });
  it.each(['transport', 'from', 'resolutionTime', 'generation', 'sourceKind', 'sources'])('rejects unchanged-epoch %s drift', async field => {
    await _getTransporterForTests(); const epoch = mailTransportSnapshot().transportEpoch; readRecord.mockClear(); createTransport.mockClear();
    await expect(withCachedMailTransport(epoch, async () => {
      const state = globalThis[Symbol.for('com.sap.developers.ims:mail-client')];
      if (field === 'transport') state.transporter = {};
      if (field === 'from') state.fromAddress = 'changed@example.test';
      if (field === 'resolutionTime') state.resolvedAt++;
      if (field === 'generation') state.generation++;
      if (field === 'sourceKind') state.sourceKind = 'unknown';
      if (field === 'sources') state.transportSources.SMTP_PASS.source.recordId = randomUUID();
      return true;
    })).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' });
    expect(mailTransportSnapshot().activeSends).toEqual([]); expect(readRecord).not.toHaveBeenCalled(); expect(createTransport).not.toHaveBeenCalled();
  });
  it('rejects expiry during a callback', async () => {
    await _getTransporterForTests(); const epoch = mailTransportSnapshot().transportEpoch;
    await expect(withCachedMailTransport(epoch, async () => { clock += 300000; return true; })).rejects.toMatchObject({ code: 'TRANSPORT_CACHE_NOT_CURRENT' });
    expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('counts concurrent callbacks independently until both settle', async () => {
    await _getTransporterForTests(); const epoch = mailTransportSnapshot().transportEpoch, first = deferred(), second = deferred();
    const a = withCachedMailTransport(epoch, () => first.promise), b = withCachedMailTransport(epoch, () => second.promise);
    expect(mailTransportSnapshot().activeSends[0].count).toBe(2); first.resolve(true); await a;
    expect(mailTransportSnapshot().activeSends[0].count).toBe(1); second.resolve(true); await b; expect(mailTransportSnapshot().activeSends).toEqual([]);
  });
  it('rejects invalid callbacks before cache access', async () => {
    await expect(withCachedMailTransport(randomUUID(), null)).rejects.toThrow(TypeError);
    expect(readRecord).not.toHaveBeenCalled(); expect(createTransport).not.toHaveBeenCalled();
  });
});
