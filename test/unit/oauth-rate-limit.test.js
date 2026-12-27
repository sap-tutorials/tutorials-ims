import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { allowOAuth } = require('../../approuter/lib/oauth-rate-limit.js')

const req = peer => ({ socket: { remoteAddress: peer }, headers: {} })
function storeFixture() {
  const counts = new Map()
  return { allow: vi.fn(async (bucket, issuer, window, limit) => {
    const key = issuer + ':' + bucket
    counts.set(key, (counts.get(key) || 0) + 1)
    return counts.get(key) <= limit
  }) }
}

describe('OAuth rate admission', () => {
  it('bounds unverified actors globally and with 1024 fixed shards, without charging verified budgets', async () => {
    const store = storeFixture()
    let admitted = 0
    for (let i = 0; i < 1300; i++) {
      const request = req(`192.0.${Math.floor(i / 250)}.${i % 250 + 1}`)
      request.headers.host = `spoof-${i}.invalid`
      request.headers['x-forwarded-for'] = `203.0.113.${i % 250 + 1}`
      request.body = { client_id: `attacker-${i}` }
      if (await allowOAuth(store, request, '/mcp-oauth/token', 'unverified', undefined, {})) admitted++
    }
    expect(admitted).toBe(1200)
    const keys = new Set(store.allow.mock.calls.map(([bucket]) => bucket))
    expect(keys.size).toBeLessThanOrEqual(1025)
    expect([...keys].every(key => /^\/mcp-oauth\/token:unverified:(global|\d+)$/.test(key))).toBe(true)
    expect(store.allow.mock.calls.every(([, issuer]) => issuer === 'oauth-rate-v1')).toBe(true)
    expect(await allowOAuth(store, req('10.0.0.5'), '/mcp-oauth/token', 'verified', 'verified-client:verified-user')).toBe(true)
  })

  it('trusts only an explicitly verified proxy chain and ignores spoofed XFF otherwise', async () => {
    const store = storeFixture()
    const make = xff => ({ ...req('10.0.0.5'), headers: { 'x-forwarded-for': xff } })
    await allowOAuth(store, make('192.0.2.1'), '/sap-oauth/token', 'unverified', undefined, {})
    await allowOAuth(store, make('192.0.2.2'), '/sap-oauth/token', 'unverified', undefined, {})
    expect(store.allow.mock.calls[1][0]).toBe(store.allow.mock.calls[3][0])
    const env = { TRUSTED_PROXY_CHAIN: '[ [ "10.0.0.5/32" ] ]' }
    await allowOAuth(store, make('192.0.2.1'), '/sap-oauth/token', 'unverified', undefined, env)
    await allowOAuth(store, make('192.0.2.2'), '/sap-oauth/token', 'unverified', undefined, env)
    expect(store.allow.mock.calls[5][0]).not.toBe(store.allow.mock.calls[7][0])
  })

  it('retains the high fixed global backstop and fails closed on unavailable Redis', async () => {
    const store = storeFixture()
    const request = req('10.0.0.5')
    await allowOAuth(store, request, '/mcp-oauth/token', 'backstop')
    expect(store.allow).toHaveBeenCalledWith('/mcp-oauth/token:backstop', 'oauth-rate-v1', 60, 12000)
    store.allow.mockRejectedValue(new Error('Redis unavailable'))
    await expect(allowOAuth(store, request, '/mcp-oauth/token', 'verified', 'trusted-user')).rejects.toThrow('Redis unavailable')
  })

  it('rejects caller-chosen endpoint keys before allocating Redis buckets', async () => {
    const store = storeFixture()
    await expect(allowOAuth(store, req('10.0.0.5'), '/mcp-oauth/attacker-key', 'backstop')).rejects.toThrow('Invalid OAuth rate endpoint')
    expect(store.allow).not.toHaveBeenCalled()
  })
})
