// Read-only planning. No credential values, provider calls, or executable adapters.
import { createHash } from 'node:crypto';
import { CREDENTIAL_REGISTRY } from './credential-registry.cjs';

const ENVIRONMENTS = ['dev', 'qa', 'prod'];
const TYPES = {
  provider: ['ai-core', 'self-generated', 'github-pat', 'github-app', 'xsuaa', 'ias', 'hana', 'credstore-access', 'external'],
  destinations: ['credstore', 'github-repository-secret', 'github-environment-secret', 'github-organization-secret', 'local-file', 'cf-binding'],
  consumers: ['runtime-app', 'ci-workflow', 'external-consumer'],
  tracking: ['cap-metadata'],
};
const GAPS = ['unmapped-consumer', 'unreviewed-local-copy', 'indirect-ci-secret', 'unknown-owner', 'inaccessible-scope', 'unmapped-binding'];
const ID = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const RESOURCE = /^[a-zA-Z0-9./\\][a-zA-Z0-9._:/\\@-]{0,255}$/;
const ALIAS = /^[A-Z][A-Z0-9_]{0,127}$/;

export class ManifestError extends Error {
  constructor() { super('Invalid credential dependency metadata; raw input withheld.'); this.code = 'INVALID_CREDENTIAL_MANIFEST'; }
}
function require(value) { if (!value) throw new ManifestError(); }
function shape(value, fields) {
  require(value && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).sort().join(',') === [...fields].sort().join(','));
}
function text(value, pattern) { require(typeof value === 'string' && pattern.test(value)); }
function resource(value) {
  text(value, RESOURCE);
  if (value.includes('://')) {
    let url;
    try { url = new URL(value); } catch { throw new ManifestError(); }
    require(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash);
  } else {
    // Reject credentials disguised as an opaque user:password@host locator.
    require(!/^[^/\\]*:[^/\\]*@/.test(value));
  }
}
function date(value) {
  require(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
}
function list(values, check, { empty = false } = {}) {
  require(Array.isArray(values) && values.length <= 500 && (empty || values.length > 0));
  values.forEach(check);
  require(new Set(values.map(value => typeof value === 'string' ? value : value.id)).size === values.length);
}
function node(value, category) {
  const fields = ['id', 'type', 'environment', 'resource'];
  if (['destinations', 'tracking'].includes(category)) fields.push('alias');
  if (category === 'consumers') fields.push('destinations', 'instances');
  shape(value, fields);
  text(value.id, ID);
  require(TYPES[category].includes(value.type) && ENVIRONMENTS.includes(value.environment));
  resource(value.resource);
  if (fields.includes('alias')) text(value.alias, ALIAS);
  if (category === 'consumers') {
    list(value.destinations, ref => text(ref, ID));
    list(value.instances, ref => text(ref, ID));
  }
}
function nodes(value) {
  node(value.provider, 'provider');
  for (const category of ['destinations', 'consumers', 'tracking']) {
    list(value[category], target => node(target, category));
    const locators = value[category].map(target => JSON.stringify([target.type, target.environment, target.resource, target.alias ?? null]));
    require(new Set(locators).size === locators.length);
  }
  const ids = [value.provider.id, ...['destinations', 'consumers', 'tracking'].flatMap(category => value[category].map(target => target.id))];
  require(new Set(ids).size === ids.length);
}

export function validateManifest(value) {
  shape(value, ['version', 'id', 'revision', 'key', 'owner', 'approval', 'provider', 'destinations', 'consumers', 'tracking', 'continuity']);
  require(value.version === 1 && Number.isSafeInteger(value.revision) && value.revision > 0);
  text(value.id, ID);
  require(CREDENTIAL_REGISTRY.some(row => row.key === value.key && row.secret));
  text(value.owner, /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/);
  shape(value.approval, ['reference', 'approvedAt', 'expiresAt']);
  text(value.approval.reference, ID);
  date(value.approval.approvedAt); date(value.approval.expiresAt);
  require(Date.parse(value.approval.expiresAt) > Date.parse(value.approval.approvedAt));
  shape(value.continuity, ['minimumOverlapSeconds', 'drain']);
  require(Number.isSafeInteger(value.continuity.minimumOverlapSeconds) && value.continuity.minimumOverlapSeconds >= 0
    && value.continuity.minimumOverlapSeconds <= 30 * 86400 && ['stable-ci-queue', 'instance-reload', 'provider-specific'].includes(value.continuity.drain));
  nodes(value);
  const destinations = new Set(value.destinations.map(target => target.id));
  require(value.consumers.every(target => target.destinations.every(id => destinations.has(id))));
  require(value.destinations.every(target => value.consumers.some(consumer => consumer.destinations.includes(target.id))));
  return structuredClone(value);
}

function canonical(value) {
  if (Array.isArray(value)) {
    const sorted = [...value].sort((a, b) => {
      const left = String(typeof a === 'string' ? a : a.id), right = String(typeof b === 'string' ? b : b.id);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    return sorted.map(canonical);
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export function manifestIdentity(value) {
  const manifest = validateManifest(value);
  // Hashes public dependency metadata only, never credentials or credential-derived proofs.
  return createHash('sha256').update(JSON.stringify(canonical(manifest))).digest('hex');
}

export function assessManifest(value, { observation = null, now = new Date(), maximumObservationAgeSeconds = 300 } = {}) {
  const manifest = validateManifest(value);
  require(now instanceof Date && Number.isFinite(now.getTime()) && Number.isSafeInteger(maximumObservationAgeSeconds)
    && maximumObservationAgeSeconds > 0 && maximumObservationAgeSeconds <= 3600);
  const blockers = [];
  const block = (code, target = null) => blockers.push({ code, target });
  if (Date.parse(manifest.approval.approvedAt) > now.getTime() || Date.parse(manifest.approval.expiresAt) <= now.getTime()) block('APPROVAL_NOT_CURRENT');
  if (!observation) block('DISCOVERY_NOT_AVAILABLE');
  else {
    shape(observation, ['version', 'observedAt', 'provider', 'destinations', 'consumers', 'tracking', 'gaps']);
    require(observation.version === 1); date(observation.observedAt);
    // An empty category means discovery did not observe required targets, not compliance.
    node(observation.provider, 'provider');
    for (const category of ['destinations', 'consumers', 'tracking']) list(observation[category], target => node(target, category), { empty: true });
    list(observation.gaps, code => require(GAPS.includes(code)), { empty: true });
    const age = now.getTime() - Date.parse(observation.observedAt);
    if (age < 0 || age > maximumObservationAgeSeconds * 1000) block('DISCOVERY_NOT_CURRENT');
    for (const gap of observation.gaps) block('DISCOVERY_GAP', gap);
    if (JSON.stringify(canonical(manifest.provider)) !== JSON.stringify(canonical(observation.provider))) block('PROVIDER_SCOPE_DRIFT', manifest.provider.id);
    for (const category of ['destinations', 'consumers', 'tracking']) {
      const approved = new Map(manifest[category].map(target => [target.id, target]));
      const observed = new Map(observation[category].map(target => [target.id, target]));
      for (const target of approved.values()) {
        if (!observed.has(target.id)) block('TARGET_NOT_OBSERVED', target.id);
        else if (JSON.stringify(canonical(target)) !== JSON.stringify(canonical(observed.get(target.id)))) block('TARGET_SCOPE_DRIFT', target.id);
      }
      for (const target of observed.values()) if (!approved.has(target.id)) block('UNAPPROVED_TARGET', target.id);
    }
  }
  const scopeReady = blockers.length === 0;
  const requiredCapabilities = [...new Set([
    `provider:${manifest.provider.type}`,
    ...['destinations', 'consumers', 'tracking'].flatMap(category => manifest[category].map(target => `${category}:${target.type}`)),
  ])].sort();
  // Planning evidence cannot enable mutation. No production coordinator/adapters or
  // acceptance registry is integrated yet, so there is no caller-supplied "ready" switch.
  for (const capability of requiredCapabilities) block('COORDINATED_ADAPTER_NOT_INTEGRATED', capability);
  block('DEV_ACCEPTANCE_NOT_RECORDED');
  return { version: 1, manifestId: manifest.id, revision: manifest.revision, manifestIdentity: manifestIdentity(manifest),
    scopeReady, operationalReady: false, status: 'blocked', blockers, requiredCapabilities };
}
