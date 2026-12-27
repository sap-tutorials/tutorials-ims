// test/unit/image-source-endpoint.test.js
//
// Integration test for GET /content/image-source?u=<encoded-url>.
// Uses in-memory SQLite; no HANA binding required.
//
// Run: npx vitest run --project unit test/unit/image-source-endpoint.test.js
//
// NOTE: runs under the `unit` vitest project. It boots a full CAP server via
// cds.test('serve', '--project', '.', '--in-memory') — SQLite only, no cds bind/cf login.
// Lives under test/unit/ (NOT test/hybrid/) for the same reason as image-store.test.js.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import cds from '@sap/cds'
import { createRequire } from 'node:module'
import { generateKeyPairSync } from 'node:crypto'
import { promises as dns } from 'node:dns'
import { EventEmitter } from 'node:events'
import { mediaResourceBudget } from '../../packages/content/media-resource-budget.js'
import { _primeForTests as primeSecret, _resetForTests as resetSecrets } from '../../packages/core/secret-resolver.js'

const require = createRequire(import.meta.url)
// CAP loads handlers through native dynamic imports. Stub their CJS fetch
// dependency before boot so these route tests never contact GitHub.
const fetcher = require('../../packages/content/img-cdn-fetch.cjs')
const realFetchImage = fetcher.fetchImageResponse
const fetchImage = vi.spyOn(fetcher, 'fetchImageResponse').mockImplementation(async () => new Response('missing', { status: 404 }))

// Boot full CAP server in-memory (SQLite). cds.test registers its own
// beforeAll/afterAll hooks at this scope so all `it()` blocks run after boot.
const project = cds.test('serve', '--project', '.', '--in-memory')

// Loaded after cds.test registers hooks; actual cds.model access happens
// inside function bodies (invoked in it() blocks, post-boot).
const store = require('../../srv/lib/image-store.cjs')

const { _resetForTests } = require('../../packages/core/github-app-token.cjs')
beforeEach(() => { _resetForTests(); resetSecrets() })
afterEach(() => { vi.unstubAllEnvs(); resetSecrets() })
const base = '/content/image-source'
beforeAll(async () => {
  const { Tutorials, RepoCatalog } = cds.entities('com.sap.developers.ims')
  await INSERT.into(Tutorials).entries({ ID: cds.utils.uuid(), title: 'Media fixture', slug: 's',
    status: 'ACTIVE', visibility: 'LISTED', mdFileUrl: null })
  await INSERT.into(RepoCatalog).entries({ slug: 's', repo: 'r', owner: 'sap-tutorials', branch: 'main' })
})

describe('GET /content/image-source', () => {
  it.each(['attacker/r/main', 'sap-tutorials/r/unpublished-ref'])('does not fetch or read stored bytes for uncatalogued source %s', async source => {
    const url = `https://raw.githubusercontent.com/${source}/tutorials/s/big.png`
    fetchImage.mockClear()
    const read = vi.spyOn(store, 'getStream')
    try {
      await expect(project.get(`${base}?u=${encodeURIComponent(url)}`)).rejects.toMatchObject({ response: { status: 404 } })
      expect(fetchImage).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    } finally { read.mockRestore() }
  })
  it('images and attachments reject work against the same exhausted process capacity', async () => {
    const leases = Array.from({ length: 8 }, () => mediaResourceBudget.acquire(new EventEmitter()))
    fetchImage.mockClear()
    try {
      expect(leases.every(Boolean)).toBe(true)
      for (const endpoint of ['/content/image-source', '/content/attachment-source']) {
        await expect(project.get(`${endpoint}?u=unused`)).rejects.toMatchObject({ response: { status: 503 } })
      }
      expect(fetchImage).not.toHaveBeenCalled()
    } finally { leases.forEach(lease => lease?.release()) }
    expect(mediaResourceBudget.snapshot().active).toBe(0)
  })
  it('self-heals an authorized QA image with a repo-scoped App token and no PAT', async () => {
    vi.stubEnv('IMG_GITHUB_AUTH_MODE', 'app')
    vi.stubEnv('TUTORIALS_GITHUB_TOKEN', '')
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' } })
    primeSecret('TUTORIALS_APP_ID', '123')
    primeSecret('TUTORIALS_APP_INSTALLATION_ID', '456')
    primeSecret('TUTORIALS_APP_PRIVATE_KEY', privateKey)
    const realLookup = dns.lookup
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation((hostname, ...args) =>
      hostname === 'raw.githubusercontent.com'
        ? Promise.resolve([{ address: '185.199.108.133', family: 4 }]) : realLookup(hostname, ...args))
    const exchange = vi.fn(async () => ({ ok: true, json: async () => ({
      token: 'ghs_image', expires_at: new Date(Date.now() + 3600000).toISOString() }) }))
    const rawFetch = vi.fn(async (_url, opts) => ({
      status: opts.headers.Authorization ? 200 : 404, ok: Boolean(opts.headers.Authorization),
      headers: { get: key => key === 'content-type' ? 'image/png' : null },
      arrayBuffer: async () => Buffer.from([1, 2, 3]) }))
    const realFetch = globalThis.fetch
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url).startsWith('https://api.github.com/app/installations/')) return exchange(url, init)
      if (String(url).startsWith('https://raw.githubusercontent.com/')) return rawFetch(url, init)
      return realFetch(url, init)
    })
    fetchImage.mockImplementation(realFetchImage)
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r-Contribution/main/tutorials/s/app-token.png'
    const target = `/content/media-qa/image-source?u=${encodeURIComponent(url)}`
    const options = { responseType: 'arraybuffer', auth: { username: 'developer', password: 'developer' } }
    try {
      const response = await project.get(target, options)
      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('private, no-store')
      expect(Buffer.from(response.data)).toEqual(Buffer.from([1, 2, 3]))
      expect(rawFetch.mock.calls.map(([, opts]) => opts.headers.Authorization)).toEqual([undefined, 'Bearer ghs_image'])
      expect(JSON.parse(exchange.mock.calls[0][1].body)).toEqual({ repositories: ['r-Contribution'], permissions: { contents: 'read' } })
      rawFetch.mockClear()
      await project.get(target, options)
      expect(rawFetch).not.toHaveBeenCalled()
      expect(exchange).toHaveBeenCalledTimes(1)
    } finally {
      lookup.mockRestore(); fetchSpy.mockRestore()
      fetchImage.mockImplementation(async () => new Response('missing', { status: 404 }))
    }
  })
  it('streams a stored image (store hit)', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/hit.png'
    await store.put(url, {
      buffer: Buffer.from([9, 9, 9]),
      mimeType: 'image/png',
      contentHash: 'h1',
      slug: 's',
      channel: 'prod',
    })
    const res = await project.get(`${base}?u=${encodeURIComponent(url)}`, {
      responseType: 'arraybuffer',
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/image\/png/)
    expect(Buffer.from(res.data)).toEqual(Buffer.from([9, 9, 9]))
  })

  it('404s when the image is absent and self-heal ingest fails', async () => {
    // Use a URL with a host NOT in IMG_CDN_HOSTS (raw.githubusercontent.com).
    // safeFetch will throw SSRF_BLOCKED synchronously (no network call) because
    // the host is not on the allowed-hosts set. imageSourceHandler catches the
    // throw and returns 404.
    const url = 'https://not-on-allowlist.invalid/missing.png'
    await expect(
      project.get(`${base}?u=${encodeURIComponent(url)}`)
    ).rejects.toMatchObject({ response: { status: 404 } })
  })

  it('does not expose stored QA bytes through an anonymous public route', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r-Contribution/main/tutorials/s/private.png'
    await store.put(url, { buffer: Buffer.from('private'), mimeType: 'image/png', contentHash: 'qa', slug: 's', channel: 'qa' })
    await expect(project.get(`${base}?u=${encodeURIComponent(url)}`, { maxRedirects: 0 })).rejects.toMatchObject({ response: { status: 307 } })
  })

  it('permits an author on the independently authenticated QA route without public caching', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r-Contribution/main/tutorials/s/author.png'
    await store.put(url, { buffer: Buffer.from('private'), mimeType: 'image/png', contentHash: 'author', slug: 's', channel: 'qa' })
    const target = `/content/media-qa/image-source?u=${encodeURIComponent(url)}`
    const result = await project.get(target, { auth: { username: 'developer', password: 'developer' } })
    expect(result.status).toBe(200)
    expect(result.headers['cache-control']).toBe('private, no-store')
    await expect(project.get(target, { auth: { username: 'apiuser', password: 'apikey' } })).rejects.toMatchObject({ response: { status: 403 } })
  })

  it('does not open an unknown historical stored object for an anonymous request', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/unknown.png'
    await store.put(url, { buffer: Buffer.from('private'), mimeType: 'image/png', contentHash: 'unknown', slug: '', channel: 'prod' })
    const read = vi.spyOn(store, 'getStream')
    try {
      await expect(project.get(`${base}?u=${encodeURIComponent(url)}`)).rejects.toMatchObject({ response: { status: 404 } })
      expect(read).not.toHaveBeenCalled()
    } finally { read.mockRestore() }
  })

  it('blocks role-gated parent assets and non-image stored MIME types', async () => {
    const { Tutorials } = cds.entities('com.sap.developers.ims')
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/gated.png'
    await store.put(url, { buffer: Buffer.from('private'), mimeType: 'image/png', contentHash: 'gated', slug: 's', channel: 'prod' })
    await UPDATE(Tutorials).set({ visibility: 'ROLE_GATED' }).where({ slug: 's' })
    try { await expect(project.get(`${base}?u=${encodeURIComponent(url)}`, { maxRedirects: 0 })).rejects.toMatchObject({ response: { status: 307 } }) }
    finally { await UPDATE(Tutorials).set({ visibility: 'LISTED' }).where({ slug: 's' }) }
    await store.put(url, { buffer: Buffer.from('<script>bad</script>'), mimeType: 'text/html', contentHash: 'html', slug: 's', channel: 'prod' })
    await expect(project.get(`${base}?u=${encodeURIComponent(url)}`)).rejects.toMatchObject({ response: { status: 415 } })
  })

  it('delivers fresh anonymous bytes without reading or overwriting an unknown stored snapshot', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/fresh.png'
    await store.put(url, { buffer: Buffer.from('private-snapshot'), mimeType: 'image/png', contentHash: 'private', slug: '', channel: 'qa' })
    const read = vi.spyOn(store, 'getStream')
    const write = vi.spyOn(store, 'put')
    fetchImage.mockResolvedValueOnce(new Response('public-upstream', { headers: { 'Content-Type': 'image/png' } }))
    try {
      const result = await project.get(`${base}?u=${encodeURIComponent(url)}`, { responseType: 'arraybuffer' })
      expect(Buffer.from(result.data).toString()).toBe('public-upstream')
      expect(read).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
      expect(await store.head(url)).toMatchObject({ contentHash: 'private', slug: '', channel: 'qa' })
    } finally { read.mockRestore(); write.mockRestore() }
  })

  it('denies a direct anonymous call to the protected media origin', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r-Contribution/main/tutorials/s/private.png'
    await expect(project.get(`/content/media-qa/image-source?u=${encodeURIComponent(url)}`)).rejects.toMatchObject({ response: { status: 401 } })
  })
})
