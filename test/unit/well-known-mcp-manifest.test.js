import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const XSUAA = { xsuaa: [{ credentials: {
  url: 'https://tenant.authentication.eu10-005.hana.ondemand.com',
  xsappname: 'tutorials!t676072',
} }] };
function mockRes() {
  return { statusCode: null, headers: null, body: null,
    writeHead(s, h) { this.statusCode = s; this.headers = h; return this; },
    end(p) { this.body = p; return this; } };
}
const REQ = { method: 'GET', url: '/.well-known/mcp.json',
  headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'developers.sap.com' } };

let mod, prevVcap;
beforeAll(() => { prevVcap = process.env.VCAP_SERVICES; process.env.VCAP_SERVICES = JSON.stringify(XSUAA);
  mod = require('../../approuter/lib/well-known-mcp-manifest.js'); });
afterAll(() => { if (prevVcap === undefined) delete process.env.VCAP_SERVICES; else process.env.VCAP_SERVICES = prevVcap; });

describe('well-known-mcp-manifest', () => {
  it('serves mcp.json with server list and qualified scope', () => {
    const { mcpManifestHandler } = mod;
    const res = mockRes();
    let nexted = false;
    mcpManifestHandler(REQ, res, () => { nexted = true; });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toMatch(/application\/json/);
    const doc = JSON.parse(res.body);
    expect(doc.servers.map(s => s.name)).toEqual(['search', 'homepage', 'graph', 'abap', 'developer']);
    const abap = doc.servers.find(s => s.name === 'abap');
    expect(abap.url).toBe('https://developers.sap.com/mcp/abap');
    expect(abap.auth).toBe('none');
    const dev = doc.servers.find(s => s.name === 'developer');
    expect(dev.url).toBe('https://developers.sap.com/mcp-auth/api');
    expect(dev.scope).toBe('tutorials!t676072.Everyone'); // T14 changed baseline MCP scope from Tutorial.MCP → Everyone
    expect(doc.authorization.protected_resource)
      .toBe('https://developers.sap.com/.well-known/oauth-protected-resource');
  });

  it('passes through non-matching paths and non-GET methods', () => {
    const { mcpManifestHandler } = mod;
    for (const req of [
      { method: 'GET', url: '/.well-known/other', headers: {} },
      { method: 'POST', url: '/.well-known/mcp.json', headers: {} },
    ]) {
      const res = mockRes(); let nexted = false;
      mcpManifestHandler(req, res, () => { nexted = true; });
      expect(nexted).toBe(true);
      expect(res.statusCode).toBeNull();
    }
  });

  it('emits Vary, nosniff, and private, no-store in unpinned mode (#3610)', () => {
    const { mcpManifestHandler } = mod;
    const savedApp = process.env.VCAP_APPLICATION;
    const savedPub = process.env.APPROUTER_PUBLIC_BASE_URL;
    const savedSap = process.env.SAP_DEFAULT_OAUTH_BASE_URL;
    const savedTrusted = process.env.APPROUTER_TRUSTED_HOSTS;
    delete process.env.VCAP_APPLICATION;
    delete process.env.APPROUTER_PUBLIC_BASE_URL;
    delete process.env.SAP_DEFAULT_OAUTH_BASE_URL;
    delete process.env.APPROUTER_TRUSTED_HOSTS;
    try {
      const res = mockRes();
      mcpManifestHandler(REQ, res, () => {});
      expect(res.statusCode).toBe(200);
      expect(res.headers['Cache-Control']).toBe('private, no-store');
      expect(res.headers['Vary']).toBe('Host, X-Forwarded-Host');
      expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
    } finally {
      if (savedApp === undefined) delete process.env.VCAP_APPLICATION; else process.env.VCAP_APPLICATION = savedApp;
      if (savedPub === undefined) delete process.env.APPROUTER_PUBLIC_BASE_URL; else process.env.APPROUTER_PUBLIC_BASE_URL = savedPub;
      if (savedSap === undefined) delete process.env.SAP_DEFAULT_OAUTH_BASE_URL; else process.env.SAP_DEFAULT_OAUTH_BASE_URL = savedSap;
      if (savedTrusted === undefined) delete process.env.APPROUTER_TRUSTED_HOSTS; else process.env.APPROUTER_TRUSTED_HOSTS = savedTrusted;
    }
  });

  it('blocks X-Forwarded-Host poisoning when VCAP_APPLICATION is present and allows public caching (#3610)', () => {
    const { mcpManifestHandler } = mod;
    const savedApp = process.env.VCAP_APPLICATION;
    const cfHost = 'tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com';
    process.env.VCAP_APPLICATION = JSON.stringify({ application_uris: [cfHost, 'developers.sap.com'] });
    try {
      const res = mockRes();
      mcpManifestHandler(
        {
          method: 'GET',
          url: '/.well-known/mcp.json',
          headers: {
            'x-forwarded-proto': 'https',
            'x-forwarded-host': 'attacker.example',
            host: 'developers.sap.com',
          },
        },
        res,
        () => {},
      );
      expect(res.statusCode).toBe(200);
      expect(res.headers['Cache-Control']).toBe('public, max-age=300');
      expect(res.headers['Vary']).toBe('Host, X-Forwarded-Host');
      expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(res.body).not.toContain('attacker.example');
      const doc = JSON.parse(res.body);
      expect(doc.authorization.protected_resource).toBe('https://developers.sap.com/.well-known/oauth-protected-resource');
    } finally {
      if (savedApp === undefined) delete process.env.VCAP_APPLICATION; else process.env.VCAP_APPLICATION = savedApp;
    }
  });

  it('rejects malformed Host headers with 503 (#3610)', () => {
    const { mcpManifestHandler } = mod;
    const res = mockRes();
    mcpManifestHandler(
      { method: 'GET', url: '/.well-known/mcp.json', headers: { host: 'evil.example/path' } },
      res,
      () => {},
    );
    expect(res.statusCode).toBe(503);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(res.headers['Vary']).toBe('Host, X-Forwarded-Host');
  });
});
