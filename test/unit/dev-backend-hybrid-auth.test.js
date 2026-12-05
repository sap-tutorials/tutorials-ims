import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = JSON.stringify({
  identity: [{ name: 'synthetic-identity', label: 'identity', tags: ['identity'], credentials: { clientid: 'synthetic-ias-client', url: 'https://ias.example.invalid' } }],
  xsuaa: [{ name: 'tutorials-xsuaa', label: 'xsuaa', tags: ['xsuaa'], credentials: { clientid: 'synthetic-xsuaa-client', clientsecret: 'synthetic-unit-secret', url: 'https://xsuaa.example.invalid', xsappname: 'tutorials-test' } }],
});
function effective(module, overrides) {
  const env = { ...process.env, NODE_ENV: 'production', CDS_ENV: 'production' };
  for (const key of Object.keys(env)) if (/^cds_requires_/i.test(key) || /^CDS_CONFIG$/i.test(key)) delete env[key];
  env.VCAP_APPLICATION = JSON.stringify({ application_name: 'synthetic-auth-check' });
  env.VCAP_SERVICES = fixtures;
  Object.assign(env, overrides);
  const code = "const cds=require('@sap/cds');const a=cds.env.requires.auth;console.log(JSON.stringify({kind:a.kind,selector:a.xsuaa,primary:a.credentials?.clientid,secondary:cds.env.requires[a.xsuaa]?.credentials?.clientid}));";
  const result = spawnSync(process.execPath, ['-e', code], { cwd: root + module, env, encoding: 'utf8', timeout: 30000 });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim());
}
describe('DEV isolated backend bearer authentication', () => {
  it.each(['srv-sage', 'srv-mcp'])('reproduces the disabled boolean fallback in %s', module => {
    expect(effective(module, {})).toEqual({ kind: 'ias', selector: true, primary: 'synthetic-ias-client' });
  });
  it.each([['srv-sage', 'mta-sage-dev.mtaext'], ['srv-mcp', 'mcp-dev.mtaext']])('loads both real CAP service bindings with the DEV overlay for %s', (module, filename) => {
    const descriptor = YAML.parse(readFileSync(root + 'deploy/' + filename, 'utf8'));
    const properties = descriptor.modules.find(m => m.name === 'tutorials-' + module).properties;
    expect(effective(module, properties)).toEqual({ kind: 'ias', selector: 'xsuaa', primary: 'synthetic-ias-client', secondary: 'synthetic-xsuaa-client' });
    if (module === 'srv-sage') expect(properties.PROVIDER_PRINCIPAL_MODE).toBe('capture');
    else expect(properties.PROVIDER_PRINCIPAL_MODE).toBeUndefined();
  });
});
