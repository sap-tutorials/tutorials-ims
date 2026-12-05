'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {evaluateIdentityIsolation} = require('../check-dev-identity-isolation.cjs');

function manifest() {
  return {
    dev:{subaccountId:'11111111-1111-4111-8111-111111111111',xsuaaZoneId:'22222222-2222-4222-8222-222222222222',loginClientId:'33333333-3333-4333-8333-333333333333',iasIssuer:'https://dev-test.accounts.ondemand.com',iasRedirectUri:'https://dev-test.accounts.ondemand.com/oauth2/callback'},
    prod:{subaccountId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',xsuaaZoneId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',loginClientId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',iasIssuer:'https://prod-test.accounts.ondemand.com',iasRedirectUri:'https://prod-test.accounts.ondemand.com/oauth2/callback'},
  };
}

const shared = (result, field) => result.errors.some(error=>error.code==='shared_boundary'&&error.field===field);

test('separate public boundaries pass a static preflight and still require a live rehearsal', () => {
  const result = evaluateIdentityIsolation(manifest());
  assert.equal(result.ok, true);
  assert.equal(result.liveVerificationRequired, true);
});

test('PROD is a read-only reference and does not need a new callback setting', () => {
  const data=manifest();delete data.prod.iasRedirectUri;
  assert.equal(evaluateIdentityIsolation(data).ok,true);
});

test('different service clients do not establish separation inside one BTP subaccount', () => {
  const data = manifest(); data.dev.subaccountId=data.prod.subaccountId;
  assert.equal(shared(evaluateIdentityIsolation(data),'subaccountId'), true);
});

test('a different IAS tenant cannot compensate for a shared XSUAA zone', () => {
  const data = manifest(); data.dev.xsuaaZoneId=data.prod.xsuaaZoneId;
  assert.equal(shared(evaluateIdentityIsolation(data),'xsuaaZoneId'), true);
});

test('the selected policy rejects a shared IAS tenant with different application IDs', () => {
  const data = manifest(); data.dev.iasIssuer=data.prod.iasIssuer; data.dev.iasRedirectUri=data.prod.iasRedirectUri;
  assert.equal(shared(evaluateIdentityIsolation(data),'iasIssuer'), true);
});

test('actual browser login client must differ even when service binding IDs differ', () => {
  const data = manifest(); data.dev.loginClientId=data.prod.loginClientId;
  assert.equal(shared(evaluateIdentityIsolation(data),'loginClientId'), true);
});

test('URL and UUID spelling cannot hide a shared boundary', () => {
  const data = manifest();data.dev.loginClientId=data.prod.loginClientId.toUpperCase();
  data.dev.iasIssuer='HTTPS://PROD-TEST.accounts.ondemand.com:443/';data.dev.iasRedirectUri=data.prod.iasRedirectUri;
  const result=evaluateIdentityIsolation(data);
  assert.equal(shared(result,'loginClientId'), true);
  assert.equal(shared(result,'iasIssuer'), true);
});

test('every required field fails closed when evidence is missing', () => {
  for(const environment of ['dev','prod']) for(const field of ['subaccountId','xsuaaZoneId','loginClientId','iasIssuer',...(environment==='dev'?['iasRedirectUri']:[])]) {
    const data=manifest();delete data[environment][field];assert.equal(evaluateIdentityIsolation(data).ok,false);
  }
  assert.equal(evaluateIdentityIsolation(null).ok,false);
});

test('non-tenant URLs and credential-bearing issuer strings are rejected without echoing values', () => {
  for(const value of ['http://dev-test.accounts.ondemand.com','https://user:private-value@dev-test.accounts.ondemand.com','https://dev-test.accounts.ondemand.com/path','https://dev-test.accounts.ondemand.com?token=private-value','https://dev-test.accounts.ondemand.com#fragment','https://dev-test.accounts.ondemand.com.evil.example','https://.accounts.ondemand.com','https://dev-test.accounts.ondemand.com:444',' https://dev-test.accounts.ondemand.com']) {
    const data=manifest();data.dev.iasIssuer=value;const result=evaluateIdentityIsolation(data);
    assert.equal(result.ok,false);assert.equal(JSON.stringify(result).includes('private-value'),false);
  }
});

test('the IAS callback must match the selected tenant exactly', () => {
  for(const value of ['https://prod-test.accounts.ondemand.com/oauth2/callback','https://dev-test.accounts.ondemand.com/oauth2/callback/','https://dev-test.accounts.ondemand.com/oauth2/callback?extra=1','https://dev-test.accounts.ondemand.com/oauth2/callback#fragment']) {
    const data=manifest();data.dev.iasRedirectUri=value;assert.equal(evaluateIdentityIsolation(data).ok,false);
  }
});

test('separator lookalikes cannot masquerade as native IAS hostnames', () => {
  for(const value of ['https://dev.accounts-ondemand.com','https://dev-accounts.ondemand.com','https://dev.accounts.cloud-sap']) {
    const data=manifest();data.dev.iasIssuer=value;data.dev.iasRedirectUri=value+'/oauth2/callback';
    assert.equal(evaluateIdentityIsolation(data).ok,false);
  }
});

test('CLI distinguishes passing, unsafe and malformed manifests without leaking input', () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'granite-identity-test-'));
  const script=path.resolve(__dirname,'../check-dev-identity-isolation.cjs');
  const file=path.join(directory,'identity.json');
  try {
    fs.writeFileSync(file,JSON.stringify(manifest()));
    assert.equal(spawnSync(process.execPath,[script,file],{encoding:'utf8'}).status,0);
    const data=manifest();data.dev.subaccountId=data.prod.subaccountId;fs.writeFileSync(file,JSON.stringify(data));
    const unsafe=spawnSync(process.execPath,[script,file],{encoding:'utf8'});assert.equal(unsafe.status,1);assert.match(unsafe.stdout,/shared_boundary/);
    fs.writeFileSync(file,'{"password":"private-value",');
    const malformed=spawnSync(process.execPath,[script,file],{encoding:'utf8'});assert.equal(malformed.status,2);assert.equal((malformed.stdout+malformed.stderr).includes('private-value'),false);
    assert.equal(spawnSync(process.execPath,[script],{encoding:'utf8'}).status,2);
  } finally {
    // Explicit temporary files only; no recursive deletion or computed moves.
    fs.unlinkSync(file);fs.rmdirSync(directory);
  }
});
