// test/unit/attachment-source-endpoint.test.js
//
// Integration test for GET /content/attachment-source?u=<encoded-url>&dl=.
// Uses in-memory SQLite; no HANA binding required.
//
// Run: npx vitest run --project unit test/unit/attachment-source-endpoint.test.js
//
// NOTE: runs under the `unit` vitest project. It boots a full CAP server via
// cds.test('serve', '--project', '.', '--in-memory') — SQLite only, no cds bind/cf login.
//
// RED-BY-DESIGN until Task 11: the route GET /content/attachment-source is
// registered in srv/server.js at Task 11. All cases here will 404 at the
// router level (no matching route) until then. Do NOT register the route here.

import { describe, it, expect, beforeAll, vi } from 'vitest'
import cds from '@sap/cds'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// Never contact public GitHub if a catalog denial regresses.
const fetcher = require('../../packages/content/img-cdn-fetch.cjs')
const fetchImage = vi.spyOn(fetcher, 'fetchImageResponse').mockImplementation(async () => new Response('missing', { status: 404 }))

// Boot full CAP server in-memory (SQLite). cds.test registers its own
// beforeAll/afterAll hooks at this scope so all `it()` blocks run after boot.
const project = cds.test('serve', '--project', '.', '--in-memory')

// Loaded after cds.test registers hooks; actual store access happens inside
// function bodies (invoked in it() blocks, post-boot).
const store = require('../../srv/lib/attachment-store.cjs')

const base = '/content/attachment-source'
beforeAll(async () => {
  const { Tutorials, RepoCatalog } = cds.entities('com.sap.developers.ims')
  await INSERT.into(Tutorials).entries({ ID: cds.utils.uuid(), title: 'Media fixture', slug: 's',
    status: 'ACTIVE', visibility: 'LISTED', mdFileUrl: null })
  await INSERT.into(RepoCatalog).entries({ slug: 's', repo: 'r', owner: 'sap-tutorials', branch: 'main' })
})

describe('GET /content/attachment-source', () => {
  it.each(['attacker/r/main', 'sap-tutorials/r/unpublished-ref'])('does not proxy uncatalogued source %s', async source => {
    const url = `https://raw.githubusercontent.com/${source}/tutorials/s/big.zip`
    fetchImage.mockClear()
    await expect(project.get(`${base}?u=${encodeURIComponent(url)}`)).rejects.toMatchObject({ response: { status: 404 } })
    expect(fetchImage).not.toHaveBeenCalled()
  })
  it('streams a stored .txt inline (plain URL-encoded u=)', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/EX2.txt'
    await store.put(url, {
      buffer: Buffer.from('code'),
      mimeType: 'text/plain; charset=utf-8',
      contentHash: 'h',
      slug: 's',
      channel: 'prod',
      filename: 'EX2.txt',
    })
    const res = await project.get(`${base}?u=${encodeURIComponent(url)}`, {
      responseType: 'arraybuffer',
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/plain/)
    expect(res.headers['content-disposition']).toMatch(/^inline/)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
  })

  it('streams a stored .txt inline (base64url-encoded u=)', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/EX2.txt'
    await store.put(url, {
      buffer: Buffer.from('code'),
      mimeType: 'text/plain; charset=utf-8',
      contentHash: 'h3',
      slug: 's',
      channel: 'prod',
      filename: 'EX2.txt',
    })
    // Encode as base64url (no colons, WAF-safe)
    const b64 = Buffer.from(url).toString('base64url')
    const res = await project.get(`${base}?u=${b64}`, {
      responseType: 'arraybuffer',
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/plain/)
    expect(res.headers['content-disposition']).toMatch(/^inline/)
  })

  it('dl=1 forces attachment disposition (base64url u=)', async () => {
    const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/s/D2.txt'
    await store.put(url, {
      buffer: Buffer.from('x'),
      mimeType: 'text/plain; charset=utf-8',
      contentHash: 'h2',
      slug: 's',
      channel: 'prod',
      filename: 'D2.txt',
    })
    const b64 = Buffer.from(url).toString('base64url')
    const res = await project.get(`${base}?u=${b64}&dl=1`, {
      responseType: 'arraybuffer',
    })
    expect(res.headers['content-disposition']).toMatch(/^attachment/)
  })

  it('400 on missing u', async () => {
    await expect(project.get(base)).rejects.toMatchObject({ response: { status: 400 } })
  })

  it('404 on a miss that cannot self-heal (disallowed host)', async () => {
    // Use a host NOT in ATTACHMENT_HOSTS (raw.githubusercontent.com).
    // fetchImageResponse / safeFetch will throw SSRF_BLOCKED synchronously
    // (no network call) because example.invalid is not on the allowed-hosts set.
    // attachmentSourceHandler catches the throw and returns 404.
    const url = 'https://example.invalid/missing.txt'
    await expect(
      project.get(`${base}?u=${encodeURIComponent(url)}`)
    ).rejects.toMatchObject({ response: { status: 404 } })
  })
})
