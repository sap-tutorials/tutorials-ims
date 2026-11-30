import { describe, it, expect, vi } from 'vitest';
import { assessManifest, manifestIdentity, validateManifest } from '../../scripts/lib/credential-manifest.mjs';
import { main, parseReadinessArgs } from '../../scripts/credential-readiness.mjs';

const NOW = new Date('2026-11-29T23:00:00.000Z');
function fixture() {
  const manifest = {
    version: 1, id: 'content-publish-dev', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
    approval: { reference: 'approval-fixture', approvedAt: '2026-11-29T22:00:00.000Z', expiresAt: '2026-11-30T22:00:00.000Z' },
    provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-provider' },
    destinations: [
      { id: 'runtime-store', type: 'credstore', environment: 'dev', resource: 'fixture-service/namespace', alias: 'CONTENT_API_KEY' },
      { id: 'ci-store', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' },
    ],
    consumers: [
      { id: 'runtime', type: 'runtime-app', environment: 'dev', resource: 'fixture-app', destinations: ['runtime-store'], instances: ['instance-0', 'instance-1'] },
      { id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-org/fixture-repo/.github/workflows/verify.yml', destinations: ['ci-store'], instances: ['approved-workflow-ref'] },
    ],
    tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-dev-srv/admin/Secrets', alias: 'CONTENT_API_KEY' }],
    continuity: { minimumOverlapSeconds: 1800, drain: 'instance-reload' },
  };
  const observation = { version: 1, observedAt: NOW.toISOString(), provider: structuredClone(manifest.provider),
    ...Object.fromEntries(['destinations', 'consumers', 'tracking'].map(key => [key, structuredClone(manifest[key])])), gaps: [] };
  return { manifest, observation };
}

describe('credential dependency manifest', () => {
  it('validates complete public metadata without mutating input', () => {
    const { manifest } = fixture();
    expect(validateManifest(manifest)).toEqual(manifest);
    expect(validateManifest(manifest)).not.toBe(manifest);
  });
  it.each([
    m => { m.password = 'sensitive-test-marker'; },
    m => { m.provider.value = 'sensitive-test-marker'; },
    m => { m.owner = ''; },
    m => { m.key = 'UNMAPPED'; },
    m => { m.key = 'SMTP_HOST'; },
    m => { m.version = 2; },
    m => { m.destinations[1].id = m.destinations[0].id; },
    m => { m.destinations[1] = { ...m.destinations[0], id: 'duplicate-locator' }; },
    m => { m.consumers[0].destinations = ['missing-target']; },
    m => { m.consumers[0].instances = []; },
    m => { m.tracking = []; },
    m => { m.provider.environment = 'foreign'; },
    m => { m.provider.resource = 'https://user:sensitive-test-marker@example.test'; },
    m => { m.provider.resource = 'user:sensitive-test-marker@example.test'; },
    m => { m.provider.resource = 'http://example.test'; },
    m => { m.approval.approvedAt = '2026-02-30T22:00:00.000Z'; },
    m => { m.continuity.minimumOverlapSeconds = -1; },
  ])('rejects malformed, duplicate or credential-bearing input with sanitized errors', mutate => {
    const { manifest } = fixture(); mutate(manifest);
    expect(() => validateManifest(manifest)).toThrow('Invalid credential dependency metadata; raw input withheld.');
    try { validateManifest(manifest); } catch (error) { expect(error.message).not.toContain('sensitive-test-marker'); }
  });
  it('binds identity to complete public scope, independent of JSON property/list ordering', () => {
    const { manifest } = fixture();
    const reordered = structuredClone(manifest); reordered.destinations.reverse(); reordered.consumers.reverse(); reordered.consumers[1].instances.reverse();
    expect(manifestIdentity(reordered)).toBe(manifestIdentity(manifest));
    reordered.tracking[0].environment = 'prod';
    expect(manifestIdentity(reordered)).not.toBe(manifestIdentity(manifest));
  });
  it('does not depend on the runner locale when computing immutable scope identity', () => {
    const { manifest } = fixture();
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(() => { throw new Error('Locale-dependent ordering is forbidden'); });
    let identity;
    try { identity = manifestIdentity(manifest); } finally { localeCompare.mockRestore(); }
    expect(identity).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('read-only scope readiness', () => {
  it('requires live observations, not just a reviewed list of file paths', () => {
    const { manifest } = fixture();
    expect(assessManifest(manifest, { now: NOW })).toMatchObject({ scopeReady: false, operationalReady: false });
  });
  it('does not enable operational use even when discovery matches every target', () => {
    const { manifest, observation } = fixture();
    const report = assessManifest(manifest, { observation, now: NOW });
    expect(report).toMatchObject({ scopeReady: true, operationalReady: false, status: 'blocked' });
    expect(report.requiredCapabilities).toContain('destinations:credstore');
    expect(report.requiredCapabilities).toContain('tracking:cap-metadata');
    expect(report.blockers).toContainEqual({ code: 'DEV_ACCEPTANCE_NOT_RECORDED', target: null });
  });
  it.each(['destinations', 'consumers', 'tracking'])('blocks a required %s target that was not observed', category => {
    const { manifest, observation } = fixture(); const missing = observation[category].pop();
    const report = assessManifest(manifest, { observation, now: NOW });
    expect(report.scopeReady).toBe(false);
    expect(report.blockers).toContainEqual({ code: 'TARGET_NOT_OBSERVED', target: missing.id });
  });
  it('blocks an unapproved external copy without automatically adding or updating it', () => {
    const { manifest, observation } = fixture();
    observation.destinations.push({ id: 'prod-copy', type: 'local-file', environment: 'prod', resource: 'fixture/.env', alias: 'CONTENT_API_KEY' });
    const report = assessManifest(manifest, { observation, now: NOW });
    expect(report.blockers).toContainEqual({ code: 'UNAPPROVED_TARGET', target: 'prod-copy' });
    expect(manifest.destinations).toHaveLength(2);
  });
  it.each(['unreviewed-local-copy', 'indirect-ci-secret', 'unmapped-binding', 'unknown-owner', 'inaccessible-scope'])('blocks discovery gap %s', gap => {
    const { manifest, observation } = fixture(); observation.gaps.push(gap);
    expect(assessManifest(manifest, { observation, now: NOW }).scopeReady).toBe(false);
  });
  it('blocks drift in runtime instances, namespaces and metadata environments', () => {
    const { manifest, observation } = fixture();
    observation.consumers[0].instances.push('new-instance'); observation.destinations[0].resource = 'other-namespace'; observation.tracking[0].environment = 'prod';
    const report = assessManifest(manifest, { observation, now: NOW });
    expect(report.blockers.filter(b => b.code === 'TARGET_SCOPE_DRIFT')).toHaveLength(3);
  });
  it('blocks stale/future discovery and expired owner approval', () => {
    const { manifest, observation } = fixture(); observation.observedAt = '2026-11-29T23:01:00.000Z';
    expect(assessManifest(manifest, { observation, now: NOW }).scopeReady).toBe(false);
    observation.observedAt = '2026-11-29T22:00:00.000Z';
    expect(assessManifest(manifest, { observation, now: NOW }).scopeReady).toBe(false);
    observation.observedAt = NOW.toISOString(); manifest.approval.expiresAt = NOW.toISOString();
    expect(assessManifest(manifest, { observation, now: NOW }).scopeReady).toBe(false);
  });
  it('rejects unexpected proof/value fields instead of including them in reports', () => {
    const { manifest, observation } = fixture(); observation.consumers[0].fingerprint = 'sensitive-test-marker';
    expect(() => assessManifest(manifest, { observation, now: NOW })).toThrow('raw input withheld');
  });
});

describe('read-only readiness CLI', () => {
  it('requires explicit input and rejects mutation/bypass flags', () => {
    for (const args of [[], ['--apply'], ['--manifest'], ['--manifest', 'a.json', '--manifest', 'b.json'], ['--manifest', 'a.json', '--force']]) {
      expect(() => parseReadinessArgs(args)).toThrow();
    }
  });
  it('prints a blocked public report and uses exit 2 for policy checks', () => {
    const { manifest, observation } = fixture(); const output = [];
    const options = { read: name => name === 'manifest.json' ? manifest : observation, print: text => output.push(text), now: NOW };
    expect(main(['--manifest', 'manifest.json', '--observation', 'observation.json', '--check'], options)).toBe(2);
    expect(JSON.parse(output[0])).toMatchObject({ scopeReady: true, operationalReady: false });
    expect(main(['--manifest', 'manifest.json'], options)).toBe(0);
  });
  it('help never reads files or connects to providers', () => {
    expect(main(['--help'], { read: () => { throw new Error('Should not read'); }, print: () => {} })).toBe(0);
  });
});
