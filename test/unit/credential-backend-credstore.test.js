import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPair, exportPKCS8, CompactEncrypt } from 'jose';
import { randomUUID } from 'node:crypto';
const { getServices } = vi.hoisted(() => ({ getServices: vi.fn() }));
vi.mock('@sap/xsenv', () => ({ getServices }));
vi.mock('@sap/cds', () => ({ default: { log: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) } }));
import { readSecretRecord, readSecret, _resetForTests } from '../../packages/core/credstore.js';
const VALUE = 'fixture-private-backend-key';
beforeEach(() => { _resetForTests(); getServices.mockReset(); vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterEach(() => { _resetForTests(); vi.restoreAllMocks(); });
async function fixture(id) {
  const { publicKey, privateKey } = await generateKeyPair('RSA-OAEP-256', { extractable: true });
  getServices.mockReturnValue({ credstore: { url: 'https://credstore.example.test', username: 'fixture', password: 'fixture', encryption: { client_private_key: await exportPKCS8(privateKey) } } });
  const encrypted = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ id, value: VALUE }))).setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(publicKey);
  vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(encrypted));
}
describe('current backend native Credential Store observation/value compatibility', () => {
  it('projects the generated decrypted record metadata while preserving legacy string reads', async () => {
    const id = randomUUID(); await fixture(id); const result = await readSecretRecord('CONTENT_API_KEY');
    expect(result.value).toBe(VALUE); expect(result.source).toEqual({ kind: 'credstore', namespace: 'tutorials', recordId: id, bindingIdentityVerified: false });
    expect(JSON.stringify(result.source)).not.toContain(VALUE); expect(await readSecret('CONTENT_API_KEY')).toBe(VALUE);
  });
  it('keeps absent or invalid IDs unknown, never synthesizing a version fingerprint', async () => {
    await fixture('invalid-metadata'); expect((await readSecretRecord('CONTENT_API_KEY')).source.recordId).toBeNull();
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 404 })); expect(await readSecretRecord('CONTENT_API_KEY')).toBeNull(); expect(await readSecret('CONTENT_API_KEY')).toBeNull();
  });
});
