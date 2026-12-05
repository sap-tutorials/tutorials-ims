import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import { generateKeyPairSync } from 'node:crypto'

const require = createRequire(import.meta.url)
const { fetchImageResponse } = require('../../approuter/lib/img-cdn-fetch')

// End-to-end guard for the mobile /img-cdn 429 fix: anonymous-first token
// policy + retry-on-429. Uses fake safeFetch/resolveImageGithubToken/sleep so no network
// or real timers are involved.
function fakeRes(status, { headers = {}, retryAfter } = {}) {
  const h = new Map(Object.entries(headers))
  if (retryAfter != null) h.set('retry-after', String(retryAfter))
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => (h.has(k.toLowerCase()) ? h.get(k.toLowerCase()) : null) },
  }
}

const RAW = 'raw.githubusercontent.com'
const noSleep = () => Promise.resolve()

describe('fetchImageResponse — token policy + retry', () => {
  it('uses the packaged CommonJS App resolver for private approuter fallback with no PAT', async () => {
    const creds = require('../../approuter/lib/credstore-secret')
    const engine = require('../../approuter/lib/github-app-token.cjs')
    const { resolveImageGithubToken } = require('../../approuter/lib/github-image-token')
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    })
    creds._resetForTests(); engine._resetForTests()
    creds._primeForTests('TUTORIALS_APP_ID', '123')
    creds._primeForTests('TUTORIALS_APP_INSTALLATION_ID', '456')
    creds._primeForTests('TUTORIALS_APP_PRIVATE_KEY', privateKey)
    vi.stubEnv('IMG_GITHUB_AUTH_MODE', 'app')
    vi.stubEnv('TUTORIALS_GITHUB_TOKEN', '')
    const exchange = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({
      token: 'ghs_image', expires_at: new Date(Date.now() + 3600000).toISOString(),
    }) })
    try {
      const safeFetch = vi.fn().mockResolvedValueOnce(fakeRes(404)).mockResolvedValueOnce(fakeRes(200))
      const res = await fetchImageResponse('https://raw.githubusercontent.com/sap-tutorials/repo-Contribution/main/private.png', {
        safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]), timeoutMs: 1000,
      })
      expect(res.status).toBe(200)
      expect(JSON.parse(exchange.mock.calls[0][1].body)).toEqual({
        repositories: ['repo-Contribution'], permissions: { contents: 'read' },
      })
      expect(safeFetch.mock.calls[1][1].fetchInit.headers.Authorization).toBe('Bearer ghs_image')
    } finally {
      exchange.mockRestore(); vi.unstubAllEnvs(); creds._resetForTests(); engine._resetForTests()
    }
  })

  it('passes the source URL and PAT alias to the App-aware resolver only after anonymous 404', async () => {
    const resolveImageGithubToken = vi.fn(async () => 'ghs_image')
    const safeFetch = vi.fn().mockResolvedValueOnce(fakeRes(404)).mockResolvedValueOnce(fakeRes(429))
      .mockResolvedValueOnce(fakeRes(200))
    const u = 'https://raw.githubusercontent.com/sap-tutorials/repo-Contribution/main/file.png'
    const res = await fetchImageResponse(u, {
      safeFetch, resolveImageGithubToken, tokenAlias: 'IMAGE_PAT', allowPrivate: true, host: RAW,
      allowedHosts: new Set([RAW]), timeoutMs: 1000, maxRedirects: 1, maxRetries: 2, sleep: noSleep,
    })
    expect(res.status).toBe(200)
    expect(resolveImageGithubToken).toHaveBeenCalledWith(u, { tokenAlias: 'IMAGE_PAT', logTag: '[img-cdn]' })
    expect(safeFetch.mock.calls.map(([, opts]) => opts.fetchInit.headers.Authorization))
      .toEqual([undefined, 'Bearer ghs_image', 'Bearer ghs_image'])
    expect(safeFetch.mock.calls[1][1]).toMatchObject({ allowedHosts: new Set([RAW]), maxRedirects: 1 })
  })

  it('keeps a missing file as 404 even when App authentication is available', async () => {
    const safeFetch = vi.fn(async () => fakeRes(404))
    const res = await fetchImageResponse('https://raw.githubusercontent.com/sap-tutorials/repo/main/missing.png', {
      safeFetch, resolveImageGithubToken: async () => 'ghs_image', allowPrivate: true, host: RAW,
      allowedHosts: new Set([RAW]), timeoutMs: 1000, sleep: noSleep,
    })
    expect(res.status).toBe(404)
    expect(safeFetch).toHaveBeenCalledTimes(2)
  })

  it('reports authentication failures without logging the token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const safeFetch = vi.fn().mockResolvedValueOnce(fakeRes(404)).mockResolvedValueOnce(fakeRes(401))
      const res = await fetchImageResponse('https://raw.githubusercontent.com/sap-tutorials/repo/main/image.png', {
        safeFetch, resolveImageGithubToken: async () => 'SECRET', allowPrivate: true, host: RAW,
        allowedHosts: new Set([RAW]), timeoutMs: 1000, sleep: noSleep,
      })
      expect(res.status).toBe(401)
      expect(warn).toHaveBeenCalledWith('[img-cdn] GitHub image authentication failed (HTTP 401)')
      expect(warn.mock.calls.flat().join(' ')).not.toContain('SECRET')
    } finally { warn.mockRestore() }
  })

  it('public image: fetches anonymously, never sends a token', async () => {
    const calls = []
    const safeFetch = async (u, opts) => { calls.push(opts.fetchInit.headers); return fakeRes(200) }
    let tokenAsked = false
    const resolveImageGithubToken = async () => { tokenAsked = true; return 'SECRET' }

    const res = await fetchImageResponse('https://x/y.png', {
      safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]),
      timeoutMs: 1000, maxRetries: 2, sleep: noSleep,
    })

    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].Authorization).toBeUndefined()
    expect(tokenAsked).toBe(false) // token never resolved for a public 200
  })

  it('private QA repo (anon 404): retries WITH the token and succeeds', async () => {
    const calls = []
    const safeFetch = async (u, opts) => {
      calls.push(opts.fetchInit.headers)
      return calls.length === 1 ? fakeRes(404) : fakeRes(200)
    }
    const resolveImageGithubToken = async () => 'QA-TOKEN'

    const res = await fetchImageResponse('https://x/qa.png', {
      safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]),
      timeoutMs: 1000, maxRetries: 2, sleep: noSleep,
    })

    expect(res.status).toBe(200)
    expect(calls).toHaveLength(2)
    expect(calls[0].Authorization).toBeUndefined()      // anon first
    expect(calls[1].Authorization).toBe('Bearer QA-TOKEN') // token fallback
  })

  it('anon 404 with no token available: returns the 404, no crash', async () => {
    const safeFetch = async () => fakeRes(404)
    const resolveImageGithubToken = async () => null // credstore miss

    const res = await fetchImageResponse('https://x/missing.png', {
      safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]),
      timeoutMs: 1000, maxRetries: 2, sleep: noSleep,
    })
    expect(res.status).toBe(404)
  })

  it('retries a transient 429 then succeeds (the core mobile fix)', async () => {
    let n = 0
    const safeFetch = async () => { n++; return n < 3 ? fakeRes(429) : fakeRes(200) }
    const resolveImageGithubToken = async () => 'SECRET'
    const slept = []

    const res = await fetchImageResponse('https://x/y.png', {
      safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]),
      timeoutMs: 1000, maxRetries: 2, sleep: (ms) => { slept.push(ms); return Promise.resolve() },
    })

    expect(res.status).toBe(200)
    expect(n).toBe(3)          // 429, 429, 200
    expect(slept).toHaveLength(2) // backed off before each retry
  })

  it('gives up after maxRetries and returns the last 429 (no infinite loop)', async () => {
    let n = 0
    const safeFetch = async () => { n++; return fakeRes(429) }
    const resolveImageGithubToken = async () => 'SECRET'

    const res = await fetchImageResponse('https://x/y.png', {
      safeFetch, resolveImageGithubToken, allowPrivate: true, host: RAW, allowedHosts: new Set([RAW]),
      timeoutMs: 1000, maxRetries: 2, sleep: noSleep,
    })

    expect(res.status).toBe(429)
    expect(n).toBe(3) // 1 initial + 2 retries
  })

  it('a non-raw host never triggers the token fallback on 404', async () => {
    const safeFetch = async () => fakeRes(404)
    let tokenAsked = false
    const resolveImageGithubToken = async () => { tokenAsked = true; return 'SECRET' }

    const res = await fetchImageResponse('https://other/y.png', {
      safeFetch, resolveImageGithubToken, host: 'other.example.com', allowedHosts: new Set(['other.example.com']),
      timeoutMs: 1000, maxRetries: 2, sleep: noSleep,
    })
    expect(res.status).toBe(404)
    expect(tokenAsked).toBe(false)
  })
})
