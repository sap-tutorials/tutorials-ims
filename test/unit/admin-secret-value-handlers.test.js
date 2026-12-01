// test/unit/admin-secret-value-handlers.test.js
// Phase 2-C (#465). Unit tests for the 4 OData handlers on Secrets.
//
// Mock strategy (selected after spike of vi.mock/vi.spyOn — see commit body):
//   - vi.mock cannot intercept CDS-runtime-loaded modules (admin-service.js
//     resolves `./lib/credstore.js` through CDS's loader, not vitest's).
//     Same applies to jose imported from credstore.js.
//   - Instead we stand up a fake BTP credstore by:
//       1. Generating a real RSA key pair in the test process.
//       2. Setting VCAP_SERVICES with the real PKCS8 private key.
//       3. Stubbing globalThis.fetch (credstore.js uses native fetch).
//       4. Tests that exercise the read path encrypt their plaintext
//          envelope into a real RSA-OAEP-256/A256GCM JWE that the real
//          jose library will decrypt.

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { CompactEncrypt, importSPKI } from 'jose';
import cds from '@sap/cds';

// Step 1: generate a real RSA key pair. The private key (PKCS8 PEM) goes
// into VCAP_SERVICES; the public key encrypts read-path JWEs in tests.
const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// Step 2: VCAP_SERVICES — must be set BEFORE @sap/xsenv is imported anywhere
// (and BEFORE cds.test boots).
process.env.VCAP_SERVICES = JSON.stringify({
  credstore: [{
    name: 'credstore-mock',
    label: 'credstore',
    tags: ['credstore'],
    credentials: {
      url: 'https://mock-credstore.test',
      username: 'mock-user',
      password: 'mock-pass',
      encryption: {
        client_private_key: privateKey,
      },
    },
  }],
});

// Helper: encrypt a plaintext envelope as a real JWE the production
// jose code-path will decrypt. Returns the compact JWE string that
// credstore.js consumes via `await res.text()` in readSecret.
async function makeJwe(plaintext) {
  const pub = await importSPKI(publicKey, 'RSA-OAEP-256');
  return new CompactEncrypt(new TextEncoder().encode(plaintext))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })
    .encrypt(pub);
}

// BLOCKING 2 (verified against test/unit/author-service.test.js): module-top
// cds.test('serve', ...) auto-deploys schema + serves the OData runtime.
const project = cds.test('serve', '--project', '.', '--in-memory');

const ADMIN_USER = { id: 'admin@test', roles: ['Admin'] };

// Fetch stub state. Tests set _fetchHandler before invoking a handler that
// will end up calling globalThis.fetch via credstore.js.
let _origFetch;
let _fetchHandler = null;

beforeAll(() => {
  _origFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (url, init) => {
    if (!_fetchHandler) {
      throw new Error('fetch called without a handler set in the current test');
    }
    return _fetchHandler(url, init);
  });
});

afterAll(() => {
  globalThis.fetch = _origFetch;
});

beforeEach(async () => {
  const { Secrets } = cds.entities('com.sap.developers.ims');
  await DELETE.from(Secrets);
  _fetchHandler = null;
  globalThis.fetch.mockClear();
});

async function seedSecret({ key, kind = 'salt', rotationDocsUrl = '', lastRotatedAt = null } = {}) {
  const { Secrets } = cds.entities('com.sap.developers.ims');
  const ID = cds.utils.uuid();
  await INSERT.into(Secrets).entries({
    ID, key, kind, rotationDocsUrl, lastRotatedAt,
    description: `test ${key}`,
  });
  return { ID, key, kind };
}

// Helper: invoke a bound action. Wraps the verified `tx.send({ event,
// entity, params, data })` pattern (the canonical CAP V4 shape).
async function callAction(eventName, secretId, data = {}) {
  const srv = await cds.connect.to('AdminService');
  return srv.tx({ user: ADMIN_USER }, (tx) =>
    tx.send({ event: eventName, entity: 'AdminService.Secrets', params: [{ ID: secretId }], data })
  );
}

// Simple response factory matching the subset of Response that credstore.js
// uses (status, ok, text(), JSON not used by these paths).
function fakeRes({ status = 200, body = '' } = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
  };
}

describe('setSecretValue (#465)', () => {
  it.each(['CONTENT_API_KEY', 'SMTP_PASS', 'TUTORIALS_APP_PRIVATE_KEY', 'UNMAPPED_CREDENTIAL'])('allows authorized manual %s updates without changing verified rotation history', async key => {
    const value = 'fixture-private-manual-value', before = '2026-11-01T00:00:00.000Z';
    _fetchHandler = async (_url, init) => (init?.method ?? 'GET') === 'POST'
      ? fakeRes({ status: 201 }) : fakeRes({ body: await makeJwe(JSON.stringify({ value })) });
    const { ID } = await seedSecret({ key, lastRotatedAt: before });
    const resolver = globalThis[Symbol.for('com.sap.developers.ims:secret-resolver')];
    const presence = globalThis[Symbol.for('com.sap.developers.ims:secret-presence')];
    resolver.cache.set(key, { value: 'fixture-old-cached-value', expiresAt: Date.now() + 300000 });
    presence.cache.set(key, { present: false, expiresAt: Date.now() + 300000 });
    const result = await callAction('setSecretValue', ID, { value });
    expect(result).toMatchObject({ written: true, lastRotatedAt: null });
    const { Secrets } = cds.entities('com.sap.developers.ims');
    expect((await SELECT.one.from(Secrets).where({ ID })).lastRotatedAt).toBe(before);
    expect(JSON.stringify(result)).not.toContain(value);
    expect(resolver.cache.has(key)).toBe(false); expect(presence.cache.has(key)).toBe(false);
  });
  it('configuration-only write verifies credstore without stamping a rotation', async () => {
    // #1018: writer path now issues a POST followed by a GET (read-back
    // verify). The mock returns 201 to the write and a real JWE envelope
    // matching `newval` to the read — same value → guard passes.
    _fetchHandler = async (url, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        expect(String(url)).toContain('/password');
        const body = JSON.parse(init.body);
        expect(body).toEqual({ name: 'SMTP_HOST', value: 'newval' });
        return fakeRes({ status: 201 });
      }
      // read-back
      const jwe = await makeJwe(JSON.stringify({ value: 'newval' }));
      return fakeRes({ status: 200, body: jwe });
    };
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'smtp-config' });
    const result = await callAction('setSecretValue', ID, { value: 'newval' });
    expect(result.written).toBe(true);
    expect(result.lastRotatedAt).toBeNull();
    const { Secrets } = cds.entities('com.sap.developers.ims');
    expect((await SELECT.one.from(Secrets).where({ ID })).lastRotatedAt).toBeNull();
  });

  it('rejects empty value with 400', async () => {
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'smtp-config' });
    await expect(callAction('setSecretValue', ID, { value: '' }))
      .rejects.toMatchObject({ code: 400 });
  });

  // #1018 — silent-write-failure guard. If the credstore returns 2xx to
  // the POST but a subsequent read returns 404 (or a mismatched value),
  // treat the write as unverified and 500 the operation. Regression
  // canary for the 2026-07-06 CONTENT_API_KEY silent-drift outage.
  it('#1018: read-back miss (write claimed OK, read returned null) fails with 500', async () => {
    _fetchHandler = async (url, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return fakeRes({ status: 201 });   // write "succeeded"
      }
      return fakeRes({ status: 404 });     // …but value not readable
    };
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'smtp-config' });
    await expect(callAction('setSecretValue', ID, { value: 'newval' }))
      .rejects.toMatchObject({ code: 500 });
  });

  it('#1018: read-back mismatch (stale value) fails with 500', async () => {
    _fetchHandler = async (url, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return fakeRes({ status: 201 });
      }
      const jwe = await makeJwe(JSON.stringify({ value: 'STALE_DIFFERENT_VALUE' }));
      return fakeRes({ status: 200, body: jwe });
    };
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'smtp-config' });
    await expect(callAction('setSecretValue', ID, { value: 'newval' }))
      .rejects.toMatchObject({ code: 500 });
  });
  it.each(['write', 'read-back'])('withholds credential-bearing %s errors and preserves history on an unverified manual save', async failure => {
    const marker = 'fixture-private-error-material', before = '2026-11-01T00:00:00.000Z';
    _fetchHandler = async (_url, init) => {
      if ((init?.method ?? 'GET') === 'POST') return fakeRes({ status: failure === 'write' ? 500 : 201, body: marker });
      throw new Error(marker);
    };
    const { ID } = await seedSecret({ key: 'SMTP_PASS', lastRotatedAt: before });
    const error = await callAction('setSecretValue', ID, { value: marker }).then(() => null, error => error);
    expect(error).toMatchObject({ code: 500 }); expect(error.message).not.toContain(marker);
    const { Secrets } = cds.entities('com.sap.developers.ims');
    expect((await SELECT.one.from(Secrets).where({ ID })).lastRotatedAt).toBe(before);
  });
});

describe('externally managed CI credential', () => {
  it.each(['setSecretValue', 'rotateSecretValue', 'clearSecretValue', 'revealSecretValue'])('refuses %s without calling Credential Store', async event => {
    const { ID } = await seedSecret({ key: 'AI_AUTHOR_AICORE_SERVICE_KEY', kind: 'service-key' });
    await expect(callAction(event, ID, event === 'setSecretValue' ? { value: 'test-only-not-for-credstore' } : {})).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('reports missing history, not a missing Credential Store value, for external CI metadata', async () => {
    await seedSecret({ key: 'AI_AUTHOR_AICORE_SERVICE_KEY', kind: 'service-key' });
    const srv = await cds.connect.to('AdminService');
    const warnings = await srv.tx({ user: ADMIN_USER }, tx => tx.send({ event: 'secretWarnings' }));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ key: 'AI_AUTHOR_AICORE_SERVICE_KEY', reason: 'missing-history', severity: 'WARNING' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('keeps externally managed value presence unknown in the Admin projection', async () => {
    const { ID } = await seedSecret({ key: 'AI_AUTHOR_AICORE_SERVICE_KEY', kind: 'service-key' });
    const srv = await cds.connect.to('AdminService');
    const row = await srv.tx({ user: ADMIN_USER }, tx => tx.read('Secrets', ID));
    expect(row.hasValue).toBeNull(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('keeps policy warnings restricted to Admin callers', async () => {
    const srv = await cds.connect.to('AdminService');
    await expect(srv.tx({ user: { id: 'non-admin@test', roles: [] } }, tx => tx.send({ event: 'secretWarnings' })))
      .rejects.toMatchObject({ code: 403 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('coordinated rotation safety gate', () => {
  it.each(['CONTENT_API_KEY', 'TUTORIALS_APP_PRIVATE_KEY', 'SMTP_PASS', 'UNMAPPED_CREDENTIAL'])('keeps automatic rotation and destructive clearing of %s gated', async key => {
    const { ID } = await seedSecret({ key });
    for (const action of ['rotateSecretValue', 'clearSecretValue']) {
      await expect(callAction(action, ID))
        .rejects.toMatchObject({ code: 409, message: expect.stringContaining('coordinated') });
    }
    const { Secrets } = cds.entities('com.sap.developers.ims');
    expect((await SELECT.one.from(Secrets).where({ ID })).lastRotatedAt).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('does not trust a credential kind relabeled as configuration', async () => {
    const { ID } = await seedSecret({ key: 'CONTENT_API_KEY', kind: 'smtp-config' });
    await expect(callAction('clearSecretValue', ID)).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('keeps direct mutation restricted to Admin callers before the readiness check', async () => {
    const { ID } = await seedSecret({ key: 'CONTENT_API_KEY' });
    const srv = await cds.connect.to('AdminService');
    await expect(srv.tx({ user: { id: 'non-admin@test', roles: [] } }, tx => tx.send({
      event: 'setSecretValue', entity: 'AdminService.Secrets', params: [{ ID }], data: { value: 'test-replacement' },
    }))).rejects.toMatchObject({ code: 403 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('preserves authorized metadata edits without accessing a credential', async () => {
    const { ID } = await seedSecret({ key: 'CONTENT_API_KEY' });
    const srv = await cds.connect.to('AdminService');
    await srv.tx({ user: ADMIN_USER }, tx => tx.update('Secrets', ID).set({ description: 'verified metadata edit', rotationOwner: 'owner@example.test' }));
    const { Secrets } = cds.entities('com.sap.developers.ims');
    const row = await SELECT.one.from(Secrets).where({ ID });
    expect(row).toMatchObject({ description: 'verified metadata edit', rotationOwner: 'owner@example.test', lastRotatedAt: null });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('rotateSecretValue (#465)', () => {
  it('self-gen salt requires coordinated execution without minting or writing', async () => {
    const { ID } = await seedSecret({ key: 'TEST_ROT_SALT', kind: 'salt' });
    await expect(callAction('rotateSecretValue', ID)).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('self-gen content API key cannot bypass shared-copy coordination', async () => {
    const { ID } = await seedSecret({ key: 'TEST_ROT_API', kind: 'content-api-key' });
    await expect(callAction('rotateSecretValue', ID)).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('vendor-side kind requires the same coordination, not a misleading rotation response', async () => {
    // Vendor-side path never calls fetch — leave handler null so any
    // accidental call would throw and fail the test loudly.
    const { ID } = await seedSecret({
      key: 'TEST_ROT_GH', kind: 'github-pat',
      rotationDocsUrl: 'https://docs.example.com/rotate',
    });
    await expect(callAction('rotateSecretValue', ID)).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('does not generate a value for a configuration identifier with a misleading kind', async () => {
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'salt' });
    await expect(callAction('rotateSecretValue', ID)).rejects.toMatchObject({ code: 409 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('clearSecretValue (#465)', () => {
  it('configuration-only clear deletes the non-credential entry', async () => {
    let observed = null;
    _fetchHandler = async (url, init) => {
      observed = { url: String(url), method: init.method };
      return fakeRes({ status: 200 });
    };
    const { ID } = await seedSecret({ key: 'SMTP_HOST', kind: 'smtp-config' });
    const result = await callAction('clearSecretValue', ID);
    expect(result.cleared).toBe(true);
    expect(observed.method).toBe('DELETE');
    expect(observed.url).toContain('name=SMTP_HOST');
  });
});

describe('revealSecretValue (#465)', () => {
  it('happy-path: returns value + expiresAt ~30s ahead', async () => {
    // Encrypt the plaintext envelope as a real RSA-OAEP-256 / A256GCM JWE
    // — the production jose decrypt path then verifies it.
    const jwe = await makeJwe(JSON.stringify({ value: 'secret-plaintext' }));
    _fetchHandler = async () => fakeRes({ status: 200, body: jwe });
    const { ID } = await seedSecret({ key: 'TEST_REVEAL' });
    const result = await callAction('revealSecretValue', ID);
    expect(result.value).toBe('secret-plaintext');
    const delta = new Date(result.expiresAt).getTime() - Date.now();
    expect(delta).toBeGreaterThan(25_000);
    expect(delta).toBeLessThanOrEqual(30_000);
  });

  it('when no value stored: rejects with 404', async () => {
    _fetchHandler = async () => fakeRes({ status: 404 });
    const { ID } = await seedSecret({ key: 'TEST_NO_VAL' });
    await expect(callAction('revealSecretValue', ID))
      .rejects.toMatchObject({ code: 404 });
  });
});

// #1154: GitHub App installation-token cache flush on App-credential rotation.
// vi.mock cannot intercept CDS-runtime-loaded modules (same constraint as the
// rest of this file). Instead we inspect the globalThis singleton that
// github-app-token.js uses for its cache: if a fake token is primed and the
// handler clears it, invalidateInstallationToken() was called. If the handler
// skips it for a non-App key the token must remain.
describe('installation-token cache flush on App-credential rotation (#1154)', () => {
  const APP_TOKEN_KEY = Symbol.for('com.sap.developers.ims:github-app-token');

  function primeTokenCache(token = 'fake-tok', expiresAtMs = Date.now() + 3_600_000) {
    // Ensure the singleton exists (github-app-token.js creates it lazily on
    // first import; since admin-service.js imports it, it exists after boot).
    const state = (globalThis[APP_TOKEN_KEY] ??= { token: null, expiresAt: 0, warnedWindowAt: 0 });
    state.token = token;
    state.expiresAt = expiresAtMs;
  }

  function readTokenCache() {
    return globalThis[APP_TOKEN_KEY]?.token ?? null;
  }

  it('setSecretValue on TUTORIALS_APP_ID flushes installation-token cache without calling it a rotation', async () => {
    _fetchHandler = async (url, init) => {
      if ((init?.method ?? 'GET') === 'POST') return fakeRes({ status: 201 });
      const jwe = await makeJwe(JSON.stringify({ value: 'new-pem' }));
      return fakeRes({ status: 200, body: jwe });
    };
    const { ID } = await seedSecret({ key: 'TUTORIALS_APP_ID', kind: 'github-app-config' });
    primeTokenCache('should-be-flushed');
    expect(readTokenCache()).toBe('should-be-flushed');
    await callAction('setSecretValue', ID, { value: 'new-pem' });
    expect(readTokenCache()).toBeNull();
  });

  it('manual SMTP_PASS update preserves the unrelated installation-token cache', async () => {
    _fetchHandler = async (url, init) => {
      if ((init?.method ?? 'GET') === 'POST') return fakeRes({ status: 201 });
      const jwe = await makeJwe(JSON.stringify({ value: 'smtp-val' }));
      return fakeRes({ status: 200, body: jwe });
    };
    const { ID } = await seedSecret({ key: 'SMTP_PASS', kind: 'salt' });
    primeTokenCache('keep-me');
    await callAction('setSecretValue', ID, { value: 'smtp-val' });
    expect(readTokenCache()).toBe('keep-me');
    expect(globalThis.fetch).toHaveBeenCalled();
  });
});

// Regression test for the 2026-06-22 DEV bootstrap crash. When the Secrets
// metadata row was added via "Add Tracked Secret" in /admin-ui/#secrets-display,
// POST /admin/Secrets returned 502 because @cap-js/audit-logging crashed in
// addDataSubjectForDetailsEntity() — the stale @PersonalData.IsPotentiallyPersonal
// field annotations on Secrets implied a DataSubject parent that doesn't exist.
// Removing those annotations (keeping EntitySemantics: 'Other') silences the
// crash. This test exercises the AdminService projection path that the UI
// uses (NOT the raw entity INSERT path the other tests in this file use),
// so the audit-logging plugin's CRUD interceptor fires.
describe('Secrets entity CREATE (#465 regression)', () => {
  it('POST /admin/Secrets succeeds without crashing audit-logging', async () => {
    const srv = await cds.connect.to('AdminService');
    const created = await srv.tx({ user: ADMIN_USER }, (tx) =>
      tx.create('Secrets').entries({
        key: 'TEST_NEW_SECRET',
        description: 'created via projection — should not crash audit-logging',
        kind: 'salt',
        rotationOwner: 'admin@test',
      })
    );
    expect(created).toBeDefined();
    // CAP 10 returns InsertResult (iterable of created keys), not the full
    // row. Read back explicitly to verify the row landed. Old shapes handled
    // for back-compat: row/array-of-rows, and the historical mock that
    // returned the payload.
    let row;
    if (created?.key) {
      row = created;
    } else if (Array.isArray(created) && created[0]?.key) {
      row = created[0];
    } else {
      const db = await cds.connect.to('db');
      const { Secrets } = cds.entities('com.sap.developers.ims');
      row = await SELECT.one.from(Secrets).where({ key: 'TEST_NEW_SECRET' });
    }
    expect(row?.key).toBe('TEST_NEW_SECRET');
  });
});
