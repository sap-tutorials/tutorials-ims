'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

let child;
let base;

before(async () => {
  // Boot the actual SAP Application Router with no service bindings or credentials.
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      PORT: '0',
      NODE_ENV: 'test',
      VCAP_SERVICES: '{}',
      REDIRECT_ORIGIN: 'https://developers.sap.com',
      REDIRECT_STATUS: '302'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Application Router startup timeout: ' + output)), 15000);
    function capture(chunk) {
      output += chunk.toString();
      const port = output.match(/Application router is listening on port: (\d+)/);
      if (port) { base = 'http://127.0.0.1:' + port[1]; clearTimeout(timer); resolve(); }
    }
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('Application Router exited ' + code + ': ' + output)); });
  });
});

after(async () => {
  if (child && child.exitCode === null) {
    await new Promise((resolve) => { child.once('exit', resolve); child.kill(); });
  }
});

function localRequest(url, options = {}) {
  return fetch(base + url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(5000) });
}

test('unbound SAP router serves health and public redirects without login or cookies', async () => {
  const health = await localRequest('/healthz');
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok\n');
  const redirect = await localRequest('/showcaseBadges/13911/1/5?png=true');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://developers.sap.com/community/showcaseBadges/13911/1/5?png=true');
  assert.equal(redirect.headers.get('set-cookie'), null);
  assert.equal(await redirect.text(), '');
});

test('SAP static routes serve the FLP bridge, including query strings', async () => {
  const flp = await localRequest('/flp/?lang=de');
  assert.equal(flp.status, 200);
  assert.match(await flp.text(), /src="\/flp-redirect.js"/);
  const script = await localRequest('/flp-redirect.js?version=1');
  assert.equal(script.status, 200);
  assert.match(await script.text(), /window.location.hash/);
});

test('a multipart POST receives a method-preserving redirect without contacting the destination', async () => {
  const res = await localRequest('/upload_selfie', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=test' },
    body: '--test\r\nContent-Disposition: form-data; name="selectedPic"\r\n\r\nThomas\r\n--test--\r\n'
  });
  assert.equal(res.status, 307);
  assert.equal(res.headers.get('location'), 'https://developers.sap.com/community/upload_selfie');
});

test('retired contest JSON and missing assets remain explicit after SAP middleware integration', async () => {
  const retired = await localRequest('/devtoberfest/profile/13911');
  assert.equal(retired.status, 410);
  assert.equal((await retired.json()).error, 'LEGACY_CONTEST_RETIRED');
  assert.equal((await localRequest('/images/devtoberfest/old-promo.png')).status, 404);
  assert.equal((await localRequest('/activity/13911', { method: 'HEAD' })).status, 302);
});
