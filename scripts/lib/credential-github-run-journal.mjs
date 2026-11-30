// Metadata-only proof-run journal. Storage must provide authenticated, atomic
// read/update under shared ownership; no default files, credentials or provisioning.
import { CoordinationError } from './credential-coordinator.mjs';
import { validateGitHubProofTicket } from './credential-github-proof.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const RUN = /^[1-9][0-9]{0,19}$/;
const FILE = /^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/;
function check(ok) { if (!ok) throw new CoordinationError('GITHUB_DRAIN_UNKNOWN'); }
function shape(value, keys) { check(value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function ids(values, pattern) { check(Array.isArray(values) && values.length <= 1000 && values.every(value => typeof value === 'string' && pattern.test(value)) && new Set(values).size === values.length); }

function validatedScope(scope) {
  shape(scope, ['runId', 'manifestIdentity', 'repositoryId', 'ownerId', 'workflows']);
  check(typeof scope.runId === 'string' && UUID.test(scope.runId) && typeof scope.manifestIdentity === 'string' && /^[a-f0-9]{64}$/.test(scope.manifestIdentity)
    && [scope.repositoryId, scope.ownerId].every(value => typeof value === 'string' && RUN.test(value)));
  ids(scope.workflows, FILE); check(scope.workflows.length > 0 && scope.workflows.length <= 100);
  const pinned = structuredClone(scope); pinned.workflows.sort();
  return pinned;
}
export function validateGitHubRunJournalState(scope, value) {
  const pinned = validatedScope(scope);
  shape(value, ['version', 'scope', 'pendingRequestIds', 'bindings', 'trackedRunIds']);
  check(value.version === 1); shape(value.scope, Object.keys(pinned));
  check(Object.keys(pinned).filter(key => key !== 'workflows').every(key => value.scope[key] === pinned[key]));
  ids(value.scope.workflows, FILE); check(JSON.stringify([...value.scope.workflows].sort()) === JSON.stringify(pinned.workflows));
  ids(value.pendingRequestIds, UUID); ids(value.trackedRunIds, RUN);
  check(Array.isArray(value.bindings) && value.bindings.length <= 1000);
  for (const binding of value.bindings) {
    shape(binding, ['requestId', 'runId', 'runAttempt']);
    check(UUID.test(binding.requestId) && RUN.test(binding.runId) && binding.runAttempt === '1'
      && !value.pendingRequestIds.includes(binding.requestId) && value.trackedRunIds.includes(binding.runId));
  }
  check(new Set(value.bindings.map(binding => binding.requestId)).size === value.bindings.length
    && new Set(value.bindings.map(binding => binding.runId)).size === value.bindings.length);
  return structuredClone(value);
}
export function createGitHubRunJournal({ scope, storage, assertLease, journal } = {}) {
  const pinned = validatedScope(scope);
  check(storage && ['read', 'update'].every(method => typeof storage[method] === 'function') && typeof assertLease === 'function' && typeof journal === 'function');
  const validate = value => validateGitHubRunJournalState(pinned, value);
  async function guard() { if (await assertLease() !== true) throw new CoordinationError('GITHUB_LEASE_REQUIRED'); }
  async function update(transform) {
    await guard();
    const saved = await storage.update(structuredClone(pinned), current => validate(transform(validate(current))));
    validate(saved); await guard();
  }
  const api = {
    scope: Object.freeze({ ...pinned, workflows: Object.freeze([...pinned.workflows]) }),
    async read() {
      try { await guard(); const current = validate(await storage.read(structuredClone(pinned))); await guard(); return current; }
      catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_DRAIN_UNKNOWN'); }
    },
    async track(runIds) {
      try { ids(runIds, RUN); await update(current => ({ ...current, trackedRunIds: [...new Set([...current.trackedRunIds, ...runIds])].sort() })); }
      catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_DRAIN_UNKNOWN'); }
    },
    async record(event) {
      try {
        await guard();
        let checked;
        if (event?.phase === 'dispatch-requested' || event?.phase === 'dispatch-bound') {
          shape(event, event.phase === 'dispatch-requested' ? ['phase', 'ticket'] : ['phase', 'ticket', 'runId', 'runAttempt']);
          const ticket = validateGitHubProofTicket(event.ticket);
          check(ticket.runId === pinned.runId && ticket.manifestIdentity === pinned.manifestIdentity
            && ['destination-new', 'destination-old', 'destination-post-retire', 'consumer-new', 'consumer-old', 'consumer-post-retire'].includes(ticket.operation)
            && /^[a-z0-9][a-z0-9._-]{0,95}(?:\/[a-z0-9][a-z0-9._-]{0,95})?$/.test(ticket.targetId));
          checked = { ...event, ticket };
          await update(current => {
            if (event.phase === 'dispatch-requested') {
              check(!current.pendingRequestIds.includes(ticket.requestId) && !current.bindings.some(binding => binding.requestId === ticket.requestId));
              current.pendingRequestIds.push(ticket.requestId);
            } else {
              check(current.pendingRequestIds.includes(ticket.requestId) && typeof event.runId === 'string' && RUN.test(event.runId) && event.runAttempt === '1');
              current.pendingRequestIds = current.pendingRequestIds.filter(id => id !== ticket.requestId);
              current.bindings.push({ requestId: ticket.requestId, runId: event.runId, runAttempt: event.runAttempt });
              current.trackedRunIds = [...new Set([...current.trackedRunIds, event.runId])].sort();
            }
            return current;
          });
        } else {
          shape(event, ['phase', 'requestId', 'proofReference']);
          check(event.phase === 'proof-verified' && UUID.test(event.requestId) && UUID.test(event.proofReference));
          const current = await api.read(); check(current.bindings.some(binding => binding.requestId === event.requestId));
          checked = structuredClone(event);
        }
        await guard(); await journal(checked); await guard();
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'GITHUB_DRAIN_UNKNOWN'); }
    },
  };
  return api;
}
