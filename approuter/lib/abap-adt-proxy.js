'use strict'

// Transparent HTTP reverse-proxy middleware for SAP ADT (Eclipse ADT & `SAPSE.adt-vscode`)
// endpoints served by the standalone pure-Rust `abap-cloud-mcp` microservice
// (`srv-mcp-abap-api`).
//
// Why middleware instead of @sap/approuter's default destination handler?
// @sap/approuter strips backend `Set-Cookie` headers by default, which breaks
// SAP ADT's stateful session handshake (`GET /sap/bc/adt/core/http/sessions`
// must return `Set-Cookie: SAP_SESSIONID_PLG_100=...` to `adt-ls`).
//
// Uses Node's native `fetch` with `redirect: 'manual'` so 302 reentrance-ticket
// redirects and multi-value `Set-Cookie` headers pass through verbatim.
// (#3644)

const crypto = require('node:crypto')

const MAX_BODY_BYTES = 512 * 1024
const UPSTREAM_TIMEOUT_MS = 30_000
const IDENTITY_TIMEOUT_MS = 5_000

const ABAP_ADT_REENTRANCE_PATH = '/sap/bc/adt/core/http/reentranceticket'
const ABAP_ADT_VIRTUALHOST_PATH = '/sap/public/bc/icf/virtualhost'
const VALID_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/

const STRIPPED_INTERNAL_HEADERS = new Set([
  'x-abap-user-id',
  'x-abap-user-ts',
  'x-abap-user-sig',
  'x-abap-auth-ts',
  'x-abap-auth-sig',
])

function isStrippedAbapHeader(lower) {
  return (
    STRIPPED_INTERNAL_HEADERS.has(lower) ||
    lower.startsWith('x-abap-user-') ||
    lower.startsWith('x-abap-auth-')
  )
}

const HOP_BY_HOP_REQ = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'content-length',
  // Avoid asking upstream for compressed bytes that native fetch decompresses
  // while forwarding the raw buffer cleanly.
  'accept-encoding',
])

const HOP_BY_HOP_RES = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie',
])

const ABAP_ADT_DELEGATE_PREFIXES = [
  '/sap/bc/adt',
  '/sap/public/bc/icf/logoff',
  '/sap/public/bc/icf/virtualhost',
]

function isAbapAdtPath(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const qIdx = rawUrl.indexOf('?')
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  return (
    pathname === '/sap/bc/adt' ||
    pathname.startsWith('/sap/bc/adt/') ||
    pathname === '/sap/public/bc/icf/logoff' ||
    pathname.startsWith('/sap/public/bc/icf/logoff/') ||
    pathname === ABAP_ADT_VIRTUALHOST_PATH
  )
}

function isAbapAdtVirtualHostPath(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const qIdx = rawUrl.indexOf('?')
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  return pathname === ABAP_ADT_VIRTUALHOST_PATH
}

function buildVirtualHostPayload(req, baseUrl) {
  const cleanApi = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : ''
  if (!cleanApi.startsWith('https://')) return {}

  const rawHost =
    (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || ''
  const firstHost = String(Array.isArray(rawHost) ? rawHost[0] : rawHost)
    .split(',')[0]
    .trim()
  if (!firstHost || !VALID_HOST_RE.test(firstHost)) return {}

  return {
    relatedUrls: {
      ui: `https://${firstHost}`,
      api: cleanApi,
    },
  }
}

function isAbapAdtReentrancePath(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const qIdx = rawUrl.indexOf('?')
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  return pathname === ABAP_ADT_REENTRANCE_PATH
}

function resolveAbapMcpBaseUrl(env = process.env) {
  try {
    const dests = JSON.parse(env.destinations || '[]')
    const match = dests.find((d) => d && d.name === 'srv-mcp-abap-api' && typeof d.url === 'string')
    if (match) return match.url.replace(/\/+$/, '')
  } catch { /* fall through */ }
  if (env.ABAP_MCP_URL) return env.ABAP_MCP_URL.replace(/\/+$/, '')
  return null
}

function resolveCapSrvBaseUrl(env = process.env) {
  try {
    const dests = JSON.parse(env.destinations || '[]')
    const match = dests.find((d) => d && d.name === 'srv-api' && typeof d.url === 'string')
    if (match) return match.url.replace(/\/+$/, '')
  } catch { /* fall through */ }
  if (env.CAP_BASE_URL) return env.CAP_BASE_URL.replace(/\/+$/, '')
  return null
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let aborted = false

    req.on('data', (chunk) => {
      if (aborted) return
      total += chunk.length
      if (total > maxBytes) {
        aborted = true
        const err = new Error('Payload too large')
        err.statusCode = 413
        reject(err)
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks))
    })
    req.on('error', (err) => {
      if (!aborted) reject(err)
    })
  })
}

async function proxyAbapAdtRequest(req, res, {
  baseUrl,
  fetchImpl,
  maxBodyBytes,
  timeoutMs,
  resolveExtraHeaders,
}) {
  const rawUrl = req.url || ''
  const method = (req.method || 'GET').toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'

  let bodyBuf
  if (hasBody) {
    try {
      bodyBuf = await readRequestBody(req, maxBodyBytes)
    } catch (err) {
      if (!res.headersSent) {
        const code = err && err.statusCode === 413 ? 413 : 400
        res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(code === 413 ? 'ADT request payload exceeds 512 KiB limit.' : 'Invalid request body.')
      }
      return
    }
  }

  const reqHeaders = {}
  for (const [key, val] of Object.entries(req.headers || {})) {
    const lower = key.toLowerCase()
    if (HOP_BY_HOP_REQ.has(lower) || isStrippedAbapHeader(lower) || val === undefined) continue
    reqHeaders[lower] = Array.isArray(val) ? val.join(', ') : String(val)
  }

  if (typeof resolveExtraHeaders === 'function') {
    const extra = await resolveExtraHeaders(req)
    if (extra && typeof extra === 'object') {
      for (const [key, val] of Object.entries(extra)) {
        if (val !== undefined) reqHeaders[key.toLowerCase()] = String(val)
      }
    }
  }

  const targetUrl = `${baseUrl.replace(/\/+$/, '')}${rawUrl}`

  try {
    const upstream = await fetchImpl(targetUrl, {
      method,
      headers: reqHeaders,
      body: hasBody && bodyBuf && bodyBuf.length > 0 ? bodyBuf : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })

    const resHeaders = {}
    upstream.headers.forEach((value, key) => {
      if (HOP_BY_HOP_RES.has(key.toLowerCase())) return
      resHeaders[key] = value
    })

    const setCookies =
      typeof upstream.headers.getSetCookie === 'function'
        ? upstream.headers.getSetCookie()
        : []
    if (setCookies.length > 0) {
      resHeaders['set-cookie'] = setCookies
    }

    const payload = Buffer.from(await upstream.arrayBuffer())
    resHeaders['content-length'] = String(payload.length)
    res.writeHead(upstream.status, resHeaders)
    res.end(payload)
  } catch (err) {
    console.error('[abap-adt-proxy]', method, rawUrl, err && err.message ? err.message : err)
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('ABAP Cloud Playground ADT backend unavailable.')
    }
  }
}

function createAbapAdtProxyHandler(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch
  const getBaseUrl = options.getBaseUrl || (() => resolveAbapMcpBaseUrl(process.env))
  const maxBodyBytes = options.maxBodyBytes || MAX_BODY_BYTES
  const timeoutMs = options.timeoutMs || UPSTREAM_TIMEOUT_MS
  const excludeReentrance = Boolean(options.excludeReentrance)

  return async function abapAdtProxyHandler(req, res, next) {
    const rawUrl = req.url || ''
    if (!isAbapAdtPath(rawUrl)) return next()
    if (excludeReentrance && isAbapAdtReentrancePath(rawUrl)) return next()

    const baseUrl = getBaseUrl()
    if (!baseUrl) return next()

    if (isAbapAdtVirtualHostPath(rawUrl) && (req.method || 'GET').toUpperCase() === 'GET') {
      const payload = Buffer.from(JSON.stringify(buildVirtualHostPayload(req, baseUrl)), 'utf8')
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': String(payload.length),
      })
      res.end(payload)
      return
    }

    return proxyAbapAdtRequest(req, res, {
      baseUrl,
      fetchImpl,
      maxBodyBytes,
      timeoutMs,
    })
  }
}

function createAbapAdtReentranceHandler(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch
  const getBaseUrl = options.getBaseUrl || (() => resolveAbapMcpBaseUrl(process.env))
  const getCapBaseUrl = options.getCapBaseUrl || (() => resolveCapSrvBaseUrl(process.env))
  const getApiKey =
    typeof options.getApiKey === 'function'
      ? options.getApiKey
      : async () => {
          const { resolveSecret } = require('./credstore-secret')
          return resolveSecret('ABAP_WORKSPACE_API_KEY', { logTag: '[abap-adt-reentrance]' })
        }
  const maxBodyBytes = options.maxBodyBytes || MAX_BODY_BYTES
  const timeoutMs = options.timeoutMs || UPSTREAM_TIMEOUT_MS
  const identityTimeoutMs = options.identityTimeoutMs || IDENTITY_TIMEOUT_MS
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  async function resolveSignedIdentityHeaders(req) {
    const accessToken = req.session?.user?.token?.accessToken
    if (typeof accessToken !== 'string' || accessToken.length === 0) return null

    const apiKey = await getApiKey()
    if (typeof apiKey !== 'string' || apiKey.length === 0) return null

    const capBaseUrl = getCapBaseUrl()
    if (typeof capBaseUrl !== 'string' || capBaseUrl.length === 0) return null

    const identityUrl = `${capBaseUrl.replace(/\/+$/, '')}/api/getAbapWorkspaceIdentity()`
    try {
      const idRes = await fetchImpl(identityUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(identityTimeoutMs),
      })
      if (idRes.status !== 200) return null

      const data = await idRes.json()
      if (!data || typeof data.dbUserId !== 'string' || data.enabled === false) return null
      const dbUserId = data.dbUserId.trim()
      if (!dbUserId) return null

      const ts = String(Math.floor(now() / 1000))
      const sig = crypto
        .createHmac('sha256', apiKey)
        .update(`${dbUserId}:${ts}`)
        .digest('hex')

      return {
        'x-abap-user-id': dbUserId,
        'x-abap-user-ts': ts,
        'x-abap-user-sig': sig,
      }
    } catch (err) {
      console.warn(
        '[abap-adt-reentrance] identity resolution failed; falling back to ephemeral logon:',
        err && err.message ? err.message : err,
      )
      return null
    }
  }

  return async function abapAdtReentranceHandler(req, res, next) {
    const rawUrl = req.url || ''
    if (!isAbapAdtReentrancePath(rawUrl)) return next()

    const baseUrl = getBaseUrl()
    if (!baseUrl) return next()

    return proxyAbapAdtRequest(req, res, {
      baseUrl,
      fetchImpl,
      maxBodyBytes,
      timeoutMs,
      resolveExtraHeaders: resolveSignedIdentityHeaders,
    })
  }
}

module.exports = {
  createAbapAdtProxyHandler,
  createAbapAdtReentranceHandler,
  isAbapAdtPath,
  isAbapAdtReentrancePath,
  isAbapAdtVirtualHostPath,
  buildVirtualHostPayload,
  resolveAbapMcpBaseUrl,
  resolveCapSrvBaseUrl,
  ABAP_ADT_DELEGATE_PREFIXES,
  ABAP_ADT_REENTRANCE_PATH,
  ABAP_ADT_VIRTUALHOST_PATH,
  MAX_BODY_BYTES,
  IDENTITY_TIMEOUT_MS,
}
