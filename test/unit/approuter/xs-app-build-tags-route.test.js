// test/unit/approuter/xs-app-build-tags-route.test.js
//
// GET /build/tags and GET /build/tag-semaphore are anonymous Express handlers
// in srv/server.js. Approuter's /build/(...) prefix whitelist must route both
// to srv-api with authenticationType "none" rather than letting them fall
// through to the static localDir catch-all (which returns 404).

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const xsApp = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../approuter/xs-app.json'), 'utf8'),
)

function firstMatchingRoute(url) {
  return xsApp.routes.find((r) => typeof r.source === 'string' && new RegExp(r.source).test(url))
}

describe('approuter /build/tags and /build/tag-semaphore routes', () => {
  it.each([
    '/build/tags',
    '/build/tags?format=json',
    '/build/tag-semaphore',
    '/build/tag-semaphore?foo=1',
  ])('routes %s anonymously to srv-api (not static localDir)', (url) => {
    const route = firstMatchingRoute(url)
    expect(route, `no matching route for ${url}`).toBeTruthy()
    expect(route.authenticationType).toBe('none')
    expect(route.destination).toBe('srv-api')
    expect(route.localDir).toBeUndefined()
  })

  it('keeps the /build/(...) proxy route as an explicit whitelist (unknown /build/* does not match it)', () => {
    const buildProxy = xsApp.routes.find(
      (r) => typeof r.source === 'string' && r.source.startsWith('^/build/('),
    )
    expect(buildProxy).toBeTruthy()
    expect(new RegExp(buildProxy.source).test('/build/unknown-internal-endpoint')).toBe(false)
  })
})
