import { readFile } from 'node:fs/promises';
import { check, WorkerHostError } from './errors.mjs';

const KEYS = ['environment', 'bindings', 'destinations', 'controlUrl', 'cfApi', 'source', 'pins', 'scopeAuthority', 'retirementApproved'];
function shape(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(','), 'PROFILE_INVALID');
}
function https(value) {
  const url = new URL(value);
  check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port, 'PROFILE_INVALID');
  return url;
}
export function validateProfile(profile) {
  try {
    shape(profile, KEYS);
    check(profile.environment === 'dev' && profile.retirementApproved === false, 'PROFILE_INVALID');
    shape(profile.bindings, ['destination', 'xsuaa', 'hana']);
    shape(profile.destinations, ['control', 'cf']);
    check(Object.values(profile.bindings).every(value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/.test(value))
      && profile.bindings.destination !== 'tutorials-destination', 'PROFILE_INVALID');
    check(Object.values(profile.destinations).every(value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/.test(value)), 'PROFILE_INVALID');
    check(https(profile.controlUrl).pathname === '/credential-worker/'
      && /^api\.cf\.[a-z0-9-]+\.hana\.ondemand\.com$/.test(https(profile.cfApi).hostname), 'PROFILE_INVALID');
    shape(profile.source, ['serviceName', 'serviceGuid', 'oldKeyGuid', 'keyName', 'repository', 'alias']);
    check(profile.source.serviceGuid === '78c0840a-3613-4a19-be4f-5cd52760090e'
      && profile.source.oldKeyGuid === 'ce3afec1-13ea-4577-a8b8-0469549e3ec7'
      && profile.source.serviceName === 'tutorials-aicore'
      && profile.source.keyName === 'tutorials-ai-author-fb67eb56-1d04-4978-91ec-f6c61415b12e'
      && profile.source.repository === 'sap-tutorials/tutorials-ims'
      && profile.source.alias === 'AI_AUTHOR_AICORE_SERVICE_KEY', 'PROFILE_INVALID');
    // An arbitrary JSON object must never turn into an authority or binding pin.
    // No external authority protocol or owner-approved metadata is available yet.
    check(profile.pins === null && profile.scopeAuthority === null, 'AUTHORITY_CONTRACT_UNAVAILABLE');
    return structuredClone(profile);
  } catch (error) {
    throw error instanceof WorkerHostError ? error : new WorkerHostError('PROFILE_INVALID');
  }
}
export async function loadProfile() {
  try { return validateProfile(JSON.parse(await readFile(new URL('../profile.dev.json', import.meta.url), 'utf8'))); }
  catch (error) { throw error instanceof WorkerHostError ? error : new WorkerHostError('PROFILE_INVALID'); }
}
export function executionBlockers() {
  return ['SCOPE_AUTHORITY_CONTRACT_UNAVAILABLE', 'COMPLETE_COPY_SCOPE_UNAPPROVED',
    'CF_TECHNICAL_ISSUER_UNVERIFIED', 'BINDING_GUID_PINS_UNAPPROVED',
    'CI_EXCLUSIVE_WRITER_FENCE_UNAVAILABLE', 'GH_RUNTIME_NOT_PACKAGED',
    'NATIVE_EXECUTION_BINDINGS_NOT_COMPOSED'];
}
