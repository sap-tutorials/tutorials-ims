// Strict public metadata schema. No material, native response bodies, authentication
// assertions, reset, deletion retry or operational capability is represented.
import { CoordinationError } from './credential-coordinator.mjs';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function check(ok) { if (!ok) throw new CoordinationError('PROVIDER_JOURNAL_SCOPE_MISMATCH'); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function uuid(value) { check(typeof value === 'string' && UUID.test(value)); }
export function validateProviderJournalScope(scope) {
  shape(scope, ['runId', 'manifestIdentity', 'cfApi', 'native', 'pins', 'references']); uuid(scope.runId);
  check(typeof scope.manifestIdentity === 'string' && /^[a-f0-9]{64}$/.test(scope.manifestIdentity));
  let url; try { url = new URL(scope.cfApi); } catch { check(false); }
  check(scope.cfApi === url.origin && url.protocol === 'https:' && !url.port && /^api\.cf\.[a-z0-9-]+\.hana\.ondemand\.com$/.test(url.hostname));
  shape(scope.native, ['environment', 'spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid']);
  check(['dev', 'qa', 'prod'].includes(scope.native.environment));
  for (const name of ['spaceGuid', 'serviceGuid', 'oldKeyGuid', 'replacementKeyGuid']) uuid(scope.native[name]);
  check(scope.native.oldKeyGuid !== scope.native.replacementKeyGuid);
  shape(scope.pins, ['servicePlanGuid', 'serviceOfferingGuid', 'serviceBrokerGuid']); Object.values(scope.pins).forEach(uuid);
  shape(scope.references, ['old', 'replacement']); Object.values(scope.references).forEach(uuid); check(scope.references.old !== scope.references.replacement);
  return structuredClone(scope);
}
export function validateProviderJournal(scope, state) {
  const approved = validateProviderJournalScope(scope);
  shape(state, ['version', 'scope', 'attempts']); check(state.version === 1);
  const actual = validateProviderJournalScope(state.scope);
  for (const field of ['runId', 'manifestIdentity', 'cfApi']) check(actual[field] === approved[field]);
  for (const field of ['native', 'pins', 'references']) for (const key of Object.keys(approved[field])) check(actual[field][key] === approved[field][key]);
  check(Array.isArray(state.attempts) && state.attempts.length <= 2);
  for (const attempt of state.attempts) {
    shape(attempt, ['intentId', 'operation', 'keyGuid', 'startedAt', 'jobGuid']); uuid(attempt.intentId); uuid(attempt.keyGuid);
    check(attempt.keyGuid === approved.native.oldKeyGuid ? attempt.operation === 'retire-old'
      : attempt.keyGuid === approved.native.replacementKeyGuid && attempt.operation === 'remove-unused-replacement');
    check(typeof attempt.startedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(attempt.startedAt)
      && Number.isFinite(Date.parse(attempt.startedAt)) && new Date(attempt.startedAt).toISOString() === attempt.startedAt);
    if (attempt.jobGuid !== null) uuid(attempt.jobGuid);
  }
  for (const field of ['intentId', 'keyGuid', 'jobGuid']) {
    const values = state.attempts.map(attempt => attempt[field]).filter(value => value !== null); check(new Set(values).size === values.length);
  }
  return structuredClone(state);
}
