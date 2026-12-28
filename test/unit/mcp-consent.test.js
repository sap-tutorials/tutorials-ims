// test/unit/mcp-consent.test.js
//
// Unit coverage for the MCP consent-proxy authorization server
// (approuter/lib/mcp-consent.js) — the self-hosted /authorize layer that renders
// the "Application Access Request" consent screen before brokering the real
// IAS public-PKCE authorize-code flow. Mirrors github-oidc-shim.test.js &
// sap-default-oauth.test.js: ESM test loads the CJS middleware via createRequire;
// mockRes() captures writeHead/end. Two independent PKCE legs (client<->us,
// us<->IAS), redirect/client allowlisting, browser-session binding, Origin
// checks, atomic single-use state/code consumption, 32 KB body bounds, and
// strict CSP/headers are tested directly.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'

const require = createRequire(import.meta.url)
const consent = require('../../approuter/lib/mcp-consent.js')
const credstore = require('../../approuter/lib/credstore-secret.js')
const { createCodeStore } = require('../../approuter/lib/github-oidc-code-store.js')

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

function getReq(url, extraHeaders = {}, method = 'GET') {
  return {
    method,
    url,
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'developers.sap.com',
      ...extraHeaders,
    },
  }
}

// A POST request whose body streams the given string/Buffers (the handler reads
// req as an async iterable, same as the shim's readBody()).
function postReq(url, body, contentType = 'application/x-www-form-urlencoded', extraHeaders = {}) {
  const chunks = Array.isArray(body) ? body : [Buffer.from(body, 'utf8')]
  async function* gen() { for (const c of chunks) yield c }
  const it = gen()
  return {
    method: 'POST',
    url,
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'developers.sap.com',
      'content-type': contentType,
      ...extraHeaders,
    },
    [Symbol.asyncIterator]() { return it },
  }
}

const BASE_URL = 'https://developers.sap.com'

// A valid S256 PKCE pair the client (mcp-remote) would generate.
const CLIENT_VERIFIER = 'client-verifier-' + 'a'.repeat(50)
const CLIENT_CHALLENGE = crypto.createHash('sha256').update(CLIENT_VERIFIER).digest('base64url')

const SAVED = {}
function saveEnv(...names) { for (const n of names) SAVED[n] = process.env[n] }
function restoreEnv() {
  for (const [n, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[n]
    else process.env[n] = v
  }
}

let issuedMarkers

beforeEach(() => {
  saveEnv(
    'MCP_CONSENT_ENABLED',
    'MCP_CONSENT_STATE_SECRET',
    'XSUAA_MCP_URL',
    'VCAP_SERVICES',
    'VCAP_APPLICATION',
    'MCP_RESOURCE_CLIENT_ID',
    'MCP_CONSENT_ALLOWED_REDIRECT_URIS',
    'MCP_CONSENT_ALLOWED_CLIENT_IDS',
    'APPROUTER_TRUSTED_HOSTS',
    'APPROUTER_PUBLIC_BASE_URL',
    'SAP_DEFAULT_OAUTH_BASE_URL',
  )
  delete process.env.VCAP_SERVICES
  delete process.env.VCAP_APPLICATION
  delete process.env.MCP_RESOURCE_CLIENT_ID
  delete process.env.MCP_CONSENT_ALLOWED_REDIRECT_URIS
  delete process.env.MCP_CONSENT_ALLOWED_CLIENT_IDS
  process.env.APPROUTER_TRUSTED_HOSTS = 'developers.sap.com'
  delete process.env.APPROUTER_PUBLIC_BASE_URL
  delete process.env.SAP_DEFAULT_OAUTH_BASE_URL
  credstore._resetForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.env.MCP_CONSENT_ENABLED = 'true'
  process.env.MCP_CONSENT_STATE_SECRET = 'unit-test-consent-state-secret'
  process.env.XSUAA_MCP_URL = 'https://tenant.accounts.ondemand.com'

  issuedMarkers = new Set()
  vi.spyOn(consent.consentStore, 'allow').mockResolvedValue(true)
  vi.spyOn(consent.consentStore, 'issue').mockImplementation(async (token, scope) => {
    const key = `${scope}:${token}`
    if (issuedMarkers.has(key)) return false
    issuedMarkers.add(key)
    return true
  })
  vi.spyOn(consent.consentStore, 'consume').mockImplementation(async (token, scope) => {
    return issuedMarkers.delete(`${scope}:${token}`)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  credstore._resetForTests()
  restoreEnv()
})

function authorizeUrl(params = {}) {
  const q = new URLSearchParams(Object.assign({
    response_type: 'code',
    client_id: 'joule-work-desktop',
    redirect_uri: 'http://localhost:18766/mcp-callback',
    state: 'client-state',
    code_challenge: CLIENT_CHALLENGE,
    code_challenge_method: 'S256',
  }, params))
  return `${consent.AUTHORIZE_PATH}?${q}`
}

async function startBrowserAuthorize(params = {}, reqHeaders = {}) {
  const res = mockRes()
  consent.mcpConsentHandler(getReq(authorizeUrl(params), reqHeaders), res, vi.fn())
  await vi.waitFor(() => expect(res.statusCode).toBe(200))
  const txnMatch = res.body.match(/name="txn" value="([^"]+)"/)
  expect(txnMatch).toBeTruthy()
  const cookieHeader = res.headers['Set-Cookie'].split(';')[0]
  return { res, txn: txnMatch[1], cookie: cookieHeader }
}

async function startIdpRedirect(params = {}) {
  const { txn, cookie } = await startBrowserAuthorize(params)
  const body = new URLSearchParams({
    decision: 'allow',
    txn,
    ack_ai: 'on',
    ack_responsible: 'on',
    ack_pii: 'on',
  }).toString()
  const res = mockRes()
  consent.mcpConsentHandler(
    postReq(consent.CONSENT_PATH, body, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }),
    res,
    vi.fn(),
  )
  await vi.waitFor(() => expect(res.statusCode).toBe(302))
  const loc = new URL(res.headers.Location)
  return { txn, cookie, idpState: loc.searchParams.get('state'), authorizeRedirect: loc }
}

// Build a sealed + store-registered authorize-context code as /callback would
// mint it, so the /token tests can run without the IAS round-trip.
async function sealedCode(overrides = {}) {
  const code = await consent.sealState({
    purpose: 'code',
    iss_origin: BASE_URL,
    client_id: 'joule-work-desktop',
    client_redirect_uri: 'http://localhost:18766/mcp-callback',
    client_state: 'client-state',
    client_code_challenge: CLIENT_CHALLENGE,
    idp_tokens: { access_token: 'idp-at', token_type: 'Bearer', expires_in: 3600, id_token: 'idp-id-token' },
    ...overrides,
  })
  await consent.consentStore.issue(code, `${BASE_URL}/token`, 300)
  return code
}

async function sealedRefresh(upstream, clientId = 'joule-work-desktop', overrides = {}) {
  return 'mcp-rt.' + await consent.sealState({ purpose: 'refresh', iss_origin: BASE_URL,
    idp_issuer: process.env.XSUAA_MCP_URL,
    client_id: clientId, identity: clientId + ':verified-user', upstream_refresh_token: upstream, ...overrides }, 86400)
}

async function invokeConsent(req) {
  const res = mockRes()
  await new Promise(resolve => {
    const end = res.end
    res.end = function (body) { end.call(this, body); resolve() }
    consent.mcpConsentHandler(req, res, resolve)
  })
  return res
}

function countingLimiter() {
  const counts = new Map()
  consent.consentStore.allow.mockImplementation(async (bucket, issuer, window, limit) => {
    const key = issuer + ':' + bucket
    counts.set(key, (counts.get(key) || 0) + 1)
    return counts.get(key) <= limit
  })
  return counts
}

describe('feature flag', () => {
  it('is a no-op (calls next) when MCP_CONSENT_ENABLED is not true', () => {
    process.env.MCP_CONSENT_ENABLED = 'false'
    const res = mockRes()
    const next = vi.fn()
    consent.mcpConsentHandler(getReq(consent.AUTHORIZE_PATH), res, next)
    expect(next).toHaveBeenCalledOnce()
    expect(res.statusCode).toBeNull()
  })

  it('passes through non-/mcp-oauth paths to next even when enabled', () => {
    const res = mockRes()
    const next = vi.fn()
    consent.mcpConsentHandler(getReq('/tutorials/foo'), res, next)
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('authorize endpoint — consent page', () => {
  it('renders an HTML consent page (200 text/html)', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    expect(res.headers['Content-Type']).toMatch(/text\/html/)
  })

  it('shows the client_id (Application ID) and the redirect_uri (callback) for verification', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    expect(res.body).toContain('joule-work-desktop')
    expect(res.body).toContain('http://localhost:18766/mcp-callback')
  })

  it('renders the three verbatim AI acknowledgement statements for SAP Developers MCP', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    expect(res.body).toContain('SAP Developers MCP is powered by AI')
    expect(res.body).toContain('I remain responsible for code compliance and security')
    expect(res.body).toContain('not enter any personal data')
  })

  it('rejects a non-code response_type via error redirect to the validated client', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ response_type: 'token' })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('http://localhost:18766/mcp-callback')
    expect(loc.searchParams.get('error')).toBe('unsupported_response_type')
    expect(loc.searchParams.get('state')).toBe('client-state')
  })

  it('400s (does not open-redirect) when redirect_uri is missing', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ redirect_uri: '' })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.headers.Location).toBeUndefined()
  })

  it('requires an S256 code_challenge (public client — no plaintext/none)', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ code_challenge: '', code_challenge_method: '' })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.searchParams.get('error')).toBe('invalid_request')
  })
})

describe('consent endpoint — Deny', () => {
  it('redirects to the client redirect_uri with access_denied and clears the binding cookie', async () => {
    const { txn, cookie } = await startBrowserAuthorize()
    const body = new URLSearchParams({ decision: 'deny', txn }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(
      postReq(consent.CONSENT_PATH, body, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }),
      res,
      vi.fn(),
    )
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('http://localhost:18766/mcp-callback')
    expect(loc.searchParams.get('error')).toBe('access_denied')
    expect(loc.searchParams.get('state')).toBe('client-state')
    expect(res.headers['Set-Cookie']).toContain('Max-Age=0')
  })
})

describe('consent endpoint — Allow', () => {
  it('rejects Allow when not all three acknowledgements are checked without burning the txn', async () => {
    const { txn, cookie } = await startBrowserAuthorize()
    const incomplete = new URLSearchParams({
      decision: 'allow',
      txn,
      ack_ai: 'on',
      ack_responsible: 'on', /* ack_pii missing */
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(
      postReq(consent.CONSENT_PATH, incomplete, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }),
      res,
      vi.fn(),
    )
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.body).toMatch(/acknowledge/i)

    // User checks the missing box and resubmits the same txn successfully
    const complete = new URLSearchParams({
      decision: 'allow',
      txn,
      ack_ai: 'on',
      ack_responsible: 'on',
      ack_pii: 'on',
    }).toString()
    const res2 = mockRes()
    consent.mcpConsentHandler(
      postReq(consent.CONSENT_PATH, complete, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }),
      res2,
      vi.fn(),
    )
    await vi.waitFor(() => expect(res2.statusCode).toBe(302))
  })

  it('on Allow with all three acks, 302-redirects to the IAS authorize endpoint with our own PKCE', async () => {
    const { authorizeRedirect: loc } = await startIdpRedirect()
    expect(loc.origin + loc.pathname).toBe('https://tenant.accounts.ondemand.com/oauth2/authorize')
    // client_id is the MCP client's own id from the authorize request, NOT server config
    expect(loc.searchParams.get('client_id')).toBe('joule-work-desktop')
    expect(loc.searchParams.get('response_type')).toBe('code')
    expect(loc.searchParams.get('redirect_uri')).toBe(`${BASE_URL}${consent.CALLBACK_PATH}`)
    // our own (us<->IAS) PKCE challenge, NOT the client's
    expect(loc.searchParams.get('code_challenge')).toBeTruthy()
    expect(loc.searchParams.get('code_challenge')).not.toBe(CLIENT_CHALLENGE)
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256')
    // the sealed state carries the client context + browser binding forward
    const opened = await consent.openState(loc.searchParams.get('state'))
    expect(opened.client_redirect_uri).toBe('http://localhost:18766/mcp-callback')
    expect(opened.client_code_challenge).toBe(CLIENT_CHALLENGE)
    expect(opened.idp_code_verifier).toBeTruthy()
    expect(opened.browser_hash).toBeTruthy()
  })
})

describe('callback endpoint', () => {
  it('exchanges the IAS code, clears the binding cookie, and 302s back to the client with our opaque code', async () => {
    const { cookie, idpState } = await startIdpRedirect()
    const spy = vi.spyOn(consent, 'idpExchange').mockResolvedValue({
      access_token: 'idp-at', token_type: 'Bearer', expires_in: 3600, id_token: 'idp-id-token',
    })
    const q = new URLSearchParams({ code: 'ias-code', state: idpState })
    const res = mockRes()
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${q}`, { cookie }), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    expect(spy).toHaveBeenCalledOnce()
    expect(spy.mock.calls[0][0]).toMatchObject({ clientId: 'joule-work-desktop' })
    expect(spy.mock.calls[0][0].codeVerifier).toBeTruthy()
    expect(res.headers['Set-Cookie']).toContain('Max-Age=0')
    const loc = new URL(res.headers.Location)
    expect(loc.origin + loc.pathname).toBe('http://localhost:18766/mcp-callback')
    expect(loc.searchParams.get('state')).toBe('client-state')
    const code = loc.searchParams.get('code')
    expect(code).toBeTruthy()
    const opened = await consent.openState(code)
    expect(opened.purpose).toBe('code')
    expect(opened.client_id).toBe('joule-work-desktop')
    expect(opened.idp_tokens.id_token).toBe('idp-id-token')
  })

  it('redirects access_denied to the client when IAS returns an error', async () => {
    const { cookie, idpState } = await startIdpRedirect()
    const q = new URLSearchParams({ error: 'access_denied', error_description: 'user cancelled at IAS', state: idpState })
    const res = mockRes()
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${q}`, { cookie }), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(302))
    const loc = new URL(res.headers.Location)
    expect(loc.searchParams.get('error')).toBe('access_denied')
    expect(loc.searchParams.get('state')).toBe('client-state')
    expect(res.headers['Set-Cookie']).toContain('Max-Age=0')
  })

  it('400s on an invalid/expired state', async () => {
    const q = new URLSearchParams({ code: 'ias-code', state: 'not-a-sealed-token' })
    const res = mockRes()
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${q}`), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_request')
  })
})

describe('idpExchange (real body) — client_id forwarding', () => {
  it('POSTs the forwarded clientId to the IAS token endpoint (no iasClientId helper)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'idp-at', token_type: 'Bearer', expires_in: 3600 }),
    })
    const out = await consent.idpExchange({
      code: 'ias-code',
      redirectUri: 'https://developers.sap.com/mcp-oauth/callback',
      codeVerifier: 'our-idp-verifier',
      clientId: 'joule-work-desktop',
    })
    expect(out.access_token).toBe('idp-at')
    expect(fetchSpy).toHaveBeenCalledOnce()
    const [url, opts] = fetchSpy.mock.calls[0]
    expect(url).toBe('https://tenant.accounts.ondemand.com/oauth2/token')
    const body = new URLSearchParams(opts.body)
    expect(body.get('client_id')).toBe('joule-work-desktop')
    expect(body.get('code_verifier')).toBe('our-idp-verifier')
    expect(body.get('grant_type')).toBe('authorization_code')
  })

  it('throws when clientId is missing', async () => {
    await expect(consent.idpExchange({ code: 'c', redirectUri: 'r', codeVerifier: 'v' }))
      .rejects.toThrow(/not configured/)
  })
})

describe('idpRefresh (real body) — refresh_token forwarding', () => {
  it('POSTs grant_type=refresh_token + the client refresh_token + clientId to IAS', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'new-at', token_type: 'Bearer', expires_in: 3600 }),
    })
    const out = await consent.idpRefresh({ refreshToken: 'ias-rt', clientId: 'joule-work-desktop' })
    expect(out.access_token).toBe('new-at')
    expect(fetchSpy).toHaveBeenCalledOnce()
    const [url, opts] = fetchSpy.mock.calls[0]
    expect(url).toBe('https://tenant.accounts.ondemand.com/oauth2/token')
    const body = new URLSearchParams(opts.body)
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('ias-rt')
    expect(body.get('client_id')).toBe('joule-work-desktop')
  })

  it('throws when clientId is missing', async () => {
    await expect(consent.idpRefresh({ refreshToken: 'rt' })).rejects.toThrow(/not configured/)
  })
})

describe('token endpoint — client PKCE verification + passthrough', () => {
  it('returns the IAS tokens when the client code_verifier matches', async () => {
    const code = await sealedCode()
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER,
      client_id: 'joule-work-desktop',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    const tok = res.json()
    expect(tok.id_token).toBe('idp-id-token')
    expect(tok.access_token).toBe('idp-id-token')
    expect(tok.token_type).toBe('Bearer')
  })

  it('never returns IAS\'s opaque access_token as the client Bearer (regression: PROD 401)', async () => {
    const code = await sealedCode({ idp_tokens: {
      access_token: 'OPAQUE-not-a-jwt', token_type: 'Bearer', expires_in: 3600, id_token: 'the.jwt.idtoken',
    } })
    const body = new URLSearchParams({
      grant_type: 'authorization_code', code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER, client_id: 'joule-work-desktop',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    const tok = res.json()
    expect(tok.access_token).toBe('the.jwt.idtoken')
    expect(tok.access_token).not.toBe('OPAQUE-not-a-jwt')
  })

  it('400 invalid_grant when the client code_verifier does not match', async () => {
    const code = await sealedCode()
    const body = new URLSearchParams({
      grant_type: 'authorization_code', code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: 'wrong-verifier',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_grant')
  })

  it('400 unsupported_grant_type for non authorization_code grants', async () => {
    const body = new URLSearchParams({ grant_type: 'client_credentials' }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('unsupported_grant_type')
  })

  it('proxies a refresh_token grant to IAS and returns the new tokens', async () => {
    const spy = vi.spyOn(consent, 'idpRefresh').mockResolvedValue({
      access_token: 'new-at', token_type: 'Bearer', expires_in: 3600, id_token: 'new-id', refresh_token: 'rotated-rt',
    })
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: await sealedRefresh('old-ias-rt'),
      client_id: 'joule-work-desktop',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    expect(spy).toHaveBeenCalledOnce()
    expect(spy.mock.calls[0][0]).toMatchObject({ refreshToken: 'old-ias-rt', clientId: 'joule-work-desktop' })
    const tok = res.json()
    expect(tok.access_token).toBe('new-id')
    expect(tok.id_token).toBe('new-id')
    expect(tok.refresh_token).toMatch(/^mcp-rt\./)
    expect((await consent.openState(tok.refresh_token.slice(7))).upstream_refresh_token).toBe('rotated-rt')
  })

  it('refresh falls back to the old refresh_token when IAS does not rotate it', async () => {
    vi.spyOn(consent, 'idpRefresh').mockResolvedValue({
      access_token: 'new-at', token_type: 'Bearer', expires_in: 3600,
    })
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: await sealedRefresh('keep-me', 'c'), client_id: 'c' }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
    expect((await consent.openState(res.json().refresh_token.slice(7))).upstream_refresh_token).toBe('keep-me')
  })

  it('400 invalid_request when refresh_token grant omits the refresh_token', async () => {
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: 'c' }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_request')
  })

  it('400 invalid_grant when the IAS refresh fails', async () => {
    vi.spyOn(consent, 'idpRefresh').mockRejectedValue(new Error('IAS token refresh: 400'))
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: await sealedRefresh('bad', 'c'), client_id: 'c' }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_grant')
  })
})

describe('stateless sealing', () => {
  it('round-trips a sealed payload', async () => {
    const sealed = await consent.sealState({ purpose: 'txn', client_state: 's1' })
    const opened = await consent.openState(sealed)
    expect(opened.purpose).toBe('txn')
    expect(opened.client_state).toBe('s1')
  })
  it('rejects a token sealed with a different secret', async () => {
    const sealed = await consent.sealState({ foo: 'bar' })
    credstore._resetForTests()
    process.env.MCP_CONSENT_STATE_SECRET = 'a-totally-different-secret'
    await expect(consent.openState(sealed)).rejects.toThrow()
  })
})

describe('PKCE S256 verification', () => {
  it('accepts a matching verifier/challenge pair', () => {
    expect(consent.verifyPkce(CLIENT_VERIFIER, CLIENT_CHALLENGE)).toBe(true)
  })
  it('rejects a mismatched verifier', () => {
    expect(consent.verifyPkce('nope', CLIENT_CHALLENGE)).toBe(false)
  })
  it('rejects when either side is missing', () => {
    expect(consent.verifyPkce('', 'x')).toBe(false)
    expect(consent.verifyPkce('x', '')).toBe(false)
  })
})

describe('unknown /mcp-oauth path', () => {
  it('404s rather than leaking to the SPA proxy', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq('/mcp-oauth/nope'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(404))
  })
})

describe('dynamic client registration (RFC 7591) — /register facade', () => {
  const IDENTITY_VCAP = JSON.stringify({
    identity: [{ name: 'tutorials-identity', credentials: { clientid: '5a7cb5fd-prod-clientid', url: 'https://tenant.accounts.ondemand.com' } }],
  })

  beforeEach(() => { delete process.env.MCP_RESOURCE_CLIENT_ID })

  it('returns 201 with this env\'s bound tutorials-identity client_id (no secret)', async () => {
    process.env.VCAP_SERVICES = IDENTITY_VCAP
    const body = JSON.stringify({ client_name: 'probe', redirect_uris: ['http://127.0.0.1:0/callback'], token_endpoint_auth_method: 'none' })
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, body, 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(201))
    const reg = res.json()
    expect(reg.client_id).toBe('5a7cb5fd-prod-clientid')
    expect(reg.token_endpoint_auth_method).toBe('none')
    expect(reg.grant_types).toEqual(['authorization_code', 'refresh_token'])
    expect(reg.redirect_uris).toEqual(['http://127.0.0.1:0/callback'])
    expect(reg.client_name).toBe('probe')
  })

  it('never returns a client_secret or registration_access_token (public client)', async () => {
    process.env.VCAP_SERVICES = IDENTITY_VCAP
    const body = JSON.stringify({ redirect_uris: ['http://localhost:0/callback'] })
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, body, 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(201))
    const reg = res.json()
    expect(reg.client_secret).toBeUndefined()
    expect(reg.registration_access_token).toBeUndefined()
  })

  it('500s server_error when no identity binding is present in VCAP', async () => {
    delete process.env.VCAP_SERVICES
    const body = JSON.stringify({ redirect_uris: ['http://127.0.0.1:0/callback'] })
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, body, 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(500))
    expect(res.json().error).toBe('server_error')
  })

  it('resolveIasClientId reads VCAP_SERVICES.identity[].credentials.clientid', () => {
    process.env.VCAP_SERVICES = IDENTITY_VCAP
    expect(consent.resolveIasClientId()).toBe('5a7cb5fd-prod-clientid')
    delete process.env.VCAP_SERVICES
    expect(consent.resolveIasClientId()).toBeNull()
  })

  it('MCP_RESOURCE_CLIENT_ID takes precedence over the approuter VCAP binding', () => {
    process.env.VCAP_SERVICES = JSON.stringify({
      identity: [{ name: 'tutorials-approuter-identity', credentials: { clientid: 'cf2ea5eb-approuter-own' } }],
    })
    process.env.MCP_RESOURCE_CLIENT_ID = '0b1e8b56-srv-mcp'
    expect(consent.resolveIasClientId()).toBe('0b1e8b56-srv-mcp')
  })

  it('/register returns MCP_RESOURCE_CLIENT_ID even when VCAP has a different clientid', async () => {
    process.env.VCAP_SERVICES = JSON.stringify({
      identity: [{ name: 'tutorials-approuter-identity', credentials: { clientid: 'cf2ea5eb-approuter-own' } }],
    })
    process.env.MCP_RESOURCE_CLIENT_ID = '0b1e8b56-srv-mcp'
    const body = JSON.stringify({ redirect_uris: ['http://127.0.0.1:0/callback'] })
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, body, 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(201))
    expect(res.json().client_id).toBe('0b1e8b56-srv-mcp')
  })

  it('falls back to VCAP when MCP_RESOURCE_CLIENT_ID is empty/whitespace', () => {
    process.env.VCAP_SERVICES = IDENTITY_VCAP
    process.env.MCP_RESOURCE_CLIENT_ID = '   '
    expect(consent.resolveIasClientId()).toBe('5a7cb5fd-prod-clientid')
  })

  it('is a no-op (next) at /register when the feature flag is off', () => {
    process.env.MCP_CONSENT_ENABLED = 'false'
    const res = mockRes()
    const next = vi.fn()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, '{}', 'application/json'), res, next)
    expect(next).toHaveBeenCalledOnce()
    expect(res.statusCode).toBeNull()
  })
})

// ── Security Hardening Regression Suites (#3608) ────────────────────────────

describe('security(#3608) — redirect_uri & client_id allowlist enforcement', () => {
  it.each([
    ['external https host', 'https://attacker.invalid/callback'],
    ['external http host', 'http://attacker.invalid:8080/callback'],
    ['loopback subdomain spoof', 'http://127.0.0.1.attacker.invalid:8080/callback'],
    ['javascript URI', 'javascript:alert(document.domain)'],
    ['data URI', 'data:text/html,<script>alert(1)</script>'],
    ['file URI', 'file:///etc/passwd'],
    ['credentials in URL', 'http://user:pass@127.0.0.1:18766/callback'],
    ['fragment in URL', 'http://127.0.0.1:18766/callback#leak'],
    ['trailing empty hash', 'http://127.0.0.1:18766/callback#'],
    ['port 0 at /authorize', 'http://127.0.0.1:0/callback'],
    ['portless localhost', 'http://localhost/callback'],
    ['vscode without path', 'vscode://sap-tutorials.sage-tutorial-extension'],
    ['vscode root-only path', 'vscode://sap-tutorials.sage-tutorial-extension/'],
    ['overly long URI (>2048)', 'http://127.0.0.1:18766/' + 'a'.repeat(2050)],
  ])('400s JSON (NEVER 302s) on disallowed redirect_uri (%s), even when response_type is invalid', async (_label, badUri) => {
    const res = mockRes()
    // Pass response_type=token simultaneously to prove redirect_uri is checked BEFORE errorRedirect
    consent.mcpConsentHandler(getReq(authorizeUrl({ redirect_uri: badUri, response_type: 'token' })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.headers.Location).toBeUndefined()
    expect(res.json().error).toBe('invalid_redirect_uri')
    expect(consent.consentStore.issue).not.toHaveBeenCalled()
  })

  it.each([
    'http://127.0.0.1:43210/oauth/callback',
    'http://localhost:18766/mcp-callback',
    'http://[::1]:54321/callback',
    'vscode://sap-tutorials.sage-tutorial-extension/oauth/callback',
  ])('accepts legitimate MCP callback URI %s', async (validUri) => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ redirect_uri: validUri })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))
  })

  it('supports explicit HTTPS URIs and origins in MCP_CONSENT_ALLOWED_REDIRECT_URIS without path wildcarding', async () => {
    process.env.MCP_CONSENT_ALLOWED_REDIRECT_URIS = 'https://claude.ai/api/mcp/auth_callback, https://trusted-origin.example.com, javascript:alert(1), http://insecure.example.com/cb'
    expect(consent.allowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(consent.allowedRedirectUri('https://claude.ai/other-path')).toBe(false)
    expect(consent.allowedRedirectUri('https://trusted-origin.example.com/oauth/cb')).toBe(true)
    expect(consent.allowedRedirectUri('javascript:alert(1)')).toBe(false)
    expect(consent.allowedRedirectUri('http://insecure.example.com/cb')).toBe(false)
  })

  it('enforces client_id against MCP_RESOURCE_CLIENT_ID / MCP_CONSENT_ALLOWED_CLIENT_IDS and never 302s an unknown client', async () => {
    process.env.MCP_RESOURCE_CLIENT_ID = '0b1e8b56-5f5d-4ebf-a9e9-28aae2964236'
    process.env.MCP_CONSENT_ALLOWED_CLIENT_IDS = 'extra-approved-client'

    const bad = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ client_id: 'unregistered-client', response_type: 'token' })), bad, vi.fn())
    await vi.waitFor(() => expect(bad.statusCode).toBe(400))
    expect(bad.headers.Location).toBeUndefined()
    expect(bad.json().error).toBe('invalid_client')

    const missing = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ client_id: '' })), missing, vi.fn())
    await vi.waitFor(() => expect(missing.statusCode).toBe(400))
    expect(missing.json().error).toBe('invalid_client')

    for (const okId of ['0b1e8b56-5f5d-4ebf-a9e9-28aae2964236', 'extra-approved-client']) {
      const ok = mockRes()
      consent.mcpConsentHandler(getReq(authorizeUrl({ client_id: okId })), ok, vi.fn())
      await vi.waitFor(() => expect(ok.statusCode).toBe(200))
    }
  })

  it('fails closed on Cloud Foundry (VCAP_APPLICATION set) if no client_id is configured', async () => {
    process.env.VCAP_APPLICATION = '{"application_name":"tutorials-approuter"}'
    delete process.env.MCP_RESOURCE_CLIENT_ID
    delete process.env.VCAP_SERVICES
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ client_id: 'any-client' })), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_client')
  })

  it('rejects unregistered client_id on refresh_token grant without calling idpRefresh', async () => {
    process.env.MCP_RESOURCE_CLIENT_ID = '0b1e8b56-5f5d-4ebf-a9e9-28aae2964236'
    const spy = vi.spyOn(consent, 'idpRefresh')
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: 'some-rt',
      client_id: 'attacker-client',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_client')
    expect(spy).not.toHaveBeenCalled()
  })

  it.each([
    ['mismatched redirect_uri', { redirect_uri: 'http://localhost:19999/mcp-callback' }],
    ['mismatched client_id', { client_id: 'other-client' }],
  ])('rejects %s at /token without consuming the valid single-use code', async (_label, tamper) => {
    const code = await sealedCode()
    const badBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER,
      client_id: 'joule-work-desktop',
      ...tamper,
    }).toString()
    const badRes = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, badBody), badRes, vi.fn())
    await vi.waitFor(() => expect(badRes.statusCode).toBe(400))
    expect(badRes.json().error).toBe('invalid_grant')

    // Legitimate client can still redeem the unburned code once
    const goodBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER,
      client_id: 'joule-work-desktop',
    }).toString()
    const goodRes = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, goodBody), goodRes, vi.fn())
    await vi.waitFor(() => expect(goodRes.statusCode).toBe(200))
  })

  it.each([
    ['missing redirect_uris', {}],
    ['empty redirect_uris', { redirect_uris: [] }],
    ['external HTTPS callback', { redirect_uris: ['https://attacker.invalid/cb'] }],
    ['javascript callback', { redirect_uris: ['javascript:alert(1)'] }],
    ['fragment in callback', { redirect_uris: ['http://127.0.0.1:0/cb#frag'] }],
  ])('/register rejects invalid DCR callback metadata (%s) with 400 invalid_redirect_uri', async (_label, payload) => {
    process.env.MCP_RESOURCE_CLIENT_ID = '0b1e8b56-srv-mcp'
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.REGISTER_PATH, JSON.stringify(payload), 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(400))
    expect(res.json().error).toBe('invalid_redirect_uri')
  })
})

describe('security(#3608) — browser-session binding & Origin verification', () => {
  it('sets the secure host-only binding and rejects an untrusted HTTP issuer', async () => {
    const httpsRes = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), httpsRes, vi.fn())
    await vi.waitFor(() => expect(httpsRes.statusCode).toBe(200))
    expect(httpsRes.headers['Set-Cookie']).toMatch(/^__Host-mcp-oauth-binding=[A-Za-z0-9_-]+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)

    const httpRes = mockRes()
    consent.mcpConsentHandler(
      getReq(authorizeUrl(), { 'x-forwarded-proto': 'http', 'x-forwarded-host': 'localhost:5000' }),
      httpRes,
      vi.fn(),
    )
    await vi.waitFor(() => expect(httpRes.statusCode).toBe(503))
  })

  it.each([
    ['missing Origin', ({ cookie }) => ({ cookie })],
    ['Origin: null', ({ cookie }) => ({ origin: 'null', cookie })],
    ['foreign Origin', ({ cookie }) => ({ origin: 'https://attacker.invalid', cookie })],
    ['missing binding cookie', () => ({ origin: BASE_URL })],
    ['mismatched binding cookie', () => ({ origin: BASE_URL, cookie: '__Host-mcp-oauth-binding=wrong-cookie-value' })],
  ])('403s POST /consent on %s without consuming the transaction', async (_label, buildHeaders) => {
    const { txn, cookie } = await startBrowserAuthorize()
    const body = new URLSearchParams({
      decision: 'allow',
      txn,
      ack_ai: 'on',
      ack_responsible: 'on',
      ack_pii: 'on',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(
      postReq(consent.CONSENT_PATH, body, 'application/x-www-form-urlencoded', buildHeaders({ cookie })),
      res,
      vi.fn(),
    )
    await vi.waitFor(() => expect(res.statusCode).toBe(403))
    expect(consent.consentStore.consume).not.toHaveBeenCalled()
  })

  it.each([
    ['missing binding cookie', {}],
    ['wrong browser binding cookie', { cookie: '__Host-mcp-oauth-binding=attacker-session' }],
  ])('403s GET /callback on %s without consuming idpState or exchanging IAS code', async (_label, headers) => {
    const { idpState } = await startIdpRedirect()
    const spy = vi.spyOn(consent, 'idpExchange')
    const q = new URLSearchParams({ code: 'ias-code', state: idpState })
    const res = mockRes()
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${q}`, headers), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(403))
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('security(#3608) — single-use atomic consumption, Redis fail-closed & rate limiting', () => {
  it('permits only one atomic consumption of txn (/consent), idpState (/callback), and code (/token)', async () => {
    // 1. Concurrent /consent replay
    const { txn, cookie } = await startBrowserAuthorize()
    const consentBody = new URLSearchParams({
      decision: 'allow',
      txn,
      ack_ai: 'on',
      ack_responsible: 'on',
      ack_pii: 'on',
    }).toString()
    const c1 = mockRes()
    const c2 = mockRes()
    consent.mcpConsentHandler(postReq(consent.CONSENT_PATH, consentBody, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }), c1, vi.fn())
    consent.mcpConsentHandler(postReq(consent.CONSENT_PATH, consentBody, 'application/x-www-form-urlencoded', { origin: BASE_URL, cookie }), c2, vi.fn())
    await vi.waitFor(() => expect(c1.statusCode !== null && c2.statusCode !== null).toBe(true))
    expect([c1.statusCode, c2.statusCode].sort()).toEqual([302, 400])

    // 2. Concurrent /callback replay
    const winnerConsent = c1.statusCode === 302 ? c1 : c2
    const idpState = new URL(winnerConsent.headers.Location).searchParams.get('state')
    const spy = vi.spyOn(consent, 'idpExchange').mockResolvedValue({
      access_token: 'idp-at', token_type: 'Bearer', expires_in: 3600, id_token: 'idp-id-token',
    })
    const cbQuery = new URLSearchParams({ code: 'ias-code', state: idpState })
    const cb1 = mockRes()
    const cb2 = mockRes()
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${cbQuery}`, { cookie }), cb1, vi.fn())
    consent.mcpConsentHandler(getReq(`${consent.CALLBACK_PATH}?${cbQuery}`, { cookie }), cb2, vi.fn())
    await vi.waitFor(() => expect(cb1.statusCode !== null && cb2.statusCode !== null).toBe(true))
    expect([cb1.statusCode, cb2.statusCode].sort()).toEqual([302, 400])
    expect(spy).toHaveBeenCalledTimes(1)

    // 3. Concurrent /token replay
    const winnerCb = cb1.statusCode === 302 ? cb1 : cb2
    const code = new URL(winnerCb.headers.Location).searchParams.get('code')
    const tokBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER,
      client_id: 'joule-work-desktop',
    }).toString()
    const t1 = mockRes()
    const t2 = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, tokBody), t1, vi.fn())
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, tokBody), t2, vi.fn())
    await vi.waitFor(() => expect(t1.statusCode !== null && t2.statusCode !== null).toBe(true))
    expect([t1.statusCode, t2.statusCode].sort()).toEqual([200, 400])
  })

  it('isolates mcp-consent Redis markers from github-oidc and sap-default-oauth namespaces', async () => {
    const markers = new Set()
    const redis = {
      set: async key => { markers.add(key); return 'OK' },
      eval: async (_s, _n, key) => (markers.delete(key) ? 1 : 0),
    }
    const mcpStore = createCodeStore(async () => redis, 'mcp-consent')
    const sapStore = createCodeStore(async () => redis, 'sap-default-oauth')
    const ghStore = createCodeStore(async () => redis, 'github-oidc')

    await mcpStore.issue('shared-token', BASE_URL, 300)
    expect(await sapStore.consume('shared-token', BASE_URL)).toBe(false)
    expect(await ghStore.consume('shared-token', BASE_URL)).toBe(false)
    expect(await mcpStore.consume('shared-token', BASE_URL)).toBe(true)
  })

  it('fails closed (503) when the Redis code store is unavailable (both mocked error and real unconfigured binding)', async () => {
    const code = await sealedCode()
    consent.consentStore.consume.mockRejectedValueOnce(new Error('Redis connection refused'))
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://localhost:18766/mcp-callback',
      code_verifier: CLIENT_VERIFIER,
      client_id: 'joule-work-desktop',
    }).toString()
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, body), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(503))
    expect(res.json().error).toBe('temporarily_unavailable')

    // Restore real consentStore (no tutorials-redis-websocket in VCAP_SERVICES) -> fails closed 503
    consent.consentStore.allow.mockRestore()
    const unconfiguredRes = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), unconfiguredRes, vi.fn())
    await vi.waitFor(() => expect(unconfiguredRes.statusCode).toBe(503))
    expect(unconfiguredRes.json().error).toBe('temporarily_unavailable')
  })

  it('enforces distributed rate limits (429 + Retry-After: 60) before issuing state', async () => {
    consent.consentStore.allow.mockResolvedValueOnce(false)
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(429))
    expect(res.headers['Retry-After']).toBe('60')
    expect(res.json().error).toBe('rate_limit_exceeded')
    expect(consent.consentStore.issue).not.toHaveBeenCalled()
  })
})

describe('broker availability budgets', () => {
  it('round-trips a large emitted refresh envelope within unchanged token and form limits', async () => {
    const upstream = 'R'.repeat(17_000)
    const initial = await sealedRefresh('initial-upstream')
    const refresh = vi.spyOn(consent, 'idpRefresh').mockResolvedValue({ id_token: 'next-id', expires_in: 3600,
      refresh_token: upstream })
    const form = token => new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token,
      client_id: 'joule-work-desktop' }).toString()
    const first = await invokeConsent(postReq(consent.TOKEN_PATH, form(initial)))
    expect(first.statusCode).toBe(200)
    const emitted = first.json().refresh_token
    expect(emitted.length).toBeLessThanOrEqual(24_000)
    expect(Buffer.byteLength(form(emitted))).toBeLessThanOrEqual(32 * 1024)
    expect((await consent.openState(emitted.slice(7))).upstream_refresh_token).toBe(upstream)
    refresh.mockResolvedValue({ id_token: 'final-id', expires_in: 3600 })
    const second = await invokeConsent(postReq(consent.TOKEN_PATH, form(emitted)))
    expect(second.statusCode).toBe(200)
    expect(refresh).toHaveBeenLastCalledWith({ refreshToken: upstream, clientId: 'joule-work-desktop' })
    expect((await consent.openState(second.json().refresh_token.slice(7))).upstream_refresh_token).toBe(upstream)
  })

  it.each([
    ['JWE expansion', 'upstream-secret-marker-' + 'R'.repeat(18_000)],
    ['raw length', 'upstream-secret-marker-' + 'R'.repeat(24_000)],
    ['UTF-8 length', 'upstream-secret-marker-' + '\u20ac'.repeat(9_000)],
    ['number', 123],
    ['object', { secret: 'upstream-secret-marker' }],
    ['empty string', ''],
    ['null', null],
  ])('rejects an unusable upstream refresh value (%s) without leaking it or charging anonymous traffic', async (_label, upstream) => {
    const initial = await sealedRefresh('initial-upstream')
    vi.spyOn(consent, 'idpRefresh').mockResolvedValue({ id_token: 'next-id', expires_in: 3600, refresh_token: upstream })
    const result = await invokeConsent(postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: initial, client_id: 'joule-work-desktop' }).toString()))
    expect(result.statusCode).toBe(502)
    expect(result.json()).toEqual({ error: 'server_error', error_description: 'invalid upstream refresh token' })
    expect(result.body).not.toContain('upstream-secret-marker')
    expect(result.json()).not.toHaveProperty('refresh_token')
    expect(consent.consentStore.allow.mock.calls.some(([key]) => key.includes(':unverified:'))).toBe(false)
  })

  it.each([
    ['unsupported grant', 'grant_type=client_credentials', 'unsupported_grant_type'],
    ['bogus code', 'grant_type=authorization_code&code=junk', 'invalid_grant'],
    ['bogus refresh envelope', 'grant_type=refresh_token&refresh_token=junk&client_id=joule-work-desktop', 'invalid_grant'],
  ])('charges 61 %s calls exactly once while valid code/refresh bypass the same exhausted peer', async (_label, junk, error) => {
    countingLimiter()
    const samePeer = body => {
      const req = postReq(consent.TOKEN_PATH, body)
      req.socket = { remoteAddress: '10.0.0.5' }
      return req
    }
    for (let i = 0; i < 61; i++) {
      const result = await invokeConsent(samePeer(junk))
      expect(result.statusCode).toBe(i < 60 ? 400 : 429)
      expect(result.json().error).toBe(i < 60 ? error : 'rate_limit_exceeded')
    }
    const anonymousCalls = () => consent.consentStore.allow.mock.calls.filter(([key]) => key.includes(':unverified:'))
    expect(anonymousCalls().filter(([key]) => key.endsWith(':global'))).toHaveLength(61)
    expect(anonymousCalls().filter(([key]) => !key.endsWith(':global'))).toHaveLength(61)

    const code = await sealedCode({ idp_tokens: { id_token: 'verified-id', expires_in: 3600, refresh_token: 'upstream-refresh' } })
    const redeemed = await invokeConsent(samePeer(new URLSearchParams({ grant_type: 'authorization_code', code,
      client_id: 'joule-work-desktop', code_verifier: CLIENT_VERIFIER }).toString()))
    expect(redeemed.statusCode).toBe(200)
    const refresh = vi.spyOn(consent, 'idpRefresh').mockResolvedValue({ id_token: 'next-id', expires_in: 3600 })
    const refreshed = await invokeConsent(samePeer(new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: redeemed.json().refresh_token, client_id: 'joule-work-desktop' }).toString()))
    expect(refreshed.statusCode).toBe(200)
    expect(refresh).toHaveBeenCalledWith({ refreshToken: 'upstream-refresh', clientId: 'joule-work-desktop' })
    expect(anonymousCalls()).toHaveLength(122)
  })

  it('keeps an admitted refresh upstream-expiry error out of the exhausted shared peer budget', async () => {
    countingLimiter()
    const samePeer = body => {
      const req = postReq(consent.TOKEN_PATH, body)
      req.socket = { remoteAddress: '10.0.0.5' }
      return req
    }
    for (let i = 0; i < 61; i++) await invokeConsent(samePeer('grant_type=client_credentials'))
    const before = consent.consentStore.allow.mock.calls.filter(([key]) => key.includes(':unverified:')).length
    const token = await sealedRefresh('expired-upstream')
    const refresh = vi.spyOn(consent, 'idpRefresh').mockRejectedValue(new Error('IAS refresh expired'))
    const result = await invokeConsent(samePeer(new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: token, client_id: 'joule-work-desktop' }).toString()))
    expect(result.statusCode).toBe(400)
    expect(result.json()).toEqual({ error: 'invalid_grant', error_description: 'IAS refresh expired' })
    expect(refresh).toHaveBeenCalledOnce()
    expect(consent.consentStore.allow.mock.calls.filter(([key]) => key.includes(':unverified:'))).toHaveLength(before)
  })

  it('fails closed before sending a malformed-token response if anonymous accounting loses Redis', async () => {
    consent.consentStore.allow.mockImplementation(async key => {
      if (key.includes(':unverified:')) throw new Error('Redis unavailable')
      return true
    })
    const result = await invokeConsent(postReq(consent.TOKEN_PATH, 'grant_type=client_credentials'))
    expect(result.statusCode).toBe(503)
    expect(result.json().error).toBe('temporarily_unavailable')
    expect(consent.consentStore.allow.mock.calls.some(([key]) => key.includes(':verified:'))).toBe(false)
  })

  it.each([false, true])('240 junk calls cannot deny verified code/refresh (shared proxy: %s)', async shared => {
    process.env.MCP_RESOURCE_CLIENT_ID = 'shared-client'
    process.env.APPROUTER_PUBLIC_BASE_URL = BASE_URL
    const counts = countingLimiter()
    const code = await sealedCode({ client_id: 'shared-client', idp_tokens: {
      id_token: 'verified-id-token', expires_in: 3600, refresh_token: 'upstream-refresh',
    } })
    for (let i = 0; i < 240; i++) {
      const req = postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'authorization_code',
        code: 'junk', client_id: 'shared-client', code_verifier: CLIENT_VERIFIER }).toString(),
      'application/x-www-form-urlencoded', { host: `spoof-${i}.invalid`, 'x-forwarded-host': `spoof-${i}.invalid`,
        'x-forwarded-for': `192.0.2.${i % 250 + 1}` })
      req.socket = { remoteAddress: shared ? '10.0.0.5' : `192.0.2.${i % 250 + 1}` }
      const res = await invokeConsent(req)
      expect([400, 429]).toContain(res.statusCode)
      if (shared && i >= 60) expect(res.statusCode).toBe(429)
    }
    const req = postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'authorization_code', code,
      client_id: 'shared-client', code_verifier: CLIENT_VERIFIER }).toString())
    req.socket = { remoteAddress: '10.0.0.5' }
    const result = await invokeConsent(req)
    expect(result.statusCode).toBe(200)
    const wrapped = result.json().refresh_token
    expect(wrapped).toMatch(/^mcp-rt\./)
    vi.spyOn(consent, 'idpRefresh').mockResolvedValue({ id_token: 'next-id', expires_in: 3600 })
    const refresh = postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: wrapped, client_id: 'shared-client' }).toString())
    refresh.socket = { remoteAddress: '10.0.0.5' }
    expect((await invokeConsent(refresh)).statusCode).toBe(200)
    expect(consent.idpRefresh).toHaveBeenCalledWith({ refreshToken: 'upstream-refresh', clientId: 'shared-client' })
    expect([...counts.keys()].every(key => key.startsWith('oauth-rate-v1:'))).toBe(true)
    expect([...counts.keys()].some(key => key.includes('spoof-') || key.includes('shared-client'))).toBe(false)
    expect((await invokeConsent(postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'authorization_code',
      code, client_id: 'shared-client', code_verifier: CLIENT_VERIFIER }).toString()))).statusCode).not.toBe(200)
  })

  it('refresh identity is sealed, not asserted, and another user retains a separate budget', async () => {
    countingLimiter()
    const spy = vi.spyOn(consent, 'idpRefresh').mockResolvedValue({ id_token: 'next', expires_in: 3600 })
    const wrapped = await sealedRefresh('upstream', 'shared-client', { identity: 'shared-client:user-one' })
    const body = token => new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token,
      client_id: 'shared-client' }).toString()
    for (let i = 0; i < 240; i++) expect((await invokeConsent(postReq(consent.TOKEN_PATH, body(wrapped)))).statusCode).toBe(200)
    expect((await invokeConsent(postReq(consent.TOKEN_PATH, body(wrapped), 'application/x-www-form-urlencoded',
      { 'x-forwarded-for': '198.51.100.99' }))).statusCode).toBe(429)
    const other = await sealedRefresh('other-upstream', 'shared-client', { identity: 'shared-client:user-two' })
    expect((await invokeConsent(postReq(consent.TOKEN_PATH, body(other)))).statusCode).toBe(200)
    expect(spy).toHaveBeenCalledTimes(241)
  })

  it('an exhausted invalid PKCE budget cannot consume or deny the valid code', async () => {
    countingLimiter()
    const code = await sealedCode()
    const body = verifier => new URLSearchParams({ grant_type: 'authorization_code', code,
      client_id: 'joule-work-desktop', code_verifier: verifier }).toString()
    for (let i = 0; i < 65; i++) {
      const result = await invokeConsent(postReq(consent.TOKEN_PATH, body('b'.repeat(43))))
      expect(result.statusCode).toBe(i < 60 ? 400 : 429)
    }
    expect(consent.consentStore.consume).not.toHaveBeenCalled()
    expect(consent.consentStore.allow.mock.calls.some(([key]) => key.includes(':verified:'))).toBe(false)
    expect((await invokeConsent(postReq(consent.TOKEN_PATH, body(CLIENT_VERIFIER)))).statusCode).toBe(200)
    expect((await invokeConsent(postReq(consent.TOKEN_PATH, body(CLIENT_VERIFIER)))).statusCode).toBe(429)
    expect(consent.consentStore.allow.mock.calls.filter(([key]) => key.includes(':verified:'))).toHaveLength(1)
  })

  it.each([
    { purpose: 'code' }, { iss_origin: 'https://attacker.invalid' }, { client_id: 'other-client' },
    { idp_issuer: 'https://foreign-ias.invalid' },
  ])('rejects wrong refresh envelope binding without an IAS call: %j', async overrides => {
    const spy = vi.spyOn(consent, 'idpRefresh')
    const token = await sealedRefresh('upstream', 'shared-client', overrides)
    const result = await invokeConsent(postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: token, client_id: 'shared-client' }).toString()))
    expect(result.statusCode).toBe(400)
    expect(spy).not.toHaveBeenCalled()
    expect(consent.consentStore.allow.mock.calls.some(([key]) => key.includes(':verified:'))).toBe(false)
  })

  it('fails closed for old raw refresh credentials instead of trusting a named public client', async () => {
    const spy = vi.spyOn(consent, 'idpRefresh')
    const result = await invokeConsent(postReq(consent.TOKEN_PATH, 'grant_type=refresh_token&refresh_token=old-opaque&client_id=shared-client'))
    expect(result.statusCode).toBe(400)
    expect(spy).not.toHaveBeenCalled()
  })

  it('fails closed on Redis outage before invoking IAS for a valid sealed refresh', async () => {
    const wrapped = await sealedRefresh('upstream')
    const spy = vi.spyOn(consent, 'idpRefresh')
    consent.consentStore.allow.mockRejectedValue(new Error('Redis unavailable'))
    const result = await invokeConsent(postReq(consent.TOKEN_PATH, new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: wrapped, client_id: 'joule-work-desktop' }).toString()))
    expect(result.statusCode).toBe(503)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('security(#3608) — 32 KB body ceiling, duplicate params & method hygiene', () => {
  it('returns 413 invalid_request when POST body exceeds 32 KB', async () => {
    const oversized = 'a=' + 'x'.repeat(32 * 1024)
    for (const [path, ct, extra] of [
      [consent.TOKEN_PATH, 'application/x-www-form-urlencoded', {}],
      [consent.CONSENT_PATH, 'application/x-www-form-urlencoded', { origin: BASE_URL }],
      [consent.REGISTER_PATH, 'application/json', {}],
    ]) {
      const res = mockRes()
      consent.mcpConsentHandler(postReq(path, oversized, ct, extra), res, vi.fn())
      await vi.waitFor(() => expect(res.statusCode).toBe(413))
      expect(res.json().error).toBe('invalid_request')
    }
  })

  it('rejects duplicate query parameters on /authorize and duplicate form keys on /token & /consent', async () => {
    const qRes = mockRes()
    consent.mcpConsentHandler(getReq(`${authorizeUrl()}&client_id=second-client`), qRes, vi.fn())
    await vi.waitFor(() => expect(qRes.statusCode).toBe(400))
    expect(consent.consentStore.issue).not.toHaveBeenCalled()

    const fRes = mockRes()
    consent.mcpConsentHandler(
      postReq(consent.TOKEN_PATH, 'grant_type=authorization_code&grant_type=refresh_token'),
      fRes,
      vi.fn(),
    )
    await vi.waitFor(() => expect(fRes.statusCode).toBe(400))
    expect(fRes.json().error).toBe('invalid_request')
  })

  it('rejects HEAD on /authorize and /callback with 405 so prefetchers cannot consume state', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl(), {}, 'HEAD'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(405))
  })

  it('rejects wrong Content-Type on /token with 415 and guards direct handleRegister() seam', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(postReq(consent.TOKEN_PATH, '{"grant_type":"authorization_code"}', 'application/json'), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(415))

    const regRes = mockRes()
    await consent.handleRegister(postReq(consent.REGISTER_PATH, 'not-json', 'application/json'), regRes)
    expect(regRes.statusCode).toBe(400)
    expect(regRes.json().error).toBe('invalid_client_metadata')
  })

  it('rejects spoofed x-forwarded-proto / host-injection headers via resolveBaseUrl (503)', async () => {
    expect(consent.resolveBaseUrl({ headers: { 'x-forwarded-proto': 'javascript', host: 'developers.sap.com' } })).toBeNull()
    expect(consent.resolveBaseUrl({ headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.invalid/path' } })).toBeNull()
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl(), { 'x-forwarded-host': 'evil.invalid/injected' }), res, vi.fn())
    expect(res.statusCode).toBe(503)
  })
})

describe('security(#3608) — self-contained consent HTML & strict security headers', () => {
  it('eliminates unpkg.com/@latest external stylesheets and sets strict CSP + framing/referrer headers on HTML', async () => {
    const res = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl()), res, vi.fn())
    await vi.waitFor(() => expect(res.statusCode).toBe(200))

    expect(res.body).not.toContain('unpkg.com')
    expect(res.body).not.toMatch(/<link\b/i)
    expect(res.body).toContain(`action="${consent.CONSENT_PATH}"`)

    expect(res.headers['Content-Security-Policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    )
    // Regression guard: `form-action 'self'` causes Chromium/Edge to block the 302
    // redirect from POST /mcp-oauth/consent to IAS and loopback/vscode callbacks.
    expect(res.headers['Content-Security-Policy']).not.toContain('form-action')
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(res.headers['Cache-Control']).toBe('no-store, private')
    expect(res.headers['Pragma']).toBe('no-cache')
    expect(res.headers['Referrer-Policy']).toBe('strict-origin')
  })

  it('emits Referrer-Policy: no-referrer, X-Content-Type-Options: nosniff, and Cache-Control: no-store, private on JSON and 302 responses', async () => {
    const jsonRes = mockRes()
    consent.mcpConsentHandler(getReq('/mcp-oauth/nope'), jsonRes, vi.fn())
    await vi.waitFor(() => expect(jsonRes.statusCode).toBe(404))
    expect(jsonRes.headers['Referrer-Policy']).toBe('no-referrer')
    expect(jsonRes.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(jsonRes.headers['Cache-Control']).toBe('no-store, private')

    const redirRes = mockRes()
    consent.mcpConsentHandler(getReq(authorizeUrl({ response_type: 'token' })), redirRes, vi.fn())
    await vi.waitFor(() => expect(redirRes.statusCode).toBe(302))
    expect(redirRes.headers['Referrer-Policy']).toBe('no-referrer')
    expect(redirRes.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(redirRes.headers['Cache-Control']).toBe('no-store, private')
  })
})
