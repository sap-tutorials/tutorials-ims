import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { createServiceKeyPreparationClient } from '../../scripts/lib/service-key-preparation.mjs';

export function serviceKeyCfFixture() {
  const h = { ID: randomUUID(), reserved: false, accepted: [], limit: 10, oldAuth: true, shared: false, losePost: false, posts: 0 };
  h.target = { ID: randomUUID(), version: 1, cfApi: 'https://api.cf.eu10-005.hana.ondemand.com', profile: 'aicore', environment: 'dev',
    orgGuid: randomUUID(), spaceGuid: randomUUID(), serviceGuid: randomUUID(), oldKeyGuid: randomUUID(), servicePlanGuid: randomUUID(), serviceOfferingGuid: randomUUID(), serviceBrokerGuid: randomUUID(),
    serviceName: 'fixture-aicore', keyName: 'fixture-original' };
  const t = h.target, quotaGuid = randomUUID(); h.jobGuid = randomUUID(); h.newGuid = randomUUID();
  const dates = { created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-01T12:00:00Z' };
  const space = { guid: t.spaceGuid, name: 'dev', relationships: { organization: { data: { guid: t.orgGuid } }, quota: { data: null } } };
  h.spaceQuotaGuid = randomUUID(); h.otherSpaceGuid = randomUUID(); h.otherServiceGuid = randomUUID();
  const otherSpace = { guid: h.otherSpaceGuid, name: 'qa', relationships: { organization: { data: { guid: t.orgGuid } } } };
  const instance = { guid: t.serviceGuid, name: t.serviceName, type: 'managed', ...dates, last_operation: { state: 'succeeded' }, relationships: { space: { data: { guid: t.spaceGuid } }, service_plan: { data: { guid: t.servicePlanGuid } } } };
  h.space = space; h.instance = instance;
  const key = (guid, name, labels = {}) => ({ guid, name, type: 'key', ...dates, last_operation: { state: 'succeeded' },
    relationships: { service_instance: { data: { guid: t.serviceGuid } } }, metadata: { labels } });
  h.keys = new Map([[t.oldKeyGuid, key(t.oldKeyGuid, t.keyName)]]);
  const otherInstance = { guid: h.otherServiceGuid, relationships: { space: { data: { guid: h.otherSpaceGuid } } } };
  const otherKey = { guid: randomUUID(), type: 'key', relationships: { service_instance: { data: { guid: h.otherServiceGuid } } } };
  h.credentials = role => ({ 'credential-type': 'binding-secret', clientid: h.shared || role === 'old' ? 'fixture-original-client' : 'fixture-new-client',
    clientsecret: h.shared || role === 'old' ? 'fixture-original-private' : 'fixture-new-private',
    url: 'https://fictional.authentication.eu10.hana.ondemand.com', serviceurls: { AI_API_URL: 'https://api.ai.fictional.ml.hana.ondemand.com' } });
  const page = resources => Response.json({ resources, pagination: { total_results: resources.length, next: null } });
  h.fetcher = vi.fn(async (url, options) => {
    const value = new URL(url), path = value.pathname;
    if (value.origin !== t.cfApi) {
      if (path === '/oauth/token') {
        const original = options.body.get('client_id') === 'fixture-original-client';
        return original && !h.oldAuth ? Response.json({ error: 'invalid_client' }, { status: 401 }) : Response.json({ access_token: 'fixture-private-access' });
      }
      return Response.json({ resources: [] });
    }
    if (options.method === 'POST') {
      if (!h.reserved) throw new Error('Creation dispatched without durable reservation');
      const body = JSON.parse(options.body); if (body.type !== 'key' || body.relationships.service_instance.data.guid !== t.serviceGuid) throw new Error('Wrong fixture target');
      h.posts++; h.keys.set(h.newGuid, key(h.newGuid, body.name, body.metadata.labels));
      if (h.losePost) throw new Error('fixture-private-response-lost');
      return new Response(null, { status: 202, headers: { location: `${t.cfApi}/v3/jobs/${h.jobGuid}` } });
    }
    if (path === `/v3/spaces/${t.spaceGuid}`) { if (h.sharedQuota) space.relationships.quota.data = { guid: h.spaceQuotaGuid }; return Response.json(space); }
    if (path === `/v3/space_quotas/${h.spaceQuotaGuid}`) return Response.json({ guid: h.spaceQuotaGuid, services: { total_service_keys: 2 },
      relationships: { organization: { data: { guid: t.orgGuid } }, spaces: { data: [{ guid: t.spaceGuid }, { guid: h.otherSpaceGuid }] } } });
    if (path === `/v3/organizations/${t.orgGuid}`) return Response.json({ guid: t.orgGuid, relationships: { quota: { data: { guid: quotaGuid } } } });
    if (path === `/v3/organization_quotas/${quotaGuid}`) return Response.json({ guid: quotaGuid, services: { total_service_keys: h.limit } });
    if (path === '/v3/spaces') return page(h.sharedQuota ? [space, otherSpace] : [space]);
    if (path === `/v3/service_instances/${t.serviceGuid}`) return Response.json(instance);
    if (path === '/v3/service_instances') return page(h.sharedQuota ? [instance, otherInstance] : [instance]);
    if (path === `/v3/service_plans/${t.servicePlanGuid}`) return Response.json({ guid: t.servicePlanGuid, relationships: { service_offering: { data: { guid: t.serviceOfferingGuid } } } });
    if (path === `/v3/service_offerings/${t.serviceOfferingGuid}`) return Response.json({ guid: t.serviceOfferingGuid, name: 'aicore', relationships: { service_broker: { data: { guid: t.serviceBrokerGuid } } } });
    if (path === '/v3/service_credential_bindings') return page([...h.keys.values(), ...(h.sharedQuota && value.searchParams.get('service_instance_guids')?.includes(',') ? [otherKey] : [])]);
    if (path.endsWith('/details')) return Response.json({ credentials: h.credentials(path.includes(t.oldKeyGuid) ? 'old' : 'new') });
    if (path === `/v3/jobs/${h.jobGuid}`) {
      if (!h.accepted.includes(h.jobGuid)) throw new Error('Job read before accepted identity persisted');
      return Response.json({ guid: h.jobGuid, state: 'COMPLETE', errors: [] });
    }
    throw new Error('Unexpected fixture path');
  });
  h.options = { target: t, cfApi: t.cfApi, tokenProvider: async () => 'fixture-cf-token', assertAccess: vi.fn(async () => true), fetcher: h.fetcher, sleep: async () => {} };
  h.journal = { reserveCreation: async () => { if (h.reserved) return false; h.reserved = true; return true; }, recordAccepted: async guid => { h.accepted.push(guid); } };
  h.client = createServiceKeyPreparationClient(h.options); return h;
}
