import { describe, it, expect, vi } from 'vitest';
import { createInventoryCfClient, collectCfInventory, collectGithubInventory, buildInventory } from '../../scripts/lib/credential-inventory.mjs';
import { parseInventoryArgs } from '../../scripts/credential-inventory.mjs';
import { TARGET } from '../../scripts/credential-rotation.mjs';
import registry from '../../scripts/lib/credential-registry.cjs';
import { rotationRequired } from '../../srv/lib/credential-policy.js';

const id = digit => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const ORG = id('1'), DEV = id('2'), PROD = id('3'), SERVICE = id('4'), PLAN = id('5'), OFFERING = id('6'), APP = id('7'), KEY = id('8');
const now = new Date('2026-11-29T12:00:00.000Z');
const target = `API endpoint: ${TARGET.api}\norg: ${TARGET.org}\nspace: prod`;

describe('metadata-only CF client', () => {
  it('reads selected-space metadata without retargeting or sending mutations', async () => {
    const cf = vi.fn(args => args[0] === 'target' ? target : 'bearer test-only-token');
    const fetcher = vi.fn(async () => Response.json({ resources: [], pagination: { next: null } }));
    const client = createInventoryCfClient({ cf, fetcher });
    await client.list('/v3/spaces');
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(cf.mock.calls.every(([args]) => ['target', 'oauth-token'].includes(args[0]) && args.length === 1)).toBe(true);
  });
  it.each([
    `/v3/service_credential_bindings/${KEY}/details`, `/v3/apps/${APP}/environment`,
    `/v3/service_instances/${SERVICE}/credentials`, `/v3/service_instances/${SERVICE}/parameters`,
    '/v3/apps?fields[app]=environment_variables', 'https://attacker.invalid/v3/apps',
  ])('refuses sensitive/foreign endpoint %s before authentication', async path => {
    const cf = vi.fn(), fetcher = vi.fn();
    await expect(createInventoryCfClient({ cf, fetcher }).get(path)).rejects.toThrow(/not allowed/);
    expect(cf).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it('suppresses server response bodies and rejects cross-origin pagination', async () => {
    const cf = args => args[0] === 'target' ? target : 'bearer test-only-token';
    const fetcher = vi.fn(async () => new Response('sensitive-test-marker', { status: 403 }));
    const client = createInventoryCfClient({ cf, fetcher });
    await expect(client.get('/v3/apps')).rejects.toThrow('body withheld');
    fetcher.mockResolvedValue(Response.json({ resources: [], pagination: { next: { href: 'https://attacker.invalid/v3/apps' } } }));
    await expect(client.list('/v3/apps')).rejects.toThrow(/not allowed/);
  });
});

describe('project-scoped inventory', () => {
  it('includes shared services and all known app consumers without leaking raw metadata', async () => {
    const outside = id('a'), otherApp = id('b'), otherBinding = id('c');
    const service = { guid: SERVICE, name: 'tutorials-xsuaa', type: 'managed', relationships: { service_plan: { data: { guid: PLAN } } } };
    const external = { ...service, guid: outside, name: 'planner-db' };
    const appBinding = (guid, svc, app) => ({ guid, type: 'app', name: 'app-binding', created_at: '2026-05-01T00:00:00Z', relationships: { service_instance: { data: { guid: svc } }, app: { data: { guid: app } } } });
    const key = { guid: KEY, name: 'access-key', type: 'key', created_at: '2026-05-01T00:00:00Z', credentials: { password: 'sensitive-test-marker' },
      relationships: { service_instance: { data: { guid: SERVICE } } }, metadata: { annotations: {}, labels: {} } };
    const client = {
      list: vi.fn(async path => {
        if (path.startsWith('/v3/organizations')) return [{ guid: ORG }];
        if (path.startsWith('/v3/spaces')) return [{ guid: DEV, name: 'dev' }, { guid: PROD, name: 'prod' }];
        if (path.startsWith('/v3/service_instances')) return path.includes(PROD) ? [] : [service, external];
        if (path.startsWith('/v3/apps')) return [{ guid: APP, name: 'tutorials-srv' }, { guid: otherApp, name: 'other-app' }];
        if (path.startsWith('/v3/service_credential_bindings')) return [key, appBinding(id('d'), SERVICE, APP), appBinding(otherBinding, SERVICE, otherApp), appBinding(id('e'), outside, APP)];
        throw new Error('Unexpected endpoint');
      }),
      get: vi.fn(async path => path.startsWith('/v3/service_plans') ? { name: 'application', relationships: { service_offering: { data: { guid: OFFERING } } } } : { name: 'xsuaa' }),
    };
    const result = await collectCfInventory(client, 'all', now);
    expect(result.visibleSpaces).toEqual(['dev', 'prod']);
    expect(result.records).toHaveLength(4);
    expect(result.records.some(row => row.service === 'planner-db')).toBe(true);
    expect(result.records.find(row => row.type === 'key').sharedOutsideProject).toBe(true);
    expect(result.records.find(row => row.type === 'key').knownConsumers).toEqual([]);
    expect(result.records.find(row => row.type === 'key').relatedServiceApps).toEqual(['tutorials-srv', 'other-app']);
    expect(result.records.find(row => row.type === 'key').keyConsumersUnknown).toBe(true);
    expect(result.records.every(row => row.planOnly)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('sensitive-test-marker');
    expect(result.records.find(row => row.type === 'key').assessment.status).toBe('unknown');
  });
  it('does not infer that QA must exist as a separate CF space', async () => {
    const client = { list: async path => path.includes('organizations') ? [{ guid: ORG }] : [{ guid: DEV, name: 'dev' }] };
    await expect(collectCfInventory(client, 'qa', now)).rejects.toThrow(/QA may be a channel/);
  });
  it('links AI CI history only to one active recorded key and invalidates newer store updates', async () => {
    const cf = [{ consumerClass: 'ai-author', rotationState: 'active', offering: 'aicore', type: 'key', space: 'dev', verifiedRotationAt: now.toISOString(), bindingGuid: KEY }];
    const github = { request: vi.fn(async () => ({ total_count: 1, secrets: [{ name: 'AI_AUTHOR_AICORE_SERVICE_KEY', updated_at: '2026-11-29T11:59:00Z' }] })) };
    const [linked] = await collectGithubInventory(github, cf, now);
    expect(linked.linkedBindingGuid).toBe(KEY); expect(linked.assessment.status).toBe('current');
    github.request.mockResolvedValue({ total_count: 1, secrets: [{ name: 'AI_AUTHOR_AICORE_SERVICE_KEY', updated_at: '2026-11-29T12:01:00Z' }] });
    const [stale] = await collectGithubInventory(github, cf, now);
    expect(stale.linkedBindingGuid).toBeNull(); expect(stale.assessment.status).toBe('unknown');
  });
  it('fails closed if GitHub pagination cannot account for its advertised records', async () => {
    const github = { request: async () => ({ total_count: 1, secrets: [] }) };
    await expect(collectGithubInventory(github, [], now)).rejects.toThrow(/incomplete/);
  });
});

describe('registry and CLI contract', () => {
  it('catalogues 30 aliases but defaults to the original 15 tracked entries', () => {
    expect(registry.CREDENTIAL_REGISTRY).toHaveLength(30);
    expect(new Set(registry.CREDENTIAL_REGISTRY.map(row => row.key)).size).toBe(30);
    expect(registry.INITIAL_SECRETS).toHaveLength(15);
    for (const entry of registry.CREDENTIAL_REGISTRY) {
      expect(rotationRequired(entry)).toBe(entry.secret);
      expect(entry).not.toHaveProperty('value'); expect(entry).not.toHaveProperty('password');
      expect(entry.rotationDocsUrl).toContain('credential-rotation.md');
    }
    expect(registry.seedRecord(registry.CREDENTIAL_REGISTRY[0])).not.toHaveProperty('location');
  });
  it('keeps incomplete coverage explicit and excludes secret values from reports', () => {
    const report = buildInventory({ records: [], visibleSpaces: ['dev'], coverage: 'Visible resources only' }, [], now);
    expect(report.metadataOnly).toBe(true); expect(report.runtimeCatalog).toHaveLength(30);
    expect(report.coverage.runtime).toContain('not live');
    expect(report.remainingWork).toContain('Confirm owners and complete consumer mappings');
  });
  it('has no mutation action and validates environment/output arguments', () => {
    expect(parseInventoryArgs(['--help']).help).toBe(true);
    expect(parseInventoryArgs([]).env).toBe('dev');
    expect(parseInventoryArgs(['--env', 'all', '--check']).check).toBe(true);
    expect(() => parseInventoryArgs(['--apply'])).toThrow(/never mutates/);
    expect(() => parseInventoryArgs(['--env', 'other'])).toThrow(/Unsupported/);
  });
  it('preserves selected metadata scope in dry-run commit guidance independently of sync', () => {
    const options = registry.parseSeedFlags(['--keys', 'CONTENT_API_KEY_QA']);
    expect(registry.seedCommitCommand(options)).toContain('--commit --keys CONTENT_API_KEY_QA');
    expect(registry.seedCommitCommand(registry.parseSeedFlags(['--keys', 'CONTENT_API_KEY_QA', '--sync-metadata']))).toContain('--sync-metadata --keys CONTENT_API_KEY_QA');
  });
  it.each([['--keys'], ['--keys', ''], ['--keys', '--commit'], ['--keys', 'UNKNOWN'], ['--keys', 'CONTENT_API_KEY_QA,'], ['--keys', 'CONTENT_API_KEY_QA', '--keys', 'SMTP_PASS']])('refuses malformed seeding scope %j', (...args) => {
    expect(() => registry.parseSeedFlags(args)).toThrow();
  });
});
