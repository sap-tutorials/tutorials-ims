import cds from '@sap/cds';
import { resolveUserSapId, resolveUser } from './resolve-db-user.js';

const LOG = cds.log('chat');
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

// Resolve the chat user (XSUAA `user_uuid` claim = SAP ID) to the internal
// Users.ID. Cached on the per-request user object so a single chat turn that
// uses both getUserProgress AND searchTutorials annotation doesn't pay two
// lookups. Issue #343.
async function resolveDbUserId(user) {
  if (user.__dbUserId !== undefined) return user.__dbUserId;
  // Fast-path: the before('*') pin has already resolved the Users.ID.
  // Covers no-sapId (social / IAS pre-link) users; also short-circuits the
  // sapId-based lookup for SAP users when the pin is present. (#2552)
  if (user?.attr?.dbUserId) {
    user.__dbUserId = user.attr.dbUserId;
    return user.__dbUserId;
  }
  try {
    const { Users } = cds.entities('com.sap.developers.ims');
    // Tier A: the token's sapId claim == a stored Users.sapId. Fast and common
    // for SAP-ID logins whose user_uuid matches the migrated row.
    const sapId = resolveUserSapId(user);
    if (sapId) {
      const bySapId = await SELECT.one.from(Users).columns('ID').where({ sapId });
      if (bySapId) { user.__dbUserId = bySapId.ID; return user.__dbUserId; }
    }
    // Tier B: no sapId match. The token user_uuid often is NOT the stored
    // Users.sapId for a universal SAP ID — fall back to the full tiered resolver
    // (issuer,subject link → email), the SAME path the join write uses. Without
    // this, unpinned callers (Devtoberfest Express routes) silently returned
    // null → "not joined" / 0 points even though the row exists.
    const row = await resolveUser(user);
    user.__dbUserId = row?.ID || null;
    return user.__dbUserId;
  } catch (err) {
    LOG.warn('resolveDbUserId failed', err.message);
    return null;
  }
}

// Returns the user's tutorial-level progress as two flat collections:
//   - inProgress: started but not finished, ordered by recency desc
//   - completedSlugs: tutorial slugs the user has finished (for negative filter)
// Includes mission/group completion as separate arrays so the LLM can avoid
// recommending entire collections the user has already finished.
export async function getUserProgress(user, opts = {}) {
  const dbUserId = await resolveDbUserId(user);
  if (!dbUserId) {
    return { inProgress: [], completedSlugs: [], lastCompletedSlug: null, completedMissionSlugs: [], completedGroupSlugs: [] };
  }

  const limit = Math.min(Math.max(1, opts.limit || DEFAULT_LIMIT), MAX_LIMIT);
  const { TaskRecords, Tutorials, Missions, CompletionPaths } = cds.entities('com.sap.developers.ims');

  const records = await SELECT.from(TaskRecords)
    .columns('taskLegacyId', 'taskType', 'status', 'progress', 'modifiedAt', 'completionDate', 'titleSnapshot', 'attemptNumber')
    .where({
      user_ID: dbUserId,
      taskType: { in: ['TUTORIAL', 'MISSION', 'GROUP'] }
    });

  const tutorialIds = [];
  const missionIds  = [];
  const groupIds    = [];
  for (const r of records) {
    if (r.taskType === 'TUTORIAL') tutorialIds.push(r.taskLegacyId);
    else if (r.taskType === 'MISSION') missionIds.push(r.taskLegacyId);
    else if (r.taskType === 'GROUP') groupIds.push(r.taskLegacyId);
  }

  const [tutorials, missions, groups] = await Promise.all([
    tutorialIds.length
      ? SELECT.from(Tutorials).columns('legacyId', 'slug', 'title', 'visibility').where({ legacyId: { in: tutorialIds } })
      : [],
    missionIds.length
      ? SELECT.from(Missions).columns('legacyId', 'slug', 'title').where({ legacyId: { in: missionIds } })
      : [],
    groupIds.length
      // CompletionPaths uses `name`, not `title` — alias it as `title` so the
      // downstream meta map is uniform across all three entity types.
      ? SELECT.from(CompletionPaths).columns('legacyId', 'slug', 'name as title').where({ legacyId: { in: groupIds } })
      : []
  ]);

  const canSeePreRelease = Boolean(user?.is?.('Tutorial.PreRelease'));
  const visibleTutorials = canSeePreRelease
    ? tutorials
    : tutorials.filter(t => (t.visibility ?? t.VISIBILITY) !== 'ROLE_GATED');
  const tutorialMeta = new Map(visibleTutorials.map(t => [t.legacyId, t]));
  const missionMeta  = new Map(missions.map(m => [m.legacyId, m]));
  const groupMeta    = new Map(groups.map(g => [g.legacyId, g]));

  const inProgress = [];
  const completedSlugs = [];
  const completedMissionSlugs = [];
  const completedGroupSlugs = [];

  for (const r of records) {
    const meta =
      r.taskType === 'TUTORIAL' ? tutorialMeta.get(r.taskLegacyId) :
      r.taskType === 'MISSION'  ? missionMeta.get(r.taskLegacyId)  :
      groupMeta.get(r.taskLegacyId);
    if (!meta?.slug) continue; // legacyId without a current slug → skip

    if (r.status === 'COMPLETED' || r.status === 'SUPERSEDED') {
      // Task 8 (#600): SUPERSEDED rows preserve the historical completion —
      // a user mid-attempt-2 has SUPERSEDED-from-attempt-1 + IN_PROGRESS
      // attempt-2 rows; from the LLM's perspective they have "completed"
      // the tutorial already, so surface it in completedSlugs.
      if (r.taskType === 'TUTORIAL') {
        // Capture completionDate so we can pick the most-recently-completed
        // tutorial slug downstream (recommendations rail anchor, issue #202).
        // Falls back to modifiedAt when completionDate is null on legacy rows.
        const completedAt = r.completionDate || r.modifiedAt || null;
        completedSlugs.push({ slug: meta.slug, completedAt });
      }
      else if (r.taskType === 'MISSION') completedMissionSlugs.push(meta.slug);
      else if (r.taskType === 'GROUP') completedGroupSlugs.push(meta.slug);
    } else if (r.status === 'IN_PROGRESS' && r.taskType === 'TUTORIAL') {
      inProgress.push({
        slug: meta.slug,
        title: meta.title || r.titleSnapshot || meta.slug,
        progressPercent: typeof r.progress === 'number' ? r.progress : 0,
        lastTouchedAt: r.modifiedAt || null
      });
    }
  }

  inProgress.sort((a, b) => {
    const at = a.lastTouchedAt ? new Date(a.lastTouchedAt).getTime() : 0;
    const bt = b.lastTouchedAt ? new Date(b.lastTouchedAt).getTime() : 0;
    return bt - at;
  });

  // Order completed tutorials newest-first then collapse to plain slug array
  // for backward compatibility. The newest slug is also surfaced separately as
  // lastCompletedSlug for the /browse/ recommendations rail (issue #202).
  completedSlugs.sort((a, b) => {
    const at = a.completedAt ? new Date(a.completedAt).getTime() : 0;
    const bt = b.completedAt ? new Date(b.completedAt).getTime() : 0;
    return bt - at;
  });
  const lastCompletedSlug = completedSlugs.length > 0 ? completedSlugs[0].slug : null;
  // Dedupe: a user with multiple completion attempts on the same tutorial
  // (COMPLETED + SUPERSEDED rows post-Task-8) would otherwise see the slug
  // twice in this list. The LLM only needs the as-a-set view ("has the user
  // ever completed this?"); the row-per-attempt view lives in /me/ via
  // getMyCompletedTutorials.
  const seen = new Set();
  const completedSlugList = [];
  for (const c of completedSlugs) {
    if (seen.has(c.slug)) continue;
    seen.add(c.slug);
    completedSlugList.push(c.slug);
  }

  return {
    inProgress: inProgress.slice(0, limit),
    completedSlugs: completedSlugList,
    lastCompletedSlug,
    completedMissionSlugs,
    completedGroupSlugs
  };
}

// Returns the user's completed-task history for the public /me page (both the
// Recent Activity timeline and the All Completions table). Each row is one
// TaskRecord with status in (COMPLETED, SUPERSEDED), joined with its source
// entity (Tutorials or Puzzles) by legacyId so we can render slug + title +
// tag/experience/time. Anonymous users return an empty array. Skips records
// whose legacyId no longer maps to a current slug (legacy/orphaned data).
//
// A `kind` discriminator ('tutorial' | 'puzzle') is included so the /me UI can
// build the correct URL — puzzles live at /puzzles/<slug>, tutorials at
// /tutorials/<slug>. Puzzle completions are written by PuzzleService.complete
// as taskType 'PUZZLE' (issue #644); before this they were silently excluded
// from /me because only TUTORIAL rows were queried.
//
// Task 7 (#600): SUPERSEDED rows count as historical completions. A user who
// completed a tutorial, hit "Reset progress", and completed it again sees BOTH
// completions in /me/ (sorted completionDate DESC). No dedupe — N completions
// of the same task show as N rows. attemptNumber is passed through.
export async function getMyCompletedTutorials(user) {
  const dbUserId = await resolveDbUserId(user);
  if (!dbUserId) return [];

  const { TaskRecords, Tutorials, Puzzles, Petoberfests, KttLessons } = cds.entities('com.sap.developers.ims');

  const records = await SELECT.from(TaskRecords)
    .columns('taskLegacyId', 'taskType', 'completionDate', 'modifiedAt', 'titleSnapshot', 'attemptNumber')
    .where({
      user_ID: dbUserId,
      taskType: { in: ['TUTORIAL', 'PUZZLE', 'PETOBERFEST', 'KTT_LESSON'] },
      status: { in: ['COMPLETED', 'SUPERSEDED'] }
    });
  if (records.length === 0) return [];

  const tutorialIds = [];
  const puzzleIds = [];
  const petoberfestIds = [];
  const kttIds = [];
  for (const r of records) {
    if (r.taskType === 'TUTORIAL') tutorialIds.push(r.taskLegacyId);
    else if (r.taskType === 'PUZZLE') puzzleIds.push(r.taskLegacyId);
    else if (r.taskType === 'PETOBERFEST') petoberfestIds.push(r.taskLegacyId);
    else if (r.taskType === 'KTT_LESSON') kttIds.push(r.taskLegacyId);
  }

  const [tutorials, puzzles, petoberfests, kttLessons] = await Promise.all([
    tutorialIds.length
      ? SELECT.from(Tutorials)
          .columns('legacyId', 'slug', 'title', 'primaryTag', 'experienceTag', 'averageTimeToComplete', 'visibility')
          .where({ legacyId: { in: tutorialIds } })
      : [],
    puzzleIds.length
      ? SELECT.from(Puzzles)
          .columns('legacyId', 'slug', 'title', 'primaryTag', 'experienceTag', 'averageTimeToComplete')
          .where({ legacyId: { in: puzzleIds } })
      : [],
    petoberfestIds.length
      ? SELECT.from(Petoberfests)
          .columns('legacyId', 'slug', 'title')
          .where({ legacyId: { in: petoberfestIds } })
      : [],
    kttIds.length
      ? SELECT.from(KttLessons)
          .columns('legacyId', 'slug', 'title')
          .where({ legacyId: { in: kttIds } })
      : []
  ]);

  const canSeePreRelease = Boolean(user?.is?.('Tutorial.PreRelease'));
  const visibleTutorials = canSeePreRelease
    ? tutorials
    : tutorials.filter(t => (t.visibility ?? t.VISIBILITY) !== 'ROLE_GATED');
  const tutorialMeta = new Map(visibleTutorials.map(t => [t.legacyId, t]));
  const puzzleMeta = new Map(puzzles.map(p => [p.legacyId, p]));
  const petoberfestMeta = new Map(petoberfests.map(p => [p.legacyId, p]));
  const kttMeta = new Map(kttLessons.map(k => [k.legacyId, k]));

  const rows = [];
  for (const r of records) {
    const kind = r.taskType === 'PUZZLE' ? 'puzzle'
      : r.taskType === 'PETOBERFEST' ? 'petoberfest'
      : r.taskType === 'KTT_LESSON' ? 'ktt'
      : 'tutorial';
    const meta = kind === 'puzzle'
      ? puzzleMeta.get(r.taskLegacyId)
      : kind === 'petoberfest'
      ? petoberfestMeta.get(r.taskLegacyId)
      : kind === 'ktt'
      ? kttMeta.get(r.taskLegacyId)
      : tutorialMeta.get(r.taskLegacyId);
    if (!meta?.slug) continue;
    rows.push({
      kind,
      slug: meta.slug,
      title: meta.title || r.titleSnapshot || meta.slug,
      primaryTag: meta.primaryTag || null,
      experienceTag: meta.experienceTag || null,
      averageTimeToComplete: typeof meta.averageTimeToComplete === 'number' ? meta.averageTimeToComplete : null,
      completionDate: r.completionDate || r.modifiedAt || null,
      attemptNumber: typeof r.attemptNumber === 'number' ? r.attemptNumber : 1
    });
  }

  rows.sort((a, b) => {
    const at = a.completionDate ? new Date(a.completionDate).getTime() : 0;
    const bt = b.completionDate ? new Date(b.completionDate).getTime() : 0;
    return bt - at;
  });

  return rows;
}

// Returns the user's GENUINELY-completed tasks for the Devtoberfest points gate.
//
// Distinct from getMyCompletedTutorials on purpose: the /me page counts SUPERSEDED
// rows as "ever completed" (a reset-then-recomplete still shows in the timeline —
// see Task 7, #600), but the Devtoberfest schedule must award points ONLY for
// currently-COMPLETED tutorial-level records. A user who did one step of a
// multi-step tutorial gets a taskType='TUTORIAL', status='IN_PROGRESS' row; on
// reset that row is flipped to SUPERSEDED (with its completionDate preserved).
// The SUPERSEDED-including query then mis-counts it as a completion and awards the
// activity's full points even though the tutorial was never finished (issue #2446:
// Andrei Vishnevsky showed "Scavenger Hunt – Bonus" ✓/600pts with one SUPERSEDED
// step and zero COMPLETED tutorial rows). This helper matches the
// GAMEBOARD_COMPLETION_V1 semantic: status='COMPLETED' only, tutorial-level task
// types only (no STEP). KTT_LESSON is excluded — Devtoberfest activities are
// TUTORIAL / PUZZLE / PETOBERFEST.
export async function getMyCompletedTutorialsForPoints(user) {
  const dbUserId = await resolveDbUserId(user);
  if (!dbUserId) return [];

  const { TaskRecords, Tutorials, Puzzles, Petoberfests } = cds.entities('com.sap.developers.ims');

  const records = await SELECT.from(TaskRecords)
    .columns('taskLegacyId', 'taskType', 'completionDate', 'modifiedAt', 'titleSnapshot', 'attemptNumber')
    .where({
      user_ID: dbUserId,
      taskType: { in: ['TUTORIAL', 'PUZZLE', 'PETOBERFEST'] },
      status: 'COMPLETED'
    });
  if (records.length === 0) return [];

  const tutorialIds = [];
  const puzzleIds = [];
  const petoberfestIds = [];
  for (const r of records) {
    if (r.taskType === 'TUTORIAL') tutorialIds.push(r.taskLegacyId);
    else if (r.taskType === 'PUZZLE') puzzleIds.push(r.taskLegacyId);
    else if (r.taskType === 'PETOBERFEST') petoberfestIds.push(r.taskLegacyId);
  }

  const [tutorials, puzzles, petoberfests] = await Promise.all([
    tutorialIds.length
      ? SELECT.from(Tutorials)
          .columns('legacyId', 'slug', 'title', 'primaryTag', 'experienceTag', 'averageTimeToComplete')
          .where({ legacyId: { in: tutorialIds } })
      : [],
    puzzleIds.length
      ? SELECT.from(Puzzles)
          .columns('legacyId', 'slug', 'title', 'primaryTag', 'experienceTag', 'averageTimeToComplete')
          .where({ legacyId: { in: puzzleIds } })
      : [],
    petoberfestIds.length
      ? SELECT.from(Petoberfests)
          .columns('legacyId', 'slug', 'title')
          .where({ legacyId: { in: petoberfestIds } })
      : []
  ]);

  const tutorialMeta = new Map(tutorials.map(t => [t.legacyId, t]));
  const puzzleMeta = new Map(puzzles.map(p => [p.legacyId, p]));
  const petoberfestMeta = new Map(petoberfests.map(p => [p.legacyId, p]));

  const rows = [];
  for (const r of records) {
    const kind = r.taskType === 'PUZZLE' ? 'puzzle'
      : r.taskType === 'PETOBERFEST' ? 'petoberfest'
      : 'tutorial';
    const meta = kind === 'puzzle'
      ? puzzleMeta.get(r.taskLegacyId)
      : kind === 'petoberfest'
      ? petoberfestMeta.get(r.taskLegacyId)
      : tutorialMeta.get(r.taskLegacyId);
    if (!meta?.slug) continue;
    rows.push({
      kind,
      slug: meta.slug,
      title: meta.title || r.titleSnapshot || meta.slug,
      primaryTag: meta.primaryTag || null,
      experienceTag: meta.experienceTag || null,
      averageTimeToComplete: typeof meta.averageTimeToComplete === 'number' ? meta.averageTimeToComplete : null,
      completionDate: r.completionDate || r.modifiedAt || null,
      attemptNumber: typeof r.attemptNumber === 'number' ? r.attemptNumber : 1
    });
  }

  rows.sort((a, b) => {
    const at = a.completionDate ? new Date(a.completionDate).getTime() : 0;
    const bt = b.completionDate ? new Date(b.completionDate).getTime() : 0;
    return bt - at;
  });

  return rows;
}

// Returns the user's IN_PROGRESS ("partial") tutorials for the /me Recent
// Activity timeline, so a signed-in user can resume where they left off
// (issue #2146). Shape mirrors getMyCompletedTutorials — same kind/slug/title/
// tag/time fields — but carries `progressPercent` (0-100) and `lastTouchedAt`
// (the TaskRecord modifiedAt) instead of a completionDate, since a partial has
// no completion timestamp. Rows are sorted lastTouchedAt DESC.
//
// Scope is TUTORIAL only: tutorial-level partial progress is the only
// IN_PROGRESS state _updateTutorialProgress writes. Puzzles/petoberfests are
// completion-only on /me. COMPLETED/SUPERSEDED rows are excluded here — those
// belong to getMyCompletedTutorials. Anonymous users return an empty array;
// rows whose legacyId no longer maps to a current slug are skipped.
export async function getMyInProgressTutorials(user) {
  const dbUserId = await resolveDbUserId(user);
  if (!dbUserId) return [];

  const { TaskRecords, Tutorials } = cds.entities('com.sap.developers.ims');

  const records = await SELECT.from(TaskRecords)
    .columns('taskLegacyId', 'progress', 'modifiedAt', 'titleSnapshot')
    .where({
      user_ID: dbUserId,
      taskType: 'TUTORIAL',
      status: 'IN_PROGRESS'
    });
  if (records.length === 0) return [];

  const tutorialIds = records.map(r => r.taskLegacyId);
  const tutorials = await SELECT.from(Tutorials)
    .columns('legacyId', 'slug', 'title', 'primaryTag', 'experienceTag', 'averageTimeToComplete', 'visibility')
    .where({ legacyId: { in: tutorialIds } });
  const canSeePreRelease = Boolean(user?.is?.('Tutorial.PreRelease'));
  const visibleTutorials = canSeePreRelease
    ? tutorials
    : tutorials.filter(t => (t.visibility ?? t.VISIBILITY) !== 'ROLE_GATED');
  const tutorialMeta = new Map(visibleTutorials.map(t => [t.legacyId, t]));

  const rows = [];
  for (const r of records) {
    const meta = tutorialMeta.get(r.taskLegacyId);
    if (!meta?.slug) continue;
    rows.push({
      kind: 'tutorial',
      slug: meta.slug,
      title: meta.title || r.titleSnapshot || meta.slug,
      primaryTag: meta.primaryTag || null,
      experienceTag: meta.experienceTag || null,
      averageTimeToComplete: typeof meta.averageTimeToComplete === 'number' ? meta.averageTimeToComplete : null,
      progressPercent: typeof r.progress === 'number' ? r.progress : 0,
      lastTouchedAt: r.modifiedAt || null
    });
  }

  rows.sort((a, b) => {
    const at = a.lastTouchedAt ? new Date(a.lastTouchedAt).getTime() : 0;
    const bt = b.lastTouchedAt ? new Date(b.lastTouchedAt).getTime() : 0;
    return bt - at;
  });

  return rows;
}

// Lightweight lookup used by searchTutorials annotation. Returns a Map keyed
// by `${taskType}:${slug}` → { status, progressPercent, attemptNumber }. Uses
// the same resolveDbUserId cache so the second call within a chat turn is
// cheap.
//
// Task 8 (#600): SUPERSEDED rows are filtered out — this map is consumed by
// the searchTutorials annotation which renders a per-hit badge based on the
// CURRENT user state ("in-progress", "completed", "new"). A user mid-attempt-2
// has a SUPERSEDED-from-attempt-1 row AND an IN_PROGRESS attempt-2 row; the
// hit should show as "in-progress", not "completed". Historical completions
// for the LLM live in getUserProgress.completedSlugs (which DOES include
// SUPERSEDED). Surface raw shape — callers decide what to display.
export async function getProgressLookup(user) {
  const dbUserId = await resolveDbUserId(user);
  const lookup = new Map();
  if (!dbUserId) return lookup;

  const { TaskRecords, Tutorials, Missions, CompletionPaths } = cds.entities('com.sap.developers.ims');

  const records = await SELECT.from(TaskRecords)
    .columns('taskLegacyId', 'taskType', 'status', 'progress', 'attemptNumber')
    .where({
      user_ID: dbUserId,
      taskType: { in: ['TUTORIAL', 'MISSION', 'GROUP'] },
      status: { '!=': 'SUPERSEDED' }
    });

  if (records.length === 0) return lookup;

  const byType = { TUTORIAL: [], MISSION: [], GROUP: [] };
  for (const r of records) {
    if (byType[r.taskType]) byType[r.taskType].push(r.taskLegacyId);
  }

  const [tutorials, missions, groups] = await Promise.all([
    byType.TUTORIAL.length
      ? SELECT.from(Tutorials).columns('legacyId', 'slug', 'visibility').where({ legacyId: { in: byType.TUTORIAL } })
      : [],
    byType.MISSION.length
      ? SELECT.from(Missions).columns('legacyId', 'slug').where({ legacyId: { in: byType.MISSION } })
      : [],
    byType.GROUP.length
      ? SELECT.from(CompletionPaths).columns('legacyId', 'slug').where({ legacyId: { in: byType.GROUP } })
      : []
  ]);

  const canSeePreRelease = Boolean(user?.is?.('Tutorial.PreRelease'));
  const visibleTutorials = canSeePreRelease
    ? tutorials
    : tutorials.filter(t => (t.visibility ?? t.VISIBILITY) !== 'ROLE_GATED');

  const slugByType = {
    TUTORIAL: new Map(visibleTutorials.map(t => [t.legacyId, t.slug])),
    MISSION:  new Map(missions.map(m => [m.legacyId, m.slug])),
    GROUP:    new Map(groups.map(g => [g.legacyId, g.slug]))
  };

  for (const r of records) {
    const slug = slugByType[r.taskType]?.get(r.taskLegacyId);
    if (!slug) continue;
    lookup.set(`${r.taskType}:${slug}`, {
      status: r.status,
      progressPercent: typeof r.progress === 'number' ? r.progress : 0,
      attemptNumber: typeof r.attemptNumber === 'number' ? r.attemptNumber : 1
    });
  }
  return lookup;
}
