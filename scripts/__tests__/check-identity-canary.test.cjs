'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
const { target, checkRuntime } = require('../../app/identity-canary/boundary.cjs');
const { checkCfConfig, checkDescriptor, readSource, root } = require('../check-identity-canary.cjs');

function runtime() {
  return { NODE_ENV: 'production', CANARY_COMPONENT: 'router', DYNAMIC_IDENTITY_PROVIDER: 'true',
    destinations: JSON.stringify([{ name: 'identity-canary-backend', url: 'https://' + target.backendHost, forwardAuthToken: true }]),
    VCAP_APPLICATION: JSON.stringify({ cf_api: target.cfApi, space_id: target.spaceId,
      organization_id: target.orgId, application_name: target.appName }),
    VCAP_SERVICES: JSON.stringify({ xsuaa: [{ name: target.serviceName, label: 'xsuaa',
      plan: 'application', credentials: { subaccountid: target.subaccountId, identityzoneid: target.subaccountId,
        url: target.uaaUrl, xsappname: target.xsappname + '!t100', clientid: 'fixture-client', clientsecret: 'fixture-only' } }] }) };
}
function rejectsRuntime(change) {
  const env = runtime(); change(env);
  assert.throws(() => checkRuntime(env), /boundary rejected; configuration details withheld/);
}
function source() {
  const yaml = require('yaml');
  return { mta: yaml.parse(fs.readFileSync(path.join(root, 'mta-identity-canary.yaml'), 'utf8')),
    security: JSON.parse(fs.readFileSync(path.join(root, 'app/identity-canary/xs-security.json'), 'utf8')) };
}

test('only the exact new DEV runtime and its single XSUAA binding pass', () => {
  assert.equal(checkRuntime(runtime()), true);
  readSource();
});

test('wrong API, organization, space and app fail closed', () => {
  for (const key of ['cf_api', 'organization_id', 'space_id', 'application_name']) {
    rejectsRuntime(env => { const app = JSON.parse(env.VCAP_APPLICATION); app[key] = 'wrong'; env.VCAP_APPLICATION = JSON.stringify(app); });
  }
});

test('shared zone, binding overrides, wrong service and multiple bindings fail closed', () => {
  for (const key of ['subaccountid', 'identityzoneid', 'url', 'xsappname', 'clientid', 'clientsecret']) {
    rejectsRuntime(env => { const services = JSON.parse(env.VCAP_SERVICES); services.xsuaa[0].credentials[key] = ''; env.VCAP_SERVICES = JSON.stringify(services); });
  }
  for (const key of ['name', 'label', 'plan']) {
    rejectsRuntime(env => { const services = JSON.parse(env.VCAP_SERVICES); services.xsuaa[0][key] = 'other'; env.VCAP_SERVICES = JSON.stringify(services); });
  }
  rejectsRuntime(env => { const services = JSON.parse(env.VCAP_SERVICES); services.xsuaa.push(services.xsuaa[0]); env.VCAP_SERVICES = JSON.stringify(services); });
  for (const binding of ['identity', 'hana', 'redis', 'destination', 'credstore', 'user-provided']) {
    rejectsRuntime(env => { const services = JSON.parse(env.VCAP_SERVICES); services[binding] = []; env.VCAP_SERVICES = JSON.stringify(services); });
  }
});

test('absent or malformed bindings cannot use a local fallback', () => {
  for (const value of [undefined, '', 'null', '[]', '{}', 'not-json-fixture-only']) {
    rejectsRuntime(env => { env.VCAP_SERVICES = value; });
    rejectsRuntime(env => { env.VCAP_APPLICATION = value; });
  }
});

test('environment overrides cannot broaden the pinned destination or identity trust', () => {
  for (const key of ['DESTINATIONS', 'UAA_SERVICE_NAME', 'UAA_SERVICE',
    'SAP_JWT_TRUST_ACL', 'TENANT_HOST_PATTERN', 'SAAS_APPROUTER', 'XS_ENV_FILE', 'SERVICE_BINDING_ROOT',
    'VCAP_SERVICES_FILE_PATH', 'VCAP_SERVICES_FILE', 'NODE_OPTIONS', 'XSUAA_PRIVATE_KEY',
    'IAS_SERVICE_NAME', 'EXT_SESSION_MGT_INSTANCE']) {
    rejectsRuntime(env => { env[key] = ''; });
  }
  rejectsRuntime(env => { env.NODE_ENV = 'development'; });
  rejectsRuntime(env => { env.DYNAMIC_IDENTITY_PROVIDER = 'false'; });
  for (const value of ['', '[]', '{"name":"other"}', JSON.stringify([{ name: 'identity-canary-backend', url: 'https://production.example', forwardAuthToken: true }])]) {
    rejectsRuntime(env => { env.destinations = value; });
  }
  rejectsRuntime(env => { env.CANARY_COMPONENT = 'backend'; });
});

test('backend accepts only its exact canary app and cannot configure destinations', () => {
  const env = runtime();
  env.CANARY_COMPONENT = 'backend';
  const app = JSON.parse(env.VCAP_APPLICATION); app.application_name = target.backendName;
  env.VCAP_APPLICATION = JSON.stringify(app);
  delete env.destinations; delete env.DYNAMIC_IDENTITY_PROVIDER;
  assert.equal(checkRuntime(env, 'backend'), true);
  assert.throws(() => checkRuntime({ ...env, destinations: '[]' }, 'backend'));
  assert.throws(() => checkRuntime({ ...env, DYNAMIC_IDENTITY_PROVIDER: 'true' }, 'backend'));
  assert.throws(() => checkRuntime(env, 'router'));
});

test('pre-deploy check rejects original shared DEV even though API is identical', () => {
  const config = { Target: target.cfApi, OrganizationFields: { GUID: target.orgId, Name: target.orgName },
    SpaceFields: { GUID: target.spaceId, Name: target.spaceName } };
  checkCfConfig(config);
  for (const [section, key] of [['OrganizationFields', 'GUID'], ['OrganizationFields', 'Name'],
    ['SpaceFields', 'GUID'], ['SpaceFields', 'Name']]) {
    const copy = structuredClone(config); copy[section][key] = 'shared-dev';
    assert.throws(() => checkCfConfig(copy));
  }
  assert.throws(() => checkCfConfig({ ...config, Target: target.cfApi + '.evil.example' }));
});

test('MTA rejects additional apps, services, bindings, routes and properties', () => {
  for (const mutate of [
    mta => mta.modules.push(structuredClone(mta.modules[0])),
    mta => mta.resources.push(structuredClone(mta.resources[0])),
    mta => mta.modules[0].requires.push({ name: 'tutorials-hana' }),
    mta => mta.modules[0].parameters.routes.push({ route: 'production.example' }),
    mta => { mta.modules[0].properties.destinations = '[]'; },
    mta => { mta.resources[0].type = 'org.cloudfoundry.existing-service'; },
    mta => { mta.resources[0].parameters.config = { xsappname: 'shared' }; },
    mta => { mta['build-parameters'] = { 'before-all': [] }; }
  ]) {
    const { mta, security } = source(); mutate(mta);
    assert.throws(() => checkDescriptor(mta, security));
  }
});

test('scope grants and OAuth redirects stay canary-only', () => {
  for (const mutate of [
    security => security.scopes.push({ name: 'uaa.user' }),
    security => security['role-templates'][0]['scope-references'].push('production.Admin'),
    security => security['oauth2-configuration']['redirect-uris'].push('https://*.example/login/callback'),
    security => { security.authorities = ['$ACCEPT_GRANTED_AUTHORITIES']; }
  ]) {
    const { mta, security } = source(); mutate(security);
    assert.throws(() => checkDescriptor(mta, security));
  }
});

test('public routes never match a private page, including query strings and alternate paths', () => {
  const routes = require('../../app/identity-canary/xs-app.json').routes;
  const match = url => routes.find(route => new RegExp(route.source).test(url));
  for (const url of ['/', '/?a=1', '/index.html', '/index.html?a=1']) {
    assert.equal(match(url)?.localDir, 'public');
  }
  for (const url of ['/verified', '/verified?sap_idp=sap.default', '/verified?sap_idp=sap.custom,GitHub']) {
    assert.equal(match(url)?.authenticationType, 'xsuaa');
    assert.equal(match(url)?.scope, '$XSAPPNAME.CanaryAccess');
    assert.equal(match(url)?.destination, 'identity-canary-backend');
  }
  for (const url of ['/verified.html', '/private/verified.html', '/public/../private/verified.html',
    '/index.html/../private/verified.html', '/%2e%2e/private/verified.html', '/verified/']) assert.equal(match(url), undefined);
});

test('author and administrator routes retain XSUAA scope checks and SAP-default links', () => {
  const routes = require('../../app/identity-canary/xs-app.json').routes;
  for (const url of ['/author-check', '/admin-check?sap_idp=sap.custom,GitHub']) {
    const route = routes.find(r => new RegExp(r.source).test(url));
    assert.equal(route?.authenticationType, 'xsuaa');
    assert.equal(route?.scope, '$XSAPPNAME.CanaryAccess');
    assert.equal(route?.destination, 'identity-canary-backend');
  }
  const home = fs.readFileSync(path.join(root, 'app/identity-canary/public/index.html'), 'utf8');
  assert.match(home, /author-check\?sap_idp=sap.default/);
  assert.match(home, /admin-check\?sap_idp=sap.default/);
  assert.equal(/(?:author-check|admin-check)\?sap_idp=sap.custom/.test(home), false);
});

test('startup rejects malformed credentials before importing AppRouter without echoing values', () => {
  const env = { ...process.env, VCAP_APPLICATION: 'fixture-only-must-not-print', VCAP_SERVICES: 'fixture-only-must-not-print' };
  delete env.NODE_OPTIONS;
  const result = spawnSync(process.execPath, ['app/identity-canary/server.cjs'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Identity canary startup rejected/);
  assert.equal((result.stdout + result.stderr).includes('fixture-only-must-not-print'), false);
});

test('real AppRouter serves only public files and protects query-bearing verification routes', async () => {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const env = { ...process.env, ...runtime(), PORT: String(port) };
  delete env.NODE_OPTIONS;
  const services = JSON.parse(env.VCAP_SERVICES);
  services.xsuaa[0].tags = ['xsuaa'];
  Object.assign(services.xsuaa[0].credentials, { uaadomain: 'authentication.eu10.hana.ondemand.com',
    identityzone: 'tutorial-system-dev', tenantmode: 'dedicated' });
  env.VCAP_SERVICES = JSON.stringify(services);
  const child = spawn(process.execPath, ['app/identity-canary/server.cjs'], { cwd: root, env, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  const get = url => fetch(base + url, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
  try {
    let home;
    // Allow cold SDK/AppRouter startup on slower worktrees; keep all HTTP assertions.
    for (let attempt = 0; attempt < 600 && !home; attempt++) {
      assert.equal(child.exitCode, null, 'AppRouter should start with the fixture binding');
      try { home = await get('/'); } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(home, 'AppRouter should listen');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Tutorials DEV sign-in check/);
    assert.match(home.headers.get('cache-control'), /no-store/);
    for (const url of ['/verified.html', '/private/verified.html', '/public/../private/verified.html']) {
      const response = await get(url);
      assert.equal(response.status, 404);
      assert.equal((await response.text()).includes('DEV access verified'), false);
    }
    for (const url of ['/verified', '/verified?sap_idp=sap.default', '/verified?sap_idp=sap.custom,GitHub']) {
      const response = await get(url);
      assert.ok([200, 302, 303].includes(response.status));
      const html = await response.text();
      assert.equal(html.includes('DEV access verified'), false);
      if (response.status === 200) {
        const bootstrap = html.match(/location="([^"]+)"/);
        assert.ok(bootstrap);
        assert.equal(new URL(bootstrap[1]).origin, target.uaaUrl);
      }
      else assert.equal(new URL(response.headers.get('location')).origin, target.uaaUrl);
    }
    const invalidToken = await fetch(base + '/verified', { redirect: 'manual',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Authorization: 'Bearer fixture-invalid-token' } });
    assert.equal(invalidToken.status, 401);
    assert.equal((await invalidToken.text()).includes('DEV access verified'), false);
  } finally {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
  }
});
