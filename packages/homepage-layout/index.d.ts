// packages/homepage-layout/index.d.ts
// TypeScript declarations for @tutorials/homepage-layout (#3474).

import type { z } from 'zod';

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

export type HeroThemeToken =
  | 'sap-horizon-default'
  | 'sap-blue-deep'
  | 'sap-sapphire-blue-pink'
  | 'joule-purple-gradient'
  | 'joule-magenta-aurora'
  | 'sap-slate-subtle';

export interface HeroPaletteDefinition {
  readonly token: HeroThemeToken;
  readonly label: string;
  readonly description: string;
  readonly family: 'horizon-neutral' | 'sap-blue' | 'joule-purple';
  readonly isDarkSurface: boolean;
  readonly lightBackground: string;
  readonly darkBackground: string;
  readonly lightTextColor: string;
  readonly darkTextColor: string;
  readonly accentColor: string;
  readonly swatchCss: string;
}

export declare const HERO_THEME_TOKENS: readonly HeroThemeToken[];
export declare const HeroThemeTokenSchema: z.ZodEnum<{ [K in HeroThemeToken]: K }>;
export declare const HERO_PALETTES: Readonly<Record<HeroThemeToken, HeroPaletteDefinition>>;
export declare const HERO_PALETTE_LIST: readonly HeroPaletteDefinition[];
export declare const DISALLOWED_LEGACY_THEME_RE: RegExp;
export declare function isApprovedHeroTheme(token: unknown): token is HeroThemeToken;
export declare function isLegacyDisallowedTheme(token: unknown): boolean;
export declare function getHeroPalette(token: string): HeroPaletteDefinition;

// ---------------------------------------------------------------------------
// Schema Enums & Workspace Metadata
// ---------------------------------------------------------------------------

export type PageSlug =
  | 'home'
  | 'verb-learn'
  | 'verb-build'
  | 'verb-integrate'
  | 'verb-model'
  | 'verb-operate'
  | 'verb-ai'
  | 'verb-connect';

export type HomepageVerb =
  | 'LEARN'
  | 'BUILD'
  | 'INTEGRATE'
  | 'MODEL'
  | 'OPERATE'
  | 'AI'
  | 'CONNECT';

export type HomepageShelfKey = 'START_HERE' | 'REFERENCE' | 'TOOLS' | 'KEEP_CURRENT';
export type HomepageLinkStatus = 'OK' | 'BROKEN' | 'SLOW' | 'UNKNOWN';
export type ContentKind =
  | 'tutorial'
  | 'mission'
  | 'group'
  | 'blog'
  | 'video'
  | 'event'
  | 'teched'
  | 'channel'
  | 'concept'
  | 'external_link';

export type CardBadge =
  | 'NEW'
  | 'HANDS_ON'
  | 'FEATURED'
  | 'UPDATED'
  | 'HIDDEN_GEM'
  | 'LIVE'
  | 'THIRD_PARTY';

export type HeroVariant =
  | 'compact-gateway'
  | 'verb-header'
  | 'centered-spotlight'
  | 'split-campaign';

export type ShelfVariant =
  | 'highlight-grid-3'
  | 'horizontal-carousel'
  | 'compact-link-list'
  | 'split-feature-banner';

export type ShelfDensity = 'comfortable' | 'compact';
export type AnnouncementLiveSource = 'manual' | 'devtoberfest' | 'teched';
export type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced';
export type DynamicSortBy = 'pagerank' | 'recent' | 'completions' | 'velocity';
export type DynamicFallbackMode = 'pinned_items' | 'relax_freshness' | 'hide_shelf';
export type VerbExtraKind = 'curated-paths' | 'btp-service-catalog' | 'events-calendar';

export interface PageWorkspaceMeta {
  readonly pageSlug: PageSlug;
  readonly route: string;
  readonly pageKey: string;
  readonly verbKey: HomepageVerb | null;
  readonly label: string;
  readonly shortLabel: string;
  readonly defaultExtraSection: VerbExtraKind | null;
}

export declare const PAGE_SLUGS: readonly PageSlug[];
export declare const HOMEPAGE_VERBS: readonly HomepageVerb[];
export declare const HOMEPAGE_SHELF_KEYS: readonly HomepageShelfKey[];
export declare const HOMEPAGE_LINK_STATUSES: readonly HomepageLinkStatus[];
export declare const PAGE_WORKSPACES: readonly PageWorkspaceMeta[];
export declare const PAGE_WORKSPACE_BY_SLUG: Readonly<Record<PageSlug, PageWorkspaceMeta>>;
export declare const CONTENT_KINDS: readonly ContentKind[];
export declare const CARD_BADGES: readonly CardBadge[];
export declare const HERO_VARIANTS: readonly HeroVariant[];
export declare const SHELF_VARIANTS: readonly ShelfVariant[];
export declare const SHELF_DENSITIES: readonly ShelfDensity[];
export declare const ANNOUNCEMENT_LIVE_SOURCES: readonly AnnouncementLiveSource[];
export declare const EXPERIENCE_LEVELS: readonly ExperienceLevel[];
export declare const DYNAMIC_SORT_BY: readonly DynamicSortBy[];
export declare const DYNAMIC_FALLBACK_MODES: readonly DynamicFallbackMode[];
export declare const VERB_EXTRA_KINDS: readonly VerbExtraKind[];
export declare const PROFILE_VOCAB: Readonly<{
  readonly deployment: readonly string[];
  readonly role: readonly string[];
  readonly preferredEventRegion: readonly string[];
}>;
export declare const KNOWN_PERSONA_TAGS: readonly string[];
export declare const SECTION_TYPES: readonly LayoutSection['type'][];

// ---------------------------------------------------------------------------
// Document Types
// ---------------------------------------------------------------------------

export interface CampaignWindow {
  startsAt?: string;
  endsAt?: string;
}

export interface CtaLink {
  label: string;
  href: string;
}

export interface HeroVisual {
  src: string;
  imageAlt: string;
}

export interface CardOverride {
  titleOverride?: string;
  summaryOverride?: string;
  badgeOverride?: CardBadge | null;
  thumbnailOverride?: string;
  imageAlt?: string;
  ctaLabelOverride?: string;
}

export interface PinnedCardSlot {
  slotId: string;
  kind: ContentKind;
  refSlugOrId: string;
  customUrl?: string;
  requiresLogin: boolean;
  overrides: CardOverride;
}

export interface CanonicalShelfSlot {
  slotId: string;
  shelfEntryId?: string;
  title: string;
  url: string;
  description?: string;
  badge?: CardBadge | null;
  isExternal: boolean;
  isActive: boolean;
  requiresLogin: boolean;
  sortOrder: number;
  tagline?: string;
  whyItMatters?: string;
  linkStatus: HomepageLinkStatus;
  linkStatusOverride?: HomepageLinkStatus | null;
  personaTags: string[];
  personaWeight: number;
  personaHidden: string[];
  overrides: CardOverride;
}

export interface DynamicShelfRule {
  contentTypes: ContentKind[];
  kgConceptSlugs: string[];
  kgCommunityId?: number;
  tags: string[];
  verb?: HomepageVerb;
  experienceLevel?: ExperienceLevel;
  sortBy: DynamicSortBy;
  maxAgeDays: number;
  limit: number;
  fallbackMode: DynamicFallbackMode;
  fallbackItems: PinnedCardSlot[];
}

export interface SectionEnvelope {
  id: string;
  visible: boolean;
  personaTags: string[];
  personaHidden: string[];
  campaignWindow?: CampaignWindow;
}

export interface HeroBannerSection extends SectionEnvelope {
  type: 'hero-banner';
  variant: HeroVariant;
  theme: HeroThemeToken;
  badgeText?: string;
  headline: string;
  subtitle?: string;
  showVerbWhyItMatters?: boolean;
  primaryCta?: CtaLink;
  secondaryCta?: CtaLink;
  heroVisual?: HeroVisual;
}

export interface AnnouncementStripSection extends SectionEnvelope {
  type: 'announcement-strip';
  theme: HeroThemeToken;
  badgeText?: string;
  message: string;
  ctaLabel?: string;
  ctaHref?: string;
  dismissible: boolean;
  liveStatusSource: AnnouncementLiveSource;
}

export interface CustomShelfSection extends SectionEnvelope {
  type: 'custom-shelf';
  variant: ShelfVariant;
  density: ShelfDensity;
  title: string;
  subtitle?: string;
  iconName?: string;
  viewAll?: CtaLink;
  dataMode: 'manual' | 'dynamic';
  manualItems: PinnedCardSlot[];
  dynamicRule?: DynamicShelfRule;
}

export interface VerbCanonicalShelfSection extends SectionEnvelope {
  type: 'verb-canonical-shelf';
  shelfKey: HomepageShelfKey;
  variant: ShelfVariant;
  density: ShelfDensity;
  titleOverride?: string;
  subtitleOverride?: string;
  items: CanonicalShelfSlot[];
}

export interface EditorialStepOrPillar {
  stepNumber?: string;
  title: string;
  description: string;
  href?: string;
}

export interface EditorialComparisonRow {
  path: string;
  whenToChoose: string;
  guideLabel: string;
  guideHref: string;
}

export interface EditorialQuickLink {
  groupLabel?: string;
  label: string;
  href: string;
}

export interface EditorialCalloutSection extends SectionEnvelope {
  type: 'editorial-callout';
  theme: HeroThemeToken;
  heading: string;
  leadText: string;
  stepsHeading?: string;
  stepsOrPillars: EditorialStepOrPillar[];
  comparisonHeading?: string;
  comparisonRows: EditorialComparisonRow[];
  quickLinksHeading?: string;
  quickLinks: EditorialQuickLink[];
  footerNote?: string;
}

export interface SystemBandBase extends SectionEnvelope {
  heading?: string;
  subtitle?: string;
}

export interface VerbSpineSection extends SystemBandBase {
  type: 'verb-spine';
}

export interface ForYouRowSection extends SystemBandBase {
  type: 'for-you-row';
  maxItems?: number;
}

export interface EventsBandSection extends SystemBandBase {
  type: 'events-band';
  maxItems?: number;
  viewAllHref?: string;
}

export interface VideoBandSection extends SystemBandBase {
  type: 'video-band';
  maxItems?: number;
  viewAllHref?: string;
}

export interface FeaturedTopicsCarouselSection extends SystemBandBase {
  type: 'featured-topics-carousel';
  maxItems?: number;
}

export interface CommunityLaneSection extends SystemBandBase {
  type: 'community-lane';
  maxItems?: number;
}

export interface TopicClustersBandSection extends SystemBandBase {
  type: 'topic-clusters-band';
  maxItems?: number;
}

export interface DirectoryFooterSection extends SystemBandBase {
  type: 'directory-footer';
  showLoginLegend: boolean;
}

export interface VerbExtraSection extends SystemBandBase {
  type: 'verb-extra-section';
  extraKind: VerbExtraKind;
}

export type LayoutSection =
  | HeroBannerSection
  | AnnouncementStripSection
  | CustomShelfSection
  | VerbCanonicalShelfSection
  | EditorialCalloutSection
  | VerbSpineSection
  | ForYouRowSection
  | EventsBandSection
  | VideoBandSection
  | FeaturedTopicsCarouselSection
  | CommunityLaneSection
  | TopicClustersBandSection
  | DirectoryFooterSection
  | VerbExtraSection;

export interface SeoMeta {
  title: string;
  description: string;
}

export interface HomepageLayoutDocument {
  schemaVersion: 1;
  pageSlug: PageSlug;
  seoMeta: SeoMeta;
  sections: LayoutSection[];
}

export interface BlockRegistryEntry {
  readonly type: LayoutSection['type'];
  readonly label: string;
  readonly category: 'merchandising' | 'system';
  readonly description: string;
  readonly allowedPages: 'all' | 'home' | 'verb';
  readonly singleton: boolean;
  readonly supportsInlineEdit: boolean;
  readonly iconName: string;
  readonly createDefault: (id?: string, extra?: string) => LayoutSection;
}

export declare const BLOCK_REGISTRY: Readonly<Record<LayoutSection['type'], BlockRegistryEntry>>;

export declare const PageSlugSchema: z.ZodType<PageSlug>;
export declare const HomepageVerbSchema: z.ZodType<HomepageVerb>;
export declare const HomepageShelfKeySchema: z.ZodType<HomepageShelfKey>;
export declare const HomepageLinkStatusSchema: z.ZodType<HomepageLinkStatus>;
export declare const ContentKindSchema: z.ZodType<ContentKind>;
export declare const CardBadgeSchema: z.ZodType<CardBadge>;
export declare const HeroVariantSchema: z.ZodType<HeroVariant>;
export declare const ShelfVariantSchema: z.ZodType<ShelfVariant>;
export declare const ShelfDensitySchema: z.ZodType<ShelfDensity>;
export declare const AnnouncementLiveSourceSchema: z.ZodType<AnnouncementLiveSource>;
export declare const ExperienceLevelSchema: z.ZodType<ExperienceLevel>;
export declare const DynamicSortBySchema: z.ZodType<DynamicSortBy>;
export declare const DynamicFallbackModeSchema: z.ZodType<DynamicFallbackMode>;
export declare const VerbExtraKindSchema: z.ZodType<VerbExtraKind>;
export declare const PersonaTagSchema: z.ZodType<string>;
export declare const IsoDatetimeSchema: z.ZodType<string>;
export declare const SafeHrefSchema: z.ZodType<string>;
export declare const UuidSchema: z.ZodType<string>;
export declare const CardOverrideSchema: z.ZodType<CardOverride>;
export declare const PinnedCardSlotSchema: z.ZodType<PinnedCardSlot>;
export declare const CanonicalShelfSlotSchema: z.ZodType<CanonicalShelfSlot>;
export declare const DynamicShelfRuleSchema: z.ZodType<DynamicShelfRule>;
export declare const CampaignWindowSchema: z.ZodType<CampaignWindow>;
export declare const HeroBannerSectionSchema: z.ZodType<HeroBannerSection>;
export declare const AnnouncementStripSectionSchema: z.ZodType<AnnouncementStripSection>;
export declare const CustomShelfSectionSchema: z.ZodType<CustomShelfSection>;
export declare const VerbCanonicalShelfSectionSchema: z.ZodType<VerbCanonicalShelfSection>;
export declare const EditorialCalloutSectionSchema: z.ZodType<EditorialCalloutSection>;
export declare const SectionSchema: z.ZodType<LayoutSection>;
export declare const SeoMetaSchema: z.ZodType<SeoMeta>;
export declare const HomepageLayoutDocumentSchema: z.ZodType<HomepageLayoutDocument>;

export declare function isValidIsoDatetime(value: unknown): boolean;
export declare function isSafeHref(value: unknown): boolean;
export declare function generateUuid(): string;
export declare function createDefaultSection<T extends LayoutSection['type']>(
  type: T,
  overrides?: Partial<Extract<LayoutSection, { type: T }>>,
): Extract<LayoutSection, { type: T }>;
export declare function getAllowedBlocksForPage(pageSlug: PageSlug): BlockRegistryEntry[];
export declare function safeParseLayoutDocument(
  input: unknown,
): z.ZodSafeParseResult<HomepageLayoutDocument>;

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export interface DefaultWorkspaceOptions {
  shelfRows?: Array<Record<string, unknown>>;
  onSkippedRow?: (info: { reason: string; row: Record<string, unknown> }) => void;
}

export declare function createAiEditorialCalloutSection(): EditorialCalloutSection;
export declare function createDefaultHomeDocument(): HomepageLayoutDocument;
export declare function createDefaultVerbDocument(
  pageSlug: Exclude<PageSlug, 'home'>,
  options?: DefaultWorkspaceOptions,
): HomepageLayoutDocument;
export declare function createDefaultWorkspaceDocument(
  pageSlug: PageSlug,
  options?: DefaultWorkspaceOptions,
): HomepageLayoutDocument;
export declare function createAllDefaultWorkspaceDocuments(
  options?: DefaultWorkspaceOptions,
): Record<PageSlug, HomepageLayoutDocument>;

// ---------------------------------------------------------------------------
// Validator
// ---------------------------------------------------------------------------

export type DiagnosticCode =
  | 'SCHEMA_INVALID'
  | 'HERO_THEME_DISALLOWED'
  | 'MISSING_ALT_TEXT'
  | 'UNSAFE_URL_SCHEME'
  | 'BROKEN_INTERNAL_LINK'
  | 'EMPTY_MANUAL_SHELF'
  | 'EMPTY_DYNAMIC_SHELF'
  | 'VERB_CANONICAL_EMPTY'
  | 'CHAR_OVERFLOW_HARD'
  | 'INVALID_SCHEDULE_WINDOW'
  | 'CHAR_TRUNCATION_SOFT'
  | 'UNDERFILLED_GRID'
  | 'SLOW_EXTERNAL_LINK';

export interface ValidationDiagnostic {
  code: DiagnosticCode;
  severity: 'error' | 'warning';
  sectionId?: string;
  slotId?: string;
  fieldPath: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  canPublish: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ValidationDiagnostic[];
}

export interface ValidationOptions {
  knownInternalSlugs?: {
    tutorials?: Set<string> | string[];
    missions?: Set<string> | string[];
    groups?: Set<string> | string[];
    concepts?: Set<string> | string[];
  };
  resolveInternalHref?: (href: string) => boolean;
  dynamicShelfCounts?: Record<string, number>;
  scheduleWindow?: {
    publishAt?: string;
    unpublishAt?: string;
    now?: Date | string | number;
  };
}

export declare const DIAGNOSTIC_CODES: Readonly<Record<DiagnosticCode, DiagnosticCode>>;
export declare const SOFT_HERO_HEADLINE_MAX: number;
export declare const SOFT_CARD_TITLE_MAX: number;
export declare function validateHomepageLayoutDocument(
  doc: unknown,
  options?: ValidationOptions,
): ValidationResult;

// ---------------------------------------------------------------------------
// Isomorphic SSR Renderer & Display Helpers
// ---------------------------------------------------------------------------

export interface ResolvedCardData {
  title?: string;
  summary?: string;
  description?: string;
  href?: string;
  url?: string;
  badge?: CardBadge | null;
  thumbnail?: string;
  imageAlt?: string;
  ctaLabel?: string;
  isExternal?: boolean;
  requiresLogin?: boolean;
  kind?: ContentKind;
  slotId?: string;
  refSlugOrId?: string;
}

export interface ResolvedCardDisplay {
  slotId: string;
  shelfEntryId?: string;
  kind: ContentKind | string;
  refSlugOrId?: string;
  title: string;
  summary: string;
  safeHref: string | null;
  badge: CardBadge | null;
  thumbnail: string | null;
  imageAlt: string;
  ctaLabel: string | null;
  isExternal: boolean;
  requiresLogin: boolean;
  tagline: string;
  whyItMatters: string;
  effectiveLinkStatus: HomepageLinkStatus | string;
  isBroken: boolean;
  isActive: boolean;
}

export interface CanonicalShelfMeta {
  shelfKey: HomepageShelfKey;
  label: string;
  subtitle: string;
  iconName: string;
  tagline: string;
  whyItMatters: string;
}

export interface DefaultVerbDefinition {
  readonly verbKey: HomepageVerb;
  readonly label: string;
  readonly iconName: string;
  readonly href: string;
  readonly sortOrder: number;
  readonly tagline?: string;
  readonly whyItMatters?: string;
}

export interface RenderHomepageLayoutOptions {
  now?: Date | string | number;
  includeHidden?: boolean;
  dark?: boolean;
  pageSlug?: PageSlug;
  verbKey?: HomepageVerb | null;
  resolvedCardsMap?: Record<string, ResolvedCardData>;
  dynamicShelfItems?: Record<string, ResolvedCardData[]>;
  allShelfRows?: Array<Record<string, unknown>>;
  verbDefinitions?: Array<Record<string, unknown>>;
  shelfDefinitions?: Array<Record<string, unknown>>;
  featuredTopics?: { etag?: string; snapshot?: Array<Record<string, unknown>> };
  topicClusters?: { etag?: string; clusters?: Array<Record<string, unknown>> };
  curatedPaths?: Array<Record<string, unknown>>;
}

export declare const DEFAULT_SHELF_LABELS: Readonly<Record<HomepageShelfKey, string>>;
export declare const DEFAULT_VERB_DEFS: readonly DefaultVerbDefinition[];
export declare function escapeHtml(value: unknown): string;
export declare function formatBadgeLabel(badge: string): string;
export declare function isSectionActiveInWindow(
  section: { campaignWindow?: CampaignWindow },
  now?: Date | string | number,
): boolean;
export declare function resolveCardDisplay(
  slot: PinnedCardSlot | CanonicalShelfSlot | ResolvedCardData | Record<string, unknown>,
  resolvedCardsMap?: Record<string, ResolvedCardData>,
): ResolvedCardDisplay;
export declare function getCanonicalShelfMeta(
  section: VerbCanonicalShelfSection | Record<string, unknown>,
  shelfDefinitions?: Array<Record<string, unknown>>,
): CanonicalShelfMeta;
export declare function resolveCustomShelfCards(
  section: CustomShelfSection | Record<string, unknown>,
  options?: Pick<RenderHomepageLayoutOptions, 'resolvedCardsMap' | 'dynamicShelfItems'>,
): { cards: ResolvedCardDisplay[]; shouldHideEmpty: boolean; usedFallback: boolean };
export declare function resolveCanonicalShelfCards(
  section: VerbCanonicalShelfSection | Record<string, unknown>,
  options?: Pick<RenderHomepageLayoutOptions, 'resolvedCardsMap'>,
): ResolvedCardDisplay[];
export declare function groupQuickLinks(
  quickLinks: EditorialQuickLink[] | undefined,
): Array<{ groupLabel: string; links: EditorialQuickLink[] }>;
export declare function renderSectionHtml(
  section: LayoutSection | Record<string, unknown>,
  options?: RenderHomepageLayoutOptions,
): string;
export declare function renderHomepageLayoutHtml(
  document: HomepageLayoutDocument | Record<string, unknown>,
  options?: RenderHomepageLayoutOptions,
): string;
