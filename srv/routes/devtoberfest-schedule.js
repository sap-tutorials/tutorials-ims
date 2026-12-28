// Public + authed read endpoints for the dynamic Devtoberfest schedule pages.
//   GET /api/devtoberfest/schedule?edition=<id>   (anonymous) -> feed
//   GET /api/devtoberfest/my-completions?edition=<id> (authed) -> completions+points
//   GET /api/devtoberfest/transcript?video=<id>   (anonymous) -> cached segments
// Reads the cross-container planner facades (external.devtoberfest.*). Fails
// soft (503 / empty) when the facades are unavailable (e.g. unit SQLite).
import cds from '@sap/cds';
import { principalAuthMiddleware } from '../lib/principal-policy.js';
import { assembleFeed, completedActivityPoints, totalPossiblePoints, normalizeSlugSet, filterCompletionsWithinWindow, isVisibleStatus } from '../lib/devtoberfest-feed.js';
import { computeRelatedTechEdByDtfSession } from '../lib/teched-devtoberfest-crosslink.js';
import { buildICS, buildEventICS, addToCalendarLinks } from '../lib/devtoberfest-ical.js';
import { buildRSS } from '../lib/devtoberfest-rss.js';
import { resolveUser } from '../lib/resolve-user.js';
import { resolveUserSapId, resolveUser as resolveDbUserTiered } from '../lib/resolve-db-user.js';
import { getMyCompletedTutorialsForPoints } from '../lib/user-progress.js';
import { sumCatGameBonus, MAX_POINTS as CAT_GAME_MAX_POINTS } from '../lib/cat-game-award.js';
import { fetchTranscript } from '../lib/devtoberfest-transcript.js';
import { gzipSync, gunzipSync } from 'node:zlib';
import { isJoinedCurrentEvent } from '../lib/devtoberfest-registration.js';
import { extractYouTubeVideoId } from '../lib/devtoberfest-schedule-check.js';
import { createIpRateLimiter } from '../lib/ip-rate-limit.js';

const LOG = cds.log('devtoberfest');

async function resolveEditionId(ext, requested) {
  if (requested) return requested;
  try {
    const cur = await SELECT.one.from(ext.Edition).columns('ID').where({ ISCURRENT: true });
    return cur?.ID || null;
  } catch { return null; }
}

// Loads the assembled feed for the resolved edition (query ?edition, else the
// current one). Returns { ok: true, editionId, feed } on success, or
// { ok: false, status, error } to be relayed verbatim. Shared by the JSON
// schedule route and the iCal/RSS feed routes so they present identical data.
async function loadAssembledFeed(req) {
  await cds.connect.to('db');
  let ext;
  try {
    ext = cds.entities('external.devtoberfest');
  } catch { ext = null; }
  if (!ext?.Session || !ext?.Activity) {
    return { ok: false, status: 503, error: 'EVENT_NOT_CONFIGURED' };
  }

  const editionId = await resolveEditionId(ext, req.query.edition);
  if (!editionId) return { ok: false, status: 503, error: 'EVENT_NOT_CONFIGURED' };

  let tracks = [];
  let editions = [];
  let sessions = [];
  let activities = [];
  let sessionSpeakers = [];
  let speakers = [];
  try {
    editions = await SELECT.from(ext.Edition);
    tracks = await SELECT.from(ext.Track).where({ EDITION_ID: editionId });
    const trackIds = tracks.map((t) => t.ID);
    sessions = trackIds.length
      ? await SELECT.from(ext.Session)
          .columns('ID', 'SESSIONCODE', 'TRACK_ID', 'TITLE', 'ABSTRACT', 'STATUS', 'SESSIONLENGTH', 'WEEK', 'SCHEDULEDSTART', 'SCHEDULEDTIMEZONE', 'BROADCASTINGPREFERENCE', 'YOUTUBEURL', 'COMMUNITYEVENTURL', 'SURVEYURL', 'ACTIVITY_ID')
          .where({ TRACK_ID: { in: trackIds } })
      : [];
    activities = trackIds.length
      ? await SELECT.from(ext.Activity)
          .columns('ID', 'TITLE', 'TRACK_ID', 'STATUS', 'WEEK', 'POINTS', 'TASKSLUG', 'TASKTITLE', 'TASKTYPE', 'TASK_ID')
          .where({ TRACK_ID: { in: trackIds } })
      : [];
    const sessionIds = sessions.map((s) => s.ID);
    if (sessionIds.length && ext.Sessionspeaker && ext.Speaker) {
      sessionSpeakers = await SELECT.from(ext.Sessionspeaker)
        .columns('SESSION_ID', 'SPEAKER_ID', 'SPEAKERORDER')
        .where({ SESSION_ID: { in: sessionIds } });
      const speakerIds = [...new Set(sessionSpeakers.map((l) => l.SPEAKER_ID))];
      speakers = speakerIds.length
        ? await SELECT.from(ext.Speaker).columns('ID', 'FIRSTNAME', 'LASTNAME', 'ROLE', 'COMPANY', 'BIO').where({ ID: { in: speakerIds } })
        : [];
    }
  } catch (err) {
    LOG.warn('schedule facade read failed, returning empty feed:', err.message);
    return { ok: false, status: 503, error: 'EVENT_NOT_CONFIGURED' };
  }

  // Devtoberfest → TechEd related-session cross-links (issue #2312). Flag-gated
  // + fail-open inside computeRelatedTechEdByDtfSession; the outer guard is belt-
  // and-suspenders so a cross-link fault never blanks the schedule feed. Keyed by
  // Devtoberfest session ID — the sessions carry their own KG concepts (#2311).
  let relatedTechEdBySession = new Map();
  try {
    relatedTechEdBySession = await computeRelatedTechEdByDtfSession();
  } catch (err) {
    LOG.warn('teched cross-link failed, feed proceeds without it:', err.message);
    relatedTechEdBySession = new Map();
  }

  const feed = assembleFeed({ sessions, activities, tracks, editions, activeEditionId: editionId, speakers, sessionSpeakers, relatedTechEdBySession });
  return { ok: true, editionId, feed };
}

// Reconstruct the externally-visible base URL (behind the approuter/CDN the
// Host header is the internal app; X-Forwarded-* carry the public origin). Only
// used for the RSS atom:self link, so a miss is cosmetic, not functional.
function publicBaseUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return host ? `${proto}://${host}` : '';
}

async function scheduleHandler(req, res) {
  try {
    const loaded = await loadAssembledFeed(req);
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });
    // Admin-editable schedule feed (sessions/activities/tracks). Must not be
    // cached at the CDN edge, or admin edits stay invisible until the edge's
    // heuristic TTL lapses.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(loaded.feed);
  } catch (err) {
    LOG.error('GET /api/devtoberfest/schedule failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

// Anonymous, non-personalized calendar subscription for the whole schedule.
// Unlike scheduleHandler this is edge-cacheable (public, 5 min) — admin edits
// take up to the TTL to appear in subscribers' calendars, an acceptable trade
// for offloading a feed polled by many calendar clients.
async function icalHandler(req, res) {
  try {
    const loaded = await loadAssembledFeed(req);
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });
    const ics = buildICS(loaded.feed);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="devtoberfest.ics"');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).send(ics);
  } catch (err) {
    LOG.error('GET /api/devtoberfest/feed.ics failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

async function rssHandler(req, res) {
  try {
    const loaded = await loadAssembledFeed(req);
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });
    const rss = buildRSS(loaded.feed, { baseUrl: publicBaseUrl(req) });
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).send(rss);
  } catch (err) {
    LOG.error('GET /api/devtoberfest/feed.xml failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

// Single-session .ics download. The :file param carries a trailing ".ics" that
// we strip to recover the session id. Only visible-status sessions are in the
// assembled feed, so hidden sessions correctly 404 rather than leak.
async function sessionIcalHandler(req, res) {
  try {
    const loaded = await loadAssembledFeed(req);
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });
    const id = String(req.params.file || '').replace(/\.ics$/i, '');
    const session = loaded.feed.sessions.find((s) => s.id === id);
    if (!session) return res.status(404).json({ error: 'SESSION_NOT_FOUND' });

    // ?to=google|outlook → 302 to the provider's "add event" page. Targets are
    // built server-side from the session (addToCalendarLinks), never from client
    // input, so there is no open-redirect surface.
    const to = String(req.query.to || '').toLowerCase();
    if (to === 'google' || to === 'outlook') {
      const target = addToCalendarLinks(session)[to];
      if (!target) return res.status(404).json({ error: 'SESSION_NOT_SCHEDULED' });
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.redirect(302, target);
    }

    const ics = buildEventICS(session);
    if (!ics) return res.status(404).json({ error: 'SESSION_NOT_SCHEDULED' });
    const safe = (session.sessionCode || session.id).replace(/[^A-Za-z0-9_-]/g, '');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="devtoberfest-${safe}.ics"`);
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).send(ics);
  } catch (err) {
    LOG.error('GET /api/devtoberfest/session/:file failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

async function myCompletionsHandler(req, res) {
  try {
    const db = await cds.connect.to('db');
    const user = resolveUser(req, cds);
    const sapId = resolveUserSapId(user);
    // Per-user response — never shared-cacheable at the CDN edge.
    res.setHeader('Cache-Control', 'no-store');
    if (!sapId) return res.status(200).json({ authenticated: false, joined: false });

    // Points are earned by joining Devtoberfest AND completing activities
    // *during* the edition window. A user who never joined — or who completed
    // a tutorial before the event — must see 0 earned points. We still return
    // authenticated:true so the banner can show the "Join" CTA rather than the
    // anonymous "Sign in" prompt.
    const joined = await isJoinedCurrentEvent(user);

    let activities = [];
    let editionWindow = { start: null, end: null };
    try {
      const ext = cds.entities('external.devtoberfest');
      if (ext?.Activity && ext?.Track) {
        // Always resolve the edition (same logic as scheduleHandler) so that
        // points are scoped to the same edition as the feed, not all editions.
        const editionId = await resolveEditionId(ext, req.query.edition);
        if (editionId) {
          const edition = await SELECT.one.from(ext.Edition).columns('ID', 'STARTSAT', 'ENDSAT').where({ ID: editionId });
          editionWindow = { start: edition?.STARTSAT || null, end: edition?.ENDSAT || null };
          const tracks = await SELECT.from(ext.Track).where({ EDITION_ID: editionId });
          const trackIds = tracks.map((t) => t.ID);
          activities = trackIds.length
            ? await SELECT.from(ext.Activity).columns('ID', 'POINTS', 'TASKSLUG', 'TRACK_ID', 'STATUS').where({ TRACK_ID: { in: trackIds } })
            : [];
        }
        // If editionId is null, activities stays [] → earnedPoints/maxPoints 0 (fail-soft).
      }
    } catch (e) { LOG.warn('myCompletions facade read failed:', e?.message); }

    // maxPoints (the goal denominator) is the sum of the edition's visible
    // (Confirmed/Completed) activities — completedActivityPoints filters hidden
    // statuses via isVisibleStatus, matching the feed. Independent of join/date
    // state. earnedPoints is gated: only completions inside the edition window
    // count, and only when the user has joined.
    let { maxPoints } = completedActivityPoints(activities, new Set());

    // Resolve the active Devtoberfest event (keyed by DevtoberfestConfig, NOT
    // the schedule edition) once up front. The "Tag the Cat" (Kasimir) mini-game
    // is a bonus worth up to CAT_GAME_MAX_POINTS (100) that is NOT modelled as an
    // activity row, so its ceiling is absent from the activity-sum maxPoints
    // (issue #2788). When an active event exists the cat game is in play, so add
    // its ceiling to the denominator for ALL users — the goal total is the same
    // whether or not a given user has joined, mirroring how earnedPoints shows 0
    // for non-joined users against an unchanged goal. Fails soft: if the config
    // read throws or there is no active event, the denominator is unchanged.
    let currentEventId = null;
    try {
      const { DevtoberfestConfig } = cds.entities('com.sap.developers.ims');
      const cfg = await SELECT.one.from(DevtoberfestConfig).where({ isActive: true }).columns('currentEvent_ID');
      currentEventId = cfg?.currentEvent_ID || null;
    } catch (e) { LOG.warn('myCompletions devtoberfest config read failed:', e?.message); }
    maxPoints = totalPossiblePoints({
      activityMaxPoints: maxPoints,
      catGameActive: !!currentEventId,
      catGameMaxPoints: CAT_GAME_MAX_POINTS,
    });

    let earnedPoints = 0;
    let completedSlugSet = new Set();
    let completedActivityIds = [];
    let catGameBonus = 0;
    if (joined) {
      // Devtoberfest points gate: count ONLY genuinely-COMPLETED tutorial-level
      // records (status='COMPLETED'), NOT the /me "ever-completed" set which
      // includes SUPERSEDED rows. A reset flips a partial IN_PROGRESS tutorial
      // row to SUPERSEDED with its completionDate preserved; the SUPERSEDED-
      // including helper mis-counted that as a completion and awarded full
      // points for a tutorial the user never finished (issue #2446). This helper
      // matches the GAMEBOARD_COMPLETION_V1 semantic.
      const rows = await getMyCompletedTutorialsForPoints(user);
      const windowed = filterCompletionsWithinWindow(rows, editionWindow.start, editionWindow.end);
      completedSlugSet = normalizeSlugSet(windowed);
      ({ earnedPoints, completedActivityIds } = completedActivityPoints(activities, completedSlugSet));

      // Add the "Hit the Cat" (Kasimir) bonus so the banner total matches the
      // arcade, which unions activity + cat-game points via the external
      // gameboard service (issue #2455). The ledger is keyed by Events.ID (the
      // active Devtoberfest event resolved above), NOT the schedule *edition*.
      // Fails soft to 0.
      try {
        const dbUser = await resolveDbUserTiered(user);
        if (currentEventId && dbUser?.ID) {
          catGameBonus = await sumCatGameBonus(db, { userId: dbUser.ID, eventId: currentEventId });
          earnedPoints += catGameBonus;
        }
      } catch (e) { LOG.warn('myCompletions cat-game bonus read failed:', e?.message); }
    }

    return res.status(200).json({
      authenticated: true,
      joined,
      completedSlugs: [...completedSlugSet],
      earnedPoints,
      maxPoints,
      completedActivityIds,
      // Authoritative completed-activity count (issue #2455): the schedule feed
      // may not carry a display row for every completed activity (edition scope,
      // hidden statuses), so the banner counts this rather than ticked rows.
      completedActivityCount: completedActivityIds.length,
      catGameBonus,
    });
  } catch (err) {
    LOG.error('GET /api/devtoberfest/my-completions failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

const TRANSCRIPT_TTL_MS = 1000 * 60 * 60 * 24 * 7;   // 7d for real transcripts
const TRANSCRIPT_NONE_TTL_MS = 1000 * 60 * 15;        // 15m for negative cache
const TRANSCRIPT_NONE_MAX = 256;
const transcriptMisses = new Map();
const transcriptRequests = new Map();
// One fixed key bounds both anonymous throughput and limiter cardinality,
// independently of optional deployment/edge rate-limiter flags.
const transcriptLimiter = createIpRateLimiter({ max: 120 });
let publishedVideos;
let publishedVideosUntil = 0;
let publishedVideosPending;

async function loadPublishedVideos() {
  if (publishedVideos && Date.now() < publishedVideosUntil) return publishedVideos;
  if (publishedVideosPending) return publishedVideosPending;
  publishedVideosPending = (async () => {
    let ext;
    try { ext = cds.entities('external.devtoberfest'); } catch { ext = null; }
    if (!ext?.Session || !ext?.Track || !ext?.Edition) throw new Error('EVENT_NOT_CONFIGURED');
    const editions = await SELECT.from(ext.Edition).columns('ID').limit(10001);
    const tracks = await SELECT.from(ext.Track).columns('ID', 'EDITION_ID').limit(10001);
    const sessions = await SELECT.from(ext.Session).columns('STATUS', 'YOUTUBEURL', 'TRACK_ID').limit(10001);
    if (!editions.length || [editions, tracks, sessions].some(rows => rows.length > 10000)) {
      throw new Error('EVENT_NOT_CONFIGURED');
    }
    const editionIds = new Set(editions.map(row => row.ID));
    const trackIds = new Set(tracks.filter(row => editionIds.has(row.EDITION_ID)).map(row => row.ID));
    publishedVideos = new Set(sessions.filter(row => trackIds.has(row.TRACK_ID) && isVisibleStatus(row))
      .map(row => extractYouTubeVideoId(row.YOUTUBEURL)).filter(Boolean));
    publishedVideosUntil = Date.now() + 60000;
    return publishedVideos;
  })().finally(() => { publishedVideosPending = null; });
  return publishedVideosPending;
}

// Physical table name for the owned Transcript entity.
// com.sap.developers.ims.Transcript → dots/camel → COM_SAP_DEVELOPERS_IMS_TRANSCRIPT
// (same derivation pattern as COM_SAP_DEVELOPERS_IMS_USERS, _TUTORIALS, etc.)
// Raw SQL is required for BLOB reads to avoid HANA LOB-locator expiry when
// mixing LargeBinary with metadata columns in one CDS QL SELECT.
const TRANSCRIPT_TABLE = '"COM_SAP_DEVELOPERS_IMS_TRANSCRIPT"';

async function loadTranscript(videoId) {
  await cds.connect.to('db');
  let videos;
  try { videos = await loadPublishedVideos(); } catch {
    return { status: 503, body: { error: 'EVENT_NOT_CONFIGURED' } };
  }
  if (!videos.has(videoId)) return { status: 404, body: { error: 'VIDEO_NOT_FOUND' } };
  const { Transcript } = cds.entities('com.sap.developers.ims');
  const now = Date.now();
  for (const [key, expires] of transcriptMisses) {
    if (expires <= now) transcriptMisses.delete(key);
  }
  if (transcriptMisses.has(videoId)) {
    return { status: 200, body: { videoId, source: 'none', lang: '', segments: [] } };
  }
  // Metadata-only SELECT — no segments column — to avoid HANA LOB-locator expiry.
  // Mirror of speakerPhotoHandler: metadata via CDS QL, BLOB via raw db.run().
  const cached = await SELECT.one.from(Transcript)
    .columns('videoId', 'source', 'lang', 'fetchedAt')
    .where({ videoId });
  if (cached) {
    const age = now - new Date(cached.fetchedAt).getTime();
    const ttl = cached.source === 'none' ? TRANSCRIPT_NONE_TTL_MS : TRANSCRIPT_TTL_MS;
    if (age < ttl) {
      if (cached.source === 'none') {
        return { status: 200, body: { videoId, source: 'none', lang: cached.lang, segments: [] } };
      }
      // BLOB isolated via raw SQL — LOB-locator-safe on HANA.
      const db = cds.db;
      const rows = await db.run(
        `SELECT "SEGMENTS" FROM ${TRANSCRIPT_TABLE} WHERE "VIDEOID" = ?`, [videoId]
      );
      const row = Array.isArray(rows) ? rows[0] : rows;
      const buf = row && (row.SEGMENTS || row.segments);
      const segments = buf
        ? JSON.parse(gunzipSync(Buffer.isBuffer(buf) ? buf : Buffer.from(buf)).toString('utf8'))
        : [];
      return { status: 200, body: { videoId, source: cached.source, lang: cached.lang, segments } };
    }
  }
  const fresh = await fetchTranscript(videoId);
  if (fresh.source === 'none') {
    // Never persist misses or overwrite a previously successful transcript.
    if (transcriptMisses.size >= TRANSCRIPT_NONE_MAX) transcriptMisses.delete(transcriptMisses.keys().next().value);
    transcriptMisses.set(videoId, Date.now() + TRANSCRIPT_NONE_TTL_MS);
  } else {
    const blob = gzipSync(Buffer.from(JSON.stringify(fresh.segments), 'utf8'));
    await UPSERT.into(Transcript).entries({ videoId, source: fresh.source, lang: fresh.lang, segments: blob, fetchedAt: new Date().toISOString() });
  }
  return { status: 200, body: { videoId, source: fresh.source, lang: fresh.lang, segments: fresh.segments } };
}

async function transcriptHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try { transcriptLimiter.check('transcript'); } catch (err) {
    res.setHeader('Retry-After', String(err.retryAfterSec || 60));
    return res.status(429).json({ error: 'rate_limit' });
  }
  const videoId = typeof req.query.video === 'string' ? req.query.video.trim() : '';
  if (!videoId) return res.status(400).json({ error: 'MISSING_VIDEO' });
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return res.status(400).json({ error: 'INVALID_VIDEO' });
  try {
    let pending = transcriptRequests.get(videoId);
    if (!pending) {
      if (transcriptRequests.size >= 8) {
        res.setHeader('Retry-After', '5');
        return res.status(429).json({ error: 'rate_limit' });
      }
      pending = loadTranscript(videoId).finally(() => transcriptRequests.delete(videoId));
      transcriptRequests.set(videoId, pending);
    }
    const result = await pending;
    return res.status(result.status).json(result.body);
  } catch (err) {
    if (err.code === 'TRANSCRIPT_BUSY') {
      res.setHeader('Retry-After', '5');
      return res.status(429).json({ error: 'rate_limit' });
    }
    LOG.error('GET /api/devtoberfest/transcript failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

// Physical synonym name for the cross-container Speaker facade.
// @cds.persistence.exists entities are named by the HDI synonym: EXTERNAL_DEVTOBERFEST_SPEAKER.
// Raw SQL is required to avoid HANA LOB locator expiry when reading a BLOB alongside metadata.
const SPEAKER_TABLE = '"EXTERNAL_DEVTOBERFEST_SPEAKER"';
const ALLOWED_SPEAKER_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function sniffRasterImageMime(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'image/png';
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61
  ) return 'image/gif';
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return 'image/webp';
  return null;
}

function looksLikeMarkupPayload(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').trimStart();
  return head.startsWith('<');
}

function resolveSafeSpeakerPhotoMime(rawMime, buf) {
  const sniffed = sniffRasterImageMime(buf);
  if (sniffed) return sniffed;
  const normalized = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (normalized === 'image/jpg') return 'image/jpeg';
  return ALLOWED_SPEAKER_PHOTO_TYPES.has(normalized) ? normalized : 'image/jpeg';
}

async function speakerPhotoHandler(req, res) {
  try {
    await cds.connect.to('db');
    let ext;
    try { ext = cds.entities('external.devtoberfest'); } catch { ext = null; }
    if (!ext?.Speaker) return res.status(503).json({ error: 'EVENT_NOT_CONFIGURED' });
    const db = cds.db;
    // Raw SQL: never SELECT a HANA BLOB alongside metadata via CDS QL (LOB locator expires).
    let rows;
    try {
      rows = await db.run(
        `SELECT PHOTO, PHOTOTYPE FROM ${SPEAKER_TABLE} WHERE ID = ?`,
        [req.params.id]
      );
    } catch (sqlErr) {
      // Facade synonym absent (e.g. unit SQLite env where @cds.persistence.exists
      // tables are not created). Treat as not-configured, same as scheduleHandler.
      LOG.warn('speaker photo facade unavailable:', sqlErr.message);
      return res.status(503).json({ error: 'EVENT_NOT_CONFIGURED' });
    }
    const row = Array.isArray(rows) ? rows[0] : rows;
    const rawBuf = row && (row.PHOTO || row.photo);
    if (!rawBuf) return res.status(404).end();
    const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
    if (looksLikeMarkupPayload(buf)) {
      return res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE' });
    }
    const safeMime = resolveSafeSpeakerPhotoMime(row.PHOTOTYPE || row.phototype, buf);
    res.setHeader('Content-Type', safeMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Content-Disposition', 'inline; filename="speaker-photo"');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).end(buf);
  } catch (err) {
    LOG.error('GET /api/devtoberfest/speaker/:id/photo failed:', err);
    return res.status(500).json({ error: 'INTERNAL' });
  }
}

export function register(app) {
  const _contextMw = cds.middlewares?.context?.() || ((req, _res, next) => next());
  const _authMw = cds.middlewares?.auth ? principalAuthMiddleware() : ((req, _res, next) => next()); // #3306: pin identity + privileged-role policy
  app.get('/api/devtoberfest/schedule', _contextMw, _authMw, scheduleHandler);
  app.get('/api/devtoberfest/feed.ics', _contextMw, icalHandler);
  app.get('/api/devtoberfest/feed.xml', _contextMw, rssHandler);
  app.get('/api/devtoberfest/session/:file', _contextMw, sessionIcalHandler);
  app.get('/api/devtoberfest/my-completions', _contextMw, _authMw, myCompletionsHandler);
  app.get('/api/devtoberfest/speaker/:id/photo', _contextMw, speakerPhotoHandler);
  app.get('/api/devtoberfest/transcript', _contextMw, transcriptHandler);
}

export { scheduleHandler, icalHandler, rssHandler, sessionIcalHandler, myCompletionsHandler, speakerPhotoHandler, transcriptHandler };
