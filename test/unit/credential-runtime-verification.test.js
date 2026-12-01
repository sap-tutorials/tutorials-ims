import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, jwtVerify } from 'jose';
import { buildRuntimeCredentialProof, createRuntimeProofSession, createRuntimeVerificationAdapter } from '../../scripts/lib/credential-runtime-verification.mjs';
import { createCoordinatedRun, executeCoordinatedStep, markCutoverVerified } from '../../scripts/lib/credential-coordinator.mjs';
import { manifestIdentity } from '../../scripts/lib/credential-manifest.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
const NOW = new Date('2026-11-30T12:00:00.000Z'), ISSUER = 'https://fixture-runtime.example.test';
let pair, other, resolver;
beforeAll(async () => { pair = await generateKeyPair('RS256'); other = await generateKeyPair('RS256'); resolver = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' }] }); });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); for (const key of ['DEBUG', 'NODE_DEBUG']) vi.stubEnv(key, ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function harness() {
  const manifest = { version: 1, id: 'fixture-runtime', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T11:00:00.000Z', expiresAt: '2026-12-01T11:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [{ id: 'store', type: 'credstore', environment: 'dev', resource: 'fixture-store/tutorials', alias: 'CONTENT_API_KEY' }],
    consumers: [{ id: 'runtime', type: 'runtime-app', environment: 'dev', resource: 'fixture-app', destinations: ['store'], instances: ['instance-0', 'instance-1'] }],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-tracking', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' } };
  const h = { manifest, runId: randomUUID(), references: { old: randomUUID(), replacement: randomUUID() }, consumerId: 'runtime',
    instances: [0, 1].map(index => ({ id: `instance-${index}`, incarnation: randomUUID(), cacheEpoch: randomUUID(), poolEpoch: randomUUID() })),
    material: ['fixture-new-material', 'fixture-new-material'], authenticated: true, drained: true, assertOwnership: vi.fn(async () => true), sessions: [] };
  h.now = () => new Date();
  h.intent = { id: randomUUID(), challenge: randomUUID(), operation: 'consumer-new', targetId: 'runtime/instance-0' };
  h.context = { runId: h.runId, manifestIdentity: manifestIdentity(manifest), expectedReference: h.references.replacement, retiredAt: null };
  h.sign = async (ticket, body, changes = {}, key = pair.privateKey) => new SignJWT({ proof: body, runId: ticket.runId, manifestIdentity: ticket.manifestIdentity,
    iss: ISSUER, aud: ticket.requestId, sub: `${body.instance.id}/${body.instance.incarnation}`, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 120, ...changes })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'fixture' }).sign(key);
  h.verifyAuthenticatedResponse = vi.fn(async ({ token, body, ticket, expectedInstance }) => {
    const { payload } = await jwtVerify(token, resolver, { issuer: ISSUER, audience: ticket.requestId, subject: `${expectedInstance.id}/${expectedInstance.incarnation}`, algorithms: ['RS256'], currentDate: h.now() });
    return payload.runId === ticket.runId && payload.manifestIdentity === ticket.manifestIdentity && JSON.stringify(payload.proof) === JSON.stringify(body);
  });
  h.readMaterial = vi.fn(async reference => reference === h.references.old ? 'fixture-old-material' : 'fixture-new-material');
  h.response = async (ticket, options = {}) => {
    const index = h.instances.findIndex(value => value.id === ticket.instance.id);
    const body = await buildRuntimeCredentialProof({ ticket, observedInstance: h.instances[index], cachedMaterial: h.material[index], authenticate: async () => h.authenticated,
      isDrained: async () => h.drained, now: h.now, ...options });
    return { body, token: await h.sign(ticket, body) };
  };
  h.client = { verifyScope: vi.fn(async () => true), readInstances: vi.fn(async () => structuredClone(h.instances)), probe: vi.fn(async ticket => h.response(ticket)) };
  h.adapter = createRuntimeVerificationAdapter(h);
  h.session = () => { const value = createRuntimeProofSession({ ...h, intent: h.intent, reference: h.context.expectedReference, expectedInstance: h.instances[0], expectedMaterial: 'fixture-new-material' }); h.sessions.push(value); return value; };
  return h;
}
describe('memory-only authenticated runtime credential comparison', () => {
  it('binds actual instance/cache/pool identity and authentication to a one-use core receipt', async () => {
    const h = harness(), session = h.session(), response = await h.response(session.ticket); const receipt = await session.accept(response);
    expect(receipt).toMatchObject({ runId: h.runId, targetId: h.intent.targetId, challenge: h.intent.challenge, reference: h.references.replacement, verified: true });
    expect(JSON.stringify(session.ticket)).not.toContain('fixture-new-material'); expect(JSON.stringify(receipt)).not.toContain(response.body.comparison); expect(JSON.stringify(receipt)).not.toContain(response.token);
    await expect(session.accept(response)).rejects.toThrow(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('rejects a stale cached credential even when both old/new provider credentials authenticate', async () => {
    const h = harness(), session = h.session(); h.material[0] = 'fixture-old-material';
    await expect(session.accept(await h.response(session.ticket))).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); session.close();
  });
  it('requires authenticated identity instead of trusting a caller boolean or wrong signature', async () => {
    const h = harness(), session = h.session(), response = await h.response(session.ticket);
    response.token = await h.sign(session.ticket, response.body, {}, other.privateKey); await expect(session.accept(response)).rejects.toMatchObject({ code: 'RUNTIME_PROOF_INVALID' });
    response.token = await h.sign(session.ticket, response.body); h.verifyAuthenticatedResponse.mockResolvedValue(false); await expect(session.accept(response)).rejects.toThrow(); session.close();
  });
  it.each(['incarnation', 'cacheEpoch', 'poolEpoch'])('rejects mismatched signed instance %s', async field => {
    const h = harness(), session = h.session(); h.instances[0][field] = randomUUID();
    await expect(session.accept(await h.response(session.ticket))).rejects.toThrow(); session.close();
  });
  it('rejects failed authentication, flipped flags, nonce replay and credential-bearing body fields', async () => {
    const h = harness(), session = h.session(); h.authenticated = false; const response = await h.response(session.ticket);
    response.body.authenticated = true; response.token = await h.sign(session.ticket, response.body);
    await expect(session.accept(response)).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
    h.authenticated = true; const fresh = h.session(), body = await h.response(fresh.ticket); body.body.secret = 'fixture-private-material';
    await expect(fresh.accept(body)).rejects.toThrow(); fresh.close();
  });
  it('expires pending sessions and rechecks time after asynchronous identity verification', async () => {
    const h = harness(), session = h.session(), response = await h.response(session.ticket);
    h.verifyAuthenticatedResponse.mockImplementation(async () => { await vi.advanceTimersByTimeAsync(120001); return true; });
    await expect(session.accept(response)).rejects.toMatchObject({ code: 'RUNTIME_PROOF_EXPIRED' }); session.close();
  });
  it('requires a reviewed drained result for drain operations', async () => {
    const h = harness(); h.intent.operation = 'drain-new'; h.intent.targetId = 'runtime'; h.drained = false; const session = h.session();
    await expect(session.accept(await h.response(session.ticket))).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); session.close();
  });
});
describe('instance-aware runtime adapter protocol', () => {
  it('returns only an exact instance receipt and requires every instance for aggregate drain', async () => {
    const h = harness(); expect(await h.adapter.reconcile(h.intent, h.context)).toMatchObject({ state: 'applied', receipt: { targetId: 'runtime/instance-0' } });
    h.intent.operation = 'drain-new'; h.intent.targetId = 'runtime'; expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ operation: 'drain-new', targetId: 'runtime', verified: true });
    expect(h.client.probe).toHaveBeenCalledTimes(3); expect(h.client.probe.mock.calls.every(([, options]) => options.reload === false)).toBe(true);
  });
  it('blocks aggregate drain when a second instance has stale material', async () => {
    const h = harness(); h.material[1] = 'fixture-old-material'; h.intent.operation = 'drain-new'; h.intent.targetId = 'runtime';
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' });
  });
  it.each(['missing', 'extra', 'duplicate'])('blocks %s instance sets before proof dispatch', async change => {
    const h = harness(); if (change === 'missing') h.instances.pop(); if (change === 'extra') h.instances.push({ ...h.instances[0], id: 'instance-2', incarnation: randomUUID() });
    if (change === 'duplicate') h.instances[1] = { ...h.instances[0] };
    await expect(h.adapter.reconcile(h.intent, h.context)).rejects.toMatchObject({ code: 'RUNTIME_INSTANCE_DRIFT' }); expect(h.client.probe).not.toHaveBeenCalled();
  });
  it.each(['incarnation', 'cacheEpoch', 'poolEpoch'])('invalidates proof when a peer %s changes during verification', async field => {
    const h = harness(); h.client.probe.mockImplementation(async ticket => { const response = await h.response(ticket); h.instances[1][field] = randomUUID(); return response; });
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'RUNTIME_INSTANCE_DRIFT' });
  });
  it('bounds a missing response and never accepts a late one', async () => {
    const h = harness(); let release; h.client.probe.mockImplementation(ticket => new Promise(resolve => { release = () => resolve(h.response(ticket)); }));
    const pending = h.adapter.execute(h.intent, h.context), rejected = expect(pending).rejects.toMatchObject({ code: 'RUNTIME_PROOF_EXPIRED' });
    await vi.advanceTimersByTimeAsync(120001); await rejected; release(); await vi.advanceTimersByTimeAsync(0); expect(vi.getTimerCount()).toBe(0);
  });
  it('preserves old-history/post-retirement direction and blocks unverified scope/ownership', async () => {
    const h = harness(); h.intent.operation = 'consumer-old'; h.context.expectedReference = h.references.old; h.material[0] = 'fixture-old-material';
    expect(await h.adapter.execute(h.intent, h.context)).toMatchObject({ reference: h.references.old }); h.context.retiredAt = NOW.toISOString();
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'FORWARD_RECOVERY_REQUIRED' });
    h.intent.operation = 'consumer-post-retire'; h.context.expectedReference = h.references.replacement; h.material[0] = 'fixture-new-material'; h.assertOwnership.mockResolvedValue(false);
    await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'COORDINATION_OWNERSHIP_LOST' });
    h.assertOwnership.mockResolvedValue(true); h.client.verifyScope.mockResolvedValue(false); await expect(h.adapter.execute(h.intent, h.context)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' });
  });
  it('does not turn one passing instance into core cutover or retire a stale second instance', async () => {
    const h = harness(), state = createCoordinatedRun(h.manifest, h.runId, h.references, NOW);
    for (const [operation, targetId, reference] of [['provider-old', 'provider', h.references.old], ['provider-new', 'provider', h.references.replacement], ['destination-new', 'store', h.references.replacement]]) {
      state.receipts.push({ operation, targetId, reference, runId: h.runId, manifestIdentity: state.manifestIdentity, intentId: randomUUID(), challenge: randomUUID(), verifiedAt: NOW.toISOString(), proofReference: randomUUID(), verified: true });
    }
    const observation = { version: 1, observedAt: NOW.toISOString(), provider: h.manifest.provider, destinations: h.manifest.destinations, consumers: h.manifest.consumers, tracking: h.manifest.tracking, gaps: [] };
    const step = (operation, targetId) => executeCoordinatedStep({ state, manifest: h.manifest, observation, operation, targetId, adapter: h.adapter, save: async () => {}, assertOwnership: h.assertOwnership, now: h.now });
    await step('consumer-new', 'runtime/instance-0'); expect(() => markCutoverVerified(state, h.manifest, { observation, now: NOW })).toThrow();
    h.material[1] = 'fixture-old-material'; await expect(step('consumer-new', 'runtime/instance-1')).rejects.toMatchObject({ code: 'RUNTIME_PROOF_MISMATCH' }); expect(state.retiredAt).toBeNull(); expect(state.pending).not.toBeNull();
    h.material[1] = 'fixture-new-material'; await step('consumer-new', 'runtime/instance-1'); await step('drain-new', 'runtime');
    expect(markCutoverVerified(state, h.manifest, { observation, now: NOW }).phase).toBe('propagation-verified'); expect(state.phase).not.toBe('completed');
  });
});
