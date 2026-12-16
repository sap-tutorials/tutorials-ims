import {
  DEFAULT_VERB_DEFS,
  PAGE_WORKSPACE_BY_SLUG,
  type HomepageLayoutDocument,
  type PageSlug,
  type RenderHomepageLayoutOptions,
} from '@tutorials/homepage-layout';

/**
 * Mirrors srv/lib/homepage/verb-shelf-defaults.js SHELF_DEFAULTS so Verb Hub
 * canonical shelf headings render with icons and labels out of the box before
 * CAP `getHomepageEditorBundle` supplies live DB definitions in PR 4.
 */
export const DEFAULT_PREVIEW_SHELF_DEFINITIONS = Object.freeze([
  Object.freeze({
    shelfKey: 'START_HERE',
    label: 'Start here',
    iconName: 'learning-assistant',
    sortOrder: 10,
  }),
  Object.freeze({
    shelfKey: 'REFERENCE',
    label: 'Reference',
    iconName: 'document',
    sortOrder: 20,
  }),
  Object.freeze({
    shelfKey: 'TOOLS',
    label: 'Tools & samples',
    iconName: 'wrench',
    sortOrder: 30,
  }),
  Object.freeze({
    shelfKey: 'KEEP_CURRENT',
    label: 'Keep current',
    iconName: 'newspaper',
    sortOrder: 40,
  }),
]);

/**
 * Derives realistic default `RenderHomepageLayoutOptions` from the in-memory
 * workspace documents (all 7 `verb-*` canonical shelves → `allShelfRows`,
 * plus default `verbDefinitions` and `shelfDefinitions`), merged with any
 * CAP-hydrated overrides.
 */
export function buildDefaultPreviewRenderOptions(
  documentsBySlug: Record<PageSlug, HomepageLayoutDocument>,
  overrides?: Partial<RenderHomepageLayoutOptions> | null,
): RenderHomepageLayoutOptions {
  const derivedRows: Array<Record<string, unknown>> = [];

  for (const [slug, doc] of Object.entries(documentsBySlug)) {
    const ws = PAGE_WORKSPACE_BY_SLUG[slug as PageSlug];
    if (!ws?.verbKey || !doc || !Array.isArray(doc.sections)) continue;

    for (const sec of doc.sections) {
      if (sec.type !== 'verb-canonical-shelf' || !sec.visible) continue;
      for (const item of sec.items) {
        const effectiveBadge =
          item.overrides?.badgeOverride === null
            ? null
            : item.overrides?.badgeOverride ?? item.badge ?? null;
        derivedRows.push({
          ID: item.shelfEntryId || item.slotId,
          verb: ws.verbKey,
          shelf: sec.shelfKey,
          title: item.overrides?.titleOverride || item.title,
          url: item.url,
          description: item.overrides?.summaryOverride || item.description || '',
          badge: effectiveBadge,
          isExternal: item.isExternal,
          isActive: item.isActive,
          requiresLogin: item.requiresLogin,
          sortOrder: item.sortOrder,
          tagline: item.tagline || '',
          whyItMatters: item.whyItMatters || '',
          linkStatus: item.linkStatusOverride || item.linkStatus || 'UNKNOWN',
        });
      }
    }
  }

  return {
    allShelfRows: derivedRows,
    verbDefinitions: DEFAULT_VERB_DEFS.map((v) => ({ ...v })),
    shelfDefinitions: DEFAULT_PREVIEW_SHELF_DEFINITIONS.map((s) => ({ ...s })),
    ...(overrides ?? {}),
  };
}
