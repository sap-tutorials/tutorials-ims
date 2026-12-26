// approuter/lib/trusted-base-url.js
//
// Resolves the externally-visible base URL of this approuter while preventing
// Host / X-Forwarded-Host cache poisoning and OIDC issuer/callback spoofing
// (#3610).
//
// Resolution & validation rules:
// 1. Strict candidate syntax: only valid DNS/IPv4 host[:port] or [::1][:port]
//    (ports 1..65535, no credentials, path, query, fragment, whitespace, or
//    control chars). Protocol must be https when trusted-host configuration is
//    active; http is permitted only for loopback (localhost / 127.0.0.1 / [::1])
//    when outside Cloud Foundry (!VCAP_APPLICATION) in local dev / unit tests.
// 2. When trusted-host configuration is present (APPROUTER_PUBLIC_BASE_URL,
//    VCAP_APPLICATION, SAP_DEFAULT_OAUTH_BASE_URL, or APPROUTER_TRUSTED_HOSTS),
//    x-forwarded-host and host are accepted ONLY if their normalized host
//    matches the allowlist:
//      - APPROUTER_PUBLIC_BASE_URL host (validated as https:// origin)
//      - VCAP_APPLICATION.application_uris entries (lowercased)
//      - SAP_DEFAULT_OAUTH_BASE_URL host (if valid https:// origin)
//      - 'developers.sap.com'
//      - comma-separated entries in APPROUTER_TRUSTED_HOSTS
//    An untrusted x-forwarded-host is ignored in favor of req.headers.host; if
//    req.headers.host is also untrusted, resolution falls back to the primary
//    canonical origin (APPROUTER_PUBLIC_BASE_URL || SAP_DEFAULT_OAUTH_BASE_URL
//    || https://${application_uris[0]}) or null when none exists.
// 3. When no trusted-host configuration is present (local dev / unit tests),
//    strict host + protocol syntax is still enforced and `{ trusted: false }`
//    is returned so callers emit `Cache-Control: private, no-store`.

'use strict'

const DEFAULT_TRUSTED_HOST = 'developers.sap.com'
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

// Reject ASCII control chars (except HTAB 0x09 which is valid HTTP OWS) BEFORE trimming.
const CTL_RE = /[\u0000-\u0008\u000a-\u001f\u007f]/
const FORBIDDEN_HOST_CHARS = /[\u0000-\u0020\u007f@/\\?#%]/

function trimOws(value) {
  return value.replace(/^[ \t]+|[ \t]+$/g, '')
}

function isValidPort(portStr) {
  if (!/^[1-9]\d{0,4}$/.test(portStr)) return false
  const n = Number(portStr)
  return n >= 1 && n <= 65535
}

/**
 * Strictly validate a single host[:port] candidate under `proto` ('https' | 'http').
 * Returns `{ origin, host, hostname }` (normalized lowercase) or `null`.
 */
function parseCandidateHost(rawToken, proto = 'https') {
  if (typeof rawToken !== 'string') return null
  if (CTL_RE.test(rawToken)) return null
  const token = trimOws(rawToken)
  if (!token || token.length > 255 || /\s/.test(token)) return null
  if (FORBIDDEN_HOST_CHARS.test(token)) return null
  if (proto !== 'https' && proto !== 'http') return null

  let expectedHostname
  const ipv6Match = token.match(/^\[::1\](?::(\d{1,5}))?$/)
  if (ipv6Match) {
    if (ipv6Match[1] !== undefined && !isValidPort(ipv6Match[1])) return null
    expectedHostname = '[::1]'
  } else {
    const hostMatch = token.match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/i)
    if (!hostMatch) return null
    if (hostMatch[2] !== undefined && !isValidPort(hostMatch[2])) return null
    const hostnamePart = hostMatch[1].toLowerCase()
    if (hostnamePart.length > 253) return null
    const labels = hostnamePart.split('.')
    if (labels.some(l => !l || l.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l))) {
      return null
    }
    expectedHostname = hostnamePart
  }

  let url
  try {
    url = new URL(`${proto}://${token}`)
  } catch {
    return null
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    return null
  }
  // Reject numeric/octal/hex IPv4 shorthand rewrites where WHATWG URL alters hostname.
  if (url.hostname.toLowerCase() !== expectedHostname) {
    return null
  }
  return {
    origin: url.origin,
    host: url.host.toLowerCase(),
    hostname: url.hostname.toLowerCase(),
  }
}

/**
 * Validate a configured https:// origin (no path, query, hash, or credentials).
 * Returns `{ origin, host, hostname }` or `null`.
 */
function parseHttpsOrigin(raw) {
  if (typeof raw !== 'string') return null
  if (CTL_RE.test(raw)) return null
  const trimmed = trimOws(raw)
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) return null
  if (/[@\\?#]/.test(trimmed)) return null

  let url
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return null
  }
  if (url.pathname !== '/' || /^https:\/\/[^/]+\/.+/i.test(trimmed) || trimmed.endsWith('//')) {
    return null
  }
  return parseCandidateHost(url.host, 'https')
}

/**
 * Build the trusted-host allowlist and canonical fallback origin from runtime env.
 */
function buildTrustedConfig(env = process.env) {
  const rawPublicBase = typeof env.APPROUTER_PUBLIC_BASE_URL === 'string'
    ? trimOws(env.APPROUTER_PUBLIC_BASE_URL) : ''
  const rawSapBase = typeof env.SAP_DEFAULT_OAUTH_BASE_URL === 'string'
    ? trimOws(env.SAP_DEFAULT_OAUTH_BASE_URL) : ''
  const rawVcapApp = typeof env.VCAP_APPLICATION === 'string'
    ? trimOws(env.VCAP_APPLICATION) : ''
  const rawTrustedHosts = typeof env.APPROUTER_TRUSTED_HOSTS === 'string'
    ? trimOws(env.APPROUTER_TRUSTED_HOSTS) : ''

  const inCloudFoundry = Boolean(rawVcapApp)
  const hasTrustedConfig = Boolean(rawPublicBase || rawSapBase || rawVcapApp || rawTrustedHosts)

  if (!hasTrustedConfig) {
    return {
      hasTrustedConfig: false,
      inCloudFoundry: false,
      invalidPublicBase: false,
      trustedHosts: new Set(),
      canonicalOrigin: null,
    }
  }

  let publicBase = null
  if (rawPublicBase) {
    publicBase = parseHttpsOrigin(env.APPROUTER_PUBLIC_BASE_URL)
    if (!publicBase) {
      return {
        hasTrustedConfig: true,
        inCloudFoundry,
        invalidPublicBase: true,
        trustedHosts: new Set(),
        canonicalOrigin: null,
      }
    }
  }

  const trustedHosts = new Set([DEFAULT_TRUSTED_HOST])
  if (publicBase) trustedHosts.add(publicBase.host)

  let vcapCanonicalOrigin = null
  if (rawVcapApp) {
    try {
      const parsed = JSON.parse(rawVcapApp)
      const uris = Array.isArray(parsed && parsed.application_uris) ? parsed.application_uris : []
      for (const uri of uris) {
        const host = parseCandidateHost(uri, 'https')
        if (host) {
          trustedHosts.add(host.host)
          if (!vcapCanonicalOrigin) vcapCanonicalOrigin = host.origin
        }
      }
    } catch {
      // Malformed VCAP_APPLICATION: keep trusted mode enforced with remaining allowlist entries.
    }
  }

  let sapBase = null
  if (rawSapBase) {
    sapBase = parseHttpsOrigin(env.SAP_DEFAULT_OAUTH_BASE_URL)
    if (sapBase) trustedHosts.add(sapBase.host)
  }

  if (rawTrustedHosts) {
    for (const entry of rawTrustedHosts.split(',')) {
      if (CTL_RE.test(entry)) continue
      if (!trimOws(entry)) continue
      const host = parseCandidateHost(entry, 'https')
      if (host) trustedHosts.add(host.host)
    }
  }

  const canonicalOrigin = (publicBase && publicBase.origin)
    || (sapBase && sapBase.origin)
    || vcapCanonicalOrigin
    || null

  return {
    hasTrustedConfig: true,
    inCloudFoundry,
    invalidPublicBase: false,
    trustedHosts,
    canonicalOrigin,
  }
}

/**
 * Resolve `{ baseUrl, trusted }` for an inbound HTTP request.
 */
function resolveTrustedBaseUrl(req, options = {}) {
  if (!req || !req.headers || typeof req.headers !== 'object') {
    return { baseUrl: null, trusted: false }
  }
  const env = options.env || process.env
  const cfg = buildTrustedConfig(env)
  if (cfg.invalidPublicBase) {
    return { baseUrl: null, trusted: false }
  }

  const rawProtoHeader = req.headers['x-forwarded-proto']
  let proto = 'https'
  if (rawProtoHeader !== undefined && rawProtoHeader !== null && rawProtoHeader !== '') {
    const protoStr = Array.isArray(rawProtoHeader) ? rawProtoHeader[0] : rawProtoHeader
    if (typeof protoStr !== 'string' || CTL_RE.test(protoStr)) {
      return { baseUrl: null, trusted: false }
    }
    const firstProto = trimOws(protoStr.split(',')[0]).toLowerCase()
    if (firstProto) proto = firstProto
  }

  if (proto !== 'https' && proto !== 'http') {
    return { baseUrl: null, trusted: false }
  }

  const rawXfh = req.headers['x-forwarded-host']
  const rawHost = req.headers.host

  if (cfg.hasTrustedConfig) {
    if (proto !== 'https') {
      return { baseUrl: null, trusted: false }
    }

    if (rawXfh !== undefined && rawXfh !== null && rawXfh !== '') {
      const xfhStr = Array.isArray(rawXfh) ? rawXfh[0] : rawXfh
      if (typeof xfhStr === 'string' && !CTL_RE.test(xfhStr)) {
        const firstXfh = trimOws(xfhStr.split(',')[0])
        const candidate = firstXfh ? parseCandidateHost(firstXfh, 'https') : null
        if (candidate && cfg.trustedHosts.has(candidate.host)) {
          return { baseUrl: candidate.origin, trusted: true }
        }
      }
    }

    if (typeof rawHost === 'string' && rawHost !== '' && !rawHost.includes(',')) {
      const candidate = parseCandidateHost(rawHost, 'https')
      if (candidate && cfg.trustedHosts.has(candidate.host)) {
        return { baseUrl: candidate.origin, trusted: true }
      }
    }

    if (cfg.canonicalOrigin) {
      return { baseUrl: cfg.canonicalOrigin, trusted: true }
    }
    return { baseUrl: null, trusted: false }
  }

  // Unpinned local dev / unit test mode: enforce strict host & scheme syntax,
  // allow http only on loopback, and mark trusted: false (private, no-store).
  let candidate = null
  if (rawXfh !== undefined && rawXfh !== null && rawXfh !== '') {
    const xfhStr = Array.isArray(rawXfh) ? rawXfh[0] : rawXfh
    if (typeof xfhStr !== 'string' || CTL_RE.test(xfhStr)) {
      return { baseUrl: null, trusted: false }
    }
    if (trimOws(xfhStr) !== '') {
      const firstXfh = trimOws(xfhStr.split(',')[0])
      if (!firstXfh) return { baseUrl: null, trusted: false }
      candidate = parseCandidateHost(firstXfh, proto)
      if (!candidate) return { baseUrl: null, trusted: false }
    }
  }

  if (!candidate && rawHost !== undefined && rawHost !== null && rawHost !== '') {
    if (typeof rawHost !== 'string' || rawHost.includes(',')) {
      return { baseUrl: null, trusted: false }
    }
    if (trimOws(rawHost) !== '') {
      candidate = parseCandidateHost(rawHost, proto)
      if (!candidate) return { baseUrl: null, trusted: false }
    }
  }

  if (!candidate) {
    return { baseUrl: null, trusted: false }
  }

  if (proto === 'http' && !LOOPBACK_HOSTNAMES.has(candidate.hostname)) {
    return { baseUrl: null, trusted: false }
  }

  return { baseUrl: candidate.origin, trusted: false }
}

function resolveBaseUrl(req, options = {}) {
  return resolveTrustedBaseUrl(req, options).baseUrl
}

module.exports = {
  resolveTrustedBaseUrl,
  resolveBaseUrl,
  parseCandidateHost,
  parseHttpsOrigin,
  buildTrustedConfig,
}
