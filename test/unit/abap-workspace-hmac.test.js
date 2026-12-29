import { describe, it, expect } from 'vitest';
import {
  MAX_REPLAY_WINDOW_SEC,
  sha256Hex,
  signUserIdentity,
  verifyUserIdentity,
  signServiceRequest,
  verifyServiceRequest,
} from '../../srv/lib/abap-workspace-hmac.js';

const SECRET = 'test-abap-workspace-hmac-secret-32bytes';
const NOW = 1_798_500_000;

describe('abap-workspace-hmac', () => {
  describe('user identity HMAC (AppRouter -> abap-cloud-mcp)', () => {
    it('roundtrips valid user identity with string or numeric timestamp', () => {
      const signed = signUserIdentity(SECRET, 'user-uuid-1234', NOW);
      expect(signed.userId).toBe('user-uuid-1234');
      expect(signed.ts).toBe(String(NOW));
      expect(signed.sig).toMatch(/^[0-9a-f]{64}$/);

      expect(verifyUserIdentity(SECRET, signed, NOW)).toBe(true);
      expect(verifyUserIdentity(SECRET, { ...signed, ts: NOW }, NOW)).toBe(true);
      expect(verifyUserIdentity(SECRET, { ...signed, sig: signed.sig.toUpperCase() }, NOW)).toBe(true);
    });

    it('enforces the 300-second replay window symmetrically', () => {
      const signed = signUserIdentity(SECRET, 'user-uuid-1234', NOW);
      expect(verifyUserIdentity(SECRET, signed, NOW + MAX_REPLAY_WINDOW_SEC)).toBe(true);
      expect(verifyUserIdentity(SECRET, signed, NOW - MAX_REPLAY_WINDOW_SEC)).toBe(true);
      expect(verifyUserIdentity(SECRET, signed, NOW + MAX_REPLAY_WINDOW_SEC + 1)).toBe(false);
      expect(verifyUserIdentity(SECRET, signed, NOW - MAX_REPLAY_WINDOW_SEC - 1)).toBe(false);
    });

    it('rejects tampered userId, timestamp, signature, or wrong secret', () => {
      const signed = signUserIdentity(SECRET, 'user-uuid-1234', NOW);
      expect(verifyUserIdentity(SECRET, { ...signed, userId: 'user-uuid-9999' }, NOW)).toBe(false);
      expect(verifyUserIdentity(SECRET, { ...signed, ts: String(NOW + 1) }, NOW)).toBe(false);
      expect(verifyUserIdentity(SECRET, { ...signed, sig: '0'.repeat(64) }, NOW)).toBe(false);
      expect(verifyUserIdentity(SECRET, { ...signed, sig: 'not-hex' }, NOW)).toBe(false);
      expect(verifyUserIdentity(SECRET, { ...signed, sig: signed.sig.slice(0, 62) }, NOW)).toBe(false);
      expect(verifyUserIdentity('different-secret', signed, NOW)).toBe(false);
      expect(verifyUserIdentity('', signed, NOW)).toBe(false);
      expect(verifyUserIdentity(SECRET, null, NOW)).toBe(false);
    });
  });

  describe('service request HMAC (abap-cloud-mcp <-> CAP)', () => {
    it('roundtrips GET and PUT requests with string and Buffer bodies', () => {
      const getSig = signServiceRequest(SECRET, 'get', '/internal/abap-workspace/u-1', '', NOW);
      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'GET', pathname: '/internal/abap-workspace/u-1', rawBody: '', ...getSig },
          NOW
        )
      ).toBe(true);

      const body = JSON.stringify({ files: [{ name: 'zcl_a.clas.abap', content: 'CLASS zcl_a DEFINITION. ENDCLASS.' }] });
      const putSig = signServiceRequest(SECRET, 'PUT', '/internal/abap-workspace/u-1', body, NOW);
      expect(
        verifyServiceRequest(
          SECRET,
          {
            method: 'PUT',
            pathname: '/internal/abap-workspace/u-1',
            rawBody: Buffer.from(body, 'utf8'),
            ...putSig,
          },
          NOW
        )
      ).toBe(true);
    });

    it('rejects expired timestamps and tampered body, method, path, or signature', () => {
      const body = '{"userId":"u-1"}';
      const signed = signServiceRequest(SECRET, 'POST', '/internal/adt/evict-user', body, NOW);

      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'POST', pathname: '/internal/adt/evict-user', rawBody: body, ...signed },
          NOW + 301
        )
      ).toBe(false);

      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'POST', pathname: '/internal/adt/evict-user', rawBody: '{"userId":"u-2"}', ...signed },
          NOW
        )
      ).toBe(false);

      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'PUT', pathname: '/internal/adt/evict-user', rawBody: body, ...signed },
          NOW
        )
      ).toBe(false);

      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'POST', pathname: '/internal/adt/other', rawBody: body, ...signed },
          NOW
        )
      ).toBe(false);

      expect(
        verifyServiceRequest(
          SECRET,
          { method: 'POST', pathname: '/internal/adt/evict-user', rawBody: body, ts: signed.ts, sig: 'f'.repeat(64) },
          NOW
        )
      ).toBe(false);

      expect(
        verifyServiceRequest(
          'wrong-secret',
          { method: 'POST', pathname: '/internal/adt/evict-user', rawBody: body, ...signed },
          NOW
        )
      ).toBe(false);
    });

    it('computes deterministic SHA-256 hex for empty and non-empty inputs', () => {
      expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
      expect(sha256Hex(Buffer.from('abc'))).toBe(sha256Hex('abc'));
    });
  });
});
