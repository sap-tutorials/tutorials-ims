// srv/lib/image-ingest-handler.js
//
// Express handler for POST /content/image?u=<encoded-source-url>&slug=&channel=
//
// Accepts the raw image BYTES in the request body (Content-Type = the image's
// mime type) and writes them to image-store. This is the "push" counterpart to
// the fetch-based self-heal in image-source-handler.js.
//
// CI/backfill can preload fetched originals through this push endpoint.
// Runtime store-miss self-healing and the approuter GitHub fallback use
// anonymous-first fetching with scoped App tokens for private sources (#3217).
//
// Registered in srv/server.js as:
//   app.post('/content/image', contentAuthMiddleware,
//            express.raw({ type: '*/*', limit: '25mb' }), imageIngestHandler)
//
// Auth: CONTENT_API_KEY via contentAuthMiddleware (same as /content/publish).

import cds from '@sap/cds'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { channelFor } from './image-warm-utils.js'

const require = createRequire(import.meta.url)
const imageStore = require('./image-store.cjs')
const { parseMediaUrl, safeImageType } = require('./media-policy.cjs')

const LOG = cds.log('image-ingest')

// Mirror of the ingest cap so a client can't push an oversized blob past the
// 25 MB body limit express.raw already enforces (defensive, cheap).
const MAX_IMAGE_BYTES = Number(process.env.IMG_MAX_BYTES) || 25 * 1024 * 1024

/**
 * POST /content/image — persist client-supplied image bytes.
 *
 * 200 — { action: 'stored' | 'unchanged', contentHash }
 * 400 — missing `u`, empty body, or oversized.
 * 500 — store write failed.
 */
export async function imageIngestHandler(req, res) {
  const u = req.query.u
  if (!u) return res.status(400).json({ error: 'Missing u parameter' })
  const source = parseMediaUrl(u, 'image')
  if (!source) return res.status(400).json({ error: 'Invalid image source' })

  const buffer = req.body
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return res.status(400).json({ error: 'Empty body' })
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    return res.status(400).json({ error: 'Image too large' })
  }

  const slug = typeof req.query.slug === 'string' ? req.query.slug : source.slug || ''
  const channel = typeof req.query.channel === 'string' && req.query.channel
    ? req.query.channel
    : channelFor(u)
  const mimeType = req.get('content-type') || 'application/octet-stream'
  if (!['prod', 'qa'].includes(channel) || channel !== channelFor(u) ||
      source.slug && slug !== source.slug) return res.status(400).json({ error: 'Invalid media channel or slug' })
  if (!safeImageType(mimeType)) return res.status(415).json({ error: 'Unsupported image type' })
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex')
  // force=1 bypasses the hash dedup and always re-stores. Needed to heal
  // "orphaned" rows — metadata + matching hash present but content missing/
  // unretrievable (e.g. from an earlier put that inserted metadata then threw
  // before the object persisted). Without force those never re-store because
  // the unchanged short-circuit trusts the hash match. put() removes-then-
  // inserts, so a forced re-store cleans the orphan.
  const force = req.query.force === '1' || req.query.force === 'true'

  try {
    if (!force) {
      const existing = await imageStore.head(u)
      if (existing.exists && existing.contentHash === contentHash && existing.slug === slug && existing.channel === channel) {
        return res.status(200).json({ action: 'unchanged', contentHash })
      }
    }
    await imageStore.put(u, { buffer, mimeType, contentHash, slug, channel, byteSize: buffer.length })
    return res.status(200).json({ action: 'stored', contentHash })
  } catch (err) {
    LOG.error('[image-ingest] store put failed for', u, '-', err.message)
    return res.status(500).json({ error: 'store write failed' })
  }
}
