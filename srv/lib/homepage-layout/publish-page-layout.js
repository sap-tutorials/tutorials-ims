// srv/lib/homepage-layout/publish-page-layout.js
//
// Publishes a validated HomepageLayoutDocument live (< 1s):
//   1. On `verb-*` workspaces, transactionally syncs canonical `verb-canonical-shelf`
//      edits into `HomepageShelves` via `handleCurateHomepageShelves` so Row 2
//      (`verb-spine`), Row 7 (`directory-footer`), `homepage-personalizer`, and
//      `scripts/check-verb-shelves.cjs` stay 100% consistent.
//   2. Resolves dynamic shelves, cards, verb/shelf definitions, and renders
//      zero-React SSR HTML via `renderHomepageLayoutHtml(doc, renderOpts)`.
//   3. Embeds the rendered `<article>` into the portal HTML shell (preserving
//      head/nav/footer/CSS/island scripts from `ContentCurrent`, `ContentFiles`,
//      or `srv/page-fallback/page-<name>.html`, with a clean minimal HTML5
//      fallback in SQLite unit tests).
//   4. Gzips and upserts the BLOB into `ContentCurrent` + `ContentFiles` under
//      `page-index` or `page-<verb>`, invalidates `cds-caching` tag `page-<name>`
//      and in-process content cache.
//   5. Triggers debounced `catalog-only` rebuild and emits a `BtpAuditLog` event.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import cds from '@sap/cds';
import {
  PAGE_WORKSPACE_BY_SLUG,
  escapeHtml,
  renderHomepageLayoutHtml,
} from './_pkg.js';
import { resolveCardsForDocument } from './curation-search.js';
import { resolveDynamicShelvesForDocument } from './dynamic-shelf-resolver.js';
import { handleCurateHomepageShelves } from '../admin-curation-tools.js';
import { invalidateContentCache, toBuffer } from '../content-store.js';
import { scheduleRebuild as realScheduleRebuild } from '../rebuild-trigger.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('homepage-layout-publish');

const VALID_HOMEPAGE_SHELF_BADGES = new Set(['NEW', 'UPDATED', 'HIDDEN_GEM', 'THIRD_PARTY']);

/**
 * Map a workspace pageSlug ('home' | 'verb-learn' | ...) to its canonical
 * ContentCurrent / ContentFiles page key ('page-index' | 'page-learn' | ...).
 */
export function pageKeyForWorkspaceSlug(pageSlug) {
  const ws = PAGE_WORKSPACE_BY_SLUG[pageSlug];
  if (!ws) {
    throw new Error(`Unsupported workspace pageSlug: ${pageSlug}`);
  }
  return ws.pageKey;
}

/**
 * Reads an existing HTML shell for `pageKey` from `ContentCurrent`, `ContentFiles`,
 * or `srv/page-fallback/<pageKey>.html` (never selecting HANA BLOBs alongside
 * metadata in one CDS QL query).
 */
async function readExistingPageShell(runner, pageKey) {
  const lcKey = pageKey.toLowerCase();
  const { ContentCurrent, ContentFiles, ContentManifest } = cds.entities(NS);
  const isHana =
    runner?.options?.kind === 'hana' || runner?.constructor?.name === 'HANAService';

  // 1. ContentCurrent
  if (ContentCurrent) {
    try {
      let buf;
      if (isHana) {
        const [row] = await runner.run(
          'SELECT TOP 1 "CONTENT" FROM "COM_SAP_DEVELOPERS_IMS_CONTENTCURRENT" WHERE "SLUG" = ?',
          [lcKey],
        );
        buf = row?.CONTENT != null ? await toBuffer(row.CONTENT) : null;
      } else {
        const row = await runner.run(
          SELECT.one.from(ContentCurrent).columns('content').where({ slug: lcKey }),
        );
        buf = row?.content != null ? await toBuffer(row.content) : null;
      }
      if (Buffer.isBuffer(buf) && buf.length > 0) {
        return gunzipSync(buf).toString('utf8');
      }
    } catch (err) {
      LOG.warn(`[shell] ContentCurrent read failed for ${lcKey}: ${err?.message ?? err}`);
    }
  }

  // 2. Active ContentFiles snapshot
  if (ContentFiles && ContentManifest) {
    try {
      const manifest = await runner.run(
        SELECT.one
          .from(ContentManifest)
          .columns('version')
          .where({ status: 'ACTIVE' })
          .orderBy({ version: 'desc' }),
      );
      if (manifest?.version != null) {
        let buf;
        if (isHana) {
          const [row] = await runner.run(
            'SELECT TOP 1 "CONTENT" FROM "COM_SAP_DEVELOPERS_IMS_CONTENTFILES" WHERE "SLUG" = ? AND "VERSION" = ?',
            [lcKey, manifest.version],
          );
          buf = row?.CONTENT != null ? await toBuffer(row.CONTENT) : null;
        } else {
          const row = await runner.run(
            SELECT.one
              .from(ContentFiles)
              .columns('content')
              .where({ slug: lcKey, version: manifest.version }),
          );
          buf = row?.content != null ? await toBuffer(row.content) : null;
        }
        if (Buffer.isBuffer(buf) && buf.length > 0) {
          return gunzipSync(buf).toString('utf8');
        }
      }
    } catch (err) {
      LOG.warn(`[shell] ContentFiles read failed for ${lcKey}: ${err?.message ?? err}`);
    }
  }

  // 3. Baked srv/page-fallback/<pageKey>.html
  const fallbackCandidates = [
    resolve(process.cwd(), 'srv', 'page-fallback', `${lcKey}.html`),
    join(cds.root || process.cwd(), 'srv', 'page-fallback', `${lcKey}.html`),
  ];
  for (const candidate of fallbackCandidates) {
    if (existsSync(candidate)) {
      try {
        return readFileSync(candidate, 'utf8');
      } catch {
        // continue
      }
    }
  }

  return null;
}

/**
 * Replaces the `<article class="developer-homepage" ...>...</article>` or
 * `<article class="verb-page" ...>...</article>` inside an existing portal HTML
 * shell, or generates a clean SAP Horizon HTML5 shell when none exists.
 */
export function wrapArticleInPortalShell(articleHtml, { pageSlug, seoMeta, existingShellHtml, extraTopBannerHtml = '' }) {
  const title = escapeHtml(seoMeta?.title || 'SAP Developers');
  const desc = escapeHtml(seoMeta?.description || '');

  if (typeof existingShellHtml === 'string' && existingShellHtml.includes('<article')) {
    const articleRegex =
      pageSlug === 'home'
        ? /<article\b[^>]*class="[^"]*\bdeveloper-homepage\b[^"]*"[^>]*>[\s\S]*?<\/article>/i
        : /<article\b[^>]*class="[^"]*\bverb-page\b[^"]*"[^>]*>[\s\S]*?<\/article>/i;

    if (articleRegex.test(existingShellHtml)) {
      let out = existingShellHtml.replace(articleRegex, () => articleHtml);
      if (extraTopBannerHtml) {
        out = out.replace(/<body([^>]*)>/i, `<body$1>${extraTopBannerHtml}`);
      }
      return out;
    }
  }

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${title}</title>`,
    desc ? `  <meta name="description" content="${desc}">` : '',
    '  <link rel="stylesheet" href="/css/sap-fundamental.css">',
    '  <link rel="stylesheet" href="/css/homepage.css">',
    '</head>',
    '<body>',
    extraTopBannerHtml,
    '  <main id="main-content" class="hp-portal-main">',
    articleHtml,
    '  </main>',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Collects live DB render context (verbDefinitions, shelfDefinitions, allShelfRows,
 * resolvedCardsMap, dynamicShelfItems) and renders the full page HTML + article HTML.
 */
export async function renderFullWorkspacePageHtml(db, doc, options = {}) {
  const runner = db || (await cds.connect.to('db'));
  const { VerbDefinitions, ShelfDefinitions, HomepageShelves, Missions } = cds.entities(NS);

  const [
    verbDefinitions,
    shelfDefinitions,
    allShelfRows,
    resolvedCardsMap,
    { dynamicShelfItems, dynamicShelfCounts },
    curatedPaths,
  ] = await Promise.all([
    VerbDefinitions
      ? runner.run(SELECT.from(VerbDefinitions).orderBy('sortOrder')).catch(() => [])
      : [],
    ShelfDefinitions
      ? runner.run(SELECT.from(ShelfDefinitions).orderBy('sortOrder')).catch(() => [])
      : [],
    HomepageShelves
      ? runner
          .run(SELECT.from(HomepageShelves).where({ isActive: true }).orderBy('verb', 'shelf', 'sortOrder'))
          .then((rows) =>
            rows.map((r) => (r.linkStatusOverride ? { ...r, linkStatus: r.linkStatusOverride } : r)),
          )
          .catch(() => [])
      : [],
    resolveCardsForDocument(runner, doc),
    resolveDynamicShelvesForDocument(runner, doc, { now: options.now }),
    doc.pageSlug === 'verb-learn' && Missions
      ? runner
          .run(
            SELECT.from(Missions)
              .columns('slug', 'title', 'description')
              .where({ status: 'ACTIVE', published: true })
              .limit(6),
          )
          .then((rows) =>
            rows.map((r) => ({
              title: r.title,
              description: r.description,
              href: `/missions/${String(r.slug).toLowerCase()}/`,
            })),
          )
          .catch(() => [])
      : [],
  ]);

  const articleHtml = renderHomepageLayoutHtml(doc, {
    includeHidden: Boolean(options.includeHidden),
    dark: Boolean(options.dark),
    now: options.now,
    resolvedCardsMap,
    dynamicShelfItems,
    allShelfRows,
    verbDefinitions,
    shelfDefinitions,
    curatedPaths,
  });

  const pageKey = pageKeyForWorkspaceSlug(doc.pageSlug);
  const existingShellHtml = options.skipShellLookup
    ? null
    : await readExistingPageShell(runner, pageKey);

  const fullHtml = wrapArticleInPortalShell(articleHtml, {
    pageSlug: doc.pageSlug,
    seoMeta: doc.seoMeta,
    existingShellHtml,
    extraTopBannerHtml: options.extraTopBannerHtml || '',
  });

  return {
    pageKey,
    articleHtml,
    fullHtml,
    resolvedCardsMap,
    dynamicShelfItems,
    dynamicShelfCounts,
    verbDefinitions,
    shelfDefinitions,
    allShelfRows,
  };
}

/**
 * Transactionally syncs canonical `verb-canonical-shelf` sections of a `verb-*`
 * document back into `HomepageShelves` via `handleCurateHomepageShelves`.
 */
export async function syncCanonicalVerbShelves(db, doc, opts = {}) {
  const ws = PAGE_WORKSPACE_BY_SLUG[doc?.pageSlug];
  if (!ws || !ws.verbKey) {
    return { synced: false, opsCount: 0 };
  }

  const verbKey = ws.verbKey;
  const runner = db || (await cds.connect.to('db'));
  const { HomepageShelves } = cds.entities(NS);
  const existingRows = await runner.run(
    SELECT.from(HomepageShelves).where({ verb: verbKey }),
  );

  const ops = [];
  const keptIds = new Set();
  const keptUrls = new Set();

  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  for (const sec of sections) {
    if (sec?.type !== 'verb-canonical-shelf') continue;
    const shelfKey = sec.shelfKey;
    const items = Array.isArray(sec.items) ? sec.items : [];
    const sectionHidden = sec.visible === false;

    for (let idx = 0; idx < items.length; idx++) {
      const slot = items[idx];
      if (!slot || !slot.url || !slot.title) continue;
      if (slot.shelfEntryId) keptIds.add(slot.shelfEntryId);
      keptUrls.add(slot.url);

      const safeBadge =
        typeof slot.badge === 'string' && VALID_HOMEPAGE_SHELF_BADGES.has(slot.badge)
          ? slot.badge
          : null;

      ops.push({
        op: 'upsert',
        ...(slot.shelfEntryId ? { ID: slot.shelfEntryId } : {}),
        verb: verbKey,
        shelf: shelfKey,
        sortOrder: Number.isInteger(slot.sortOrder) ? slot.sortOrder : (idx + 1) * 10,
        title: slot.title,
        url: slot.url,
        description: slot.description ?? null,
        badge: safeBadge,
        isExternal: slot.isExternal ?? slot.url.startsWith('https://'),
        isActive: sectionHidden ? false : slot.isActive !== false,
        requiresLogin: Boolean(slot.requiresLogin),
        linkStatusOverride: slot.linkStatusOverride ?? null,
        tagline: slot.tagline ?? null,
        whyItMatters: slot.whyItMatters ?? null,
        personaTags: Array.isArray(slot.personaTags) ? slot.personaTags : [],
        personaWeight: Number.isInteger(slot.personaWeight) ? slot.personaWeight : 0,
        personaHidden: Array.isArray(slot.personaHidden) ? slot.personaHidden : [],
      });
    }
  }

  // Deactivate previously-active rows for this verb that were removed from canonical shelves
  for (const row of existingRows) {
    if (!row.isActive) continue;
    if (!keptIds.has(row.ID) && !keptUrls.has(row.url)) {
      ops.push({
        op: 'deactivate',
        ID: row.ID,
        verb: verbKey,
        url: row.url,
      });
    }
  }

  if (ops.length === 0) {
    return { synced: true, opsCount: 0 };
  }

  const userId = opts.userId || 'system';
  const syntheticReq = {
    data: {
      ops,
      dryRun: false,
      allowOverwriteReviewed: true,
      _initiator: `homepage-editor:${userId}`,
    },
    user: { id: userId },
    _dbTx: runner,
    // Rebuild is triggered once by publishPageLayout after BLOB persistence
    _schedule: async () => {},
    _audit: opts.auditEvent,
    reject(code, msg) {
      const err = new Error(msg || `HomepageShelves sync failed (${code})`);
      err.status = code;
      throw err;
    },
  };

  const result = await handleCurateHomepageShelves.call(
    cds.services?.AdminService || {},
    syntheticReq,
    { auditEvent: opts.auditEvent, scheduleRebuild: async () => {} },
  );

  return { synced: true, opsCount: ops.length, summary: result?.summary };
}

/**
 * Full live publish pipeline for a validated HomepageLayoutDocument:
 * canonical shelf sync (for verb-* pages) → SSR render → gzip BLOB upsert
 * (`ContentCurrent` + `ContentFiles`) → cache invalidation → debounced
 * `catalog-only` rebuild → BtpAuditLog emission.
 */
export async function publishPageLayout(db, doc, opts = {}) {
  const runner = db || (await cds.connect.to('db'));
  const pageKey = pageKeyForWorkspaceSlug(doc.pageSlug);
  const lcKey = pageKey.toLowerCase();
  const userId = opts.userId || 'system';

  // 1. Sync canonical verb shelves BEFORE rendering so directory/spine/shelves reflect latest state
  const shelfSync = doc.pageSlug.startsWith('verb-')
    ? await syncCanonicalVerbShelves(runner, doc, { userId, auditEvent: opts.auditEvent })
    : { synced: false, opsCount: 0 };

  // 2. Render full SSR HTML
  const rendered = await renderFullWorkspacePageHtml(runner, doc, {
    now: opts.now,
    includeHidden: false,
  });

  const htmlBuf = Buffer.from(rendered.fullHtml, 'utf8');
  const gzBuf = gzipSync(htmlBuf);
  const contentHash = createHash('sha256').update(htmlBuf).digest('hex');

  // 3. Upsert gzipped BLOB into ContentCurrent + ContentFiles
  const { ContentCurrent, ContentFiles, ContentManifest } = cds.entities(NS);
  let activeVersion = 1;
  if (ContentManifest) {
    const manifest = await runner
      .run(
        SELECT.one
          .from(ContentManifest)
          .columns('version')
          .where({ status: 'ACTIVE' })
          .orderBy({ version: 'desc' }),
      )
      .catch(() => null);
    if (manifest?.version != null) {
      activeVersion = manifest.version;
    }
  }

  if (ContentCurrent) {
    await runner.run(DELETE.from(ContentCurrent).where({ slug: lcKey }));
    await runner.run(
      INSERT.into(ContentCurrent).entries({
        slug: lcKey,
        content: gzBuf,
        contentHash,
        sizeBytes: htmlBuf.length,
        compressedBytes: gzBuf.length,
        mimeType: 'text/html',
        sourceVersion: activeVersion,
      }),
    );
  }

  if (ContentFiles) {
    await runner.run(
      DELETE.from(ContentFiles).where({ slug: lcKey, version: activeVersion }),
    );
    await runner.run(
      INSERT.into(ContentFiles).entries({
        slug: lcKey,
        version: activeVersion,
        content: gzBuf,
        contentHash,
        sizeBytes: htmlBuf.length,
        compressedBytes: gzBuf.length,
        mimeType: 'text/html',
      }),
    );
  }

  // 4. Invalidate in-process content cache + cds-caching tag `page-<name>`
  try {
    invalidateContentCache();
  } catch (err) {
    LOG.warn(`[publish] invalidateContentCache failed (non-fatal): ${err?.message ?? err}`);
  }
  try {
    const cacheSvc = await cds.connect.to('caching');
    if (typeof cacheSvc?.deleteByTag === 'function') {
      await cacheSvc.deleteByTag(lcKey);
    }
  } catch {
    // cds-caching service may not be bound in minimal unit tests; fail-open
  }

  // 5. Debounced catalog-only rebuild (fail-open in unit tests / unconfigured envs)
  if (!opts.skipRebuildTrigger) {
    const scheduleFn = opts.scheduleRebuild || realScheduleRebuild;
    try {
      await scheduleFn(`homepage-layout:${doc.pageSlug}`, { mode: 'catalog-only' });
    } catch (err) {
      LOG.warn(`[publish] scheduleRebuild failed (non-fatal): ${err?.message ?? err}`);
    }
  }

  // 6. Emit BtpAuditLog SecurityEvent
  if (typeof opts.auditEvent === 'function') {
    try {
      await opts.auditEvent(opts.auditAction || 'homepage.layout.published', {
        user: userId,
        pageSlug: doc.pageSlug,
        pageKey: lcKey,
        contentHash,
        sizeBytes: htmlBuf.length,
        compressedBytes: gzBuf.length,
        shelfSyncOps: shelfSync.opsCount,
        revisionNumber: opts.revisionNumber ?? null,
      });
    } catch (err) {
      LOG.warn(`[publish] auditEvent failed (non-fatal): ${err?.message ?? err}`);
    }
  }

  return {
    pageKey: lcKey,
    contentHash,
    sizeBytes: htmlBuf.length,
    compressedBytes: gzBuf.length,
    activeVersion,
    shelfSync,
  };
}
