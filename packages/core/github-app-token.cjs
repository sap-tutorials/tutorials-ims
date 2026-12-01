'use strict'

// Shared by ESM backends and the CommonJS approuter. Only Node built-ins;
// credentials are supplied by each runtime's Credential Store resolver.
const { createPrivateKey, createHash, sign } = require('node:crypto')
const EARLY_EXPIRY_MS = 5 * 60 * 1000
const STATE_KEY = Symbol.for('com.sap.developers.ims:github-app-token:v2')
const state = (globalThis[STATE_KEY] ??= {
  cache: new Map(), inflight: new Map(), generation: 0, warnings: new Map(),
})

function normalizePem(raw) {
  const s = String(raw).trim()
  if (s.includes('\n')) return s
  const m = s.match(/^-----BEGIN ([A-Z0-9 ]+?)-----\s*([\s\S]*?)\s*-----END \1-----$/)
  if (!m) return s
  const body = m[2].replace(/\s+/g, '').match(/.{1,64}/g)?.join('\n') ?? ''
  return `-----BEGIN ${m[1]}-----\n${body}\n-----END ${m[1]}-----`
}

function invalidateInstallationToken() {
  state.generation++
  state.cache.clear()
  state.inflight.clear()
}

function createGithubTokenResolver({ resolveSecret, withResolvedSecret, fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  env = process.env, warn = (msg) => console.warn(msg) }) {
  function warnOnce(code) {
    const now = Date.now()
    if (now - (state.warnings.get(code) ?? -Infinity) < EARLY_EXPIRY_MS) return
    state.warnings.set(code, now)
    // Never log API bodies, JWTs, keys, tokens, or exception messages.
    warn(`[github-app-token] ${code}`)
  }

  async function mint(scope, cacheKey, generation) {
    try {
      // Hold each runtime's tracked secret-use callback through signing and
      // exchange. The test adapter keeps raw credentials out of diagnostics.
      const useSecret = withResolvedSecret ?? (async (alias, action, opts) => action(await resolveSecret(alias, opts)))
      const logOpts = { logTag: '[github-app-token]' }
      return await useSecret('TUTORIALS_APP_ID', appId =>
        useSecret('TUTORIALS_APP_INSTALLATION_ID', installationId =>
          useSecret('TUTORIALS_APP_PRIVATE_KEY', privatePem =>
            mintWithCredentials([appId, installationId, privatePem]), logOpts), logOpts), logOpts)
    } catch {
      warnOnce('Installation-token mint failed')
      return null
    }

    async function mintWithCredentials(creds) {
      const [appId, installationId, privatePem] = creds
      if (generation !== state.generation) return null
      if (!appId || !installationId || !privatePem) {
        state.cache.delete(cacheKey)
        warnOnce('App credentials incomplete')
        return null
      }
      if (!/^\d+$/.test(String(appId)) || !/^\d+$/.test(String(installationId))) {
        warnOnce('Invalid App or installation ID')
        return null
      }
      // Check even on a token-cache hit: other processes observe rotation after
      // their secret-resolver TTL, rather than keeping the old token for 55 min.
      const fingerprint = createHash('sha256').update(JSON.stringify(creds)).digest('hex')
      const cached = state.cache.get(cacheKey)
      if (cached?.fingerprint === fingerprint && Date.now() < cached.expiresAt) return cached.token
      state.cache.delete(cacheKey)
      const key = createPrivateKey(normalizePem(privatePem))
      const nowSec = Math.floor(Date.now() / 1000)
      const header = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url')
      const payload = Buffer.from(JSON.stringify({ iss: String(appId), iat: nowSec - 60, exp: nowSec + 540 })).toString('base64url')
      const input = `${header}.${payload}`
      const jwt = `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`
      const res = await fetchImpl(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
        ...(scope ? { body: JSON.stringify(scope) } : {}),
      })
      if (!res.ok) {
        warnOnce(`Installation-token exchange HTTP ${res.status}`)
        return null
      }
      const json = await res.json()
      const expiresAt = Date.parse(json?.expires_at) - EARLY_EXPIRY_MS
      if (typeof json?.token !== 'string' || !json.token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        warnOnce('Invalid installation-token response or expiry')
        return null
      }
      if (generation !== state.generation) return null
      // Bound per-repository caches on this anonymous-serving process.
      if (state.cache.size >= 200) state.cache.delete(state.cache.keys().next().value)
      state.cache.set(cacheKey, { token: json.token, expiresAt, fingerprint })
      return json.token
    }
  }

  function getInstallationToken(scope = null) {
    const cacheKey = JSON.stringify(scope)
    const pending = state.inflight.get(cacheKey)
    if (pending) return pending
    const promise = mint(scope, cacheKey, state.generation).finally(() => {
      if (state.inflight.get(cacheKey) === promise) state.inflight.delete(cacheKey)
    })
    state.inflight.set(cacheKey, promise)
    return promise
  }

  // Preserve the existing rollout policy for non-image runtime consumers.
  async function resolveGithubToken(fallbackAlias, opts = {}) {
    if (env.USE_GITHUB_APP === 'true') {
      const token = await getInstallationToken()
      if (token) return token
    }
    return resolveSecret(fallbackAlias, opts)
  }

  async function resolveImageGithubToken(sourceUrl, opts = {}) {
    const mode = env.IMG_GITHUB_AUTH_MODE ?? 'app'
    if (!['app', 'app-with-pat-fallback', 'pat'].includes(mode)) {
      warnOnce('Invalid IMG_GITHUB_AUTH_MODE')
      return null
    }
    let url
    try { url = new URL(sourceUrl) } catch { return null }
    const [owner, repo, ref, ...file] = url.pathname.slice(1).split('/')
    if (url.protocol !== 'https:' || url.hostname !== 'raw.githubusercontent.com' ||
        url.username || url.password || (url.port && url.port !== '443') ||
        owner?.toLowerCase() !== (env.IMG_GITHUB_OWNER ?? 'sap-tutorials').toLowerCase() ||
        !/^[A-Za-z0-9_.-]+$/.test(repo ?? '') || !ref || !file.length || !file.at(-1)) return null
    if (mode !== 'pat') {
      // Explicit permissions omit the builder App's Actions/Issues writes;
      // repositories restrict this token to the requested source repository.
      const token = await getInstallationToken({ repositories: [repo], permissions: { contents: 'read' } })
      if (token) return token
      if (mode === 'app') return null
    }
    return resolveSecret(opts.tokenAlias ?? 'TUTORIALS_GITHUB_TOKEN', { logTag: opts.logTag ?? '[img-cdn]' })
  }

  return { getInstallationToken, resolveGithubToken, resolveImageGithubToken }
}

function _resetForTests() { invalidateInstallationToken(); state.warnings.clear() }
module.exports = { createGithubTokenResolver, invalidateInstallationToken, _resetForTests }
