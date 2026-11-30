import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, jwtVerify } from 'jose';
import { createRuntimeCredentialState } from '../../scripts/lib/credential-runtime-state.mjs';
import { createRuntimeProofSession } from '../../scripts/lib/credential-runtime-verification.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const NOW = new Date('2026-11-30T12:00:00.000Z');
let pair, resolver;
beforeAll(async () => { pair = await generateKeyPair('RS256'); resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' }] }); });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); for (const name of ['DEBUG', 'NODE_DEBUG']) vi.stubEnv(name, ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function harness() {
  const h = { id: 'instance-0', incarnation: randomUUID(), old: randomUUID(), replacement: randomUUID(), latest: null,
    assertAdmission: vi.fn(async () => true), authenticate: vi.fn(async () => true), drainPool: vi.fn(async () => true) };
  h.latest = { version: h.old, material: 'fixture-old-material' }; h.readSource = vi.fn(async () => ({ ...h.latest }));
  h.now = () => new Date();
  h.signResponse = vi.fn(async (body, ticket, observed) => new SignJWT({ proof: body, runId: ticket.runId, manifestIdentity: ticket.manifestIdentity,
    iss: 'https://fixture-runtime.example.test', sub: `${observed.id}/${observed.incarnation}`, aud: ticket.requestId, iat: Date.now() / 1000, exp: Date.now() / 1000 + 120 })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(pair.privateKey));
  h.state = createRuntimeCredentialState(h); h.init = () => h.state.initialize({ expectedSourceVersion: h.old });
  h.reload = () => { h.latest = { version: h.replacement, material: 'fixture-new-material' }; return h.state.reload({ expectedSourceVersion: h.replacement }); };
  return h;
}
describe('controlled per-process runtime cache/pool state', () => {
  it('requires explicit sources/auth/admission and returns metadata only', async () => {
    const h = harness(); expect(() => createRuntimeCredentialState()).toThrow(); expect(() => h.state.snapshot()).toThrow();
    await h.init(); expect(h.state.snapshot()).toMatchObject({ id: h.id, incarnation: h.incarnation });
    expect(JSON.stringify(h.state.snapshot())).not.toContain('fixture-old-material'); expect(JSON.stringify(h.state.status())).not.toContain('fixture-old-material');
    expect(h.state.isDrained()).toBe(false); await h.state.drain(); expect(h.state.isDrained()).toBe(true);
  });
  it('authenticates and rechecks the exact source before changing cache epoch', async () => {
    const h = harness(); await h.init(); await h.state.drain(); const before = h.state.snapshot();
    await h.reload(); expect(h.state.snapshot().cacheEpoch).not.toBe(before.cacheEpoch); expect(h.state.snapshot().poolEpoch).toBe(before.poolEpoch);
    expect(h.state.isDrained()).toBe(false); expect(h.readSource).toHaveBeenCalledTimes(6); expect(h.authenticate.mock.calls.at(-1)[0]).toBe('fixture-new-material');
  });
  it('keeps old tracked work alive and refuses to claim pool drain until it settles', async () => {
    const h = harness(); await h.init(); await h.state.drain(); let finish, oldUsed;
    const oldWork = h.state.withCredential(value => { oldUsed = value; return new Promise(resolve => { finish = resolve; }); });
    await h.reload(); expect(oldUsed).toBe('fixture-old-material'); expect(h.state.status().previousUses).toBe(1);
    const calls = h.drainPool.mock.calls.length; expect(await h.state.drain()).toEqual({ drained: false }); expect(h.drainPool).toHaveBeenCalledTimes(calls);
    finish('old request done'); await oldWork; const before = h.state.snapshot().poolEpoch; expect(await h.state.drain()).toEqual({ drained: true });
    expect(h.state.snapshot().poolEpoch).not.toBe(before); expect(h.drainPool.mock.calls.at(-1)[0]).toMatchObject({ previousSourceVersions: [h.old], currentSourceVersion: h.replacement });
  });
  it('allows new-version work during old-pool drain without treating it as old work', async () => {
    const h = harness(); await h.init(); await h.reload(); let finish;
    const current = h.state.withCredential(value => { expect(value).toBe('fixture-new-material'); return new Promise(resolve => { finish = resolve; }); });
    expect(await h.state.drain()).toEqual({ drained: true }); expect(h.state.isDrained()).toBe(true); expect(h.state.status().currentUses).toBe(1); finish(); await current;
  });
  it.each(['version', 'material', 'authentication', 'admission'])('preserves cached availability when %s fails before switch', async bad => {
    const h = harness(); await h.init(); await h.state.drain(); const before = h.state.snapshot(); h.latest = { version: h.replacement, material: 'fixture-new-material' };
    if (bad === 'version') h.readSource.mockResolvedValue({ version: randomUUID(), material: 'fixture-third-material' });
    if (bad === 'material') h.readSource.mockResolvedValueOnce(h.latest).mockResolvedValue({ version: h.replacement, material: 'fixture-third-material' });
    if (bad === 'authentication') h.authenticate.mockResolvedValue(false);
    if (bad === 'admission') h.assertAdmission.mockResolvedValue(false);
    await expect(h.state.reload({ expectedSourceVersion: h.replacement })).rejects.toThrow(); expect(h.state.snapshot()).toEqual(before);
    expect(await h.state.withCredential(value => value === 'fixture-old-material')).toBe(true);
  });
  it('detects source change during final admission instead of switching a newer version blindly', async () => {
    const h = harness(); await h.init(); const before = h.state.snapshot(); let checks = 0;
    h.assertAdmission.mockImplementation(async ({ operation }) => { if (operation === 'reload' && ++checks === 2) h.latest = { version: randomUUID(), material: 'fixture-third-material' }; return true; });
    await expect(h.reload()).rejects.toMatchObject({ code: 'RUNTIME_SOURCE_CONFLICT' }); expect(h.state.snapshot()).toEqual(before);
  });
  it('refuses concurrent cache switches while keeping the current value available', async () => {
    const h = harness(); await h.init(); let finish; h.authenticate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = h.reload(); await vi.advanceTimersByTimeAsync(0);
    await expect(h.state.reload({ expectedSourceVersion: h.replacement })).rejects.toMatchObject({ code: 'RUNTIME_STATE_BUSY' });
    expect(await h.state.withCredential(value => value === 'fixture-old-material')).toBe(true); finish(true); await pending;
  });
  it('rejects false or lost-admission pool drain without changing pool epoch', async () => {
    const h = harness(); await h.init(); await h.reload(); const before = h.state.snapshot(); h.drainPool.mockResolvedValue(false);
    await expect(h.state.drain()).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); expect(h.state.snapshot()).toEqual(before); expect(h.state.isDrained()).toBe(false);
    h.drainPool.mockImplementation(async () => { h.assertAdmission.mockResolvedValue(false); return true; }); await expect(h.state.drain()).rejects.toMatchObject({ code: 'RUNTIME_ADMISSION_LOST' }); expect(h.state.isDrained()).toBe(false);
  });
  it('does not churn cache epochs for an identical source, or allow same-version changed material', async () => {
    const h = harness(); await h.init(); const before = h.state.snapshot(); expect(await h.state.reload({ expectedSourceVersion: h.old })).toEqual({ reloaded: false }); expect(h.state.snapshot()).toEqual(before);
    h.latest.material = 'fixture-third-material'; await expect(h.state.reload({ expectedSourceVersion: h.old })).rejects.toMatchObject({ code: 'RUNTIME_SOURCE_CONFLICT' }); expect(h.state.snapshot()).toEqual(before);
  });
  it('requires a new explicitly admitted state on incarnation restart', async () => {
    const h = harness(); await h.init(); const restarted = createRuntimeCredentialState({ ...h, incarnation: randomUUID() });
    expect(() => restarted.snapshot()).toThrow(); await restarted.initialize({ expectedSourceVersion: h.old }); expect(restarted.snapshot().incarnation).not.toBe(h.state.snapshot().incarnation);
  });
  it('sanitizes callback errors instead of exposing material in messages/causes', async () => {
    const h = harness(); h.readSource.mockRejectedValue(new Error('fixture-private-material'));
    const error = await h.init().then(() => null, error => error); expect(error).not.toBeNull(); expect(error.message).not.toContain('fixture-private-material'); expect(error.cause).toBeUndefined();
  });
  it('proves the actual cached value, not a newly read source that masks a stale cache', async () => {
    const h = harness(); await h.init(); await h.state.drain(); h.latest = { version: h.replacement, material: 'fixture-new-material' };
    const manifest = { version: 1, id: 'fixture-state-proof', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
      approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
      provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' }, destinations: [{ id: 'store', type: 'credstore', environment: 'dev', resource: 'fixture-store/tutorials', alias: 'CONTENT_API_KEY' }],
      consumers: [{ id: 'runtime', type: 'runtime-app', environment: 'dev', resource: 'fixture-app', destinations: ['store'], instances: [h.id] }],
      tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }], continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' } };
    const verifyAuthenticatedResponse = async ({ token, ticket, body, expectedInstance }) => {
      const { payload } = await jwtVerify(token, resolver, { issuer: 'https://fixture-runtime.example.test', audience: ticket.requestId, subject: `${expectedInstance.id}/${expectedInstance.incarnation}`, algorithms: ['RS256'], currentDate: new Date() });
      return payload.runId === ticket.runId && payload.manifestIdentity === ticket.manifestIdentity && JSON.stringify(payload.proof) === JSON.stringify(body);
    };
    const session = () => createRuntimeProofSession({ manifest, runId: randomUUID(), intent: { id: randomUUID(), challenge: randomUUID(), operation: 'drain-new', targetId: 'runtime' },
      reference: randomUUID(), expectedInstance: h.state.snapshot(), expectedMaterial: 'fixture-new-material', verifyAuthenticatedResponse });
    const stale = session(); await expect(stale.accept(await h.state.prove(stale.ticket))).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); stale.close();
    const reads = h.readSource.mock.calls.length; await h.state.reload({ expectedSourceVersion: h.replacement }); await h.state.drain(); const fresh = session();
    const response = await h.state.prove(fresh.ticket); expect(await fresh.accept(response)).toMatchObject({ verified: true }); fresh.close();
    expect(h.readSource).toHaveBeenCalledTimes(reads + 3); expect(JSON.stringify(h.state.snapshot())).not.toContain('fixture-new-material'); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
