// Bounded private in-process custody only. No persistence, handoff endpoint,
// caller-provided material import, expiry renewal, provider write or live admission.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { validateManifest, manifestIdentity } from './credential-manifest.mjs';
import { validateProviderJournalScope, validateProviderJournal } from './credential-provider-journal.mjs';
import { CoordinationError } from './credential-coordinator.mjs';
import { validateCredentials, probeCredentials } from '../credential-rotation.mjs';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function check(ok, code = 'AICORE_SCOPE_MISMATCH') { if (!ok) throw new CoordinationError(code); }
function same(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  try { return left.length === right.length && timingSafeEqual(left, right); }
  finally { left.fill(0); right.fill(0); }
}
export function createAiCoreMaterialSession({ manifest, journal, client, identity, assertAdmission, fetcher, retentionSeconds, now = () => new Date() } = {}) {
  const approved = validateManifest(manifest), hash = manifestIdentity(approved), scope = validateProviderJournalScope(journal?.scope);
  check(approved.provider.type === 'ai-core' && approved.provider.resource === scope.native.serviceGuid && approved.provider.environment === scope.native.environment
    && scope.manifestIdentity === hash && journal && typeof journal.read === 'function' && client && client.source && typeof client.readSnapshot === 'function'
    && typeof client.readKeyMaterial === 'function' && typeof fetcher === 'function' && typeof assertAdmission === 'function' && typeof now === 'function'
    && Number.isSafeInteger(retentionSeconds) && retentionSeconds >= 60 && retentionSeconds <= 21600
    && identity && Object.getPrototypeOf(identity) === Object.prototype && Object.keys(identity).sort().join(',') === 'actorId,leaseEpoch,leaseId'
    && ['actorId', 'leaseId'].every(name => typeof identity[name] === 'string' && UUID.test(identity[name])) && Number.isSafeInteger(identity.leaseEpoch) && identity.leaseEpoch > 0);
  const actor = Object.freeze(structuredClone(identity)), sessionId = randomUUID(), buffers = new Map();
  let phase = 'cold', busy = false, pendingReads = 0, initializedAt = null, lastTime = -Infinity, timer;
  function clear(next) { for (const value of buffers.values()) value.fill(0); buffers.clear(); phase = next; if (['closed', 'expired', 'fenced'].includes(next)) clearTimeout(timer); }
  function time() {
    const value = now(); check(value instanceof Date && Number.isFinite(value.getTime()));
    if (value.getTime() < lastTime) { clear('fenced'); throw new CoordinationError('AICORE_MATERIAL_SESSION_CONFLICT'); }
    lastTime = value.getTime(); return lastTime;
  }
  const createdAt = time(), expiresAt = createdAt + retentionSeconds * 1000;
  timer = setTimeout(() => { if (!['closed', 'expired', 'fenced'].includes(phase)) clear('expired'); }, retentionSeconds * 1000); timer.unref?.();
  function live() {
    check(phase !== 'closed', 'AICORE_MATERIAL_SESSION_CLOSED');
    check(phase !== 'fenced', 'AICORE_MATERIAL_SESSION_CONFLICT');
    if (time() >= expiresAt) { clear('expired'); throw new CoordinationError('AICORE_MATERIAL_SESSION_EXPIRED'); }
    check(phase !== 'expired', 'AICORE_MATERIAL_SESSION_EXPIRED');
  }
  function pinned() {
    check(client.scope && Object.keys(client.scope).length === Object.keys(scope.native).length
      && Object.keys(scope.native).every(name => client.scope[name] === scope.native[name]), 'AICORE_MATERIAL_SESSION_CONFLICT');
    check(client.source.cfApi === scope.cfApi && client.source.pins && Object.keys(client.source.pins).length === Object.keys(scope.pins).length
      && Object.keys(scope.pins).every(name => client.source.pins[name] === scope.pins[name]), 'AICORE_MATERIAL_SESSION_CONFLICT');
    validateProviderJournal(scope, { version: 1, scope: journal.scope, attempts: [] });
  }
  async function guard(action, reference = null) {
    check(!process.env.DEBUG && !process.env.NODE_DEBUG && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'AICORE_CF_UNSAFE_RUNTIME');
    live(); pinned();
    let admitted;
    try { admitted = await assertAdmission({ sessionId, action, reference, scope: structuredClone(scope), identity: { ...actor }, expiresAt: new Date(expiresAt).toISOString() }); }
    catch { throw new CoordinationError('AICORE_ADMISSION_LOST'); }
    check(admitted === true, 'AICORE_ADMISSION_LOST'); live(); pinned();
    const value = validateProviderJournal(scope, await journal.read()); live(); pinned(); return value;
  }
  function status() {
    if (!['closed', 'expired', 'fenced'].includes(phase) && time() >= expiresAt) clear('expired');
    return { sessionId, runId: scope.runId, manifestIdentity: hash, phase, busy: busy || pendingReads > 0, pendingReads, initializedAt,
      expiresAt: new Date(expiresAt).toISOString(), retainedReferences: buffers.size, operationalReady: false };
  }
  function sanitize(error) {
    if (error instanceof CoordinationError && ['AICORE_MATERIAL_SESSION_CONFLICT', 'PROVIDER_JOURNAL_SCOPE_MISMATCH'].includes(error.code)) clear('fenced');
    return new CoordinationError(error instanceof CoordinationError ? error.code : 'AICORE_MATERIAL_UNAVAILABLE');
  }
  return Object.freeze({
    status,
    close() { clear('closed'); return status(); },
    async warmUp() {
      check(!busy, 'AICORE_MATERIAL_SESSION_BUSY'); const alreadyWarm = phase === 'ready'; busy = true; const candidates = new Map();
      try {
        const beforeJournal = await guard('warm'); if (phase === 'ready') return { ...status(), busy: pendingReads > 0 };
        check(beforeJournal.attempts.length === 0, 'AICORE_MATERIAL_SESSION_UNAVAILABLE'); phase = 'warming';
        const before = await client.readSnapshot(); await guard('warm'); const material = {}, validated = {};
        for (const role of ['old', 'replacement']) {
          const keyGuid = scope.native[`${role}KeyGuid`], value = await client.readKeyMaterial(keyGuid); await guard('warm');
          check(value && value.keyGuid === keyGuid && value.serviceGuid === scope.native.serviceGuid, 'AICORE_MATERIAL_UNAVAILABLE');
          try { validated[role] = validateCredentials(value.credentials); } catch { throw new CoordinationError('AICORE_MATERIAL_UNAVAILABLE'); }
          const credential = value.credentials;
          material[role] = { keyGuid, serviceGuid: scope.native.serviceGuid, credentials: { 'credential-type': credential['credential-type'], clientid: credential.clientid,
            clientsecret: credential.clientsecret, url: credential.url, serviceurls: { AI_API_URL: credential.serviceurls.AI_API_URL } } };
          check(Buffer.byteLength(JSON.stringify(material[role])) <= 65536, 'AICORE_MATERIAL_UNAVAILABLE');
        }
        check(validated.old.url === validated.replacement.url && validated.old.api === validated.replacement.api
          && !same(validated.old.clientid, validated.replacement.clientid) && !same(validated.old.clientsecret, validated.replacement.clientsecret), 'AICORE_MATERIAL_UNAVAILABLE');
        for (const role of ['old', 'replacement']) {
          await guard('warm'); let proof, transportError;
          const admittedFetch = async (url, options) => {
            let response;
            try { await guard('warm'); response = await fetcher(url, options); await guard('warm'); return response; }
            catch (error) {
              try { await response?.body?.cancel(); } catch { /* No raw response is retained on denial. */ }
              transportError = new CoordinationError(error instanceof CoordinationError ? error.code : 'AICORE_AUTH_UNVERIFIED'); throw transportError;
            }
          };
          try { proof = await probeCredentials(validated[role], { fetcher: admittedFetch }); }
          catch { throw transportError ?? new CoordinationError('AICORE_AUTH_UNVERIFIED'); }
          await guard('warm'); check(proof.authenticated === true, 'AICORE_AUTH_UNVERIFIED');
        }
        const after = await client.readSnapshot(), afterJournal = await guard('warm');
        check(JSON.stringify(before) === JSON.stringify(after) && JSON.stringify(beforeJournal) === JSON.stringify(afterJournal), 'AICORE_MATERIAL_SESSION_CONFLICT');
        for (const role of ['old', 'replacement']) candidates.set(scope.references[role], Buffer.from(JSON.stringify(material[role])));
        live(); pinned(); for (const [reference, value] of candidates) buffers.set(reference, value);
        candidates.clear(); initializedAt = new Date(time()).toISOString(); phase = 'ready'; live(); return { ...status(), busy: pendingReads > 0 };
      } catch (error) { if (!alreadyWarm) { initializedAt = null; if (!['closed', 'expired', 'fenced'].includes(phase)) clear('cold'); } throw sanitize(error); }
      finally { for (const value of candidates.values()) value.fill(0); candidates.clear(); busy = false; }
    },
    async readMaterial(reference, expectedMapping) {
      let result; pendingReads++;
      try {
        check(reference === scope.references.old || reference === scope.references.replacement);
        if (expectedMapping !== undefined) {
          const role = reference === scope.references.old ? 'old' : 'replacement';
          check(expectedMapping && Object.keys(expectedMapping).sort().join(',') === 'keyGuid,manifestIdentity,role,runId,serviceGuid'
            && expectedMapping.runId === scope.runId && expectedMapping.manifestIdentity === hash && expectedMapping.role === role
            && expectedMapping.serviceGuid === scope.native.serviceGuid && expectedMapping.keyGuid === scope.native[`${role}KeyGuid`]);
        }
        await guard('read', reference); check(phase === 'ready' && buffers.has(reference), 'AICORE_MATERIAL_SESSION_UNAVAILABLE');
        result = JSON.parse(buffers.get(reference).toString('utf8')); await guard('read', reference); return result;
      } catch (error) {
        if (result?.credentials) { result.credentials.clientsecret = ''; result.credentials.clientid = ''; }
        throw sanitize(error);
      } finally { pendingReads--; }
    },
  });
}
