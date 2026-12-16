// packages/homepage-layout/ssr-renderer.js
//
// Isomorphic zero-React, XSS-safe SSR HTML renderer for HomepageLayoutDocument (#3474).
// Renders all 8 portal gateway workspaces (Home + 7 Verb Hubs) and all 14 registered
// section block types while preserving every existing portal CSS class and Vue island
// mount hook (`data-app`, `data-island`, `data-personalize`, `data-hp-theme`).
//
// Runs identically in:
//   - CAP Node.js runtime (`srv/lib/_shared/homepage-layout.bundle.mjs`)
//   - Browser / Vite WYSIWYG "Full SSR Preview" mode (`app/homepage-editor/`)
//   - Unit & parity tests (`test/unit/homepage-layout/ssr-parity.test.js`)

import { isApprovedHeroTheme } from './palettes.js';
import {
  ANNOUNCEMENT_LIVE_SOURCES,
  CARD_BADGES,
  HERO_VARIANTS,
  HOMEPAGE_SHELF_KEYS,
  isSafeHref,
  isValidIsoDatetime,
  PAGE_WORKSPACE_BY_SLUG,
  SHELF_DENSITIES,
  SHELF_VARIANTS,
  VERB_EXTRA_KINDS,
} from './schema.js';

const HERO_VARIANT_SET = new Set(HERO_VARIANTS);
const SHELF_VARIANT_SET = new Set(SHELF_VARIANTS);
const SHELF_DENSITY_SET = new Set(SHELF_DENSITIES);
const CARD_BADGE_SET = new Set(CARD_BADGES);
const SHELF_KEY_SET = new Set(HOMEPAGE_SHELF_KEYS);
const LIVE_SOURCE_SET = new Set(ANNOUNCEMENT_LIVE_SOURCES);
const EXTRA_KIND_SET = new Set(VERB_EXTRA_KINDS);

export const DEFAULT_SHELF_LABELS = Object.freeze({
  START_HERE: 'Start here',
  REFERENCE: 'Reference',
  TOOLS: 'Tools & samples',
  KEEP_CURRENT: 'Keep current',
});

export const DEFAULT_VERB_DEFS = Object.freeze([
  Object.freeze({
    verbKey: 'LEARN',
    label: 'Learn',
    iconName: 'learning-assistant',
    href: '/learn/',
    sortOrder: 10,
  }),
  Object.freeze({
    verbKey: 'BUILD',
    label: 'Build',
    iconName: 'developer-settings',
    href: '/build/',
    sortOrder: 20,
  }),
  Object.freeze({
    verbKey: 'INTEGRATE',
    label: 'Integrate',
    iconName: 'chain-link',
    href: '/integrate/',
    sortOrder: 30,
  }),
  Object.freeze({
    verbKey: 'MODEL',
    label: 'Model',
    iconName: 'database',
    href: '/model/',
    sortOrder: 35,
  }),
  Object.freeze({
    verbKey: 'OPERATE',
    label: 'Operate',
    iconName: 'settings',
    href: '/operate/',
    sortOrder: 40,
  }),
  Object.freeze({
    verbKey: 'AI',
    label: 'Extend with AI',
    iconName: 'da',
    href: '/ai/',
    sortOrder: 50,
  }),
  Object.freeze({
    verbKey: 'CONNECT',
    label: 'Connect',
    iconName: 'customer-and-contacts',
    href: '/connect/',
    sortOrder: 60,
  }),
]);

const VERB_HREF_MAP = Object.freeze(
  Object.fromEntries(DEFAULT_VERB_DEFS.map((v) => [v.verbKey, v.href])),
);

const LOGIN_LOCK_SVG =
  '<span class="hp-login-lock" role="img" aria-label="Sign-in required" title="Sign-in required">' +
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">' +
  '<rect x="5" y="10.5" width="14" height="10" rx="2" fill="currentColor"></rect>' +
  '<path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" stroke="currentColor" stroke-width="2" fill="none"></path>' +
  '</svg>' +
  '</span>';

// ---------------------------------------------------------------------------
// Escaping & Sanitization Helpers
// ---------------------------------------------------------------------------

/**
 * Strictly escapes text or attribute values for HTML output.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Re-verifies a URL against `isSafeHref`, returning the trimmed URL or `null`.
 * @param {unknown} value
 * @returns {string | null}
 */
function sanitizeHref(value) {
  if (typeof value !== 'string') return null;
  return isSafeHref(value) ? value : null;
}

/**
 * @param {unknown} token
 * @returns {string}
 */
function sanitizeTheme(token) {
  return isApprovedHeroTheme(token) ? token : 'sap-horizon-default';
}

/**
 * @param {unknown} badge
 * @returns {string | null}
 */
function sanitizeBadge(badge) {
  return typeof badge === 'string' && CARD_BADGE_SET.has(badge) ? badge : null;
}

/**
 * Formats an enum badge token (e.g. `HANDS_ON`) for human display (`HANDS ON`).
 * @param {string} badge
 * @returns {string}
 */
export function formatBadgeLabel(badge) {
  if (typeof badge !== 'string') return '';
  return badge.replace(/_/g, ' ');
}

/**
 * Best-effort default internal path for a curated slot without customUrl / canonical href.
 * @param {string} kind
 * @param {string} refSlugOrId
 * @returns {string | null}
 */
function inferDefaultHref(kind, refSlugOrId) {
  if (typeof refSlugOrId !== 'string' || !refSlugOrId) return null;
  const slug = refSlugOrId.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) return null;
  switch (kind) {
    case 'tutorial':
      return `/tutorials/${slug}/`;
    case 'mission':
      return `/missions/${slug}/`;
    case 'group':
      return `/groups/${slug}/`;
    case 'concept':
      return `/concepts/${slug}/`;
    case 'channel':
      return `/channels/${slug}/`;
    default:
      return null;
  }
}

/**
 * Humanize a slug fallback when no canonical title or titleOverride is available.
 * @param {string} refSlugOrId
 * @returns {string}
 */
function humanizeSlug(refSlugOrId) {
  if (typeof refSlugOrId !== 'string' || !refSlugOrId.trim()) return 'Untitled item';
  return refSlugOrId
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Evaluates whether a section's optional `campaignWindow` is active at `now`.
 * @param {{ campaignWindow?: { startsAt?: string, endsAt?: string } }} section
 * @param {Date | string | number} [now]
 * @returns {boolean}
 */
export function isSectionActiveInWindow(section, now = new Date()) {
  const win = section?.campaignWindow;
  if (!win || typeof win !== 'object') return true;
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (Number.isNaN(nowMs)) return true;

  if (win.startsAt && isValidIsoDatetime(win.startsAt)) {
    if (nowMs < Date.parse(win.startsAt)) return false;
  }
  if (win.endsAt && isValidIsoDatetime(win.endsAt)) {
    if (nowMs > Date.parse(win.endsAt)) return false;
  }
  return true;
}

/**
 * Look up canonical card metadata in `resolvedCardsMap` by `${kind}:${refSlugOrId}` or `refSlugOrId`.
 * @param {Record<string, any> | undefined} resolvedCardsMap
 * @param {string | undefined} kind
 * @param {string | undefined} refSlugOrId
 */
function lookupResolvedCard(resolvedCardsMap, kind, refSlugOrId) {
  if (!resolvedCardsMap || typeof resolvedCardsMap !== 'object' || !refSlugOrId) {
    return null;
  }
  if (kind && resolvedCardsMap[`${kind}:${refSlugOrId}`]) {
    return resolvedCardsMap[`${kind}:${refSlugOrId}`];
  }
  if (resolvedCardsMap[refSlugOrId]) {
    return resolvedCardsMap[refSlugOrId];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Shared Display Resolvers (used by BOTH SSR renderer and React Canvas)
// ---------------------------------------------------------------------------

/**
 * Resolves a `PinnedCardSlot`, `CanonicalShelfSlot`, or resolved dynamic card object
 * into normalized, XSS-safe display fields with non-destructive `CardOverride` overlay.
 *
 * @param {Record<string, any>} slot
 * @param {Record<string, any>} [resolvedCardsMap]
 */
export function resolveCardDisplay(slot, resolvedCardsMap) {
  const overrides = slot?.overrides && typeof slot.overrides === 'object' ? slot.overrides : {};

  // Detect CanonicalShelfSlot (carries `url` + `title` directly) vs PinnedCardSlot / dynamic card
  const isCanonical = typeof slot?.url === 'string' && !slot?.refSlugOrId;
  const canonical = isCanonical
    ? null
    : lookupResolvedCard(resolvedCardsMap, slot?.kind, slot?.refSlugOrId);

  const canonicalTitle = isCanonical
    ? slot.title
    : canonical?.title || slot?.title || humanizeSlug(slot?.refSlugOrId);
  const title =
    typeof overrides.titleOverride === 'string' && overrides.titleOverride.trim()
      ? overrides.titleOverride.trim()
      : canonicalTitle || 'Untitled item';

  const canonicalSummary = isCanonical
    ? slot.description || ''
    : canonical?.summary || canonical?.description || slot?.summary || slot?.description || '';
  const summary =
    typeof overrides.summaryOverride === 'string' && overrides.summaryOverride.trim()
      ? overrides.summaryOverride.trim()
      : canonicalSummary;

  const rawHref = isCanonical
    ? slot.url
    : slot?.customUrl ||
      canonical?.href ||
      canonical?.url ||
      slot?.href ||
      slot?.url ||
      inferDefaultHref(slot?.kind, slot?.refSlugOrId);
  const safeHref = sanitizeHref(rawHref);

  // Badge override semantics:
  //   - `undefined`: preserve canonical badge
  //   - `null`: explicitly clear / hide canonical badge
  //   - valid CardBadge string: replace canonical badge
  const canonicalBadge = sanitizeBadge(isCanonical ? slot.badge : canonical?.badge ?? slot?.badge);
  let badge = canonicalBadge;
  if (overrides.badgeOverride === null) {
    badge = null;
  } else if (overrides.badgeOverride !== undefined) {
    badge = sanitizeBadge(overrides.badgeOverride);
  }

  const rawThumb =
    overrides.thumbnailOverride || canonical?.thumbnail || slot?.thumbnail || null;
  const thumbnail = sanitizeHref(rawThumb);
  const imageAlt =
    (typeof overrides.imageAlt === 'string' && overrides.imageAlt.trim()) ||
    canonical?.imageAlt ||
    slot?.imageAlt ||
    title;

  const ctaLabel =
    (typeof overrides.ctaLabelOverride === 'string' && overrides.ctaLabelOverride.trim()) ||
    canonical?.ctaLabel ||
    slot?.ctaLabel ||
    null;

  const isExternal =
    slot?.isExternal !== undefined
      ? Boolean(slot.isExternal)
      : Boolean(safeHref && safeHref.startsWith('https://'));

  const requiresLogin = Boolean(slot?.requiresLogin ?? canonical?.requiresLogin);

  const effectiveLinkStatus = isCanonical
    ? slot.linkStatusOverride || slot.linkStatus || 'UNKNOWN'
    : 'OK';
  const isBroken = isCanonical && effectiveLinkStatus === 'BROKEN';
  const isActive = isCanonical ? slot.isActive !== false : true;

  return {
    slotId: typeof slot?.slotId === 'string' ? slot.slotId : '',
    shelfEntryId: typeof slot?.shelfEntryId === 'string' ? slot.shelfEntryId : undefined,
    kind: typeof slot?.kind === 'string' ? slot.kind : isCanonical ? 'external_link' : 'tutorial',
    refSlugOrId: typeof slot?.refSlugOrId === 'string' ? slot.refSlugOrId : undefined,
    title,
    summary,
    safeHref,
    badge,
    thumbnail,
    imageAlt,
    ctaLabel,
    isExternal,
    requiresLogin,
    tagline: typeof slot?.tagline === 'string' ? slot.tagline : '',
    whyItMatters: typeof slot?.whyItMatters === 'string' ? slot.whyItMatters : '',
    effectiveLinkStatus,
    isBroken,
    isActive,
  };
}

/**
 * Resolves metadata for a `verb-canonical-shelf` from optional `shelfDefinitions` + overrides.
 * @param {Record<string, any>} section
 * @param {Array<Record<string, any>>} [shelfDefinitions]
 */
export function getCanonicalShelfMeta(section, shelfDefinitions = []) {
  const shelfKey = SHELF_KEY_SET.has(section?.shelfKey) ? section.shelfKey : 'START_HERE';
  const def = Array.isArray(shelfDefinitions)
    ? shelfDefinitions.find((d) => d && d.shelfKey === shelfKey)
    : null;
  const label =
    (typeof section?.titleOverride === 'string' && section.titleOverride.trim()) ||
    (def && typeof def.label === 'string' && def.label.trim()) ||
    DEFAULT_SHELF_LABELS[shelfKey] ||
    shelfKey;
  const subtitle =
    typeof section?.subtitleOverride === 'string' && section.subtitleOverride.trim()
      ? section.subtitleOverride.trim()
      : '';
  const iconName = def && typeof def.iconName === 'string' ? def.iconName : '';
  const tagline = def && typeof def.tagline === 'string' ? def.tagline : '';
  const whyItMatters = def && typeof def.whyItMatters === 'string' ? def.whyItMatters : '';

  return { shelfKey, label, subtitle, iconName, tagline, whyItMatters };
}

/**
 * Resolves cards for a `custom-shelf` (manual or dynamic + fallback behavior).
 * @param {Record<string, any>} section
 * @param {{ resolvedCardsMap?: Record<string, any>, dynamicShelfItems?: Record<string, Array<Record<string, any>>> }} [options]
 */
export function resolveCustomShelfCards(section, options = {}) {
  const dataMode = section?.dataMode === 'dynamic' ? 'dynamic' : 'manual';
  const resolvedMap = options.resolvedCardsMap;

  if (dataMode === 'manual') {
    const manualItems = Array.isArray(section?.manualItems) ? section.manualItems : [];
    return {
      cards: manualItems.map((slot) => resolveCardDisplay(slot, resolvedMap)),
      shouldHideEmpty: false,
      usedFallback: false,
    };
  }

  const dynamicRaw =
    section?.id && options.dynamicShelfItems && Array.isArray(options.dynamicShelfItems[section.id])
      ? options.dynamicShelfItems[section.id]
      : [];

  if (dynamicRaw.length > 0) {
    const limit = Number.isInteger(section?.dynamicRule?.limit) ? section.dynamicRule.limit : 6;
    return {
      cards: dynamicRaw.slice(0, limit).map((item) => resolveCardDisplay(item, resolvedMap)),
      shouldHideEmpty: false,
      usedFallback: false,
    };
  }

  const fallbackMode = section?.dynamicRule?.fallbackMode || 'relax_freshness';
  const fallbackItems = Array.isArray(section?.dynamicRule?.fallbackItems)
    ? section.dynamicRule.fallbackItems
    : [];

  if (fallbackMode === 'hide_shelf') {
    return { cards: [], shouldHideEmpty: true, usedFallback: false };
  }

  if (fallbackItems.length > 0) {
    return {
      cards: fallbackItems.map((slot) => resolveCardDisplay(slot, resolvedMap)),
      shouldHideEmpty: false,
      usedFallback: true,
    };
  }

  return { cards: [], shouldHideEmpty: false, usedFallback: false };
}

/**
 * Resolves active, non-BROKEN items for a `verb-canonical-shelf`.
 * @param {Record<string, any>} section
 * @param {{ resolvedCardsMap?: Record<string, any> }} [options]
 */
export function resolveCanonicalShelfCards(section, options = {}) {
  const items = Array.isArray(section?.items) ? section.items : [];
  return [...items]
    .sort((a, b) => (a?.sortOrder ?? 100) - (b?.sortOrder ?? 100))
    .map((slot) => resolveCardDisplay(slot, options.resolvedCardsMap))
    .filter((card) => card.isActive && !card.isBroken);
}

/**
 * Groups `editorial-callout` quick links by `groupLabel` preserving order of first appearance.
 * @param {Array<{ groupLabel?: string, label: string, href: string }>} quickLinks
 */
export function groupQuickLinks(quickLinks) {
  if (!Array.isArray(quickLinks) || quickLinks.length === 0) return [];
  /** @type {Array<{ groupLabel: string, links: Array<{ groupLabel?: string, label: string, href: string }> }>} */
  const groups = [];
  const byLabel = new Map();
  for (const link of quickLinks) {
    if (!link || typeof link !== 'object') continue;
    const key = typeof link.groupLabel === 'string' ? link.groupLabel.trim() : '';
    let group = byLabel.get(key);
    if (!group) {
      group = { groupLabel: key, links: [] };
      byLabel.set(key, group);
      groups.push(group);
    }
    group.links.push(link);
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Attribute Builders
// ---------------------------------------------------------------------------

function buildEnvelopeAttrs(section, includeHidden) {
  const parts = [];
  if (typeof section?.id === 'string' && section.id) {
    parts.push(`data-section-id="${escapeHtml(section.id)}"`);
  }
  if (typeof section?.type === 'string' && section.type) {
    parts.push(`data-section-type="${escapeHtml(section.type)}"`);
  }
  if (Array.isArray(section?.personaTags) && section.personaTags.length > 0) {
    parts.push(`data-persona-tags="${escapeHtml(section.personaTags.join(','))}"`);
  }
  if (Array.isArray(section?.personaHidden) && section.personaHidden.length > 0) {
    parts.push(`data-persona-hidden="${escapeHtml(section.personaHidden.join(','))}"`);
  }
  if (includeHidden && section?.visible === false) {
    parts.push('data-hidden="true"');
  }
  return parts.join(' ');
}

function buildDarkAttr(dark) {
  return dark ? ' data-dark=""' : '';
}

function renderBadgeHtml(badge) {
  const safe = sanitizeBadge(badge);
  if (!safe) return '';
  return `<span class="badge badge--${escapeHtml(safe.toLowerCase())}">${escapeHtml(formatBadgeLabel(safe))}</span>`;
}

// ---------------------------------------------------------------------------
// Per-Block HTML Renderers (all 14 registered block types)
// ---------------------------------------------------------------------------

function renderHeroBannerHtml(section, context) {
  const variant = HERO_VARIANT_SET.has(section.variant) ? section.variant : 'compact-gateway';
  const theme = sanitizeTheme(section.theme);
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const darkAttr = buildDarkAttr(context.dark);
  const isVerbHeader = variant === 'verb-header';
  const tag = isVerbHeader ? 'header' : 'section';
  const baseClass = isVerbHeader
    ? `verb-page__hero hp-hero-block hp-hero-block--${variant}`
    : `hp-hero hp-hero-block hp-hero-block--${variant}`;
  const titleId = `hp-hero-title-${escapeHtml(section.id || 'hero')}`;

  let badgeHtml = '';
  if (typeof section.badgeText === 'string' && section.badgeText.trim()) {
    badgeHtml = `<span class="hp-hero-block__badge">${escapeHtml(section.badgeText.trim())}</span>`;
  }

  const headlineHtml = `<h1 id="${titleId}" class="hp-hero-block__headline">${escapeHtml(section.headline || '')}</h1>`;

  let subtitleHtml = '';
  if (typeof section.subtitle === 'string' && section.subtitle.trim()) {
    const subClass = isVerbHeader
      ? 'verb-page__hero-tagline hp-hero-block__subtitle'
      : 'hp-hero-block__subtitle';
    subtitleHtml = `<p class="${subClass}">${escapeHtml(section.subtitle.trim())}</p>`;
  }

  let whyHtml = '';
  if (section.showVerbWhyItMatters && context.verbKey && Array.isArray(context.verbDefinitions)) {
    const verbDef = context.verbDefinitions.find((v) => v && v.verbKey === context.verbKey);
    const whyText = typeof verbDef?.whyItMatters === 'string' ? verbDef.whyItMatters.trim() : '';
    if (whyText) {
      const paras = whyText
        .split(/\n\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p>${escapeHtml(p)}</p>`)
        .join('');
      if (paras) {
        whyHtml = `<div class="verb-page__hero-why">${paras}</div>`;
      }
    }
  }

  const ctaParts = [];
  if (section.primaryCta && typeof section.primaryCta.label === 'string' && section.primaryCta.label.trim()) {
    const href = sanitizeHref(section.primaryCta.href);
    if (href) {
      const ext = href.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
      ctaParts.push(
        `<a class="hp-hero-block__cta hp-hero-block__cta--primary" href="${escapeHtml(href)}"${ext}>${escapeHtml(section.primaryCta.label.trim())}</a>`,
      );
    }
  }
  if (section.secondaryCta && typeof section.secondaryCta.label === 'string' && section.secondaryCta.label.trim()) {
    const href = sanitizeHref(section.secondaryCta.href);
    if (href) {
      const ext = href.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
      ctaParts.push(
        `<a class="hp-hero-block__cta hp-hero-block__cta--secondary" href="${escapeHtml(href)}"${ext}>${escapeHtml(section.secondaryCta.label.trim())}</a>`,
      );
    }
  }
  const actionsHtml =
    ctaParts.length > 0 ? `<div class="hp-hero-block__actions">${ctaParts.join('')}</div>` : '';

  let visualHtml = '';
  if (section.heroVisual && typeof section.heroVisual === 'object') {
    const safeSrc = sanitizeHref(section.heroVisual.src);
    const safeAlt =
      typeof section.heroVisual.imageAlt === 'string' ? section.heroVisual.imageAlt.trim() : '';
    if (safeSrc && safeAlt) {
      visualHtml = `<div class="hp-hero-block__visual"><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(safeAlt)}" loading="eager"></div>`;
    }
  }

  const ariaAttr = isVerbHeader ? '' : ` aria-labelledby="${titleId}"`;
  return (
    `<${tag} class="${baseClass}" ${envAttrs} data-hero-variant="${variant}" data-hp-theme="${theme}"${darkAttr}${ariaAttr}>` +
    `<div class="hp-hero-block__inner">` +
    `<div class="hp-hero-block__content">${badgeHtml}${headlineHtml}${subtitleHtml}${whyHtml}${actionsHtml}</div>` +
    `${visualHtml}` +
    `</div>` +
    `</${tag}>`
  );
}

function renderAnnouncementStripHtml(section, context) {
  const theme = sanitizeTheme(section.theme);
  const liveSource = LIVE_SOURCE_SET.has(section.liveStatusSource)
    ? section.liveStatusSource
    : 'manual';
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const darkAttr = buildDarkAttr(context.dark);
  const ctaHref = sanitizeHref(section.ctaHref);

  let extraClasses = '';
  let liveAttrs = `data-live-source="${liveSource}"`;
  if (liveSource === 'devtoberfest') {
    extraClasses = ' hp-dtf-banner';
    const targetHref = ctaHref || '/devtoberfest/';
    liveAttrs += ` data-app="devtoberfest-banner" data-api="/api/devtoberfest/status" data-href="${escapeHtml(targetHref)}"`;
  } else if (liveSource === 'teched') {
    extraClasses = ' hp-te-banner';
    const targetHref = ctaHref || '/teched/';
    liveAttrs += ` data-app="teched-banner" data-api="/api/teched/event-status" data-href="${escapeHtml(targetHref)}"`;
  }

  const badgeHtml =
    typeof section.badgeText === 'string' && section.badgeText.trim()
      ? `<span class="hp-announcement__badge">${escapeHtml(section.badgeText.trim())}</span>`
      : '';

  const messageHtml = `<p class="hp-announcement__message" data-role="msg">${escapeHtml(section.message || '')}</p>`;

  const windowHtml =
    liveSource !== 'manual'
      ? '<span class="hp-announcement__window" data-role="window"></span>'
      : '';

  let ctaHtml = '';
  if (typeof section.ctaLabel === 'string' && section.ctaLabel.trim() && ctaHref) {
    const ext = ctaHref.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
    ctaHtml = `<a class="hp-announcement__cta" href="${escapeHtml(ctaHref)}"${ext}>${escapeHtml(section.ctaLabel.trim())} &rarr;</a>`;
  }

  const dismissHtml =
    section.dismissible !== false
      ? '<button type="button" class="hp-announcement__dismiss" data-action="dismiss-announcement" aria-label="Dismiss announcement">&times;</button>'
      : '';

  return (
    `<aside class="hp-announcement${extraClasses}" ${envAttrs} ${liveAttrs} data-hp-theme="${theme}"${darkAttr} aria-label="Announcement">` +
    `<div class="hp-announcement__inner">${badgeHtml}${messageHtml}${windowHtml}${ctaHtml}${dismissHtml}</div>` +
    `</aside>`
  );
}

function renderCardContentHtml(card, isFeatured) {
  const thumbHtml = card.thumbnail
    ? `<div class="hp-card__media"><img src="${escapeHtml(card.thumbnail)}" alt="${escapeHtml(card.imageAlt || card.title)}" loading="lazy"></div>`
    : '';
  const badgeHtml = renderBadgeHtml(card.badge);
  const lockHtml = card.requiresLogin ? LOGIN_LOCK_SVG : '';
  const metaHtml =
    badgeHtml || lockHtml ? `<div class="hp-card__meta">${badgeHtml}${lockHtml}</div>` : '';
  const titleHtml = `<strong class="hp-card__title">${escapeHtml(card.title)}</strong>`;
  const summaryHtml = card.summary
    ? `<p class="hp-card__summary">${escapeHtml(card.summary)}</p>`
    : '';
  const ctaText = card.ctaLabel || (isFeatured ? 'Explore' : null);
  const ctaHtml = ctaText ? `<span class="hp-card__cta">${escapeHtml(ctaText)} &rarr;</span>` : '';

  return `${thumbHtml}<div class="hp-card__body">${metaHtml}${titleHtml}${summaryHtml}${ctaHtml}</div>`;
}

function renderCustomShelfHtml(section, context) {
  const variant = SHELF_VARIANT_SET.has(section.variant) ? section.variant : 'highlight-grid-3';
  const density = SHELF_DENSITY_SET.has(section.density) ? section.density : 'comfortable';
  const dataMode = section.dataMode === 'dynamic' ? 'dynamic' : 'manual';
  const { cards, shouldHideEmpty } = resolveCustomShelfCards(section, context);

  if (shouldHideEmpty && !context.includeHidden) {
    return '';
  }

  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const titleId = `hp-shelf-title-${escapeHtml(section.id || 'shelf')}`;
  const iconHtml =
    typeof section.iconName === 'string' && section.iconName.trim()
      ? `<ui5-icon name="${escapeHtml(section.iconName.trim())}" class="hp-shelf__icon" aria-hidden="true"></ui5-icon>`
      : '';
  const subtitleHtml =
    typeof section.subtitle === 'string' && section.subtitle.trim()
      ? `<p class="hp-shelf__subtitle">${escapeHtml(section.subtitle.trim())}</p>`
      : '';

  let viewAllHtml = '';
  if (section.viewAll && typeof section.viewAll.label === 'string' && section.viewAll.label.trim()) {
    const safeViewAll = sanitizeHref(section.viewAll.href);
    if (safeViewAll) {
      const ext = safeViewAll.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
      viewAllHtml = `<a class="hp-shelf__view-all" href="${escapeHtml(safeViewAll)}"${ext}>${escapeHtml(section.viewAll.label.trim())} &rarr;</a>`;
    }
  }

  const itemsHtml = cards
    .map((card, idx) => {
      const isFeatured = variant === 'split-feature-banner' && idx === 0;
      const itemClasses = `hp-shelf__item hp-card${isFeatured ? ' hp-card--featured' : ''}`;
      const inner = renderCardContentHtml(card, isFeatured);
      const wrapped = card.safeHref
        ? `<a class="hp-card__link" href="${escapeHtml(card.safeHref)}"${card.isExternal ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`
        : `<div class="hp-card__link">${inner}</div>`;
      return (
        `<li class="${itemClasses}" data-slot-id="${escapeHtml(card.slotId)}" data-card-kind="${escapeHtml(card.kind)}">` +
        `${wrapped}` +
        `</li>`
      );
    })
    .join('');

  const bodyHtml =
    cards.length > 0
      ? `<ul class="hp-shelf__items hp-shelf__items--${variant}">${itemsHtml}</ul>`
      : context.includeHidden
        ? '<div class="hp-shelf__empty">No items resolved yet</div>'
        : `<ul class="hp-shelf__items hp-shelf__items--${variant}"></ul>`;

  return (
    `<section class="hp-band hp-shelf hp-shelf--${variant} hp-shelf--density-${density}" ${envAttrs} data-shelf-variant="${variant}" data-shelf-density="${density}" data-shelf-mode="${dataMode}" aria-labelledby="${titleId}">` +
    `<div class="hp-shelf__header">` +
    `<div class="hp-shelf__heading-group">` +
    `<h2 id="${titleId}" class="hp-band__title hp-shelf__title">${iconHtml}${escapeHtml(section.title || '')}</h2>` +
    `${subtitleHtml}` +
    `</div>` +
    `${viewAllHtml}` +
    `</div>` +
    `${bodyHtml}` +
    `</section>`
  );
}

function renderVerbCanonicalShelfHtml(section, context) {
  const variant = SHELF_VARIANT_SET.has(section.variant) ? section.variant : 'compact-link-list';
  const density = SHELF_DENSITY_SET.has(section.density) ? section.density : 'comfortable';
  const meta = getCanonicalShelfMeta(section, context.shelfDefinitions);
  const cards = resolveCanonicalShelfCards(section, context);

  if (cards.length === 0 && !context.includeHidden) {
    return '';
  }

  const shelfLower = meta.shelfKey.toLowerCase();
  const verbLower = (context.verbKey || 'learn').toLowerCase();
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);

  const iconHtml = meta.iconName
    ? `<ui5-icon name="${escapeHtml(meta.iconName)}" class="verb-shelf__icon hp-shelf__icon" aria-hidden="true"></ui5-icon>`
    : '';
  const subtitleHtml = meta.subtitle
    ? `<p class="hp-shelf__subtitle">${escapeHtml(meta.subtitle)}</p>`
    : '';

  const itemsHtml = cards
    .map((card, idx) => {
      const isFeatured = variant === 'split-feature-banner' && idx === 0;
      const entryId = card.shelfEntryId || card.slotId;
      const badgeAttr = card.badge ? ` data-badge="${escapeHtml(card.badge)}"` : '';
      const thumbHtml = card.thumbnail
        ? `<div class="hp-card__media"><img src="${escapeHtml(card.thumbnail)}" alt="${escapeHtml(card.imageAlt || card.title)}" loading="lazy"></div>`
        : '';
      const badgeHtml = card.badge ? ` ${renderBadgeHtml(card.badge)}` : '';
      const lockHtml = card.requiresLogin ? ` ${LOGIN_LOCK_SVG}` : '';
      const descHtml = card.summary ? `<p class="hp-card__summary">${escapeHtml(card.summary)}</p>` : '';
      const ctaText = card.ctaLabel || (isFeatured ? 'Open resource' : null);
      const ctaHtml = ctaText ? `<span class="hp-card__cta">${escapeHtml(ctaText)} &rarr;</span>` : '';

      const inner =
        `${thumbHtml}` +
        `<div class="hp-card__body">` +
        `<strong class="hp-card__title">${escapeHtml(card.title)}</strong>${badgeHtml}${lockHtml}${descHtml}${ctaHtml}` +
        `</div>`;

      const linkHtml = card.safeHref
        ? `<a class="hp-card__link" href="${escapeHtml(card.safeHref)}"${card.isExternal ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`
        : `<div class="hp-card__link">${inner}</div>`;

      return (
        `<li data-island="link-explainer-popover"` +
        ` data-slot-id="${escapeHtml(card.slotId)}"` +
        ` data-entry-id="${escapeHtml(entryId)}"` +
        ` data-shelf-entry-id="${escapeHtml(entryId)}"` +
        ` data-title="${escapeHtml(card.title)}"` +
        ` data-tagline="${escapeHtml(card.tagline)}"` +
        ` data-why-it-matters="${escapeHtml(card.whyItMatters)}"` +
        ` data-description="${escapeHtml(card.summary)}"` +
        ` data-href="${escapeHtml(card.safeHref || '')}"` +
        ` data-is-external="${card.isExternal ? 'true' : 'false'}"` +
        ` data-requires-login="${card.requiresLogin ? 'true' : 'false'}"` +
        `${badgeAttr}` +
        ` class="verb-shelf__item hp-shelf__item hp-card${isFeatured ? ' hp-card--featured' : ''}">` +
        `${linkHtml}` +
        `</li>`
      );
    })
    .join('');

  const listHtml =
    cards.length > 0
      ? `<ul class="verb-shelf__list hp-shelf__items hp-shelf__items--${variant}">${itemsHtml}</ul>`
      : '<div class="hp-shelf__empty">No active canonical links in this shelf</div>';

  return (
    `<section class="verb-shelf verb-shelf--${shelfLower} hp-shelf hp-shelf--${variant} hp-shelf--density-${density}"` +
    ` ${envAttrs}` +
    ` data-shelf-variant="${variant}"` +
    ` data-shelf-density="${density}"` +
    ` data-personalize="shelf-rerank"` +
    ` data-verb="${escapeHtml(verbLower)}"` +
    ` data-shelf="${shelfLower}">` +
    `<div data-island="shelf-header-popover"` +
    ` data-shelf-key="${meta.shelfKey}"` +
    ` data-label="${escapeHtml(meta.label)}"` +
    ` data-icon-name="${escapeHtml(meta.iconName)}"` +
    ` data-tagline="${escapeHtml(meta.tagline)}"` +
    ` data-why-it-matters="${escapeHtml(meta.whyItMatters)}"` +
    ` class="verb-shelf__header-island hp-shelf__header">` +
    `<div class="hp-shelf__heading-group">` +
    `<h2 class="hp-shelf__title">${iconHtml}${escapeHtml(meta.label)}</h2>` +
    `${subtitleHtml}` +
    `</div>` +
    `</div>` +
    `${listHtml}` +
    `</section>`
  );
}

function renderEditorialCalloutHtml(section, context) {
  const theme = sanitizeTheme(section.theme);
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const darkAttr = buildDarkAttr(context.dark);
  const titleId = `hp-editorial-title-${escapeHtml(section.id || 'editorial')}`;

  const steps = Array.isArray(section.stepsOrPillars) ? section.stepsOrPillars : [];
  let stepsHtml = '';
  if (steps.length > 0) {
    const sub =
      typeof section.stepsHeading === 'string' && section.stepsHeading.trim()
        ? `<h3 class="hp-editorial-callout__subheading">${escapeHtml(section.stepsHeading.trim())}</h3>`
        : '';
    const items = steps
      .map((step) => {
        const num =
          typeof step.stepNumber === 'string' && step.stepNumber.trim()
            ? `<span class="hp-editorial-callout__step-num">${escapeHtml(step.stepNumber.trim())}</span>`
            : '';
        const href = sanitizeHref(step.href);
        const titleInner = href
          ? `<a href="${escapeHtml(href)}"${href.startsWith('https://') ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(step.title || '')}</a>`
          : escapeHtml(step.title || '');
        return (
          `<li class="hp-editorial-callout__step">` +
          `${num}` +
          `<strong class="hp-editorial-callout__step-title">${titleInner}</strong>` +
          `<p class="hp-editorial-callout__step-desc">${escapeHtml(step.description || '')}</p>` +
          `</li>`
        );
      })
      .join('');
    stepsHtml = `<div class="hp-editorial-callout__steps">${sub}<ol class="hp-editorial-callout__steps-grid">${items}</ol></div>`;
  }

  const rows = Array.isArray(section.comparisonRows) ? section.comparisonRows : [];
  let comparisonHtml = '';
  if (rows.length > 0) {
    const sub =
      typeof section.comparisonHeading === 'string' && section.comparisonHeading.trim()
        ? `<h3 class="hp-editorial-callout__subheading">${escapeHtml(section.comparisonHeading.trim())}</h3>`
        : '';
    const trHtml = rows
      .map((row) => {
        const href = sanitizeHref(row.guideHref);
        const guideCell = href
          ? `<a href="${escapeHtml(href)}"${href.startsWith('https://') ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(row.guideLabel || '')}</a>`
          : escapeHtml(row.guideLabel || '');
        return (
          `<tr>` +
          `<td><strong>${escapeHtml(row.path || '')}</strong></td>` +
          `<td>${escapeHtml(row.whenToChoose || '')}</td>` +
          `<td>${guideCell}</td>` +
          `</tr>`
        );
      })
      .join('');
    comparisonHtml =
      `<div class="hp-editorial-callout__comparison">${sub}` +
      `<div class="hp-editorial-callout__table-wrap">` +
      `<table class="hp-editorial-callout__table">` +
      `<thead><tr><th scope="col">Path</th><th scope="col">When to choose</th><th scope="col">Guide</th></tr></thead>` +
      `<tbody>${trHtml}</tbody>` +
      `</table>` +
      `</div></div>`;
  }

  const groups = groupQuickLinks(section.quickLinks);
  let quickLinksHtml = '';
  if (groups.length > 0) {
    const sub =
      typeof section.quickLinksHeading === 'string' && section.quickLinksHeading.trim()
        ? `<h3 class="hp-editorial-callout__subheading">${escapeHtml(section.quickLinksHeading.trim())}</h3>`
        : '';
    const groupsHtml = groups
      .map((grp) => {
        const labelHtml = grp.groupLabel
          ? `<span class="hp-editorial-callout__ql-group-label">${escapeHtml(grp.groupLabel)}</span>`
          : '';
        const liHtml = grp.links
          .map((link) => {
            const href = sanitizeHref(link.href);
            if (!href) {
              return `<li><span class="hp-editorial-callout__ql-chip">${escapeHtml(link.label || '')}</span></li>`;
            }
            const ext = href.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
            return `<li><a class="hp-editorial-callout__ql-chip" href="${escapeHtml(href)}"${ext}>${escapeHtml(link.label || '')}</a></li>`;
          })
          .join('');
        return `<div class="hp-editorial-callout__ql-group">${labelHtml}<ul class="hp-editorial-callout__ql-list">${liHtml}</ul></div>`;
      })
      .join('');
    quickLinksHtml = `<div class="hp-editorial-callout__quicklinks">${sub}<div class="hp-editorial-callout__ql-groups">${groupsHtml}</div></div>`;
  }

  const footerHtml =
    typeof section.footerNote === 'string' && section.footerNote.trim()
      ? `<p class="hp-editorial-callout__footer">${escapeHtml(section.footerNote.trim())}</p>`
      : '';

  return (
    `<section class="hp-band hp-editorial-callout" ${envAttrs} data-hp-theme="${theme}"${darkAttr} aria-labelledby="${titleId}">` +
    `<div class="hp-editorial-callout__header">` +
    `<h2 id="${titleId}" class="hp-editorial-callout__heading">${escapeHtml(section.heading || '')}</h2>` +
    `<p class="hp-editorial-callout__lead">${escapeHtml(section.leadText || '')}</p>` +
    `</div>` +
    `${stepsHtml}${comparisonHtml}${quickLinksHtml}${footerHtml}` +
    `</section>`
  );
}

// ---------------------------------------------------------------------------
// 9 Native System Band Renderers (preserving exact portal DOM & island hooks)
// ---------------------------------------------------------------------------

function renderVerbSpineHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const verbDefs =
    Array.isArray(context.verbDefinitions) && context.verbDefinitions.length > 0
      ? [...context.verbDefinitions].sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100))
      : DEFAULT_VERB_DEFS;
  const allRows = Array.isArray(context.allShelfRows) ? context.allShelfRows : [];

  const itemsHtml = verbDefs
    .map((v) => {
      const vKey = String(v.verbKey || '').toUpperCase();
      const vLabel = String(v.label || vKey);
      const vIcon = String(v.iconName || 'navigation-right-arrow');
      const vHref = sanitizeHref(v.href) || VERB_HREF_MAP[vKey] || '/';
      const tagline = typeof v.tagline === 'string' ? v.tagline : '';
      const whyItMatters = typeof v.whyItMatters === 'string' ? v.whyItMatters : '';

      const startHere = allRows
        .filter((r) => r && r.verb === vKey && r.shelf === 'START_HERE' && r.linkStatus !== 'BROKEN' && r.isActive !== false)
        .sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100))
        .slice(0, 3);
      const previewTitles = startHere.map((r) => String(r.title || '')).filter(Boolean);
      const previewHtml =
        previewTitles.length > 0
          ? `<ul class="hp-verb__preview" aria-label="${escapeHtml(vLabel)} highlights">${previewTitles
              .map((t) => `<li>${escapeHtml(t)}</li>`)
              .join('')}</ul>`
          : '';

      return (
        `<li data-verb="${escapeHtml(vKey.toLowerCase())}">` +
        `<div data-island="verb-flip-tile"` +
        ` data-verb-key="${escapeHtml(vKey)}"` +
        ` data-label="${escapeHtml(vLabel)}"` +
        ` data-icon-name="${escapeHtml(vIcon)}"` +
        ` data-tagline="${escapeHtml(tagline)}"` +
        ` data-why-it-matters="${escapeHtml(whyItMatters)}"` +
        ` data-href="${escapeHtml(vHref)}"` +
        ` data-preview="${escapeHtml(JSON.stringify(previewTitles))}"` +
        ` class="hp-verb-island">` +
        `<a href="${escapeHtml(vHref)}" class="hp-verb">` +
        `<div class="hp-verb__icon" aria-hidden="true"><ui5-icon name="${escapeHtml(vIcon)}"></ui5-icon></div>` +
        `<div class="hp-verb__label">${escapeHtml(vLabel)}</div>` +
        `${previewHtml}` +
        `</a>` +
        `</div>` +
        `</li>`
      );
    })
    .join('');

  return (
    `<nav class="verb-spine" ${envAttrs} data-personalize="verb-order" data-skeleton="verb-spine" aria-label="Developer paths">` +
    `<ul class="hp-verbs">${itemsHtml}</ul>` +
    `</nav>`
  );
}

function renderForYouRowHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Recommended for you';
  const titleId = `for-you-heading-${escapeHtml(section.id || 'fy')}`;
  const hiddenAttr = context.includeHidden ? '' : ' hidden';
  return (
    `<section class="hp-band for-you-row" ${envAttrs} data-personalize="for-you"${hiddenAttr} aria-labelledby="${titleId}">` +
    `<div class="for-you-row__header">` +
    `<h2 id="${titleId}" class="hp-band__title">${escapeHtml(heading)}</h2>` +
    `<span class="for-you-row__because" data-for-you-because></span>` +
    `</div>` +
    `</section>`
  );
}

function renderEventsBandHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Upcoming events';
  const safeViewAll = sanitizeHref(section.viewAllHref);
  const viewAllHtml = safeViewAll
    ? `<a class="hp-shelf__view-all" href="${escapeHtml(safeViewAll)}">View all &rarr;</a>`
    : '';
  const chips = Array.from(
    { length: 5 },
    () => '<span class="events-band__chip events-band__chip--skeleton"></span>',
  ).join('');
  const cards = Array.from(
    { length: 6 },
    () => '<div class="event-card event-card--skeleton"></div>',
  ).join('');

  return (
    `<section class="hp-band homepage-events-band" ${envAttrs} data-app="homepage-events-band" aria-label="${escapeHtml(heading)}">` +
    `<div class="hp-shelf__header"><h2 class="hp-band__title">${escapeHtml(heading)}</h2>${viewAllHtml}</div>` +
    `<div class="events-band__chips events-band__chips--skeleton" aria-hidden="true">${chips}</div>` +
    `<div class="events-band__cards events-band__cards--skeleton" aria-hidden="true">${cards}</div>` +
    `</section>`
  );
}

function renderVideoBandHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Latest videos';
  const titleId = `hp-videos-title-${escapeHtml(section.id || 'vid')}`;
  const safeViewAll = sanitizeHref(section.viewAllHref);
  const viewAllHtml = safeViewAll
    ? `<a class="hp-shelf__view-all" href="${escapeHtml(safeViewAll)}">View all &rarr;</a>`
    : '';
  return (
    `<section id="hp-videos" class="hp-band" ${envAttrs} aria-labelledby="${titleId}">` +
    `<div class="hp-shelf__header"><h2 id="${titleId}" class="hp-band__title">${escapeHtml(heading)}</h2>${viewAllHtml}</div>` +
    `<div data-island="videos"></div>` +
    `</section>`
  );
}

function renderFeaturedTopicsCarouselHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Featured missions';
  const titleId = `hp-featured-title-${escapeHtml(section.id || 'ft')}`;
  const etag = typeof context.featuredTopics?.etag === 'string' ? context.featuredTopics.etag : '';
  const slides = Array.isArray(context.featuredTopics?.snapshot)
    ? context.featuredTopics.snapshot
    : [];
  const pendingClass = slides.length === 0 && !context.includeHidden ? ' hp-featured-carousel--pending' : '';

  const slidesHtml = slides
    .map((slide, idx) => {
      const activeClass = idx === 0 ? 'is-active' : 'hidden';
      const missions = Array.isArray(slide.missions) ? slide.missions : [];
      const cardsHtml = missions
        .map((m) => {
          const href = sanitizeHref(m.href);
          const inner = `<strong class="hp-card__title">${escapeHtml(m.title || '')}</strong>${m.description ? `<p class="hp-card__summary">${escapeHtml(m.description)}</p>` : ''}`;
          return href
            ? `<a class="hp-card hp-card__link" href="${escapeHtml(href)}">${inner}</a>`
            : `<div class="hp-card hp-card__link">${inner}</div>`;
        })
        .join('');
      return (
        `<div class="hp-featured-carousel__slide ${activeClass}" id="featured-${escapeHtml(slide.conceptSlug || idx)}" role="group" aria-roledescription="slide" aria-label="${escapeHtml(slide.displayTitle || '')}, slide ${idx + 1} of ${slides.length}">` +
        `<h3 class="hp-featured-carousel__topic">${escapeHtml(slide.displayTitle || '')}</h3>` +
        `<div class="hp-featured-carousel__grid cards">${cardsHtml}</div>` +
        `</div>`
      );
    })
    .join('');

  const dotsHtml = slides
    .map(
      (slide, idx) =>
        `<li role="presentation"><button type="button" role="tab" data-slide-index="${idx}" aria-selected="${idx === 0 ? 'true' : 'false'}" aria-label="Show ${escapeHtml(slide.displayTitle || '')}"></button></li>`,
    )
    .join('');

  return (
    `<section class="hp-band hp-featured-carousel${pendingClass}" ${envAttrs} data-app="featured-topics-carousel" data-etag="${escapeHtml(etag)}" aria-roledescription="carousel" aria-label="${escapeHtml(heading)}">` +
    `<div class="hp-featured-carousel__header">` +
    `<h2 id="${titleId}" class="hp-band__title">${escapeHtml(heading)}</h2>` +
    `<a class="hp-featured-carousel__see-all" href="/tutorial-navigator/">Browse all &rarr;</a>` +
    `</div>` +
    `<div class="hp-featured-carousel__viewport" aria-live="polite">${slidesHtml}</div>` +
    `<nav class="hp-featured-carousel__controls" aria-label="Carousel controls">` +
    `<button type="button" data-action="prev" aria-label="Previous topic"><span aria-hidden="true">&#x2039;</span></button>` +
    `<button type="button" data-action="play-pause" aria-label="Pause auto-advance" aria-pressed="false"><span aria-hidden="true">&#x23F8;</span></button>` +
    `<button type="button" data-action="next" aria-label="Next topic"><span aria-hidden="true">&#x203A;</span></button>` +
    `<ol class="hp-featured-carousel__dots" role="tablist">${dotsHtml}</ol>` +
    `</nav>` +
    `</section>`
  );
}

function renderCommunityLaneHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Community';
  const titleId = `hp-community-title-${escapeHtml(section.id || 'comm')}`;
  return (
    `<section id="hp-community" class="hp-band" ${envAttrs} aria-labelledby="${titleId}">` +
    `<h2 id="${titleId}" class="hp-band__title">${escapeHtml(heading)}</h2>` +
    `<div data-island="community">` +
    `<div class="hp-community__cols">` +
    `<div class="hp-community__col" data-community-col="advocates" aria-label="Developer advocates"></div>` +
    `<div class="hp-community__col" data-community-col="blogs" aria-label="Community blog posts"></div>` +
    `<div class="hp-community__col" data-community-col="news" aria-label="Developer news"></div>` +
    `</div>` +
    `</div>` +
    `</section>`
  );
}

function renderTopicClustersBandHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const heading = section.heading || 'Explore topic clusters';
  const titleId = `hp-topic-clusters-title-${escapeHtml(section.id || 'tc')}`;
  const etag = typeof context.topicClusters?.etag === 'string' ? context.topicClusters.etag : '';
  const clusters = Array.isArray(context.topicClusters?.clusters)
    ? context.topicClusters.clusters
    : [];

  const clustersHtml = clusters
    .map((cluster) => {
      const items = Array.isArray(cluster.items) ? cluster.items : [];
      const linksHtml = items
        .map((item) => {
          const href = sanitizeHref(item.href);
          const label = (item.title || item.slug || '').trim();
          if (!label || !href) return '';
          const kind = String(item.kind || 'tutorial');
          return (
            `<li data-kind="${escapeHtml(kind)}" data-slug="${escapeHtml(item.slug || '')}">` +
            `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>` +
            `<span class="hp-tc-badge hp-tc-badge--${escapeHtml(kind)}">${escapeHtml(kind)}</span>` +
            `</li>`
          );
        })
        .join('');
      const rationaleHtml = cluster.rationale
        ? `<p class="hp-topic-clusters__rationale">${escapeHtml(cluster.rationale)}</p>`
        : '';
      return (
        `<div class="hp-topic-clusters__cluster" data-fp="${escapeHtml(cluster.communityFingerprint || '')}" id="cluster-${escapeHtml(cluster.communityFingerprint || '')}">` +
        `<h3 class="hp-topic-clusters__label">${escapeHtml(cluster.label || '')}</h3>` +
        `${rationaleHtml}` +
        `<ul class="hp-topic-clusters__links">${linksHtml}</ul>` +
        `</div>`
      );
    })
    .join('');

  return (
    `<section class="hp-band hp-topic-clusters" ${envAttrs} data-app="topic-clusters-band" data-etag="${escapeHtml(etag)}" aria-labelledby="${titleId}">` +
    `<h2 id="${titleId}" class="hp-band__title">${escapeHtml(heading)}</h2>` +
    `<a class="hp-topic-clusters__see-all" href="/topics/">See all topics &rarr;</a>` +
    `<div class="hp-topic-clusters__grid">${clustersHtml}</div>` +
    `</section>`
  );
}

function renderDirectoryFooterHtml(section, context) {
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);
  const allRows = Array.isArray(context.allShelfRows) ? context.allShelfRows : [];

  const colsHtml = DEFAULT_VERB_DEFS.map((v) => {
    const verbRows = allRows
      .filter((r) => r && r.verb === v.verbKey && r.linkStatus !== 'BROKEN' && r.isActive !== false)
      .sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100));

    const ulHtml =
      verbRows.length > 0
        ? `<ul>${verbRows
            .map((row) => {
              const href = sanitizeHref(row.url);
              if (!href) return '';
              const isExternal =
                row.isExternal !== undefined ? Boolean(row.isExternal) : href.startsWith('https://');
              const requiresLogin = Boolean(row.requiresLogin);
              const badge = sanitizeBadge(row.badge);
              const badgeAttr = badge ? ` data-badge="${escapeHtml(badge)}"` : '';
              return (
                `<li data-island="link-explainer-popover"` +
                ` data-entry-id="${escapeHtml(row.ID || '')}"` +
                ` data-title="${escapeHtml(row.title || '')}"` +
                ` data-tagline="${escapeHtml(row.tagline || '')}"` +
                ` data-why-it-matters="${escapeHtml(row.whyItMatters || '')}"` +
                ` data-description="${escapeHtml(row.description || '')}"` +
                ` data-href="${escapeHtml(href)}"` +
                ` data-is-external="${isExternal ? 'true' : 'false'}"` +
                ` data-requires-login="${requiresLogin ? 'true' : 'false'}"` +
                `${badgeAttr}` +
                ` class="hp-directory__item">` +
                `<a href="${escapeHtml(href)}"${isExternal ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(row.title || '')}${requiresLogin ? ` ${LOGIN_LOCK_SVG}` : ''}</a>` +
                `</li>`
              );
            })
            .join('')}</ul>`
        : '';

    return `<div class="hp-directory__col"><h3>${escapeHtml(v.label)}</h3>${ulHtml}</div>`;
  }).join('');

  const legendHtml =
    section.showLoginLegend !== false
      ? `<p class="hp-directory__legend">${LOGIN_LOCK_SVG} Sign-in required for marked destinations</p>`
      : '';

  const utilityHtml =
    `<div class="hp-directory__utility">` +
    `${legendHtml}` +
    `<ul>` +
    `<li><a href="https://github.com/sap-tutorials" target="_blank" rel="noopener">GitHub</a></li>` +
    `<li><a href="https://www.sap.com" target="_blank" rel="noopener">SAP corporate site &rarr;</a></li>` +
    `</ul>` +
    `</div>`;

  return `<footer class="hp-directory" ${envAttrs} aria-label="Site directory">${colsHtml}${utilityHtml}</footer>`;
}

function renderVerbExtraSectionHtml(section, context) {
  const extraKind = EXTRA_KIND_SET.has(section.extraKind) ? section.extraKind : 'curated-paths';
  const envAttrs = buildEnvelopeAttrs(section, context.includeHidden);

  if (extraKind === 'btp-service-catalog') {
    const heading = section.heading || 'SAP Business AI Platform service catalog';
    const subtitle =
      section.subtitle ||
      'Browse every service available on SAP Business AI Platform with pricing, regions, and guided missions.';
    return (
      `<section class="verb-extra verb-extra--btp-catalog" ${envAttrs} data-extra-kind="btp-service-catalog">` +
      `<h2>${escapeHtml(heading)}</h2>` +
      `<p>${escapeHtml(subtitle)}</p>` +
      `<a class="verb-extra__cta" href="https://discovery-center.cloud.sap" target="_blank" rel="noopener">Open Discovery Center &rarr;</a>` +
      `</section>`
    );
  }

  if (extraKind === 'events-calendar') {
    const heading = section.heading || 'Events calendar';
    const subtitle =
      section.subtitle || 'Conferences, CodeJams, Devtoberfest, and community meetups.';
    return (
      `<section class="verb-extra verb-extra--events" ${envAttrs} data-extra-kind="events-calendar">` +
      `<h2>${escapeHtml(heading)}</h2>` +
      `<p>${escapeHtml(subtitle)}</p>` +
      `<div data-island="events" data-mode="full-calendar"></div>` +
      `</section>`
    );
  }

  // curated-paths
  const heading = section.heading || 'Curated paths';
  const subtitle =
    section.subtitle || 'Multi-tutorial missions that take you from zero to building.';
  const paths = Array.isArray(context.curatedPaths) ? context.curatedPaths.slice(0, 6) : [];
  const listHtml =
    paths.length > 0
      ? `<ul class="verb-shelf__list">${paths
          .map((item) => {
            const href = sanitizeHref(item.href) || '#';
            if (href === '#') return '';
            const desc = item.description ? `<p>${escapeHtml(String(item.description).slice(0, 160))}</p>` : '';
            return `<li><a href="${escapeHtml(href)}"><strong>${escapeHtml(item.title || '')}</strong>${desc}</a></li>`;
          })
          .join('')}</ul>`
      : '';

  return (
    `<section class="verb-extra verb-extra--curated-paths" ${envAttrs} data-extra-kind="curated-paths">` +
    `<h2>${escapeHtml(heading)}</h2>` +
    `<p>${escapeHtml(subtitle)}</p>` +
    `${listHtml}` +
    `</section>`
  );
}

// ---------------------------------------------------------------------------
// Public Entry Points
// ---------------------------------------------------------------------------

/**
 * Renders a single `LayoutSection` into XSS-safe HTML.
 * Returns `''` if the section is hidden or outside its `campaignWindow` (when `includeHidden` is false).
 *
 * @param {Record<string, any>} section
 * @param {Record<string, any>} [options]
 * @returns {string}
 */
export function renderSectionHtml(section, options = {}) {
  if (!section || typeof section !== 'object') return '';

  const includeHidden = Boolean(options.includeHidden);
  const now = options.now ?? new Date();

  if (!includeHidden) {
    if (section.visible === false) return '';
    if (!isSectionActiveInWindow(section, now)) return '';
  }

  const context = {
    includeHidden,
    now,
    dark: Boolean(options.dark),
    pageSlug: options.pageSlug || 'home',
    verbKey: options.verbKey || null,
    resolvedCardsMap: options.resolvedCardsMap,
    dynamicShelfItems: options.dynamicShelfItems,
    allShelfRows: options.allShelfRows,
    verbDefinitions: options.verbDefinitions,
    shelfDefinitions: options.shelfDefinitions,
    featuredTopics: options.featuredTopics,
    topicClusters: options.topicClusters,
    curatedPaths: options.curatedPaths,
  };

  switch (section.type) {
    case 'hero-banner':
      return renderHeroBannerHtml(section, context);
    case 'announcement-strip':
      return renderAnnouncementStripHtml(section, context);
    case 'custom-shelf':
      return renderCustomShelfHtml(section, context);
    case 'verb-canonical-shelf':
      return renderVerbCanonicalShelfHtml(section, context);
    case 'editorial-callout':
      return renderEditorialCalloutHtml(section, context);
    case 'verb-spine':
      return renderVerbSpineHtml(section, context);
    case 'for-you-row':
      return renderForYouRowHtml(section, context);
    case 'events-band':
      return renderEventsBandHtml(section, context);
    case 'video-band':
      return renderVideoBandHtml(section, context);
    case 'featured-topics-carousel':
      return renderFeaturedTopicsCarouselHtml(section, context);
    case 'community-lane':
      return renderCommunityLaneHtml(section, context);
    case 'topic-clusters-band':
      return renderTopicClustersBandHtml(section, context);
    case 'directory-footer':
      return renderDirectoryFooterHtml(section, context);
    case 'verb-extra-section':
      return renderVerbExtraSectionHtml(section, context);
    default:
      return '';
  }
}

/**
 * Renders a complete `HomepageLayoutDocument` into zero-React, XSS-safe HTML.
 * Wraps `'home'` in `<article class="developer-homepage">` and `'verb-*'` in
 * `<article class="verb-page" data-verb="...">`.
 *
 * @param {Record<string, any>} document
 * @param {Record<string, any>} [options]
 * @returns {string}
 */
export function renderHomepageLayoutHtml(document, options = {}) {
  if (!document || typeof document !== 'object') {
    return '<article class="developer-homepage" data-page-slug="home"></article>';
  }

  const pageSlug =
    typeof document.pageSlug === 'string' && PAGE_WORKSPACE_BY_SLUG[document.pageSlug]
      ? document.pageSlug
      : 'home';
  const wsMeta = PAGE_WORKSPACE_BY_SLUG[pageSlug];
  const isHome = pageSlug === 'home';
  const verbKey = wsMeta?.verbKey || null;

  const sectionOptions = {
    ...options,
    pageSlug,
    verbKey,
  };

  const sections = Array.isArray(document.sections) ? document.sections : [];
  const bodyHtml = sections
    .map((section) => renderSectionHtml(section, sectionOptions))
    .filter(Boolean)
    .join('\n');

  if (isHome) {
    const badgeSlot =
      '<div class="personalized-badge-slot" data-testid="personalized-badge-slot" hidden></div>';
    return `<article class="developer-homepage" data-page-slug="home">\n${badgeSlot}\n${bodyHtml}\n</article>`;
  }

  const verbLower = (verbKey || pageSlug.replace(/^verb-/, '')).toLowerCase();
  return `<article class="verb-page" data-verb="${escapeHtml(verbLower)}" data-page-slug="${escapeHtml(pageSlug)}">\n${bodyHtml}\n</article>`;
}
