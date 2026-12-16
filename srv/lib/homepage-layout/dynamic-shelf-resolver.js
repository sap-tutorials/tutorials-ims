// srv/lib/homepage-layout/dynamic-shelf-resolver.js
//
// Server-side Knowledge Graph Dynamic Shelf Rule resolver (#3474).
// Executes CQL queries joining TutorialConceptLinks / *ConceptLinks,
// KgCommunity, TutorialRank / ConceptRank, and TutorialMeta.reviewedDate
// freshness floor, honoring fallbackMode (`pinned_items` | `relax_freshness`
// | `hide_shelf`).

import cds from '@sap/cds';
import { DynamicShelfRuleSchema, resolveCardDisplay } from './_pkg.js';
import { resolveCardsForDocument } from './curation-search.js';

const NS = 'com.sap.developers.ims';
const EXT_NS = 'com.sap.developers.ims.external';

function clampText(val, max = 240) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function parseTimestampMs(val) {
  if (!val) return 0;
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? 0 : ms;
}

function matchesAnyTag(itemTags, requiredTags) {
  if (!requiredTags || requiredTags.length === 0) return true;
  const normalized = itemTags.map((t) => String(t || '').toLowerCase()).filter(Boolean);
  return requiredTags.some((req) => normalized.some((t) => t === req || t.includes(req)));
}

function sortCandidates(candidates, sortBy) {
  return [...candidates].sort((a, b) => {
    switch (sortBy) {
      case 'recent':
        return (b._freshnessMs ?? 0) - (a._freshnessMs ?? 0);
      case 'completions':
        return (b._completions ?? 0) - (a._completions ?? 0);
      case 'velocity':
        return (b._velocity ?? 0) - (a._velocity ?? 0);
      case 'pagerank':
      default:
        return (b._pagerank ?? 0) - (a._pagerank ?? 0);
    }
  });
}

function stripInternal(item) {
  const { _freshnessMs, _pagerank, _completions, _velocity, ...clean } = item;
  return clean;
}

/**
 * Evaluate a DynamicShelfRule against HANA / SQLite via CQL.
 *
 * @param {object} db
 * @param {object | string} ruleInput
 * @param {{ now?: Date | number }} [opts]
 * @returns {Promise<{ items: object[], totalMatched: number, usedFallback: boolean, executionMs: number }>}
 */
export async function previewDynamicShelf(db, ruleInput, opts = {}) {
  const started = Date.now();
  const runner = db || (await cds.connect.to('db'));
  const ims = cds.entities(NS);
  const ext = cds.entities(EXT_NS);

  const rawRule = typeof ruleInput === 'string' ? JSON.parse(ruleInput) : ruleInput;
  const parsed = DynamicShelfRuleSchema.safeParse(rawRule);
  if (!parsed.success) {
    const err = new Error(`Invalid DynamicShelfRule: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    err.status = 400;
    throw err;
  }

  const rule = parsed.data;
  const nowMs = opts.now !== undefined ? new Date(opts.now).getTime() : Date.now();
  const wantedTypes = new Set(rule.contentTypes);
  const conceptSlugs = rule.kgConceptSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const requiredTags = rule.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);

  // 1. Resolve concept IDs + linked entity sets when kgConceptSlugs is specified
  let conceptFilterActive = conceptSlugs.length > 0;
  let linkedTutorialIds = null;
  let linkedBlogIds = null;
  let linkedVideoIds = null;
  let linkedEventIds = null;
  let linkedTechEdIds = null;

  if (conceptFilterActive && ims.Concepts) {
    const cRows = await runner
      .run(
        SELECT.from(ims.Concepts)
          .columns('ID', 'slug')
          .where({ slug: { in: conceptSlugs }, status: 'ACTIVE' }),
      )
      .catch(() => []);
    const cIds = cRows.map((r) => r.ID);
    if (cIds.length === 0) {
      linkedTutorialIds = new Set();
      linkedBlogIds = new Set();
      linkedVideoIds = new Set();
      linkedEventIds = new Set();
      linkedTechEdIds = new Set();
    } else {
      const [tLinks, bLinks, vLinks, eLinks, teLinks] = await Promise.all([
        ims.TutorialConceptLinks
          ? runner.run(SELECT.from(ims.TutorialConceptLinks).columns('tutorial_ID').where({ concept_ID: { in: cIds } })).catch(() => [])
          : [],
        ext.BlogPostConceptLinks
          ? runner.run(SELECT.from(ext.BlogPostConceptLinks).columns('post_ID').where({ concept_ID: { in: cIds } })).catch(() => [])
          : [],
        ext.VideoConceptLinks
          ? runner.run(SELECT.from(ext.VideoConceptLinks).columns('video_ID').where({ concept_ID: { in: cIds } })).catch(() => [])
          : [],
        ext.CommunityEventConceptLinks
          ? runner.run(SELECT.from(ext.CommunityEventConceptLinks).columns('event_ID').where({ concept_ID: { in: cIds } })).catch(() => [])
          : [],
        ext.TechEdSessionConceptLinks
          ? runner.run(SELECT.from(ext.TechEdSessionConceptLinks).columns('session_ID').where({ concept_ID: { in: cIds } })).catch(() => [])
          : [],
      ]);
      linkedTutorialIds = new Set(tLinks.map((r) => r.tutorial_ID).filter(Boolean));
      linkedBlogIds = new Set(bLinks.map((r) => r.post_ID).filter(Boolean));
      linkedVideoIds = new Set(vLinks.map((r) => r.video_ID).filter(Boolean));
      linkedEventIds = new Set(eLinks.map((r) => r.event_ID).filter(Boolean));
      linkedTechEdIds = new Set(teLinks.map((r) => r.session_ID).filter(Boolean));
    }
  }

  // 2. Resolve Louvain community member slugs when kgCommunityId is specified
  let communitySlugsByType = null;
  if (Number.isInteger(rule.kgCommunityId) && ims.KgCommunity) {
    const members = await runner
      .run(
        SELECT.from(ims.KgCommunity)
          .columns('vertexType', 'slug')
          .where({ communityId: rule.kgCommunityId }),
      )
      .catch(() => []);
    communitySlugsByType = new Map();
    for (const m of members) {
      const vt = String(m.vertexType || '').toLowerCase();
      const s = String(m.slug || '').toLowerCase();
      if (!vt || !s) continue;
      if (!communitySlugsByType.has(vt)) communitySlugsByType.set(vt, new Set());
      communitySlugsByType.get(vt).add(s);
    }
  }

  // 3. Load PageRank + TutorialMeta freshness + completion counts
  const [tutRanks, conceptRanks, tutMetaRows] = await Promise.all([
    ims.TutorialRank ? runner.run(SELECT.from(ims.TutorialRank).columns('slug', 'score')).catch(() => []) : [],
    ims.ConceptRank ? runner.run(SELECT.from(ims.ConceptRank).columns('slug', 'score')).catch(() => []) : [],
    wantedTypes.has('tutorial') && ims.TutorialMeta
      ? runner.run(SELECT.from(ims.TutorialMeta).columns('tutorial_ID', 'reviewedDate')).catch(() => [])
      : [],
  ]);

  const tutRankMap = new Map(tutRanks.map((r) => [String(r.slug || '').toLowerCase(), Number(r.score) || 0]));
  const conceptRankMap = new Map(conceptRanks.map((r) => [String(r.slug || '').toLowerCase(), Number(r.score) || 0]));
  const reviewedDateByTutId = new Map(tutMetaRows.map((r) => [r.tutorial_ID, parseTimestampMs(r.reviewedDate)]));

  const candidates = [];

  // --- Tutorials ---
  if (wantedTypes.has('tutorial') && ims.Tutorials) {
    const tuts = await runner
      .run(
        SELECT.from(ims.Tutorials)
          .columns('ID', 'legacyId', 'slug', 'title', 'description', 'status', 'visibility', 'primaryTag', 'experienceTag', 'createdAt')
          .where({ status: 'ACTIVE' })
          .limit(250),
      )
      .catch(() => []);

    // Optional completion counts when sortBy === 'completions' or 'velocity'
    let compByLegacyId = new Map();
    if ((rule.sortBy === 'completions' || rule.sortBy === 'velocity') && ims.TaskRecords && tuts.length > 0) {
      const legacyIds = tuts.map((t) => t.legacyId).filter((v) => Number.isInteger(v));
      if (legacyIds.length > 0) {
        const recs = await runner
          .run(
            SELECT.from(ims.TaskRecords)
              .columns('taskLegacyId')
              .where({ taskType: 'TUTORIAL', status: 'COMPLETED', taskLegacyId: { in: legacyIds } }),
          )
          .catch(() => []);
        for (const r of recs) {
          compByLegacyId.set(r.taskLegacyId, (compByLegacyId.get(r.taskLegacyId) || 0) + 1);
        }
      }
    }

    for (const t of tuts) {
      if (!t?.slug) continue;
      if (t.visibility && t.visibility !== 'LISTED') continue;
      const lcSlug = String(t.slug).toLowerCase();
      if (conceptFilterActive && linkedTutorialIds && !linkedTutorialIds.has(t.ID)) continue;
      if (communitySlugsByType) {
        const set = communitySlugsByType.get('tutorial');
        if (!set || !set.has(lcSlug)) continue;
      }
      if (rule.experienceLevel && t.experienceTag !== rule.experienceLevel) continue;
      const tags = [t.primaryTag || '', lcSlug];
      if (!matchesAnyTag(tags, requiredTags)) continue;

      const freshnessMs = reviewedDateByTutId.get(t.ID) || parseTimestampMs(t.createdAt);
      const pagerank = tutRankMap.get(lcSlug) ?? 0.5;
      const completions = compByLegacyId.get(t.legacyId) || 0;
      const ageDays = freshnessMs > 0 ? Math.max(1, (nowMs - freshnessMs) / 86_400_000) : 365;
      const velocity = (pagerank * 100 + completions) / Math.sqrt(ageDays);

      candidates.push({
        kind: 'tutorial',
        refSlugOrId: lcSlug,
        title: clampText(t.title || lcSlug, 120),
        summary: clampText(t.description || '', 240),
        href: `/tutorials/${lcSlug}/`,
        badge: 'HANDS_ON',
        isExternal: false,
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: pagerank,
        _completions: completions,
        _velocity: velocity,
      });
    }
  }

  // --- Missions ---
  if (wantedTypes.has('mission') && ims.Missions) {
    const missions = await runner
      .run(
        SELECT.from(ims.Missions)
          .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'experienceTag', 'createdAt', 'sourceKgCommunityId')
          .where({ status: 'ACTIVE', published: true })
          .limit(150),
      )
      .catch(() => []);

    for (const m of missions) {
      if (!m?.slug) continue;
      const lcSlug = String(m.slug).toLowerCase();
      if (communitySlugsByType) {
        const set = communitySlugsByType.get('mission');
        if ((!set || !set.has(lcSlug)) && m.sourceKgCommunityId !== rule.kgCommunityId) continue;
      }
      if (conceptFilterActive) {
        const hay = `${m.title || ''} ${m.description || ''} ${m.primaryTag || ''} ${lcSlug}`.toLowerCase();
        if (!conceptSlugs.some((c) => hay.includes(c))) continue;
      }
      if (rule.experienceLevel && m.experienceTag !== rule.experienceLevel) continue;
      if (!matchesAnyTag([m.primaryTag || '', lcSlug], requiredTags)) continue;

      const freshnessMs = parseTimestampMs(m.createdAt);
      candidates.push({
        kind: 'mission',
        refSlugOrId: lcSlug,
        title: clampText(m.title || lcSlug, 120),
        summary: clampText(m.description || '', 240),
        href: `/missions/${lcSlug}/`,
        badge: 'FEATURED',
        isExternal: false,
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: 0.65,
        _completions: 0,
        _velocity: 65,
      });
    }
  }

  // --- Groups ---
  if (wantedTypes.has('group') && ims.Groups) {
    const groups = await runner
      .run(
        SELECT.from(ims.Groups)
          .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'experienceTag', 'createdAt')
          .where({ status: 'ACTIVE', published: true })
          .limit(150),
      )
      .catch(() => []);

    for (const g of groups) {
      if (!g?.slug) continue;
      const lcSlug = String(g.slug).toLowerCase();
      if (communitySlugsByType) {
        const set = communitySlugsByType.get('group');
        if (!set || !set.has(lcSlug)) continue;
      }
      if (conceptFilterActive) {
        const hay = `${g.title || ''} ${g.description || ''} ${g.primaryTag || ''} ${lcSlug}`.toLowerCase();
        if (!conceptSlugs.some((c) => hay.includes(c))) continue;
      }
      if (rule.experienceLevel && g.experienceTag !== rule.experienceLevel) continue;
      if (!matchesAnyTag([g.primaryTag || '', lcSlug], requiredTags)) continue;

      const freshnessMs = parseTimestampMs(g.createdAt);
      candidates.push({
        kind: 'group',
        refSlugOrId: lcSlug,
        title: clampText(g.title || lcSlug, 120),
        summary: clampText(g.description || '', 240),
        href: `/groups/${lcSlug}/`,
        badge: 'FEATURED',
        isExternal: false,
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: 0.6,
        _completions: 0,
        _velocity: 60,
      });
    }
  }

  // --- Concepts ---
  if (wantedTypes.has('concept') && ims.Concepts) {
    const concepts = await runner
      .run(
        SELECT.from(ims.Concepts)
          .columns('ID', 'slug', 'name', 'description', 'publishedAt', 'extractionCount')
          .where({ status: 'ACTIVE', publishedAt: { '!=': null } })
          .limit(150),
      )
      .catch(() => []);

    for (const c of concepts) {
      if (!c?.slug) continue;
      const lcSlug = String(c.slug).toLowerCase();
      if (conceptFilterActive && !conceptSlugs.includes(lcSlug)) continue;
      if (communitySlugsByType) {
        const set = communitySlugsByType.get('concept');
        if (!set || !set.has(lcSlug)) continue;
      }
      if (!matchesAnyTag([lcSlug, c.name || ''], requiredTags)) continue;
      const freshnessMs = parseTimestampMs(c.publishedAt);
      const pr = conceptRankMap.get(lcSlug) ?? 0.55;
      candidates.push({
        kind: 'concept',
        refSlugOrId: lcSlug,
        title: clampText(c.name || lcSlug, 120),
        summary: clampText(c.description || '', 240),
        href: `/concepts/${lcSlug}/`,
        badge: null,
        isExternal: false,
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: pr,
        _completions: Number(c.extractionCount) || 0,
        _velocity: pr * 100,
      });
    }
  }

  // --- External BlogPosts ---
  if (wantedTypes.has('blog') && ext.BlogPosts) {
    const blogs = await runner
      .run(SELECT.from(ext.BlogPosts).columns('ID', 'slug', 'title', 'excerpt', 'url', 'postedAt').limit(150))
      .catch(() => []);
    for (const b of blogs) {
      if (!b?.slug || !b?.url) continue;
      if (conceptFilterActive && linkedBlogIds && !linkedBlogIds.has(b.ID)) continue;
      if (communitySlugsByType) continue;
      if (!matchesAnyTag([b.title || '', b.excerpt || '', 'blog'], requiredTags)) continue;
      const freshnessMs = parseTimestampMs(b.postedAt);
      candidates.push({
        kind: 'blog',
        refSlugOrId: String(b.slug).toLowerCase(),
        title: clampText(b.title || b.slug, 120),
        summary: clampText(b.excerpt || '', 240),
        href: b.url,
        badge: null,
        isExternal: String(b.url).startsWith('https://'),
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: 0.48,
        _completions: 0,
        _velocity: 48,
      });
    }
  }

  // --- External Videos ---
  if (wantedTypes.has('video') && ext.Videos) {
    const videos = await runner
      .run(SELECT.from(ext.Videos).columns('ID', 'slug', 'title', 'url', 'thumbnailUrl', 'publishedAt', 'channelTitle', 'viewCount', 'excludeFromHomepage').limit(150))
      .catch(() => []);
    for (const v of videos) {
      if (!v?.slug || !v?.url || v.excludeFromHomepage) continue;
      if (conceptFilterActive && linkedVideoIds && !linkedVideoIds.has(v.ID)) continue;
      if (communitySlugsByType) continue;
      if (!matchesAnyTag([v.title || '', v.channelTitle || '', 'video'], requiredTags)) continue;
      const freshnessMs = parseTimestampMs(v.publishedAt);
      const views = Number(v.viewCount) || 0;
      candidates.push({
        kind: 'video',
        refSlugOrId: String(v.slug).toLowerCase(),
        title: clampText(v.title || v.slug, 120),
        summary: clampText(v.channelTitle ? `Video · ${v.channelTitle}` : '', 240),
        href: v.url,
        badge: null,
        thumbnail: v.thumbnailUrl || undefined,
        imageAlt: v.thumbnailUrl ? clampText(v.title || v.slug, 160) : undefined,
        isExternal: String(v.url).startsWith('https://'),
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: 0.5,
        _completions: views,
        _velocity: 50 + Math.log10(views + 1) * 10,
      });
    }
  }

  // --- External CommunityEvents ---
  if (wantedTypes.has('event') && ext.CommunityEvents) {
    const events = await runner
      .run(SELECT.from(ext.CommunityEvents).columns('ID', 'slug', 'title', 'url', 'location', 'startDate', 'eventType').limit(100))
      .catch(() => []);
    for (const ev of events) {
      if (!ev?.slug || !ev?.url) continue;
      if (conceptFilterActive && linkedEventIds && !linkedEventIds.has(ev.ID)) continue;
      if (communitySlugsByType) continue;
      if (!matchesAnyTag([ev.eventType || '', ev.location || '', 'event'], requiredTags)) continue;
      const freshnessMs = parseTimestampMs(ev.startDate);
      candidates.push({
        kind: 'event',
        refSlugOrId: String(ev.slug).toLowerCase(),
        title: clampText(ev.title || ev.slug, 120),
        summary: clampText([ev.eventType, ev.location].filter(Boolean).join(' · '), 240),
        href: ev.url,
        badge: 'LIVE',
        isExternal: String(ev.url).startsWith('https://'),
        requiresLogin: false,
        _freshnessMs: freshnessMs,
        _pagerank: 0.45,
        _completions: 0,
        _velocity: 45,
      });
    }
  }

  // --- External TechEdSessions ---
  if (wantedTypes.has('teched') && ext.TechEdSessions) {
    const sessions = await runner
      .run(SELECT.from(ext.TechEdSessions).columns('ID', 'slug', 'title', 'url', 'sessionCode', 'venue', 'scheduledStart').limit(100))
      .catch(() => []);
    for (const s of sessions) {
      if (!s?.slug) continue;
      if (conceptFilterActive && linkedTechEdIds && !linkedTechEdIds.has(s.ID)) continue;
      if (communitySlugsByType) continue;
      if (!matchesAnyTag([s.venue || '', 'teched'], requiredTags)) continue;
      const href = s.url && (s.url.startsWith('/') || s.url.startsWith('https://')) ? s.url : '/teched/';
      candidates.push({
        kind: 'teched',
        refSlugOrId: String(s.slug).toLowerCase(),
        title: clampText(s.title || s.slug, 120),
        summary: clampText([s.sessionCode, s.venue].filter(Boolean).join(' · '), 240),
        href,
        badge: 'FEATURED',
        isExternal: href.startsWith('https://'),
        requiresLogin: false,
        _freshnessMs: parseTimestampMs(s.scheduledStart),
        _pagerank: 0.52,
        _completions: 0,
        _velocity: 52,
      });
    }
  }

  // --- Channels ---
  if (wantedTypes.has('channel') && ims.Channels) {
    const channels = await runner
      .run(SELECT.from(ims.Channels).columns('slug', 'name', 'purpose', 'category', 'tags', 'createdAt').where({ isPublished: true }).limit(100))
      .catch(() => []);
    for (const ch of channels) {
      if (!ch?.slug) continue;
      if (conceptFilterActive) {
        const hay = `${ch.name || ''} ${ch.purpose || ''} ${ch.category || ''}`.toLowerCase();
        if (!conceptSlugs.some((c) => hay.includes(c))) continue;
      }
      if (communitySlugsByType) continue;
      const chTags = Array.isArray(ch.tags) ? ch.tags : [];
      if (!matchesAnyTag([...chTags, ch.category || ''], requiredTags)) continue;
      const lcSlug = String(ch.slug).toLowerCase();
      candidates.push({
        kind: 'channel',
        refSlugOrId: lcSlug,
        title: clampText(ch.name || lcSlug, 120),
        summary: clampText(ch.purpose || '', 240),
        href: `/channels/${lcSlug}/`,
        badge: null,
        isExternal: false,
        requiresLogin: false,
        _freshnessMs: parseTimestampMs(ch.createdAt) || nowMs,
        _pagerank: 0.44,
        _completions: 0,
        _velocity: 44,
      });
    }
  }

  // --- HomepageShelves (external_link) ---
  if (wantedTypes.has('external_link') && ims.HomepageShelves) {
    const where = rule.verb ? { isActive: true, verb: rule.verb } : { isActive: true };
    const rows = await runner
      .run(SELECT.from(ims.HomepageShelves).columns('ID', 'verb', 'shelf', 'title', 'url', 'description', 'badge', 'isExternal', 'requiresLogin', 'linkStatus', 'linkStatusOverride', 'modifiedAt').where(where).limit(150))
      .catch(() => []);
    for (const r of rows) {
      if ((r.linkStatusOverride || r.linkStatus) === 'BROKEN') continue;
      if (conceptFilterActive) {
        const hay = `${r.title || ''} ${r.description || ''}`.toLowerCase();
        if (!conceptSlugs.some((c) => hay.includes(c))) continue;
      }
      if (!matchesAnyTag([r.verb || '', r.shelf || ''], requiredTags)) continue;
      candidates.push({
        kind: 'external_link',
        refSlugOrId: String(r.ID),
        title: clampText(r.title || r.url, 120),
        summary: clampText(r.description || '', 240),
        href: r.url,
        badge: r.badge || null,
        isExternal: Boolean(r.isExternal),
        requiresLogin: Boolean(r.requiresLogin),
        _freshnessMs: parseTimestampMs(r.modifiedAt) || nowMs,
        _pagerank: 0.42,
        _completions: 0,
        _velocity: 42,
      });
    }
  }

  // 4. Apply maxAgeDays freshness floor
  const freshCandidates =
    rule.maxAgeDays > 0
      ? candidates.filter((c) => {
          if (!c._freshnessMs) return true; // un-dated items aren't penalized
          const ageDays = (nowMs - c._freshnessMs) / 86_400_000;
          return ageDays <= rule.maxAgeDays;
        })
      : candidates;

  const limit = Math.max(1, Math.min(rule.limit || 6, 12));
  let chosen = sortCandidates(freshCandidates, rule.sortBy);
  let usedFallback = false;

  if (chosen.length === 0) {
    if (rule.fallbackMode === 'relax_freshness' && candidates.length > 0) {
      chosen = sortCandidates(candidates, rule.sortBy);
      usedFallback = true;
    } else if (rule.fallbackMode === 'pinned_items' && rule.fallbackItems.length > 0) {
      const fakeDoc = {
        sections: [
          {
            type: 'custom-shelf',
            manualItems: rule.fallbackItems,
          },
        ],
      };
      const resolvedMap = await resolveCardsForDocument(runner, fakeDoc);
      const pinnedResolved = rule.fallbackItems.slice(0, limit).map((slot) => {
        const display = resolveCardDisplay(slot, resolvedMap);
        return {
          kind: display.kind,
          refSlugOrId: display.refSlugOrId || slot.refSlugOrId,
          title: display.title,
          summary: display.summary,
          href: display.safeHref || '/',
          badge: display.badge,
          thumbnail: display.thumbnail || undefined,
          imageAlt: display.imageAlt,
          isExternal: display.isExternal,
          requiresLogin: display.requiresLogin,
        };
      });
      return {
        items: pinnedResolved,
        totalMatched: pinnedResolved.length,
        usedFallback: true,
        executionMs: Math.max(1, Date.now() - started),
      };
    }
  }

  return {
    items: chosen.slice(0, limit).map(stripInternal),
    totalMatched: chosen.length,
    usedFallback,
    executionMs: Math.max(1, Date.now() - started),
  };
}

/**
 * Resolve all dynamic `custom-shelf` sections in a document, returning:
 *   - `dynamicShelfItems`: `{ [sectionId]: ResolvedCardData[] }`
 *   - `dynamicShelfCounts`: `{ [sectionId]: number }`
 */
export async function resolveDynamicShelvesForDocument(db, doc, opts = {}) {
  const dynamicShelfItems = {};
  const dynamicShelfCounts = {};
  if (!doc || !Array.isArray(doc.sections)) {
    return { dynamicShelfItems, dynamicShelfCounts };
  }

  for (const sec of doc.sections) {
    if (sec?.type === 'custom-shelf' && sec.dataMode === 'dynamic' && sec.dynamicRule && sec.id) {
      try {
        const res = await previewDynamicShelf(db, sec.dynamicRule, opts);
        dynamicShelfItems[sec.id] = res.items;
        dynamicShelfCounts[sec.id] = res.totalMatched;
      } catch {
        dynamicShelfItems[sec.id] = [];
        dynamicShelfCounts[sec.id] = 0;
      }
    }
  }

  return { dynamicShelfItems, dynamicShelfCounts };
}
