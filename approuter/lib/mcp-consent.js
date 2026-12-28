// approuter/lib/mcp-consent.js
//
// A self-hosted OAuth 2.1 authorization-server PROXY that renders the
// "Application Access Request" consent screen before brokering the real IAS
// public-PKCE authorize-code flow. This is the only way to show the per-request,
// multi-checkbox AI-acknowledgement consent that other SAP MCP servers (e.g.
// Knowledge@SAP via Joule Work Desktop) present — IAS's native Terms-of-Use is a
// single registration-time document, not a per-authorization gate (see the
// design spec: docs/superpowers/specs/2026-10-06-mcp-consent-screen-design.md).
//
// We are TWO OAuth roles at once:
//   * To the MCP client (mcp-remote) we ARE the authorization server. Discovery
//     (well-known-oauth.js, flipped when MCP_CONSENT_ENABLED) points its
//     authorization_endpoint/token_endpoint here.
//   * To IAS we are a public PKCE client. We run our OWN PKCE on the us<->IAS leg.
//
// Two INDEPENDENT PKCE legs — never cross them:
//   client_code_challenge  — the client's challenge; we verify it at /token.
//   idp_code_verifier      — our verifier for the IAS leg; sent to IAS /token.
//
// Flow (one browser login):
//   mcp-remote → GET  /mcp-oauth/authorize  (validate client req → bind browser → render consent)
//   [Allow]    → POST /mcp-oauth/consent     (verify Origin + cookie + consume txn → 302 IAS /oauth2/authorize)
//   IAS        → GET  /mcp-oauth/callback     (verify cookie + consume state → exchange IAS code → 302 client)
//   mcp-remote → POST /mcp-oauth/token        (verify client PKCE + consume code → return IAS tokens)
//   [Deny]     → 302 validated client redirect_uri?error=access_denied
//
// Statelessness + single-use: the approuter runs multiple instances, so context is
// sealed into an encrypted+authenticated short-TTL JWT (A256GCM via MCP_CONSENT_
// STATE_SECRET) AND registered/consumed atomically in Redis via
// github-oidc-code-store ('mcp-consent' namespace) to prevent replay across replicas.
//
// Feature flag: MCP_CONSENT_ENABLED (read at CALL time, not module load, so it
// tracks runtime config and is unit-testable). Off ⇒ immediate next(), discovery
// keeps pointing straight at the IdP (zero behavior change).
//
// CJS to match approuter/. `jose` is already an approuter dep.

'use strict'

const crypto = require('node:crypto')
const { EncryptJWT, jwtDecrypt } = require('jose')
const { resolveSecret } = require('./credstore-secret')
const { createCodeStore } = require('./github-oidc-code-store')
const { resolveTrustedBaseUrl } = require('./trusted-base-url')
const { allowOAuth } = require('./oauth-rate-limit')

const BASE = '/mcp-oauth'
const AUTHORIZE_PATH = `${BASE}/authorize`
const CONSENT_PATH = `${BASE}/consent`
const CALLBACK_PATH = `${BASE}/callback`
const TOKEN_PATH = `${BASE}/token`
const REGISTER_PATH = `${BASE}/register`

// The service name shown in the consent copy. Substituted into the SAME verbatim
// text the other SAP MCP tools use (Tom, 2026-10-06).
const SERVICE_NAME = 'SAP Developers MCP'

const STATE_SECRET_ALIAS = 'MCP_CONSENT_STATE_SECRET'
const BINDING_COOKIE_HTTPS = '__Host-mcp-oauth-binding'
const BINDING_COOKIE_HTTP = 'mcp-oauth-binding'
// Omit `form-action`: under CSP Level 3 §6.2.1.3, Chromium/WebKit apply `form-action`
// to every HTTP 302 redirect hop after form submission — blocking POST /mcp-oauth/consent's
// 302 to IAS (`https://<tenant>.accounts.ondemand.com`), federated IdPs, and loopback/vscode
// client callbacks (`http://127.0.0.1:<port>/callback`). `default-src 'none'` + `base-uri 'none'`
// with server-escaped static HTML already prevents any script or base-tag tampering.
const CONSENT_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
const TXN_TTL_S = 600 // 10 min: a human reads the consent page before deciding
const CODE_TTL_S = 300 // 5 min: authorize→token window
const MAX_BODY_BYTES = 32 * 1024 // 32 KB request body ceiling
const MAX_URI_LEN = 2048
const MAX_TOKEN_LEN = 24_000
const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const LOOPBACK_PORT_RE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:[/?]|$)/i

const consentStore = createCodeStore(undefined, 'mcp-consent')

class HttpError extends Error {
  constructor(statusCode, error, description) {
    super(description || error)
    this.statusCode = statusCode
    this.oauthError = error
    this.oauthDescription = description
  }
}

// Read at call time so runtime config / tests take effect without reload.
function isEnabled() {
  return String(process.env.MCP_CONSENT_ENABLED || '').toLowerCase() === 'true'
}

function iasIssuer() {
  const v = process.env.XSUAA_MCP_URL
  return v ? v.replace(/\/+$/, '') : null
}

// Resolve the IAS public PKCE client_id that tutorials-srv-mcp validates token
// `aud` against. This MUST be srv-mcp's clientid, not the approuter's own.
//
// Source of truth, in order:
//   1. MCP_RESOURCE_CLIENT_ID — explicit, set per-env in the mtaext to srv-mcp's
//      clientid (DEV 0b1e8b56…, PROD 5a7cb5fd…). Deterministic; no shared-binding
//      assumption.
//   2. VCAP_SERVICES.identity[].credentials.clientid — fallback only (correct ONLY
//      if the approuter happens to bind the same instance as srv-mcp).
// Returns null when neither is available.
function resolveIasClientId() {
  const explicit = (process.env.MCP_RESOURCE_CLIENT_ID || '').trim()
  if (explicit) return explicit
  let services
  try { services = JSON.parse(process.env.VCAP_SERVICES || '{}') } catch { return null }
  const arr = Array.isArray(services.identity) ? services.identity : []
  const binding = arr.find(b => b && b.credentials && b.credentials.clientid) || arr[0]
  return (binding && binding.credentials && binding.credentials.clientid) || null
}

function configuredClientIds() {
  const ids = new Set()
  const primary = resolveIasClientId()
  if (primary) ids.add(primary)
  const rawExtra = process.env.MCP_CONSENT_ALLOWED_CLIENT_IDS || ''
  for (const part of rawExtra.split(',')) {
    const trimmed = part.trim()
    if (trimmed) ids.add(trimmed)
  }
  return ids
}

// Validate client_id against the environment's IAS public client_id (plus any
// explicit MCP_CONSENT_ALLOWED_CLIENT_IDS). On Cloud Foundry (VCAP_APPLICATION
// set), MCP_RESOURCE_CLIENT_ID is always configured and missing config fails
// closed. In unconfigured local unit tests (no VCAP_APPLICATION, no configured
// client IDs), accept syntactically valid client IDs.
function allowedClientId(clientId) {
  if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) return false
  const allowed = configuredClientIds()
  if (allowed.size > 0) return allowed.has(clientId)
  if (process.env.VCAP_APPLICATION) return false
  return true
}

function configuredRedirectEntries() {
  const raw = process.env.MCP_CONSENT_ALLOWED_REDIRECT_URIS || ''
  const entries = []
  for (const item of raw.split(',')) {
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_URI_LEN || trimmed.includes('#')) continue
    let parsed
    try { parsed = new URL(trimmed) } catch { continue }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) continue
    entries.push({ raw: trimmed, parsed, originOnly: trimmed === parsed.origin })
  }
  return entries
}

// Strict callback URI policy (mirrors sap-default-oauth.js + RFC 8252 §7.3):
//   * Loopback HTTP with explicit port 1..65535 (or 0..65535 for DCR templates at /register)
//   * vscode://<extension-id>/<callback-path>
//   * Explicit HTTPS URIs / origins listed in MCP_CONSENT_ALLOWED_REDIRECT_URIS
// Rejects credentials, fragments, >2048 chars, javascript:/data:, and arbitrary external hosts.
function allowedRedirectUri(uri, { allowPortZero = false } = {}) {
  if (typeof uri !== 'string' || !uri || uri.length > MAX_URI_LEN || uri.includes('#')) return false
  let parsed
  try { parsed = new URL(uri) } catch { return false }
  if (parsed.username || parsed.password || parsed.hash) return false

  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    if (!parsed.pathname.startsWith('/')) return false
    const m = LOOPBACK_PORT_RE.exec(uri)
    if (!m) return false
    const port = Number(m[1])
    if (!Number.isInteger(port) || m[1] !== String(port)) return false
    return allowPortZero ? (port >= 0 && port <= 65535) : (port >= 1 && port <= 65535)
  }

  if (parsed.protocol === 'vscode:') {
    return Boolean(parsed.hostname) &&
      /^[A-Za-z0-9._-]+$/.test(parsed.hostname) &&
      parsed.pathname.startsWith('/') &&
      parsed.pathname.length > 1
  }

  if (parsed.protocol === 'https:') {
    return configuredRedirectEntries().some(entry =>
      entry.originOnly ? parsed.origin === entry.parsed.origin : uri === entry.raw
    )
  }

  return false
}

// Resolve only explicitly trusted public origins; never mint OAuth state from
// an arbitrary Host/X-Forwarded-Host (including unpinned local preview mode).
function resolveBaseUrl(req) {
  const result = resolveTrustedBaseUrl(req)
  // OAuth issuers must be configured, even outside CF. Local fixtures explicitly
  // allow their hosts rather than enabling the helper's unpinned preview mode.
  return result.trusted ? result.baseUrl : null
}

async function rate(req, tier, identity) {
  let allowed
  try { allowed = await allowOAuth(module.exports.consentStore, req, new URL(req.url, 'https://unused.invalid').pathname, tier, identity) }
  catch { throw new HttpError(503, 'temporarily_unavailable', 'rate limiter unavailable') }
  if (!allowed) throw new HttpError(429, 'rate_limit_exceeded')
}

function tokenIdentity(ctx) {
  // Tokens came from IAS over the authenticated upstream channel and are now
  // inside our verified envelope. Prefer the subject, never a request assertion.
  try {
    const claims = JSON.parse(Buffer.from(ctx.idp_tokens.id_token.split('.')[1], 'base64url').toString())
    if (typeof claims.sub === 'string' && claims.sub.length <= 255 && claims.sub) return iasIssuer() + ':' + ctx.client_id + ':' + claims.sub
  } catch {}
  return iasIssuer() + ':' + ctx.client_id + ':' + sha256Base64url(ctx.idp_tokens.id_token || ctx.jti)
}

async function brokerTokenResponse(t, ctx, baseUrl) {
  const response = tokenResponse(t)
  if (t.refresh_token !== undefined) {
    if (typeof t.refresh_token !== 'string' || !t.refresh_token ||
        Buffer.byteLength(t.refresh_token, 'utf8') > MAX_TOKEN_LEN) {
      throw new HttpError(502, 'server_error', 'invalid upstream refresh token')
    }
    const refreshToken = 'mcp-rt.' + await sealState({
      purpose: 'refresh', iss_origin: baseUrl, idp_issuer: iasIssuer(), client_id: ctx.client_id,
      identity: ctx.identity || tokenIdentity(ctx), upstream_refresh_token: t.refresh_token,
    }, 30 * 24 * 60 * 60)
    const refreshForm = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: ctx.client_id })
    // JSON escaping and JWE/base64 expansion can exceed the inbound limits even
    // when the raw upstream credential fits. Never emit an unredeemable token.
    if (refreshToken.length > MAX_TOKEN_LEN || Buffer.byteLength(refreshForm.toString(), 'utf8') > MAX_BODY_BYTES) {
      throw new HttpError(502, 'server_error', 'invalid upstream refresh token')
    }
    response.refresh_token = refreshToken
  }
  return response
}

function commonSecurityHeaders(referrerPolicy) {
  return {
    'Cache-Control': 'no-store, private',
    'Pragma': 'no-cache',
    'Referrer-Policy': referrerPolicy,
    'X-Content-Type-Options': 'nosniff',
  }
}

function sendJson(res, status, body, extraHeaders) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...commonSecurityHeaders('no-referrer'),
    ...extraHeaders,
  })
  res.end(JSON.stringify(body))
}

function sendHtml(res, status, html, extraHeaders) {
  // Chromium sends Origin: null on form POSTs under no-referrer. Keep an
  // origin-only referrer on HTML pages so exact-Origin consent validation works
  // without disclosing the authorization URL path or query.
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    ...commonSecurityHeaders('strict-origin'),
    'Content-Security-Policy': CONSENT_CSP,
    ...extraHeaders,
  })
  res.end(html)
}

function redirect(res, location, extraHeaders) {
  res.writeHead(302, {
    Location: location,
    ...commonSecurityHeaders('no-referrer'),
    ...extraHeaders,
  })
  res.end()
}

function withQuery(url, params) {
  const u = new URL(url)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
  }
  return u.toString()
}

// OAuth 2.0 §4.1.2.1 error redirect back to the client — NEVER redirects unless
// redirectUri passes allowedRedirectUri() (defense-in-depth against open redirect).
function errorRedirect(res, redirectUri, state, error, description, extraHeaders) {
  if (!redirectUri || !allowedRedirectUri(redirectUri)) {
    return sendJson(res, 400, { error, ...(description ? { error_description: description } : {}) }, extraHeaders)
  }
  return redirect(res, withQuery(redirectUri, { error, error_description: description, state }), extraHeaders)
}

// ── browser-session binding ──────────────────────────────────────────────────
function sha256Base64url(value) {
  return crypto.createHash('sha256').update(value).digest('base64url')
}

function bindingCookieName(baseUrl) {
  return baseUrl.startsWith('https://') ? BINDING_COOKIE_HTTPS : BINDING_COOKIE_HTTP
}

function buildBindingSetCookie(baseUrl, value, maxAgeS) {
  const name = bindingCookieName(baseUrl)
  const secure = baseUrl.startsWith('https://') ? '; Secure' : ''
  return `${name}=${value}; Path=/; Max-Age=${maxAgeS}; HttpOnly${secure}; SameSite=Lax`
}

function clearBindingHeader(baseUrl) {
  return { 'Set-Cookie': buildBindingSetCookie(baseUrl, '', 0) }
}

function browserMatches(req, baseUrl, ctx) {
  if (!ctx || typeof ctx.browser_hash !== 'string' || !ctx.browser_hash) return false
  const name = bindingCookieName(baseUrl)
  const raw = req.headers.cookie || ''
  const entry = raw.split(';').map(s => s.trim()).find(s => s.startsWith(`${name}=`))
  if (!entry) return false
  const value = entry.slice(name.length + 1)
  if (!value || value.length > 256) return false
  const actual = Buffer.from(sha256Base64url(value))
  const expected = Buffer.from(ctx.browser_hash)
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

// ── stateless txn/state/code sealing ─────────────────────────────────────────
async function stateKey() {
  const secret = await resolveSecret(STATE_SECRET_ALIAS, { logTag: '[mcp-consent]' })
  if (!secret) throw new Error(`${STATE_SECRET_ALIAS} not configured`)
  return crypto.createHash('sha256').update(secret).digest()
}

async function sealState(payload, ttlS = CODE_TTL_S) {
  const key = await stateKey()
  return await new EncryptJWT(payload)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt()
    .setExpirationTime(`${ttlS}s`)
    .setJti(crypto.randomBytes(16).toString('base64url'))
    .encrypt(key)
}

async function openState(token) {
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LEN ||
      !/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('invalid state token')
  }
  const key = await stateKey()
  const { payload } = await jwtDecrypt(token, key, {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  return payload
}

// RFC 7636 S256 verification: base64url(sha256(verifier)) === challenge.
function verifyPkce(verifier, challenge) {
  if (typeof verifier !== 'string' || !PKCE_VERIFIER_RE.test(verifier) ||
      typeof challenge !== 'string' || !PKCE_CHALLENGE_RE.test(challenge)) {
    return false
  }
  const hash = sha256Base64url(verifier)
  const a = Buffer.from(hash)
  const b = Buffer.from(challenge)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

// Generate an RFC 7636 verifier + its S256 challenge for the us<->IAS leg.
function newPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = sha256Base64url(verifier)
  return { verifier, challenge }
}

// Minimal HTML escaping for values echoed into the consent page.
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// ── IAS leg (stubbed in unit tests via the exported boundary) ────────────────
async function idpExchange({ code, redirectUri, codeVerifier, clientId }) {
  const issuer = iasIssuer()
  if (!issuer || !clientId) throw new Error('IAS issuer/client not configured')
  const res = await fetch(`${issuer}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`IAS token exchange: ${res.status}`)
  return await res.json()
}

async function idpRefresh({ refreshToken, clientId }) {
  const issuer = iasIssuer()
  if (!issuer || !clientId) throw new Error('IAS issuer/client not configured')
  const res = await fetch(`${issuer}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`IAS token refresh: ${res.status}`)
  return await res.json()
}

// ── consent page ─────────────────────────────────────────────────────────────
// The three acknowledgement statements are BYTE-IDENTICAL to the other SAP MCP
// tools' screen, substituting only the service name. Self-contained inline CSS
// (no external CDN stylesheets) under strict CSP (`default-src 'none'`).
function consentPage({ clientId, redirectUri, txn }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Application Access Request</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "72", "72full", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
         background: #f5f6f7; color: #1d2d3e; margin: 0; padding: 2rem; }
  .card { max-width: 640px; margin: 0 auto; background: #fff; border-radius: 1rem;
          box-shadow: 0 0.25rem 1rem rgba(0,0,0,.08); padding: 2rem 2.5rem; }
  .shield { text-align: center; font-size: 3rem; color: #256f3a; }
  h1 { text-align: center; font-size: 1.5rem; margin: .25rem 0 1rem; }
  .lead { line-height: 1.5; }
  .panel { background: #eef1f7; border-radius: .5rem; padding: 1rem 1.25rem; margin: 1.25rem 0; }
  .panel .row { display: flex; justify-content: space-between; gap: 1rem; margin: .35rem 0; align-items: center; }
  .panel code { background: #fff; border: 1px solid #d9dde3; border-radius: .35rem;
                padding: .25rem .5rem; font-size: .85rem; word-break: break-all; }
  .acks { border-left: 4px solid #e9730c; background: #fff8f2; border-radius: .35rem;
          padding: 1rem 1.25rem; margin: 1.25rem 0; }
  .acks label { display: flex; gap: .6rem; align-items: flex-start; margin: .6rem 0; line-height: 1.4; }
  .actions { display: flex; gap: 1rem; margin-top: 1.5rem; }
  button { flex: 1; padding: .85rem 1rem; border-radius: 2rem; border: 0; font-size: 1rem;
           cursor: pointer; font-weight: 600; font-family: inherit; }
  .allow { background: #8bc1a0; color: #0a3d1e; }
  .deny { background: #223047; color: #fff; }
</style>
</head>
<body>
<form class="card" method="POST" action="${CONSENT_PATH}">
  <div class="shield">&#128737;&#65039;</div>
  <h1>Application Access Request</h1>
  <p class="lead"><strong>${esc(clientId)}</strong> is requesting access to
     <strong>${esc(SERVICE_NAME)}</strong>. Please ensure you recognise the callback
     address below.</p>
  <div class="panel">
    <div class="row"><span>Application ID:</span><code>${esc(clientId)}</code></div>
    <div class="row"><span>Credentials will be sent to:</span><code>${esc(redirectUri)}</code></div>
  </div>
  <div class="acks">
    <label><input type="checkbox" name="ack_ai" required>
      I acknowledge that ${esc(SERVICE_NAME)} is powered by AI.</label>
    <label><input type="checkbox" name="ack_responsible" required>
      I acknowledge that I remain responsible for code compliance and security,
      must verify all results, continue using mandatory tools and processes.</label>
    <label><input type="checkbox" name="ack_pii" required>
      I acknowledge to not enter any personal data.</label>
  </div>
  <input type="hidden" name="txn" value="${esc(txn)}">
  <div class="actions">
    <button class="allow" type="submit" name="decision" value="allow">&#10753; Allow Access</button>
    <button class="deny" type="submit" name="decision" value="deny">&#10060; Deny</button>
  </div>
</form>
</body>
</html>`
}

// ── request body + query parsing ─────────────────────────────────────────────
function assertUniqueSearchParams(searchParams) {
  for (const key of new Set(searchParams.keys())) {
    if (searchParams.getAll(key).length !== 1) {
      throw new HttpError(400, 'invalid_request', 'duplicate parameter')
    }
  }
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8')
    size += buf.length
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'invalid_request', 'request body too large')
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

function contentTypeOf(req) {
  return (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
}

async function readFormBody(req) {
  if (contentTypeOf(req) !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'invalid_request', 'application/x-www-form-urlencoded required')
  }
  const rawBody = await readBody(req)
  const search = new URLSearchParams(rawBody)
  assertUniqueSearchParams(search)
  return Object.fromEntries(search)
}

async function readJsonBody(req) {
  if (contentTypeOf(req) !== 'application/json') {
    throw new HttpError(415, 'invalid_request', 'application/json required')
  }
  const rawBody = await readBody(req)
  if (!rawBody.trim()) return {}
  let parsed
  try { parsed = JSON.parse(rawBody) } catch {
    throw new HttpError(400, 'invalid_client_metadata', 'invalid JSON body')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_client_metadata', 'JSON object required')
  }
  return parsed
}

async function issueMarker(token, scopeUrl, ttlS) {
  let ok
  try {
    ok = await module.exports.consentStore.issue(token, scopeUrl, ttlS)
  } catch {
    throw new HttpError(503, 'temporarily_unavailable', 'consent state store unavailable')
  }
  if (!ok) {
    throw new HttpError(503, 'temporarily_unavailable', 'consent state registration failed')
  }
}

async function consumeMarker(token, scopeUrl) {
  try {
    return await module.exports.consentStore.consume(token, scopeUrl)
  } catch {
    throw new HttpError(503, 'temporarily_unavailable', 'consent state store unavailable')
  }
}

function contextValidForOrigin(ctx, baseUrl) {
  if (!ctx || typeof ctx !== 'object') return false
  if (ctx.iss_origin && ctx.iss_origin !== new URL(baseUrl).origin) return false
  if (!allowedClientId(ctx.client_id) || !allowedRedirectUri(ctx.client_redirect_uri)) return false
  return true
}

// ── endpoint handlers ────────────────────────────────────────────────────────
async function handleAuthorize(req, res, baseUrl, url) {
  await rate(req, 'unverified')
  const q = url.searchParams
  const redirectUri = q.get('redirect_uri')
  const state = q.get('state')
  const clientId = q.get('client_id')

  // OAuth 2.1 §4.1.2.1: validate client_id and redirect_uri FIRST — NEVER 302
  // to an unvalidated or missing redirect_uri.
  if (!redirectUri || !allowedRedirectUri(redirectUri)) {
    return sendJson(res, 400, { error: 'invalid_redirect_uri', error_description: 'missing or disallowed redirect_uri' })
  }
  if (!clientId || !allowedClientId(clientId)) {
    return sendJson(res, 400, { error: 'invalid_client', error_description: 'missing or unregistered client_id' })
  }
  if ((state || '').length > 1024) {
    return errorRedirect(res, redirectUri, undefined, 'invalid_request', 'state too long')
  }
  if (q.get('response_type') !== 'code') {
    return errorRedirect(res, redirectUri, state, 'unsupported_response_type', 'only code is supported')
  }
  const challenge = q.get('code_challenge')
  if (!challenge || q.get('code_challenge_method') !== 'S256' || !PKCE_CHALLENGE_RE.test(challenge)) {
    return errorRedirect(res, redirectUri, state, 'invalid_request', 'S256 code_challenge required')
  }

  const binding = crypto.randomBytes(32).toString('base64url')
  const txn = await sealState({
    purpose: 'txn',
    iss_origin: new URL(baseUrl).origin,
    client_id: clientId,
    client_redirect_uri: redirectUri,
    client_state: state ?? null,
    client_code_challenge: challenge,
    browser_hash: sha256Base64url(binding),
  }, TXN_TTL_S)

  await issueMarker(txn, `${baseUrl}/consent`, TXN_TTL_S)

  const setCookie = buildBindingSetCookie(baseUrl, binding, TXN_TTL_S)
  return sendHtml(res, 200, consentPage({ clientId, redirectUri, txn }), { 'Set-Cookie': setCookie })
}

async function handleConsent(req, res, baseUrl) {
  const expectedOrigin = new URL(baseUrl).origin
  if (req.headers.origin !== expectedOrigin) {
    return sendJson(res, 403, { error: 'invalid_request', error_description: 'origin mismatch' })
  }

  const params = await readFormBody(req)

  let ctx
  try { ctx = await openState(params.txn) } catch {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid or expired transaction' })
  }
  if (ctx.purpose !== 'txn' || !contextValidForOrigin(ctx, baseUrl)) {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'bad transaction' })
  }
  if (!browserMatches(req, baseUrl, ctx)) {
    return sendJson(res, 403, { error: 'invalid_request', error_description: 'browser binding mismatch' })
  }
  if (params.decision !== 'allow' && params.decision !== 'deny') {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid decision' })
  }

  if (params.decision === 'allow') {
    const allAcked = params.ack_ai && params.ack_responsible && params.ack_pii
    if (!allAcked) {
      return sendHtml(res, 400, '<!DOCTYPE html><meta charset="utf-8"><p>You must acknowledge all three statements to continue. Please go back and check every box.</p>')
    }
  }

  await rate(req, 'verified', ctx.client_id + ':' + ctx.browser_hash)

  if (!await consumeMarker(params.txn, `${baseUrl}/consent`)) {
    return sendJson(res, 400, { error: 'invalid_grant', error_description: 'transaction expired or already used' })
  }

  if (params.decision === 'deny') {
    return errorRedirect(
      res,
      ctx.client_redirect_uri,
      ctx.client_state,
      'access_denied',
      'user denied access',
      clearBindingHeader(baseUrl)
    )
  }

  const issuer = iasIssuer()
  if (!issuer) {
    return errorRedirect(res, ctx.client_redirect_uri, ctx.client_state, 'server_error', 'IAS not configured', clearBindingHeader(baseUrl))
  }
  const { verifier, challenge } = newPkcePair()
  const idpState = await sealState({
    purpose: 'idp',
    iss_origin: expectedOrigin,
    client_id: ctx.client_id,
    client_redirect_uri: ctx.client_redirect_uri,
    client_state: ctx.client_state,
    client_code_challenge: ctx.client_code_challenge,
    idp_code_verifier: verifier,
    browser_hash: ctx.browser_hash,
  }, CODE_TTL_S)

  await issueMarker(idpState, `${baseUrl}/callback`, CODE_TTL_S)

  return redirect(res, withQuery(`${issuer}/oauth2/authorize`, {
    response_type: 'code',
    client_id: ctx.client_id,
    redirect_uri: `${baseUrl}${CALLBACK_PATH}`,
    scope: 'openid',
    state: idpState,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }))
}

async function handleCallback(req, res, baseUrl, url) {
  const q = url.searchParams
  const rawState = q.get('state')
  let ctx
  try { ctx = await openState(rawState) } catch {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid or expired state' })
  }
  if (ctx.purpose !== 'idp' || !contextValidForOrigin(ctx, baseUrl)) {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'bad state' })
  }
  if (!browserMatches(req, baseUrl, ctx)) {
    return sendJson(res, 403, { error: 'invalid_request', error_description: 'browser binding mismatch' })
  }

  await rate(req, 'verified', ctx.client_id + ':' + ctx.browser_hash)
  if (!await consumeMarker(rawState, `${baseUrl}/callback`)) {
    return sendJson(res, 400, { error: 'invalid_grant', error_description: 'state expired or already used' })
  }

  const clearCookie = clearBindingHeader(baseUrl)

  const idpError = q.get('error')
  if (idpError) {
    return errorRedirect(res, ctx.client_redirect_uri, ctx.client_state, 'access_denied', q.get('error_description') || idpError, clearCookie)
  }
  const idpCode = q.get('code')
  if (!idpCode) {
    return errorRedirect(res, ctx.client_redirect_uri, ctx.client_state, 'invalid_request', 'missing code', clearCookie)
  }

  let tokens
  try {
    // Call via the exported reference so unit tests can stub this boundary.
    tokens = await module.exports.idpExchange({
      code: idpCode,
      redirectUri: `${baseUrl}${CALLBACK_PATH}`,
      codeVerifier: ctx.idp_code_verifier,
      clientId: ctx.client_id,
    })
  } catch (err) {
    return errorRedirect(res, ctx.client_redirect_uri, ctx.client_state, 'server_error', String(err.message || err), clearCookie)
  }

  const code = await sealState({
    purpose: 'code',
    iss_origin: new URL(baseUrl).origin,
    client_id: ctx.client_id,
    client_redirect_uri: ctx.client_redirect_uri,
    client_state: ctx.client_state,
    client_code_challenge: ctx.client_code_challenge,
    idp_tokens: tokens,
  }, CODE_TTL_S)

  await issueMarker(code, `${baseUrl}/token`, CODE_TTL_S)

  return redirect(res, withQuery(ctx.client_redirect_uri, { code, state: ctx.client_state }), clearCookie)
}

// RFC 7591 Dynamic Client Registration — facade. Returns THIS environment's
// existing tutorials-identity public PKCE client_id (resolveIasClientId) after
// validating every requested redirect_uri against the loopback/allowlist policy.
async function handleRegister(req, res) {
  await rate(req, 'unverified')
  let params
  try {
    params = await readJsonBody(req)
  } catch (err) {
    if (err instanceof HttpError) {
      return sendJson(res, err.statusCode, {
        error: err.oauthError,
        ...(err.oauthDescription ? { error_description: err.oauthDescription } : {}),
      })
    }
    throw err
  }

  if (!Array.isArray(params.redirect_uris) || params.redirect_uris.length === 0 || params.redirect_uris.length > 20 ||
      params.redirect_uris.some(u => !allowedRedirectUri(u, { allowPortZero: true }))) {
    return sendJson(res, 400, { error: 'invalid_redirect_uri', error_description: 'one or more redirect_uris are invalid or disallowed' })
  }

  const clientId = resolveIasClientId()
  if (!clientId) {
    console.error('[mcp-consent] /register: no identity binding in VCAP_SERVICES — cannot issue client_id')
    return sendJson(res, 500, { error: 'server_error', error_description: 'identity binding unavailable' })
  }

  const clientName = typeof params.client_name === 'string' ? params.client_name.slice(0, 256) : undefined

  // Public PKCE client: no client_secret, no registration_access_token minted.
  return sendJson(res, 201, {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    redirect_uris: params.redirect_uris,
    ...(clientName ? { client_name: clientName } : {}),
  })
}

async function handleToken(req, res, baseUrl) {
  // Caller validation failures debit the anonymous pool before responding.
  // Once a verified refresh identity is admitted, upstream failures must not
  // debit a shared peer/NAT pool or replace invalid_grant with a peer-limit 429.
  const reject = async body => {
    await rate(req, 'unverified')
    return sendJson(res, 400, body)
  }
  const params = await readFormBody(req)

  if (params.grant_type === 'refresh_token') {
    if (!params.refresh_token) {
      return reject({ error: 'invalid_request', error_description: 'refresh_token required' })
    }
    if (!params.client_id || !allowedClientId(params.client_id)) {
      return reject({ error: 'invalid_client', error_description: 'missing or unregistered client_id' })
    }
    let ctx
    try { ctx = await openState(params.refresh_token.startsWith('mcp-rt.') ? params.refresh_token.slice(7) : '') }
    catch { return reject({ error: 'invalid_grant', error_description: 'invalid or expired broker refresh token; reauthorize' }) }
    if (ctx.purpose !== 'refresh' || ctx.iss_origin !== baseUrl || ctx.idp_issuer !== iasIssuer() || ctx.client_id !== params.client_id ||
        typeof ctx.identity !== 'string' || !ctx.identity || typeof ctx.upstream_refresh_token !== 'string' ||
        !ctx.upstream_refresh_token || ctx.upstream_refresh_token.length > MAX_TOKEN_LEN) {
      return reject({ error: 'invalid_grant' })
    }
    await rate(req, 'verified', ctx.identity)
    let t
    try {
      t = await module.exports.idpRefresh({
        refreshToken: ctx.upstream_refresh_token,
        clientId: ctx.client_id,
      })
    } catch (err) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: String(err.message || err) })
    }
    return sendJson(res, 200, await brokerTokenResponse({ ...t,
      refresh_token: t.refresh_token === undefined ? ctx.upstream_refresh_token : t.refresh_token }, ctx, baseUrl))
  }

  if (params.grant_type !== 'authorization_code') {
    return reject({ error: 'unsupported_grant_type' })
  }

  let ctx
  try { ctx = await openState(params.code) } catch {
    return reject({ error: 'invalid_grant', error_description: 'invalid or expired code' })
  }
  if (ctx.purpose !== 'code' || !ctx.idp_tokens ||
      (ctx.iss_origin && ctx.iss_origin !== new URL(baseUrl).origin) ||
      !allowedRedirectUri(ctx.client_redirect_uri) ||
      (ctx.client_id && !allowedClientId(ctx.client_id))) {
    return reject({ error: 'invalid_grant' })
  }

  // Enforce redirect_uri and client_id binding BEFORE consuming the single-use code.
  if (params.redirect_uri !== undefined && params.redirect_uri !== ctx.client_redirect_uri) {
    return reject({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' })
  }
  if (params.client_id !== undefined) {
    if (!allowedClientId(params.client_id) || (ctx.client_id && params.client_id !== ctx.client_id)) {
      return reject({ error: 'invalid_grant', error_description: 'client_id mismatch' })
    }
  }

  // Verify the CLIENT's PKCE (client_code_challenge was captured at /authorize).
  if (!verifyPkce(params.code_verifier, ctx.client_code_challenge)) {
    return reject({ error: 'invalid_grant', error_description: 'PKCE verification failed' })
  }

  if (!await consumeMarker(params.code, `${baseUrl}/token`)) {
    return reject({ error: 'invalid_grant', error_description: 'code expired or already used' })
  }
  await rate(req, 'verified', tokenIdentity(ctx))

  const t = ctx.idp_tokens
  return sendJson(res, 200, await brokerTokenResponse(t, ctx, baseUrl))
}

// Build the OAuth token response for the client. The Bearer the client will send to
// the resource must be a validatable JWT → use the IAS id_token as `access_token`.
function tokenResponse(t) {
  return {
    access_token: t.id_token,
    token_type: 'Bearer',
    expires_in: t.expires_in,
    id_token: t.id_token,
    refresh_token: t.refresh_token,
    scope: t.scope,
  }
}

async function dispatch(req, res, baseUrl, url) {
  const pathOnly = url.pathname

  const isGetEndpoint = pathOnly === AUTHORIZE_PATH || pathOnly === CALLBACK_PATH
  const isPostEndpoint = pathOnly === CONSENT_PATH || pathOnly === TOKEN_PATH || pathOnly === REGISTER_PATH
  if (!isGetEndpoint && !isPostEndpoint) {
    return sendJson(res, 404, { error: 'not_found' })
  }
  await rate(req, 'backstop')
  assertUniqueSearchParams(url.searchParams)
  if ((isGetEndpoint && req.method !== 'GET') || (isPostEndpoint && req.method !== 'POST')) {
    return sendJson(res, 405, { error: 'invalid_request', error_description: 'method not allowed' })
  }

  // Token validation owns its error accounting. In particular a verified IAS
  // refresh failure is not anonymous traffic merely because its status is 400.
  if (pathOnly === TOKEN_PATH) return await handleToken(req, res, baseUrl)

  // Buffer only this small broker response so failures can be charged to the
  // unverified pool without making an exhausted proxy bucket deny valid grants.
  let response
  const deferred = {
    writeHead(status, headers) { response = { status, headers } },
    end(body) { response.body = body },
  }
  try {
    if (pathOnly === AUTHORIZE_PATH) await handleAuthorize(req, deferred, baseUrl, url)
    else if (pathOnly === CALLBACK_PATH) await handleCallback(req, deferred, baseUrl, url)
    else if (pathOnly === CONSENT_PATH) await handleConsent(req, deferred, baseUrl)
    else await handleRegister(req, deferred)
    if (response.status >= 400 && pathOnly !== AUTHORIZE_PATH && pathOnly !== REGISTER_PATH) await rate(req, 'unverified')
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 429) await rate(req, 'unverified')
    throw error
  }
  res.writeHead(response.status, response.headers)
  res.end(response.body)
}

// ── middleware entrypoint ────────────────────────────────────────────────────
function mcpConsentHandler(req, res, next) {
  if (!isEnabled()) return next()

  const rawUrl = req.url || '/'
  const rawPath = rawUrl.split('?')[0]
  if (!rawPath.startsWith(`${BASE}/`) && rawPath !== BASE) return next()

  const baseUrl = resolveBaseUrl(req)
  if (!baseUrl) return sendJson(res, 503, { error: 'server_error', error_description: 'cannot resolve base url' })

  let url
  try { url = new URL(rawUrl, baseUrl) } catch {
    return sendJson(res, 400, { error: 'invalid_request' })
  }
  if (url.origin !== baseUrl || (!url.pathname.startsWith(`${BASE}/`) && url.pathname !== BASE)) {
    return sendJson(res, 400, { error: 'invalid_request' })
  }

  dispatch(req, res, baseUrl, url).catch(async (err) => {
    if (err instanceof HttpError) {
      if (err.statusCode < 429) {
        try { await rate(req, 'unverified') } catch (rateError) { err = rateError }
      }
      if (!res.headersSent) {
        sendJson(res, err.statusCode, {
          error: err.oauthError,
          ...(err.oauthDescription ? { error_description: err.oauthDescription } : {}),
        }, err.statusCode === 429 ? { 'Retry-After': '60' } : undefined)
      }
      return
    }
    console.error('[mcp-consent] handler error:', err && err.message)
    if (!res.headersSent) sendJson(res, 500, { error: 'server_error' })
  })
}

module.exports = {
  mcpConsentHandler,
  // exported for unit tests / stubbing
  consentStore,
  idpExchange,
  idpRefresh,
  resolveBaseUrl,
  resolveIasClientId,
  allowedRedirectUri,
  allowedClientId,
  handleRegister,
  verifyPkce,
  sealState,
  openState,
  isEnabled,
  BASE,
  AUTHORIZE_PATH,
  CONSENT_PATH,
  CALLBACK_PATH,
  TOKEN_PATH,
  REGISTER_PATH,
  SERVICE_NAME,
  BINDING_COOKIE_HTTPS,
  BINDING_COOKIE_HTTP,
  CONSENT_CSP,
}
