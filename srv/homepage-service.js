// srv/homepage-service.js
//
// HomepageService — public data bands for the developer portal homepage. (#639)
// Five function handlers:
//   events()          → array of EventCard (DB Events merged with optional remote)
//   videos()          → VideoPayload (YouTube via fetchSapDevsVideos, guarded by config flag)
//   communityBlogs()  → array of RssItem (SAP Community RSS, max 3)
//   news()            → array of RssItem (SAP News RSS, max 2)
//   shelves(verb)     → array of ShelfItem (HomepageShelves, filtered by verb if set)
//
// All endpoints are anonymous (no @requires on the service).
// Cache: 60 s for events, 5 min for shelves, 15 min for videos (in fetcher),
//        30 min for RSS (in fetcher). In-memory objects keyed by a simple
//        { at, value } shape — per-process, no cross-instance sharing needed.
//
// Spec: docs/superpowers/specs/2026-06-27-639-developer-homepage-design.md

import cds from '@sap/cds';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fetchSapDevsVideos } from './lib/youtube-fetcher.js';
import { fetchRssItems } from './lib/homepage-rss-fetcher.js';
import { handleGetNewsDetail } from './lib/mcp-news-detail.js';
import { resolveSecret } from './lib/secret-resolver.js';
import * as mcpHp from './lib/mcp-homepage-tools.js';
import { buildEnvelope, hashEnvelope } from './lib/homepage/personalized-envelope.js';
import { resolveUserSapId } from './lib/resolve-db-user.js';
import * as metrics from './lib/metrics.js';
import { isFlagEnabled } from './lib/feature-flags/db-flags.js';
import { readSnapshotForFeed } from './lib/featured-topics-snapshot.js';
import { readSnapshotForFeed as readTtSnapshotForFeed } from './lib/top-tutorials-snapshot.js';
import { buildTopicClustersPayload } from './lib/build-topic-clusters.js';
import { resolveClusterContent } from './lib/build-topic-cluster-content.js';
import { rankAndCap, PER_TYPE_CAPS, TOTAL_ITEMS_PER_CARD } from './lib/topic-cluster-content.js';

const log = cds.log('homepage-service');

// (#639) Module-level caches — simple {at, value} shape, per-process.
const EVENTS_TTL_MS = 60 * 1000;          // 60 s
const EVENTS_CACHE_MAX = 16;              // #1030 — LRU cap

const VALID_REGIONS = new Set(['ALL', 'AMERICAS', 'EMEA', 'APJ', 'VIRTUAL']);
const SHELVES_TTL_MS = 5 * 60 * 1000;     // 5 min
const COMMUNITY_BLOGS_TTL_MS = 60 * 1000; // (#1033) 60 s — DB-backed now, so cheap TTL

const STATE_KEY = Symbol.for('com.sap.developers.ims:homepage-service');
const _state = (globalThis[STATE_KEY] ??= {
  // #1030 — Map keyed by `${region}|${includeVirtual?1:0}`, LRU-capped at 16.
  events: new Map(),
  // Map<verb|'', {at, value}> for shelves
  shelves: new Map(),
  // (#1032) 60s cache for featuredTopics payload
  ft: { at: 0, payload: null },
  // (#1782) 60s cache for topTutorials payload
  tt: { at: 0, payload: null },
  // Volatile topic-cluster tier cache (mirrors ft).
  tcv: { at: 0, payload: null },
  // (#1033) 60s cache for the rewritten communityBlogs() endpoint
  communityBlogs: { at: 0, value: null },
  // (#1034) 60s cache for NewsItems-backed news() handler
  news: { at: 0, value: null },
});

/** Test-only: clear all cached values. (#639) */
export function _resetForTests() {
  _state.events = new Map();
  _state.shelves.clear();
  _state.ft = { at: 0, payload: null };
  _state.tt = { at: 0, payload: null };
  _state.tcv = { at: 0, payload: null };
  _state.communityBlogs = { at: 0, value: null };  // #1033
  _state.news = { at: 0, value: null };            // #1034
}

/** (#1032) Invalidate the featuredTopics in-process cache. Called by admin-service
 *  after recomputeSnapshot so the public endpoint serves fresh data immediately. */
export function resetFtCache() {
  _state.ft = { at: 0, payload: null };
}

/** (#1782) Invalidate the topTutorials in-process cache. */
export function resetTtCache() {
  _state.tt = { at: 0, payload: null };
}

/** Invalidate the topicClusterVolatile in-process cache. */
export function resetTcvCache() { _state.tcv = { at: 0, payload: null }; }

/** (#1033) Invalidate the communityBlogs in-process cache. Called by admin-service
 *  after any UPDATE on CommunityBlogPosts or CommunityBlogSources so admin
 *  overrides / pins reflect within a second. */
export function resetCommunityBlogsCache() {
  _state.communityBlogs = { at: 0, value: null };
}

/** (#1034) Invalidate the news in-process cache. Called by
 *  content-moderation-service handlers after admin approve/reject writes
 *  and by fetch-news-job at the end of every successful cron. */
export function resetNewsCache() {
  _state.news = { at: 0, value: null };
}

const NEWS_CACHE_MS = 60_000;
const NEWS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

async function _isNewsRelevanceEnabled() {
  if (!isFlagEnabled('HOMEPAGE_NEWS_RELEVANCE_ENABLED')) return false;
  try {
    const db = await cds.connect.to('db');
    const { HomepageConfig } = cds.entities('com.sap.developers.ims');
    const [cfg] = await db.run(
      SELECT.from(HomepageConfig).columns('newsRelevanceEnabled').limit(1),
    );
    return cfg?.newsRelevanceEnabled === true;
  } catch (e) {
    log.warn(`_isNewsRelevanceEnabled failed, treating as false: ${e.message}`);
    return false;
  }
}

// (#1032) Module-level 60s cache for featuredTopics payload.
// Per-process; no cross-instance coherence needed (shifts only on nightly job
// or admin save, both of which can tolerate a 60s lag).
const FT_CACHE_MS = 60_000;

async function _getFeaturedTopicsPayload() {
  const now = Date.now();
  if (_state.ft.payload && (now - _state.ft.at) < FT_CACHE_MS) return _state.ft.payload;
  const tx = cds.tx({});
  try {
    const { computedAt, slots, etag } = await readSnapshotForFeed(tx);
    const payload = { computedAt, etag, snapshot: slots };
    _state.ft = { at: now, payload };
    return payload;
  } finally {
    await tx.commit();
  }
}

// (#1782) Module-level 60s cache for topTutorials payload.
const TT_CACHE_MS = 60_000;

async function _getTopTutorialsPayload() {
  const now = Date.now();
  if (_state.tt.payload && (now - _state.tt.at) < TT_CACHE_MS) return _state.tt.payload;
  const tx = cds.tx({});
  try {
    const { computedAt, etag, windows } = await readTtSnapshotForFeed(tx);
    const payload = { computedAt, etag, windows };
    _state.tt = { at: now, payload };
    return payload;
  } finally {
    await tx.commit();
  }
}

// Module-level 60s cache for topicClusterVolatile payload.
const TCV_CACHE_MS = 60_000;

async function _getTopicClusterVolatilePayload() {
  const now = Date.now();
  if (_state.tcv.payload && (now - _state.tcv.at) < TCV_CACHE_MS) return _state.tcv.payload;
  const computedAt = new Date().toISOString();
  let clusters = [];
  try {
    const db = await cds.connect.to('db');
    const stable = await buildTopicClustersPayload(db);          // same clusters the band shows
    for (const c of stable.clusters || []) {
      const raw = await resolveClusterContent(db, c.communityFingerprint, { tiers: ['volatile'], nowMs: now });
      const items = rankAndCap(raw, { perType: PER_TYPE_CAPS, total: TOTAL_ITEMS_PER_CARD })
        .map(({ rank, ...wire }) => wire);
      if (items.length) clusters.push({ communityFingerprint: c.communityFingerprint, items });
    }
  } catch (err) {
    cds.log('homepage').warn('topicClusterVolatile build failed; serving empty', err);
    clusters = [];
  }
  const etag = '"' + createHash('sha1').update(JSON.stringify(clusters)).digest('hex') + '"';
  const payload = { computedAt, etag, clusters };
  _state.tcv = { at: now, payload };
  return payload;
}

// (#639, #703) SAP Community RSS — blog posts feed. The Khoros endpoint
// migrated from the legacy `/t5/s/<id>/rss/...` path to the new
// `/khhcw49343/rss/Community?interaction.style=<style>` path (verified
// 2026-06-28). The previous URL returned 404 from both workstation and
// CF egress, which was indistinguishable from a working-but-empty feed
// because the RSS fetcher swallows errors and returns []. Other styles
// available from this endpoint: qanda, forum, occasion, tkb.
const COMMUNITY_BLOGS_RSS_URL = 'https://community.sap.com/khhcw49343/rss/Community?interaction.style=blog';
// (#639) SAP News RSS
const SAP_NEWS_RSS_URL = 'https://news.sap.com/feed/';

// (#639) Singleton HomepageConfig UUID (must match admin-service.js seed ID)
const HOMEPAGE_CONFIG_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8ae';

// #1030 — Map a CommunityEvents row to the wire EventCard shape.
function _mapCommunityRow(e) {
  return {
    title:     e.title || '',
    startsAt:  e.startDate || null,
    endsAt:    e.endDate || null,
    location:  e.location || '',
    url:       e.url || null,
    format:    e.eventType || '',        // legacy shape compat
    register:  null,                     // legacy shape compat
    eventType: e.eventType || null,
    region:    e.region || 'UNKNOWN',
    isVirtual: e.virtualOrInPerson === 'virtual',
  };
}

// #1030 (2026-07-08) — Manual Events entity rows, ALWAYS included on the
// auto-pull path regardless of region filter. Curated by admins in the
// `/admin-ui/#events` LR (Devtoberfest, TechEd, etc.).
async function _manualEventsAlways(db) {
  try {
    const { Events } = cds.entities('com.sap.developers.ims');
    const nowIso = new Date().toISOString();
    const raw = await db.run(
      SELECT.from(Events)
        .columns('name', 'startDate', 'timeZone', 'eventType', 'location', 'eventUrl', 'attendanceMode')
        .where`startDate >= ${nowIso}`
        .orderBy('startDate asc')
        .limit(6)
    );
    return (raw ?? []).map(e => ({
      title:     e.name       || '',
      startsAt:  e.startDate  || null,
      endsAt:    null,
      location:  e.location   || e.timeZone || '',   // #2370 — dedicated field, timeZone fallback
      url:       e.eventUrl   || null,                // #2370 — tile clickthrough
      format:    e.eventType  || '',
      register:  null,
      eventType: e.eventType  || null,
      region:    'UNKNOWN',
      isVirtual: e.attendanceMode === 'VIRTUAL',      // #2370 — HYBRID/IN_PERSON => false
    }));
  } catch (err) {
    log.warn('[events] manual Events query failed:', err.message);
    return [];
  }
}

// #1030 (2026-07-08) — Region-filtered CodeJams from CommunityEvents.
// This is the ONLY event type that honors the region/includeVirtual filter.
async function _codejamsForRegion(db, region, includeVirtual) {
  try {
    const { CommunityEvents } = cds.entities('com.sap.developers.ims.external');
    const nowIso = new Date().toISOString().slice(0, 10);   // YYYY-MM-DD

    let q = SELECT.from(CommunityEvents)
      .columns('title', 'startDate', 'endDate', 'location', 'url',
               'eventType', 'region', 'virtualOrInPerson')
      .where`eventType = ${'codejam'}`
      .and`startDate >= ${nowIso}`;

    if (region === 'VIRTUAL') {
      q = q.and`virtualOrInPerson = ${'virtual'}`;
    } else if (region !== 'ALL') {
      if (includeVirtual) q = q.and`(region = ${region} or virtualOrInPerson = ${'virtual'})`;
      else                q = q.and`region = ${region}`;
    } else if (!includeVirtual) {
      // region=ALL, includeVirtual=false
      q = q.and`virtualOrInPerson <> ${'virtual'}`;
    }

    const rows = await db.run(q.orderBy('startDate asc').limit(6));
    return (rows ?? []).map(_mapCommunityRow);
  } catch (err) {
    log.warn('[events] CommunityEvents codejam query failed:', err.message);
    return [];
  }
}

// #1030 (2026-07-08) — Devtoberfest rows in CommunityEvents.
// Always included, region-agnostic (Devtoberfest is inherently virtual/global).
async function _devtoberfestAlways(db) {
  try {
    const { CommunityEvents } = cds.entities('com.sap.developers.ims.external');
    const nowIso = new Date().toISOString().slice(0, 10);
    const rows = await db.run(
      SELECT.from(CommunityEvents)
        .columns('title', 'startDate', 'endDate', 'location', 'url',
                 'eventType', 'region', 'virtualOrInPerson')
        .where`eventType = ${'devtoberfest'}`
        .and`startDate >= ${nowIso}`
        .orderBy('startDate asc')
        .limit(6)
    );
    return (rows ?? []).map(_mapCommunityRow);
  } catch (err) {
    log.warn('[events] CommunityEvents devtoberfest query failed:', err.message);
    return [];
  }
}

// #2312 (Unit 10) — Upcoming SAP TechEd 2026 sessions from external.TechEdSessions.
// Gated behind the TECHED_HOMEPAGE_ENABLED DB feature flag (default OFF,
// fail-open) so merging this never changes the homepage until an admin flips
// the flag. Always included / region-agnostic (like Devtoberfest). Each card
// links to its session URL, falling back to the /teched/ landing page. Returns
// [] when the flag is off, no upcoming sessions exist, or the query fails.
//
// #2417 — Individual TechEd sessions are always surfaced as VIRTUAL on the band,
// regardless of the session's physical venue (BERLIN/VIRTUAL). The band card is
// a catalog link into the TechEd session catalog, not attendance guidance: a
// Berlin session is still watchable online, and treating it as in-person made
// it land in the EMEA (in-person) region section, which is wrong. Mapping every
// session to region 'VIRTUAL' / isVirtual:true keeps them out of the physical
// region lanes and shows them only under the "Virtual only" (or "All") filter.
async function _techedAlways(db) {
  if (!isFlagEnabled('TECHED_HOMEPAGE_ENABLED')) return [];
  try {
    const { TechEdSessions } = cds.entities('com.sap.developers.ims.external');
    const nowIso = new Date().toISOString();   // scheduledStart is a Timestamp
    const rows = await db.run(
      SELECT.from(TechEdSessions)
        .columns('title', 'scheduledStart', 'scheduledEnd', 'venue', 'room', 'url')
        .where`scheduledStart >= ${nowIso}`
        .orderBy('scheduledStart asc')
        .limit(3)
    );
    return (rows ?? []).map(s => {
      return {
        title:     s.title || 'SAP TechEd 2026',
        startsAt:  s.scheduledStart || null,
        endsAt:    s.scheduledEnd   || null,
        location:  'Virtual',
        url:       s.url || '/teched/',
        format:    'teched',
        register:  null,
        eventType: 'teched',
        // #2417 — always VIRTUAL / region-agnostic (see fn header).
        region:    'VIRTUAL',
        isVirtual: true,
      };
    });
  } catch (err) {
    log.warn('[events] TechEdSessions query failed:', err.message);
    return [];
  }
}

// #1030 (2026-07-08) — Auto-pull path: merge always-on rows (manual Events +
// Devtoberfest + TechEd) with region-filtered CodeJams. Sort by start date, cap at 6.
//
// Semantics (revised after 2026-07-08 field bug: AMERICAS-TZ users saw an
// empty band because DEV had 0 AMERICAS codejams):
//   - Manual Events → always included (admin-curated, region-agnostic)
//   - Devtoberfest  → always included (inherently virtual/global)
//   - TechEd        → always included when TECHED_HOMEPAGE_ENABLED is on (#2312, region-agnostic)
//   - CodeJams      → region filter applies (spec §6.2)
async function _communityEventsForBand(region, includeVirtual) {
  const db = await cds.connect.to('db');
  const [manual, devtoberfest, teched, codejams] = await Promise.all([
    _manualEventsAlways(db),
    _devtoberfestAlways(db),
    _techedAlways(db),
    _codejamsForRegion(db, region, includeVirtual),
  ]);
  const merged = [...manual, ...devtoberfest, ...teched, ...codejams];
  // Sort by startsAt ascending; nulls sink to the end.
  merged.sort((a, b) => {
    const ta = a.startsAt ? new Date(a.startsAt).getTime() : Number.POSITIVE_INFINITY;
    const tb = b.startsAt ? new Date(b.startsAt).getTime() : Number.POSITIVE_INFINITY;
    return ta - tb;
  });
  return merged.slice(0, 6);
}

// #1030 — Fallback to the manual Events entity (rollback path when
// HomepageConfig.eventsBandAutoPullEnabled=false). Pre-#1030 shape.
async function _legacyEventsFromEventsEntity() {
  try {
    const db = await cds.connect.to('db');
    const { Events } = cds.entities('com.sap.developers.ims');
    const nowIso = new Date().toISOString();
    const raw = await db.run(
      SELECT.from(Events)
        .columns('name', 'startDate', 'timeZone', 'eventType', 'location', 'eventUrl', 'attendanceMode')
        .where`startDate >= ${nowIso}`
        .orderBy('startDate asc')
        .limit(4)
    );
    return (raw ?? []).map(e => ({
      title:     e.name       || '',
      startsAt:  e.startDate  || null,
      endsAt:    null,
      location:  e.location   || e.timeZone || '',   // #2370 — dedicated field, timeZone fallback
      url:       e.eventUrl   || null,                // #2370 — tile clickthrough
      format:    e.eventType  || '',
      register:  null,
      eventType: e.eventType  || null,
      region:    'UNKNOWN',
      isVirtual: e.attendanceMode === 'VIRTUAL',      // #2370 — HYBRID/IN_PERSON => false
    }));
  } catch (err) {
    log.warn('[events] legacy Events query failed:', err.message);
    return [];
  }
}

export default class HomepageService extends cds.ApplicationService {

  async init() {
    await super.init();

    // (#639, #1030) events() — CommunityEvents-backed with region + includeVirtual
    // filters, per-key 60s cache, ETag. Falls back to legacy Events entity when
    // HomepageConfig.eventsBandAutoPullEnabled=false (rollback path).
    this.on('events', async (req) => {
      // Parse + validate query params. Invalid region coerces to 'ALL'
      // (spec §6.2 — endpoint must never 400 on typo).
      const rawRegion = String(req.data?.region ?? 'ALL').toUpperCase();
      const region = VALID_REGIONS.has(rawRegion) ? rawRegion : 'ALL';
      if (region !== rawRegion) {
        metrics.counter('homepage.events.requests[region=invalid]');
      }
      // includeVirtual defaults to true; only false when explicitly === false.
      const includeVirtual = req.data?.includeVirtual !== false;

      const cacheKey = `${region}|${includeVirtual ? 1 : 0}`;
      const now = Date.now();
      const hit = _state.events.get(cacheKey);
      if (hit && (now - hit.at) < EVENTS_TTL_MS) {
        metrics.counter('homepage.events.requests.served');
      }

      // Feature-flag check — fallback to legacy Events entity when off.
      let cfg = null;
      try {
        const db = await cds.connect.to('db');
        cfg = await db.run(
          SELECT.one.from('com.sap.developers.ims.HomepageConfig')
            .where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID })
        );
      } catch (err) {
        log.warn('[events] HomepageConfig read failed:', err.message);
      }

      let value;
      if (cfg?.eventsBandAutoPullEnabled === false) {
        // Legacy path — read manual Events entity (pre-#1030 behavior).
        value = await _legacyEventsFromEventsEntity();
      } else {
        // #1030 auto-pull path — CommunityEvents.
        value = await _communityEventsForBand(region, includeVirtual);
      }

      // LRU cap the cache Map (naive: drop oldest by insertion order).
      if (_state.events.size >= EVENTS_CACHE_MAX && !_state.events.has(cacheKey)) {
        const firstKey = _state.events.keys().next().value;
        _state.events.delete(firstKey);
      }
      _state.events.set(cacheKey, { at: now, value });

      if (value.length === 0) {
        metrics.counter('homepage.events.requests.empty');
      } else {
        metrics.counter('homepage.events.requests.served');
      }
      return value;
    });

    // (#1031, extends #639/#1007) videos() — merges three sources into a single
    // {featured, recent, error} payload.
    //
    //   - featured  ← YouTube playlist (developerNewsPlaylistId), unchanged.
    //   - recent    ← [anchors from ext.Videos ORDER BY publishedAt DESC,
    //                   popular from HomepageVideoRotation ORDER BY rank ASC],
    //                 deduped by youtubeVideoId, each tagged kind: 'anchor'|'popular'.
    //   - fallback  ← if the DB path yields zero rows AND fetchSapDevsVideos gave
    //                 us live.recent, wrap those as kind:'anchor' (preserves the
    //                 #1007 pre-rotation behavior — never a 500).
    this.on('videos', async () => {
      let cfg;
      try {
        const db = await cds.connect.to('db');
        cfg = await db.run(
          SELECT.one.from('com.sap.developers.ims.HomepageConfig')
            .where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID })
        );
      } catch (err) {
        log.warn('[videos] HomepageConfig read failed:', err.message);
      }

      if (cfg?.videoBandEnabled === false) {
        return { featured: null, recent: [], error: 'disabled' };
      }

      const anchorCount   = Number.isFinite(cfg?.videoBandAnchorCount)   ? cfg.videoBandAnchorCount   : 3;
      const rotationCount = Number.isFinite(cfg?.videoBandRotationCount) ? cfg.videoBandRotationCount : 3;

      const apiKey = await resolveSecret('YOUTUBE_API_KEY', { logTag: '[homepage-service/videos]' });
      const live = await fetchSapDevsVideos({
        apiKey: apiKey || '',
        playlistId: cfg?.developerNewsPlaylistId || '',
        channelHandle: '@sapdevs',
      });

      // Anchors from ext.Videos.
      let anchors = [];
      try {
        const db = await cds.connect.to('db');
        const { Videos } = cds.entities('com.sap.developers.ims.external');
        anchors = await db.run(
          SELECT.from(Videos)
            .columns('youtubeVideoId', 'title', 'thumbnailUrl', 'publishedAt')
            .where({ excludeFromHomepage: false })
            .orderBy({ publishedAt: 'desc' })
            .limit(anchorCount)
        );
      } catch (err) {
        metrics.counter('homepage.videos.anchors[result=error]');
        log.warn('[videos] anchors SELECT failed:', err.message);
      }

      // Rotation from HomepageVideoRotation (skip when rotationCount = 0).
      let rotation = [];
      if (rotationCount > 0) {
        try {
          const db = await cds.connect.to('db');
          rotation = await db.run(
            SELECT.from('com.sap.developers.ims.HomepageVideoRotation as r')
              .join('com.sap.developers.ims.external.Videos as v').on('r.video_ID = v.ID')
              .columns(
                'v.youtubeVideoId as youtubeVideoId',
                'v.title as title',
                'v.thumbnailUrl as thumbnailUrl',
                'v.publishedAt as publishedAt',
                'r.rank as rank',
              )
              .where({ 'v.excludeFromHomepage': false })
              .orderBy({ 'r.rank': 'asc' })
              .limit(rotationCount)
          );
        } catch (err) {
          metrics.counter('homepage.videos.rotation.read[result=error]');
          log.warn('[videos] rotation SELECT failed:', err.message);
        }
      }

      const toItem = (r, kind) => ({
        videoId:     r.youtubeVideoId,
        title:       r.title,
        thumbnail:   r.thumbnailUrl,
        publishedAt: r.publishedAt,
        kind,
      });

      const anchorIds = new Set(anchors.map(a => a.youtubeVideoId));
      const rotationDeduped = rotation.filter(r => !anchorIds.has(r.youtubeVideoId));
      let recent = [
        ...anchors.map(a => toItem(a, 'anchor')),
        ...rotationDeduped.map(r => toItem(r, 'popular')),
      ];

      // #1007 fallback — never a 500 when the DB path is dry.
      if (recent.length === 0 && (live.recent?.length ?? 0) > 0) {
        metrics.counter('homepage.videos.fallback[result=hit]');
        recent = live.recent.map(r => ({ ...r, kind: 'anchor' }));
      } else if (recent.length === 0) {
        metrics.counter('homepage.videos.fallback[result=empty]');
      }

      const featured = live.featured ?? recent[0] ?? null;
      return { featured, recent, error: live.error ?? null };
    });

    // (#639, #1033) communityBlogs() — reads CommunityBlogPosts from the DB.
    // No longer hits SAP Community RSS at request time (the fetcher cron does
    // that every 30 min and stores results). Selection:
    //   Query A: pinned OR adminOverride=ALLOW OR (override null AND aiVerdict=DEVELOPER_RELEVANT)
    //   Query B (only when A returns <3, the ≥3 floor pad): newest raw
    //            candidates minus BLOCK'd rows, minus A's URLs.
    // 60 s in-process cache; invalidated on admin edit via resetCommunityBlogsCache().
    this.on('communityBlogs', async () => {
      const now = Date.now();
      if (_state.communityBlogs.value && (now - _state.communityBlogs.at) < COMMUNITY_BLOGS_TTL_MS) {
        return _state.communityBlogs.value;
      }

      let value = [];
      try {
        const db = await cds.connect.to('db');
        const { CommunityBlogPosts } = cds.entities('com.sap.developers.ims');

        // Query A — approved pool. Three OR branches, each of which uses a
        // structured predicate. To keep CDS QL happy across SQLite + HANA we
        // run them as three separate SELECTs and merge in Node.
        const [pinnedRows, allowRows, aiRows] = await Promise.all([
          db.run(SELECT.from(CommunityBlogPosts)
            .columns('title', 'sourceUrl as url', 'publishedAt', 'author', 'linkStatus')
            .where({ pinned: true })),
          db.run(SELECT.from(CommunityBlogPosts)
            .columns('title', 'sourceUrl as url', 'publishedAt', 'author', 'linkStatus')
            .where({ adminOverride: 'ALLOW', pinned: false })),
          db.run(SELECT.from(CommunityBlogPosts)
            .columns('title', 'sourceUrl as url', 'publishedAt', 'author', 'linkStatus')
            .where({ aiVerdict: 'DEVELOPER_RELEVANT', adminOverride: null, pinned: false })),
        ]);
        const approved = [...pinnedRows, ...allowRows, ...aiRows]
          .filter(r => r.linkStatus !== 'BROKEN');
        // De-dup by url (in case a pinned row also has ALLOW — belt).
        const seen = new Set();
        const approvedUnique = [];
        // pinned rows sort first; then admin ALLOW; then AI. Within each group,
        // publishedAt desc.
        const byPubDesc = (a, b) =>
          new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0);
        for (const bucket of [
          pinnedRows.filter(r => r.linkStatus !== 'BROKEN').sort(byPubDesc),
          allowRows.filter(r => r.linkStatus !== 'BROKEN').sort(byPubDesc),
          aiRows.filter(r => r.linkStatus !== 'BROKEN').sort(byPubDesc),
        ]) {
          for (const r of bucket) {
            if (!seen.has(r.url)) { seen.add(r.url); approvedUnique.push(r); }
            if (approvedUnique.length >= 3) break;
          }
          if (approvedUnique.length >= 3) break;
        }
        value = approvedUnique.slice(0, 3);

        // Query B — pad from raw candidates when approved pool <3.
        // BLOCK still wins even in degraded mode.
        if (value.length < 3) {
          const need = 3 - value.length;
          const padRows = await db.run(SELECT.from(CommunityBlogPosts)
            .columns('title', 'sourceUrl as url', 'publishedAt', 'author', 'linkStatus', 'adminOverride')
            .orderBy({ publishedAt: 'desc' })
            .limit(50) // cap the scan; 50 is plenty for a 3-row pad
          );
          for (const r of padRows) {
            if (r.adminOverride === 'BLOCK') continue;
            if (r.linkStatus === 'BROKEN') continue;
            if (seen.has(r.url)) continue;
            seen.add(r.url);
            value.push({ title: r.title, url: r.url, publishedAt: r.publishedAt, author: r.author });
            if (value.length >= 3) break;
          }
          if (value.length < 3) {
            metrics.counter('homepage.community_blogs[result=degraded_empty]');
          } else {
            metrics.counter('homepage.community_blogs[result=degraded]');
          }
        } else {
          metrics.counter('homepage.community_blogs[result=served]');
        }

        // Strip the internal linkStatus/adminOverride fields before returning.
        // Defensive URL scheme check — protects visitors from any pre-fix
        // rows already in the DB whose sourceUrl might have a javascript:
        // or data: scheme. Belt to the fetcher's write-time check.
        value = value
          .filter(({ url }) => {
            if (!url || typeof url !== 'string') return false;
            try {
              const p = new URL(url).protocol;
              return p === 'https:' || p === 'http:';
            } catch { return false; }
          })
          .map(({ title, url, publishedAt, author }) => ({
            title, url, publishedAt, author,
          }));
      } catch (err) {
        log.warn('[communityBlogs] DB read failed:', err.message);
        metrics.counter('homepage.community_blogs[result=error]');
        // Return the previous cached value if any, else empty array. Never 500.
        return _state.communityBlogs.value ?? [];
      }

      _state.communityBlogs = { at: now, value };
      return value;
    });

    // (#1034) news() — filtered from NewsItems + admin override, 60s cache.
    // Two-layer kill switch: env HOMEPAGE_NEWS_RELEVANCE_ENABLED=false or
    // HomepageConfig.newsRelevanceEnabled !== true → legacy RSS pass-through.
    this.on('news', async () => {
      const now = Date.now();
      const enabled = await _isNewsRelevanceEnabled();
      if (!enabled) {
        return fetchRssItems(SAP_NEWS_RSS_URL, { limit: 2 });
      }
      if (_state.news.value !== null && (now - _state.news.at) < NEWS_CACHE_MS) {
        return _state.news.value;
      }
      try {
        const db = await cds.connect.to('db');
        const { NewsItems } = cds.entities('com.sap.developers.ims.external');
        const cutoff = new Date(now - NEWS_WINDOW_MS).toISOString();
        const rows = await db.run(
          SELECT.from(NewsItems)
            .columns('title', 'link', 'publishedAt', 'description', 'aiVerdict', 'adminVerdict')
            .where({ publishedAt: { '>=': cutoff }, language: 'en' })
            .orderBy('publishedAt desc')
            .limit(20),
        );
        const filtered = (rows || []).filter(r => {
          if (r.adminVerdict === 'approve') return true;
          if (r.adminVerdict === 'reject') return false;
          return r.aiVerdict === 'relevant';
        }).slice(0, 2).map(({ title, link, publishedAt, description }) =>
          ({ title, link, publishedAt, description }));
        _state.news = { at: now, value: filtered };
        return filtered;
      } catch (e) {
        log.warn(`news() DB read failed, returning empty: ${e.message}`);
        return [];
      }
    });

    // (#639) shelves(verb) — HomepageShelves filtered by verb (optional), 5-min cache.
    this.on('shelves', async (req) => {
      const verb = req.data?.verb || '';
      const cacheKey = verb;
      const now = Date.now();

      const cached = _state.shelves.get(cacheKey);
      if (cached && (now - cached.at) < SHELVES_TTL_MS) {
        return cached.value;
      }

      let rows = [];
      try {
        const db = await cds.connect.to('db');
        // Build the filter once. Chaining .where() twice would emit
        // `isActive=true AND isActive=true AND verb=...` — functionally correct, wasteful.
        const filter = verb ? { isActive: true, verb } : { isActive: true };
        const query = SELECT
          .from('com.sap.developers.ims.HomepageShelves')
          .columns('ID', 'verb', 'shelf', 'sortOrder', 'title', 'url', 'description', 'badge', 'isExternal')
          .where(filter)
          .orderBy('verb', 'shelf', 'sortOrder');

        rows = (await db.run(query)) || [];
      } catch (err) {
        log.warn('[shelves] DB query failed:', err.message);
      }

      _state.shelves.set(cacheKey, { at: now, value: rows });
      return rows;
    });

    // (#639) redirectsActive() — approuter polls hourly to refresh its in-memory redirect map.
    // Returns only isActive=true rows from LegacyRedirects; no cache (polling cadence is low).
    this.on('redirectsActive', async () => {
      const db = await cds.connect.to('db');
      return db.run(SELECT.from('com.sap.developers.ims.LegacyRedirects')
        .where({ isActive: true })
        .columns('ID', 'fromPath', 'toPath', 'statusCode', 'isPattern'));
    });

    // (#639) recordRedirectHits(hits) — approuter batches hit counters and flushes every 60s.
    // Increments hitCount for each valid { id, count } entry. Returns the number of rows updated.
    // Per CLAUDE.md "Never write raw SQL — use cds.ql or CQL"; read-then-update pattern used.
    const MAX_REDIRECT_HITS_BATCH = 500;
    const MAX_REDIRECT_HIT_INCREMENT = 10_000;
    const MAX_HANA_INT32 = 2_147_483_647;
    this.on('recordRedirectHits', async (req) => {
      if (process.env.REQUIRE_REDIRECT_HITS_AUTH === 'true') {
        const expected = (process.env.REDIRECT_HITS_TOKEN || '').trim()
          || await resolveSecret('CONTENT_API_KEY', { logTag: '[redirect-hits]' });
        if (!expected) {
          return req.reject(503, 'Redirect hits authentication not configured');
        }
        const headers = req.headers || req.req?.headers || {};
        const authHeader = typeof headers.authorization === 'string' ? headers.authorization : '';
        const provided = typeof headers['x-redirect-hits-token'] === 'string'
          ? headers['x-redirect-hits-token']
          : (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '');
        if (!provided) {
          return req.reject(401, 'Missing redirect hits token');
        }
        const expectedBuf = Buffer.from(expected);
        const providedBuf = Buffer.from(provided);
        if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
          return req.reject(403, 'Forbidden');
        }
      }

      const hits = Array.isArray(req.data?.hits) ? req.data.hits : [];
      if (hits.length > MAX_REDIRECT_HITS_BATCH) {
        return req.reject(400, `Too many redirect hit entries (max ${MAX_REDIRECT_HITS_BATCH})`);
      }
      if (hits.length === 0) return 0;

      const byId = new Map();
      for (const entry of hits) {
        const id = entry?.id;
        const count = entry?.count;
        if (typeof id !== 'string' || !id.trim()) continue;
        if (!Number.isSafeInteger(count) || count < 1) continue;
        const clamped = Math.min(count, MAX_REDIRECT_HIT_INCREMENT);
        byId.set(id, Math.min((byId.get(id) || 0) + clamped, MAX_REDIRECT_HIT_INCREMENT));
      }
      if (byId.size === 0) return 0;

      const db = await cds.connect.to('db');
      let updated = 0;
      for (const [id, count] of byId) {
        const row = await db.run(SELECT.one`hitCount`.from('com.sap.developers.ims.LegacyRedirects').where({ ID: id }));
        if (!row) continue;
        const currentHits = Number.isSafeInteger(row.hitCount) && row.hitCount > 0 ? row.hitCount : 0;
        const nextHits = Math.min(currentHits + count, MAX_HANA_INT32);
        await db.run(UPDATE('com.sap.developers.ims.LegacyRedirects')
          .set({ hitCount: nextHits })
          .where({ ID: id }));
        updated++;
      }
      return updated;
    });

    // (#763) personalized() — authenticated envelope. @(requires:'authenticated-user')
    // declared in CDS overrides the service-level @requires:'any'.
    // Returns 204 when kill switch off, 200+envelope when on, 304 on ETag match.
    this.on('personalized', async (req) => {
      const { HomepageShelves, HomepageForYouCandidates, HomepageConfig,
              UserLearningPreferences, Users, Tutorials } = cds.entities('com.sap.developers.ims');

      const cfg = await SELECT.one.from(HomepageConfig).columns('personalizationEnabled');
      if (!cfg?.personalizationEnabled) {
        metrics.counter('homepage.personalized.requests[result=204-disabled]');
        req.res.status(204).end();
        return req.reject(-1);
      }

      // Resolve the Users.ID (UUID FK) from the XSUAA sapId claim — mirrors
      // the pattern in developer-service.js:744-754 (LearningPreferences READ).
      // req.user.id is the XSUAA subject string, NOT the Users.ID UUID column.
      const sapId = resolveUserSapId(req.user);
      const dbUser = sapId ? await SELECT.one.from(Users).columns('ID').where({ sapId }) : null;
      // No Users row → envelope is still built with all-null profile (valid).

      const [prefsRow, shelves, forYou, featuredRows] = await Promise.all([
        dbUser?.ID
          ? SELECT.one.from(UserLearningPreferences).where({ user_ID: dbUser.ID })
              .columns('deployment', 'role', 'preferredEventRegion')
          : Promise.resolve(null),
        SELECT.from(HomepageShelves).where({ isActive: true })
          .columns('ID', 'verb', 'shelf', 'sortOrder', 'title',
                   'personaTags', 'personaWeight', 'personaHidden'),
        SELECT.from(HomepageForYouCandidates).where({ active: true })
          .columns('ID', 'kind', 'targetSlug', 'title', 'description', 'imageUrl',
                   'personaTags', 'personaWeight', 'personaHidden', 'sortOrder'),
        // (#763 Task 12) Static top-8 featured tutorials ordered by featuredOrder.
        // Tutorials.featuredOrder is the admin-curated rank (NULL = not featured).
        // status filter mirrors srv/handlers/recommendations.js — hides soft-deleted
        // (INACTIVE / DELETED) tutorials that must not leak onto public surfaces.
        SELECT.from(Tutorials)
          .where`featuredOrder is not null and (status = 'ACTIVE' or status is null) and (visibility = 'LISTED' or visibility is null)`
          .columns('slug', 'featuredOrder')
          .orderBy('featuredOrder')
          .limit(8),
      ]);

      const profile = {
        role:       prefsRow?.role       ?? null,
        deployment: prefsRow?.deployment ?? null,
      };

      // (#763 Task 12) Compose teaserSlugs: static featured top-8 + for-you tutorials,
      // deduped and capped at 12.
      const staticSlugs = featuredRows.map((r) => r.slug);
      const featuredForYouSlugs = forYou
        .filter((f) => f.kind === 'tutorial')
        .map((f) => f.targetSlug);
      const teaserSlugs = [...new Set([...staticSlugs, ...featuredForYouSlugs])].slice(0, 12);

      const envelope = buildEnvelope({
        profile, shelves, forYouCandidates: forYou, teaserSlugs,
        preferredEventRegion: prefsRow?.preferredEventRegion ?? null,    // #1030
      });
      envelope.hash = hashEnvelope(envelope);

      const inm = req.req?.headers?.['if-none-match'];
      if (inm && inm.replace(/"/g, '') === envelope.hash) {
        req.res.setHeader('Cache-Control', 'private, no-store');
        req.res.setHeader('X-Personalization', '1');
        req.res.setHeader('ETag', `"${envelope.hash}"`);
        metrics.counter('homepage.personalized.requests[result=304]');
        req.res.status(304).end();
        return req.reject(-1);
      }

      req.res.setHeader('Cache-Control', 'private, no-store');
      req.res.setHeader('X-Personalization', '1');
      req.res.setHeader('ETag', `"${envelope.hash}"`);
      metrics.counter('homepage.personalized.requests[result=200]');
      return envelope;
    });

    // (#763 Task 12) tutorialCards() — fetch card HTML for slugs not in the Row-5 DOM.
    // Public endpoint (inherits service @requires:'any'). Capped at 20 slugs.
    // Returns nav-card HTML matching browse/_partials/card-tutorial.html shape.
    this.on('tutorialCards', async (req) => {
      const raw = req.data?.slugs || [];
      const slugs = raw.filter(Boolean).map(String).slice(0, 20);
      if (slugs.length === 0) return [];

      const { Tutorials } = cds.entities('com.sap.developers.ims');
      // status filter matches srv/handlers/recommendations.js — hides
      // INACTIVE/DELETED tutorials from the public /homepage/tutorialCards path.
      const rows = await SELECT.from(Tutorials)
        .where({ slug: { in: slugs } })
        .and(`(status = 'ACTIVE' or status is null) and (visibility = 'LISTED' or visibility is null)`)
        .columns('slug', 'title', 'description', 'primaryTag', 'experienceTag', 'averageTimeToComplete');

      // HTML-escape helper — guards against XSS if a title/tag ever contains markup.
      const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
      const safe = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ESC[c]);

      return rows.map((r) => {
        const level = r.experienceTag ?? '';
        const levelLabel = level ? level[0].toUpperCase() + level.slice(1) : '';
        const mins = r.averageTimeToComplete ?? 0;
        const timeLabel = mins < 60
          ? `${mins} min.`
          : `${Math.floor(mins / 60)} hr.${mins % 60 > 0 ? ` ${mins % 60} min.` : ''}`;
        return {
          slug: r.slug,
          html:
            `<div data-slug="${safe(r.slug)}">` +
            `<a href="/tutorials/${safe(r.slug)}/" class="nav-card" data-vt-card="navigator">` +
            `<div class="nav-card__type nav-card__type--tutorial">TUTORIAL</div>` +
            `<h3 class="nav-card__title">${safe(r.title)}</h3>` +
            `<p class="nav-card__desc">${safe(r.description)}</p>` +
            `<div class="nav-card__meta">` +
            `<span class="nav-card__meta-item">${safe(levelLabel)}</span>` +
            `<span class="nav-card__meta-sep">&middot;</span>` +
            `<span class="nav-card__meta-item">${safe(timeLabel)}</span>` +
            `</div>` +
            `<div class="nav-card__tag">${safe(r.primaryTag)}</div>` +
            `</a>` +
            `</div>`,
        };
      });
    });

    // (#1032) featuredTopics() — unbound function with ETag + 304 support.
    // Public (inherits service @requires:'any'). 60s in-process cache via _state.ft.
    this.on('featuredTopics', async (req) => {
      const payload = await _getFeaturedTopicsPayload();
      const inm = req.req?.headers?.['if-none-match'];
      if (inm && inm === payload.etag) {
        if (req.res) {
          req.res.setHeader('ETag', payload.etag);
          req.res.setHeader('Cache-Control', 'public, max-age=60');
          req.res.status(304).end();
          return req.reject(-1);
        }
      }
      if (req.res) {
        req.res.setHeader('ETag', payload.etag);
        req.res.setHeader('Cache-Control', 'public, max-age=60');
      }
      return payload;
    });

    // (#1782) topTutorials() — unbound function with ETag + 304 support.
    // Public (inherits service @requires:'any'). 60s in-process cache via _state.tt.
    this.on('topTutorials', async (req) => {
      const payload = await _getTopTutorialsPayload();
      const inm = req.req?.headers?.['if-none-match'];
      if (inm && inm === payload.etag && req.res) {
        req.res.setHeader('ETag', payload.etag);
        req.res.setHeader('Cache-Control', 'public, max-age=60');
        req.res.status(304).end();
        return req.reject(-1);
      }
      if (req.res) {
        req.res.setHeader('ETag', payload.etag);
        req.res.setHeader('Cache-Control', 'public, max-age=60');
      }
      return payload;
    });

    // topicClusterVolatile() — volatile tier (blogs/videos/events) per fingerprint.
    // Public (inherits service @requires:'any'). 60s in-process cache via _state.tcv.
    this.on('topicClusterVolatile', async (req) => {
      const payload = await _getTopicClusterVolatilePayload();
      const inm = req.req?.headers?.['if-none-match'];
      if (inm && inm === payload.etag && req.res) {
        req.res.setHeader('ETag', payload.etag);
        req.res.setHeader('Cache-Control', 'public, max-age=60');
        req.res.status(304).end();
        return req.reject(-1);
      }
      if (req.res) {
        req.res.setHeader('ETag', payload.etag);
        req.res.setHeader('Cache-Control', 'public, max-age=60');
      }
      return payload;
    });

    // (#763 Task 19) beaconApplied — client fires once per surface per session
    // after personalization has been applied to the page.  Aggregate signal
    // only — no PII stored.  surface is validated against a fixed allowlist.
    const BEACON_SURFACES = new Set([
      'verb-order', 'for-you', 'teaser', 'shelf', 'video-filter', 'rss-filter',
    ]);
    this.on('beaconApplied', (req) => {
      const { surface } = req.data ?? {};
      if (!surface || !BEACON_SURFACES.has(surface)) {
        // Unknown surface — ignore silently (don't leak the allowlist).
        return {};
      }
      metrics.counter('homepage.personalized.applied');
      return {};
    });

    // (#912) get_recent_news — MCP curated tool.
    // Calls fetchRssItems directly with the caller-supplied limit so MCP
    // callers can request more than the 2-item homepage cap. The existing
    // news() handler is hardcoded to limit:2; proxying through it would
    // silently truncate any request for more items.
    this.on('get_recent_news', async (req) => {
      const limit = Math.min(Math.max(req.data?.limit ?? 10, 1), 50);
      return fetchRssItems(SAP_NEWS_RSS_URL, { limit });
    });

    // Tier 2 MCP tool — get_news_detail: server-fetch the full article body
    // for one news item by URL (@requires:'any' in homepage-service-mcp.cds).
    // SSRF-guarded to SAP news hosts; 1h read-through cache.
    this.on('get_news_detail', handleGetNewsDetail);

    // (#912) get_recent_videos — MCP curated tool.
    // Reads ext.Videos directly (skip live YouTube fetch — it caps at 3 and
    // needs an API key that is not required here). The corpus is refreshed
    // twice-weekly by srv/jobs/fetch-videos-job.js.  Returns [] on any DB
    // failure so callers never see a 500.
    this.on('get_recent_videos', async (req) => {
      const limit = Math.min(Math.max(req.data?.limit ?? 10, 1), 50);
      try {
        const db = await cds.connect.to('db');
        const { Videos } = cds.entities('com.sap.developers.ims.external');
        const rows = await db.run(
          SELECT.from(Videos)
            .columns('youtubeVideoId', 'title', 'thumbnailUrl', 'publishedAt')
            .orderBy({ publishedAt: 'desc' })
            .limit(limit)
        );
        return (rows || []).map((r) => ({
          videoId:     r.youtubeVideoId ?? '',
          title:       r.title ?? '',
          thumbnail:   r.thumbnailUrl ?? '',
          publishedAt: r.publishedAt ?? null,
        }));
      } catch (err) {
        log.warn('[get_recent_videos] DB query failed:', err.message);
        return [];
      }
    });

    // (#1105 Task 13) Recommendation MCP tools — authenticated, persona-weighted.
    this.on('get_my_recommended_tutorials', mcpHp.handleGetMyRecommendedTutorials);
    this.on('get_my_recommended_missions',  mcpHp.handleGetMyRecommendedMissions);
  }
}
