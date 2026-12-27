'use strict'
const crypto = require('node:crypto')
const { extToMime } = require('./attachment-mime.cjs')
const ATTACHMENT_HOSTS = new Set(['raw.githubusercontent.com'])
const MAX_BYTES = Number(process.env.ATTACHMENT_MAX_BYTES) || 25 * 1024 * 1024

async function ingestAttachment(sourceUrl, { slug, channel, deps, allowPrivate = false, persist = true, maxBytes = MAX_BYTES }) {
  const { fetchImageResponse, safeFetch, resolveImageGithubToken, store,
          hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex') } = deps
  let host
  try { host = new URL(sourceUrl).hostname } catch { return { action: 'failed', status: 400 } }

  const res = await fetchImageResponse(sourceUrl, {
    safeFetch, resolveImageGithubToken, host, allowedHosts: ATTACHMENT_HOSTS, timeoutMs: 12000, maxRetries: 2, allowPrivate,
  })
  if (!res.ok) {
    try { await res.body?.cancel?.() } catch { /* best-effort connection cleanup */ }
    return { action: 'failed', status: res.status }
  }

  let buffer
  try { buffer = await require('./media-policy.cjs').readMediaBody(res, maxBytes) }
  catch (err) { if (err.upstreamStatus === 413) return { action: 'failed', status: 413 }; throw err }

  // GitHub serves most text attachments as text/plain; trust a specific content-type,
  // otherwise derive from the extension so .json/.csv/.pdf get correct types.
  const ct = res.headers.get('content-type') || ''
  const mimeType = (ct && ct !== 'application/octet-stream') ? ct : extToMime(sourceUrl)
  const filename = sourceUrl.split('/').pop()
  if (!persist) return { action: 'fetched', buffer, mimeType, filename }
  const contentHash = hash(buffer)
  const existing = await store.head(sourceUrl)
  if (existing.exists && existing.contentHash === contentHash) return { action: 'unchanged', contentHash }
  await store.put(sourceUrl, { buffer, mimeType, contentHash, slug, channel, filename })
  return { action: 'stored', contentHash, mimeType }
}

module.exports = { ingestAttachment }
