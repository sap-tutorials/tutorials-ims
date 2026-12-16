// packages/homepage-layout/schema.js
//
// Isomorphic Zod v4 document schema & Puck/Craft.js-style BLOCK_REGISTRY for
// the SAP Developers WYSIWYG Homepage & Content Shelf Editor (#3474).
//
// Covers all 8 portal gateway workspaces (Home + 7 Verb Hubs), non-destructive
// card overrides, manual + dynamic Knowledge Graph shelf rules, and all 14
// registered merchandising + system band section types.

import { z } from 'zod';
import { HeroThemeTokenSchema } from './palettes.js';

// ---------------------------------------------------------------------------
// Core Enumerations & Workspace Metadata
// ---------------------------------------------------------------------------

export const PAGE_SLUGS = Object.freeze([
  'home',
  'verb-learn',
  'verb-build',
  'verb-integrate',
  'verb-model',
  'verb-operate',
  'verb-ai',
  'verb-connect',
]);

export const PageSlugSchema = z.enum(PAGE_SLUGS);

export const HOMEPAGE_VERBS = Object.freeze([
  'LEARN',
  'BUILD',
  'INTEGRATE',
  'MODEL',
  'OPERATE',
  'AI',
  'CONNECT',
]);

export const HomepageVerbSchema = z.enum(HOMEPAGE_VERBS);

export const HOMEPAGE_SHELF_KEYS = Object.freeze([
  'START_HERE',
  'REFERENCE',
  'TOOLS',
  'KEEP_CURRENT',
]);

export const HomepageShelfKeySchema = z.enum(HOMEPAGE_SHELF_KEYS);

export const HOMEPAGE_LINK_STATUSES = Object.freeze([
  'OK',
  'BROKEN',
  'SLOW',
  'UNKNOWN',
]);

export const HomepageLinkStatusSchema = z.enum(HOMEPAGE_LINK_STATUSES);

/**
 * Canonical metadata for all 8 v1 authoring workspaces.
 * Routes and pageKeys align 1:1 with packages/core/page-key-map.js.
 */
export const PAGE_WORKSPACES = Object.freeze([
  Object.freeze({
    pageSlug: 'home',
    route: '/',
    pageKey: 'page-index',
    verbKey: null,
    label: 'Homepage',
    shortLabel: 'Home',
    defaultExtraSection: null,
  }),
  Object.freeze({
    pageSlug: 'verb-learn',
    route: '/learn/',
    pageKey: 'page-learn',
    verbKey: 'LEARN',
    label: 'Learn',
    shortLabel: 'Learn',
    defaultExtraSection: 'curated-paths',
  }),
  Object.freeze({
    pageSlug: 'verb-build',
    route: '/build/',
    pageKey: 'page-build',
    verbKey: 'BUILD',
    label: 'Build',
    shortLabel: 'Build',
    defaultExtraSection: null,
  }),
  Object.freeze({
    pageSlug: 'verb-integrate',
    route: '/integrate/',
    pageKey: 'page-integrate',
    verbKey: 'INTEGRATE',
    label: 'Integrate',
    shortLabel: 'Integrate',
    defaultExtraSection: null,
  }),
  Object.freeze({
    pageSlug: 'verb-model',
    route: '/model/',
    pageKey: 'page-model',
    verbKey: 'MODEL',
    label: 'Model',
    shortLabel: 'Model',
    defaultExtraSection: null,
  }),
  Object.freeze({
    pageSlug: 'verb-operate',
    route: '/operate/',
    pageKey: 'page-operate',
    verbKey: 'OPERATE',
    label: 'Operate',
    shortLabel: 'Operate',
    defaultExtraSection: 'btp-service-catalog',
  }),
  Object.freeze({
    pageSlug: 'verb-ai',
    route: '/ai/',
    pageKey: 'page-ai',
    verbKey: 'AI',
    label: 'Extend with AI',
    shortLabel: 'AI',
    defaultExtraSection: null,
  }),
  Object.freeze({
    pageSlug: 'verb-connect',
    route: '/connect/',
    pageKey: 'page-connect',
    verbKey: 'CONNECT',
    label: 'Connect',
    shortLabel: 'Connect',
    defaultExtraSection: 'events-calendar',
  }),
]);

export const PAGE_WORKSPACE_BY_SLUG = Object.freeze(
  Object.fromEntries(PAGE_WORKSPACES.map((w) => [w.pageSlug, w])),
);

export const CONTENT_KINDS = Object.freeze([
  'tutorial',
  'mission',
  'group',
  'blog',
  'video',
  'event',
  'teched',
  'channel',
  'concept',
  'external_link',
]);

export const ContentKindSchema = z.enum(CONTENT_KINDS);

export const CARD_BADGES = Object.freeze([
  'NEW',
  'HANDS_ON',
  'FEATURED',
  'UPDATED',
  'HIDDEN_GEM',
  'LIVE',
  'THIRD_PARTY',
]);

export const CardBadgeSchema = z.enum(CARD_BADGES);

export const HERO_VARIANTS = Object.freeze([
  'compact-gateway',
  'verb-header',
  'centered-spotlight',
  'split-campaign',
]);

export const HeroVariantSchema = z.enum(HERO_VARIANTS);

export const SHELF_VARIANTS = Object.freeze([
  'highlight-grid-3',
  'horizontal-carousel',
  'compact-link-list',
  'split-feature-banner',
]);

export const ShelfVariantSchema = z.enum(SHELF_VARIANTS);

export const SHELF_DENSITIES = Object.freeze(['comfortable', 'compact']);
export const ShelfDensitySchema = z.enum(SHELF_DENSITIES);

export const ANNOUNCEMENT_LIVE_SOURCES = Object.freeze([
  'manual',
  'devtoberfest',
  'teched',
]);
export const AnnouncementLiveSourceSchema = z.enum(ANNOUNCEMENT_LIVE_SOURCES);

export const EXPERIENCE_LEVELS = Object.freeze([
  'beginner',
  'intermediate',
  'advanced',
]);
export const ExperienceLevelSchema = z.enum(EXPERIENCE_LEVELS);

export const DYNAMIC_SORT_BY = Object.freeze([
  'pagerank',
  'recent',
  'completions',
  'velocity',
]);
export const DynamicSortBySchema = z.enum(DYNAMIC_SORT_BY);

export const DYNAMIC_FALLBACK_MODES = Object.freeze([
  'pinned_items',
  'relax_freshness',
  'hide_shelf',
]);
export const DynamicFallbackModeSchema = z.enum(DYNAMIC_FALLBACK_MODES);

export const VERB_EXTRA_KINDS = Object.freeze([
  'curated-paths',
  'btp-service-catalog',
  'events-calendar',
]);
export const VerbExtraKindSchema = z.enum(VERB_EXTRA_KINDS);

/**
 * Mirrors srv/lib/branch/profile-fields.js PROFILE_VOCAB.
 * Guarded against drift by test/unit/homepage-layout/schema-and-guardrails.test.js.
 */
export const PROFILE_VOCAB = Object.freeze({
  deployment: Object.freeze(['cloud', 'onprem']),
  role: Object.freeze(['developer', 'architect', 'sysadmin', 'student']),
  preferredEventRegion: Object.freeze(['AMERICAS', 'EMEA', 'APJ', 'VIRTUAL', 'ALL']),
});

export const KNOWN_PERSONA_TAGS = Object.freeze(
  Object.entries(PROFILE_VOCAB).flatMap(([field, values]) =>
    values.map((v) => `${field}:${v}`),
  ),
);

const KNOWN_PERSONA_TAG_SET = new Set(KNOWN_PERSONA_TAGS);

export const PersonaTagSchema = z
  .string()
  .refine((v) => KNOWN_PERSONA_TAG_SET.has(v), {
    message: `Persona tag must be a valid PROFILE_VOCAB "<field>:<value>" entry`,
  });

// ---------------------------------------------------------------------------
// Safe URL & Timestamp Primitives
// ---------------------------------------------------------------------------

const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidIsoDatetime(value) {
  if (typeof value !== 'string' || !ISO_DATETIME_RE.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

export const IsoDatetimeSchema = z
  .string()
  .refine(isValidIsoDatetime, { message: 'Must be a valid ISO-8601 timestamp with timezone' });

/**
 * Strict safe URL / href check:
 * - Root-relative internal paths starting with `/` (rejects protocol-relative `//`,
 *   directory traversal `..` including percent-encoded `%2e%2e`, backslashes / `%5c`,
 *   and control characters).
 * - Absolute `https://` URLs with a valid hostname and no embedded credentials.
 * - Rejects `http://`, `javascript:`, `data:`, `vbscript:`, etc.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeHref(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) return false;
  // Reject control characters or whitespace inside hrefs
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return false;
    if (trimmed.includes('\\')) return false;
    // Reject literal and percent-encoded path traversal or backslashes
    const pathOnly = trimmed.split(/[?#]/, 1)[0];
    let decoded;
    try {
      decoded = decodeURIComponent(pathOnly);
    } catch {
      return false;
    }
    if (decoded.includes('\\') || decoded.startsWith('//')) return false;
    if (pathOnly.split('/').some((seg) => seg === '..')) return false;
    if (decoded.split('/').some((seg) => seg === '..')) return false;
    return true;
  }
  if (trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' || !parsed.hostname) return false;
      if (parsed.username || parsed.password) return false;
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const SafeHrefSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(isSafeHref, {
    message: 'URL must be a root-relative path starting with "/" or an absolute "https://" URL',
  });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UuidSchema = z.string().regex(UUID_RE, 'Must be a valid UUID');

// ---------------------------------------------------------------------------
// Card Overrides, Pinned Slots, Canonical Verb Slots & Dynamic KG Rules
// ---------------------------------------------------------------------------

export const CardOverrideSchema = z
  .object({
    titleOverride: z.string().min(1).max(120).optional(),
    summaryOverride: z.string().min(1).max(240).optional(),
    badgeOverride: CardBadgeSchema.nullable().optional(),
    thumbnailOverride: SafeHrefSchema.optional(),
    imageAlt: z.string().max(160).optional(),
    ctaLabelOverride: z.string().min(1).max(32).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.thumbnailOverride && (!val.imageAlt || val.imageAlt.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['imageAlt'],
        message: 'imageAlt is required when thumbnailOverride is provided',
      });
    }
  });

export const PinnedCardSlotSchema = z.object({
  slotId: UuidSchema,
  kind: ContentKindSchema,
  refSlugOrId: z.string().min(1).max(255),
  customUrl: SafeHrefSchema.optional(),
  requiresLogin: z.boolean().default(false),
  overrides: CardOverrideSchema.default({}),
});

export const CanonicalShelfSlotSchema = z.object({
  slotId: UuidSchema,
  shelfEntryId: z.string().min(1).max(64).optional(),
  title: z.string().min(1).max(120),
  url: SafeHrefSchema,
  description: z.string().max(280).optional(),
  badge: CardBadgeSchema.nullable().optional(),
  isExternal: z.boolean().default(true),
  isActive: z.boolean().default(true),
  requiresLogin: z.boolean().default(false),
  sortOrder: z.number().int().default(100),
  tagline: z.string().max(140).optional(),
  whyItMatters: z.string().max(800).optional(),
  linkStatus: HomepageLinkStatusSchema.default('UNKNOWN'),
  linkStatusOverride: HomepageLinkStatusSchema.nullable().optional(),
  personaTags: z.array(PersonaTagSchema).default([]),
  personaWeight: z.number().int().default(0),
  personaHidden: z.array(PersonaTagSchema).default([]),
  overrides: CardOverrideSchema.default({}),
});

export const DynamicShelfRuleSchema = z.object({
  contentTypes: z.array(ContentKindSchema).min(1),
  kgConceptSlugs: z.array(z.string().min(1).max(120)).max(10).default([]),
  kgCommunityId: z.number().int().nonnegative().optional(),
  tags: z.array(z.string().min(1).max(120)).max(10).default([]),
  verb: HomepageVerbSchema.optional(),
  experienceLevel: ExperienceLevelSchema.optional(),
  sortBy: DynamicSortBySchema.default('pagerank'),
  maxAgeDays: z.number().int().min(0).max(1825).default(730),
  limit: z.number().int().min(1).max(12).default(6),
  fallbackMode: DynamicFallbackModeSchema.default('relax_freshness'),
  fallbackItems: z.array(PinnedCardSlotSchema).max(6).default([]),
});

// ---------------------------------------------------------------------------
// Shared Section Envelope & 14 Registered Section Schemas
// ---------------------------------------------------------------------------

export const CampaignWindowSchema = z
  .object({
    startsAt: IsoDatetimeSchema.optional(),
    endsAt: IsoDatetimeSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.startsAt && val.endsAt && Date.parse(val.endsAt) <= Date.parse(val.startsAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endsAt'],
        message: 'campaignWindow.endsAt must be after startsAt',
      });
    }
  });

const SectionEnvelopeShape = {
  id: UuidSchema,
  visible: z.boolean().default(true),
  personaTags: z.array(PersonaTagSchema).default([]),
  personaHidden: z.array(PersonaTagSchema).default([]),
  campaignWindow: CampaignWindowSchema.optional(),
};

const CtaSchema = z.object({
  label: z.string().min(1).max(32),
  href: SafeHrefSchema,
});

const HeroVisualSchema = z.object({
  src: SafeHrefSchema,
  imageAlt: z.string().trim().min(1, 'imageAlt is required for hero visuals').max(160),
});

// 1. hero-banner
export const HeroBannerSectionSchema = z.object({
  ...SectionEnvelopeShape,
  type: z.literal('hero-banner'),
  variant: HeroVariantSchema.default('compact-gateway'),
  theme: HeroThemeTokenSchema.default('sap-horizon-default'),
  badgeText: z.string().max(32).optional(),
  headline: z.string().min(1).max(90),
  subtitle: z.string().max(220).optional(),
  showVerbWhyItMatters: z.boolean().optional(),
  primaryCta: CtaSchema.optional(),
  secondaryCta: CtaSchema.optional(),
  heroVisual: HeroVisualSchema.optional(),
});

// 2. announcement-strip
export const AnnouncementStripSectionSchema = z.object({
  ...SectionEnvelopeShape,
  type: z.literal('announcement-strip'),
  theme: HeroThemeTokenSchema.default('sap-blue-deep'),
  badgeText: z.string().max(24).optional(),
  message: z.string().min(1).max(160),
  ctaLabel: z.string().max(32).optional(),
  ctaHref: SafeHrefSchema.optional(),
  dismissible: z.boolean().default(true),
  liveStatusSource: AnnouncementLiveSourceSchema.default('manual'),
});

// 3. custom-shelf
export const CustomShelfSectionSchema = z.object({
  ...SectionEnvelopeShape,
  type: z.literal('custom-shelf'),
  variant: ShelfVariantSchema.default('highlight-grid-3'),
  density: ShelfDensitySchema.default('comfortable'),
  title: z.string().min(1).max(80),
  subtitle: z.string().max(180).optional(),
  iconName: z.string().max(40).optional(),
  viewAll: CtaSchema.optional(),
  dataMode: z.enum(['manual', 'dynamic']).default('manual'),
  manualItems: z.array(PinnedCardSlotSchema).max(24).default([]),
  dynamicRule: DynamicShelfRuleSchema.optional(),
});

// 4. verb-canonical-shelf
export const VerbCanonicalShelfSectionSchema = z.object({
  ...SectionEnvelopeShape,
  type: z.literal('verb-canonical-shelf'),
  shelfKey: HomepageShelfKeySchema,
  variant: ShelfVariantSchema.default('compact-link-list'),
  density: ShelfDensitySchema.default('comfortable'),
  titleOverride: z.string().max(80).optional(),
  subtitleOverride: z.string().max(180).optional(),
  items: z.array(CanonicalShelfSlotSchema).max(50).default([]),
});

// 5. editorial-callout (structured spotlight — e.g. /ai/ Joule Studio & IBD)
export const EditorialStepOrPillarSchema = z.object({
  stepNumber: z.string().max(16).optional(),
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(360),
  href: SafeHrefSchema.optional(),
});

export const EditorialComparisonRowSchema = z.object({
  path: z.string().min(1).max(100),
  whenToChoose: z.string().min(1).max(320),
  guideLabel: z.string().min(1).max(100),
  guideHref: SafeHrefSchema,
});

export const EditorialQuickLinkSchema = z.object({
  groupLabel: z.string().max(80).optional(),
  label: z.string().min(1).max(120),
  href: SafeHrefSchema,
});

export const EditorialCalloutSectionSchema = z.object({
  ...SectionEnvelopeShape,
  type: z.literal('editorial-callout'),
  theme: HeroThemeTokenSchema.default('sap-slate-subtle'),
  heading: z.string().min(1).max(120),
  leadText: z.string().min(1).max(600),
  stepsHeading: z.string().max(100).optional(),
  stepsOrPillars: z.array(EditorialStepOrPillarSchema).max(12).default([]),
  comparisonHeading: z.string().max(100).optional(),
  comparisonRows: z.array(EditorialComparisonRowSchema).max(8).default([]),
  quickLinksHeading: z.string().max(100).optional(),
  quickLinks: z.array(EditorialQuickLinkSchema).max(20).default([]),
  footerNote: z.string().max(400).optional(),
});

// 6..13. Native Portal System Bands (reorderable, hideable, heading-configurable)
const SystemBandBaseShape = {
  ...SectionEnvelopeShape,
  heading: z.string().max(80).optional(),
  subtitle: z.string().max(180).optional(),
};

export const VerbSpineSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('verb-spine'),
});

export const ForYouRowSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('for-you-row'),
  maxItems: z.number().int().min(1).max(12).optional(),
});

export const EventsBandSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('events-band'),
  maxItems: z.number().int().min(1).max(12).optional(),
  viewAllHref: SafeHrefSchema.optional(),
});

export const VideoBandSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('video-band'),
  maxItems: z.number().int().min(1).max(12).optional(),
  viewAllHref: SafeHrefSchema.optional(),
});

export const FeaturedTopicsCarouselSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('featured-topics-carousel'),
  maxItems: z.number().int().min(1).max(20).optional(),
});

export const CommunityLaneSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('community-lane'),
  maxItems: z.number().int().min(1).max(12).optional(),
});

export const TopicClustersBandSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('topic-clusters-band'),
  maxItems: z.number().int().min(1).max(12).optional(),
});

export const DirectoryFooterSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('directory-footer'),
  showLoginLegend: z.boolean().default(true),
});

// 14. verb-extra-section
export const VerbExtraSectionSchema = z.object({
  ...SystemBandBaseShape,
  type: z.literal('verb-extra-section'),
  extraKind: VerbExtraKindSchema,
});

export const SectionSchema = z.discriminatedUnion('type', [
  HeroBannerSectionSchema,
  AnnouncementStripSectionSchema,
  CustomShelfSectionSchema,
  VerbCanonicalShelfSectionSchema,
  EditorialCalloutSectionSchema,
  VerbSpineSectionSchema,
  ForYouRowSectionSchema,
  EventsBandSectionSchema,
  VideoBandSectionSchema,
  FeaturedTopicsCarouselSectionSchema,
  CommunityLaneSectionSchema,
  TopicClustersBandSectionSchema,
  DirectoryFooterSectionSchema,
  VerbExtraSectionSchema,
]);

export const SECTION_TYPES = Object.freeze([
  'hero-banner',
  'announcement-strip',
  'custom-shelf',
  'verb-canonical-shelf',
  'editorial-callout',
  'verb-spine',
  'for-you-row',
  'events-band',
  'video-band',
  'featured-topics-carousel',
  'community-lane',
  'topic-clusters-band',
  'directory-footer',
  'verb-extra-section',
]);

// ---------------------------------------------------------------------------
// Root Document Schema
// ---------------------------------------------------------------------------

export const SeoMetaSchema = z.object({
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(200),
});

export const HomepageLayoutDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  pageSlug: PageSlugSchema,
  seoMeta: SeoMetaSchema,
  sections: z.array(SectionSchema).min(1).max(30),
});

// ---------------------------------------------------------------------------
// BLOCK_REGISTRY (Puck / Craft.js Pattern)
// ---------------------------------------------------------------------------

/**
 * Generates a RFC 4122 v4 UUID using Web Crypto / Node Crypto with safe fallback.
 * @returns {string}
 */
export function generateUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  // Deterministic-format fallback for environments without randomUUID
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export const BLOCK_REGISTRY = Object.freeze({
  'hero-banner': Object.freeze({
    type: 'hero-banner',
    label: 'Hero Banner',
    category: 'merchandising',
    description: 'Top-of-page gateway header or campaign spotlight with approved SAP/Joule themes.',
    allowedPages: 'all',
    singleton: false,
    supportsInlineEdit: true,
    iconName: 'header',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'hero-banner',
      visible: true,
      personaTags: [],
      personaHidden: [],
      variant: 'centered-spotlight',
      theme: 'sap-blue-deep',
      badgeText: 'FEATURED',
      headline: 'Build on SAP Business AI Platform',
      subtitle: 'Hands-on tutorials, reference architectures, and developer tools in one place.',
      primaryCta: { label: 'Explore Tutorials', href: '/tutorial-navigator/' },
    }),
  }),
  'announcement-strip': Object.freeze({
    type: 'announcement-strip',
    label: 'Announcement Strip',
    category: 'merchandising',
    description: 'Compact top-of-page banner for launches, Devtoberfest, or SAP TechEd.',
    allowedPages: 'all',
    singleton: false,
    supportsInlineEdit: true,
    iconName: 'marketing-campaign',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'announcement-strip',
      visible: true,
      personaTags: [],
      personaHidden: [],
      theme: 'joule-purple-gradient',
      badgeText: 'NEW',
      message: 'Discover the latest SAP Developer tutorials and hands-on workshops.',
      ctaLabel: 'Learn more',
      ctaHref: '/tutorial-navigator/',
      dismissible: true,
      liveStatusSource: 'manual',
    }),
  }),
  'custom-shelf': Object.freeze({
    type: 'custom-shelf',
    label: 'Content Shelf',
    category: 'merchandising',
    description: 'Curated manual or Knowledge Graph dynamic shelf in 4 responsive visual variants.',
    allowedPages: 'all',
    singleton: false,
    supportsInlineEdit: true,
    iconName: 'grid',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'custom-shelf',
      visible: true,
      personaTags: [],
      personaHidden: [],
      variant: 'highlight-grid-3',
      density: 'comfortable',
      title: 'Featured Developer Picks',
      subtitle: 'Hand-picked guides and tutorials for SAP developers.',
      dataMode: 'manual',
      manualItems: [
        {
          slotId: generateUuid(),
          kind: 'external_link',
          refSlugOrId: 'tutorial-navigator',
          customUrl: '/tutorial-navigator/',
          requiresLogin: false,
          overrides: {
            titleOverride: 'Tutorial Navigator',
            summaryOverride: 'Filter 1,400+ hands-on tutorials across CAP, ABAP Cloud, UI5, and AI.',
            badgeOverride: 'FEATURED',
          },
        },
      ],
    }),
  }),
  'verb-canonical-shelf': Object.freeze({
    type: 'verb-canonical-shelf',
    label: 'Canonical Verb Shelf',
    category: 'merchandising',
    description: 'Named verb hub shelf (START_HERE / REFERENCE / TOOLS / KEEP_CURRENT) synced to HomepageShelves on publish.',
    allowedPages: 'verb',
    singleton: false,
    supportsInlineEdit: true,
    iconName: 'list',
    createDefault: (id = generateUuid(), shelfKey = 'START_HERE') => ({
      id,
      type: 'verb-canonical-shelf',
      visible: true,
      personaTags: [],
      personaHidden: [],
      shelfKey,
      variant: 'compact-link-list',
      density: 'comfortable',
      items: [],
    }),
  }),
  'editorial-callout': Object.freeze({
    type: 'editorial-callout',
    label: 'Editorial Spotlight',
    category: 'merchandising',
    description: 'Structured narrative spotlight with numbered phases, comparison table, and quick links (zero raw HTML).',
    allowedPages: 'all',
    singleton: false,
    supportsInlineEdit: true,
    iconName: 'document-text',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'editorial-callout',
      visible: true,
      personaTags: [],
      personaHidden: [],
      theme: 'sap-slate-subtle',
      heading: 'Featured Architecture & Guidance',
      leadText: 'Structured guidance highlighting key developer patterns and recommended starting points.',
      stepsOrPillars: [],
      comparisonRows: [],
      quickLinks: [],
    }),
  }),
  'verb-spine': Object.freeze({
    type: 'verb-spine',
    label: 'Verb Spine Navigation',
    category: 'system',
    description: 'Row 2 interactive 7-verb portal navigation tiles (Learn → Connect).',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'navigation-right-arrow',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'verb-spine',
      visible: true,
      personaTags: [],
      personaHidden: [],
    }),
  }),
  'for-you-row': Object.freeze({
    type: 'for-you-row',
    label: 'For You Personalized Row',
    category: 'system',
    description: 'Personalized developer recommendations hydrated by homepage-personalizer.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'collaborate',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'for-you-row',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'For you',
    }),
  }),
  'events-band': Object.freeze({
    type: 'events-band',
    label: 'Upcoming Events Band',
    category: 'system',
    description: 'Live SAP CodeJams, TechEd, and Community events hydrated by homepage-events-band.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'calendar',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'events-band',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'Upcoming events',
      viewAllHref: '/connect/',
    }),
  }),
  'video-band': Object.freeze({
    type: 'video-band',
    label: 'Developer Videos Band',
    category: 'system',
    description: 'SAP Developer News and curated YouTube videos hydrated by homepage-bands.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'video',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'video-band',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'Latest videos',
    }),
  }),
  'featured-topics-carousel': Object.freeze({
    type: 'featured-topics-carousel',
    label: 'Featured Topics Carousel',
    category: 'system',
    description: 'Horizontal carousel of SAP topics hydrated by featured-topics-carousel.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'tag',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'featured-topics-carousel',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'Featured topics',
    }),
  }),
  'community-lane': Object.freeze({
    type: 'community-lane',
    label: 'Community & News Lane',
    category: 'system',
    description: 'Community blog posts and developer news hydrated by homepage-bands.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'discussion-2',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'community-lane',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'Community & news',
    }),
  }),
  'topic-clusters-band': Object.freeze({
    type: 'topic-clusters-band',
    label: 'Knowledge Graph Topic Clusters',
    category: 'system',
    description: 'Louvain Knowledge Graph clusters hydrated by topic-clusters-band.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'org-chart',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'topic-clusters-band',
      visible: true,
      personaTags: [],
      personaHidden: [],
      heading: 'Explore by topic cluster',
    }),
  }),
  'directory-footer': Object.freeze({
    type: 'directory-footer',
    label: 'Directory Footer',
    category: 'system',
    description: 'Row 7 complete 7-verb canonical directory footer backed by HomepageShelves.',
    allowedPages: 'home',
    singleton: true,
    supportsInlineEdit: false,
    iconName: 'map',
    createDefault: (id = generateUuid()) => ({
      id,
      type: 'directory-footer',
      visible: true,
      personaTags: [],
      personaHidden: [],
      showLoginLegend: true,
    }),
  }),
  'verb-extra-section': Object.freeze({
    type: 'verb-extra-section',
    label: 'Verb Hub Extra Section',
    category: 'system',
    description: 'Specialized hub band: curated-paths (/learn/), btp-service-catalog (/operate/), or events-calendar (/connect/).',
    allowedPages: 'verb',
    singleton: false,
    supportsInlineEdit: false,
    iconName: 'puzzle',
    createDefault: (id = generateUuid(), extraKind = 'curated-paths') => ({
      id,
      type: 'verb-extra-section',
      visible: true,
      personaTags: [],
      personaHidden: [],
      extraKind,
    }),
  }),
});

/**
 * Create a valid default section for a registered block type.
 * @param {string} type
 * @param {object} [overrides]
 */
export function createDefaultSection(type, overrides = {}) {
  const entry = BLOCK_REGISTRY[type];
  if (!entry) {
    throw new Error(`Unknown homepage-layout section type: ${type}`);
  }
  const base = entry.createDefault(overrides.id);
  return SectionSchema.parse({ ...base, ...overrides, type });
}

/**
 * Returns the block registry entries permitted on a given pageSlug.
 * @param {string} pageSlug
 */
export function getAllowedBlocksForPage(pageSlug) {
  const isHome = pageSlug === 'home';
  return Object.values(BLOCK_REGISTRY).filter(
    (entry) =>
      entry.allowedPages === 'all' ||
      (isHome && entry.allowedPages === 'home') ||
      (!isHome && entry.allowedPages === 'verb'),
  );
}

/**
 * Safe parse wrapper around HomepageLayoutDocumentSchema.
 * @param {unknown} input
 */
export function safeParseLayoutDocument(input) {
  return HomepageLayoutDocumentSchema.safeParse(input);
}
