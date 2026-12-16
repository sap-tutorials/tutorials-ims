// packages/homepage-layout/validator.js
//
// Shared client + server guardrail validator for HomepageLayoutDocument (#3474).
// Returns structured ValidationDiagnostic[] with blocking `error`s (publish gate)
// and advisory `warning`s (editor UX nudges).
//
// Blocking error codes:
//   - SCHEMA_INVALID
//   - HERO_THEME_DISALLOWED
//   - MISSING_ALT_TEXT
//   - UNSAFE_URL_SCHEME
//   - BROKEN_INTERNAL_LINK
//   - EMPTY_MANUAL_SHELF
//   - EMPTY_DYNAMIC_SHELF
//   - VERB_CANONICAL_EMPTY
//   - CHAR_OVERFLOW_HARD
//   - INVALID_SCHEDULE_WINDOW
//
// Advisory warning codes:
//   - CHAR_TRUNCATION_SOFT
//   - UNDERFILLED_GRID
//   - SLOW_EXTERNAL_LINK

import {
  isApprovedHeroTheme,
  isLegacyDisallowedTheme,
} from './palettes.js';
import {
  BLOCK_REGISTRY,
  HomepageLayoutDocumentSchema,
  isSafeHref,
  isValidIsoDatetime,
} from './schema.js';

export const DIAGNOSTIC_CODES = Object.freeze({
  SCHEMA_INVALID: 'SCHEMA_INVALID',
  HERO_THEME_DISALLOWED: 'HERO_THEME_DISALLOWED',
  MISSING_ALT_TEXT: 'MISSING_ALT_TEXT',
  UNSAFE_URL_SCHEME: 'UNSAFE_URL_SCHEME',
  BROKEN_INTERNAL_LINK: 'BROKEN_INTERNAL_LINK',
  EMPTY_MANUAL_SHELF: 'EMPTY_MANUAL_SHELF',
  EMPTY_DYNAMIC_SHELF: 'EMPTY_DYNAMIC_SHELF',
  VERB_CANONICAL_EMPTY: 'VERB_CANONICAL_EMPTY',
  CHAR_OVERFLOW_HARD: 'CHAR_OVERFLOW_HARD',
  INVALID_SCHEDULE_WINDOW: 'INVALID_SCHEDULE_WINDOW',
  CHAR_TRUNCATION_SOFT: 'CHAR_TRUNCATION_SOFT',
  UNDERFILLED_GRID: 'UNDERFILLED_GRID',
  SLOW_EXTERNAL_LINK: 'SLOW_EXTERNAL_LINK',
});

// Soft mobile (375px) truncation thresholds
export const SOFT_HERO_HEADLINE_MAX = 65;
export const SOFT_CARD_TITLE_MAX = 75;

// Hard character limits matching schema.js
const HARD_LIMITS = Object.freeze({
  seoTitle: 80,
  seoDescription: 200,
  heroHeadline: 90,
  heroSubtitle: 220,
  heroBadge: 32,
  announcementMessage: 160,
  announcementBadge: 24,
  ctaLabel: 32,
  shelfTitle: 80,
  shelfSubtitle: 180,
  cardTitle: 120,
  cardSummary: 240,
  imageAlt: 160,
  editorialHeading: 120,
  editorialLead: 600,
});

const KNOWN_STATIC_INTERNAL_ROUTES = new Set([
  '/',
  '/learn/',
  '/build/',
  '/integrate/',
  '/model/',
  '/operate/',
  '/ai/',
  '/connect/',
  '/browse/',
  '/tutorial-navigator/',
  '/missions/',
  '/groups/',
  '/topics/',
  '/concepts/',
  '/channels/',
  '/developer-advocates/',
  '/devtoberfest/',
  '/teched/',
  '/teched/schedule/',
  '/teched/calendar/',
  '/whats-new/',
  '/ontology/',
  '/explore/',
]);

// Multi-segment dynamic route prefixes whose slugs are not enumerated in
// knownInternalSlugs (e.g. /topics/cap/, /authors/octocat/, /channels/slug/).
const DYNAMIC_UNCHECKED_PREFIXES = new Set([
  'topics',
  'authors',
  'channels',
  'developer-advocates',
  'puzzles',
  'images',
  'img',
]);

function normalizeSlugSet(input) {
  if (!input) return null;
  if (input instanceof Set) {
    const out = new Set();
    for (const s of input) {
      if (typeof s === 'string') out.add(s.toLowerCase());
    }
    return out;
  }
  if (Array.isArray(input)) {
    return new Set(input.filter((s) => typeof s === 'string').map((s) => s.toLowerCase()));
  }
  return null;
}

/**
 * Resolve an internal link against optional knownInternalSlugs or resolver callback.
 * Returns `true` if valid or unchecked, `false` if definitively broken.
 *
 * @param {string} href
 * @param {{
 *   knownInternalSlugs?: {
 *     tutorials?: Set<string> | string[],
 *     missions?: Set<string> | string[],
 *     groups?: Set<string> | string[],
 *     concepts?: Set<string> | string[],
 *   },
 *   resolveInternalHref?: (href: string) => boolean,
 * }} options
 */
function checkInternalHrefExists(href, options) {
  if (typeof href !== 'string' || !href.startsWith('/')) return true;

  if (typeof options.resolveInternalHref === 'function') {
    return Boolean(options.resolveInternalHref(href));
  }

  const slugs = options.knownInternalSlugs;
  if (!slugs) return true;

  const cleanPath = href.split(/[?#]/, 1)[0].toLowerCase();
  const normalized = cleanPath.endsWith('/') ? cleanPath : `${cleanPath}/`;
  if (KNOWN_STATIC_INTERNAL_ROUTES.has(normalized)) return true;

  const matchEntity =
    /^\/(tutorials|missions|groups|concepts)\/([a-z0-9][a-z0-9._-]*)\/?$/i.exec(cleanPath);
  if (matchEntity) {
    const kind = matchEntity[1].toLowerCase();
    const slug = matchEntity[2].toLowerCase();
    const set = normalizeSlugSet(slugs[kind]);
    if (set) {
      return set.has(slug);
    }
    return true;
  }

  const firstSeg = cleanPath.replace(/^\/+/, '').split('/')[0];
  if (DYNAMIC_UNCHECKED_PREFIXES.has(firstSeg)) {
    return true;
  }

  // Unknown static route not in KNOWN_STATIC_INTERNAL_ROUTES (e.g. /typo-page/)
  return false;
}

/**
 * Validate a HomepageLayoutDocument with both client-side and optional
 * server-backed guardrails.
 *
 * Runs Zod `safeParse` FIRST so omitted schema defaults (`dataMode: 'manual'`,
 * `variant: 'highlight-grid-3'`, `visible: true`, `fallbackMode`, etc.) are
 * always materialized before semantic guardrails execute. When the document
 * fails schema parsing, semantic guardrails still run against the raw object
 * with explicit default fallbacks so targeted diagnostic codes surface clearly.
 *
 * @param {unknown} doc
 * @param {{
 *   knownInternalSlugs?: {
 *     tutorials?: Set<string> | string[],
 *     missions?: Set<string> | string[],
 *     groups?: Set<string> | string[],
 *     concepts?: Set<string> | string[],
 *   },
 *   resolveInternalHref?: (href: string) => boolean,
 *   dynamicShelfCounts?: Record<string, number>,
 *   scheduleWindow?: { publishAt?: string, unpublishAt?: string, now?: Date | string | number },
 * }} [options]
 */
export function validateHomepageLayoutDocument(doc, options = {}) {
  /** @type {Array<{ code: string, severity: 'error' | 'warning', sectionId?: string, slotId?: string, fieldPath: string, message: string }>} */
  const diagnostics = [];
  const seenKeys = new Set();

  const pushDiag = (entry) => {
    const key = `${entry.code}|${entry.sectionId || ''}|${entry.slotId || ''}|${entry.fieldPath}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    diagnostics.push(entry);
  };

  const checkHardLength = (value, max, fieldPath, label, sectionId, slotId) => {
    if (typeof value === 'string' && value.length > max) {
      pushDiag({
        code: DIAGNOSTIC_CODES.CHAR_OVERFLOW_HARD,
        severity: 'error',
        ...(sectionId ? { sectionId } : {}),
        ...(slotId ? { slotId } : {}),
        fieldPath,
        message: `${label} exceeds maximum length of ${max} characters (${value.length}/${max}).`,
      });
    }
  };

  const checkHref = (value, fieldPath, sectionId, slotId) => {
    if (value === undefined || value === null || value === '') return;
    if (!isSafeHref(value)) {
      pushDiag({
        code: DIAGNOSTIC_CODES.UNSAFE_URL_SCHEME,
        severity: 'error',
        ...(sectionId ? { sectionId } : {}),
        ...(slotId ? { slotId } : {}),
        fieldPath,
        message: `Unsafe URL "${String(value)}": links and media must start with "/" or "https://".`,
      });
      return;
    }
    if (!checkInternalHrefExists(value, options)) {
      pushDiag({
        code: DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK,
        severity: 'error',
        ...(sectionId ? { sectionId } : {}),
        ...(slotId ? { slotId } : {}),
        fieldPath,
        message: `Internal destination "${value}" does not match an active published page or entity.`,
      });
    }
  };

  const checkCardOverrides = (overrides, basePath, sectionId, slotId) => {
    if (!overrides || typeof overrides !== 'object') return;
    checkHardLength(overrides.titleOverride, HARD_LIMITS.cardTitle, `${basePath}.titleOverride`, 'Card title override', sectionId, slotId);
    checkHardLength(overrides.summaryOverride, HARD_LIMITS.cardSummary, `${basePath}.summaryOverride`, 'Card summary override', sectionId, slotId);
    checkHardLength(overrides.ctaLabelOverride, HARD_LIMITS.ctaLabel, `${basePath}.ctaLabelOverride`, 'Card CTA label override', sectionId, slotId);
    checkHardLength(overrides.imageAlt, HARD_LIMITS.imageAlt, `${basePath}.imageAlt`, 'Image alt text', sectionId, slotId);

    if (
      typeof overrides.titleOverride === 'string' &&
      overrides.titleOverride.length > SOFT_CARD_TITLE_MAX &&
      overrides.titleOverride.length <= HARD_LIMITS.cardTitle
    ) {
      pushDiag({
        code: DIAGNOSTIC_CODES.CHAR_TRUNCATION_SOFT,
        severity: 'warning',
        sectionId,
        slotId,
        fieldPath: `${basePath}.titleOverride`,
        message: `Card title override (${overrides.titleOverride.length} chars) exceeds ${SOFT_CARD_TITLE_MAX} chars and may wrap or truncate on 375px Mobile.`,
      });
    }

    if (overrides.thumbnailOverride) {
      checkHref(overrides.thumbnailOverride, `${basePath}.thumbnailOverride`, sectionId, slotId);
      if (!overrides.imageAlt || typeof overrides.imageAlt !== 'string' || overrides.imageAlt.trim().length === 0) {
        pushDiag({
          code: DIAGNOSTIC_CODES.MISSING_ALT_TEXT,
          severity: 'error',
          sectionId,
          slotId,
          fieldPath: `${basePath}.imageAlt`,
          message: 'Non-empty alt text (imageAlt) is required whenever thumbnailOverride is set.',
        });
      }
    }
  };

  // 1. Optional schedule window validation (for scheduleHomepageLayout)
  if (options.scheduleWindow) {
    const { publishAt, unpublishAt } = options.scheduleWindow;
    const nowMs =
      options.scheduleWindow.now !== undefined
        ? new Date(options.scheduleWindow.now).getTime()
        : Date.now();

    if (Number.isNaN(nowMs)) {
      pushDiag({
        code: DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
        severity: 'error',
        fieldPath: 'scheduleWindow.now',
        message: 'Schedule reference clock (now) is invalid.',
      });
    } else if (!publishAt || !isValidIsoDatetime(publishAt)) {
      pushDiag({
        code: DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
        severity: 'error',
        fieldPath: 'scheduleWindow.publishAt',
        message: 'Scheduled publishAt must be a valid ISO-8601 timestamp.',
      });
    } else {
      const pubMs = Date.parse(publishAt);
      if (pubMs <= nowMs) {
        pushDiag({
          code: DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
          severity: 'error',
          fieldPath: 'scheduleWindow.publishAt',
          message: 'Scheduled publishAt must be in the future.',
        });
      }
      if (unpublishAt !== undefined && unpublishAt !== null && unpublishAt !== '') {
        if (!isValidIsoDatetime(unpublishAt) || Date.parse(unpublishAt) <= pubMs) {
          pushDiag({
            code: DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
            severity: 'error',
            fieldPath: 'scheduleWindow.unpublishAt',
            message: 'Scheduled unpublishAt must be strictly after publishAt.',
          });
        }
      }
    }
  }

  // 2. Basic root guard + Zod parse first (so defaults are materialized!)
  if (!doc || typeof doc !== 'object') {
    pushDiag({
      code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
      severity: 'error',
      fieldPath: '$',
      message: 'Layout document must be a JSON object.',
    });
    return finalizeResult(diagnostics);
  }

  const parsed = HomepageLayoutDocumentSchema.safeParse(doc);
  const d = /** @type {Record<string, any>} */ (parsed.success ? parsed.data : doc);

  // SEO meta checks
  if (d.seoMeta && typeof d.seoMeta === 'object') {
    checkHardLength(d.seoMeta.title, HARD_LIMITS.seoTitle, 'seoMeta.title', 'SEO title');
    checkHardLength(d.seoMeta.description, HARD_LIMITS.seoDescription, 'seoMeta.description', 'SEO description');
  }

  const sections = Array.isArray(d.sections) ? d.sections : [];
  const isHomePage = d.pageSlug === 'home';
  const isVerbPage = typeof d.pageSlug === 'string' && d.pageSlug.startsWith('verb-');
  const seenSectionIds = new Set();
  const seenSlotIds = new Set();
  const singletonCounts = new Map();
  let verbCanonicalActiveCount = 0;

  const trackSlotId = (slotId, fieldPath, sectionId) => {
    if (typeof slotId !== 'string' || !slotId) return;
    if (seenSlotIds.has(slotId)) {
      pushDiag({
        code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
        severity: 'error',
        sectionId,
        slotId,
        fieldPath,
        message: `Duplicate card slotId "${slotId}" detected across layout document.`,
      });
    } else {
      seenSlotIds.add(slotId);
    }
  };

  // 3. Semantic per-section checks (on Zod-defaulted document when valid, or raw with fallbacks)
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec || typeof sec !== 'object') continue;
    const sectionId = typeof sec.id === 'string' ? sec.id : undefined;
    const base = `sections[${i}]`;
    const isVisible = sec.visible !== false;

    // Section ID uniqueness
    if (sectionId) {
      if (seenSectionIds.has(sectionId)) {
        pushDiag({
          code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
          severity: 'error',
          sectionId,
          fieldPath: `${base}.id`,
          message: `Duplicate section id "${sectionId}" detected in layout document.`,
        });
      } else {
        seenSectionIds.add(sectionId);
      }
    }

    // BLOCK_REGISTRY allowedPages & singleton enforcement
    const reg = typeof sec.type === 'string' ? BLOCK_REGISTRY[sec.type] : undefined;
    if (reg) {
      if (isHomePage && reg.allowedPages === 'verb') {
        pushDiag({
          code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
          severity: 'error',
          sectionId,
          fieldPath: `${base}.type`,
          message: `Section type "${sec.type}" is only allowed on verb-* workspaces, not "home".`,
        });
      } else if (isVerbPage && reg.allowedPages === 'home') {
        pushDiag({
          code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
          severity: 'error',
          sectionId,
          fieldPath: `${base}.type`,
          message: `Section type "${sec.type}" is only allowed on the "home" workspace, not "${d.pageSlug}".`,
        });
      }

      if (reg.singleton) {
        const count = (singletonCounts.get(sec.type) || 0) + 1;
        singletonCounts.set(sec.type, count);
        if (count > 1) {
          pushDiag({
            code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
            severity: 'error',
            sectionId,
            fieldPath: `${base}.type`,
            message: `Singleton section type "${sec.type}" may appear at most once per workspace.`,
          });
        }
      }
    }

    // Campaign window check on any section
    if (sec.campaignWindow && typeof sec.campaignWindow === 'object') {
      const { startsAt, endsAt } = sec.campaignWindow;
      if (startsAt && endsAt && isValidIsoDatetime(startsAt) && isValidIsoDatetime(endsAt)) {
        if (Date.parse(endsAt) <= Date.parse(startsAt)) {
          pushDiag({
            code: DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
            severity: 'error',
            sectionId,
            fieldPath: `${base}.campaignWindow.endsAt`,
            message: 'Section campaignWindow.endsAt must be after startsAt.',
          });
        }
      }
    }

    // Theme palette check on themed blocks
    if (
      (sec.type === 'hero-banner' ||
        sec.type === 'announcement-strip' ||
        sec.type === 'editorial-callout') &&
      sec.theme !== undefined
    ) {
      if (!isApprovedHeroTheme(sec.theme)) {
        const legacyHint = isLegacyDisallowedTheme(sec.theme)
          ? ' Legacy gold/yellow/amber tokens are disallowed.'
          : '';
        pushDiag({
          code: DIAGNOSTIC_CODES.HERO_THEME_DISALLOWED,
          severity: 'error',
          sectionId,
          fieldPath: `${base}.theme`,
          message: `Theme "${String(sec.theme)}" is not in the approved SAP Blue / Joule Purple palette.${legacyHint}`,
        });
      }
    }

    if (sec.type === 'hero-banner') {
      checkHardLength(sec.headline, HARD_LIMITS.heroHeadline, `${base}.headline`, 'Hero headline', sectionId);
      checkHardLength(sec.subtitle, HARD_LIMITS.heroSubtitle, `${base}.subtitle`, 'Hero subtitle', sectionId);
      checkHardLength(sec.badgeText, HARD_LIMITS.heroBadge, `${base}.badgeText`, 'Hero badge', sectionId);

      if (
        typeof sec.headline === 'string' &&
        sec.headline.length > SOFT_HERO_HEADLINE_MAX &&
        sec.headline.length <= HARD_LIMITS.heroHeadline
      ) {
        pushDiag({
          code: DIAGNOSTIC_CODES.CHAR_TRUNCATION_SOFT,
          severity: 'warning',
          sectionId,
          fieldPath: `${base}.headline`,
          message: `Hero headline (${sec.headline.length} chars) exceeds ${SOFT_HERO_HEADLINE_MAX} chars and may wrap heavily on 375px Mobile.`,
        });
      }

      if (sec.primaryCta) {
        checkHardLength(sec.primaryCta.label, HARD_LIMITS.ctaLabel, `${base}.primaryCta.label`, 'Primary CTA label', sectionId);
        checkHref(sec.primaryCta.href, `${base}.primaryCta.href`, sectionId);
      }
      if (sec.secondaryCta) {
        checkHardLength(sec.secondaryCta.label, HARD_LIMITS.ctaLabel, `${base}.secondaryCta.label`, 'Secondary CTA label', sectionId);
        checkHref(sec.secondaryCta.href, `${base}.secondaryCta.href`, sectionId);
      }
      if (sec.heroVisual) {
        checkHref(sec.heroVisual.src, `${base}.heroVisual.src`, sectionId);
        checkHardLength(sec.heroVisual.imageAlt, HARD_LIMITS.imageAlt, `${base}.heroVisual.imageAlt`, 'Hero visual alt text', sectionId);
        if (!sec.heroVisual.imageAlt || typeof sec.heroVisual.imageAlt !== 'string' || sec.heroVisual.imageAlt.trim().length === 0) {
          pushDiag({
            code: DIAGNOSTIC_CODES.MISSING_ALT_TEXT,
            severity: 'error',
            sectionId,
            fieldPath: `${base}.heroVisual.imageAlt`,
            message: 'Hero visual requires non-empty alt text (imageAlt) for WCAG accessibility.',
          });
        }
      }
    }

    if (sec.type === 'announcement-strip') {
      checkHardLength(sec.message, HARD_LIMITS.announcementMessage, `${base}.message`, 'Announcement message', sectionId);
      checkHardLength(sec.badgeText, HARD_LIMITS.announcementBadge, `${base}.badgeText`, 'Announcement badge', sectionId);
      checkHardLength(sec.ctaLabel, HARD_LIMITS.ctaLabel, `${base}.ctaLabel`, 'Announcement CTA label', sectionId);
      checkHref(sec.ctaHref, `${base}.ctaHref`, sectionId);
    }

    if (sec.type === 'custom-shelf') {
      const dataMode = sec.dataMode ?? 'manual';
      const variant = sec.variant ?? 'highlight-grid-3';

      checkHardLength(sec.title, HARD_LIMITS.shelfTitle, `${base}.title`, 'Shelf title', sectionId);
      checkHardLength(sec.subtitle, HARD_LIMITS.shelfSubtitle, `${base}.subtitle`, 'Shelf subtitle', sectionId);
      if (sec.viewAll) {
        checkHardLength(sec.viewAll.label, HARD_LIMITS.ctaLabel, `${base}.viewAll.label`, 'View all label', sectionId);
        checkHref(sec.viewAll.href, `${base}.viewAll.href`, sectionId);
      }

      const manualItems = Array.isArray(sec.manualItems) ? sec.manualItems : [];
      for (let j = 0; j < manualItems.length; j++) {
        const slot = manualItems[j];
        const slotId = typeof slot?.slotId === 'string' ? slot.slotId : undefined;
        trackSlotId(slotId, `${base}.manualItems[${j}].slotId`, sectionId);
        checkHref(slot?.customUrl, `${base}.manualItems[${j}].customUrl`, sectionId, slotId);
        checkCardOverrides(slot?.overrides, `${base}.manualItems[${j}].overrides`, sectionId, slotId);
      }

      const fallbackItems = Array.isArray(sec.dynamicRule?.fallbackItems)
        ? sec.dynamicRule.fallbackItems
        : [];
      for (let j = 0; j < fallbackItems.length; j++) {
        const slot = fallbackItems[j];
        const slotId = typeof slot?.slotId === 'string' ? slot.slotId : undefined;
        trackSlotId(slotId, `${base}.dynamicRule.fallbackItems[${j}].slotId`, sectionId);
        checkHref(slot?.customUrl, `${base}.dynamicRule.fallbackItems[${j}].customUrl`, sectionId, slotId);
        checkCardOverrides(slot?.overrides, `${base}.dynamicRule.fallbackItems[${j}].overrides`, sectionId, slotId);
      }

      let resolvedCount = 0;
      if (dataMode === 'manual') {
        resolvedCount = manualItems.length;
        if (isVisible && resolvedCount === 0) {
          pushDiag({
            code: DIAGNOSTIC_CODES.EMPTY_MANUAL_SHELF,
            severity: 'error',
            sectionId,
            fieldPath: `${base}.manualItems`,
            message: `Visible manual shelf "${sec.title || sectionId || 'Untitled'}" has 0 curated items.`,
          });
        }
      } else if (dataMode === 'dynamic') {
        const hasResolvedCount =
          options.dynamicShelfCounts &&
          sectionId &&
          typeof options.dynamicShelfCounts[sectionId] === 'number';
        const dynamicCount = hasResolvedCount ? options.dynamicShelfCounts[sectionId] : null;
        const fallbackMode = sec.dynamicRule?.fallbackMode || 'relax_freshness';

        if (!sec.dynamicRule) {
          if (isVisible) {
            pushDiag({
              code: DIAGNOSTIC_CODES.EMPTY_DYNAMIC_SHELF,
              severity: 'error',
              sectionId,
              fieldPath: `${base}.dynamicRule`,
              message: `Visible dynamic shelf "${sec.title || sectionId || 'Untitled'}" is missing a Knowledge Graph query rule.`,
            });
          }
        } else if (isVisible && dynamicCount === 0 && fallbackMode !== 'hide_shelf' && fallbackItems.length === 0) {
          pushDiag({
            code: DIAGNOSTIC_CODES.EMPTY_DYNAMIC_SHELF,
            severity: 'error',
            sectionId,
            fieldPath: `${base}.dynamicRule`,
            message: `Dynamic shelf "${sec.title || sectionId || 'Untitled'}" resolved 0 items with no fallback items and fallbackMode="${fallbackMode}".`,
          });
        }

        if (dynamicCount !== null) {
          resolvedCount = dynamicCount > 0 ? dynamicCount : fallbackItems.length;
        } else {
          resolvedCount = sec.dynamicRule?.limit ?? 0;
        }
      }

      if (isVisible && variant === 'highlight-grid-3' && resolvedCount > 0 && resolvedCount < 3) {
        pushDiag({
          code: DIAGNOSTIC_CODES.UNDERFILLED_GRID,
          severity: 'warning',
          sectionId,
          fieldPath: `${base}.variant`,
          message: `3-Card Highlight Grid shelf "${sec.title || 'Untitled'}" resolves only ${resolvedCount} item(s); add at least 3 cards or switch variants.`,
        });
      }
    }

    if (sec.type === 'verb-canonical-shelf') {
      const variant = sec.variant ?? 'compact-link-list';
      checkHardLength(sec.titleOverride, HARD_LIMITS.shelfTitle, `${base}.titleOverride`, 'Shelf title override', sectionId);
      checkHardLength(sec.subtitleOverride, HARD_LIMITS.shelfSubtitle, `${base}.subtitleOverride`, 'Shelf subtitle override', sectionId);

      const items = Array.isArray(sec.items) ? sec.items : [];
      let shelfActiveCount = 0;

      for (let j = 0; j < items.length; j++) {
        const slot = items[j];
        if (!slot || typeof slot !== 'object') continue;
        const slotId = typeof slot.slotId === 'string' ? slot.slotId : undefined;
        const slotPath = `${base}.items[${j}]`;

        trackSlotId(slotId, `${slotPath}.slotId`, sectionId);
        checkHardLength(slot.title, HARD_LIMITS.cardTitle, `${slotPath}.title`, 'Shelf link title', sectionId, slotId);
        checkHref(slot.url, `${slotPath}.url`, sectionId, slotId);
        checkCardOverrides(slot.overrides, `${slotPath}.overrides`, sectionId, slotId);

        const displayTitle = slot.overrides?.titleOverride || slot.title;
        if (
          typeof displayTitle === 'string' &&
          displayTitle.length > SOFT_CARD_TITLE_MAX &&
          displayTitle.length <= HARD_LIMITS.cardTitle &&
          !slot.overrides?.titleOverride
        ) {
          pushDiag({
            code: DIAGNOSTIC_CODES.CHAR_TRUNCATION_SOFT,
            severity: 'warning',
            sectionId,
            slotId,
            fieldPath: `${slotPath}.title`,
            message: `Link title (${displayTitle.length} chars) exceeds ${SOFT_CARD_TITLE_MAX} chars and may wrap on 375px Mobile.`,
          });
        }

        const effectiveLinkStatus = slot.linkStatusOverride || slot.linkStatus || 'UNKNOWN';
        const isActive = slot.isActive !== false;

        if (isVisible && isActive) {
          if (effectiveLinkStatus === 'BROKEN') {
            pushDiag({
              code: DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK,
              severity: 'error',
              sectionId,
              slotId,
              fieldPath: `${slotPath}.url`,
              message: `Canonical shelf link "${slot.title || slot.url}" is flagged BROKEN by link-health checks (fix URL, hide item, or set linkStatusOverride).`,
            });
          } else {
            shelfActiveCount++;
            verbCanonicalActiveCount++;
            if (effectiveLinkStatus === 'SLOW') {
              pushDiag({
                code: DIAGNOSTIC_CODES.SLOW_EXTERNAL_LINK,
                severity: 'warning',
                sectionId,
                slotId,
                fieldPath: `${slotPath}.url`,
                message: `Canonical shelf link "${slot.title || slot.url}" is flagged SLOW by link-health checks.`,
              });
            }
          }
        }
      }

      if (isVisible && variant === 'highlight-grid-3' && shelfActiveCount > 0 && shelfActiveCount < 3) {
        pushDiag({
          code: DIAGNOSTIC_CODES.UNDERFILLED_GRID,
          severity: 'warning',
          sectionId,
          fieldPath: `${base}.variant`,
          message: `3-Card Highlight Grid on canonical shelf ${sec.shelfKey} has only ${shelfActiveCount} active link(s).`,
        });
      }
    }

    if (sec.type === 'editorial-callout') {
      checkHardLength(sec.heading, HARD_LIMITS.editorialHeading, `${base}.heading`, 'Editorial heading', sectionId);
      checkHardLength(sec.leadText, HARD_LIMITS.editorialLead, `${base}.leadText`, 'Editorial lead text', sectionId);
      if (Array.isArray(sec.stepsOrPillars)) {
        sec.stepsOrPillars.forEach((step, j) => {
          checkHref(step?.href, `${base}.stepsOrPillars[${j}].href`, sectionId);
        });
      }
      if (Array.isArray(sec.comparisonRows)) {
        sec.comparisonRows.forEach((row, j) => {
          checkHref(row?.guideHref, `${base}.comparisonRows[${j}].guideHref`, sectionId);
        });
      }
      if (Array.isArray(sec.quickLinks)) {
        sec.quickLinks.forEach((ql, j) => {
          checkHref(ql?.href, `${base}.quickLinks[${j}].href`, sectionId);
        });
      }
    }

    if (sec.type === 'events-band' || sec.type === 'video-band') {
      checkHref(sec.viewAllHref, `${base}.viewAllHref`, sectionId);
    }
  }

  // 4. Verb page canonical shelf invariant (mirrors scripts/check-verb-shelves.cjs: >= 1 active row per verb)
  if (isVerbPage && verbCanonicalActiveCount === 0) {
    pushDiag({
      code: DIAGNOSTIC_CODES.VERB_CANONICAL_EMPTY,
      severity: 'error',
      fieldPath: 'sections',
      message: `Verb workspace "${d.pageSlug}" must have at least 1 visible active canonical link across START_HERE / REFERENCE / TOOLS / KEEP_CURRENT.`,
    });
  }

  // 5. Append any remaining Zod structural validation issues not already reported
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const pathStr = formatZodPath(issue.path);
      const secIdx =
        issue.path[0] === 'sections' && typeof issue.path[1] === 'number'
          ? issue.path[1]
          : -1;
      const sectionId =
        secIdx >= 0 && typeof sections[secIdx]?.id === 'string'
          ? sections[secIdx].id
          : undefined;

      const alreadyReported = diagnostics.some(
        (existing) => existing.severity === 'error' && existing.fieldPath === pathStr,
      );
      if (alreadyReported) continue;

      pushDiag({
        code: DIAGNOSTIC_CODES.SCHEMA_INVALID,
        severity: 'error',
        ...(sectionId ? { sectionId } : {}),
        fieldPath: pathStr || '$',
        message: issue.message,
      });
    }
  }

  return finalizeResult(diagnostics);
}

/**
 * Format Zod path array (e.g. ['sections', 0, 'headline']) into 'sections[0].headline'.
 * @param {Array<string | number>} pathParts
 */
function formatZodPath(pathParts) {
  let out = '';
  for (const part of pathParts) {
    if (typeof part === 'number') {
      out += `[${part}]`;
    } else {
      out += out ? `.${part}` : String(part);
    }
  }
  return out;
}

function finalizeResult(diagnostics) {
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  return {
    valid: errorCount === 0,
    canPublish: errorCount === 0,
    errorCount,
    warningCount,
    diagnostics,
  };
}
