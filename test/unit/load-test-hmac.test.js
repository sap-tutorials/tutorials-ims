import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { extractRequestPath, buildCanonical, buildAgentHeaders } from '../load/lib/hmac.js';
import { resolveTier, _canonicalForTest } from '../../srv/lib/rate-limit/agent-identity.js';
import { _primeForTests, _resetForTests as _resetSecrets } from '../../srv/lib/secret-resolver.js';

const signHex = (secret, msg) => createHmac('sha256', secret).update(msg).digest('hex');

describe('test/load/lib/hmac.js — CAP trusted-tier HMAC parity', () => {
  const SECRET = 'load-test-shared-hmac-secret-32b';

  beforeEach(() => {
    _resetSecrets();
    _primeForTests('AGENT_HMAC_SECRET', SECRET);
  });

  afterEach(() => {
    _resetSecrets();
  });

  it('extracts Express-style originalUrl (path + query) from full URLs', () => {
    expect(extractRequestPath('https://srv.example.com/build/catalog')).toBe('/build/catalog');
    expect(extractRequestPath('https://srv.example.com/api/advocates/jane-doe/photo?v=2')).toBe(
      '/api/advocates/jane-doe/photo?v=2',
    );
    expect(extractRequestPath('https://srv.example.com')).toBe('/');
    expect(extractRequestPath('/api/advocates')).toBe('/api/advocates');
  });

  it('produces the exact canonical string expected by agent-identity.js', () => {
    const ts = '1798448961000';
    expect(
      buildCanonical('k6-load-test', 'get', 'https://srv.example.com/api/advocates', ts),
    ).toBe(
      _canonicalForTest({ keyId: 'k6-load-test', method: 'GET', path: '/api/advocates', ts }),
    );
  });

  it.each([
    'https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com/build/catalog',
    'https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com/api/advocates',
    'https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com/api/advocates/thomas-jung/photo',
    'https://tutorial-system-dev-tutorials-srv.cfapps.eu10-005.hana.ondemand.com/content/hashes?channel=prod',
  ])('resolves to trusted tier via resolveTier() for %s', async (fullUrl) => {
    const now = Date.now();
    const headers = buildAgentHeaders(fullUrl, 'GET', 'k6-load-test', SECRET, signHex, now);
    expect(headers).not.toBeNull();

    const originalUrl = extractRequestPath(fullUrl);
    const tier = await resolveTier({ method: 'GET', originalUrl, url: originalUrl, headers });
    expect(tier).toEqual({ tier: 'trusted', clientKey: 'hmac:k6-load-test' });
  });

  it('returns null headers when secret is unset (local anonymous fallback)', () => {
    expect(
      buildAgentHeaders('https://srv.example.com/build/catalog', 'GET', 'k6-load-test', '', signHex),
    ).toBeNull();
  });
});

describe('.github/workflows/load-test.yml — trusted HMAC wiring', () => {
  const workflow = parse(readFileSync('.github/workflows/load-test.yml', 'utf8'));
  const k6Step = workflow.jobs['load-test'].steps.find((s) => s.id === 'k6');

  it('passes LOAD_AGENT_HMAC_SECRET and LOAD_AGENT_KEY_ID into the k6 container', () => {
    expect(k6Step).toBeDefined();
    expect(k6Step.env.LOAD_AGENT_HMAC_SECRET).toBe('${{ secrets.LOAD_AGENT_HMAC_SECRET }}');
    expect(k6Step.env.LOAD_AGENT_KEY_ID).toBe('k6-load-test');
    expect(k6Step.run).toContain('-e LOAD_AGENT_HMAC_SECRET');
    expect(k6Step.run).toContain('-e LOAD_AGENT_KEY_ID');
  });
});
