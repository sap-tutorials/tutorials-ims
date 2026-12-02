'use strict'
const { MEDIA_CSP, parseMediaUrl, safeImageType } = require('./media-policy')
const { IMG_CDN_CACHE_CONTROL } = require('./img-cdn-cache')

// Installed after AppRouter authentication. Private loads also authenticate
// independently in CAP and never fall back to an unverified token fetch.
function createImgCdnHandler({ loadProcessedImage, authorizePublic, cache, inflight = new Map(), maxWidth = 1920, maxConcurrent = 8 }) {
  let active = 0
  const load = async (...args) => {
    if (active >= maxConcurrent) throw Object.assign(new Error('Image proxy busy'), { upstreamStatus: 503 })
    active++
    try { return await loadProcessedImage(...args) } finally { active-- }
  }
  return async function imgCdnHandler(req, res, next) {
    let parsed
    try { parsed = new URL(req.url, 'http://local') } catch { return next() }
    const match = parsed.pathname.match(new RegExp('^/(?:media-(qa|prerelease)/)?img-cdn/?$'))
    if (!match || req.method !== 'GET') return next()
    const channel = match[1] || null
    const u = parsed.searchParams.get('u')
    const error = (status, message) => {
      res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
      res.end(message)
    }
    if (!u) return error(400, 'Missing u parameter')
    const source = parseMediaUrl(u)
    if (!source) return error(403, 'Forbidden image source')
    if (!channel && source.qa) {
      res.writeHead(307, { Location: `/media-qa/img-cdn${parsed.search}`, 'Cache-Control': 'no-store' })
      return res.end()
    }
    const authorization = channel
      ? req.session?.user?.token?.accessToken
        ? `Bearer ${req.session.user.token.accessToken}` : req.headers.authorization
      : undefined
    if (channel && !authorization) return error(401, 'Authentication required')
    const width = Math.max(0, Math.min(parseInt(parsed.searchParams.get('w') || '0', 10) || 0, maxWidth))
    const webp = String(req.headers.accept || '').includes('image/webp')
    const key = `public-v2:${source.url} w=${width} webp=${webp ? 1 : 0}`
    const send = (result, hit) => {
      if (!safeImageType(result.contentType)) return error(415, 'Unsupported image type')
      res.writeHead(200, {
        'Content-Type': result.contentType, 'Content-Security-Policy': MEDIA_CSP,
        'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept',
        'Cache-Control': channel ? 'private, no-store' : IMG_CDN_CACHE_CONTROL,
        'X-Img-Cdn': result.xImgCdn + (hit ? ';cache=hit' : ''),
      })
      res.end(result.buffer)
    }
    let fallbackChannel
    const redirectPrivate = value => {
      res.writeHead(307, { Location: `/media-${value}/img-cdn${parsed.search}`, 'Cache-Control': 'no-store' })
      res.end()
    }
    try {
      if (channel) {
        return send(await load(source.url, new URL(source.url), width, webp, { channel, authorization }), false)
      }
      // Recheck the public policy on every request, including processed LRU
      // hits, so a visibility/channel change cannot reuse an old response.
      const decision = await authorizePublic(source.url)
      const status = typeof decision === 'number' ? decision : decision.status
      if (status !== 200) {
        if (['qa', 'prerelease'].includes(decision.privateChannel)) return redirectPrivate(decision.privateChannel)
        return error(status, 'Image unavailable')
      }
      fallbackChannel = decision.fallbackChannel
      const cacheable = decision.cacheable !== false
      const cached = cacheable ? cache.get(key) : null
      if (cached) return send(cached, true)
      const flightKey = `${key} persist=${decision.mayPersist !== false} cache=${cacheable}`
      let pending = inflight.get(flightKey)
      if (!pending) {
        pending = load(source.url, new URL(source.url), width, webp, { mayPersist: decision.mayPersist !== false })
          .then(result => {
            if (cacheable && safeImageType(result.contentType)) cache.set(key, result, result.buffer.length)
            return result
          }).finally(() => inflight.delete(flightKey))
        inflight.set(flightKey, pending)
      }
      return send(await pending, false)
    } catch (err) {
      if (err.upstreamStatus === 404 && ['qa', 'prerelease'].includes(fallbackChannel)) return redirectPrivate(fallbackChannel)
      return error(err.upstreamStatus || (err.code === 'SSRF_BLOCKED' ? 403 : 502), 'Image unavailable')
    }
  }
}
module.exports = { createImgCdnHandler }
