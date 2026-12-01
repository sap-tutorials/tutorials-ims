import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { validateProfile, executionBlockers } from '../src/config.mjs';
import { privateBindings } from '../src/bindings.mjs';
import { providerInstanceOnly } from '../src/destinations.mjs';
import { main } from '../src/main.mjs';

const profile = JSON.parse(await readFile(new URL('../profile.dev.json', import.meta.url), 'utf8'));
function environment() {
  return { VCAP_APPLICATION: JSON.stringify({ space_name: 'dev', application_uris: [] }),
    VCAP_SERVICES: JSON.stringify({
      destination: [{ name: profile.bindings.destination, label: 'destination', plan: 'lite', credentials: {} }],
      xsuaa: [{ name: profile.bindings.xsuaa, label: 'xsuaa', plan: 'application', credentials: {} }],
      hana: [{ name: profile.bindings.hana, label: 'hana', plan: 'hdi-shared', credentials: {} }]
    }) };
}
test('metadata profile is not execution approval', () => {
  assert.equal(validateProfile(profile).retirementApproved, false);
  assert.ok(executionBlockers().includes('COMPLETE_COPY_SCOPE_UNAPPROVED'));
  assert.throws(() => validateProfile({ ...profile, scopeAuthority: { approved: true } }), { code: 'AUTHORITY_CONTRACT_UNAVAILABLE' });
  assert.throws(() => validateProfile({ ...profile, retirementApproved: true }), { code: 'PROFILE_INVALID' });
});
test('profile rejects secret/config injection and wrong source alias', () => {
  assert.throws(() => validateProfile({ ...profile, token: 'canary' }), { code: 'PROFILE_INVALID' });
  assert.throws(() => validateProfile({ ...profile, source: { ...profile.source, alias: 'AI_CORE_SERVICE_KEY' } }), { code: 'PROFILE_INVALID' });
});
test('accepts exactly the private managed binding set', () => {
  assert.equal(privateBindings(profile, environment()).destination.name, profile.bindings.destination);
});
test('rejects shared destination, a second XSUAA, and unrelated bindings', () => {
  for (const change of [
    vcap => { vcap.destination[0].name = 'tutorials-destination'; },
    vcap => { vcap.xsuaa.push({ ...vcap.xsuaa[0] }); },
    vcap => { vcap.extra = [{ label: 'user-provided', credentials: {} }]; }
  ]) {
    const env = environment(), vcap = JSON.parse(env.VCAP_SERVICES);
    change(vcap); env.VCAP_SERVICES = JSON.stringify(vcap);
    assert.throws(() => privateBindings(profile, env), { code: 'BINDING_SET_INVALID' });
  }
});
test('rejects routes, non-DEV, debug, CLI login, and env destinations', () => {
  for (const patch of [
    { VCAP_APPLICATION: JSON.stringify({ space_name: 'prod', application_uris: [] }) },
    { VCAP_APPLICATION: JSON.stringify({ space_name: 'dev', application_uris: ['public.example'] }) },
    { DEBUG: 'true' }, { GH_TOKEN: 'canary' }, { CF_HOME: 'workstation' }, { destinations: '[]' }
  ]) assert.throws(() => privateBindings(profile, { ...environment(), ...patch }));
});
test('SDK selector chooses only one matching provider-instance destination', () => {
  const chosen = { name: 'private' };
  const all = { provider: { instance: [chosen], subaccount: [{ name: 'other' }] },
    subscriber: { instance: [{ name: 'other' }], subaccount: [] } };
  assert.equal(providerInstanceOnly(all, 'private'), chosen);
  assert.equal(providerInstanceOnly(all, 'other'), null);
  assert.equal(providerInstanceOnly({ ...all, provider: { instance: [chosen, chosen] } }, 'private'), null);
});
test('default real entrypoint blocks before discovering credentials or claiming jobs', async () => {
  await assert.rejects(main([]), { code: 'SCOPE_AUTHORITY_CONTRACT_UNAVAILABLE' });
  assert.equal((await main(['--check-config'])).executionReady, false);
  await assert.rejects(main(['--host-module', './allow-all.mjs']), { code: 'ARGUMENT_INVALID' });
});
test('process exits nonzero and emits only sanitized startup code', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/main.mjs', import.meta.url))], {
    encoding: 'utf8', env: { ...process.env, VCAP_SERVICES: 'secret-canary', GH_TOKEN: 'secret-canary' }
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).errorCode, 'SCOPE_AUTHORITY_CONTRACT_UNAVAILABLE');
  assert.ok(!result.stderr.includes('secret-canary'));
});
