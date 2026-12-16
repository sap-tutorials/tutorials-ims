// srv/lib/homepage-layout/seed-homepage-layout.js
//
// Idempotent cold-start seeder for the 8 Homepage & Verb Hub WYSIWYG layout
// workspaces (#3474).
//
// Cold-start fixture rule (#3393): inserts each missing `pageSlug` row into
// HomepageLayoutWorkspaces + its initial revision #1 (kind = 'SEED') into
// HomepageLayoutRevisions ONLY if that `pageSlug` does not already exist.
// Never overwrites admin drafts, published revisions, or scheduled launches.

import { createHash, randomUUID } from 'node:crypto';
import cds from '@sap/cds';
import {
  PAGE_SLUGS,
  PAGE_WORKSPACE_BY_SLUG,
  createDefaultWorkspaceDocument,
} from './_pkg.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('homepage-layout-seed');

export function computeLayoutHash(layoutJson) {
  return createHash('sha256').update(String(layoutJson || ''), 'utf8').digest('hex');
}

/**
 * Seeds any missing workspaces across all 8 PAGE_SLUGS ('home' + 7 'verb-*').
 * Hydrates verb canonical shelves from live HomepageShelves rows when present.
 *
 * @param {object} [db]
 * @returns {Promise<{ seeded: number, skipped: number, total: number, seededSlugs: string[] }>}
 */
export async function seedHomepageLayoutWorkspaces(db = cds.db) {
  const runner = db || (await cds.connect.to('db'));
  const {
    HomepageLayoutWorkspaces,
    HomepageLayoutRevisions,
    HomepageShelves,
  } = cds.entities(NS);

  // Never select LargeString draftLayoutJson on list/existence check.
  const existingRows = await runner.run(
    SELECT.from(HomepageLayoutWorkspaces).columns('ID', 'pageSlug'),
  );
  const existingSlugs = new Set(existingRows.map((r) => r.pageSlug));
  const missingSlugs = PAGE_SLUGS.filter((slug) => !existingSlugs.has(slug));

  if (missingSlugs.length === 0) {
    return {
      seeded: 0,
      skipped: PAGE_SLUGS.length,
      total: PAGE_SLUGS.length,
      seededSlugs: [],
    };
  }

  let shelfRows = [];
  if (missingSlugs.some((s) => s.startsWith('verb-'))) {
    try {
      shelfRows = await runner.run(
        SELECT.from(HomepageShelves).orderBy('verb', 'shelf', 'sortOrder'),
      );
    } catch (err) {
      LOG.warn('HomepageShelves read failed during cold-start seed (falling back to starter items):', err?.message ?? err);
      shelfRows = [];
    }
  }

  const nowIso = new Date().toISOString();
  const seededSlugs = [];

  for (const pageSlug of missingSlugs) {
    const wsMeta = PAGE_WORKSPACE_BY_SLUG[pageSlug];
    const doc = createDefaultWorkspaceDocument(pageSlug, {
      shelfRows,
      onSkippedRow: ({ reason, row }) => {
        LOG.warn(`[seed] skipped malformed HomepageShelves row for ${pageSlug} (${reason}): ${row?.ID ?? row?.title ?? 'unknown'}`);
      },
    });
    const layoutJson = JSON.stringify(doc);
    const contentHash = computeLayoutHash(layoutJson);
    const workspaceId = randomUUID();

    try {
      await runner.run(
        INSERT.into(HomepageLayoutWorkspaces).entries({
          ID: workspaceId,
          pageSlug,
          title: wsMeta?.label || doc.seoMeta?.title || pageSlug,
          status: 'PUBLISHED',
          draftRevision: 1,
          draftLayoutJson: layoutJson,
          draftContentHash: contentHash,
          draftUpdatedBy: 'system',
          draftUpdatedAt: nowIso,
          publishedRevisionNumber: 1,
          publishedAt: nowIso,
          publishedBy: 'system',
          scheduledRevisionNumber: null,
          scheduledPublishAt: null,
          scheduledUnpublishAt: null,
          revertToRevisionNumber: null,
          scheduledBy: null,
          isSystemSeeded: true,
        }),
      );

      await runner.run(
        INSERT.into(HomepageLayoutRevisions).entries({
          ID: randomUUID(),
          workspace_ID: workspaceId,
          revisionNumber: 1,
          kind: 'SEED',
          layoutJson,
          contentHash,
          commitMessage: `Initial cold-start seed for ${pageSlug}`,
          sectionCount: Array.isArray(doc.sections) ? doc.sections.length : 0,
        }),
      );

      seededSlugs.push(pageSlug);
    } catch (err) {
      // Concurrent instance boot race on unique(pageSlug): verify row exists, otherwise rethrow.
      const raced = await runner.run(
        SELECT.one.from(HomepageLayoutWorkspaces).columns('ID').where({ pageSlug }),
      );
      if (!raced) {
        throw err;
      }
    }
  }

  return {
    seeded: seededSlugs.length,
    skipped: PAGE_SLUGS.length - seededSlugs.length,
    total: PAGE_SLUGS.length,
    seededSlugs,
  };
}
