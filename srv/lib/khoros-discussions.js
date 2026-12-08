// srv/lib/khoros-discussions.js
//
// #3149 Phase 3 — Deeper SAP Community integration for Tutorials & Missions.
//
// Responsibilities:
// 1. Resolve canonical SAP Community discussion thread URLs from `CommunityThreadLinks`
//    (or frontmatter-supplied URLs) for a tutorial, mission, or group.
// 2. Query Khoros LiQL (`https://community.sap.com/api/2.0/search`) for active
//    top-level discussions (`depth = 0`) referencing a tutorial's slug/URL or title,
//    using the `KHOROS_API_TOKEN` credstore secret (`x-khoros-api-access` header)
//    and an in-memory TTL cache (fail-open to [] on network/upstream error).
// 3. Roll up SAP Community discussions at the Mission level across both the
//    mission itself and its constituent tutorials.

import cds from '@sap/cds';
import { resolveSecret } from './secret-resolver.js';

const NS = 'com.sap.developers.ims';
const KHOROS_SEARCH_API = 'https://community.sap.com/api/2.0/search';
const COMMUNITY_SEARCH_PAGE = 'https://community.sap.com/t5/forums/searchpage/tab/message';
const COMMUNITY_ASK_PAGE = 'https://community.sap.com/t5/technology-q-a/qa-p/technology-questions';

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const STATE_KEY = Symbol.for('com.sap.developers.ims:khoros-discussions');
const _state = (globalThis[STATE_KEY] ??= {
  cache: new Map(),
  mockTransport: null,
});

export function _setMockKhorosDiscussionsTransport(fn) {
  _state.mockTransport = fn;
}

export function _clearKhorosDiscussionsCache() {
  _state.cache.clear();
}

export function isValidCommunityUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return (
      parsed.protocol === 'https:' &&
      ['community.sap.com', 'pages.community.sap.com'].includes(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function buildCommunitySearchPageUrl(title, slug) {
  const cleanTitle = String(title || '').trim();
  const cleanSlug = String(slug || '').replace(/-/g, ' ').trim();
  const q = cleanTitle || cleanSlug || 'SAP Tutorial';
  return `${COMMUNITY_SEARCH_PAGE}?${new URLSearchParams({ q }).toString()}`;
}

/**
 * Sanitize a string for safe interpolation inside a Khoros LiQL single-quoted literal.
 * Strips quotes, backslashes, and control characters so user/title strings can never
 * break out of the LiQL literal.
 */
export function sanitizeLiqlTerm(raw) {
  return String(raw || '')
    .replace(/['"\\;\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Build the LiQL query for top-level forum/Q&A discussions referencing a slug or title.
 */
export function buildDiscussionsLiql({ slug, title, limit = 5 }) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 5));
  const safeSlug = sanitizeLiqlTerm(slug);
  const safeTitle = sanitizeLiqlTerm(title);

  const clauses = [];
  if (safeSlug) clauses.push(`body MATCHES '${safeSlug}'`);
  if (safeTitle && safeTitle.toLowerCase() !== safeSlug.toLowerCase()) {
    clauses.push(`subject MATCHES '${safeTitle}'`);
  }
  if (clauses.length === 0) {
    clauses.push(`subject MATCHES 'SAP Tutorial'`);
  }

  return (
    `SELECT id, subject, view_href, post_time, conversation.messages_count, author.login, board.id ` +
    `FROM messages WHERE depth = 0 AND (${clauses.join(' OR ')}) ` +
    `ORDER BY post_time DESC LIMIT ${safeLimit}`
  );
}

async function defaultTransport(liql) {
  const token = await resolveSecret('KHOROS_API_TOKEN', { logTag: '[khoros-discussions]' }).catch(() => null);
  const headers = { Accept: 'application/json' };
  if (token) headers['x-khoros-api-access'] = token;

  const url = `${KHOROS_SEARCH_API}?q=${encodeURIComponent(liql)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json?.data?.items) ? json.data.items : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function normalizeKhorosItems(items, meta = {}) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const id = String(it?.id ?? it?.message_id ?? '').trim();
    const subject = String(it?.subject ?? '').trim();
    const url = String(it?.view_href ?? '').trim();
    if (!id || !subject || !isValidCommunityUrl(url)) continue;
    const msgCount = Number(it?.conversation?.messages_count ?? 1) || 1;
    out.push({
      id,
      subject,
      url,
      postedAt: it?.post_time ? new Date(it.post_time).toISOString() : null,
      authorLogin: String(it?.author?.login || 'Community Member'),
      replyCount: Math.max(0, msgCount - 1),
      ...(meta.tutorialSlug ? { tutorialSlug: meta.tutorialSlug } : {}),
      ...(meta.tutorialTitle ? { tutorialTitle: meta.tutorialTitle } : {}),
    });
  }
  return out;
}

/**
 * Search Khoros discussions for a single (slug, title) pair with caching and fail-open behavior.
 */
export async function searchKhorosDiscussions({ slug, title, limit = 5, tutorialSlug, tutorialTitle }) {
  const slugLower = String(slug || '').trim().toLowerCase();
  const cacheKey = `khoros:disc:${slugLower}:${String(title || '').trim().toLowerCase()}:${limit}`;
  const now = Date.now();
  const cached = _state.cache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data.map(item => ({
      ...item,
      ...(tutorialSlug ? { tutorialSlug } : {}),
      ...(tutorialTitle ? { tutorialTitle } : {}),
    }));
  }

  const liql = buildDiscussionsLiql({ slug: slugLower, title, limit });
  const transport = _state.mockTransport || defaultTransport;
  let rawItems = [];
  try {
    rawItems = await transport(liql, { slug: slugLower, title, limit });
  } catch {
    rawItems = [];
  }

  const normalized = normalizeKhorosItems(rawItems);
  _state.cache.set(cacheKey, { data: normalized, expiresAt: now + CACHE_TTL_MS });

  return normalized.map(item => ({
    ...item,
    ...(tutorialSlug ? { tutorialSlug } : {}),
    ...(tutorialTitle ? { tutorialTitle } : {}),
  }));
}

async function findCanonicalThreadUrl(targetKind, targetSlug, db = cds.db) {
  if (!db) return null;
  try {
    const { CommunityThreadLinks } = cds.entities(NS) || {};
    if (!CommunityThreadLinks) return null;
    const row = await db.run(
      SELECT.one.from(CommunityThreadLinks)
        .columns('communityThreadUrl')
        .where({ targetKind, targetSlug })
    );
    return isValidCommunityUrl(row?.communityThreadUrl) ? row.communityThreadUrl : null;
  } catch {
    return null;
  }
}

/**
 * Resolve SAP Community discussions + canonical thread URL for a single tutorial.
 */
export async function getTutorialCommunityDiscussions({ slug, title: inputTitle, db = cds.db }) {
  const slugLower = String(slug || '').trim().toLowerCase();
  let title = String(inputTitle || '').trim();

  if (!title && db) {
    try {
      const { Tutorials } = cds.entities(NS) || {};
      if (Tutorials) {
        const tut = await db.run(
          SELECT.one.from(Tutorials)
            .columns('title')
            // slug-canonical: pre-canonicalized (slugLower lowercased above)
            .where({ slug: slugLower })
        );
        if (tut?.title) title = tut.title;
      }
    } catch { /* fall through */ }
  }

  const canonicalThreadUrl = await findCanonicalThreadUrl('tutorial', slugLower, db);
  const threads = await searchKhorosDiscussions({
    slug: slugLower,
    title: title || slugLower.replace(/-/g, ' '),
    limit: 5,
    tutorialSlug: slugLower,
    tutorialTitle: title || slugLower,
  });

  return {
    kind: 'tutorial',
    slug: slugLower,
    title: title || slugLower,
    canonicalThreadUrl,
    searchUrl: canonicalThreadUrl || buildCommunitySearchPageUrl(title, slugLower),
    askUrl: COMMUNITY_ASK_PAGE,
    threads,
  };
}

/**
 * Resolve mission-level discussion rollup: canonical mission thread, canonical threads
 * for member tutorials, and aggregated Khoros discussions across the mission and its tutorials.
 */
export async function getMissionCommunityDiscussions({ slug, title: inputTitle, db = cds.db }) {
  const rawSlug = String(slug || '').trim().toLowerCase();
  const slugLower = rawSlug.startsWith('mission-') ? rawSlug.slice('mission-'.length) : rawSlug;
  let missionTitle = String(inputTitle || '').trim();
  let memberTutorials = [];

  if (db) {
    try {
      const { Missions, CompletionPaths, CompletionPathItems, GroupPathItems, Tutorials } =
        cds.entities(NS) || {};
      if (Missions) {
        const mission = await db.run(
          SELECT.one.from(Missions)
            .columns('ID', 'title')
            // slug-canonical: pre-canonicalized (slugLower lowercased above)
            .where({ slug: slugLower })
        );
        if (mission) {
          if (!missionTitle && mission.title) missionTitle = mission.title;
          const paths = await db.run(
            SELECT.from(CompletionPaths).columns('ID').where({ mission_ID: mission.ID })
          );
          const pathIds = (paths || []).map(p => p.ID).filter(Boolean);
          if (pathIds.length) {
            const items = await db.run(
              SELECT.from(CompletionPathItems)
                .columns('taskType', 'tutorial_ID', 'group_ID', 'itemOrder')
                .where({ path_ID: { in: pathIds } })
                .orderBy('itemOrder')
            );
            const directTutIds = (items || [])
              .filter(i => i.taskType === 'TUTORIAL' && i.tutorial_ID)
              .map(i => i.tutorial_ID);
            const groupIds = [
              ...new Set(
                (items || [])
                  .filter(i => i.taskType === 'GROUP' && i.group_ID)
                  .map(i => i.group_ID)
              ),
            ];
            let nestedTutIds = [];
            if (groupIds.length && GroupPathItems) {
              const gpi = await db.run(
                SELECT.from(GroupPathItems)
                  .columns('tutorial_ID')
                  .where({ group_ID: { in: groupIds } })
                  .orderBy('itemOrder')
              );
              nestedTutIds = (gpi || []).map(r => r.tutorial_ID).filter(Boolean);
            }
            const allTutIds = [...new Set([...directTutIds, ...nestedTutIds])];
            if (allTutIds.length && Tutorials) {
              const tutRows = await db.run(
                SELECT.from(Tutorials)
                  .columns('ID', 'slug', 'title')
                  .where({ ID: { in: allTutIds }, status: { '!=': 'INACTIVE' } })
              );
              const byId = new Map((tutRows || []).map(t => [t.ID, t]));
              memberTutorials = allTutIds
                .map(id => byId.get(id))
                .filter(t => t && t.slug)
                .map(t => ({
                  slug: String(t.slug).toLowerCase(),
                  title: t.title || t.slug,
                }));
            }
          }
        }
      }
    } catch { /* fail-open */ }
  }

  const canonicalThreadUrl = await findCanonicalThreadUrl('mission', slugLower, db);

  // Check for canonical threads linked to any of the mission's member tutorials
  let tutorialCanonicalThreads = [];
  if (db && memberTutorials.length) {
    try {
      const { CommunityThreadLinks } = cds.entities(NS) || {};
      if (CommunityThreadLinks) {
        const tutSlugs = memberTutorials.map(t => t.slug);
        const rows = await db.run(
          SELECT.from(CommunityThreadLinks)
            .columns('targetSlug', 'communityThreadUrl', 'title')
            .where({ targetKind: 'tutorial', targetSlug: { in: tutSlugs } })
        );
        const titleBySlug = new Map(memberTutorials.map(t => [t.slug, t.title]));
        tutorialCanonicalThreads = (rows || [])
          .filter(r => isValidCommunityUrl(r.communityThreadUrl))
          .map(r => ({
            tutorialSlug: r.targetSlug,
            tutorialTitle: r.title || titleBySlug.get(r.targetSlug) || r.targetSlug,
            url: r.communityThreadUrl,
          }));
      }
    } catch { /* fail-open */ }
  }

  // Query Khoros for the mission itself + up to 5 member tutorials in parallel
  const cappedTutorials = memberTutorials.slice(0, 5);
  const [missionThreads, ...perTutorialThreadLists] = await Promise.all([
    searchKhorosDiscussions({
      slug: slugLower,
      title: missionTitle || slugLower.replace(/-/g, ' '),
      limit: 5,
    }),
    ...cappedTutorials.map(t =>
      searchKhorosDiscussions({
        slug: t.slug,
        title: t.title,
        limit: 3,
        tutorialSlug: t.slug,
        tutorialTitle: t.title,
      })
    ),
  ]);

  // Deduplicate by thread id/url and sort newest first
  const seen = new Set();
  const merged = [];
  for (const list of [missionThreads, ...perTutorialThreadLists]) {
    for (const thread of list) {
      const key = `${thread.id}|${thread.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(thread);
    }
  }
  merged.sort((a, b) => String(b.postedAt || '').localeCompare(String(a.postedAt || '')));

  return {
    kind: 'mission',
    slug: slugLower,
    title: missionTitle || slugLower,
    canonicalThreadUrl,
    tutorialCanonicalThreads,
    searchUrl: canonicalThreadUrl || buildCommunitySearchPageUrl(missionTitle, slugLower),
    askUrl: COMMUNITY_ASK_PAGE,
    threads: merged.slice(0, 8),
  };
}
