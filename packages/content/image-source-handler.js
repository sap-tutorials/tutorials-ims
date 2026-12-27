// srv/lib/image-source-handler.js
//
// Express handler for GET /content/image-source?u=<encoded-source-url>.
//
// Streams the stored original image from image-store on a cache hit.
// On a miss, self-heals by calling ingestImage once (single-flight so
// concurrent misses for the same URL coalesce). Returns 404 if ingest
// also fails.
//
// Registered in srv/server.js as:
//   app.get('/content/image-source', imageSourceHandler)
//
// Anonymous — no auth required; public content like /content/tutorials/:slug.
// The approuter will use this endpoint to serve originals instead of forwarding
// raw GitHub URLs to the browser.

import cds from '@sap/cds'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { safeFetch } from '@tutorials/core/safe-fetch.js'
import { resolveImageGithubToken } from '@tutorials/core/github-image-token.js'
import { channelFor, warmImages } from './image-warm-utils.js'
import { mediaAccess } from './media-access.js'
import { mediaResourceBudget, MAX_PUBLIC_MEDIA_BYTES } from './media-resource-budget.js'

export { channelFor } from './image-warm-utils.js'
export { extractImgCdnUrls } from './image-warm-utils.js'

const require = createRequire(import.meta.url)
const imageStore = require('./image-store.cjs')
const { ingestImage } = require('./image-ingest.cjs')
const { fetchImageResponse } = require('./img-cdn-fetch.cjs')
const { MEDIA_CSP, safeImageType } = require('./media-policy.cjs')

const LOG = cds.log('image-source')

/** In-flight map: URL → Promise<ingestResult> for single-flight dedup. */
const _inflight = new Map()

/**
 * Warm the image store for `urls` referenced by tutorial `slug`.
 * Assembles the real ingestImage deps at module scope (imageStore,
 * fetchImageResponse, safeFetch, resolveImageGithubToken) and delegates to the
 * pure warmImages orchestrator from image-warm-utils.js.
 *
 * Non-fatal per URL: warmImages catches any throw or `failed` result and
 * logs it; this function always resolves.
 *
 * @param {string[]} urls
 * @param {{ slug: string }} opts
 * @returns {Promise<void>}
 */
export function warmImagesLive(urls, { slug }) {
  const ingestFn = (url, { slug: s, channel }) =>
    ingestImage(url, {
      slug: s,
      channel,
      deps: { fetchImageResponse, safeFetch, resolveImageGithubToken, store: imageStore },
    })
  return warmImages(urls, { slug, ingestFn })
}

/**
 * Express handler for GET /content/image-source?u=<url>.
 *
 * 200 — streams image bytes with Content-Type from image-store.
 * 400 — missing `u` query parameter.
 * 404 — image not in store and ingest self-heal also failed.
 */
export async function imageSourceHandler(req, res, options = {}) {
  if (req.aborted || res.destroyed) return
  const lease = mediaResourceBudget.acquire(res)
  if (!lease) {
    res.setHeader('Retry-After', '1')
    return res.status(503).json({ error: 'Media capacity reached' })
  }
  try {
    return await serveImageSource(req, res, options, lease)
  } finally {
    lease.release()
  }
}

async function serveImageSource(req, res, options, lease) {
  res.setHeader('Cache-Control', 'private, no-store')
  const u = req.query.u
  if (!u) return res.status(400).json({ error: 'Missing u parameter' })

  const access = await mediaAccess(u, 'image', imageStore, options)
  if (req.aborted || res.destroyed) return
  const redirectPrivate = channel => res.redirect(307, `/content/media-${channel}/image-source?u=${encodeURIComponent(u)}`)
  if (!options.privateChannel && access.privateChannel) return redirectPrivate(access.privateChannel)
  if (access.status !== 200) return res.status(access.status).json({ error: 'Image unavailable' })
  // Verify publication/channel eligibility even for persisted cache hits.
  let got = access.stored ? await imageStore.getStream(u) : null

  if (!got) {
    // Slow path: self-heal by fetching and storing the original.
    // Single-flight: coalesce concurrent misses for the same URL.
    const key = `${options.privateChannel || 'public'}:${access.mayPersist === true}:${u}`
    let p = _inflight.get(key)
    if (!p) {
      const channel = channelFor(u)
      p = ingestImage(u, {
        slug: access.slug || access.source.slug || '',
        channel,
        allowPrivate: access.allowPrivate,
        persist: access.mayPersist === true,
        maxBytes: MAX_PUBLIC_MEDIA_BYTES,
        deps: { fetchImageResponse, safeFetch, resolveImageGithubToken, store: imageStore },
      }).finally(() => _inflight.delete(key))
      _inflight.set(key, p)
    }

    let result = { action: 'failed' }
    try {
      result = await p
    } catch (err) {
      // ingestImage propagates throws from fetchImageResponse (e.g. SSRF_BLOCKED,
      // network errors). Treat any throw as a fetch failure → 404.
      LOG.warn('[image-source] self-heal ingest threw:', err.message)
    }
    if (req.aborted || res.destroyed) return

    if (result.action === 'failed') {
      if (!options.privateChannel && access.fallbackChannel) return redirectPrivate(access.fallbackChannel)
      return res.status(404).json({ error: 'Image unavailable' })
    }

    got = result.action === 'fetched'
      ? { stream: Readable.from(result.buffer), mimeType: result.mimeType }
      : await imageStore.getStream(u)
    if (!got) return res.status(404).json({ error: 'Image unavailable' })
  }
  if (!safeImageType(got.mimeType)) {
    got.stream.destroy()
    return res.status(415).json({ error: 'Unsupported image type' })
  }

  res.setHeader('Content-Type', got.mimeType || 'application/octet-stream')
  res.setHeader('Cache-Control', options.privateChannel ? 'private, no-store' : 'public, max-age=3600')
  res.setHeader('Content-Security-Policy', MEDIA_CSP)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Content-Source', 'image-store')

  lease.pipe(got.stream, res, (err) => {
    LOG.warn('[image-source] stream error:', err.message)
    if (!res.headersSent) res.status(500).json({ error: 'Stream error' })
  })
}
