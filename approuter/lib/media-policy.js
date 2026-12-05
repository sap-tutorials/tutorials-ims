'use strict'

const MEDIA_CSP = "sandbox; default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; img-src data:; style-src 'unsafe-inline'"
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/bmp'])
// Matches scripts/parsers/attachment-links.ts. Arbitrary executable/file
// extensions must not be published through the attachment endpoint.
const ATTACHMENT_EXTENSIONS = new Set(['txt', 'csv', 'json', 'md', 'sql', 'abap', 'properties', 'yaml', 'yml', 'xml', 'html', 'zip', 'pdf', 'war', 'jar', 'zargo', 'har'])

function parseMediaUrl(value, kind = 'image') {
  if (typeof value !== 'string' || value.length > 1024) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.hostname !== 'raw.githubusercontent.com' ||
        url.username || url.password || url.port || url.search || url.hash) return null
    const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
    if (parts.length < 4 || parts.some(part => !part || part === '.' || part === '..' || /[\\/%\x00-\x1f]/.test(part))) return null
    if (kind === 'image' && !/\.(png|jpe?g|webp|gif|avif|svg|ico|bmp)$/i.test(parts.at(-1))) return null
    if (kind === 'attachment' && !ATTACHMENT_EXTENSIONS.has(parts.at(-1).split('.').pop().toLowerCase())) return null
    return { url: url.toString(), owner: parts[0], repo: parts[1], ref: parts[2],
      slug: parts[3] === 'tutorials' && parts.length > 5 ? parts[4] : null,
      qa: parts[1].toLowerCase().endsWith('-contribution') }
  } catch { return null }
}

function safeImageType(type) {
  return IMAGE_TYPES.has(String(type || '').split(';')[0].trim().toLowerCase())
}

async function readMediaBody(response, maxBytes) {
  const tooLarge = () => Object.assign(new Error('Media response too large'), { upstreamStatus: 413 })
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel?.()
    throw tooLarge()
  }
  // Real fetch responses are read incrementally. The fallback supports the
  // lightweight fetch-compatible adapters used by existing callers/tests.
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > maxBytes) throw tooLarge()
    return buffer
  }
  const reader = response.body.getReader()
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxBytes) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, length)
  } finally { reader.releaseLock() }
}

module.exports = { MEDIA_CSP, ATTACHMENT_EXTENSIONS, parseMediaUrl, safeImageType, readMediaBody }
