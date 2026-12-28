'use strict'

// Public clients never receive the confidential binding or the browser token.
// AppRouter owns upstream login/state/nonce; this broker adds an approved-client
// PKCE boundary and server-side scope reduction. All codes are short-lived,
// encrypted and atomically single-use across replicas. Disabled by default.
const crypto = require('node:crypto')
const { createCodeStore } = require('./github-oidc-code-store')
const { resolveSecret } = require('./credstore-secret')
const { allowOAuth } = require('./oauth-rate-limit')
const BASE = '/sap-oauth'
const COOKIE = '__Host-sap-oauth-binding'
const TTL = 300
const SAP_ID = /^[CIDPS][0-9]{5,12}$/
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
const housekeeping = new Set(['openid', 'uaa.user', 'uaa.resource'])
const hash = value => crypto.createHash('sha256').update(value).digest('base64url')
const random = () => crypto.randomBytes(32).toString('base64url')
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c])
class BrokerError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code }
}
function fail(status, code) { throw new BrokerError(status, code) }
function enabled(env) { return env.SAP_DEFAULT_OAUTH_ENABLED === 'true' }
function absoluteUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) fail(503, 'broker_configuration_invalid')
  let url
  try { url = new URL(value) } catch { fail(503, 'broker_configuration_invalid') }
  if (url.username || url.password || url.hash) fail(503, 'broker_configuration_invalid')
  return url
}
function configuration(env) {
  const xsuaaServiceName = env.SAP_DEFAULT_OAUTH_XSUAA_SERVICE_NAME === undefined
    ? 'tutorials-xsuaa' : env.SAP_DEFAULT_OAUTH_XSUAA_SERVICE_NAME
  if (typeof xsuaaServiceName !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(xsuaaServiceName)) fail(503, 'broker_configuration_invalid')
  const issuer = absoluteUrl(env.SAP_DEFAULT_OAUTH_BASE_URL)
  if (issuer.protocol !== 'https:' || issuer.pathname !== '/' || issuer.search) fail(503, 'broker_configuration_invalid')
  let clients
  try { clients = JSON.parse(env.SAP_DEFAULT_OAUTH_CLIENTS || '') } catch { fail(503, 'broker_configuration_invalid') }
  if (!Array.isArray(clients) || !clients.length || clients.length > 20) fail(503, 'broker_configuration_invalid')
  const ids = new Set()
  for (const client of clients) {
    if (!client || typeof client.id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(client.id) || ids.has(client.id)) fail(503, 'broker_configuration_invalid')
    ids.add(client.id)
    if (!Array.isArray(client.redirectUris) || !client.redirectUris.length || client.redirectUris.length > 10 ||
        !Array.isArray(client.scopes) || !client.scopes.length || client.scopes.length > 20 ||
        client.scopes.some(s => typeof s !== 'string' || !/^[A-Za-z0-9.!_-]{1,255}$/.test(s)) ||
        new Set(client.scopes).size !== client.scopes.length) fail(503, 'broker_configuration_invalid')
    for (const value of client.redirectUris) {
      const url = absoluteUrl(value)
      if (!['http:', 'https:', 'vscode:'].includes(url.protocol) ||
          (url.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) fail(503, 'broker_configuration_invalid')
    }
    const resource = absoluteUrl(client.resource)
    if (resource.protocol !== 'https:' || resource.search) fail(503, 'broker_configuration_invalid')
  }
  return { baseUrl: issuer.origin, clients, xsuaaServiceName }
}
function allowedRedirect(uri, client) {
  let requested
  try { requested = new URL(uri) } catch { return false }
  if (uri.length > 2048 || requested.username || requested.password || requested.hash) return false
  return client.redirectUris.some(value => {
    if (uri === value) return true
    const allowed = new URL(value)
    // Port zero is an explicit loopback-only registration template, not a
    // hostname/path wildcard. No network fetch is ever made to this callback.
    return allowed.protocol === 'http:' && allowed.port === '0' &&
      requested.protocol === allowed.protocol && requested.hostname === allowed.hostname &&
      requested.pathname === allowed.pathname && requested.search === allowed.search &&
      Number(requested.port) >= 1 && Number(requested.port) <= 65535
  })
}
function requestPolicy(params, config) {
  const client = config.clients.find(c => c.id === params.get('client_id'))
  if (!client) fail(400, 'invalid_client')
  const redirectUri = params.get('redirect_uri') || ''
  if (!allowedRedirect(redirectUri, client)) fail(400, 'invalid_redirect_uri')
  const requestedScopes = params.has('scope') ? (params.get('scope') || '').split(' ').filter(Boolean) : client.scopes
  if (!requestedScopes.length || requestedScopes.some(s => !client.scopes.includes(s))) fail(400, 'invalid_scope')
  if (params.has('resource') && params.get('resource') !== client.resource) fail(400, 'invalid_target')
  return { clientId: client.id, redirectUri, scopes: [...new Set(requestedScopes)], resource: client.resource }
}
function noStore(res) {
  res.setHeader('Cache-Control', 'no-store, private')
  res.setHeader('Pragma', 'no-cache')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}
function json(res, status, body) {
  noStore(res); res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}
function redirect(res, uri) { noStore(res); res.statusCode = 302; res.setHeader('Location', uri); res.end() }
async function form(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) fail(415, 'invalid_request')
  let body = ''
  for await (const chunk of req) {
    body += chunk.toString('utf8')
    if (Buffer.byteLength(body) > 32768) fail(413, 'invalid_request')
  }
  const params = new URLSearchParams(body)
  for (const key of new Set(params.keys())) if (params.getAll(key).length !== 1) fail(400, 'invalid_request')
  return params
}
function createBroker(dependencies = {}) {
  const env = dependencies.env || process.env
  const store = dependencies.store || createCodeStore(undefined, 'sap-default-oauth')
  const getSecret = dependencies.getSecret || (() => resolveSecret('MCP_CONSENT_STATE_SECRET', { logTag: '[sap-oauth]' }))
  async function rate(req, tier, identity) {
    if (!await allowOAuth(store, req, new URL(req.url, 'https://unused.invalid').pathname, tier, identity, env)) fail(429, 'rate_limit_exceeded')
  }
  let service, bindingCredentials
  function xsuaa() {
    if (service) return service
    const services = JSON.parse(env.VCAP_SERVICES || '{}')
    const bindings = (services.xsuaa || []).filter(b => b.name === configuration(env).xsuaaServiceName)
    if (bindings.length !== 1) fail(503, 'broker_configuration_invalid')
    bindingCredentials = bindings[0].credentials
    const { XsuaaService } = require('@sap/xssec')
    service = new XsuaaService(bindings[0].credentials)
    return service
  }
  async function key() {
    const value = await getSecret()
    if (typeof value !== 'string' || Buffer.byteLength(value) < 32) fail(503, 'broker_key_unavailable')
    return crypto.createHash('sha256').update('sap-default-oauth-v1\0').update(value).digest()
  }
  async function seal(payload, kind, config) {
    const { EncryptJWT } = await import('jose')
    return new EncryptJWT({ ...payload, kind }).setProtectedHeader({ alg:'dir', enc:'A256GCM' })
      .setIssuer(config.baseUrl).setAudience(BASE).setIssuedAt().setExpirationTime(TTL + 's').setJti(random()).encrypt(await key())
  }
  async function open(value, kind, config) {
    if (typeof value !== 'string' || value.length > 24000 ||
        !/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) fail(400, 'invalid_grant')
    const { jwtDecrypt } = await import('jose')
    let payload
    try { ({ payload } = await jwtDecrypt(value, await key(), { issuer:config.baseUrl, audience:BASE, keyManagementAlgorithms:['dir'], contentEncryptionAlgorithms:['A256GCM'] })) }
    catch (error) { if (error instanceof BrokerError) throw error; fail(400, 'invalid_grant') }
    if (payload.kind !== kind) fail(400, 'invalid_grant')
    return payload
  }
  async function validateToken(token) {
    if (dependencies.validateToken) return dependencies.validateToken(token)
    const createSecurityContext = dependencies.createSecurityContext || require('@sap/xssec').createSecurityContext
    const context = await createSecurityContext(xsuaa(), { jwt:token })
    const payload = context.token.getPayload()
    if (!bindingCredentials.identityzoneid || context.token.getZoneId() !== bindingCredentials.identityzoneid ||
        new URL(context.token.issuer).origin !== new URL(bindingCredentials.url).origin) fail(403, 'token_boundary_invalid')
    if (!['authorization_code', 'refresh_token', 'user_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'].includes(payload.grant_type) ||
        payload.origin !== 'sap.default' || typeof payload.user_uuid !== 'string' || !SAP_ID.test(payload.user_uuid) ||
        typeof payload.user_id !== 'string' || !payload.user_id.trim() || payload.user_id.length > 255 ||
        !Array.isArray(payload.scope) || payload.scope.some(scope => typeof scope !== 'string') ||
        !Number.isFinite(payload.exp) || payload.exp <= Date.now()/1000) fail(403, 'sap_default_required')
    return { principalId:payload.user_uuid, issuer:context.token.issuer, zoneId:context.token.getZoneId(), scopes:payload.scope, expiresAt:payload.exp }
  }
  const exchangeToken = dependencies.exchangeToken || (async (token, scopes) => xsuaa().fetchJwtBearerToken(token, { scope:scopes.join(' '), timeout:10000 }))
  async function authorize(req, res, config, params) {
    if (req.method !== 'GET') fail(405, 'invalid_request')
    await rate(req, 'unverified')
    const policy = requestPolicy(params, config)
    if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '') || (params.get('state') || '').length > 1024) fail(400, 'invalid_request')
    const binding = random()
    const txn = await seal({ ...policy, challenge:params.get('code_challenge'), state:params.get('state') || '', browserHash:hash(binding) }, 'consent', config)
    if (!await store.issue(txn, config.baseUrl + '/consent', TTL)) fail(503, 'broker_store_unavailable')
    res.setHeader('Set-Cookie', COOKIE + '=' + binding + '; Path=/; Max-Age=' + TTL + '; HttpOnly; Secure; SameSite=Lax')
    noStore(res); res.statusCode = 200
    // Chromium sends Origin: null on form POSTs under no-referrer. Keep an
    // origin-only referrer here so exact-Origin consent validation works
    // without disclosing the authorization URL path or query. Other broker
    // responses retain no-referrer.
    res.setHeader('Referrer-Policy', 'strict-origin')
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    // Omit `form-action`: Chromium/WebKit apply `form-action` to post-submit 302
    // redirects (CSP3 §6.2.1.3), which blocks Cancel/Deny 302s to loopback/vscode:// callbacks.
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SAP account access</title><style>' +
      '*{box-sizing:border-box}' +
      'body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:"72","72full",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f5f6f7;color:#1d2d3e}' +
      '.card{width:100%;max-width:480px;background:#fff;border:1px solid #d9e0e6;border-radius:1rem;box-shadow:0 .25rem 1.25rem rgba(29,45,62,.08);overflow:hidden}' +
      '.shell{display:flex;align-items:center;gap:.625rem;padding:.875rem 1.75rem;background:#fff;border-bottom:1px solid #e5e9ed;font-size:.8125rem;font-weight:700;letter-spacing:.02em;color:#0070f2}' +
      '.badge{display:inline-flex;align-items:center;justify-content:center;padding:.15rem .5rem;border-radius:.25rem;background:#0070f2;color:#fff;font-weight:800;font-size:.75rem}' +
      '.content{padding:1.75rem}' +
      'h1{margin:0 0 .5rem;font-size:1.375rem;font-weight:700;color:#1d2d3e}' +
      '.subtitle{margin:0 0 1.25rem;font-size:.9375rem;line-height:1.5;color:#556b82}' +
      '.panel{background:#f5f6f7;border:1px solid #e5e9ed;border-radius:.625rem;padding:.875rem 1rem;margin-bottom:1.5rem}' +
      '.row{display:flex;flex-direction:column;gap:.25rem;padding:.5rem 0;border-bottom:1px solid #e5e9ed}' +
      '.row:first-child{padding-top:0}.row:last-child{padding-bottom:0;border-bottom:0}' +
      '.label{font-size:.75rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:#556b82}' +
      'code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.8125rem;color:#1d2d3e;background:#fff;border:1px solid #d9e0e6;border-radius:.375rem;padding:.25rem .5rem;word-break:break-all}' +
      '.actions{display:flex;gap:.75rem;margin-top:.5rem}' +
      'button{flex:1;padding:.6875rem 1rem;border-radius:.5rem;font-family:inherit;font-size:.9375rem;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s}' +
      '.btn-primary{background:#0070f2;color:#fff;border:1px solid #0070f2}.btn-primary:hover{background:#0057d2;border-color:#0057d2}' +
      '.btn-secondary{background:#fff;color:#1d2d3e;border:1px solid #bcc3ca}.btn-secondary:hover{background:#f5f6f7}' +
      '</style></head><body><main class="card"><div class="shell"><span class="badge">SAP</span><span>SAP Developers</span></div><div class="content"><h1>Connect your SAP account</h1><p class="subtitle">Review the application details below to continue signing in with your SAP account.</p><div class="panel"><div class="row"><span class="label">Application</span><code>' + esc(policy.clientId) + '</code></div><div class="row"><span class="label">Access</span><code>' + esc(policy.scopes.join(', ')) + '</code></div><div class="row"><span class="label">Callback</span><code>' + esc(policy.redirectUri) + '</code></div></div><form method="post" action="' + BASE + '/consent"><input type="hidden" name="txn" value="' + esc(txn) + '"><div class="actions"><button class="btn-primary" type="submit" name="decision" value="allow">Continue with SAP account</button><button class="btn-secondary" type="submit" name="decision" value="deny">Cancel</button></div></form></div></main></body></html>')
  }
  function browserMatches(req, ctx) {
    const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='))
    return !!cookie && hash(cookie.slice(COOKIE.length + 1)) === ctx.browserHash
  }
  function recheck(ctx, config) {
    const params = new URLSearchParams({ client_id:ctx.clientId, redirect_uri:ctx.redirectUri, scope:ctx.scopes.join(' '), resource:ctx.resource })
    requestPolicy(params, config)
  }
  async function consent(req, res, config) {
    if (req.method !== 'POST') fail(405, 'invalid_request')
    if (req.headers.origin !== config.baseUrl) fail(403, 'invalid_request')
    const params = await form(req)
    const ctx = await open(params.get('txn'), 'consent', config)
    recheck(ctx, config)
    if (!browserMatches(req, ctx)) fail(403, 'invalid_request')
    if (!['allow', 'deny'].includes(params.get('decision'))) fail(400, 'invalid_request')
    await rate(req, 'verified', ctx.clientId + ':' + ctx.browserHash)
    if (!await store.consume(params.get('txn'), config.baseUrl + '/consent')) fail(400, 'invalid_grant')
    if (params.get('decision') === 'deny') {
      const callback = new URL(ctx.redirectUri); callback.searchParams.set('error', 'access_denied'); callback.searchParams.set('state', ctx.state); callback.searchParams.set('iss', config.baseUrl + BASE)
      return redirect(res, callback.href)
    }
    const txn = await seal(ctx, 'login', config)
    if (!await store.issue(txn, config.baseUrl + '/login', TTL)) fail(503, 'broker_store_unavailable')
    redirect(res, '/login?sap_idp=sap.default&returnTo=' + encodeURIComponent(BASE + '/complete?txn=' + encodeURIComponent(txn)))
  }
  async function complete(req, res, config, params) {
    if (req.method !== 'GET') fail(405, 'invalid_request')
    const ctx = await open(params.get('txn'), 'login', config)
    recheck(ctx, config)
    if (!browserMatches(req, ctx)) fail(403, 'invalid_request')
    const browserToken = req.session?.user?.token?.accessToken
    if (!browserToken) fail(401, 'login_required')
    const source = await validateToken(browserToken)
    if (ctx.scopes.some(scope => !source.scopes.includes(scope))) fail(403, 'insufficient_scope')
    await rate(req, 'verified', ctx.clientId + ':' + source.zoneId + ':' + source.issuer + ':' + source.principalId)
    if (!await store.consume(params.get('txn'), config.baseUrl + '/login')) fail(400, 'invalid_grant')
    const response = await exchangeToken(browserToken, ctx.scopes)
    const reduced = await validateToken(response.access_token)
    if (source.principalId !== reduced.principalId || source.issuer !== reduced.issuer || source.zoneId !== reduced.zoneId ||
        ctx.scopes.some(scope => !reduced.scopes.includes(scope)) || reduced.scopes.some(scope => !ctx.scopes.includes(scope) && !housekeeping.has(scope)) ||
        !Number.isFinite(reduced.expiresAt) || reduced.expiresAt <= Date.now()/1000) fail(403, 'token_boundary_invalid')
    const code = await seal({ clientId:ctx.clientId, redirectUri:ctx.redirectUri, scopes:ctx.scopes, resource:ctx.resource,
      challenge:ctx.challenge, accessToken:response.access_token, expiresAt:reduced.expiresAt }, 'code', config)
    if (!await store.issue(code, config.baseUrl + '/code', TTL)) fail(503, 'broker_store_unavailable')
    res.setHeader('Set-Cookie', COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax')
    const callback = new URL(ctx.redirectUri); callback.searchParams.set('code', code); callback.searchParams.set('state', ctx.state); callback.searchParams.set('iss', config.baseUrl + BASE)
    redirect(res, callback.href)
  }
  async function token(req, res, config) {
    if (req.method !== 'POST') fail(405, 'invalid_request')
    const params = await form(req)
    if (params.get('grant_type') !== 'authorization_code') fail(400, 'unsupported_grant_type')
    const ctx = await open(params.get('code'), 'code', config)
    recheck(ctx, config)
    if (params.get('client_id') !== ctx.clientId || params.get('redirect_uri') !== ctx.redirectUri ||
        (params.has('resource') && params.get('resource') !== ctx.resource) ||
        !VERIFIER.test(params.get('code_verifier') || '') || hash(params.get('code_verifier')) !== ctx.challenge) fail(400, 'invalid_grant')
    const validated = await validateToken(ctx.accessToken)
    if (!Number.isFinite(validated.expiresAt) || validated.expiresAt <= Date.now()/1000 ||
        ctx.scopes.some(scope => !validated.scopes.includes(scope)) || validated.scopes.some(scope => !ctx.scopes.includes(scope) && !housekeeping.has(scope))) fail(403, 'token_boundary_invalid')
    if (!await store.consume(params.get('code'), config.baseUrl + '/code')) fail(400, 'invalid_grant')
    await rate(req, 'verified', ctx.clientId + ':' + validated.zoneId + ':' + validated.issuer + ':' + validated.principalId)
    json(res, 200, { access_token:ctx.accessToken, token_type:'Bearer', expires_in:Math.max(0, Math.floor(validated.expiresAt-Date.now()/1000)), scope:ctx.scopes.join(' ') })
  }
  async function route(req, res, next, protectedPhase) {
    let url
    try { url = new URL(req.url || '/', 'https://unused.invalid') }
    catch { return json(res, 400, { error:'invalid_request' }) }
    const metadataPaths = [BASE+'/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server'+BASE]
    const recognized = protectedPhase ? url.pathname === BASE + '/complete' : [BASE+'/authorize', BASE+'/consent', BASE+'/token', ...metadataPaths].includes(url.pathname)
    if (!recognized) return next()
    try {
      if (!enabled(env)) return json(res, 404, { error:'not_found' })
      const config = configuration(env)
      for (const k of new Set(url.searchParams.keys())) if (url.searchParams.getAll(k).length !== 1) fail(400, 'invalid_request')
      if (!metadataPaths.includes(url.pathname)) await rate(req, 'backstop')
      if (metadataPaths.includes(url.pathname)) {
        if (req.method !== 'GET') fail(405, 'invalid_request')
        return json(res, 200, { issuer:config.baseUrl+BASE, authorization_endpoint:config.baseUrl+BASE+'/authorize', token_endpoint:config.baseUrl+BASE+'/token',
          response_types_supported:['code'], grant_types_supported:['authorization_code'], code_challenge_methods_supported:['S256'], token_endpoint_auth_methods_supported:['none'],
          authorization_response_iss_parameter_supported:true, scopes_supported:[...new Set(config.clients.flatMap(c=>c.scopes))] })
      }
      if (protectedPhase) return await complete(req, res, config, url.searchParams)
      if (url.pathname.endsWith('/authorize')) return await authorize(req, res, config, url.searchParams)
      if (url.pathname.endsWith('/consent')) return await consent(req, res, config)
      return await token(req, res, config)
    } catch (error) {
      // Failed validation never debits a verified user's budget, including when
      // the attacker names an approved shared client or uses the same NAT.
      if (error instanceof BrokerError && error.status < 429) {
        try { await rate(req, 'unverified') } catch (rateError) { error = rateError }
      }
      const status = error instanceof BrokerError ? error.status : 503
      if (status === 429) res.setHeader('Retry-After', '60')
      return json(res, status, { error:error instanceof BrokerError ? error.code : 'broker_unavailable' })
    }
  }
  return { publicHandler:(req,res,next)=>route(req,res,next,false), protectedHandler:(req,res,next)=>route(req,res,next,true) }
}
const broker = createBroker()
module.exports = { createBroker, configuration, allowedRedirect, SAP_ID, ...broker }
