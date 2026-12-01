import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateManifest, assessManifest } from '../../scripts/lib/credential-manifest.mjs';
import { main } from '../../scripts/credential-readiness.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled'); }), spawn: vi.fn(() => { throw new Error('External CLI disabled'); }) }));
let fetchSpy;
beforeAll(() => { fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); });
afterAll(() => fetchSpy.mockRestore());
const ROOT = 'docs/developers/operations/examples/', NOW = new Date('2026-11-30T12:00:00.000Z');
const read = name => JSON.parse(readFileSync(`${ROOT}${name}`, 'utf8'));
const manifest = () => read('credential-composite.manifest.json'), observation = () => read('credential-composite.observation.json');
function expanded(targets) {
  const data = manifest(), guide = readFileSync('docs/developers/operations/credential-rotation-examples.md', 'utf8');
  const external = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)[1]);
  data.destinations.push(...targets); data.consumers.push({ ...external, destinations: targets.map(target => target.id) });
  return data;
}
function matching(data) { return { version: 1, observedAt: NOW.toISOString(), provider: data.provider, destinations: data.destinations, consumers: data.consumers, tracking: data.tracking, gaps: [] }; }
describe('worked operator planning examples', () => {
  it('validates a complete fictional Credential Store/GitHub/HANA/multi-instance topology without enabling it', () => {
    const data = validateManifest(manifest()), report = assessManifest(data, { observation: observation(), now: NOW });
    expect(data.destinations.map(item => item.type)).toEqual(['credstore', 'github-repository-secret']); expect(data.tracking[0].type).toBe('cap-metadata');
    expect(data.consumers.find(item => item.type === 'runtime-app').instances).toHaveLength(2); expect(data.consumers.some(item => item.type === 'ci-workflow')).toBe(true);
    expect(report.scopeReady).toBe(true); expect(report.operationalReady).toBe(false); expect(report.status).toBe('blocked');
    expect(report.blockers.some(item => item.code === 'DEV_ACCEPTANCE_NOT_RECORDED')).toBe(true);
  });
  it('runs the documented read-only command with deterministic fixture time and expected blocked exit', () => {
    const print = vi.fn(), args = ['--manifest', `${ROOT}credential-composite.manifest.json`, '--observation', `${ROOT}credential-composite.observation.json`];
    expect(main(args, { now: NOW, print })).toBe(0); expect(main([...args, '--check'], { now: NOW, print })).toBe(2);
    expect(JSON.parse(print.mock.calls.at(-1)[0]).operationalReady).toBe(false); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it.each(['local-file', 'github-organization-secret', 'github-environment-secret', 'cf-binding'])('makes unsupported %s requirements explicit and keeps the whole scope blocked', type => {
    const target = read('credential-unsupported-targets.json').find(item => item.type === type), data = expanded([target]);
    validateManifest(data); const report = assessManifest(data, { observation: matching(data), now: NOW });
    expect(report.scopeReady).toBe(true); expect(report.operationalReady).toBe(false); expect(report.requiredCapabilities).toContain(`destinations:${type}`);
    expect(report.blockers).toContainEqual({ code: 'COORDINATED_ADAPTER_NOT_INTEGRATED', target: `destinations:${type}` });
  });
  it('validates the full copied unsupported-target/consumer example', () => {
    const data = expanded(read('credential-unsupported-targets.json')); expect(validateManifest(data).destinations).toHaveLength(6);
    expect(assessManifest(data, { observation: matching(data), now: NOW }).operationalReady).toBe(false);
  });
  it('preserves an unreviewed observed local copy as both a scope gap and an unapproved target', () => {
    const observed = observation(), local = read('credential-unsupported-targets.json').find(item => item.type === 'local-file');
    observed.destinations.push(local); observed.gaps.push('unreviewed-local-copy');
    const report = assessManifest(manifest(), { observation: observed, now: NOW });
    expect(report.scopeReady).toBe(false); expect(report.blockers).toContainEqual({ code: 'UNAPPROVED_TARGET', target: 'local-copy' });
    expect(report.blockers).toContainEqual({ code: 'DISCOVERY_GAP', target: 'unreviewed-local-copy' });
  });
  it('does not promote fixed/stale example dates to current authorization', () => {
    const report = assessManifest(manifest(), { observation: observation(), now: new Date('2026-12-03T12:00:00.000Z') });
    expect(report.scopeReady).toBe(false); expect(report.blockers.some(item => item.code === 'APPROVAL_NOT_CURRENT')).toBe(true);
    expect(report.blockers.some(item => item.code === 'DISCOVERY_NOT_CURRENT')).toBe(true);
  });
});
