import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
const { readRecord } = vi.hoisted(() => ({ readRecord: vi.fn() }));
vi.mock('../../packages/core/credstore.js', () => ({ readSecretRecord: readRecord }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
import * as core from '../../packages/core/secret-resolver.js';
import { createRuntimeProofSession, buildRuntimeCredentialProof } from '../../scripts/lib/credential-runtime-verification.mjs';
const require = createRequire(import.meta.url), approuter = require('../../approuter/lib/credstore-secret.js');
const ALIAS = 'CONTENT_API_KEY', OLD = 'fixture-old-cached-key', NEW = 'fixture-replacement-key';
const NOW = new Date('2026-11-30T12:00:00.000Z'), sessions = new Set();
let clock;
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  core._resetForTests(); approuter._resetForTests(); readRecord.mockReset(); clock = NOW.getTime();
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
  vi.stubEnv('VCAP_SERVICES', ''); vi.stubEnv(ALIAS, NEW);
  readRecord.mockResolvedValue({ value: NEW, source: { recordId: randomUUID() } });
  vi.spyOn(approuter, 'readSecret').mockResolvedValue(NEW);
});
afterEach(() => { for (const session of sessions) session.close(); sessions.clear(); core._resetForTests(); approuter._resetForTests(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const resolvers = [{ name: 'backend', resolver: core, stateKey: 'com.sap.developers.ims:secret-resolver' },
  { name: 'approuter', resolver: approuter, stateKey: 'com.sap.developers.ims:approuter-credstore-secret' }];
describe.each(resolvers)('$name actual-cache-only proof/use boundary', ({ resolver, stateKey }) => {
  it('uses the existing cached value/epoch without reading a newer source or env fallback', async () => {
    resolver._primeForTests(ALIAS, OLD); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    expect(await resolver.withCachedSecret(ALIAS, epoch, async (value, metadata) => { expect(metadata.cacheEpoch).toBe(epoch); return value === OLD; })).toBe(true);
    expect(readRecord).not.toHaveBeenCalled(); expect(approuter.readSecret).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(resolver.secretResolutionSnapshot(ALIAS)).toMatchObject({ activeUses: [], operationalReady: false });
  });
  it('rejects missing/wrong/expired cache rather than fetching replacement material to manufacture success', async () => {
    const action = vi.fn(); await expect(resolver.withCachedSecret(ALIAS, randomUUID(), action)).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' });
    resolver._primeForTests(ALIAS, OLD, { ttlMs: 1000 }); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    await expect(resolver.withCachedSecret(ALIAS, randomUUID(), action)).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' });
    clock += 1000; await expect(resolver.withCachedSecret(ALIAS, epoch, action)).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' });
    expect(action).not.toHaveBeenCalled(); expect(readRecord).not.toHaveBeenCalled(); expect(approuter.readSecret).not.toHaveBeenCalled();
  });
  it('keeps old proof work tracked after invalidation and rejects its late result', async () => {
    resolver._primeForTests(ALIAS, OLD); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch, held = deferred(), began = deferred();
    const proof = resolver.withCachedSecret(ALIAS, epoch, async value => { expect(value).toBe(OLD); began.resolve(); await held.promise; return 'fixture-result'; });
    await began.promise; resolver.invalidateSecret(ALIAS); resolver._primeForTests(ALIAS, NEW);
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].cacheEpoch).toBe(epoch);
    const rejected = expect(proof).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' }); held.resolve(); await rejected;
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
  it('rejects expiry while an authenticated action waits and cleans up use counts', async () => {
    resolver._primeForTests(ALIAS, OLD, { ttlMs: 1000 }); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    await expect(resolver.withCachedSecret(ALIAS, epoch, async () => { clock += 1000; return true; })).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' });
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
  it('preserves private callback failure semantics without leaving an active use or storing values in metadata', async () => {
    resolver._primeForTests(ALIAS, OLD); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    await expect(resolver.withCachedSecret(ALIAS, epoch, async () => { throw new Error('fixture failure'); })).rejects.toThrow('fixture failure');
    const state = resolver.secretResolutionSnapshot(ALIAS); expect(state.activeUses).toEqual([]); expect(JSON.stringify(state)).not.toContain(OLD);
  });
  it.each(['value', 'source'])('rejects %s drift under an unchanged epoch rather than returning a mislabeled proof', async field => {
    resolver._primeForTests(ALIAS, OLD); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    // Deliberate fake-cache corruption only; no native source/material is read.
    const entry = globalThis[Symbol.for(stateKey)].cache.get(ALIAS);
    await expect(resolver.withCachedSecret(ALIAS, epoch, async () => {
      if (field === 'value') entry.value = NEW; else entry.source = { ...entry.source, kind: 'env' };
      return true;
    })).rejects.toMatchObject({ code: 'SECRET_CACHE_NOT_CURRENT' });
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([]);
  });
  it('proves cached material through the existing transient protocol, not a fresh store response', async () => {
    resolver._primeForTests(ALIAS, OLD); const epoch = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch;
    const manifest = JSON.parse(readFileSync('docs/developers/operations/examples/credential-composite.manifest.json', 'utf8'));
    const intent = { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'runtime/instance-0' };
    const instance = { id: 'instance-0', incarnation: randomUUID(), cacheEpoch: epoch, poolEpoch: randomUUID() };
    function session(expectedMaterial) {
      const value = createRuntimeProofSession({ manifest, runId: randomUUID(), intent, reference: randomUUID(), expectedInstance: instance, expectedMaterial,
        verifyAuthenticatedResponse: async () => true, now: () => new Date(clock) }); sessions.add(value); return value;
    }
    // Fake native identity/channel/authentication only; no live authority/proof
    // registration is represented by these explicitly injected test callbacks.
    const stale = session(NEW);
    const make = value => resolver.withCachedSecret(ALIAS, epoch, material => buildRuntimeCredentialProof({ ticket: value.ticket, observedInstance: instance,
      cachedMaterial: material, authenticate: async () => true, isDrained: async () => false, now: () => new Date(clock) }));
    const mismatch = await make(stale); await expect(stale.accept({ token: 'fixture-channel-token', body: mismatch })).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    const current = session(OLD), body = await make(current), receipt = await current.accept({ token: 'fixture-channel-token', body });
    expect(receipt.verified).toBe(true); expect(JSON.stringify(receipt)).not.toContain(OLD); expect(JSON.stringify(receipt)).not.toContain(body.comparison);
    expect(readRecord).not.toHaveBeenCalled(); expect(approuter.readSecret).not.toHaveBeenCalled();
  });
});
it('ships the cache-only callback in the current-source core bundle without executing or writing it', () => {
  const result = buildSync({ entryPoints: ['packages/core/index.js'], outfile: 'cached-reader-check.mjs', bundle: true, platform: 'node', format: 'esm', write: false, metafile: true,
    external: ['@sap/*', '@cap-js/*', '@sap-ai-sdk/*', 'node:*', 'hdb', '@sap/hana-client', 'cheerio'],
    banner: { js: "import { createRequire as __cjsBundleRequire } from 'module'; const require = __cjsBundleRequire(import.meta.url);" } });
  expect(result.metafile.outputs['cached-reader-check.mjs'].exports).toContain('withCachedSecret');
});
