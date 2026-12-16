// srv/lib/homepage-layout/curation-search.js
//
// Unified multi-corpus CQL lookup powering CurationPickerDrawer and
// resolvedCardsMap hydration in the WYSIWYG Homepage Editor (#3474).
//
// Searches across:
//   - SearchableItems (Tutorials, Missions, Groups)
//   - Concepts (published + ACTIVE, matching name / slug / aliases)
//   - ext.BlogPosts, ext.Videos, ext.CommunityEvents, ext.TechEdSessions
//   - Channels
//   - HomepageShelves (external_link)

import cds from '@sap/cds';
import { CONTENT_KINDS } from './_pkg.js';

const NS = 'com.sap.developers.ims';
const EXT_NS = 'com.sap.developers.ims.external';
const VALID_KINDS = new Set(CONTENT_KINDS);

function toArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function clampText(val, max = 240) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function normalizeIso(val) {
  if (!val) return new Date(0).toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function matchesQuery(fields, lcQuery) {
  if (!lcQuery) return true;
  const hay = fields
    .filter((f) => f != null && f !== '')
    .map((f) => (Array.isArray(f) ? f.join(' ') : String(f)))
    .join(' ')
    .toLowerCase();
  return hay.includes(lcQuery);
}

function matchesTags(itemTags, requiredTags) {
  if (!requiredTags || requiredTags.length === 0) return true;
  const hay = new Set(itemTags.map((t) => String(t).toLowerCase()));
  return requiredTags.some((req) => {
    for (const candidate of hay) {
      if (candidate === req || candidate.includes(req)) return true;
    }
    return false;
  });
}

/**
 * Search across all curatable portal & external corpora using CAP CQL.
 *
 * @param {object} db
 * @param {{
 *   query?: string,
 *   kinds?: string[],
 *   kgConceptSlug?: string,
 *   verb?: string,
 *   tags?: string[],
 *   limit?: number,
 * }} params
 */
export async function searchCuratableContent(db, params = {}) {
  const runner = db || (await cds.connect.to('db'));
  const ims = cds.entities(NS);
  const ext = cds.entities(EXT_NS);

  const lcQuery = typeof params.query === 'string' ? params.query.trim().toLowerCase() : '';
  const rawKinds = toArray(params.kinds).filter((k) => VALID_KINDS.has(k));
  const wantedKinds = new Set(rawKinds.length > 0 ? rawKinds : CONTENT_KINDS);
  const lcConcept =
    typeof params.kgConceptSlug === 'string' ? params.kgConceptSlug.trim().toLowerCase() : '';
  const verbFilter =
    typeof params.verb === 'string' && params.verb.trim()
      ? params.verb.trim().toUpperCase()
      : null;
  const requiredTags = toArray(params.tags).map((t) => t.toLowerCase());
  const limit = Math.max(1, Math.min(Number(params.limit) || 25, 100));

  // Optional concept-slug filter → resolve linked entity IDs across link tables
  let conceptId = null;
  let linkedTutorialIds = null;
  let linkedBlogIds = null;
  let linkedVideoIds = null;
  let linkedEventIds = null;
  let linkedTechEdIds = null;

  if (lcConcept && ims.Concepts) {
    const conceptRow = await runner.run(
      SELECT.one.from(ims.Concepts).columns('ID', 'slug').where({ slug: lcConcept }),
    );
    if (!conceptRow) {
      return [];
    }
    conceptId = conceptRow.ID;

    const [tLinks, bLinks, vLinks, eLinks, teLinks] = await Promise.all([
      ims.TutorialConceptLinks
        ? runner.run(
            SELECT.from(ims.TutorialConceptLinks)
              .columns('tutorial_ID')
              .where({ concept_ID: conceptId }),
          )
        : [],
      ext.BlogPostConceptLinks
        ? runner.run(
            SELECT.from(ext.BlogPostConceptLinks)
              .columns('post_ID')
              .where({ concept_ID: conceptId }),
          )
        : [],
      ext.VideoConceptLinks
        ? runner.run(
            SELECT.from(ext.VideoConceptLinks)
              .columns('video_ID')
              .where({ concept_ID: conceptId }),
          )
        : [],
      ext.CommunityEventConceptLinks
        ? runner.run(
            SELECT.from(ext.CommunityEventConceptLinks)
              .columns('event_ID')
              .where({ concept_ID: conceptId }),
          )
        : [],
      ext.TechEdSessionConceptLinks
        ? runner.run(
            SELECT.from(ext.TechEdSessionConceptLinks)
              .columns('session_ID')
              .where({ concept_ID: conceptId }),
          )
        : [],
    ]);

    linkedTutorialIds = new Set(tLinks.map((r) => r.tutorial_ID).filter(Boolean));
    linkedBlogIds = new Set(bLinks.map((r) => r.post_ID).filter(Boolean));
    linkedVideoIds = new Set(vLinks.map((r) => r.video_ID).filter(Boolean));
    linkedEventIds = new Set(eLinks.map((r) => r.event_ID).filter(Boolean));
    linkedTechEdIds = new Set(teLinks.map((r) => r.session_ID).filter(Boolean));
  }

  // Load PageRank maps for stable relevance sorting (fail-open if empty)
  const [tutRanks, conceptRanks] = await Promise.all([
    ims.TutorialRank
      ? runner.run(SELECT.from(ims.TutorialRank).columns('slug', 'score')).catch(() => [])
      : [],
    ims.ConceptRank
      ? runner.run(SELECT.from(ims.ConceptRank).columns('slug', 'score')).catch(() => [])
      : [],
  ]);
  const tutRankMap = new Map(tutRanks.map((r) => [String(r.slug || '').toLowerCase(), Number(r.score) || 0]));
  const conceptRankMap = new Map(conceptRanks.map((r) => [String(r.slug || '').toLowerCase(), Number(r.score) || 0]));

  const results = [];

  // 1. Tutorials, Missions, Groups (from SearchableItems or direct entities)
  const wantsTMG =
    wantedKinds.has('tutorial') || wantedKinds.has('mission') || wantedKinds.has('group');
  if (wantsTMG) {
    const taskTypes = [];
    if (wantedKinds.has('tutorial')) taskTypes.push('TUTORIAL');
    if (wantedKinds.has('mission')) taskTypes.push('MISSION');
    if (wantedKinds.has('group')) taskTypes.push('GROUP');

    let rows = [];
    if (ims.SearchableItems) {
      try {
        rows = await runner.run(
          SELECT.from(ims.SearchableItems)
            .columns('ID', 'slug', 'title', 'description', 'taskType', 'primaryTag', 'experienceTag', 'tagBag', 'createdAt')
            .where({ taskType: { in: taskTypes } })
            .limit(200),
        );
      } catch {
        rows = [];
      }
    }

    for (const r of rows) {
      if (!r?.slug) continue;
      const kind =
        r.taskType === 'TUTORIAL' ? 'tutorial' : r.taskType === 'MISSION' ? 'mission' : 'group';
      if (lcConcept && kind === 'tutorial' && linkedTutorialIds && !linkedTutorialIds.has(r.ID)) {
        continue;
      }
      if (lcConcept && kind !== 'tutorial') {
        // Missions/groups don't have a direct concept-link table; require concept slug in tags/text
        if (!matchesQuery([r.title, r.description, r.primaryTag, r.tagBag, r.slug], lcConcept)) {
          continue;
        }
      }
      const tags = [
        ...(r.primaryTag ? [r.primaryTag] : []),
        ...(typeof r.tagBag === 'string' ? r.tagBag.split(/\s+/).filter(Boolean) : []),
      ];
      if (!matchesTags(tags, requiredTags)) continue;
      if (!matchesQuery([r.title, r.description, r.slug, r.primaryTag, r.tagBag], lcQuery)) continue;
      if (verbFilter && kind === 'tutorial' && verbFilter !== 'LEARN' && verbFilter !== 'BUILD') {
        // Allow verb match on tag/title when explicitly filtering by verb
        if (!matchesQuery([r.title, r.primaryTag, r.tagBag], verbFilter.toLowerCase())) continue;
      }

      const lcSlug = String(r.slug).toLowerCase();
      const prefix = kind === 'tutorial' ? '/tutorials/' : kind === 'mission' ? '/missions/' : '/groups/';
      results.push({
        kind,
        refSlugOrId: lcSlug,
        title: clampText(r.title || lcSlug, 120),
        summary: clampText(r.description || '', 240),
        href: `${prefix}${lcSlug}/`,
        badge: kind === 'tutorial' ? 'HANDS_ON' : 'FEATURED',
        isExternal: false,
        requiresLogin: false,
        experienceLevel: r.experienceTag || undefined,
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: tags.slice(0, 10),
        pagerank: tutRankMap.get(lcSlug) ?? 0.5,
        completions: 0,
        velocity: 0,
        publishedAt: normalizeIso(r.createdAt),
      });
    }
  }

  // 2. Published Concepts (with aliases)
  if (wantedKinds.has('concept') && ims.Concepts) {
    const concepts = await runner
      .run(
        SELECT.from(ims.Concepts)
          .columns('ID', 'slug', 'name', 'description', 'aliasSearchBlob', 'publishedAt', 'extractionCount')
          .where({ status: 'ACTIVE', publishedAt: { '!=': null } })
          .limit(200),
      )
      .catch(() => []);

    for (const c of concepts) {
      if (!c?.slug) continue;
      const lcSlug = String(c.slug).toLowerCase();
      if (lcConcept && lcSlug !== lcConcept) continue;
      const tags = [lcSlug, ...(typeof c.aliasSearchBlob === 'string' ? c.aliasSearchBlob.split(/\s+/).filter(Boolean) : [])];
      if (!matchesTags(tags, requiredTags)) continue;
      if (!matchesQuery([c.name, c.slug, c.description, c.aliasSearchBlob], lcQuery)) continue;

      results.push({
        kind: 'concept',
        refSlugOrId: lcSlug,
        title: clampText(c.name || lcSlug, 120),
        summary: clampText(c.description || '', 240),
        href: `/concepts/${lcSlug}/`,
        badge: null,
        isExternal: false,
        requiresLogin: false,
        kgConceptSlugs: [lcSlug],
        tags: tags.slice(0, 8),
        pagerank: conceptRankMap.get(lcSlug) ?? Math.min(0.95, (Number(c.extractionCount) || 1) / 50),
        completions: Number(c.extractionCount) || 0,
        velocity: 0,
        publishedAt: normalizeIso(c.publishedAt),
      });
    }
  }

  // 3. External BlogPosts
  if (wantedKinds.has('blog') && ext.BlogPosts) {
    const blogs = await runner
      .run(
        SELECT.from(ext.BlogPosts)
          .columns('ID', 'slug', 'title', 'excerpt', 'url', 'postedAt')
          .orderBy({ postedAt: 'desc' })
          .limit(100),
      )
      .catch(() => []);

    for (const b of blogs) {
      if (!b?.slug || !b?.url) continue;
      if (lcConcept && linkedBlogIds && !linkedBlogIds.has(b.ID)) continue;
      if (!matchesQuery([b.title, b.excerpt, b.slug], lcQuery)) continue;
      if (requiredTags.length > 0 && !matchesTags([b.title, b.excerpt || ''], requiredTags)) continue;

      results.push({
        kind: 'blog',
        refSlugOrId: String(b.slug).toLowerCase(),
        title: clampText(b.title || b.slug, 120),
        summary: clampText(b.excerpt || '', 240),
        href: b.url,
        badge: null,
        isExternal: String(b.url).startsWith('https://'),
        requiresLogin: false,
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: ['blog'],
        pagerank: 0.45,
        completions: 0,
        velocity: 0,
        publishedAt: normalizeIso(b.postedAt),
      });
    }
  }

  // 4. External Videos
  if (wantedKinds.has('video') && ext.Videos) {
    const videos = await runner
      .run(
        SELECT.from(ext.Videos)
          .columns('ID', 'slug', 'title', 'url', 'thumbnailUrl', 'publishedAt', 'channelTitle', 'viewCount', 'excludeFromHomepage')
          .orderBy({ publishedAt: 'desc' })
          .limit(100),
      )
      .catch(() => []);

    for (const v of videos) {
      if (!v?.slug || !v?.url || v.excludeFromHomepage) continue;
      if (lcConcept && linkedVideoIds && !linkedVideoIds.has(v.ID)) continue;
      if (!matchesQuery([v.title, v.channelTitle, v.slug], lcQuery)) continue;
      if (requiredTags.length > 0 && !matchesTags([v.title, v.channelTitle || ''], requiredTags)) continue;

      results.push({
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
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: ['video'],
        pagerank: 0.48,
        completions: Number(v.viewCount) || 0,
        velocity: 0,
        publishedAt: normalizeIso(v.publishedAt),
      });
    }
  }

  // 5. External CommunityEvents
  if (wantedKinds.has('event') && ext.CommunityEvents) {
    const events = await runner
      .run(
        SELECT.from(ext.CommunityEvents)
          .columns('ID', 'slug', 'title', 'url', 'location', 'startDate', 'eventType')
          .orderBy({ startDate: 'desc' })
          .limit(100),
      )
      .catch(() => []);

    for (const ev of events) {
      if (!ev?.slug || !ev?.url) continue;
      if (lcConcept && linkedEventIds && !linkedEventIds.has(ev.ID)) continue;
      if (!matchesQuery([ev.title, ev.location, ev.eventType, ev.slug], lcQuery)) continue;
      if (requiredTags.length > 0 && !matchesTags([ev.eventType || '', ev.location || ''], requiredTags)) continue;

      results.push({
        kind: 'event',
        refSlugOrId: String(ev.slug).toLowerCase(),
        title: clampText(ev.title || ev.slug, 120),
        summary: clampText(
          [ev.eventType, ev.location, ev.startDate].filter(Boolean).join(' · '),
          240,
        ),
        href: ev.url,
        badge: 'LIVE',
        isExternal: String(ev.url).startsWith('https://'),
        requiresLogin: false,
        verb: 'CONNECT',
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: [ev.eventType || 'event'],
        pagerank: 0.46,
        completions: 0,
        velocity: 0,
        publishedAt: normalizeIso(ev.startDate),
      });
    }
  }

  // 6. External TechEdSessions
  if (wantedKinds.has('teched') && ext.TechEdSessions) {
    const sessions = await runner
      .run(
        SELECT.from(ext.TechEdSessions)
          .columns('ID', 'slug', 'title', 'url', 'sessionCode', 'venue', 'scheduledStart')
          .orderBy({ scheduledStart: 'desc' })
          .limit(100),
      )
      .catch(() => []);

    for (const s of sessions) {
      if (!s?.slug) continue;
      if (lcConcept && linkedTechEdIds && !linkedTechEdIds.has(s.ID)) continue;
      if (!matchesQuery([s.title, s.sessionCode, s.venue, s.slug], lcQuery)) continue;
      if (requiredTags.length > 0 && !matchesTags([s.venue || '', 'teched'], requiredTags)) continue;

      const href = s.url && (s.url.startsWith('/') || s.url.startsWith('https://')) ? s.url : '/teched/';
      results.push({
        kind: 'teched',
        refSlugOrId: String(s.slug).toLowerCase(),
        title: clampText(s.title || s.slug, 120),
        summary: clampText([s.sessionCode, s.venue].filter(Boolean).join(' · '), 240),
        href,
        badge: 'FEATURED',
        isExternal: href.startsWith('https://'),
        requiresLogin: false,
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: ['teched'],
        pagerank: 0.5,
        completions: 0,
        velocity: 0,
        publishedAt: normalizeIso(s.scheduledStart),
      });
    }
  }

  // 7. Channels
  if (wantedKinds.has('channel') && ims.Channels) {
    const channels = await runner
      .run(
        SELECT.from(ims.Channels)
          .columns('ID', 'slug', 'name', 'url', 'purpose', 'category', 'tags', 'isPublished', 'status')
          .where({ isPublished: true })
          .limit(100),
      )
      .catch(() => []);

    for (const ch of channels) {
      if (!ch?.slug) continue;
      if (lcConcept && !matchesQuery([ch.name, ch.purpose, ch.category, ch.tags], lcConcept)) continue;
      const chTags = Array.isArray(ch.tags) ? ch.tags : [];
      if (!matchesTags([...chTags, ch.category || ''], requiredTags)) continue;
      if (!matchesQuery([ch.name, ch.purpose, ch.category, ch.slug, chTags], lcQuery)) continue;

      const lcSlug = String(ch.slug).toLowerCase();
      results.push({
        kind: 'channel',
        refSlugOrId: lcSlug,
        title: clampText(ch.name || lcSlug, 120),
        summary: clampText(ch.purpose || '', 240),
        href: `/channels/${lcSlug}/`,
        badge: null,
        isExternal: false,
        requiresLogin: false,
        verb: 'CONNECT',
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: chTags.slice(0, 8),
        pagerank: 0.44,
        completions: 0,
        velocity: 0,
        publishedAt: new Date().toISOString(),
      });
    }
  }

  // 8. HomepageShelves (external_link)
  if (wantedKinds.has('external_link') && ims.HomepageShelves) {
    const shelfWhere = verbFilter ? { isActive: true, verb: verbFilter } : { isActive: true };
    const shelfRows = await runner
      .run(
        SELECT.from(ims.HomepageShelves)
          .columns('ID', 'verb', 'shelf', 'title', 'url', 'description', 'badge', 'isExternal', 'requiresLogin', 'linkStatus', 'linkStatusOverride')
          .where(shelfWhere)
          .orderBy('verb', 'sortOrder')
          .limit(150),
      )
      .catch(() => []);

    for (const row of shelfRows) {
      const effStatus = row.linkStatusOverride || row.linkStatus || 'UNKNOWN';
      if (effStatus === 'BROKEN') continue;
      if (lcConcept && !matchesQuery([row.title, row.description, row.url], lcConcept)) continue;
      if (!matchesQuery([row.title, row.description, row.url, row.verb, row.shelf], lcQuery)) continue;
      if (requiredTags.length > 0 && !matchesTags([row.verb || '', row.shelf || ''], requiredTags)) continue;

      results.push({
        kind: 'external_link',
        refSlugOrId: String(row.ID),
        title: clampText(row.title || row.url, 120),
        summary: clampText(row.description || '', 240),
        href: row.url,
        badge: row.badge || null,
        isExternal: row.isExternal !== undefined ? Boolean(row.isExternal) : String(row.url).startsWith('https://'),
        requiresLogin: Boolean(row.requiresLogin),
        verb: row.verb,
        kgConceptSlugs: lcConcept ? [lcConcept] : [],
        tags: [String(row.verb || '').toLowerCase(), String(row.shelf || '').toLowerCase()].filter(Boolean),
        pagerank: 0.42,
        completions: 0,
        velocity: 0,
        publishedAt: new Date().toISOString(),
      });
    }
  }

  // Sort by pagerank desc, then title asc
  results.sort((a, b) => {
    const diff = (b.pagerank ?? 0) - (a.pagerank ?? 0);
    if (Math.abs(diff) > 0.0001) return diff;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });

  return results.slice(0, limit);
}

/**
 * Hydrates a `resolvedCardsMap` keyed by `${kind}:${refSlugOrId}` for every
 * pinned slot referenced across a HomepageLayoutDocument.
 *
 * @param {object} db
 * @param {object} doc
 * @returns {Promise<Record<string, object>>}
 */
export async function resolveCardsForDocument(db, doc) {
  const map = {};
  if (!doc || !Array.isArray(doc.sections)) return map;

  const refsByKind = new Map();
  const collectSlot = (slot) => {
    if (!slot || typeof slot !== 'object' || !slot.kind || !slot.refSlugOrId) return;
    const set = refsByKind.get(slot.kind) || new Set();
    set.add(String(slot.refSlugOrId).trim());
    refsByKind.set(slot.kind, set);
  };

  for (const sec of doc.sections) {
    if (sec?.type === 'custom-shelf') {
      if (Array.isArray(sec.manualItems)) sec.manualItems.forEach(collectSlot);
      if (Array.isArray(sec.dynamicRule?.fallbackItems)) {
        sec.dynamicRule.fallbackItems.forEach(collectSlot);
      }
    }
  }

  if (refsByKind.size === 0) return map;

  const runner = db || (await cds.connect.to('db'));
  const ims = cds.entities(NS);
  const ext = cds.entities(EXT_NS);

  const lcSet = (set) => [...set].map((s) => s.toLowerCase());

  if (refsByKind.has('tutorial') && ims.Tutorials) {
    const slugs = lcSet(refsByKind.get('tutorial'));
    const rows = await runner
      .run(SELECT.from(ims.Tutorials).columns('slug', 'title', 'description').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`tutorial:${s}`] = {
        kind: 'tutorial',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText(r.description, 240),
        href: `/tutorials/${s}/`,
        badge: 'HANDS_ON',
        isExternal: false,
      };
    }
  }

  if (refsByKind.has('mission') && ims.Missions) {
    const slugs = lcSet(refsByKind.get('mission'));
    const rows = await runner
      .run(SELECT.from(ims.Missions).columns('slug', 'title', 'description').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`mission:${s}`] = {
        kind: 'mission',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText(r.description, 240),
        href: `/missions/${s}/`,
        badge: 'FEATURED',
        isExternal: false,
      };
    }
  }

  if (refsByKind.has('group') && ims.Groups) {
    const slugs = lcSet(refsByKind.get('group'));
    const rows = await runner
      .run(SELECT.from(ims.Groups).columns('slug', 'title', 'description').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`group:${s}`] = {
        kind: 'group',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText(r.description, 240),
        href: `/groups/${s}/`,
        badge: 'FEATURED',
        isExternal: false,
      };
    }
  }

  if (refsByKind.has('concept') && ims.Concepts) {
    const slugs = lcSet(refsByKind.get('concept'));
    const rows = await runner
      .run(SELECT.from(ims.Concepts).columns('slug', 'name', 'description').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`concept:${s}`] = {
        kind: 'concept',
        refSlugOrId: s,
        title: clampText(r.name, 120),
        summary: clampText(r.description, 240),
        href: `/concepts/${s}/`,
        isExternal: false,
      };
    }
  }

  if (refsByKind.has('blog') && ext.BlogPosts) {
    const slugs = lcSet(refsByKind.get('blog'));
    const rows = await runner
      .run(SELECT.from(ext.BlogPosts).columns('slug', 'title', 'excerpt', 'url').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`blog:${s}`] = {
        kind: 'blog',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText(r.excerpt, 240),
        href: r.url,
        isExternal: String(r.url || '').startsWith('https://'),
      };
    }
  }

  if (refsByKind.has('video') && ext.Videos) {
    const slugs = lcSet(refsByKind.get('video'));
    const rows = await runner
      .run(SELECT.from(ext.Videos).columns('slug', 'title', 'url', 'thumbnailUrl', 'channelTitle').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`video:${s}`] = {
        kind: 'video',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText(r.channelTitle ? `Video · ${r.channelTitle}` : '', 240),
        href: r.url,
        thumbnail: r.thumbnailUrl || undefined,
        imageAlt: r.thumbnailUrl ? clampText(r.title, 160) : undefined,
        isExternal: String(r.url || '').startsWith('https://'),
      };
    }
  }

  if (refsByKind.has('event') && ext.CommunityEvents) {
    const slugs = lcSet(refsByKind.get('event'));
    const rows = await runner
      .run(SELECT.from(ext.CommunityEvents).columns('slug', 'title', 'url', 'location', 'eventType').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`event:${s}`] = {
        kind: 'event',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText([r.eventType, r.location].filter(Boolean).join(' · '), 240),
        href: r.url,
        badge: 'LIVE',
        isExternal: String(r.url || '').startsWith('https://'),
      };
    }
  }

  if (refsByKind.has('teched') && ext.TechEdSessions) {
    const slugs = lcSet(refsByKind.get('teched'));
    const rows = await runner
      .run(SELECT.from(ext.TechEdSessions).columns('slug', 'title', 'url', 'sessionCode', 'venue').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`teched:${s}`] = {
        kind: 'teched',
        refSlugOrId: s,
        title: clampText(r.title, 120),
        summary: clampText([r.sessionCode, r.venue].filter(Boolean).join(' · '), 240),
        href: r.url || '/teched/',
        badge: 'FEATURED',
        isExternal: String(r.url || '').startsWith('https://'),
      };
    }
  }

  if (refsByKind.has('channel') && ims.Channels) {
    const slugs = lcSet(refsByKind.get('channel'));
    const rows = await runner
      .run(SELECT.from(ims.Channels).columns('slug', 'name', 'purpose').where({ slug: { in: slugs } }))
      .catch(() => []);
    for (const r of rows) {
      const s = String(r.slug).toLowerCase();
      map[`channel:${s}`] = {
        kind: 'channel',
        refSlugOrId: s,
        title: clampText(r.name, 120),
        summary: clampText(r.purpose, 240),
        href: `/channels/${s}/`,
        isExternal: false,
      };
    }
  }

  if (refsByKind.has('external_link') && ims.HomepageShelves) {
    const ids = [...refsByKind.get('external_link')];
    const rows = await runner
      .run(SELECT.from(ims.HomepageShelves).columns('ID', 'title', 'url', 'description', 'badge', 'isExternal', 'requiresLogin').where({ ID: { in: ids } }))
      .catch(() => []);
    for (const r of rows) {
      map[`external_link:${r.ID}`] = {
        kind: 'external_link',
        refSlugOrId: String(r.ID),
        title: clampText(r.title, 120),
        summary: clampText(r.description, 240),
        href: r.url,
        badge: r.badge || null,
        isExternal: Boolean(r.isExternal),
        requiresLogin: Boolean(r.requiresLogin),
      };
    }
  }

  return map;
}
