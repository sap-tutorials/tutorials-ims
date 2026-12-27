// srv/lib/attachment-source-handler.js
//
// Express handler for GET /content/attachment-source?u=<encoded-source-url>&dl=<0|1>.
//
// Streams the stored attachment from attachment-store on a cache hit.
// On a miss, self-heals by calling ingestAttachment once (single-flight so
// concurrent misses for the same URL coalesce). Returns 404 if ingest
// also fails.
//
// Registered in srv/server.js as:
//   app.get('/content/attachment-source', attachmentSourceHandler)
//
// Anonymous — no auth required; public content like /content/tutorials/:slug.
// Sets Content-Disposition based on MIME type and optional ?dl=1 (force download).
// Analog of image-source-handler.js, plus disposition logic.

import cds from '@sap/cds'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { safeFetch } from '@tutorials/core/safe-fetch.js'
import { resolveImageGithubToken } from '@tutorials/core/github-image-token.js'
import { channelFor, warmAttachments, resolveAttachmentSourceUrl } from './attachment-warm-utils.js'
import { mediaAccess } from './media-access.js'
import { mediaResourceBudget, MAX_PUBLIC_MEDIA_BYTES } from './media-resource-budget.js'

const require = createRequire(import.meta.url)
const attachmentStore = require('./attachment-store.cjs')
const { ingestAttachment } = require('./attachment-ingest.cjs')
const { dispositionFor } = require('./attachment-mime.cjs')
const { fetchImageResponse } = require('./img-cdn-fetch.cjs')
const { MEDIA_CSP } = require('./media-policy.cjs')

const LOG = cds.log('attachment-source')

/** In-flight map: URL → Promise<ingestResult> for single-flight dedup. */
const _inflight = new Map()

/**
 * Warm the attachment store for `urls` referenced by tutorial `slug`.
 * Assembles the real ingestAttachment deps at module scope (attachmentStore,
 * fetchImageResponse, safeFetch, resolveImageGithubToken) and delegates to the
 * pure warmAttachments orchestrator from attachment-warm-utils.js.
 *
 * Non-fatal per URL: warmAttachments catches any throw or `failed` result and
 * logs it; this function always resolves.
 *
 * @param {string[]} urls
 * @param {{ slug: string }} opts
 * @returns {Promise<void>}
 */
export function warmAttachmentsLive(urls, { slug }) {
  const ingestFn = (url, { slug: s, channel }) =>
    ingestAttachment(url, {
      slug: s,
      channel,
      deps: { fetchImageResponse, safeFetch, resolveImageGithubToken, store: attachmentStore },
    })
  return warmAttachments(urls, { slug, ingestFn })
}

/**
 * Express handler for GET /content/attachment-source?u=<url>&dl=<0|1>.
 *
 * 200 — streams attachment bytes with Content-Type and Content-Disposition.
 * 400 — missing `u` query parameter.
 * 404 — attachment not in store and ingest self-heal also failed.
 *
 * Query params:
 *   u   — URL-encoded source URL (required)
 *   dl  — "1" or "true" forces attachment (download) disposition regardless of MIME type
 */
export async function attachmentSourceHandler(req, res, options = {}) {
  if (req.aborted || res.destroyed) return
  const lease = mediaResourceBudget.acquire(res)
  if (!lease) {
    res.setHeader('Retry-After', '1')
    return res.status(503).json({ error: 'Media capacity reached' })
  }
  try {
    return await serveAttachmentSource(req, res, options, lease)
  } finally {
    lease.release()
  }
}

async function serveAttachmentSource(req, res, options, lease) {
  res.setHeader('Cache-Control', 'private, no-store')
  const uParam = req.query.u
  if (!uParam) return res.status(400).json({ error: 'Missing u parameter' })

  let u
  try {
    u = resolveAttachmentSourceUrl(uParam)
  } catch (err) {
    LOG.warn('[attachment-source] failed to decode u parameter:', err.message)
    return res.status(400).json({ error: 'Invalid u parameter' })
  }

  const download = req.query.dl === '1' || req.query.dl === 'true'
  const access = await mediaAccess(u, 'attachment', attachmentStore, options)
  if (req.aborted || res.destroyed) return
  const redirectPrivate = channel => res.redirect(307, `/content/media-${channel}/attachment-source?u=${encodeURIComponent(u)}${download ? '&dl=1' : ''}`)
  if (!options.privateChannel && access.privateChannel) return redirectPrivate(access.privateChannel)
  if (access.status !== 200) return res.status(access.status).json({ error: 'Attachment unavailable' })
  let got = access.stored ? await attachmentStore.getStream(u) : null

  if (!got) {
    // Slow path: self-heal by fetching and storing the original.
    // Single-flight: coalesce concurrent misses for the same URL.
    const key = `${options.privateChannel || 'public'}:${access.mayPersist === true}:${u}`
    let p = _inflight.get(key)
    if (!p) {
      const channel = channelFor(u)
      p = ingestAttachment(u, {
        slug: access.slug || access.source.slug || '',
        channel,
        allowPrivate: access.allowPrivate,
        persist: access.mayPersist === true,
        maxBytes: MAX_PUBLIC_MEDIA_BYTES,
        deps: { fetchImageResponse, safeFetch, resolveImageGithubToken, store: attachmentStore },
      }).finally(() => _inflight.delete(key))
      _inflight.set(key, p)
    }

    let result = { action: 'failed' }
    try {
      result = await p
    } catch (err) {
      // ingestAttachment propagates throws from fetchImageResponse (e.g. SSRF_BLOCKED,
      // network errors). Treat any throw as a fetch failure → 404.
      LOG.warn('[attachment-source] self-heal ingest threw:', err.message)
    }
    if (req.aborted || res.destroyed) return

    if (result.action === 'failed') {
      if (!options.privateChannel && access.fallbackChannel) return redirectPrivate(access.fallbackChannel)
      return res.status(404).json({ error: 'Attachment unavailable' })
    }

    got = result.action === 'fetched'
      ? { stream: Readable.from(result.buffer), mimeType: result.mimeType, filename: result.filename }
      : await attachmentStore.getStream(u)
    if (!got) return res.status(404).json({ error: 'Attachment unavailable' })
  }

  const filename = got.filename || String(u).split('/').pop() || 'file'
  const { contentType, disposition } = dispositionFor(
    got.mimeType || 'application/octet-stream',
    { download, filename }
  )

  res.setHeader('Content-Type', contentType)
  res.setHeader('Content-Disposition', disposition)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', options.privateChannel ? 'private, no-store' : 'public, max-age=3600')
  res.setHeader('Content-Security-Policy', MEDIA_CSP)
  res.setHeader('X-Content-Source', 'attachment-store')

  lease.pipe(got.stream, res, (err) => {
    LOG.warn('[attachment-source] stream error:', err.message)
    if (!res.headersSent) res.status(500).json({ error: 'Stream error' })
  })
}
