'use strict'
const crypto = require('node:crypto')
const IMG_CDN_HOSTS = new Set(['raw.githubusercontent.com'])
const MAX_IMAGE_BYTES = Number(process.env.IMG_MAX_BYTES) || 25 * 1024 * 1024  // 25 MB default

async function ingestImage(sourceUrl, { slug, channel, deps, allowPrivate = false, persist = true, maxBytes = MAX_IMAGE_BYTES }) {
  const { fetchImageResponse, safeFetch, resolveImageGithubToken, store,
          hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex') } = deps
  let host
  try { host = new URL(sourceUrl).hostname } catch { return { action: 'failed', status: 400 } }

  const res = await fetchImageResponse(sourceUrl, {
    safeFetch, resolveImageGithubToken, host, allowedHosts: IMG_CDN_HOSTS,
    timeoutMs: 12000, maxRetries: 2, allowPrivate,
  })
  if (!res.ok) {
    try { await res.body?.cancel?.() } catch { /* best-effort connection cleanup */ }
    return { action: 'failed', status: res.status }
  }
  const { safeImageType, readMediaBody } = require('./media-policy.cjs')
  if (!safeImageType(res.headers.get('content-type'))) {
    try { await res.body?.cancel?.() } catch { /* best-effort connection cleanup */ }
    return { action: 'failed', status: 415 }
  }

  let buffer
  try { buffer = await readMediaBody(res, maxBytes) }
  catch (err) { if (err.upstreamStatus === 413) return { action: 'failed', status: 413 }; throw err }
  const mimeType = res.headers.get('content-type')
  if (!persist) return { action: 'fetched', buffer, mimeType }

  const contentHash = hash(buffer)
  const existing = await store.head(sourceUrl)
  if (existing.exists && existing.contentHash === contentHash) {
    return { action: 'unchanged', contentHash }
  }
  await store.put(sourceUrl, { buffer, mimeType, contentHash, slug, channel })
  return { action: 'stored', contentHash, mimeType }
}

module.exports = { ingestImage }
