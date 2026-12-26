// test/unit/github-oidc-shim.test.js
//
// Unit coverage for the GitHub-OIDC shim (approuter/lib/github-oidc-shim.js +
// github-oidc-keys.js) — the custom OpenID Connect IdP that wraps GitHub so SAP
// IAS can federate it. Mirrors the well-known-oauth.test.js harness: ESM test
// loads the CJS middleware via createRequire; a mockRes() captures writeHead/end.
//
// GitHub network calls (code exchange, /user, /user/emails) are only hit on the
// /callback path; those paths are exercised via the pure helpers + fetch stubs.
// The crypto surface (seal/open state, id_token mint + JWKS verify, PKCE) is
// tested directly — that is the load-bearing security logic.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { generateKeyPair, exportPKCS8, SignJWT, jwtVerify, createLocalJWKSet } from 'jose'

const require = createRequire(import.meta.url)
const shim = require('../../approuter/lib/github-oidc-shim.js')
const keys = require('../../approuter/lib/github-oidc-keys.js')
const credstore = require('../../approuter/lib/credstore-secret.js')
const { codeStore } = require('../../approuter/lib/github-oidc-code-store.js')

function mockRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    headersSent: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; this.headersSent = true; return this },
    end(payload) { this.body = payload; return this },
    json() { return JSON.parse(this.body) },
  }
}

function getReq(url) {
  return { method: 'GET', url, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'developers.sap.com' } }
}

const BASE_URL = 'https://developers.sap.com'
let TEST_PKCS8 // a throwaway RSA private key, PKCS#8 PEM

const SAVED = {}
function saveEnv(...names) { for (const n of names) SAVED[n] = process.env[n] }
function restoreEnv() { for (const [n, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[n]; else process.env[n] = v } }

beforeEach(async () => {
  saveEnv('GITHUB_OIDC_ENABLED', 'GITHUB_OIDC_SIGNING_KEY', 'GITHUB_OIDC_STATE_SECRET',
    'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_OIDC_IAS_CLIENT_ID', 'GITHUB_OIDC_IAS_CLIENT_SECRET',
    'GITHUB_OIDC_IAS_REDIRECT_URI', 'GITHUB_OIDC_USER_UUID_ENABLED', 'GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT',
    'VCAP_APPLICATION', 'APPROUTER_PUBLIC_BASE_URL', 'APPROUTER_TRUSTED_HOSTS', 'SAP_DEFAULT_OAUTH_BASE_URL')
  delete process.env.GITHUB_OIDC_USER_UUID_ENABLED
  delete process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT
  delete process.env.VCAP_APPLICATION
  delete process.env.APPROUTER_PUBLIC_BASE_URL
  delete process.env.APPROUTER_TRUSTED_HOSTS
  delete process.env.SAP_DEFAULT_OAUTH_BASE_URL
  credstore._resetForTests()
  keys._resetForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  if (!TEST_PKCS8) {
    const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true })
    TEST_PKCS8 = await exportPKCS8(privateKey)
  }
  // Secrets come from env fallback (credstore binding absent in unit env).
  process.env.GITHUB_OIDC_ENABLED = 'true'
  process.env.GITHUB_OIDC_SIGNING_KEY = TEST_PKCS8
  process.env.GITHUB_OIDC_STATE_SECRET = 'unit-test-state-secret-value'
  process.env.GITHUB_CLIENT_ID = 'gh-client-id'
  process.env.GITHUB_CLIENT_SECRET = 'gh-client-secret'
  process.env.GITHUB_OIDC_IAS_CLIENT_ID = 'ias-client'
  process.env.GITHUB_OIDC_IAS_CLIENT_SECRET = 'ias-secret'
  process.env.GITHUB_OIDC_IAS_REDIRECT_URI = 'https://ias.example/cb'
  const issued = new Set()
  vi.spyOn(codeStore, 'issue').mockImplementation(async code => { issued.add(code); return true })
  vi.spyOn(codeStore, 'consume').mockImplementation(async code => issued.delete(code))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  credstore._resetForTests()
  keys._resetForTests()
  restoreEnv()
})

describe('feature flag', () => {
  it('is a no-op (calls next) when GITHUB_OIDC_ENABLED is not true', () => {
    process.env.GITHUB_OIDC_ENABLED = 'false'
    const res = mockRes()
    const next = vi.fn()
    shim.gitHubOidcShimHandler(getReq(shim.DISCOVERY_PATH), res, next)
    expect(next).toHaveBeenCalledOnce()
    expect(res.statusCode).toBeNull()
  })

  it('passes through non-/github-oidc paths to next even when enabled', () => {
    const res = mockRes()
    const next = vi.fn()
    shim.gitHubOidcShimHandler(getReq('/tutorials/foo'), res, next)
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('discovery document', () => {
  it('serves a valid OIDC discovery doc with RS256 + code + S256', () => {
    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(shim.DISCOVERY_PATH), res, vi.fn())
    expect(res.statusCode).toBe(200)
    const doc = res.json()
    expect(doc.issuer).toBe(BASE_URL)
    expect(doc.authorization_endpoint).toBe(`${BASE_URL}${shim.AUTHORIZE_PATH}`)
    expect(doc.token_endpoint).toBe(`${BASE_URL}${shim.TOKEN_PATH}`)
    expect(doc.jwks_uri).toBe(`${BASE_URL}${shim.JWKS_PATH}`)
    expect(doc.response_types_supported).toEqual(['code'])
    expect(doc.id_token_signing_alg_values_supported).toContain('RS256')
    expect(doc.code_challenge_methods_supported).toEqual(['S256'])
    expect(doc.authorization_response_iss_parameter_supported).toBe(true)
    expect(doc.scopes_supported).toEqual(['openid', 'profile', 'email'])
  })
})

describe('JWKS endpoint', () => {
  it('serves a public JWK that verifies a shim-minted id_token', async () => {
    // Mint an id_token via the shim, then verify it against the JWKS the shim serves.
    const profile = { id: '42', login: 'octocat', name: 'The Octocat', email: 'octo@example.com', emailVerified: true }
    const idToken = await shim.mintIdToken(BASE_URL, 'ias-client', profile, 'nonce-123')

    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(shim.JWKS_PATH), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    const jwks = res.json()
    expect(jwks.keys).toHaveLength(1)
    expect(jwks.keys[0].kty).toBe('RSA')
    expect(jwks.keys[0].kid).toBeTruthy()

    const JWKS = createLocalJWKSet(jwks)
    const { payload } = await jwtVerify(idToken, JWKS, { issuer: BASE_URL, audience: 'ias-client' })
    expect(payload.sub).toBe('42')
    expect(payload.preferred_username).toBe('octocat')
    expect(payload.email).toBe('octo@example.com')
    expect(payload.email_verified).toBe(true)
    expect(payload.nonce).toBe('nonce-123')
  })
})

describe('id_token minting', () => {
  it('omits email/email_verified when GitHub gives no verified email', async () => {
    const profile = { id: '7', login: 'ghost', name: null, email: null, emailVerified: false }
    const idToken = await shim.mintIdToken(BASE_URL, 'aud', profile, null)
    const jwks = await keys.getJwks()
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), { issuer: BASE_URL, audience: 'aud' })
    expect(payload.sub).toBe('7')
    expect(payload.preferred_username).toBe('ghost')
    expect(payload.email).toBeUndefined()
    expect(payload.email_verified).toBeUndefined()
  })

  it('stamps the picture claim from the profile avatar URL', async () => {
    const profile = { id: '9', login: 'octocat', name: 'The Octocat', email: null, emailVerified: false, avatarUrl: 'https://avatars.githubusercontent.com/u/9?v=4' }
    const idToken = await shim.mintIdToken(BASE_URL, 'aud', profile, null)
    const jwks = await keys.getJwks()
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), { issuer: BASE_URL, audience: 'aud' })
    expect(payload.picture).toBe('https://avatars.githubusercontent.com/u/9?v=4')
  })

  it('omits the picture claim when the profile has no avatar URL', async () => {
    const profile = { id: '10', login: 'ghost', name: null, email: null, emailVerified: false }
    const idToken = await shim.mintIdToken(BASE_URL, 'aud', profile, null)
    const jwks = await keys.getJwks()
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), { issuer: BASE_URL, audience: 'aud' })
    expect(payload.picture).toBeUndefined()
  })
})

describe('opt-in GitHub global user ID', () => {
  it('keeps the legacy ID-token claims and discovery unchanged by default', async () => {
    const token = await shim.mintIdToken(BASE_URL, 'ias-client', { id: '42', login: 'fixture' }, 'fixture-nonce')
    const { payload } = await jwtVerify(token, createLocalJWKSet(await keys.getJwks()), { issuer: BASE_URL, audience: 'ias-client' })
    expect(payload).not.toHaveProperty('user_uuid')
    expect(shim.discoveryDocument(BASE_URL).claims_supported).not.toContain('user_uuid')
  })

  it('matches independent UUIDv5 reference vectors for numeric GitHub identities', () => {
    expect(shim.githubUserUuid('42')).toBe('24a9012c-18cd-50bc-84fd-b34fb867533b')
    expect(shim.githubUserUuid('43')).toBe('a24f0614-0ab6-59c1-852a-a75c74fef4e5')
  })

  it('preserves numeric sub and adds a stable UUID independent of email, handle, nonce or bridge host', async () => {
    process.env.GITHUB_OIDC_USER_UUID_ENABLED = 'true'
    const first = await shim.mintIdToken(BASE_URL, 'ias-client', { id: '42', login: 'old-handle', email: 'old@example.invalid' }, 'nonce-one')
    const otherBase = 'https://dev-bridge.example.invalid'
    const second = await shim.mintIdToken(otherBase, 'ias-client', { id: '42', login: 'new-handle', email: 'new@example.invalid' }, 'nonce-two')
    const jwks = createLocalJWKSet(await keys.getJwks())
    const a = (await jwtVerify(first, jwks, { issuer: BASE_URL, audience: 'ias-client' })).payload
    const b = (await jwtVerify(second, jwks, { issuer: otherBase, audience: 'ias-client' })).payload
    expect(a.sub).toBe('42')
    expect(b.sub).toBe('42')
    expect(a.user_uuid).toBe('24a9012c-18cd-50bc-84fd-b34fb867533b')
    expect(b.user_uuid).toBe(a.user_uuid)
    expect(shim.discoveryDocument(BASE_URL).claims_supported).toContain('user_uuid')
  })

  it.each([undefined, null, 42, '', '0', '0042', '42.0', 'fixture@example.invalid', '1'.repeat(21)])('rejects a noncanonical numeric subject %s', subject => {
    expect(() => shim.githubUserUuid(subject)).toThrow('invalid GitHub numeric subject')
  })

  it('fails closed when UUID emission is enabled and the authenticated profile lacks a numeric subject', async () => {
    process.env.GITHUB_OIDC_USER_UUID_ENABLED = 'true'
    await expect(shim.mintIdToken(BASE_URL, 'ias-client', { id: 'not-numeric', login: 'fixture' }, 'nonce'))
      .rejects.toThrow('invalid GitHub numeric subject')
  })

  it('rejects unsafe JSON numeric IDs before they can collapse to the same UUID', async () => {
    process.env.GITHUB_OIDC_USER_UUID_ENABLED = 'true'
    vi.stubGlobal('fetch', vi.fn(async url => {
      const value = String(url).endsWith('/access_token') ? { access_token: 'synthetic' }
        : { id: Number.MAX_SAFE_INTEGER + 1, login: 'fixture' }
      return new Response(JSON.stringify(value), { status: 200 })
    }))
    const state = await shim.sealState({ purpose: 'authorize', aud: 'ias-client',
      ias_redirect_uri: 'https://ias.example/cb', ias_state: 'fixture-state' })
    const params = new URLSearchParams({ state, code: 'synthetic-github-code' })
    const res = await invoke(getReq(shim.CALLBACK_PATH + '?' + params))
    const location = new URL(res.headers.Location)
    expect(location.searchParams.get('error')).toBe('server_error')
    expect(location.searchParams.get('iss')).toBe(BASE_URL)
    expect(location.searchParams.has('code')).toBe(false)
    expect(codeStore.issue).not.toHaveBeenCalled()
  })
})

describe('PKCE S256 verification', () => {
  it('accepts a matching verifier/challenge pair', () => {
    const verifier = 'a'.repeat(64)
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    expect(shim.verifyPkce(verifier, challenge)).toBe(true)
  })
  it('rejects a mismatched verifier', () => {
    const challenge = crypto.createHash('sha256').update('a'.repeat(64)).digest('base64url')
    expect(shim.verifyPkce('b'.repeat(64), challenge)).toBe(false)
  })
  it('rejects when either side is missing', () => {
    expect(shim.verifyPkce('', 'x')).toBe(false)
    expect(shim.verifyPkce('x', '')).toBe(false)
  })
})

describe('stateless code/state sealing', () => {
  it('round-trips a sealed payload', async () => {
    const sealed = await shim.sealState({ ias_redirect_uri: 'https://ias/cb', ias_state: 's1', purpose: 'code' })
    const opened = await shim.openState(sealed)
    expect(opened.ias_redirect_uri).toBe('https://ias/cb')
    expect(opened.ias_state).toBe('s1')
    expect(opened.purpose).toBe('code')
  })
  it('rejects a tampered token', async () => {
    const sealed = await shim.sealState({ foo: 'bar' })
    const tampered = sealed.slice(0, -4) + (sealed.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA')
    await expect(shim.openState(tampered)).rejects.toThrow()
  })
  it('rejects a token sealed with a different secret', async () => {
    const sealed = await shim.sealState({ foo: 'bar' })
    credstore._resetForTests()
    process.env.GITHUB_OIDC_STATE_SECRET = 'a-totally-different-secret'
    await expect(shim.openState(sealed)).rejects.toThrow()
  })
})

describe('authorize endpoint', () => {
  it('302-redirects to GitHub with our client_id + scopes + sealed state', async () => {
    const q = new URLSearchParams({
      response_type: 'code', client_id: 'ias-client', redirect_uri: 'https://ias.example/cb',
      state: 'ias-state', nonce: 'n1',
      code_challenge: crypto.createHash('sha256').update('a'.repeat(64)).digest('base64url'), code_challenge_method: 'S256',
    })
    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(`${shim.AUTHORIZE_PATH}?${q}`), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('https://github.com/login/oauth/authorize')
    expect(loc.searchParams.get('client_id')).toBe('gh-client-id')
    expect(loc.searchParams.get('scope')).toBe('read:user user:email')
    expect(loc.searchParams.get('redirect_uri')).toBe(`${BASE_URL}${shim.CALLBACK_PATH}`)
    // state handed to GitHub is our sealed context, reopenable
    const opened = await shim.openState(loc.searchParams.get('state'))
    expect(opened.ias_redirect_uri).toBe('https://ias.example/cb')
    expect(opened.ias_nonce).toBe('n1')
    expect(opened.ias_code_challenge).toBe(q.get('code_challenge'))
  })

  it('rejects a non-code response_type via error redirect', async () => {
    const q = new URLSearchParams({ response_type: 'token', redirect_uri: 'https://ias.example/cb', state: 'st' })
    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(`${shim.AUTHORIZE_PATH}?${q}`), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('https://ias.example/cb')
    expect(loc.searchParams.get('error')).toBe('unsupported_response_type')
    expect(loc.searchParams.get('iss')).toBe(BASE_URL)
    expect(loc.searchParams.get('state')).toBe('st')
  })
})

describe('callback endpoint', () => {
  it('redirects back to IAS with access_denied when GitHub returns an error', async () => {
    const state = await shim.sealState({ ias_redirect_uri: 'https://ias.example/cb', ias_state: 'st', aud: 'ias-client', purpose: 'authorize' })
    const q = new URLSearchParams({ error: 'access_denied', error_description: 'user cancelled', state })
    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(`${shim.CALLBACK_PATH}?${q}`), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('https://ias.example/cb')
    expect(loc.searchParams.get('error')).toBe('access_denied')
    expect(loc.searchParams.get('iss')).toBe(BASE_URL)
    expect(loc.searchParams.get('state')).toBe('st')
  })

  it('400s on an invalid/expired state', async () => {
    const q = new URLSearchParams({ code: 'gh-code', state: 'not-a-valid-sealed-token' })
    const res = mockRes()
    shim.gitHubOidcShimHandler(getReq(`${shim.CALLBACK_PATH}?${q}`), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_request')
  })
})

function tokenRequest(parameters, authorization) {
  const body = new URLSearchParams(parameters).toString()
  return { ...getReq(shim.TOKEN_PATH), method: 'POST',
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'developers.sap.com',
      'content-type': 'application/x-www-form-urlencoded', ...(authorization ? { authorization } : {}) },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }
}
async function invoke(request) {
  const res = mockRes()
  await shim.gitHubOidcShimHandler(request, res, vi.fn())
  return res
}
async function issuedCode(overrides = {}) {
  const verifier = 'a'.repeat(64)
  const code = await shim.sealState({ purpose: 'code', aud: 'ias-client',
    ias_redirect_uri: 'https://ias.example/cb', ias_nonce: 'fixture-nonce',
    ias_code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    ias_code_challenge_method: 'S256', profile: { id: 'fixture-id', login: 'fixture' }, ...overrides })
  await codeStore.issue(code, BASE_URL, 300)
  return { grant_type: 'authorization_code', client_id: 'ias-client', client_secret: 'ias-secret',
    redirect_uri: 'https://ias.example/cb', code, code_verifier: verifier }
}

describe('explicit confidential IAS client without PKCE', () => {
  function authorize(overrides = {}) {
    return getReq(`${shim.AUTHORIZE_PATH}?${new URLSearchParams({
      response_type: 'code', client_id: 'ias-client', redirect_uri: 'https://ias.example/cb',
      state: 'fixture-state', nonce: 'fixture-nonce', ...overrides })}`)
  }
  async function legacyCode(overrides = {}) {
    const values = await issuedCode({ ias_code_challenge: null, ias_code_challenge_method: null,
      ias_confidential_no_pkce: true, ...overrides })
    delete values.code_verifier
    return values
  }
  it('pins the policy through authorization, callback, authenticated redemption and replay denial', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const authorized = await invoke(authorize())
    expect(authorized.statusCode).toBe(302)
    const github = new URL(authorized.headers.Location)
    expect(github.hostname).toBe('github.com')
    const state = github.searchParams.get('state')
    expect(await shim.openState(state)).toMatchObject({ aud: 'ias-client',
      ias_code_challenge: null, ias_code_challenge_method: null, ias_confidential_no_pkce: true })
    vi.stubGlobal('fetch', vi.fn(async url => {
      const value = String(url).endsWith('/access_token') ? { access_token: 'synthetic' }
        : String(url).endsWith('/emails') ? [] : { id: '42', login: 'fixture' }
      return new Response(JSON.stringify(value), { status: 200 })
    }))
    const callback = await invoke(getReq(`${shim.CALLBACK_PATH}?${new URLSearchParams({ state, code: 'synthetic-github-code' })}`))
    const code = new URL(callback.headers.Location).searchParams.get('code')
    expect(await shim.openState(code)).toMatchObject({ purpose: 'code', ias_confidential_no_pkce: true })
    const values = { grant_type: 'authorization_code', client_id: 'ias-client', client_secret: 'ias-secret',
      redirect_uri: 'https://ias.example/cb', code }
    const first = await invoke(tokenRequest(values))
    expect(first.statusCode).toBe(200)
    expect((await jwtVerify(first.json().id_token, createLocalJWKSet(await keys.getJwks()),
      { issuer: BASE_URL, audience: 'ias-client' })).payload.nonce).toBe('fixture-nonce')
    expect((await invoke(tokenRequest(values))).statusCode).toBe(400)
  })
  it.each(['other-client', 'true', ''])('does not enable omission for configuration %s', async value => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = value
    const res = await invoke(authorize())
    expect(new URL(res.headers.Location).searchParams.get('error')).toBe('invalid_request')
  })
  it.each([{ code_challenge_method: 'S256' }, { code_challenge: 'a'.repeat(43) },
    { code_challenge: 'a'.repeat(43), code_challenge_method: 'plain' },
    { code_challenge: '', code_challenge_method: '' }])('rejects partial or downgraded PKCE: %j', async overrides => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const res = await invoke(authorize(overrides))
    expect(new URL(res.headers.Location).searchParams.get('error')).toBe('invalid_request')
  })
  it('still requires the verifier when the confidential client supplied S256', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const values = await issuedCode()
    delete values.code_verifier
    expect((await invoke(tokenRequest(values))).statusCode).toBe(400)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it('revokes pending omission codes when the explicit policy is removed', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const values = await legacyCode()
    delete process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT
    expect((await invoke(tokenRequest(values))).statusCode).toBe(400)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it.each([{ client_secret: 'wrong-secret' }, { client_id: 'other-client' }])('retains exact confidential authentication: %j', async overrides => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    expect((await invoke(tokenRequest({ ...await legacyCode(), ...overrides }))).statusCode).toBe(401)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it.each([{ redirect_uri: 'https://other.invalid/cb' }, { code_verifier: 'a'.repeat(64) }])('rejects an inconsistent omission token request: %j', async overrides => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    expect((await invoke(tokenRequest({ ...await legacyCode(), ...overrides }))).statusCode).toBe(400)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it('permits only one simultaneous confidential redemption', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const values = await legacyCode()
    const results = await Promise.all([invoke(tokenRequest(values)), invoke(tokenRequest(values))])
    expect(results.map(result => result.statusCode).sort()).toEqual([200, 400])
  })
  it('rejects an unknown front-channel client before sealing a legacy authorization', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const res = await invoke(authorize({ client_id: 'other-client' }))
    expect(new URL(res.headers.Location).searchParams.get('error')).toBe('unauthorized_client')
  })
  it('requires configured confidential credentials even on the omission authorization path', async () => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    delete process.env.GITHUB_OIDC_IAS_CLIENT_SECRET
    credstore._resetForTests()
    expect((await invoke(authorize())).statusCode).toBe(503)
  })
  it.each(['evicted', 'unavailable'])('fails closed for an %s issued-code store', async kind => {
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'ias-client'
    const values = await legacyCode()
    if (kind === 'evicted') codeStore.consume.mockResolvedValue(false)
    else codeStore.consume.mockRejectedValue(new Error('unavailable'))
    expect((await invoke(tokenRequest(values))).statusCode).toBe(kind === 'evicted' ? 400 : 503)
  })
})

describe('OIDC authorization-code security', () => {
  it('rejects an oversized token request before client authentication or code consumption', async () => {
    const request = tokenRequest({ grant_type: 'authorization_code', padding: 'x'.repeat(33 * 1024) });
    expect((await invoke(request)).statusCode).toBe(413);
    expect(codeStore.consume).not.toHaveBeenCalled();
  })
  it.each([undefined, 'plain'])('requires the documented S256 flow, rejecting method %s', async method => {
    const q = new URLSearchParams({ response_type: 'code', client_id: 'ias-client', redirect_uri: 'https://ias.example/cb' })
    if (method) { q.set('code_challenge', 'a'.repeat(43)); q.set('code_challenge_method', method) }
    const res = await invoke(getReq(`${shim.AUTHORIZE_PATH}?${q}`))
    expect(res.statusCode).toBe(302)
    expect(new URL(res.headers.Location).searchParams.get('error')).toBe('invalid_request')
    expect(new URL(res.headers.Location).searchParams.get('iss')).toBe(BASE_URL)
    expect(new URL(res.headers.Location).hostname).toBe('ias.example')
  })
  it('rejects an unregistered redirect before reflecting any error response', async () => {
    const q = new URLSearchParams({ response_type: 'token', client_id: 'ias-client', redirect_uri: 'https://attacker.invalid/collect' })
    const res = await invoke(getReq(`${shim.AUTHORIZE_PATH}?${q}`))
    expect(res.statusCode).toBe(400)
    expect(res.headers.Location).toBeUndefined()
  })
  it('fails closed if the confidential IAS client is not configured', async () => {
    delete process.env.GITHUB_OIDC_IAS_CLIENT_SECRET
    credstore._resetForTests()
    const res = await invoke(tokenRequest({ grant_type: 'authorization_code' }))
    expect(res.statusCode).toBe(503)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it('rejects a wrong client ID even with the correct secret', async () => {
    const res = await invoke(tokenRequest({ ...await issuedCode(), client_id: 'other-client' }))
    expect(res.statusCode).toBe(401)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it.each(['redirect_uri', 'code_verifier'])('rejects a mismatched %s without redeeming the code', async field => {
    const values = await issuedCode()
    const res = await invoke(tokenRequest({ ...values, [field]: 'wrong-value' }))
    expect(res.statusCode).toBe(400)
    expect(codeStore.consume).not.toHaveBeenCalled()
  })
  it('accepts a configured Basic client once, and rejects sequential replay', async () => {
    const values = await issuedCode()
    delete values.client_id
    delete values.client_secret
    const authorization = 'Basic ' + Buffer.from('ias-client:ias-secret').toString('base64')
    const first = await invoke(tokenRequest(values, authorization))
    expect(first.statusCode).toBe(200)
    const payload = (await jwtVerify(first.json().id_token, createLocalJWKSet(await keys.getJwks()), { issuer: BASE_URL, audience: 'ias-client' })).payload
    expect(payload.nonce).toBe('fixture-nonce')
    expect((await invoke(tokenRequest(values, authorization))).statusCode).toBe(400)
  })
  it('permits only one simultaneous redemption', async () => {
    const values = await issuedCode()
    const responses = await Promise.all([invoke(tokenRequest(values)), invoke(tokenRequest(values))])
    expect(responses.map(res => res.statusCode).sort()).toEqual([200, 400])
  })
  it('rejects absent or evicted issued markers', async () => {
    const values = await issuedCode()
    codeStore.consume.mockResolvedValue(false)
    expect((await invoke(tokenRequest(values))).statusCode).toBe(400)
  })
  it('returns unavailable rather than ignoring a failed code store', async () => {
    const values = await issuedCode()
    codeStore.consume.mockRejectedValue(new Error('unavailable'))
    expect((await invoke(tokenRequest(values))).statusCode).toBe(503)
  })
  it('registers a bound code after the verified GitHub callback', async () => {
    vi.stubGlobal('fetch', vi.fn(async url => {
      const value = String(url).endsWith('/access_token') ? { access_token: 'synthetic' }
        : String(url).endsWith('/emails') ? [{ email: 'fixture@example.invalid', primary: true, verified: true }]
        : { id: 'fixture-id', login: 'fixture' }
      return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const state = await shim.sealState({ purpose: 'authorize', aud: 'ias-client',
      ias_redirect_uri: 'https://ias.example/cb', ias_state: 'fixture',
      ias_code_challenge: crypto.createHash('sha256').update('a'.repeat(64)).digest('base64url'),
      ias_code_challenge_method: 'S256' })
    const res = await invoke(getReq(`${shim.CALLBACK_PATH}?${new URLSearchParams({ state, code: 'synthetic-github-code', iss: 'https://attacker.invalid' })}`))
    expect(res.statusCode).toBe(302)
    expect(new URL(res.headers.Location).searchParams.get('iss')).toBe(BASE_URL)
    const code = new URL(res.headers.Location).searchParams.get('code')
    expect(codeStore.issue).toHaveBeenCalledWith(code, BASE_URL, 300)
    expect(await shim.openState(code)).toMatchObject({ aud: 'ias-client', ias_redirect_uri: 'https://ias.example/cb', purpose: 'code' })
  })
  it.each([['missing-code', 'invalid_request'], ['missing-client', 'server_error'], ['upstream-failure', 'server_error'], ['store-failure', 'temporarily_unavailable']])('includes the issuer on callback error %s', async (kind, error) => {
    const state = await shim.sealState({ purpose: 'authorize', aud: 'ias-client',
      ias_redirect_uri: 'https://ias.example/cb', ias_state: 'fixture-state' })
    const params = { state, iss: 'https://attacker.invalid' }
    if (kind !== 'missing-code') params.code = 'synthetic-github-code'
    if (kind === 'missing-client') delete process.env.GITHUB_CLIENT_SECRET
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (kind === 'upstream-failure') throw new Error('fixture upstream failure')
      const value = String(url).endsWith('/access_token') ? { access_token: 'synthetic' }
        : String(url).endsWith('/emails') ? [] : { id: 'fixture-id', login: 'fixture' }
      return new Response(JSON.stringify(value), { status: 200 })
    }))
    if (kind === 'store-failure') codeStore.issue.mockResolvedValue(false)
    const res = await invoke(getReq(`${shim.CALLBACK_PATH}?${new URLSearchParams(params)}`))
    const location = new URL(res.headers.Location)
    expect(res.statusCode).toBe(302)
    expect(location.origin + location.pathname).toBe('https://ias.example/cb')
    expect(location.searchParams.get('error')).toBe(error)
    expect(location.searchParams.get('state')).toBe('fixture-state')
    expect(location.searchParams.get('iss')).toBe(shim.discoveryDocument(BASE_URL).issuer)
    expect(location.searchParams.has('code')).toBe(false)
  })
})

describe('trusted base URL & issuer spoofing defense (#3610)', () => {
  const CF_APP_HOST = 'tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com'

  it('prevents spoofed X-Forwarded-Host from altering discovery, GitHub callback redirect_uri, or id_token iss', async () => {
    process.env.VCAP_APPLICATION = JSON.stringify({
      application_uris: ['developers.sap.com', CF_APP_HOST],
    })

    // 1. Discovery
    const discRes = mockRes()
    shim.gitHubOidcShimHandler(
      {
        method: 'GET',
        url: shim.DISCOVERY_PATH,
        headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example', host: 'developers.sap.com' },
      },
      discRes,
      vi.fn(),
    )
    expect(discRes.statusCode).toBe(200)
    expect(discRes.headers['Vary']).toBe('Host, X-Forwarded-Host')
    expect(discRes.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(discRes.json().issuer).toBe(BASE_URL)
    expect(discRes.body).not.toContain('attacker.example')

    // 2. Authorize redirect_uri to GitHub stays pinned to trusted host even if both headers are spoofed
    const verifier = 'a'.repeat(64)
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: 'ias-client',
      redirect_uri: 'https://ias.example/cb',
      state: 'ias-state',
      nonce: 'nonce-sec',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    const authRes = mockRes()
    shim.gitHubOidcShimHandler(
      {
        method: 'GET',
        url: `${shim.AUTHORIZE_PATH}?${q}`,
        headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example', host: 'evil.example' },
      },
      authRes,
      vi.fn(),
    )
    await vi.waitFor(() => expect(authRes.statusCode).toBe(302))
    const ghLoc = new URL(authRes.headers.Location)
    expect(ghLoc.searchParams.get('redirect_uri')).toBe(`${BASE_URL}${shim.CALLBACK_PATH}`)

    // 3. Token redemption mints id_token with trusted issuer, never attacker.example
    const values = await issuedCode()
    const body = new URLSearchParams(values).toString()
    const tokRes = await invoke({
      method: 'POST',
      url: shim.TOKEN_PATH,
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'attacker.example',
        host: 'evil.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
    })
    expect(tokRes.statusCode).toBe(200)
    const { payload } = await jwtVerify(
      tokRes.json().id_token,
      createLocalJWKSet(await keys.getJwks()),
      { issuer: BASE_URL, audience: 'ias-client' },
    )
    expect(payload.iss).toBe(BASE_URL)
  })

  it('returns 503 when trusted-host allowlist has no canonical fallback and inbound host is unallowlisted', async () => {
    process.env.APPROUTER_TRUSTED_HOSTS = 'developers.sap.com'
    const res = await invoke({
      method: 'GET',
      url: shim.DISCOVERY_PATH,
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'attacker.example', host: 'evil.example' },
    })
    expect(res.statusCode).toBe(503)
  })

  it.each([
    'attacker.example/evil',
    'user:pass@developers.sap.com',
    'developers.sap.com\r\nX-Injected: 1',
  ])('rejects malformed Host %j with 503', async (badHost) => {
    const res = await invoke({
      method: 'GET',
      url: shim.DISCOVERY_PATH,
      headers: { host: badHost },
    })
    expect(res.statusCode).toBe(503)
  })
})
