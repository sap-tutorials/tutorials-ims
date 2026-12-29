'use strict'

// Transparent HTTP reverse-proxy middleware for SAP ADT (`SAPSE.adt-vscode`)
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

const MAX_BODY_BYTES = 512 * 1024
const UPSTREAM_TIMEOUT_MS = 30_000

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

const ABAP_ADT_DELEGATE_PREFIXES = ['/sap/bc/adt', '/sap/public/bc/icf/logoff']

function isAbapAdtPath(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const qIdx = rawUrl.indexOf('?')
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  return (
    pathname === '/sap/bc/adt' ||
    pathname.startsWith('/sap/bc/adt/') ||
    pathname === '/sap/public/bc/icf/logoff' ||
    pathname.startsWith('/sap/public/bc/icf/logoff/')
  )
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

function createAbapAdtProxyHandler(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch
  const getBaseUrl = options.getBaseUrl || (() => resolveAbapMcpBaseUrl(process.env))
  const maxBodyBytes = options.maxBodyBytes || MAX_BODY_BYTES
  const timeoutMs = options.timeoutMs || UPSTREAM_TIMEOUT_MS

  return async function abapAdtProxyHandler(req, res, next) {
    const rawUrl = req.url || ''
    if (!isAbapAdtPath(rawUrl)) return next()

    const baseUrl = getBaseUrl()
    if (!baseUrl) return next()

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
      if (HOP_BY_HOP_REQ.has(lower) || val === undefined) continue
      reqHeaders[lower] = Array.isArray(val) ? val.join(', ') : String(val)
    }

    const targetUrl = `${baseUrl}${rawUrl}`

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
}

module.exports = {
  createAbapAdtProxyHandler,
  isAbapAdtPath,
  resolveAbapMcpBaseUrl,
  ABAP_ADT_DELEGATE_PREFIXES,
  MAX_BODY_BYTES,
}
