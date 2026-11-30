import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { generateKeyPair, exportPKCS8, CompactEncrypt } from 'jose'

const require = createRequire(import.meta.url)
const resolver = require('../../approuter/lib/credstore-secret.js')
const { createHealer } = require('../../approuter/lib/img-cdn-heal.js')
const ALIAS = 'CONTENT_API_KEY', KEY = 'fixture-private-publishing-key', NEW = 'fixture-replacement-publishing-key'
const OLD_ID = randomUUID(), NEW_ID = randomUUID()
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function reader(value = KEY, recordId = OLD_ID) {
  return vi.spyOn(resolver, 'readSecret').mockImplementation(async (_alias, options) => {
    options?.observeSource?.({ recordId, bindingSelection: 'unambiguous', value: KEY, bindingIdentityVerified: true })
    return value
  })
}
beforeEach(() => {
  resolver._resetForTests()
  vi.stubEnv('VCAP_SERVICES', '')
  vi.stubEnv(ALIAS, '')
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { resolver._resetForTests(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

describe('actual approuter resolver cache/use observations', () => {
  it('captures the native decrypted record ID without changing the readSecret value contract', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RSA-OAEP-256', { extractable: true })
    const pem = await exportPKCS8(privateKey)
    const binding = { name: 'tutorials-credstore', credentials: { url: 'https://credstore.example.test', username: 'fixture-user', password: 'fixture-password', encryption: { client_private_key: pem } } }
    vi.stubEnv('VCAP_SERVICES', JSON.stringify({ credstore: [binding] }))
    const encrypted = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ name: ALIAS, id: OLD_ID, value: KEY })))
      .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(publicKey)
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(encrypted))
    expect(await resolver.resolveSecret(ALIAS)).toBe(KEY)
    expect(resolver.secretResolutionSnapshot(ALIAS).source).toEqual({ kind: 'credstore', namespace: 'tutorials', recordId: OLD_ID,
      bindingSelection: 'unambiguous', bindingIdentityVerified: false })
    expect(JSON.stringify(resolver.secretResolutionSnapshot(ALIAS))).not.toContain(KEY)
  })
  it('captures ambiguous binding selection without changing which existing reader is selected', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RSA-OAEP-256', { extractable: true })
    const pem = await exportPKCS8(privateKey), credentials = { url: 'https://credstore.example.test', username: 'fixture-user', password: 'fixture-password', encryption: { client_private_key: pem } }
    vi.stubEnv('VCAP_SERVICES', JSON.stringify({ credstore: [{ name: 'first-other-instance', credentials }, { name: 'tutorials-credstore', credentials }] }))
    const encrypted = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ id: OLD_ID, value: KEY }))).setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(publicKey)
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(encrypted))
    expect(await resolver.resolveSecret(ALIAS)).toBe(KEY)
    expect(resolver.secretResolutionSnapshot(ALIAS).source.bindingSelection).toBe('ambiguous')
    expect(resolver.secretResolutionSnapshot(ALIAS).operationalReady).toBe(false)
  })
  it('preserves TTL and rejects source-payload fields from the secret-free observation', async () => {
    const source = reader()
    expect(await resolver.resolveSecret(ALIAS)).toBe(KEY); expect(await resolver.resolveSecret(ALIAS)).toBe(KEY)
    expect(source).toHaveBeenCalledOnce()
    const state = resolver.secretResolutionSnapshot(ALIAS)
    expect(state.untrackedResolutions).toBe(2); expect(state.source.bindingIdentityVerified).toBe(false)
    expect(JSON.stringify(state)).not.toContain(KEY); expect(state.source.value).toBeUndefined()
  })
  it('does not turn an invalid/missing record ID into a synthetic source version', async () => {
    reader(KEY, 'fixture-private-publishing-key')
    await resolver.resolveSecret(ALIAS)
    expect(resolver.secretResolutionSnapshot(ALIAS).source.recordId).toBeNull()
    expect(resolver.secretResolutionSnapshot(ALIAS).cacheEpoch).toMatch(/^[a-f0-9-]{36}$/)
  })
  it('retains old-use identity during invalidation and a new cache fill', async () => {
    const source = reader(), held = deferred(), began = deferred()
    const work = resolver.withResolvedSecret(ALIAS, async (key, metadata) => { expect(key).toBe(KEY); began.resolve(metadata); await held.promise })
    const old = await began.promise
    resolver.invalidateSecret(ALIAS); expect(resolver.secretResolutionSnapshot(ALIAS).cached).toBe(false)
    source.mockImplementation(async (_alias, options) => { options.observeSource({ recordId: NEW_ID, bindingSelection: 'unambiguous' }); return NEW })
    expect(await resolver.resolveSecret(ALIAS)).toBe(NEW)
    const state = resolver.secretResolutionSnapshot(ALIAS)
    expect(state.cacheEpoch).not.toBe(old.cacheEpoch); expect(state.source.recordId).toBe(NEW_ID)
    expect(state.activeUses).toEqual([{ cacheEpoch: old.cacheEpoch, source: old.source, count: 1 }])
    expect(state.poolDrainVerified).toBe(false); expect(state.trackedWrappersOnly).toBe(true)
    held.resolve(); await work; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('never recaches a late pre-invalidation response, while tracking the original caller result', async () => {
    const oldLookup = deferred(), held = deferred(), began = deferred(), source = reader()
    source.mockImplementationOnce(async (_alias, options) => { await oldLookup.promise; options.observeSource({ recordId: OLD_ID }); return KEY })
    const work = resolver.withResolvedSecret(ALIAS, async (key, metadata) => { expect(key).toBe(KEY); began.resolve(metadata); await held.promise })
    expect(resolver.secretResolutionSnapshot(ALIAS).pendingLookups).toBe(1); resolver.invalidateSecret(ALIAS)
    source.mockImplementation(async (_alias, options) => { options.observeSource({ recordId: NEW_ID }); return NEW })
    await resolver.resolveSecret(ALIAS); const current = resolver.secretResolutionSnapshot(ALIAS).cacheEpoch
    oldLookup.resolve(); await began.promise
    expect(resolver.secretResolutionSnapshot(ALIAS).cacheEpoch).toBe(current)
    expect(resolver.secretResolutionSnapshot(ALIAS).pendingLookups).toBe(0)
    held.resolve(); await work; expect(await resolver.resolveSecret(ALIAS)).toBe(NEW)
  })
  it('counts concurrent uses of the same selected cached entry and cleans up failures', async () => {
    reader(); await resolver.resolveSecret(ALIAS); const held = deferred(), began = deferred()
    const a = resolver.withResolvedSecret(ALIAS, async () => { began.resolve(); await held.promise })
    await began.promise; const second = deferred()
    const b = resolver.withResolvedSecret(ALIAS, async () => { second.resolve(); await held.promise; throw new Error('action failed') })
    await second.promise; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].count).toBe(2)
    const failed = expect(b).rejects.toThrow('action failed'); held.resolve(); await a; await failed
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('keeps env fallback and empty-source behavior without claiming verified record identity', async () => {
    vi.spyOn(resolver, 'readSecret').mockRejectedValue(new Error(KEY)); vi.stubEnv(ALIAS, NEW)
    expect(await resolver.withResolvedSecret(ALIAS, key => key)).toBe(NEW)
    expect(resolver.secretResolutionSnapshot(ALIAS).source).toMatchObject({ kind: 'env', recordId: null, bindingIdentityVerified: false })
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(KEY)
    resolver.invalidateSecret(ALIAS); vi.stubEnv(ALIAS, '')
    expect(await resolver.withResolvedSecret(ALIAS, key => key)).toBeNull(); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('returns defensive metadata copies and preserves per-process observations across module copies', async () => {
    reader(); await resolver.resolveSecret(ALIAS); const first = resolver.secretResolutionSnapshot(ALIAS)
    first.source.recordId = NEW_ID; expect(resolver.secretResolutionSnapshot(ALIAS).source.recordId).toBe(OLD_ID)
    const path = require.resolve('../../approuter/lib/credstore-secret.js'), cached = require.cache[path]
    delete require.cache[path]; const copy = require(path); require.cache[path] = cached
    expect(copy.secretResolutionSnapshot(ALIAS).cacheEpoch).toBe(first.cacheEpoch)
    expect(copy.secretResolutionSnapshot(ALIAS).processNonce).toBe(first.processNonce)
  })
})

describe('actual image-healer credential lifetime wiring', () => {
  it('holds the selected key through a delayed response body despite cache invalidation', async () => {
    const source = reader(), body = deferred(), began = deferred()
    const fetchImpl = vi.fn(async (_url, options) => { expect(options.headers.Authorization).toBe(`Bearer ${KEY}`); began.resolve(); return { ok: true, arrayBuffer: () => body.promise } })
    const healer = createHealer({ srvUrl: 'https://srv.example.test', resolveSecret: resolver.resolveSecret, withResolvedSecret: resolver.withResolvedSecret, fetchImpl })
    const work = healer.heal('https://github.example.test/image.png', Buffer.from('fixture-image'), 'image/png')
    await began.promise; const before = resolver.secretResolutionSnapshot(ALIAS).activeUses[0]
    resolver.invalidateSecret(ALIAS); source.mockResolvedValue(NEW); await resolver.resolveSecret(ALIAS)
    expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0]).toEqual(before)
    body.resolve(new ArrayBuffer(0)); await work; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('consumes real readable response streams before ending the tracked lifetime', async () => {
    reader(); let controller; const began = deferred()
    const body = new ReadableStream({ start(value) { controller = value; value.enqueue(new Uint8Array([1])) } })
    const healer = createHealer({ srvUrl: 'https://srv.example.test', resolveSecret: resolver.resolveSecret, withResolvedSecret: resolver.withResolvedSecret,
      fetchImpl: async () => { began.resolve(); return new Response(body) } })
    const work = healer.heal('https://github.example.test/image.png', Buffer.from('fixture-image'))
    await began.promise; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses[0].count).toBe(1)
    controller.close(); await work; expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('keeps fail-open behavior and removes private exception text from warnings', async () => {
    reader(); const warn = vi.fn()
    const healer = createHealer({ srvUrl: 'https://srv.example.test', resolveSecret: resolver.resolveSecret, withResolvedSecret: resolver.withResolvedSecret,
      fetchImpl: async () => { throw new Error(`Authorization: Bearer ${KEY}`) }, warn })
    await expect(healer.heal('https://github.example.test/image.png', Buffer.from('fixture-image'))).resolves.toBeUndefined()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY); expect(resolver.secretResolutionSnapshot(ALIAS).activeUses).toEqual([])
  })
  it('bounds body consumption and still never certifies remote write settlement or pool drain', async () => {
    reader(); const warn = vi.fn()
    const healer = createHealer({ srvUrl: 'https://srv.example.test', resolveSecret: resolver.resolveSecret, withResolvedSecret: resolver.withResolvedSecret,
      fetchImpl: async () => new Response(new Uint8Array(65537)), warn })
    await healer.heal('https://github.example.test/image.png', Buffer.from('fixture-image'))
    expect(warn).toHaveBeenCalledOnce(); expect(resolver.secretResolutionSnapshot(ALIAS)).toMatchObject({ activeUses: [], poolDrainVerified: false, operationalReady: false })
  })
  it('the real server supplies the tracked resolver without starting an approuter or live connections', () => {
    expect(readFileSync('approuter/server.js', 'utf8')).toContain('createHealer({ srvUrl: SRV_URL, resolveSecret, withResolvedSecret })')
  })
})
