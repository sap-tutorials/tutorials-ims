// srv/lib/chrome-shell.js
//
// Owns the __shell__ ContentFiles BLOB lifecycle for catalog pages:
// - Load lazily on first use
// - Cache parsed { before, after } halves keyed by ContentManifest.version
// - Compose full HTML by splicing a body string + page-meta into the chrome
//
// The shell itself is produced by Hugo's `_shell` layout (a one-page layout
// emitting baseof.html chrome around a single <!-- MAIN --> marker), then
// shipped as ContentFiles slug "__shell__" via scripts/publish-content.ts.
//
// Failure handling: if the shell is missing or malformed, the caller in
// content-store.js falls back to a minimal stripped shell so a broken publish
// never 500s catalog requests.

import cds from '@sap/cds';
import { gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { isDeltaRead } from '@tutorials/core/content-delta-flags.js';
import { formatSmTechIds } from '@tutorials/core/semaphore-tags.js';

const SHELL_SLUG = '__shell__';
const MARKER = '<!-- MAIN -->';

export class ShellMarkerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ShellMarkerError';
  }
}

// Pure: split a shell HTML string on <!-- MAIN -->. Throws on missing or
// duplicated marker so a malformed publish surfaces immediately.
export function parseShell(html) {
  const idx = html.indexOf(MARKER);
  if (idx === -1) {
    throw new ShellMarkerError(`shell missing ${MARKER}`);
  }
  const second = html.indexOf(MARKER, idx + MARKER.length);
  if (second !== -1) {
    throw new ShellMarkerError(`shell has duplicate ${MARKER}`);
  }
  return {
    before: html.slice(0, idx),
    after: html.slice(idx + MARKER.length),
  };
}

const escapeAttr = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// Public origin every composed page canonicalises to. The _shell BLOB bakes
// canonical/og:url pointing at /_shell/ (the utility Hugo page the chrome is
// sliced from), so composeShell must rewrite them per page. Matches the
// baseURL Hugo uses for real pages' canonical hrefs and the head-jsonld base.
const CANONICAL_ORIGIN = 'https://developers.sap.com';

// Every composeShell-rendered page (concept, concepts-index, group, mission)
// is public, indexable content — but the _shell page is `robotsNoIndex: true`,
// so its baked `<meta name=robots content="noindex, nofollow">` leaks onto all
// of them (verified live 2026-08-14, #1795). Force the indexable directive,
// byte-identical to hugo/layouts/partials/head-meta.html so composed pages
// match Hugo-baked ones.
const INDEXABLE_ROBOTS =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

// Derive the public canonical URL for a composed page from its page-meta.
// `meta.canonicalUrl` overrides; otherwise keyed on `meta.kind` (the four
// composeShell call sites). Unknown kinds return null so the shell's baked
// value is left untouched rather than replaced with a wrong URL.
// group/mission slugs are already prefixed (`group-…`/`mission-…`) and served
// under /tutorials/; concept slugs are bare and served under /concepts/.
export function canonicalUrlFor(meta) {
  if (meta.canonicalUrl) return meta.canonicalUrl;
  const slug = String(meta.slug ?? '');
  switch (meta.kind) {
    case 'concept':        return `${CANONICAL_ORIGIN}/concepts/${slug}/`;
    case 'concepts-index': return `${CANONICAL_ORIGIN}/concepts/`;
    case 'group':
    case 'mission':        return `${CANONICAL_ORIGIN}/tutorials/${slug}/`;
    // #1914: puzzle solver pages served dynamically from CAP at /puzzles/<slug>/.
    case 'puzzle':         return `${CANONICAL_ORIGIN}/puzzles/${slug}/`;
    // #1914 follow-up: the /puzzles/ section index (also CAP-served).
    case 'puzzles-index':  return `${CANONICAL_ORIGIN}/puzzles/`;
    // tag-tree-topics: topics section index and individual topic pages.
    case 'topics-index':   return `${CANONICAL_ORIGIN}/topics/`;
    case 'topic':          return `${CANONICAL_ORIGIN}/topics/${slug}/`;
    // channels-hub Phase 2: per-channel detail pages served from CAP at
    // /channels/<slug>/ (approuter catch-all → /content/channels/:slug).
    case 'channel':        return `${CANONICAL_ORIGIN}/channels/${slug}/`;
    default:               return null;
  }
}

// #1808: the sliced chrome still carries the _shell page's own BreadcrumbList
// JSON-LD (a full Home → _shell trail), which leaks into every composed page's
// structured data. Rebuild it from page-meta, mirroring the trail
// hugo/layouts/partials/head-jsonld.html emits for real pages: group/mission
// live under /tutorials/, concepts under /concepts/. Returns a JSON string, or
// null for an unknown kind (composeShell then leaves the baked block alone,
// matching the canonical/og:url guard). `<` is escaped to < so a title
// containing `</script>` can never break out of the ld+json block.
export function buildBreadcrumbJsonLd(meta, canonicalUrl) {
  const crumbs = [{ name: 'Home', item: `${CANONICAL_ORIGIN}/` }];
  const leaf = String(meta.title ?? '');
  switch (meta.kind) {
    case 'group':
    case 'mission':
      crumbs.push({ name: 'Tutorials', item: `${CANONICAL_ORIGIN}/tutorials/` });
      crumbs.push({ name: leaf, item: canonicalUrl });
      break;
    case 'concept':
      crumbs.push({ name: 'Concepts', item: `${CANONICAL_ORIGIN}/concepts/` });
      crumbs.push({ name: leaf, item: canonicalUrl });
      break;
    case 'concepts-index':
      crumbs.push({ name: 'Concepts', item: `${CANONICAL_ORIGIN}/concepts/` });
      break;
    // #1914: puzzle pages. Now that the /puzzles/ section index is a served
    // page (CAP-rendered), the trail is Home → Puzzles → <puzzle title>,
    // mirroring the concepts trail. Returning a trail here (rather than null)
    // also prevents the baked _shell breadcrumb from leaking onto the page.
    case 'puzzle':
      crumbs.push({ name: 'Puzzles', item: `${CANONICAL_ORIGIN}/puzzles/` });
      crumbs.push({ name: leaf, item: canonicalUrl });
      break;
    case 'puzzles-index':
      crumbs.push({ name: 'Puzzles', item: `${CANONICAL_ORIGIN}/puzzles/` });
      break;
    // tag-tree-topics: topics section index and individual topic pages.
    case 'topics-index':
      crumbs.push({ name: 'Topics', item: `${CANONICAL_ORIGIN}/topics/` });
      break;
    case 'topic':
      crumbs.push({ name: 'Topics', item: `${CANONICAL_ORIGIN}/topics/` });
      crumbs.push({ name: leaf, item: canonicalUrl });
      break;
    // channels-hub Phase 2: Home → Channels → <channel name>. Returning a
    // trail (not null) also blocks the baked _shell breadcrumb from leaking.
    case 'channel':
      crumbs.push({ name: 'Channels', item: `${CANONICAL_ORIGIN}/channels/` });
      crumbs.push({ name: leaf, item: canonicalUrl });
      break;
    default:
      return null;
  }
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem', position: i + 1, name: c.name, item: c.item,
    })),
  };
  return JSON.stringify(payload).replace(/</g, '\\u003c');
}

// Pure: compose full HTML from parsed shell halves + body + page meta.
// Rewrites the _shell placeholders the sliced chrome carries so each composed
// page emits its own SEO head: <html data-page-*>, <title>, <meta description>,
// <meta robots>, <link canonical>, and the og:/twitter: title/description/url
// tags. Everything else in the chrome is preserved verbatim.
//
// The published _shell BLOB is produced by Hugo's production minifier, which
// strips quotes around single-token attribute values (data-page-kind="generic"
// becomes data-page-kind=generic) and empty values (data-page-slug="" becomes
// data-page-slug). The substitution patterns below therefore tolerate quoted,
// single-quoted, and unquoted/empty forms — matching on quoted-only silently
// no-ops on the minified shell, leaving group/mission pages stamped with the
// placeholder kind 'generic' and title '_shell' (#1291). A non-matching
// .replace() is a harmless no-op, so shells lacking a given tag (e.g. the
// minimal test shell) pass through unchanged.
export function composeShell({ before, after }, bodyHtml, meta) {
  const kind  = escapeAttr(meta.kind);
  const slug  = escapeAttr(meta.slug);
  const title = escapeAttr(meta.title);
  const desc  = escapeAttr(meta.description ?? '');
  const url   = canonicalUrlFor(meta);
  const urlAttr = url ? escapeAttr(url) : null;

  // Matches `name="v"`, `name='v'`, `name=v`, or bare `name` (empty minified
  // value). The value alternation is ordered longest-first so the unquoted
  // branch doesn't shadow the quoted ones.
  const attr = (name) =>
    new RegExp(`${name}(?:="[^"]*"|='[^']*'|=[^\\s>]*)?`);

  // A `<meta {attr}={target} content="…">` tag whose {attr} value may be
  // quoted, single-quoted, or unquoted (minified). `content` is always quoted
  // in the shell (its values carry spaces/punctuation the minifier can't strip).
  const metaTag = (attrName, target) =>
    new RegExp(`<meta ${attrName}=(?:"${target}"|'${target}'|${target}) content="[^"]*">`);

  let patchedBefore = before
    .replace(attr('data-page-kind'), `data-page-kind="${kind}"`)
    .replace(attr('data-page-slug'), `data-page-slug="${slug}"`)
    .replace(attr('data-page-title'), `data-page-title="${title}"`)
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(
      metaTag('name', 'description'),
      `<meta name="description" content="${desc}">`,
    )
    // Utility-page noindex → indexable (#1795).
    .replace(
      metaTag('name', 'robots'),
      `<meta name="robots" content="${INDEXABLE_ROBOTS}">`,
    )
    // Social-card title/description leak `_shell` / the site-default text.
    .replace(metaTag('property', 'og:title'), `<meta property="og:title" content="${title}">`)
    .replace(metaTag('name', 'twitter:title'), `<meta name="twitter:title" content="${title}">`);

  // og:/twitter: description only when we have a real one — otherwise leave the
  // baked site-default description (better than an empty social card).
  if (desc) {
    patchedBefore = patchedBefore
      .replace(metaTag('property', 'og:description'), `<meta property="og:description" content="${desc}">`)
      .replace(metaTag('name', 'twitter:description'), `<meta name="twitter:description" content="${desc}">`);
  }

  // canonical + og:url — only when we can derive the real URL, so an unknown
  // page kind never gets stamped with a wrong canonical.
  if (urlAttr) {
    patchedBefore = patchedBefore
      .replace(
        /<link rel=(?:"canonical"|'canonical'|canonical) href=(?:"[^"]*"|'[^']*'|[^\s>]*)\s*\/?>/,
        `<link rel="canonical" href="${urlAttr}">`,
      )
      .replace(metaTag('property', 'og:url'), `<meta property="og:url" content="${urlAttr}">`);
  }

  // #1808 residual: rewrite the visible embed-bar title (embed=minimal header)
  // away from the baked `_shell`. Tolerates quoted/unquoted class + any inner
  // text; `title` is already HTML-escaped above.
  patchedBefore = patchedBefore.replace(
    /<span class=(?:"embed-bar__title"|'embed-bar__title'|embed-bar__title)>[^<]*<\/span>/,
    `<span class="embed-bar__title">${title}</span>`,
  );

  // #1808 residual: rebuild the BreadcrumbList JSON-LD so the composed page
  // carries its own trail, not the _shell page's. Targets only the ld+json
  // block containing "@type":"BreadcrumbList" — a second (Organization/WebSite)
  // ld+json block in the shell is left untouched. Skipped for unknown kinds.
  const breadcrumb = buildBreadcrumbJsonLd(meta, url);
  if (breadcrumb) {
    patchedBefore = patchedBefore.replace(
      /<script type=(?:"application\/ld\+json"|application\/ld\+json)>\{[^<]*"@type":"BreadcrumbList"[^<]*\}<\/script>/,
      `<script type="application/ld+json">${breadcrumb}</script>`,
    );
  }

  // sm_tech_ids restoration: opt-in per caller (meta.smTechIds). Insert one
  // meta immediately after the (already-rewritten) description meta so the
  // crawler finds it in <head>. Idempotent: strip any pre-existing tag first
  // (defensive against re-compose). No-op when the caller doesn't opt in.
  if (Array.isArray(meta.smTechIds) && meta.smTechIds.length) {
    const smContent = escapeAttr(formatSmTechIds(meta.smTechIds));
    if (smContent) {
      patchedBefore = patchedBefore
        .replace(/<meta name="sm_tech_ids" content="[^"]*">/g, '')
        .replace(
          /<meta name="description" content="[^"]*">/,
          (m) => `${m}<meta name="sm_tech_ids" content="${smContent}">`,
        );
    }
  }

  return `${patchedBefore}${bodyHtml}${after}`;
}

// Stateful loader. Reads the active shell from ContentCurrent (when Option B
// read is active) or ContentFiles once per manifest version and caches the
// parsed halves. Exported as a factory so content-store.js and other callers
// can pass in their already-bound namespace + getActiveVersion.
//
// #3595: derive default HANA table names from `namespace` when callers omit
// `hanaTableName` / `hanaCurrentTableName`. Previously, callers that omitted
// `hanaCurrentTableName` silently disabled Option B `ContentCurrent` reads and
// returned `null` whenever the latest ACTIVE version was sparse (e.g. a
// zero-Hugo webhook publish with `CONTENT_DELTA_SKIP_CARRY_FORWARD=true`).
export function createShellLoader({ namespace, hanaTableName, hanaCurrentTableName, getActiveVersion }) {
  let cached = null;  // { version, parsed }
  const resolveFilesTable = typeof hanaTableName === 'function'
    ? hanaTableName
    : () => `${namespace.replace(/\./g, '_').toUpperCase()}_CONTENTFILES`;
  const resolveCurrentTable = typeof hanaCurrentTableName === 'function'
    ? hanaCurrentTableName
    : () => `${namespace.replace(/\./g, '_').toUpperCase()}_CONTENTCURRENT`;

  async function drainContent(b) {
    if (!b) return null;
    if (b instanceof Readable) {
      const chunks = [];
      for await (const c of b) chunks.push(c);
      return Buffer.concat(chunks);
    }
    if (typeof b.read === 'function') {
      return new Promise((resolve, reject) => {
        const chunks = [];
        b.on('data', c => chunks.push(c));
        b.on('end', () => resolve(Buffer.concat(chunks)));
        b.on('error', reject);
      });
    }
    return b;
  }

  async function readShellFromFiles(version) {
    const { ContentFiles } = cds.entities(namespace);
    const db = await cds.connect.to('db');
    const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
    if (isHana) {
      const [row] = await db.run(
        `SELECT TOP 1 "CONTENT" FROM "${resolveFilesTable()}" WHERE "SLUG" = ? AND "VERSION" = ?`,
        [SHELL_SLUG, version],
      );
      return row?.CONTENT ?? null;
    }
    const row = await SELECT.one.from(ContentFiles).where({ slug: SHELL_SLUG, version }).columns('content');
    return drainContent(row?.content ?? null);
  }

  async function readShellFromCurrent() {
    const { ContentCurrent } = cds.entities(namespace);
    if (!ContentCurrent) return null;
    const db = await cds.connect.to('db');
    const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
    if (isHana) {
      const [row] = await db.run(
        `SELECT TOP 1 "CONTENT" FROM "${resolveCurrentTable()}" WHERE "SLUG" = ?`,
        [SHELL_SLUG],
      );
      return row?.CONTENT ?? null;
    }
    const row = await SELECT.one.from(ContentCurrent).where({ slug: SHELL_SLUG }).columns('content');
    return drainContent(row?.content ?? null);
  }

  async function loadShellBlob(version) {
    // Option B: prefer the mutable ContentCurrent when the read flag is on, with
    // a per-slug fallback to the legacy version-pinned ContentFiles snapshot.
    let buf = isDeltaRead() ? await readShellFromCurrent() : null;
    if (!buf) buf = await readShellFromFiles(version);
    if (!buf) return null;
    return gunzipSync(buf).toString('utf-8');
  }

  async function get() {
    const version = await getActiveVersion();
    if (version === null) return null;
    if (cached && cached.version === version) return { ...cached.parsed, version };
    const html = await loadShellBlob(version);
    if (!html) return null;
    const parsed = parseShell(html);
    cached = { version, parsed };
    return { ...parsed, version };
  }

  // Publish-phase helper (#3595): prefer a freshly-appended `__shell__` in the
  // open PUBLISHING session (so server-side render phases compose with the new
  // session's chrome even on a cold DB or when the prior ACTIVE version is
  // sparse), falling back to the active shell (`ContentCurrent` → `ContentFiles`).
  // Mirrors `load_effective_shell` in `tutorials-publisher-rs`.
  async function getForSession(sessionId) {
    if (sessionId) {
      const { ContentManifest } = cds.entities(namespace);
      const [session] = await SELECT.from(ContentManifest)
        .where({ sessionId, status: 'PUBLISHING' })
        .columns('version');
      if (session?.version != null) {
        const buf = await readShellFromFiles(session.version);
        if (buf) {
          const html = gunzipSync(buf).toString('utf-8');
          const parsed = parseShell(html);
          return { ...parsed, version: session.version };
        }
      }
    }
    return get();
  }

  return {
    // Returns { before, after, version } or null if unavailable.
    get,
    getForSession,
    invalidate() { cached = null; },
  };
}
