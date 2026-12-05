// approuter/lib/github-oidc-shim.js
//
// A minimal OpenID Connect IdP that wraps GitHub's OAuth 2.0 so SAP IAS can
// federate GitHub as a "Corporate Identity Provider → OpenID Connect Compliant"
// (the same mechanism LinkedIn / Hugging Face use). GitHub itself is OAuth2-only
// (no discovery doc, no id_token, no JWKS) and therefore cannot be registered in
// IAS directly; this shim supplies the missing OIDC surface and bridges GitHub
// into a REAL XSUAA/IAS session. See the plan + design notes in the PR.
//
// Flow (one browser login):
//   IAS /authorize  → shim /github-oidc/authorize   (validate IAS req, 302 → GitHub)
//   GitHub          → shim /github-oidc/callback     (exchange code, fetch profile,
//                                                      302 → IAS redirect_uri w/ our code)
//   IAS (back-chan) → shim /github-oidc/token        (verify PKCE, mint RS256 id_token)
//   IAS             → shim /github-oidc/jwks         (verify the id_token signature)
//
// The approuter runs multiple instances, so the authorize→token
// correlation (GitHub profile, nonce, PKCE challenge, original IAS redirect) is
// NOT held in memory. It is sealed into an encrypted+authenticated short-TTL JWT
// (A256GCM via GITHUB_OIDC_STATE_SECRET) that travels as the opaque `code`. The
// GitHub access token is used transiently inside /callback and never persisted.
// Issued-code hashes in Redis are consumed atomically to prevent code replay.
//
// Mounts in the approuter's insertMiddleware.first chain (server.js), BEFORE the
// static/proxy handlers, like well-known-oauth.js — short-circuits its own paths
// (writeHead/end, no next()) and runs before XSUAA (the unauthenticated seam IAS
// needs for the back-channel token/jwks calls).
//
// Feature flag: GITHUB_OIDC_ENABLED (read at CALL time, not module load, so it
// tracks runtime config and is unit-testable). Off ⇒ immediate next(), zero
// behavior change — the default state until the IAS registration lands.
//
// CJS to match approuter/. `jose` + `undici` are already approuter deps.

'use strict'

const crypto = require('node:crypto')
const { SignJWT, EncryptJWT, jwtDecrypt } = require('jose')
const { resolveSecret } = require('./credstore-secret')
const { getSigningMaterial, getJwks, ALG } = require('./github-oidc-keys')
const { codeStore } = require('./github-oidc-code-store')

const BASE = '/github-oidc'
const DISCOVERY_PATH = `${BASE}/.well-known/openid-configuration`
const AUTHORIZE_PATH = `${BASE}/authorize`
const CALLBACK_PATH = `${BASE}/callback`
const TOKEN_PATH = `${BASE}/token`
const JWKS_PATH = `${BASE}/jwks`
const USERINFO_PATH = `${BASE}/userinfo`

const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize'
const GITHUB_TOKEN = 'https://github.com/login/oauth/access_token'
const GITHUB_API = 'https://api.github.com'
const GITHUB_SCOPES = 'read:user user:email'

// The logical issuer we stamp into UserIdentities on the CAP side keys GitHub
// logins on (issuer='https://github.com', subject=<github numeric id>). The
// shim's OWN OIDC issuer (the `iss` of the id_token IAS verifies) is the shim
// base URL, derived per-request — not this constant.
const CODE_TTL_S = 300 // 5 min: authorize→token window
const ID_TOKEN_TTL_S = 300

const STATE_SECRET_ALIAS = 'GITHUB_OIDC_STATE_SECRET'
const CLIENT_ID_ALIAS = 'GITHUB_CLIENT_ID'
const CLIENT_SECRET_ALIAS = 'GITHUB_CLIENT_SECRET'
// The client_id/secret IAS uses to call our /token back-channel (IAS is OUR
// OAuth client). Separate from the GitHub app credentials above.
const IAS_CLIENT_ID_ALIAS = 'GITHUB_OIDC_IAS_CLIENT_ID'
const IAS_CLIENT_SECRET_ALIAS = 'GITHUB_OIDC_IAS_CLIENT_SECRET'

// Read at call time so runtime config / tests take effect without reload.
function isEnabled() {
  return String(process.env.GITHUB_OIDC_ENABLED || '').toLowerCase() === 'true'
}

function isUserUuidEnabled() {
  return String(process.env.GITHUB_OIDC_USER_UUID_ENABLED || '').toLowerCase() === 'true'
}

// An existing confidential IAS client can retain its non-PKCE flow only by
// exact configuration. Token redemption still requires its private secret.
// Every supplied challenge must use S256; public/native brokers are separate.
function permitsConfidentialPkceOmission(clientId) {
  return typeof clientId === 'string' && clientId.length > 0 &&
    process.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT === clientId
}

// UUIDv5 (RFC 9562), using the URL namespace and GitHub's immutable numeric ID.
// SHA-1 is used only for UUID naming; JWT signing remains RS256.
function githubUserUuid(subject) {
  if (typeof subject !== 'string' || !/^[1-9][0-9]{0,19}$/.test(subject)) {
    throw new Error('invalid GitHub numeric subject')
  }
  const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')
  const bytes = crypto.createHash('sha1').update(namespace)
    .update('https://github.com/users/' + subject).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

// Externally-visible base URL of this approuter, from the inbound request —
// honors CF's x-forwarded-proto/host. Same derivation as well-known-oauth.js.
function resolveBaseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim()
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  if (!host) return null
  return `${proto}://${host}`
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' })
  res.end()
}

// Append query params to a URL (preserves any already present).
function withQuery(url, params) {
  const u = new URL(url)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
  }
  return u.toString()
}

// Build an error redirect back to IAS per OAuth 2.0 §4.1.2.1.
function errorRedirect(res, issuer, redirectUri, state, error, description) {
  if (!redirectUri) return sendJson(res, 400, { error, error_description: description })
  return redirect(res, withQuery(redirectUri, { error, error_description: description, state, iss: issuer }))
}

// ── stateless code/state sealing ─────────────────────────────────────────────
// The 32-byte A256GCM key is derived from the configured secret via SHA-256 so
// an operator can supply any sufficiently-random string as the alias value.
async function stateKey() {
  const secret = await resolveSecret(STATE_SECRET_ALIAS, { logTag: '[github-oidc]' })
  if (!secret) throw new Error(`${STATE_SECRET_ALIAS} not configured`)
  return crypto.createHash('sha256').update(secret).digest()
}

// Seal the IAS authorize context (used as the `state` we hand GitHub, so it
// survives the GitHub round-trip without server-side storage).
async function sealState(payload) {
  const key = await stateKey()
  return await new EncryptJWT(payload)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt()
    .setExpirationTime(`${CODE_TTL_S}s`)
    .encrypt(key)
}

async function openState(token) {
  const key = await stateKey()
  const { payload } = await jwtDecrypt(token, key) // throws on tamper/expiry
  return payload
}

// ── GitHub calls ─────────────────────────────────────────────────────────────
async function exchangeGithubCode(code, clientId, clientSecret, redirectUri) {
  const res = await fetch(GITHUB_TOKEN, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`github token exchange: ${res.status}`)
  const json = await res.json()
  if (json.error || !json.access_token) throw new Error(`github token exchange: ${json.error || 'no access_token'}`)
  return json.access_token
}

async function fetchGithubProfile(accessToken) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'tutorials-github-oidc-shim',
  }
  const userRes = await fetch(`${GITHUB_API}/user`, { headers, signal: AbortSignal.timeout(15_000) })
  if (!userRes.ok) throw new Error(`github /user: ${userRes.status}`)
  const user = await userRes.json()

  // Email: /user.email is often null (privacy). Pull the verified primary from
  // /user/emails. NEVER key identity on email downstream (noreply synthetics) —
  // the subject is the numeric id; email is advisory.
  let email = null
  let emailVerified = false
  if (isUserUuidEnabled() && typeof user.id === 'number' && !Number.isSafeInteger(user.id)) {
    throw new Error('invalid GitHub numeric subject')
  }
  try {
    const emailsRes = await fetch(`${GITHUB_API}/user/emails`, { headers, signal: AbortSignal.timeout(15_000) })
    if (emailsRes.ok) {
      const emails = await emailsRes.json()
      const primary = Array.isArray(emails) ? emails.find(e => e.primary && e.verified) : null
      if (primary) { email = primary.email; emailVerified = true }
    }
  } catch { /* email is best-effort */ }

  return {
    id: String(user.id), // GitHub numeric user id — the stable OIDC subject
    login: user.login, // handle → Users.githubLogin
    name: user.name || user.login || null,
    email,
    emailVerified,
    avatarUrl: user.avatar_url || null, // → picture claim; may rotate, so re-stamped each login
  }
}

// ── OIDC documents ───────────────────────────────────────────────────────────
function discoveryDocument(baseUrl) {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}${AUTHORIZE_PATH}`,
    token_endpoint: `${baseUrl}${TOKEN_PATH}`,
    userinfo_endpoint: `${baseUrl}${USERINFO_PATH}`,
    jwks_uri: `${baseUrl}${JWKS_PATH}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: [ALG],
    scopes_supported: ['openid', 'profile', 'email'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'preferred_username', 'email', 'email_verified', 'name', 'picture',
      ...(isUserUuidEnabled() ? ['user_uuid'] : [])],
  }
}

// RFC 7636 S256 verification: base64url(sha256(verifier)) === challenge.
function verifyPkce(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return false
  const hash = crypto.createHash('sha256').update(verifier).digest('base64url')
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(challenge))
}

async function mintIdToken(baseUrl, aud, profile, nonce) {
  const { privateKey, kid } = await getSigningMaterial()
  return await new SignJWT({
    user_uuid: isUserUuidEnabled() ? githubUserUuid(profile.id) : undefined,
    preferred_username: profile.login,
    email: profile.email ?? undefined,
    email_verified: profile.email ? profile.emailVerified : undefined,
    name: profile.name ?? undefined,
    picture: profile.avatarUrl ?? undefined,
    nonce: nonce ?? undefined,
  })
    .setProtectedHeader({ alg: ALG, kid })
    .setIssuer(baseUrl)
    .setSubject(profile.id)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime(`${ID_TOKEN_TTL_S}s`)
    .sign(privateKey)
}

// ── endpoint handlers ────────────────────────────────────────────────────────
async function handleAuthorize(req, res, baseUrl) {
  const url = new URL(req.url, baseUrl)
  const q = url.searchParams
  const redirectUri = q.get('redirect_uri')
  const state = q.get('state')
  const configuredRedirect = process.env.GITHUB_OIDC_IAS_REDIRECT_URI
  const iasClientId = await resolveSecret(IAS_CLIENT_ID_ALIAS, { logTag: '[github-oidc]' })
  const iasClientSecret = await resolveSecret(IAS_CLIENT_SECRET_ALIAS, { logTag: '[github-oidc]' })
  if (!configuredRedirect || !iasClientId || !iasClientSecret) {
    return sendJson(res, 503, { error: 'server_error', error_description: 'IAS client not configured' })
  }
  // Never reflect an unregistered redirect, including on an error path.
  if (redirectUri !== configuredRedirect) {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'unregistered redirect_uri' })
  }
  // Validate the pinned IAS client before considering its PKCE policy.
  if (q.get('response_type') !== 'code') {
    return errorRedirect(res, baseUrl, redirectUri, state, 'unsupported_response_type', 'only code is supported')
  }
  if (q.get('client_id') !== iasClientId) {
    return errorRedirect(res, baseUrl, redirectUri, state, 'unauthorized_client', 'unknown client_id')
  }
  if (!redirectUri) return sendJson(res, 400, { error: 'invalid_request', error_description: 'redirect_uri required' })
  const challenge = q.get('code_challenge')
  const method = q.get('code_challenge_method')
  const hasPkce = q.has('code_challenge') || q.has('code_challenge_method')
  const confidentialNoPkce = !hasPkce && permitsConfidentialPkceOmission(iasClientId)
  if (!confidentialNoPkce && (!challenge || method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge))) {
    return errorRedirect(res, baseUrl, redirectUri, state, 'invalid_request', 'S256 PKCE required')
  }

  const githubClientId = await resolveSecret(CLIENT_ID_ALIAS, { logTag: '[github-oidc]' })
  if (!githubClientId) return sendJson(res, 503, { error: 'server_error', error_description: 'github client not configured' })

  // Seal the IAS context so /callback can continue statelessly.
  const sealed = await sealState({
    ias_redirect_uri: redirectUri,
    ias_state: state ?? null,
    ias_nonce: q.get('nonce') ?? null,
    ias_code_challenge: q.get('code_challenge') ?? null,
    ias_code_challenge_method: q.get('code_challenge_method') ?? null,
    ias_confidential_no_pkce: confidentialNoPkce,
    aud: q.get('client_id') ?? null,
    purpose: 'authorize',
  })

  // Hand `sealed` to GitHub as its `state`; GitHub returns it to /callback.
  return redirect(res, withQuery(GITHUB_AUTHORIZE, {
    client_id: githubClientId,
    redirect_uri: `${baseUrl}${CALLBACK_PATH}`,
    scope: GITHUB_SCOPES,
    state: sealed,
    allow_signup: 'true',
  }))
}

async function handleCallback(req, res, baseUrl) {
  const url = new URL(req.url, baseUrl)
  const q = url.searchParams
  const sealed = q.get('state')
  const ghError = q.get('error')

  let ctx
  try { ctx = await openState(sealed) } catch {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid or expired state' })
  }
  const expectedClient = await resolveSecret(IAS_CLIENT_ID_ALIAS, { logTag: '[github-oidc]' })
  if (ctx.purpose !== 'authorize' || ctx.aud !== expectedClient ||
      ctx.ias_redirect_uri !== process.env.GITHUB_OIDC_IAS_REDIRECT_URI) {
    return sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid authorization context' })
  }
  if (ghError) {
    return errorRedirect(res, baseUrl, ctx.ias_redirect_uri, ctx.ias_state, 'access_denied', q.get('error_description') || ghError)
  }
  const ghCode = q.get('code')
  if (!ghCode) return errorRedirect(res, baseUrl, ctx.ias_redirect_uri, ctx.ias_state, 'invalid_request', 'missing code')

  const githubClientId = await resolveSecret(CLIENT_ID_ALIAS, { logTag: '[github-oidc]' })
  const githubClientSecret = await resolveSecret(CLIENT_SECRET_ALIAS, { logTag: '[github-oidc]' })
  if (!githubClientId || !githubClientSecret) {
    return errorRedirect(res, baseUrl, ctx.ias_redirect_uri, ctx.ias_state, 'server_error', 'github client not configured')
  }

  let profile
  try {
    const accessToken = await exchangeGithubCode(ghCode, githubClientId, githubClientSecret, `${baseUrl}${CALLBACK_PATH}`)
    profile = await fetchGithubProfile(accessToken)
  } catch (err) {
    return errorRedirect(res, baseUrl, ctx.ias_redirect_uri, ctx.ias_state, 'server_error', String(err.message || err))
  }

  // Re-seal with the fetched profile; this becomes the authorization `code` IAS
  // presents to /token. PKCE challenge travels along for verification there.
  const code = await sealState({
    profile,
    ias_nonce: ctx.ias_nonce,
    ias_code_challenge: ctx.ias_code_challenge,
    ias_code_challenge_method: ctx.ias_code_challenge_method,
    ias_confidential_no_pkce: ctx.ias_confidential_no_pkce === true,
    ias_redirect_uri: ctx.ias_redirect_uri,
    aud: ctx.aud,
    purpose: 'code',
  })
  try {
    if (!await codeStore.issue(code, baseUrl, CODE_TTL_S)) throw new Error('code registration failed')
  } catch {
    return errorRedirect(res, baseUrl, ctx.ias_redirect_uri, ctx.ias_state, 'temporarily_unavailable', 'authorization code store unavailable')
  }

  return redirect(res, withQuery(ctx.ias_redirect_uri, { code, state: ctx.ias_state, iss: baseUrl }))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > 32 * 1024) throw new Error('token request too large')
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseTokenParams(req, rawBody) {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim()
  if (ct === 'application/x-www-form-urlencoded') return Object.fromEntries(new URLSearchParams(rawBody))
  if (ct === 'application/json') { try { return JSON.parse(rawBody) } catch { return {} } }
  return Object.fromEntries(new URLSearchParams(rawBody))
}

async function handleToken(req, res, baseUrl) {
  let rawBody
  try { rawBody = await readBody(req) } catch { return sendJson(res, 413, { error: 'invalid_request' }) }
  const params = parseTokenParams(req, rawBody)

  if (params.grant_type !== 'authorization_code') {
    return sendJson(res, 400, { error: 'unsupported_grant_type' })
  }

  // Authenticate IAS as our client (secret in body or Basic header).
  const expectSecret = await resolveSecret(IAS_CLIENT_SECRET_ALIAS, { logTag: '[github-oidc]' })
  const expectClient = await resolveSecret(IAS_CLIENT_ID_ALIAS, { logTag: '[github-oidc]' })
  if (!expectSecret || !expectClient || !process.env.GITHUB_OIDC_IAS_REDIRECT_URI) {
    return sendJson(res, 503, { error: 'server_error', error_description: 'IAS client not configured' })
  }
  {
    let presented = params.client_secret
    let presentedClient = params.client_id
    const authz = req.headers.authorization || ''
    if (!presented && authz.startsWith('Basic ')) {
      const decoded = Buffer.from(authz.slice(6), 'base64').toString('utf8')
      presentedClient = decoded.slice(0, decoded.indexOf(':'))
      presented = decoded.slice(decoded.indexOf(':') + 1)
    }
    if (presentedClient !== expectClient || typeof presented !== 'string' ||
        Buffer.byteLength(presented) !== Buffer.byteLength(expectSecret) ||
        !crypto.timingSafeEqual(Buffer.from(presented), Buffer.from(expectSecret))) {
      return sendJson(res, 401, { error: 'invalid_client' })
    }
  }

  let ctx
  try { ctx = await openState(params.code) } catch {
    return sendJson(res, 400, { error: 'invalid_grant', error_description: 'invalid or expired code' })
  }
  if (ctx.purpose !== 'code' || !ctx.profile || ctx.aud !== expectClient ||
      ctx.ias_redirect_uri !== params.redirect_uri ||
      ctx.ias_redirect_uri !== process.env.GITHUB_OIDC_IAS_REDIRECT_URI) {
    return sendJson(res, 400, { error: 'invalid_grant' })
  }

  // A supplied S256 challenge cannot be downgraded. Omission requires the
  // sealed policy from /authorize AND the still-configured confidential client.
  {
    const valid = ctx.ias_confidential_no_pkce === true
      ? permitsConfidentialPkceOmission(expectClient) && ctx.ias_code_challenge === null &&
        ctx.ias_code_challenge_method === null && params.code_verifier === undefined
      : ctx.ias_code_challenge_method === 'S256' && verifyPkce(params.code_verifier, ctx.ias_code_challenge)
    if (!valid) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' })
    }
  }
  try {
    if (!await codeStore.consume(params.code, baseUrl)) {
      return sendJson(res, 400, { error: 'invalid_grant', error_description: 'code expired or already used' })
    }
  } catch {
    return sendJson(res, 503, { error: 'temporarily_unavailable' })
  }

  let idToken
  try {
    idToken = await mintIdToken(baseUrl, ctx.aud, ctx.profile, ctx.ias_nonce)
  } catch (err) {
    return sendJson(res, 503, { error: 'server_error', error_description: String(err.message || err) })
  }

  return sendJson(res, 200, {
    access_token: crypto.randomUUID(), // opaque; userinfo is driven by the id_token
    token_type: 'Bearer',
    expires_in: ID_TOKEN_TTL_S,
    id_token: idToken,
  })
}

// ── middleware entrypoint ────────────────────────────────────────────────────
function gitHubOidcShimHandler(req, res, next) {
  if (!isEnabled()) return next()
  const pathOnly = (req.url || '').split('?')[0]
  if (!pathOnly.startsWith(`${BASE}/`) && pathOnly !== BASE) return next()

  const baseUrl = resolveBaseUrl(req)
  if (!baseUrl) return sendJson(res, 503, { error: 'server_error', error_description: 'cannot resolve base url' })

  const run = (p) => p.catch((err) => {
    console.error('[github-oidc] handler error:', err && err.message)
    if (!res.headersSent) sendJson(res, 500, { error: 'server_error' })
  })

  if ((req.method === 'GET' || req.method === 'HEAD')) {
    if (pathOnly === DISCOVERY_PATH) return sendJson(res, 200, discoveryDocument(baseUrl))
    if (pathOnly === JWKS_PATH) return run(getJwks().then(j => sendJson(res, 200, j)))
    if (pathOnly === AUTHORIZE_PATH) return run(handleAuthorize(req, res, baseUrl))
    if (pathOnly === CALLBACK_PATH) return run(handleCallback(req, res, baseUrl))
    if (pathOnly === USERINFO_PATH) return sendJson(res, 400, { error: 'use_id_token', error_description: 'userinfo not served; claims are in the id_token' })
  }
  if (req.method === 'POST' && pathOnly === TOKEN_PATH) return run(handleToken(req, res, baseUrl))

  // A /github-oidc/* path we don't serve — do not leak to the SPA proxy.
  return sendJson(res, 404, { error: 'not_found' })
}

module.exports = {
  gitHubOidcShimHandler,
  // exported for unit tests
  resolveBaseUrl,
  discoveryDocument,
  verifyPkce,
  sealState,
  openState,
  mintIdToken,
  githubUserUuid,
  isEnabled,
  BASE,
  DISCOVERY_PATH,
  AUTHORIZE_PATH,
  CALLBACK_PATH,
  TOKEN_PATH,
  JWKS_PATH,
}
