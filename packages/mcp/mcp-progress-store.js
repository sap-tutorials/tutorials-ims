// srv/lib/mcp-progress-store.js
// Thin adapter over srv/lib/user-progress.js — reshapes its output for the
// MCP curated tool surface, then augments with event + step-detail queries
// that user-progress doesn't cover.
//
// Task 11's handlers pass a caller `user` object (either JWT or PAT-synthetic)
// and receive already-shaped rows ready for MCP return. Refs #1105.

import cds from '@sap/cds';
import { getUserProgress } from '@tutorials/core/user-progress.js';
import { resolveDbUser } from '@tutorials/core/resolve-db-user.js';
import { titlePathToMdFormat } from '@tutorials/core/tag-md-format.js';
import { MEMORY_CATEGORIES } from '@tutorials/core/memory-guardrails.js';

const NS = 'com.sap.developers.ims';
const MEMORY_CATEGORY_ORDER = new Map(MEMORY_CATEGORIES.map((c, idx) => [c, idx]));

// ---- reads used by Task 11 handlers ----

/**
 * Return the caller's tutorials with status + rough step completion metadata.
 * `status` filter: 'in_progress' | 'completed' | 'all'.
 * limit is applied AFTER filtering.
 */
export async function getMyTutorials(user, { status = 'all', limit = 20 } = {}) {
  const progress = await getUserProgress(user);
  const inProgress = progress.inProgress.map(t => ({
    slug: t.slug,
    title: t.title,
    status: 'in_progress',
    lastActivityAt: t.lastTouchedAt ?? null,
    attemptNumber: t.attemptNumber ?? 1
  }));
  const completed = progress.completedSlugs.map(slug => ({
    slug, title: null, status: 'completed',
    lastActivityAt: null, attemptNumber: null
  }));

  const rows = [...inProgress, ...completed];
  const filtered = status === 'all' ? rows : rows.filter(r => r.status === status);
  return filtered.slice(0, limit);
}

export async function getMyMissions(user, { status = 'all', limit = 10 } = {}) {
  const progress = await getUserProgress(user);
  const rows = progress.completedMissionSlugs.map(slug => ({
    slug, title: null, status: 'completed',
    completedCount: null, totalCount: null, nextTutorialSlug: null
  }));
  const filtered = status === 'all' ? rows
    : status === 'completed' ? rows
    : []; // in_progress not covered by user-progress.completedMissionSlugs — return empty for now
  return filtered.slice(0, limit);
}

/**
 * Events by when: 'upcoming' | 'past' | 'registered'.
 * Uses TaskRecords with taskType='MISSION'... no, Events is a separate query.
 *
 * NOTE: Events has NO `slug` column (see db/schema.cds — it's cuid + LegacyKeyed,
 * identified by `legacyId` everywhere else: admin-service.js, display-service.js,
 * event-stream-service.js all `WHERE legacyId = ?`). The MCP contract's `slug`
 * field carries the stringified legacyId — the only stable per-event handle.
 * Selecting a literal `slug` column here threw "slug not found in Events" on
 * HANA for every real call (SQLite unit fallback never exercised this path).
 */
export async function getMyEvents(user, { when = 'upcoming', limit = 20 } = {}) {
  const dbUser = await resolveDbUser(user);
  if (!dbUser) return [];
  const { Events, EventRegistrations } = cds.entities(NS);
  const now = new Date();

  const regs = await SELECT.from(EventRegistrations)
    .where({ user_ID: dbUser.ID })
    .columns('event_ID');
  const registeredIds = new Set(regs.map(r => r.event_ID));

  let events = [];
  if (when === 'upcoming') {
    events = await SELECT.from(Events).where({ startDate: { '>=': now } })
      .columns('ID', 'legacyId', 'name', 'eventType', 'startDate', 'endDate')
      .orderBy('startDate asc').limit(limit);
  } else if (when === 'past') {
    events = await SELECT.from(Events).where({ endDate: { '<': now } })
      .columns('ID', 'legacyId', 'name', 'eventType', 'startDate', 'endDate')
      .orderBy('startDate desc').limit(limit);
  } else if (when === 'registered') {
    if (registeredIds.size === 0) return [];
    events = await SELECT.from(Events).where({ ID: { in: [...registeredIds] } })
      .columns('ID', 'legacyId', 'name', 'eventType', 'startDate', 'endDate')
      .orderBy('startDate desc').limit(limit);
  }

  return events.map(e => ({
    slug: e.legacyId != null ? String(e.legacyId) : null,
    name: e.name, eventType: e.eventType,
    startDate: e.startDate, endDate: e.endDate,
    registered: registeredIds.has(e.ID)
  }));
}

/**
 * Completed steps for one tutorial. Mirrors the pattern in
 * srv/developer-service.js:100-131 (the existing completedSteps action):
 *   1. Look up the tutorial by slug
 *   2. Query TaskRecords WHERE user_ID, taskType='STEP', status='COMPLETED', attemptNumber (current)
 *   3. Filter to this tutorial's step-legacy-ids and map to stepOrder
 * We simplify by NOT computing "current attempt" — return all COMPLETED step
 * records for the tutorial. If prior-attempt SUPERSEDED rows exist we'll show
 * a slight over-count; acceptable for MCP (LLM tolerates ambiguity, and the
 * spec doesn't guarantee attempt-fresh semantics for read tools). Task 12's
 * write tools delegate to the existing action, which DOES honor attempts.
 */
export async function getMyCompletedSteps(user, slug) {
  if (!slug || typeof slug !== 'string') return null;
  const dbUser = await resolveDbUser(user);
  if (!dbUser) return null;
  const { Tutorials, Steps, TaskRecords } = cds.entities(NS);
  const [tutorial] = await SELECT.from(Tutorials).where({ slug: slug.toLowerCase() })
    .columns('ID', 'legacyId', 'visibility');
  if (!tutorial) return null;
  if (tutorial.visibility === 'ROLE_GATED' && !user?.is?.('Tutorial.PreRelease')) return null;

  const steps = await SELECT.from(Steps).where({ tutorial_ID: tutorial.ID })
    .columns('legacyId', 'stepOrder');
  if (steps.length === 0) return { slug, completedSteps: [], attemptNumber: 1, lastActivityAt: null };

  const stepLegacyIds = steps.map(s => s.legacyId);
  const records = await SELECT.from(TaskRecords).where({
    user_ID: dbUser.ID,
    taskType: 'STEP',
    status: 'COMPLETED',
    taskLegacyId: { in: stepLegacyIds }
  }).columns('taskLegacyId', 'attemptNumber', 'modifiedAt', 'completionDate');

  const completedSteps = records
    .map(r => steps.find(s => s.legacyId === r.taskLegacyId)?.stepOrder)
    .filter(Boolean)
    .sort((a, b) => a - b);
  const maxAttempt = records.reduce((m, r) => Math.max(m, r.attemptNumber ?? 1), 1);
  const lastActivityAt = records.reduce((latest, r) => {
    const t = r.modifiedAt ?? r.completionDate;
    return !latest || (t && new Date(t) > new Date(latest)) ? t : latest;
  }, null);

  return {
    slug,
    completedSteps,
    attemptNumber: maxAttempt,
    lastActivityAt
  };
}

// ---- Phase 4 (#3373) — Author-scoped MCP tools on DeveloperService ----

/**
 * Resolves the set of tutorial UUIDs owned or authored by `dbUser` using the
 * same 3 signals as `MyOwnedTutorials` (`bestPriority in (1, 3, 4)`):
 *   1. Strict author FK (`Tutorials.author_ID = dbUser.ID`)
 *   3. Post-publish `TutorialMeta.ownerEmail = dbUser.email` (non-blank)
 *   4. Legacy free-text `TutorialMeta.owner` matching email or `firstName lastName` (non-blank)
 */
async function resolveOwnedTutorialIds(dbUser) {
  const { Tutorials, TutorialMeta } = cds.entities(NS);
  const ownedIds = new Set();

  if (dbUser?.ID && Tutorials) {
    const authored = await SELECT.from(Tutorials)
      .columns('ID')
      .where({ author_ID: dbUser.ID });
    for (const r of authored) {
      if (r.ID) ownedIds.add(r.ID);
    }
  }

  const email = (dbUser?.email ?? '').trim();
  const fullName = `${dbUser?.firstName ?? ''} ${dbUser?.lastName ?? ''}`.trim();
  const displayName = (dbUser?.displayName ?? '').trim();

  if (TutorialMeta) {
    if (email) {
      const byEmail = await SELECT.from(TutorialMeta)
        .columns('tutorial_ID')
        .where({ ownerEmail: email });
      for (const r of byEmail) {
        if (r.tutorial_ID) ownedIds.add(r.tutorial_ID);
      }
    }

    const ownerCandidates = [email, fullName, displayName].filter(Boolean);
    if (ownerCandidates.length > 0) {
      const byOwner = await SELECT.from(TutorialMeta)
        .columns('tutorial_ID')
        .where({ owner: { in: [...new Set(ownerCandidates)] } });
      for (const r of byOwner) {
        if (r.tutorial_ID) ownedIds.add(r.tutorial_ID);
      }
    }
  }

  return ownedIds;
}

/**
 * Lists the signed-in author's owned tutorials with review status (`daysSinceReview`, `needsReview`).
 * `filter`: 'all' (default) | 'needs_review' (unreviewed or >= 120 days since last review).
 */
export async function getMyOwnedTutorials(user, { filter = 'all', limit = 50 } = {}) {
  const dbUser = await resolveDbUser(user, [
    'ID',
    'uuid',
    'email',
    'firstName',
    'lastName',
    'displayName',
  ]);
  if (!dbUser) return [];

  const ownedIds = await resolveOwnedTutorialIds(dbUser);
  if (ownedIds.size === 0) return [];

  const { Tutorials, TutorialMeta, RepoCatalog } = cds.entities(NS);
  const idList = [...ownedIds];

  const tutorials = await SELECT.from(Tutorials)
    .columns('ID', 'slug', 'title', 'primaryTag', 'status')
    .where({ ID: { in: idList } });

  const activeTutorials = tutorials.filter(
    (t) => !t.status || (t.status !== 'INACTIVE' && t.status !== 'DELETED')
  );
  if (activeTutorials.length === 0) return [];

  const metaRows = TutorialMeta
    ? await SELECT.from(TutorialMeta)
        .columns('tutorial_ID', 'reviewedDate', 'notificationNumber', 'lastNotificationDate')
        .where({ tutorial_ID: { in: activeTutorials.map((t) => t.ID) } })
    : [];
  const metaByTutId = new Map(metaRows.map((m) => [m.tutorial_ID, m]));

  const slugs = activeTutorials.map((t) => t.slug).filter(Boolean);
  const repoRows =
    RepoCatalog && slugs.length > 0
      ? await SELECT.from(RepoCatalog)
          .columns('slug', 'repo')
          .where({ slug: { in: slugs } })
      : [];
  const repoBySlug = new Map(repoRows.map((r) => [r.slug, r.repo]));

  const nowMs = Date.now();
  const shaped = activeTutorials.map((t) => {
    const meta = metaByTutId.get(t.ID);
    const reviewedDate = meta?.reviewedDate ?? null;
    const daysSinceReview = reviewedDate
      ? Math.max(0, Math.floor((nowMs - new Date(reviewedDate).getTime()) / 86_400_000))
      : null;
    const needsReview = daysSinceReview === null || daysSinceReview >= 120;
    return {
      ID: t.ID,
      slug: t.slug,
      title: t.title,
      status: t.status ?? 'ACTIVE',
      primaryTag: t.primaryTag ?? null,
      repositoryName: repoBySlug.get(t.slug) ?? null,
      reviewedDate,
      daysSinceReview,
      needsReview,
    };
  });

  const filtered =
    filter === 'needs_review' ? shaped.filter((r) => r.needsReview) : shaped;

  filtered.sort((a, b) => {
    if (a.needsReview !== b.needsReview) return a.needsReview ? -1 : 1;
    return String(a.slug || '').localeCompare(String(b.slug || ''));
  });

  return filtered.slice(0, limit);
}

/**
 * Returns learner feedback ratings and comments for a tutorial owned by the signed-in author.
 * Enforces ownership (`{ error: 'forbidden' }` when caller is not an owner/admin; `{ error: 'not_found' }` when slug is unknown).
 */
export async function getMyTutorialFeedback(user, slug, { limit = 20 } = {}) {
  if (!slug || typeof slug !== 'string') return { error: 'bad_request' };
  const dbUser = await resolveDbUser(user, [
    'ID',
    'uuid',
    'email',
    'firstName',
    'lastName',
    'displayName',
  ]);
  if (!dbUser) return { error: 'unauthorized' };

  const lcSlug = slug.trim().toLowerCase();
  const { Tutorials, TutorialFeedback } = cds.entities(NS);
  const [tut] = await SELECT.from(Tutorials)
    .columns('ID', 'slug')
    .where`LOWER(slug) = ${lcSlug}`;
  if (!tut) return { error: 'not_found' };

  const isAdmin = Boolean(user?.is?.('Admin'));
  if (!isAdmin) {
    const ownedIds = await resolveOwnedTutorialIds(dbUser);
    if (!ownedIds.has(tut.ID)) {
      return { error: 'forbidden' };
    }
  }

  const rows = TutorialFeedback
    ? await SELECT.from(TutorialFeedback)
        .columns(
          'ID',
          'tutorialSlug',
          'submittedAt',
          'npsScore',
          'ratingUseCase',
          'ratingRelevance',
          'ratingDuration',
          'ratingStructure',
          'ratingInteresting',
          'ratingVisuals',
          'comment',
          'isIrrelevant',
          'irrelevantReason'
        )
        .where({ tutorialSlug: tut.slug })
        .orderBy('submittedAt desc')
        .limit(limit)
    : [];

  return {
    items: rows.map((r) => ({
      ID: r.ID,
      tutorialSlug: r.tutorialSlug,
      submittedAt: r.submittedAt ?? null,
      npsScore: r.npsScore ?? null,
      ratingUseCase: r.ratingUseCase ?? null,
      ratingRelevance: r.ratingRelevance ?? null,
      ratingDuration: r.ratingDuration ?? null,
      ratingStructure: r.ratingStructure ?? null,
      ratingInteresting: r.ratingInteresting ?? null,
      ratingVisuals: r.ratingVisuals ?? null,
      comment: r.comment ?? null,
      isIrrelevant: Boolean(r.isIrrelevant),
      irrelevantReason: r.irrelevantReason ?? null,
    })),
  };
}

/**
 * Case-insensitive slug availability check for tutorial creation.
 */
export async function checkSlugAvailable(slug) {
  const lcSlug = String(slug ?? '').trim().toLowerCase();
  const { Tutorials } = cds.entities(NS);
  const row = await SELECT.one
    .from(Tutorials)
    .columns('ID')
    .where`LOWER(slug) = ${lcSlug}`;
  return {
    slug: lcSlug,
    available: !row,
  };
}

/**
 * Searches the canonical Tags catalog by substring match on `name`, `label`, `titlePath`, or `mdFormat`.
 */
export async function searchTaxonomyTags(query, { limit = 20 } = {}) {
  const { Tags } = cds.entities(NS);
  if (!Tags) return [];
  const q = String(query ?? '').trim().toLowerCase();

  const rows = await SELECT.from(Tags)
    .columns('name', 'label', 'titlePath')
    .limit(5000);

  const enriched = rows.map((r) => {
    const mdFormat = titlePathToMdFormat(r.titlePath) ?? r.name ?? null;
    return {
      name: r.name ?? null,
      label: r.label ?? null,
      titlePath: r.titlePath ?? null,
      mdFormat,
    };
  });

  const matched = q
    ? enriched.filter(
        (t) =>
          (t.name && t.name.toLowerCase().includes(q)) ||
          (t.label && t.label.toLowerCase().includes(q)) ||
          (t.titlePath && t.titlePath.toLowerCase().includes(q)) ||
          (t.mdFormat && t.mdFormat.toLowerCase().includes(q))
      )
    : enriched;

  return matched.slice(0, limit);
}

// ---- Joule Memory (#3476, PR 2) — authenticated MCP read store ----

/**
 * Return the signed-in developer's Joule Memory profile for `get_my_memories`.
 * Runs locally on BOTH `tutorials-srv` (/mcp-pat/api) and `srv-mcp` (/mcp-auth/api)
 * using direct SELECTs on the shared HANA schema.
 */
export async function getMyMemories(user, { category } = {}) {
  const entities = cds.entities(NS) || {};
  const { ChatSettings, DeveloperMemorySettings, DeveloperMemories, Concepts } = entities;

  let featureEnabled = false;
  let implicitCaptureAvailable = true;
  let maxMemories = 100;
  if (ChatSettings) {
    try {
      const cfg = await SELECT.one.from(ChatSettings).columns(
        'memoryEnabled',
        'memoryImplicitCaptureEnabled',
        'maxMemoriesPerUser',
      );
      featureEnabled = Boolean(cfg?.memoryEnabled);
      implicitCaptureAvailable = cfg?.memoryImplicitCaptureEnabled !== false;
      maxMemories = Math.min(Math.max(Number(cfg?.maxMemoriesPerUser) || 100, 10), 250);
    } catch {
      // fail-closed on featureEnabled
    }
  }

  const dbUser = await resolveDbUser(user, ['ID']);
  if (!dbUser?.ID) {
    return {
      featureEnabled,
      implicitCaptureAvailable,
      memoryEnabled: true,
      autoCaptureEnabled: false,
      maxMemories,
      count: 0,
      items: [],
    };
  }

  let memoryEnabled = true;
  let autoCaptureEnabled = false;
  if (DeveloperMemorySettings) {
    const sRow = await SELECT.one.from(DeveloperMemorySettings).where({ user_ID: dbUser.ID });
    if (sRow) {
      memoryEnabled = sRow.memoryEnabled !== false;
      autoCaptureEnabled = Boolean(sRow.autoCaptureEnabled);
    }
  }

  const where = { user_ID: dbUser.ID, status: 'ACTIVE' };
  if (category && MEMORY_CATEGORY_ORDER.has(category)) {
    where.category = category;
  }

  if (!DeveloperMemories) {
    throw new Error('DeveloperMemories entity is not available in CDS model (com.sap.developers.ims)');
  }

  const rows = await SELECT.from(DeveloperMemories).where(where).orderBy('createdAt asc', 'ID asc');

  const conceptIds = [...new Set(rows.map((r) => r.concept_ID).filter(Boolean))];
  const conceptMap = new Map();
  if (conceptIds.length > 0 && Concepts) {
    try {
      const conceptRows = await SELECT.from(Concepts)
        .columns('ID', 'slug', 'name')
        .where({ ID: { in: conceptIds } });
      for (const c of conceptRows || []) conceptMap.set(c.ID, c);
    } catch { /* fail-open */ }
  }

  const items = rows
    .map((r) => {
      const c = r.concept_ID ? conceptMap.get(r.concept_ID) : null;
      return {
        ID: r.ID,
        category: r.category,
        content: r.content,
        source: r.source,
        revision: r.revision ?? 1,
        lastConfirmedAt: r.lastConfirmedAt ?? null,
        createdAt: r.createdAt ?? null,
        modifiedAt: r.modifiedAt ?? null,
        conceptSlug: c?.slug ?? null,
        conceptName: c?.name ?? null,
      };
    })
    .sort((a, b) => {
      const ca = MEMORY_CATEGORY_ORDER.get(a.category) ?? 99;
      const cb = MEMORY_CATEGORY_ORDER.get(b.category) ?? 99;
      if (ca !== cb) return ca - cb;
      const ta = String(a.createdAt || '');
      const tb = String(b.createdAt || '');
      if (ta !== tb) return ta.localeCompare(tb);
      return String(a.ID).localeCompare(String(b.ID));
    });

  return {
    featureEnabled,
    implicitCaptureAvailable,
    memoryEnabled,
    autoCaptureEnabled,
    maxMemories,
    count: items.length,
    items,
  };
}
