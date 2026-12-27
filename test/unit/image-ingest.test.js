import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { ingestImage } = require('../../srv/lib/image-ingest.cjs')

const png = Buffer.from([1,2,3,4])
function okResponse() {
  return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => png }
}
function fakeStore(initialHash) {
  const state = { hash: initialHash, puts: 0 }
  return { state,
    head: async () => initialHash ? { exists: true, contentHash: initialHash } : { exists: false },
    put: async (_u, { contentHash }) => { state.hash = contentHash; state.puts++ } }
}

describe('ingestImage', () => {
  it('forwards App resolution through real image fetching and stores the private original', async () => {
    const { fetchImageResponse } = require('../../packages/content/img-cdn-fetch.cjs')
    const resolveImageGithubToken = vi.fn(async () => 'ghs_image')
    const safeFetch = vi.fn().mockResolvedValueOnce({ status: 404, ok: false, headers: { get: () => null } })
      .mockResolvedValueOnce(okResponse())
    const store = fakeStore(null)
    const url = 'https://raw.githubusercontent.com/sap-tutorials/repo-Contribution/main/new.png'
    const result = await ingestImage(url, { slug: 's', channel: 'qa', allowPrivate: true, deps: {
      fetchImageResponse, safeFetch, resolveImageGithubToken, store,
    } })
    expect(result.action).toBe('stored')
    expect(store.state.puts).toBe(1)
    expect(resolveImageGithubToken).toHaveBeenCalledWith(url, { tokenAlias: 'TUTORIALS_GITHUB_TOKEN', logTag: '[img-cdn]' })
    expect(safeFetch.mock.calls[1][1].fetchInit.headers.Authorization).toBe('Bearer ghs_image')
  })

  const RAW = 'raw.githubusercontent.com'
  const base = { slug: 's', channel: 'prod' }
  it('stores when the image is new', async () => {
    const store = fakeStore(null)
    const r = await ingestImage(`https://${RAW}/o/r/main/x.png`, { ...base, deps: {
      fetchImageResponse: async () => okResponse(), safeFetch: {}, resolveImageGithubToken: async () => null, store,
    }})
    expect(r.action).toBe('stored'); expect(store.state.puts).toBe(1)
  })
  it('is a no-op when the stored hash already matches (dedup)', async () => {
    const known = require('node:crypto').createHash('sha256').update(png).digest('hex')
    const store = fakeStore(known)
    const r = await ingestImage(`https://${RAW}/o/r/main/x.png`, { ...base, deps: {
      fetchImageResponse: async () => okResponse(), safeFetch: {}, resolveImageGithubToken: async () => null, store,
    }})
    expect(r.action).toBe('unchanged'); expect(store.state.puts).toBe(0)
  })
  it('returns failed (no throw) when upstream is not ok', async () => {
    const store = fakeStore(null)
    const r = await ingestImage(`https://${RAW}/o/r/main/x.png`, { ...base, deps: {
      fetchImageResponse: async () => ({ ok: false, status: 429, headers: { get: () => null } }),
      safeFetch: {}, resolveImageGithubToken: async () => null, store,
    }})
    expect(r.action).toBe('failed'); expect(r.status).toBe(429); expect(store.state.puts).toBe(0)
  })
  it.each([404, 415])('cancels an unused upstream body on status/type rejection (%s)', async status => {
    const cancel = vi.fn(async () => {})
    const out = await ingestImage(`https://${RAW}/o/r/main/unused.png`, { ...base, deps: {
      fetchImageResponse: async () => ({ ok: status === 415, status, body: { cancel }, headers: { get: () => 'text/html' } }),
      store: fakeStore(null),
    } })
    expect(out).toMatchObject({ action: 'failed', status })
    expect(cancel).toHaveBeenCalledOnce()
  })
  it('returns 413 and skips put when content-length header exceeds cap', async () => {
    const store = fakeStore(null)
    const oversize = 25 * 1024 * 1024 + 1
    const r = await ingestImage(`https://${RAW}/o/r/main/big.png`, { ...base, deps: {
      fetchImageResponse: async () => ({
        ok: true, status: 200,
        headers: { get: (h) => h === 'content-length' ? String(oversize) : 'image/png' },
        arrayBuffer: async () => { throw new Error('should not buffer') },
      }),
      safeFetch: {}, resolveImageGithubToken: async () => null, store,
    }})
    expect(r.action).toBe('failed'); expect(r.status).toBe(413); expect(store.state.puts).toBe(0)
  })
  it('returns 413 and skips put when buffer exceeds cap despite absent content-length', async () => {
    const store = fakeStore(null)
    const oversize = Buffer.alloc(25 * 1024 * 1024 + 1)
    const r = await ingestImage(`https://${RAW}/o/r/main/big2.png`, { ...base, deps: {
      fetchImageResponse: async () => ({
        ok: true, status: 200,
        headers: { get: (h) => h === 'content-length' ? null : 'image/png' },
        arrayBuffer: async () => oversize,
      }),
      safeFetch: {}, resolveImageGithubToken: async () => null, store,
    }})
    expect(r.action).toBe('failed'); expect(r.status).toBe(413); expect(store.state.puts).toBe(0)
  })
})
