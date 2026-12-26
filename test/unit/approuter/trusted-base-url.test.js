import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  resolveTrustedBaseUrl,
  resolveBaseUrl,
  parseCandidateHost,
  parseHttpsOrigin,
  buildTrustedConfig,
} = require('../../../approuter/lib/trusted-base-url.js');

const CF_APP_HOST = 'tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com';
const CF_ENV = {
  VCAP_APPLICATION: JSON.stringify({
    application_uris: [CF_APP_HOST, 'developers.sap.com'],
  }),
};

describe('approuter/lib/trusted-base-url (#3610)', () => {
  describe('multi-hostname Cloud Foundry allowlist', () => {
    it('accepts both developers.sap.com and VCAP_APPLICATION cfapps host as trusted', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'developers.sap.com', host: CF_APP_HOST } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: 'https://developers.sap.com', trusted: true });

      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', host: CF_APP_HOST } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: `https://${CF_APP_HOST}`, trusted: true });
    });

    it('normalizes mixed-case hostnames and default :443 port', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', host: 'Developers.SAP.com:443' } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: 'https://developers.sap.com', trusted: true });
    });

    it('ignores spoofed X-Forwarded-Host and uses trusted req.headers.host', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example', host: 'developers.sap.com' } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: 'https://developers.sap.com', trusted: true });

      // Client-prepended X-Forwarded-Host in a proxy chain is also rejected
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example, developers.sap.com', host: CF_APP_HOST } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: `https://${CF_APP_HOST}`, trusted: true });
    });

    it('blocks port-poisoning on an allowlisted hostname (developers.sap.com:8443)', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'developers.sap.com:8443', host: 'developers.sap.com' } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: 'https://developers.sap.com', trusted: true });
    });

    it('falls back to canonical origin precedence when both X-Forwarded-Host and Host are untrusted', () => {
      const untrustedReq = {
        headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example', host: 'evil.example' },
      };

      // 1. VCAP_APPLICATION.application_uris[0]
      expect(resolveTrustedBaseUrl(untrustedReq, { env: CF_ENV }))
        .toEqual({ baseUrl: `https://${CF_APP_HOST}`, trusted: true });

      // 2. SAP_DEFAULT_OAUTH_BASE_URL beats VCAP_APPLICATION[0]
      expect(resolveTrustedBaseUrl(untrustedReq, {
        env: {
          ...CF_ENV,
          SAP_DEFAULT_OAUTH_BASE_URL: 'https://broker.cfapps.eu10-005.hana.ondemand.com',
        },
      })).toEqual({ baseUrl: 'https://broker.cfapps.eu10-005.hana.ondemand.com', trusted: true });

      // 3. APPROUTER_PUBLIC_BASE_URL beats both
      expect(resolveTrustedBaseUrl(untrustedReq, {
        env: {
          ...CF_ENV,
          SAP_DEFAULT_OAUTH_BASE_URL: 'https://broker.cfapps.eu10-005.hana.ondemand.com',
          APPROUTER_PUBLIC_BASE_URL: 'https://developers.sap.com/',
        },
      })).toEqual({ baseUrl: 'https://developers.sap.com', trusted: true });
    });

    it('returns null when trusted allowlist has no canonical origin and inbound host is untrusted', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', host: 'evil.example' } },
        { env: { APPROUTER_TRUSTED_HOSTS: 'preview.sap.com, qa.sap.com' } },
      )).toEqual({ baseUrl: null, trusted: false });

      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', host: 'preview.sap.com' } },
        { env: { APPROUTER_TRUSTED_HOSTS: 'preview.sap.com, qa.sap.com' } },
      )).toEqual({ baseUrl: 'https://preview.sap.com', trusted: true });

      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'https', host: 'evil.example' } },
        { env: { VCAP_APPLICATION: '{}' } },
      )).toEqual({ baseUrl: null, trusted: false });
    });

    it('fails closed when APPROUTER_PUBLIC_BASE_URL is invalid', () => {
      for (const bad of [
        'http://developers.sap.com',
        'https://developers.sap.com/subpath',
        'https://developers.sap.com//',
        'https://developers.sap.com?a=1',
        'https://developers.sap.com#frag',
        'https://user:pass@developers.sap.com',
        'https://developers.sap.com\r\nX-Injected: 1',
        'not-a-url',
      ]) {
        expect(parseHttpsOrigin(bad), `expected ${bad} to be rejected`).toBeNull();
        expect(resolveTrustedBaseUrl(
          { headers: { host: 'developers.sap.com' } },
          { env: { APPROUTER_PUBLIC_BASE_URL: bad } },
        )).toEqual({ baseUrl: null, trusted: false });
      }
    });

    it('rejects http protocol downgrade when VCAP_APPLICATION / trusted config is active', () => {
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'http', host: 'developers.sap.com' } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: null, trusted: false });

      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'http', host: 'localhost:5000' } },
        { env: CF_ENV },
      )).toEqual({ baseUrl: null, trusted: false });
    });
  });

  describe('strict host & protocol syntax validation', () => {
    it.each([
      'attacker.example/evil',
      'attacker.example\\evil',
      'user:pass@developers.sap.com',
      'developers.sap.com?foo=bar',
      'developers.sap.com#frag',
      'developers.sap.com%2fevil',
      'developers.sap.com\r\nX-Injected: 1',
      'developers.sap.com\n',
      'developers.sap.com\0evil',
      'developers.sap.com evil',
      'developers.sap.com:0',
      'developers.sap.com:080',
      'developers.sap.com:65536',
      'developers.sap.com:99999',
      '..',
      '.developers.sap.com',
      'developers..sap.com',
      '-bad.example.com',
      'bad-.example.com',
      '[fe80::1]',
      '[::1]:0',
      '[::1]:70000',
      '2130706433',
      '0177.0.0.1',
    ])('rejects malformed host token %j', (badHost) => {
      expect(parseCandidateHost(badHost, 'https')).toBeNull();
      expect(resolveBaseUrl({ headers: { host: badHost } }, { env: {} })).toBeNull();
      expect(resolveBaseUrl({ headers: { 'x-forwarded-host': badHost, host: 'x.example' } }, { env: {} })).toBeNull();
    });

    it('rejects comma-separated values in req.headers.host (RFC 9112)', () => {
      expect(resolveBaseUrl({ headers: { host: 'developers.sap.com, evil.example' } }, { env: {} })).toBeNull();
      expect(resolveBaseUrl({ headers: { host: 'evil.example, developers.sap.com' } }, { env: CF_ENV }))
        .toBe(`https://${CF_APP_HOST}`);
    });

    it.each(['javascript', 'data', 'ftp', 'file', 'ws', 'https:', 'https\r\nX-Test:1'])(
      'rejects invalid x-forwarded-proto %j',
      (badProto) => {
        expect(resolveBaseUrl(
          { headers: { 'x-forwarded-proto': badProto, host: 'developers.sap.com' } },
          { env: {} },
        )).toBeNull();
        expect(resolveBaseUrl(
          { headers: { 'x-forwarded-proto': badProto, host: 'developers.sap.com' } },
          { env: CF_ENV },
        )).toBeNull();
      },
    );

    it('permits http only on loopback hosts when VCAP_APPLICATION is absent and marks trusted: false', () => {
      for (const loopback of ['localhost', 'localhost:5000', '127.0.0.1:8080', '[::1]', '[::1]:5000']) {
        const res = resolveTrustedBaseUrl(
          { headers: { 'x-forwarded-proto': 'http', host: loopback } },
          { env: {} },
        );
        expect(res).toEqual({ baseUrl: `http://${loopback}`, trusted: false });
      }

      // Non-loopback http is rejected even in local dev mode
      expect(resolveTrustedBaseUrl(
        { headers: { 'x-forwarded-proto': 'http', host: 'developers.sap.com' } },
        { env: {} },
      )).toEqual({ baseUrl: null, trusted: false });
    });

    it('buildTrustedConfig survives malformed VCAP_APPLICATION JSON without failing open', () => {
      const cfg = buildTrustedConfig({ VCAP_APPLICATION: '{not-valid-json' });
      expect(cfg.hasTrustedConfig).toBe(true);
      expect(cfg.inCloudFoundry).toBe(true);
      expect(cfg.trustedHosts.has('developers.sap.com')).toBe(true);
    });
  });
});
