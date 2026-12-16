// srv/lib/homepage-layout/_pkg.js
// Workspace-first dynamic import shim for `@tutorials/homepage-layout` (#3474).
// Resolves from workspace package in local dev/unit tests and falls back to the
// esbuild bundle (`srv/lib/_shared/homepage-layout.bundle.mjs`) at CF deploy time.

let mod;
try {
  mod = await import('@tutorials/homepage-layout');
} catch {
  mod = await import('../_shared/homepage-layout.bundle.mjs');
}

export const {
  APPROVED_HERO_THEMES,
  HERO_THEME_PALETTES,
  HERO_THEME_BY_TOKEN,
  LEGACY_DISALLOWED_TOKENS,
  HeroThemeTokenSchema,
  isApprovedHeroTheme,
  isLegacyDisallowedTheme,
  PAGE_SLUGS,
  PAGE_WORKSPACES,
  PAGE_WORKSPACE_BY_SLUG,
  HOMEPAGE_VERBS,
  HOMEPAGE_SHELF_KEYS,
  CONTENT_KINDS,
  CARD_BADGES,
  HERO_VARIANTS,
  SHELF_VARIANTS,
  SHELF_DENSITIES,
  ANNOUNCEMENT_LIVE_SOURCES,
  VERB_EXTRA_KINDS,
  EXPERIENCE_LEVELS,
  DYNAMIC_SORT_MODES,
  DYNAMIC_FALLBACK_MODES,
  HOMEPAGE_LINK_STATUSES,
  KNOWN_PERSONA_TAGS,
  BLOCK_REGISTRY,
  isSafeHref,
  isValidIsoDatetime,
  generateUuid,
  PageSlugSchema,
  DynamicShelfRuleSchema,
  HomepageLayoutDocumentSchema,
  createDefaultSection,
  createDefaultHomeDocument,
  createDefaultVerbDocument,
  createDefaultWorkspaceDocument,
  createAllDefaultWorkspaceDocuments,
  DIAGNOSTIC_CODES,
  validateHomepageLayoutDocument,
  DEFAULT_SHELF_LABELS,
  DEFAULT_VERB_DEFS,
  escapeHtml,
  resolveCardDisplay,
  renderSectionHtml,
  renderHomepageLayoutHtml,
} = mod;
