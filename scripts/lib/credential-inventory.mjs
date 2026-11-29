import { TARGET, runCf, RotationError } from '../credential-rotation.mjs';
import { assessCredential } from '../../srv/lib/credential-policy.js';
import registry from './credential-registry.cjs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GUID = value => {
  if (typeof value !== 'string' || !UUID.test(value)) throw new RotationError('INVALID_METADATA', 'Invalid CF metadata identifier.');
  return value;
};
const SAFE_PATH = /^\/v3\/(organizations|spaces|apps|service_instances|service_plans|service_offerings|service_credential_bindings)(?:\/[0-9a-f-]{36})?$/;
const SAFE_QUERY = new Set(['names', 'organization_guids', 'space_guids', 'service_instance_guids', 'per_page', 'page', 'order_by']);
const PROJECT_NAME = /^(tutorials-|tutorial-api-access-)/;
const LABEL = 'tutorials.sap.com/';
const REGISTRY = new Map(registry.CREDENTIAL_REGISTRY.map(row => [row.key, row]));

// Deliberately not the mutating CF client: only metadata GET endpoints are reachable.
export function createInventoryCfClient({ cf = runCf, fetcher = fetch } = {}) {
  let token;
  async function get(path) {
    const url = new URL(path, TARGET.api);
    if (url.origin !== TARGET.api || !SAFE_PATH.test(url.pathname) || url.username || url.password || url.hash
      || [...url.searchParams.keys()].some(key => !SAFE_QUERY.has(key))) {
      throw new RotationError('UNTRUSTED_METADATA_URL', 'Credential/value/environment/parameter endpoints are not allowed for inventory.');
    }
    const target = cf(['target']);
    const value = label => target.match(new RegExp(`^${label}:\\s+(.+)$`, 'im'))?.[1]?.trim();
    if (value('API endpoint') !== TARGET.api || value('org') !== TARGET.org) throw new RotationError('TARGET_MISMATCH', 'Inventory requires the approved API and tutorial-system org; it never retargets CF.');
    token ??= cf(['oauth-token']);
    if (!/^bearer [^\s]+$/i.test(token)) throw new RotationError('CF_AUTH_FAILED', 'CF did not supply an access token.');
    let response;
    try { response = await fetcher(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { authorization: token, accept: 'application/json' } }); }
    catch { throw new RotationError('CF_NETWORK_FAILED', 'Metadata request failed; raw details withheld.'); }
    if (!response.ok) throw new RotationError('CF_METADATA_FAILED', `Metadata request returned HTTP ${response.status}; body withheld.`);
    try { return await response.json(); } catch { throw new RotationError('INVALID_METADATA', 'Expected metadata JSON; body withheld.'); }
  }
  async function list(path) {
    const rows = [], seen = new Set();
    while (path) {
      if (seen.has(path) || seen.size >= 100) throw new RotationError('INCOMPLETE_INVENTORY', 'Metadata pagination did not terminate.');
      seen.add(path);
      const page = await get(path);
      if (!Array.isArray(page.resources)) throw new RotationError('INVALID_METADATA', 'Metadata resource list unavailable.');
      rows.push(...page.resources); path = page.pagination?.next?.href ?? null;
    }
    return rows;
  }
  return { get, list };
}

export function providerPlan(offering, bindingType) {
  if (bindingType === 'app') return { mode: 'approval-required', adapter: 'app-binding', continuity: 'Fresh independent binding credentials and verified blue-green deployment required; no live unbind/rebind.' };
  const descriptions = {
    aicore: 'CI adapter supported only for the mapped ai-author credential. HANA PSE and other keys need separate consumer plans.',
    xsuaa: 'Confirm binding-secret versus legacy instance-secret/X.509, token lifetimes, and each external consumer before replacement.',
    identity: 'Coordinate IAS client authentication, certificates, OAuth clients, and consumer refresh before old-key removal.',
    credstore: 'Store access credentials are separate from stored secrets; recreate/restart safely and verify fresh JWE/transport access.',
    hana: 'Verify fresh HDI/database users, grants and pool connections before old-user revocation; use blue-green app bindings.',
    destination: 'Verify OAuth/Destination consumers with fresh access; replacing this key does not rotate credentials stored in destinations.',
    objectstore: 'Verify new storage identity permissions and fresh read/write consumers before revoking old access.',
    'redis-cache': 'Coordinate connection pools and WebSocket state; verify fresh connections before old credentials are revoked.',
  };
  return { mode: 'approval-required', adapter: offering ?? 'external-service', continuity: descriptions[offering] ?? 'Broker-specific independent credentials, consumer update, fresh verification, and revocation plan required.' };
}

export async function collectCfInventory(client, env = 'dev', now = new Date()) {
  const orgs = await client.list(`/v3/organizations?names=${TARGET.org}`);
  if (orgs.length !== 1) throw new RotationError('INVALID_METADATA', 'Expected one approved organization.');
  const spaces = await client.list(`/v3/spaces?organization_guids=${GUID(orgs[0].guid)}&per_page=200`);
  const selected = env === 'all' ? spaces : spaces.filter(space => space.name === env);
  if (!selected.length) throw new RotationError('SPACE_NOT_FOUND', 'Requested space is not visible. QA may be a channel in DEV/PROD rather than a separate CF space.');
  const records = [];
  for (const space of selected) {
    const [services, apps] = await Promise.all([
      client.list(`/v3/service_instances?space_guids=${GUID(space.guid)}&per_page=200`),
      client.list(`/v3/apps?space_guids=${GUID(space.guid)}&per_page=200`),
    ]);
    const names = new Map(apps.map(app => [GUID(app.guid), app.name]));
    const bindings = services.length ? await client.list(`/v3/service_credential_bindings?service_instance_guids=${services.map(service => GUID(service.guid)).join(',')}&per_page=200`) : [];
    const related = services.filter(service => PROJECT_NAME.test(service.name) || bindings.some(binding => binding.relationships?.service_instance?.data?.guid === service.guid && PROJECT_NAME.test(names.get(binding.relationships?.app?.data?.guid) ?? '')));
    for (const service of related) {
      let offering = 'user-provided', planName = null;
      if (service.type === 'managed') {
        const plan = await client.get(`/v3/service_plans/${GUID(service.relationships.service_plan.data.guid)}`);
        const type = await client.get(`/v3/service_offerings/${GUID(plan.relationships.service_offering.data.guid)}`);
        offering = type.name; planName = plan.name;
      }
      const attached = bindings.filter(binding => binding.relationships?.service_instance?.data?.guid === service.guid);
      const consumers = attached.filter(binding => binding.type === 'app').map(binding => names.get(binding.relationships?.app?.data?.guid) ?? '(not visible)');
      for (const binding of attached) {
        if (!['app', 'key'].includes(binding.type)) throw new RotationError('INVALID_METADATA', 'Unexpected binding type.');
        const annotations = binding.metadata?.annotations ?? {}, labels = binding.metadata?.labels ?? {};
        const recordedAt = annotations[`${LABEL}rotation-verified-at`] ?? null;
        const temporary = labels[`${LABEL}rotation-role`] === 'lease' || labels[`${LABEL}rotation-role`] === 'executor';
        // A binding is credential material even if someone named it after a config alias.
        const assessment = assessCredential({ key: binding.guid, lastRotatedAt: recordedAt }, now);
        const owner = annotations[`${LABEL}rotation-owner`];
        records.push({
          source: 'cf', id: `cf:${space.name}:${GUID(binding.guid)}`, space: space.name, service: service.name,
          offering, plan: planName, type: binding.type, name: binding.name ?? '(unnamed app binding)',
          bindingGuid: binding.guid, serviceGuid: service.guid,
          app: binding.type === 'app' ? names.get(binding.relationships?.app?.data?.guid) ?? '(not visible)' : null,
          createdAt: binding.created_at ?? null, updatedAt: binding.updated_at ?? null,
          keyObjectAgeDays: binding.created_at ? Math.floor((now.getTime() - Date.parse(binding.created_at)) / 86_400_000) : null,
          verifiedRotationAt: recordedAt, verificationSource: recordedAt ? 'CF operator annotation; not a live credential probe' : null,
          providerExpiryKnown: false,
          owner: typeof owner === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner) ? owner : null,
          // Apps bound to a service have their own binding credentials. They
          // are not evidence that they consume any named service key.
          relatedServiceApps: consumers,
          knownConsumers: binding.type === 'app'
            ? [names.get(binding.relationships?.app?.data?.guid) ?? '(not visible)']
            : labels[`${LABEL}rotation-consumer`] === 'ai-author' && offering === 'aicore'
            ? REGISTRY.get('AI_AUTHOR_AICORE_SERVICE_KEY').consumers : [],
          keyConsumersUnknown: binding.type === 'key', externalConsumersConfirmed: false,
          sharedOutsideProject: consumers.some(app => !PROJECT_NAME.test(app)),
          coordinationResource: temporary,
          consumerClass: labels[`${LABEL}rotation-consumer`] === 'ai-author' ? 'ai-author' : null,
          rotationState: labels[`${LABEL}rotation-state`] ?? null,
          assessment,
          planOnly: true, rotationPlan: providerPlan(offering, binding.type),
          notes: service.name === 'tutorials-credstore' && service.last_operation?.state === 'failed'
            ? ['Known persistent update-failed status; not itself evidence of an outage.'] : [],
        });
      }
    }
  }
  return { records, visibleSpaces: selected.map(space => space.name), coverage: 'Visible resources in the selected CF spaces; not proof of access to every subaccount/space.' };
}

export async function collectGithubInventory(github, cfRecords = [], now = new Date()) {
  const records = [], seen = new Set();
  for (let page = 1; page <= 100; page++) {
    const result = await github.request(`/repos/sap-tutorials/tutorials-ims/actions/secrets?per_page=100&page=${page}`);
    if (!Array.isArray(result.secrets) || !Number.isInteger(result.total_count)) throw new RotationError('INVALID_METADATA', 'GitHub secret metadata list unavailable.');
    for (const secret of result.secrets) {
      if (seen.has(secret.name)) throw new RotationError('INCOMPLETE_INVENTORY', 'GitHub metadata pagination is inconsistent.');
      seen.add(secret.name);
      const entry = REGISTRY.get(secret.name);
      const active = secret.name === 'AI_AUTHOR_AICORE_SERVICE_KEY' ? cfRecords.filter(row => row.consumerClass === 'ai-author'
        && row.rotationState === 'active' && row.offering === 'aicore' && row.type === 'key' && row.verifiedRotationAt && row.space === 'dev') : [];
      // A newer store update invalidates the previously recorded verification.
      const linked = active.length === 1 && Date.parse(secret.updated_at) <= Date.parse(active[0].verifiedRotationAt) ? active[0] : null;
      records.push({ source: 'github', id: `github:${secret.name}`, name: secret.name,
        storedUpdatedAt: secret.updated_at, verifiedRotationAt: linked?.verifiedRotationAt ?? null,
        verificationSource: linked ? 'Linked CF rotation annotation; stored update is not newer' : null,
        linkedBindingGuid: linked?.bindingGuid ?? null, owner: entry?.rotationOwner || null,
        knownConsumers: entry?.consumers ?? [], providerExpiryKnown: false,
        assessment: assessCredential({ key: secret.name, lastRotatedAt: linked?.verifiedRotationAt }, now),
        planOnly: true,
      });
    }
    if (seen.size >= result.total_count) return records;
    if (!result.secrets.length) throw new RotationError('INCOMPLETE_INVENTORY', 'GitHub secret metadata list is incomplete.');
  }
  throw new RotationError('INCOMPLETE_INVENTORY', 'GitHub metadata pagination exceeded its limit.');
}

export function buildInventory(cf, github, now = new Date()) {
  const records = [...cf.records, ...github];
  return { version: 2, generatedAt: now.toISOString(), metadataOnly: true,
    coverage: { cf: cf.coverage, visibleSpaces: cf.visibleSpaces,
      github: 'Repository secret metadata only; organization/environment secrets are not included.',
      runtime: 'Known alias catalog, not live Credential Store values or HANA rotation history.' },
    summary: { cfBindings: cf.records.length, githubSecrets: github.length,
      overdue: records.filter(row => row.assessment.status === 'overdue').length,
      unknownHistory: records.filter(row => !row.assessment.historyRecorded && row.assessment.required).length,
      unassignedOwners: records.filter(row => row.assessment.required && !row.owner).length },
    records, runtimeCatalog: registry.CREDENTIAL_REGISTRY.map(({ key, kind, consumers, location, secret, defaultTracked, rotationOwner, rotationDocsUrl }) =>
      ({ key, kind, consumers, location, secret, defaultTracked, rotationOwner, rotationDocsUrl })),
    remainingWork: ['Confirm owners and complete consumer mappings', 'Record verified history and provider expiry',
      'Implement/approve provider-specific continuity and rotation adapters', 'Configure authenticated read-only inventory scheduling; no unattended revocation'],
  };
}
