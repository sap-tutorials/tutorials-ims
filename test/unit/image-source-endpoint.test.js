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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import cds from '@sap/cds'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
import { generateKeyPairSync } from 'node:crypto'
import { promises as dns } from 'node:dns'
import { _primeForTests as primeSecret, _resetForTests as resetSecrets } from '../../packages/core/secret-resolver.js'
const { _resetForTests } = require('../../packages/core/github-app-token.cjs')
beforeEach(() => {
  _resetForTests()
  resetSecrets()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetSecrets() })

// Boot full CAP server in-memory (SQLite). cds.test registers its own
// beforeAll/afterAll hooks at this scope so all `it()` blocks run after boot.
const project = cds.test('serve', '--project', '.', '--in-memory')

// Loaded after cds.test registers hooks; actual cds.model access happens
// inside function bodies (invoked in it() blocks, post-boot).
const store = require('../../srv/lib/image-store.cjs')

const base = '/content/image-source'

describe('GET /content/image-source', () => {
  it('self-heals private Contribution images with an App and no PAT, then serves from store', async () => {
    vi.stubEnv('IMG_GITHUB_AUTH_MODE', 'app')
    vi.stubEnv('TUTORIALS_GITHUB_TOKEN', '')
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    })
    primeSecret('TUTORIALS_APP_ID', '123')
    primeSecret('TUTORIALS_APP_INSTALLATION_ID', '456')
    primeSecret('TUTORIALS_APP_PRIVATE_KEY', privateKey)
    const realLookup = dns.lookup
    vi.spyOn(dns, 'lookup').mockImplementation((hostname, ...args) =>
      hostname === 'raw.githubusercontent.com'
        ? Promise.resolve([{ address: '185.199.108.133', family: 4 }]) : realLookup(hostname, ...args))
    const exchange = vi.fn(async () => ({ ok: true, json: async () => ({
      token: 'ghs_image', expires_at: new Date(Date.now() + 3600000).toISOString(),
    }) }))
    const rawFetch = vi.fn(async (_url, opts) => ({
      status: opts.headers.Authorization ? 200 : 404,
      ok: Boolean(opts.headers.Authorization),
      headers: { get: key => key === 'content-type' ? 'image/png' : null },
      arrayBuffer: async () => Buffer.from([1, 2, 3]),
    }))
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url).startsWith('https://api.github.com/app/installations/')) return exchange(url, init)
      if (String(url).startsWith('https://raw.githubusercontent.com/')) return rawFetch(url, init)
      return realFetch(url, init)
    })
    const url = 'https://raw.githubusercontent.com/sap-tutorials/abap-core-development-Contribution/main/tutorials/slug/unstored.png'
    const response = await project.get(`${base}?u=${encodeURIComponent(url)}`, { responseType: 'arraybuffer' })
    expect(response.status).toBe(200)
    expect(Buffer.from(response.data)).toEqual(Buffer.from([1, 2, 3]))
    expect(response.headers['x-content-source']).toBe('image-store')
    expect(rawFetch.mock.calls.map(([, opts]) => opts.headers.Authorization)).toEqual([undefined, 'Bearer ghs_image'])
    expect(JSON.parse(exchange.mock.calls[0][1].body)).toEqual({
      repositories: ['abap-core-development-Contribution'], permissions: { contents: 'read' },
    })
    expect(exchange).toHaveBeenCalledTimes(1)
    rawFetch.mockClear()
    await project.get(`${base}?u=${encodeURIComponent(url)}`)
    expect(rawFetch).not.toHaveBeenCalled()
    expect(exchange).toHaveBeenCalledTimes(1)
  })

  it('streams a stored image (store hit)', async () => {
    const url = 'https://raw.githubusercontent.com/o/r/main/hit.png'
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
})
