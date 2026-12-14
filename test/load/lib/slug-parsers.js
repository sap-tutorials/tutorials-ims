// test/load/lib/slug-parsers.js
// Pure payload extractors for k6 setup(). Kept k6-free so unit tests can
// verify catalog/hash/advocate parsing directly in Node/Vitest.
// NOTE: Keep syntax compatible with k6 0.51.0's bundled Babel/goja runtime
// (no object spread in literals).

/**
 * Extract servable tutorial slugs from /build/catalog, optionally intersected
 * with the published key map from /content/hashes.
 *
 * Canonical /build/catalog shape (srv/lib/build-catalog.js):
 *   { missions: [...], hierarchies: [...], tutorials: [ { slug, ... } ], ... }
 *
 * Canonical /content/hashes shape (srv/lib/content-store.js):
 *   { "<slug>": "<sha256>", ... }
 */
export function extractTutorialSlugs(catalogBody, hashesBody) {
  const rawTutorials =
    catalogBody && Array.isArray(catalogBody.tutorials) ? catalogBody.tutorials : [];

  const hasHashMap =
    hashesBody &&
    typeof hashesBody === 'object' &&
    !Array.isArray(hashesBody) &&
    Object.keys(hashesBody).length > 0;

  const seen = {};
  const slugs = [];

  for (let i = 0; i < rawTutorials.length; i++) {
    const t = rawTutorials[i];
    if (!t || typeof t.slug !== 'string') continue;
    const slug = t.slug.trim().toLowerCase();
    if (slug.length === 0) continue;
    if (Object.prototype.hasOwnProperty.call(seen, slug)) continue;
    if (hasHashMap && !Object.prototype.hasOwnProperty.call(hashesBody, slug)) {
      continue;
    }
    seen[slug] = true;
    slugs.push(slug);
  }

  return slugs;
}

/**
 * Extract advocate slugs that have a photo available for /api/advocates/:slug/photo.
 *
 * Canonical /api/advocates shape:
 *   { advocates: [ { slug, hasPhoto, ... } ] }
 */
export function extractAdvocateSlugs(advocatesBody) {
  const list = Array.isArray(advocatesBody)
    ? advocatesBody
    : advocatesBody && Array.isArray(advocatesBody.advocates)
      ? advocatesBody.advocates
      : [];

  const seen = {};
  const slugs = [];

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a || typeof a.slug !== 'string') continue;
    if (a.hasPhoto === false) continue;
    const slug = a.slug.trim();
    if (slug.length === 0) continue;
    if (Object.prototype.hasOwnProperty.call(seen, slug)) continue;
    seen[slug] = true;
    slugs.push(slug);
  }

  return slugs;
}
