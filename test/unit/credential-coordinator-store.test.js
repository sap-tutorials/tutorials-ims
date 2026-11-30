import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCoordinatedRun } from '../../scripts/lib/credential-coordinator.mjs';
import { createCoordinatedStore, coordinationLockIds } from '../../scripts/lib/credential-coordinator-store.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled in checkpoint tests'); }) }));
const RUN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const manifest = () => ({
  version: 1, id: 'fixture', revision: 1, key: 'CONTENT_API_KEY', owner: 'owner@example.test',
  approval: { reference: 'fixture-approval', approvedAt: '2026-11-30T06:00:00.000Z', expiresAt: '2026-12-01T06:00:00.000Z' },
  provider: { id: 'provider', type: 'self-generated', environment: 'dev', resource: 'fixture-dev-provider' },
  destinations: [{ id: 'github', type: 'github-repository-secret', environment: 'dev', resource: 'fixture-org/fixture-repo', alias: 'CONTENT_API_KEY' }],
  consumers: [{ id: 'ci', type: 'ci-workflow', environment: 'dev', resource: 'fixture-workflow', destinations: ['github'], instances: ['fixture-ref'] }],
  tracking: [{ id: 'tracking', type: 'cap-metadata', environment: 'dev', resource: 'fixture-dev-tracking', alias: 'CONTENT_API_KEY' }],
  continuity: { minimumOverlapSeconds: 1800, drain: 'stable-ci-queue' },
});
let directory;
beforeEach(() => {
  const root = process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : tmpdir();
  mkdirSync(root, { recursive: true }); directory = mkdtempSync(join(root, 'coordinator-fixture-'));
});
afterEach(() => { rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe('coordinator local checkpoint locking', () => {
  it('requires an explicit storage directory and saves only validated public checkpoint fields', () => {
    const m = manifest();
    expect(() => createCoordinatedStore(m)).toThrow();
    const store = createCoordinatedStore(m, directory);
    const state = createCoordinatedRun(m, RUN, { old: RUN, replacement: OTHER }, new Date('2026-11-30T07:00:00.000Z'));
    expect(() => store.save({ ...state, secret: 'sensitive-test-marker' })).toThrow();
    expect(readdirSync(directory)).toEqual([]);
    store.save(state);
    expect(store.read(RUN)).toEqual(state);
    expect(readFileSync(join(directory, `${RUN}.json`), 'utf8')).not.toContain('sensitive-test-marker');
  });
  it('binds a stored checkpoint to its filename/run and freezes the approved manifest at construction', () => {
    const m = manifest(), store = createCoordinatedStore(m, directory);
    const state = createCoordinatedRun(m, RUN, { old: RUN, replacement: OTHER }, new Date('2026-11-30T07:00:00.000Z'));
    store.save(state); m.revision++;
    expect(store.read(RUN)).toEqual(state);
    writeFileSync(join(directory, `${OTHER}.json`), JSON.stringify(state));
    expect(() => store.read(OTHER)).toThrow('Cannot read checkpoint');
  });
  it('blocks a second run sharing the same physical CI secret even across logical DEV/PROD scopes', async () => {
    const first = manifest(), second = manifest();
    second.id = 'fixture-prod'; second.provider.environment = 'prod'; second.provider.resource = 'fixture-prod-provider';
    second.destinations[0].environment = 'prod'; second.destinations[0].resource = 'FIXTURE-ORG/FIXTURE-REPO';
    second.consumers[0].environment = 'prod'; second.tracking[0].environment = 'prod'; second.tracking[0].resource = 'fixture-prod-tracking';
    const a = createCoordinatedStore(first, directory), b = createCoordinatedStore(second, directory);
    expect(coordinationLockIds(first).filter(id => coordinationLockIds(second).includes(id))).toHaveLength(1);
    let release, entered;
    const hold = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    const running = a.withLocks(RUN, async () => { entered(); await hold; });
    await started;
    await expect(b.withLocks(OTHER, () => {})).rejects.toMatchObject({ code: 'RUN_LOCKED' });
    release(); await running;
    expect(readdirSync(directory).filter(name => name.endsWith('.lock'))).toEqual([]);
    await b.withLocks(OTHER, () => {});
  });
  it('releases only its own locks on failure and never removes an existing unknown-owner lock', async () => {
    const m = manifest(), store = createCoordinatedStore(m, directory);
    await expect(store.withLocks(RUN, () => { throw new Error('sensitive-test-marker'); })).rejects.toMatchObject({ code: 'COORDINATION_STEP_FAILED' });
    expect(readdirSync(directory)).toEqual([]);
    const unknown = coordinationLockIds(m)[0]; writeFileSync(join(directory, `${unknown}.lock`), 'unknown-owner');
    await expect(store.withLocks(RUN, () => {})).rejects.toMatchObject({ code: 'RUN_LOCKED' });
    expect(readFileSync(join(directory, `${unknown}.lock`), 'utf8')).toBe('unknown-owner');
  });
});
