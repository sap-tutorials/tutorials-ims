// Legacy AEM & Hugo catalog-URL normalization (group / mission pages).
//
// Two historical URL shapes are normalized here:
//   1. Legacy AEM dot-delimited item pages at the site root:
//        /group.<slug>.html      → /tutorials/group-<slug>
//        /mission.<slug>.html    → /tutorials/mission-<slug>
//   2. Pre-SSR Hugo directory paths (replaced by server-side catalog rendering):
//        /missions               → /tutorial-navigator/?type=mission
//        /missions/              → /tutorial-navigator/?type=mission
//        /missions/<slug>[/]     → /tutorials/mission-<slug>
//        /groups                 → /tutorial-navigator/?type=group
//        /groups/                → /tutorial-navigator/?type=group
//        /groups/<slug>[/]       → /tutorials/group-<slug>
//
// The current app serves group and mission pages DB-rendered under
// /tutorials/group-<slug> and /tutorials/mission-<slug> (see
// content-store.js serveHandler, which also owns slug rename-redirects and the
// published-page 404). No Hugo static folder exists for them, so the generic
// `*.html → */` catch-all in server.js never fires.
//
// Pure function, no I/O — unit-tested in test/unit. Approuter-native CJS
// (like bearer-auth.js / safe-fetch.js); NOT copied from srv/lib.

'use strict'

// Site-root dot-form: /(group|mission).<slug>.html  (case-insensitive).
// The slug capture stops at the trailing `.html`, and rejects `/ ? #` so a
// deeper path or query can't leak into the slug.
const LEGACY_CATALOG_RE = /^\/(group|mission)\.([^/?#]+)\.html$/i

// Pre-SSR directory index: /missions[/] or /groups[/] (case-insensitive).
const LEGACY_INDEX_RE = /^\/(group|mission)s\/?$/i

// Pre-SSR directory item: /missions/<slug>[.html][/] or /groups/<slug>[.html][/].
// Optional redundant `mission-` / `group-` prefix is stripped if present.
const LEGACY_DIR_ITEM_RE = /^\/(group|mission)s\/([^/?#]+?)(?:\.html)?\/?$/i

// Canonical slug shape enforced by content-store.js VALID_SLUG. Guard here so
// a legacy slug that can't be canonical (e.g. an embedded dot) is left for the
// normal 404 path instead of 301-ing into a guaranteed miss.
const VALID_SLUG = /^[a-z0-9][a-z0-9-]*$/

function appendQuery(target, query) {
  if (!query) return target
  return target.includes('?') ? `${target}&${query.slice(1)}` : `${target}${query}`
}

/**
 * Normalize a legacy catalog URL to its canonical app path.
 *
 * - `/group.<slug>.html`   → `/tutorials/group-<slug>`
 * - `/mission.<slug>.html` → `/tutorials/mission-<slug>`
 * - `/missions[/]`         → `/tutorial-navigator/?type=mission`
 * - `/groups[/]`           → `/tutorial-navigator/?type=group`
 * - `/missions/<slug>[/]`  → `/tutorials/mission-<slug>`
 * - `/groups/<slug>[/]`    → `/tutorials/group-<slug>`
 *
 * The slug is lowercased to match the canonical lowercase keys; serveHandler
 * would 301 a mixed-case slug to lowercase anyway, so collapsing that hop here
 * avoids a redirect chain. The query string is preserved.
 *
 * @param {string} url - path-only URL, e.g. '/group.foo.html?utm=x'
 * @returns {string | null} canonical path, or null if not a legacy catalog URL
 */
function normalizeLegacyCatalogUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return null

  const qIdx = url.indexOf('?')
  const pathname = qIdx === -1 ? url : url.slice(0, qIdx)
  const query = qIdx === -1 ? '' : url.slice(qIdx)

  const mDot = pathname.match(LEGACY_CATALOG_RE)
  if (mDot) {
    const kind = mDot[1].toLowerCase() // 'group' | 'mission'
    const slug = mDot[2].toLowerCase()
    if (!VALID_SLUG.test(slug)) return null
    return appendQuery(`/tutorials/${kind}-${slug}`, query)
  }

  const mIdx = pathname.match(LEGACY_INDEX_RE)
  if (mIdx) {
    const kind = mIdx[1].toLowerCase() // 'group' | 'mission'
    return appendQuery(`/tutorial-navigator/?type=${kind}`, query)
  }

  const mDir = pathname.match(LEGACY_DIR_ITEM_RE)
  if (mDir) {
    const kind = mDir[1].toLowerCase() // 'group' | 'mission'
    let slug = mDir[2].toLowerCase()
    const prefix = `${kind}-`
    if (slug.startsWith(prefix) && slug.length > prefix.length) {
      slug = slug.slice(prefix.length)
    }
    if (!VALID_SLUG.test(slug)) return null
    return appendQuery(`/tutorials/${kind}-${slug}`, query)
  }

  return null
}

module.exports = { normalizeLegacyCatalogUrl }
