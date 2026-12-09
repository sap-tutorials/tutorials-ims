import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import YAML from 'yaml';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = JSON.stringify({
  identity: [{ name: 'synthetic-identity', label: 'identity', tags: ['identity'], credentials: { clientid: 'synthetic-ias-client', url: 'https://ias.example.invalid' } }],
  xsuaa: [{ name: 'tutorials-xsuaa', label: 'xsuaa', tags: ['xsuaa'], credentials: { clientid: 'synthetic-xsuaa-client', clientsecret: 'synthetic-unit-secret', url: 'https://xsuaa.example.invalid', xsappname: 'tutorials-test' } }],
});
function effective(module, overrides, serviceName = 'tutorials-xsuaa') {
  const env = { ...process.env, NODE_ENV: 'production', CDS_ENV: 'production' };
  for (const key of Object.keys(env)) if (/^cds_requires_/i.test(key) || /^CDS_CONFIG$/i.test(key)) delete env[key];
  env.VCAP_APPLICATION = JSON.stringify({ application_name: 'synthetic-auth-check' });
  const bindings = JSON.parse(fixtures);
  bindings.xsuaa[0].name = serviceName;
  env.VCAP_SERVICES = JSON.stringify(bindings);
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

describe('production isolated backend preparation', () => {
  it('limits the no-PKCE compatibility policy to the existing production confidential IAS client', () => {
    const prod = YAML.parse(readFileSync(root + 'deploy/prod.mtaext', 'utf8'));
    const dev = YAML.parse(readFileSync(root + 'deploy/dev.mtaext', 'utf8'));
    expect(prod.modules.find(m => m.name === 'tutorials-approuter').properties.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT).toBe('ias-github-oidc-prod');
    expect(dev.modules.find(m => m.name === 'tutorials-approuter').properties.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT).toBeUndefined();
  });
  it.each([['srv-sage', 'mta-sage-prod.mtaext'], ['srv-mcp', 'mcp-prod.mtaext']])('loads production XSUAA fallback without activating grant enforcement for %s', (module, filename) => {
    const descriptor = YAML.parse(readFileSync(root + 'deploy/' + filename, 'utf8'));
    const properties = descriptor.modules.find(m => m.name === 'tutorials-' + module).properties;
    expect(effective(module, properties, 'xsuaa-imsprod')).toEqual({ kind: 'ias', selector: 'xsuaa', primary: 'synthetic-ias-client', secondary: 'synthetic-xsuaa-client' });
    expect(properties.PROVIDER_PRINCIPAL_MODE).toBe('legacy');
    expect(descriptor.resources.find(r => r.name === 'tutorials-xsuaa').parameters['service-name']).toBe('xsuaa-imsprod');
    if (module === 'srv-sage') expect(descriptor.parameters['principal-credstore']).toBe('tutorials-credstore');
  });

  it('enables the production broker with production-only client/resource policies while keeping MCP discovery on IAS', () => {
    const descriptor = YAML.parse(readFileSync(root + 'deploy/prod.mtaext', 'utf8'));
    const properties = descriptor.modules.find(m => m.name === 'tutorials-approuter').properties;
    expect(properties.SAP_DEFAULT_OAUTH_ENABLED).toBe('true');
    expect(properties.SAP_DEFAULT_MCP_OAUTH_ENABLED).toBe('false');
    const require = createRequire(import.meta.url);
    const config = require('../../approuter/lib/sap-default-oauth.js').configuration(properties);
    expect(config.xsuaaServiceName).toBe('xsuaa-imsprod');
    expect(config.baseUrl).toBe('https://tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com');
    expect(config.clients.map(c => c.id)).toEqual(['tutorials-mcp-prod', 'tutorials-sage-prod']);
    for (const client of config.clients) expect(client.resource.startsWith('https://tutorial-system-prod-')).toBe(true);
    expect(config.clients[1].scopes).toEqual(['openid', 'tutorials-prod!t676072.Tutorial.Author']);
  });
});
