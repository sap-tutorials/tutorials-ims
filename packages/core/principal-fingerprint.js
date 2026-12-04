import { createHmac } from 'node:crypto';
import { withResolvedSecret } from './secret-resolver.js';
import { PrincipalPolicyError, principalKey } from './provider-principal.js';

// Separate from credential/token signing keys. Retired versions remain readable
// while erasure decisions refer to them; losing a version must fail closed.
export async function principalFingerprints(principal) {
  return withResolvedSecret('PRINCIPAL_FINGERPRINT_KEYRING', raw => {
    let ring;
    try { ring = JSON.parse(raw); } catch { throw new PrincipalPolicyError(503); }
    if (!ring || !/^[a-zA-Z0-9_-]{1,32}$/.test(ring.active || '') || !ring.keys?.[ring.active]) throw new PrincipalPolicyError(503);
    const entries = Object.entries(ring.keys);
    if (!entries.length || entries.length > 16) throw new PrincipalPolicyError(503);
    return entries.map(([keyId, encoded]) => {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(keyId) || typeof encoded !== 'string') throw new PrincipalPolicyError(503);
      const key = Buffer.from(encoded, 'base64');
      if (key.length < 32 || key.toString('base64') !== encoded) throw new PrincipalPolicyError(503);
      return { keyId, fingerprint: createHmac('sha256', key).update('granite-principal-v1\0').update(principalKey(principal)).digest('hex'), active: keyId === ring.active };
    });
  });
}
