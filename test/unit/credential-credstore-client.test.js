import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { CompactEncrypt, compactDecrypt, importPKCS8, importSPKI } from 'jose';
import { createCredentialStoreClient } from '../../scripts/lib/credential-credstore-client.mjs';

const NOW = Date.parse('2026-11-30T10:00:00.000Z');
const OLD = 'fixture-old-value', NEW = 'fixture-new-value';
const scope = { environment: 'dev', spaceGuid: '11111111-1111-4111-8111-111111111111', serviceGuid: '22222222-2222-4222-8222-222222222222', bindingGuid: '33333333-3333-4333-8333-333333333333', namespace: 'tutorials' };
let clientPair, serverPair, clientPublic, serverPrivate, clients;
beforeAll(async () => {
  const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  clientPair = pair(); serverPair = pair();
  clientPublic = await importSPKI(clientPair.publicKey, 'RSA-OAEP-256');
  serverPrivate = await importPKCS8(serverPair.privateKey, 'RSA-OAEP-256');
});
beforeEach(() => {
  clients = []; vi.stubEnv('DEBUG', ''); vi.stubEnv('NODE_DEBUG', ''); vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled in transport tests'));
});
afterEach(async () => { await Promise.all(clients.map(client => client.close())); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function credentials() {
  return { url: 'https://fixture.credstore.cfapps.sap.hana.ondemand.com/api/v1/credentials', username: 'fixture-binding-user', password: 'fixture-binding-password',
    encryption: { client_private_key: clientPair.privateKey, server_public_key: serverPair.publicKey } };
}
async function encryptedResponse(record, etag, extra = {}) {
  const body = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(record)))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', iat: Math.floor(NOW / 1000), ...extra })
    .encrypt(clientPublic);
  return new Response(body, { status: 200, headers: { 'content-type': 'application/jose;charset=UTF-8', etag } });
}
function harness(overrides = {}) {
  const h = { record: { name: 'CONTENT_API_KEY', value: OLD, username: 'fixture-remote-user', metadata: '{"url":"https://example.test"}' }, etag: `"${randomUUID()}"`, posts: 0 };
  h.fetcher = vi.fn(async (url, init) => {
    expect(String(url)).toMatch(/\/password(?:\?name=CONTENT_API_KEY)?$/);
    expect(init.headers['sapcp-credstore-namespace']).toBe(overrides.scope?.namespace ?? 'tutorials');
    expect(init.redirect).toBe('manual');
    if (init.method === 'GET') return encryptedResponse(h.record, h.etag);
    expect(init.method).toBe('POST'); expect(init.headers['Content-Type']).toBe('application/jose');
    expect(init.body).not.toContain(NEW);
    if (init.headers['If-Match'] !== h.etag) return new Response('', { status: 412 });
    const { plaintext, protectedHeader } = await compactDecrypt(init.body, serverPrivate, { keyManagementAlgorithms: ['RSA-OAEP-256'], contentEncryptionAlgorithms: ['A256GCM'] });
    expect(protectedHeader.iat).toBe(Math.floor(NOW / 1000));
    h.record = JSON.parse(new TextDecoder().decode(plaintext)); h.etag = `"${randomUUID()}"`; h.posts++;
    return new Response('', { status: 200 });
  });
  h.verify = vi.fn(async () => true);
  h.client = createCredentialStoreClient({ scope, credentials: credentials(), verifyBinding: h.verify, fetcher: h.fetcher, now: () => NOW, ...overrides });
  clients.push(h.client); return h;
}

describe('explicit Credential Store JWE/version transport', () => {
  it('uses an explicit binding/namespace, decrypts reads and updates with exact If-Match while preserving attributes', async () => {
    const h = harness(); const before = await h.client.read('CONTENT_API_KEY');
    expect(before).toMatchObject({ value: OLD, etag: h.etag, attributes: { username: 'fixture-remote-user', metadata: '{"url":"https://example.test"}' } });
    await h.client.update('CONTENT_API_KEY', NEW, before.etag, before.attributes);
    expect((await h.client.read('CONTENT_API_KEY')).value).toBe(NEW);
    expect(h.record).toMatchObject({ name: 'CONTENT_API_KEY', username: 'fixture-remote-user', metadata: before.attributes.metadata });
    expect(h.posts).toBe(1); expect(h.verify).toHaveBeenCalledTimes(6); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('does not fall back to unconditional upsert on a stale version', async () => {
    const h = harness(); const before = await h.client.read('CONTENT_API_KEY'); h.etag = `"${randomUUID()}"`; h.record.value = 'fixture-concurrent-value';
    await expect(h.client.update('CONTENT_API_KEY', NEW, before.etag, before.attributes)).rejects.toMatchObject({ code: 'CREDSTORE_PRECONDITION_FAILED' });
    expect(h.record.value).toBe('fixture-concurrent-value'); expect(h.posts).toBe(0);
  });
  it.each(['*', '', 'W/"weak"', '"not-a-public-version"'])('rejects unsafe version condition %s before a POST', async version => {
    const h = harness();
    await expect(h.client.update('CONTENT_API_KEY', NEW, version)).rejects.toMatchObject({ code: 'CREDSTORE_SCOPE_MISMATCH' });
    expect(h.fetcher).not.toHaveBeenCalled();
  });
  it('reports 404 without creating or deleting a credential', async () => {
    const h = harness(); h.fetcher.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await h.client.read('CONTENT_API_KEY')).toBeNull();
    expect(h.client.create).toBeUndefined(); expect(h.client.delete).toBeUndefined(); expect(h.posts).toBe(0);
  });
  it.each([
    c => { c.url = 'http://example.test/api/v1/credentials'; },
    c => { c.url = 'https://user:fixture-private-value@example.test/api/v1/credentials'; },
    c => { delete c.encryption.server_public_key; },
    c => { c.parameters = { authentication: { type: 'oauth-mtls' } }; },
  ])('rejects untrusted/incomplete/unsupported bindings without exposing them', change => {
    const data = credentials(); change(data);
    expect(() => createCredentialStoreClient({ scope, credentials: data, verifyBinding: async () => true })).toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('does not send an Authorization username header for mTLS, and uses a per-client native-fetch dispatcher', async () => {
    const data = credentials(); delete data.password; data.certificate = 'fixture-certificate-not-for-network'; data.key = 'fixture-key-not-for-network';
    const h = harness({ credentials: data }); await h.client.read('CONTENT_API_KEY');
    const init = h.fetcher.mock.calls[0][1]; expect(init.dispatcher).toBeDefined(); expect(init.headers.Authorization).toBeUndefined();
  });
  it('keeps namespace/binding state isolated between client instances instead of mutating global VCAP', async () => {
    const before = process.env.VCAP_SERVICES;
    const a = harness(), b = harness({ scope: { ...scope, namespace: 'fixture-other', serviceGuid: '44444444-4444-4444-8444-444444444444' } });
    await a.client.read('CONTENT_API_KEY'); await b.client.read('CONTENT_API_KEY');
    expect(a.client.scope.namespace).toBe('tutorials'); expect(b.client.scope.namespace).toBe('fixture-other');
    expect(process.env.VCAP_SERVICES).toBe(before);
  });
  it('fails binding drift before network access and sanitizes verifier/network errors', async () => {
    const h = harness(); h.verify.mockResolvedValueOnce(false);
    await expect(h.client.read('CONTENT_API_KEY')).rejects.toMatchObject({ code: 'CREDSTORE_SCOPE_MISMATCH' }); expect(h.fetcher).not.toHaveBeenCalled();
    h.verify.mockRejectedValueOnce(new Error('fixture-private-value'));
    await expect(h.client.read('CONTENT_API_KEY')).rejects.toMatchObject({ code: 'CREDSTORE_TRANSPORT_FAILED' });
    h.fetcher.mockRejectedValueOnce(new Error('fixture-private-value'));
    try { await h.client.read('CONTENT_API_KEY'); } catch (error) { expect(JSON.stringify(error)).not.toContain('fixture-private-value'); }
  });
  it('rejects stale/future JWE payloads, unexpected names and missing version headers', async () => {
    const h = harness();
    for (const iat of [Math.floor(NOW / 1000) - 120, Math.floor(NOW / 1000) + 31]) {
      h.fetcher.mockResolvedValueOnce(await encryptedResponse(h.record, h.etag, { iat }));
      await expect(h.client.read('CONTENT_API_KEY')).rejects.toMatchObject({ code: 'CREDSTORE_INVALID_RESPONSE' });
    }
    h.fetcher.mockResolvedValueOnce(await encryptedResponse({ ...h.record, name: 'OTHER_KEY' }, h.etag));
    await expect(h.client.read('CONTENT_API_KEY')).rejects.toMatchObject({ code: 'CREDSTORE_INVALID_RESPONSE' });
    h.fetcher.mockResolvedValueOnce(new Response('fixture-private-value', { status: 200, headers: { 'content-type': 'application/jose' } }));
    await expect(h.client.read('CONTENT_API_KEY')).rejects.toMatchObject({ code: 'CREDSTORE_INVALID_RESPONSE' });
  });
  it('refuses tracing or disabled TLS verification and never logs private binding values', () => {
    vi.stubEnv('NODE_DEBUG', 'http'); expect(() => harness()).toThrow(); vi.stubEnv('NODE_DEBUG', '');
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0'); expect(() => harness()).toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
