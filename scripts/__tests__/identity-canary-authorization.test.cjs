'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { XsuaaService, errors: { ValidationError } } = require('../../app/identity-canary/node_modules/@sap/xssec');
const { target } = require('../../app/identity-canary/boundary.cjs');
const { issuer, key, principalFromContext, readGrants, permits } = require('../../app/identity-canary/authorization-policy.cjs');
const { authorizationGuard } = require('../../app/identity-canary/authorization-middleware.cjs');
const { createBackend } = require('../../app/identity-canary/backend.cjs');

// Mock SDK contexts test our authorization policy, not SAP's JWT verifier.
// Signed-token verification remains a required post-merge DEV rehearsal.
const uuidA = '11111111-1111-4111-8111-111111111111';
const uuidB = '22222222-2222-4222-8222-222222222222';
const now = Date.parse('2026-12-03T12:00:00.000Z');
function context(overrides = {}, scope = true) {
  return { token: { payload: { iss: issuer, zid: target.subaccountId, origin: 'sap.custom',
    user_uuid: uuidA, user_id: 'same-shadow-id', sub: 'same-shadow-subject', user_name: 'same@example.invalid',
    email: 'same@example.invalid', grant_type: 'authorization_code', ...overrides } }, checkLocalScope: name => name === 'CanaryAccess' && scope };
}
function grant(principal, roles = ['end-user']) {
  return { ...principal, roles, expiresAt: new Date(now + 60 * 60 * 1000).toISOString() };
}
const raw = grants => JSON.stringify({ version: 1, grants });
const customA = principalFromContext(context());
const customB = principalFromContext(context({ user_uuid: uuidB }));
const sapA = principalFromContext(context({ origin: 'sap.default' }));

test('same email, subject and XSUAA shadow user cannot share UUID grants', () => {
  const grants = readGrants(raw([grant(customA)]), now);
  assert.notEqual(key(customA), key(customB));
  assert.equal(permits(customA, 'end-user', grants, now), true);
  assert.equal(permits(customB, 'end-user', grants, now), false);
});

test('mutable email and shadow names cannot rekey a verified UUID identity', () => {
  const renamed = principalFromContext(context({ email: 'renamed@example.invalid', user_name: 'renamed', sub: 'changed' }));
  assert.equal(key(renamed), key(customA));
  assert.equal(principalFromContext(context({ user_uuid: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' })).principalId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
});

test('SAP-default authentication needs each explicit role grant', () => {
  assert.equal(permits(sapA, 'author', readGrants(undefined, now), now), false);
  const endUser = readGrants(raw([grant(sapA)]), now);
  assert.equal(permits(sapA, 'author', endUser, now), false);
  assert.equal(permits(sapA, 'admin', endUser, now), false);
  const author = readGrants(raw([grant(sapA, ['author'])]), now);
  assert.equal(permits(sapA, 'author', author, now), true);
  assert.equal(permits(sapA, 'admin', author, now), false);
  const admin = readGrants(raw([grant(sapA, ['admin'])]), now);
  assert.equal(permits(sapA, 'admin', admin, now), true);
});

test('signed SAP-default SAP IDs are accepted only with their own role grants', () => {
  for (const id of ['I123456', 'P123456', 'S0123456789']) {
    const sap = principalFromContext(context({ origin: 'sap.default', user_uuid: id }));
    assert.equal(sap.principalId, id);
    assert.equal(permits(sap, 'admin', readGrants(undefined, now), now), false);
    const grants = readGrants(raw([grant(sap, ['author', 'admin'])]), now);
    assert.equal(permits(sap, 'author', grants, now), true);
    assert.equal(permits(sap, 'admin', grants, now), true);
    assert.equal(permits(sapA, 'admin', grants, now), false);
    assert.equal(permits(principalFromContext(context({ origin: 'sap.default', user_uuid: 'I654321' })), 'admin', grants, now), false);
    assert.equal(principalFromContext(context({ user_uuid: id })), null);
  }
});

test('SAP-looking names, email and noncanonical IDs cannot establish identity', () => {
  for (const id of ['i123456', ' I123456', 'I123456 ', 'same@example.invalid']) {
    assert.equal(principalFromContext(context({ origin: 'sap.default', user_uuid: id })), null);
  }
  assert.equal(principalFromContext(context({ origin: 'sap.default', user_uuid: undefined,
    user_name: 'I123456', user_id: 'I123456' })), null);
  assert.throws(() => readGrants(raw([grant({ ...sapA, principalId: 'i123456' })]), now));
  const legacy = grant(customA); legacy.userUuid = legacy.principalId; delete legacy.principalId;
  assert.throws(() => readGrants(raw([legacy]), now));
});

test('alternate origins cannot inherit a SAP-default role even with the same UUID', () => {
  const grants = readGrants(raw([grant(sapA, ['author', 'admin'])]), now);
  assert.equal(permits(customA, 'author', grants, now), false);
  assert.equal(permits(customA, 'admin', grants, now), false);
  assert.notEqual(key(sapA), key(customA));
});

test('privileged alternate-provider grants are rejected as configuration errors', () => {
  for (const role of ['author', 'admin']) assert.throws(() => readGrants(raw([grant(customA, [role])]), now));
});

test('missing, malformed, foreign and client-credentials identities fail closed', () => {
  for (const override of [{ user_uuid: undefined }, { user_uuid: '' }, { user_uuid: 'same@example.invalid' },
    { user_uuid: '00000000-0000-0000-0000-000000000000' }, { user_id: '' }, { origin: 'GitHub' },
    { zid: 'shared-zone' }, { iss: issuer + '/foreign' }, { grant_type: 'client_credentials' }, { grant_type: undefined }]) {
    assert.equal(principalFromContext(context(override)), null);
  }
  assert.equal(principalFromContext(context({}, false)), null);
  assert.ok(principalFromContext(context({ grant_type: 'refresh_token' })));
});

test('grant config rejects broad roles, extra fields, duplicate identities and invalid expiry', () => {
  for (const mutate of [g => { g.zoneId = 'shared'; }, g => { g.issuer += '/foreign'; },
    g => { g.roles = ['end-user', 'end-user']; }, g => { g.roles = ['*']; }, g => { g.roles = []; },
    g => { g.email = 'same@example.invalid'; }, g => { g.expiresAt = 'never'; },
    g => { g.expiresAt = '2026-12-06T12:00:00.000Z'; }, g => { g.principalId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'; }]) {
    const g = grant(customA); mutate(g);
    assert.throws(() => readGrants(raw([g]), now));
  }
  assert.throws(() => readGrants(raw([grant(customA), grant(customA)]), now));
  for (const bad of ['', 'null', '[]', '{}', '{"version":1,"grants":[],"allowAll":true}', 'x'.repeat(16385)]) {
    assert.throws(() => readGrants(bad, now));
  }
});

test('expired and revoked grants deny an otherwise unchanged identity', () => {
  const g = grant(customA); g.expiresAt = new Date(now).toISOString();
  assert.equal(permits(customA, 'end-user', readGrants(raw([g]), now), now), false);
  assert.equal(permits(customA, 'end-user', readGrants(raw([]), now), now), false);
});

async function runGuard(guard, req) {
  const result = { next: false, status: null, body: '' };
  const res = { writeHead(status) { result.status = status; }, end(body) { result.body = body || ''; } };
  await guard(req, res, () => { result.next = true; });
  return result;
}

test('router validates its SAP-ID session token and uses a fresh SDK context configuration', async () => {
  const configs = [];
  const sapIdContext = context({ origin: 'sap.default', user_uuid: 'I123456' });
  const sapId = principalFromContext(sapIdContext);
  const guard = authorizationGuard({ service: {}, router: true, clock: () => now,
    grantSource: () => raw([grant(sapId, ['author'])]), validate: async (_service, config) => { configs.push(config); return sapIdContext; } });
  const req = { url: '/author-check?sap_idp=sap.custom,GitHub', session: { user: { token: { accessToken: 'fixture-session-jwt' } } } };
  assert.equal((await runGuard(guard, req)).next, true);
  assert.equal((await runGuard(guard, req)).next, true);
  assert.notEqual(configs[0], configs[1]);
  assert.equal(configs[0].jwt, 'fixture-session-jwt');
});

test('router rejects signed alternate origin despite query/header provider spoofing', async () => {
  const guard = authorizationGuard({ service: {}, router: true, clock: () => now,
    grantSource: () => raw([grant(sapA, ['admin'])]), validate: async () => context() });
  const result = await runGuard(guard, { url: '/admin-check?sap_idp=sap.default',
    headers: { 'x-origin': 'sap.default' }, session: { user: { token: { accessToken: 'fixture-session-jwt' } } } });
  assert.equal(result.status, 403); assert.equal(result.next, false);
});

test('router rechecks grants on every request and enforces revocation', async () => {
  let config = raw([grant(customA)]);
  const guard = authorizationGuard({ service: {}, router: true, clock: () => now,
    grantSource: () => config, validate: async () => context() });
  const req = { url: '/verified', session: { user: { token: { accessToken: 'same-session' } } } };
  assert.equal((await runGuard(guard, req)).next, true);
  config = raw([]);
  assert.equal((await runGuard(guard, req)).status, 403);
});

test('authentication and grant errors do not echo tokens or configuration', async () => {
  const invalid = authorizationGuard({ service: {}, validate: async () => { throw new ValidationError('private-fixture-must-not-appear'); } });
  const result = await runGuard(invalid, { url: '/verified' });
  assert.equal(result.status, 401); assert.equal(result.body.includes('private-fixture'), false);
  const unavailable = authorizationGuard({ service: {}, validate: async () => context(), grantSource: () => 'private-fixture-must-not-appear' });
  const fail = await runGuard(unavailable, { url: '/verified' });
  assert.equal(fail.status, 503); assert.equal(fail.body.includes('private-fixture'), false);
});

async function withBackend(options, action) {
  const server = createBackend(options); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { await action('http://127.0.0.1:' + server.address().port); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('direct backend independently checks UUID and SAP-ID role grants', async () => {
  const a = context(), b = context({ user_uuid: uuidB }), sap = context({ origin: 'sap.default', user_uuid: 'I123456' });
  await withBackend({ service: {}, clock: () => now, grantSource: () => raw([grant(customA), grant(principalFromContext(sap), ['author', 'admin'])]),
    validate: async (_service, { req }) => ({ 'Bearer a': a, 'Bearer b': b, 'Bearer sap': sap }[req.headers.authorization]) }, async base => {
    for (const [route, token, status] of [['/verified', 'a', 200], ['/verified', 'b', 403],
      ['/admin-check?sap_idp=sap.default', 'a', 403], ['/author-check', 'a', 403],
      ['/author-check', 'sap', 200], ['/admin-check', 'sap', 200]]) {
      const response = await fetch(base + route, { headers: { Authorization: 'Bearer ' + token, 'x-origin': 'sap.default' } });
      assert.equal(response.status, status);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const body = await response.text(); assert.equal(body.includes(uuidA), false); assert.equal(body.includes('same@example.invalid'), false);
      if (status === 403) assert.equal(body.includes('access verified'), false);
    }
  });
});

test('direct backend grants can expire or revoke without changing the token', async () => {
  let config = raw([grant(customA)]), time = now;
  await withBackend({ service: {}, clock: () => time, grantSource: () => config, validate: async () => context() }, async base => {
    assert.equal((await fetch(base + '/verified')).status, 200);
    time += 60 * 60 * 1000;
    assert.equal((await fetch(base + '/verified')).status, 403);
    time = now; config = raw([]);
    assert.equal((await fetch(base + '/verified')).status, 403);
  });
});

test('direct backend uses real SDK rejection for absent and malformed tokens', async () => {
  const service = new XsuaaService({ clientid: 'fixture-client', clientsecret: 'fixture-only',
    url: target.uaaUrl, uaadomain: 'authentication.eu10.hana.ondemand.com', identityzoneid: target.subaccountId,
    subaccountid: target.subaccountId, xsappname: target.xsappname + '!t100' });
  await withBackend({ service }, async base => {
    for (const headers of [{}, { Authorization: 'Bearer malformed-fixture' }]) {
      const r = await fetch(base + '/admin-check', { headers }); assert.equal(r.status, 401);
      assert.equal((await r.text()).includes('malformed-fixture'), false);
    }
    assert.equal((await fetch(base + '/health')).status, 200);
    assert.equal((await fetch(base + '/verified/')).status, 404);
    assert.equal((await fetch(base + '/verified', { method: 'POST' })).status, 405);
  });
});
