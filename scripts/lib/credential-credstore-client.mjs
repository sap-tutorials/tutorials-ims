// Explicit per-binding transport for the controlled runner. No VCAP/env credential
// lookup, global dispatcher, unconditional upsert, create, delete, or live CLI entry.
import { CompactEncrypt, compactDecrypt, importPKCS8, importSPKI } from 'jose';
import { Agent } from 'undici';
import { CoordinationError } from './credential-coordinator.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ETAG = /^"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"$/i;
const NAMESPACE = /^[A-Za-z0-9_.:!~-]{1,100}$/;
const ALIAS = /^[A-Z][A-Z0-9_]{0,127}$/;
const MAX_BODY = 1024 * 1024;
function check(ok, code = 'CREDSTORE_INVALID_BINDING') { if (!ok) throw new CoordinationError(code); }
function pem(value, kind) {
  check(typeof value === 'string' && value.length > 0);
  if (value.includes('-----BEGIN ')) return value;
  check(/^[A-Za-z0-9+/=\r\n]+$/.test(value));
  return `-----BEGIN ${kind}-----\n${value.replace(/\s/g, '').match(/.{1,64}/g).join('\n')}\n-----END ${kind}-----`;
}
function safeRuntime() {
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
    && !process.env.NODE_DEBUG && !process.env.DEBUG, 'CREDSTORE_UNSAFE_RUNTIME');
}
async function discard(response) { try { await response?.body?.cancel(); } catch { /* Already consumed/locked by the bounded reader. */ } }
async function bodyText(response) {
  const declared = response.headers.get('content-length');
  check(!declared || /^\d+$/.test(declared) && Number(declared) <= MAX_BODY, 'CREDSTORE_INVALID_RESPONSE');
  const reader = response.body?.getReader();
  check(reader, 'CREDSTORE_INVALID_RESPONSE');
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength; check(size <= MAX_BODY, 'CREDSTORE_INVALID_RESPONSE'); chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks, size).toString('utf8');
}
function attributes(value) {
  check(value && Object.getPrototypeOf(value) === Object.prototype, 'CREDSTORE_INVALID_RESPONSE');
  const result = {};
  for (const [name, limit] of [['username', 1024], ['metadata', 10000]]) {
    if (value[name] != null) {
      check(typeof value[name] === 'string' && value[name].length <= limit, 'CREDSTORE_INVALID_RESPONSE');
      result[name] = value[name];
    }
  }
  return result;
}

export function createCredentialStoreClient({ scope, credentials, verifyBinding, fetcher = fetch, now = () => Date.now() } = {}) {
  safeRuntime();
  check(scope && Object.getPrototypeOf(scope) === Object.prototype
    && Object.keys(scope).sort().join(',') === ['environment', 'spaceGuid', 'serviceGuid', 'bindingGuid', 'namespace'].sort().join(','));
  check(['dev', 'qa', 'prod'].includes(scope.environment) && typeof scope.namespace === 'string' && NAMESPACE.test(scope.namespace)
    && [scope.spaceGuid, scope.serviceGuid, scope.bindingGuid].every(value => typeof value === 'string' && UUID.test(value))
    && typeof verifyBinding === 'function' && typeof fetcher === 'function' && typeof now === 'function');
  let bound, privateBinding;
  try { bound = structuredClone(scope); privateBinding = structuredClone(credentials); }
  catch { throw new CoordinationError('CREDSTORE_INVALID_BINDING'); }
  let url;
  try { url = new URL(privateBinding?.url); } catch { throw new CoordinationError('CREDSTORE_INVALID_BINDING'); }
  check(url.protocol === 'https:' && url.hostname.endsWith('.hana.ondemand.com')
    && !url.username && !url.password && !url.search && !url.hash && /^\/api\/v1\/credentials\/?$/.test(url.pathname));
  const base = url.href.replace(/\/$/, '');
  const auth = privateBinding.parameters?.authentication?.type ?? (typeof privateBinding.password === 'string' ? 'basic' : 'mtls');
  check(['basic', 'mtls'].includes(auth) && privateBinding.parameters?.encryption?.payload !== 'disabled');
  check(typeof privateBinding.encryption?.client_private_key === 'string' && typeof privateBinding.encryption?.server_public_key === 'string');
  if (auth === 'basic') check(typeof privateBinding.username === 'string' && privateBinding.username.length > 0 && !privateBinding.username.includes(':')
    && typeof privateBinding.password === 'string' && privateBinding.password.length > 0);
  else check(typeof privateBinding.certificate === 'string' && privateBinding.certificate.length > 0 && typeof privateBinding.key === 'string' && privateBinding.key.length > 0);
  const dispatcher = auth === 'mtls' ? new Agent({ connect: { cert: privateBinding.certificate, key: privateBinding.key, rejectUnauthorized: true } }) : null;
  let clientKey, serverKey, closed = false;
  async function guard() {
    safeRuntime(); check(!closed, 'CREDSTORE_INVALID_BINDING');
    check(await verifyBinding(structuredClone(bound), structuredClone(privateBinding)) === true, 'CREDSTORE_SCOPE_MISMATCH');
  }
  async function request(path, init = {}) {
    let response;
    try {
      await guard();
      const headers = { 'sapcp-credstore-namespace': bound.namespace, Accept: 'application/jose', 'Cache-Control': 'no-cache', ...init.headers };
      // SAP's mTLS contract explicitly says not to send the binding username.
      if (auth === 'basic') headers.Authorization = `Basic ${Buffer.from(`${privateBinding.username}:${privateBinding.password}`).toString('base64')}`;
      response = await fetcher(`${base}${path}`, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(15000), ...(dispatcher ? { dispatcher } : {}) });
      await guard(); return response;
    } catch (error) { await discard(response); throw new CoordinationError(error instanceof CoordinationError ? error.code : 'CREDSTORE_TRANSPORT_FAILED'); }
  }
  async function getClientKey() {
    clientKey ??= await importPKCS8(pem(privateBinding.encryption.client_private_key, 'PRIVATE KEY'), 'RSA-OAEP-256');
    check(clientKey.algorithm?.modulusLength >= 2048 && clientKey.algorithm.modulusLength <= 8192);
    return clientKey;
  }
  async function getServerKey() {
    serverKey ??= await importSPKI(pem(privateBinding.encryption.server_public_key, 'PUBLIC KEY'), 'RSA-OAEP-256');
    check(serverKey.algorithm?.modulusLength >= 2048 && serverKey.algorithm.modulusLength <= 8192);
    return serverKey;
  }
  return {
    scope: Object.freeze(structuredClone(bound)),
    async read(alias) {
      let response;
      try {
        check(typeof alias === 'string' && ALIAS.test(alias), 'CREDSTORE_SCOPE_MISMATCH');
        response = await request(`/password?name=${encodeURIComponent(alias)}`, { method: 'GET' });
        if (response.status === 404) { await discard(response); return null; }
        check(response.status === 200, 'CREDSTORE_TRANSPORT_FAILED');
        const etag = response.headers.get('etag');
        check(ETAG.test(etag ?? '') && /^application\/jose(?:;|$)/i.test(response.headers.get('content-type') ?? ''), 'CREDSTORE_INVALID_RESPONSE');
        const { plaintext, protectedHeader } = await compactDecrypt(await bodyText(response), await getClientKey(), {
          keyManagementAlgorithms: ['RSA-OAEP-256'], contentEncryptionAlgorithms: ['A256GCM'],
        });
        const seconds = Math.floor(now() / 1000);
        check(Number.isSafeInteger(protectedHeader.iat) && protectedHeader.iat <= seconds + 30 && seconds - protectedHeader.iat < 120, 'CREDSTORE_INVALID_RESPONSE');
        const record = JSON.parse(new TextDecoder().decode(plaintext));
        check(record && typeof record.value === 'string' && record.value.length <= 4096
          && (record.name === undefined || record.name === alias), 'CREDSTORE_INVALID_RESPONSE');
        return { value: record.value, etag, attributes: attributes(record) };
      } catch (error) { await discard(response); throw new CoordinationError(error instanceof CoordinationError ? error.code : 'CREDSTORE_INVALID_RESPONSE'); }
    },
    async update(alias, value, etag, existingAttributes = {}) {
      try {
        check(typeof alias === 'string' && ALIAS.test(alias) && typeof value === 'string' && value.length > 0 && value.length <= 4096 && ETAG.test(etag ?? ''), 'CREDSTORE_SCOPE_MISMATCH');
        check(Object.keys(existingAttributes).every(key => ['username', 'metadata'].includes(key)), 'CREDSTORE_INVALID_RESPONSE');
        const payload = { name: alias, value, ...attributes(existingAttributes) };
        const body = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
          .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', iat: Math.floor(now() / 1000) }).encrypt(await getServerKey());
        const response = await request('/password', { method: 'POST', headers: { 'Content-Type': 'application/jose', 'If-Match': etag }, body });
        await discard(response);
        if (response.status === 412) throw new CoordinationError('CREDSTORE_PRECONDITION_FAILED');
        check([200, 201].includes(response.status), 'CREDSTORE_TRANSPORT_FAILED');
      } catch (error) { throw new CoordinationError(error instanceof CoordinationError ? error.code : 'CREDSTORE_TRANSPORT_FAILED'); }
    },
    async close() {
      closed = true;
      try { await dispatcher?.close(); } catch { throw new CoordinationError('CREDSTORE_TRANSPORT_FAILED'); }
    },
  };
}
