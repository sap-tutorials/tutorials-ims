import cds from '@sap/cds';
import { mergeAccounts } from '../lib/account-merge.js';

// pickCanonicalRow lives in the workspace core (packages/core/resolve-db-user.js).
// Import chain:
//  1. Try @tutorials/core directly — works when the workspace symlink is fresh
//     (post-merge main) or we're inside the CF bundle.
//  2. Try the relative workspace path — works in the worktree where the symlink
//     still points at a pre-Task-2 main-repo copy that lacks pickCanonicalRow.
//  3. Fall back to the srv/lib re-export (bundle path at CF runtime).
async function loadPick() {
  for (const path of [
    '@tutorials/core/resolve-db-user.js',
    '../../packages/core/resolve-db-user.js',
    '../lib/resolve-db-user.js',
  ]) {
    try {
      const m = await import(path);
      if (typeof m.pickCanonicalRow === 'function') return m.pickCanonicalRow;
    } catch { /* try next */ }
  }
  throw new Error('pickCanonicalRow could not be loaded from any known path');
}

// Sum a user's CatGameAwards points (across all events) — used for the
// before/after delta so the dry-run report shows real point movement.
async function sumAwards(CatGameAwards, userIds) {
  if (!userIds.length) return 0;
  const rows = await SELECT.from(CatGameAwards).where({ user_ID: { in: userIds } });
  return rows.reduce((n, r) => n + (r.points ?? 0), 0);
}

// #3306: an email string match alone is not proof of one person across login
// providers. Only rows that share the SAME sapId (or both have none) AND the
// SAME provider binding set (UserIdentities.provider) may be merged here;
// cross-provider / cross-sapId duplicates need the verified /me/merge flow
// (srv/lib/account-merge-request.js).
async function partitionMergeable(UserIdentities, rows) {
  const ids = await SELECT.from(UserIdentities).columns('user_ID', 'provider').where({ user_ID: { in: rows.map((r) => r.ID) } });
  const providers = new Map();
  for (const i of ids) {
    if (!providers.has(i.user_ID)) providers.set(i.user_ID, new Set());
    providers.get(i.user_ID).add(i.provider || 'unknown');
  }
  const groups = new Map();
  for (const r of rows) {
    const sig = JSON.stringify([r.sapId || null, [...(providers.get(r.ID) ?? [])].sort()]);
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(r);
  }
  return { groups: [...groups.values()] };
}

export async function reconcileDuplicateEmails({ dryRun = true, limit } = {}) {
  const LOG = cds.log('identity-dedup');
  const { Users, UserIdentities, EventRegistrations, CatGameAwards } = cds.entities('com.sap.developers.ims');
  const pickCanonicalRow = await loadPick();

  // Clusters: emails shared by >1 Users row. lower() so case variants cluster.
  const dupEmails = await SELECT`email, count(*) as n`.from(Users)
    .where`email is not null`.groupBy('email').having`count(*) > 1`;
  const slice = limit ? dupEmails.slice(0, limit) : dupEmails;

  let merges = 0, skippedCrossProvider = 0, pointsBefore = 0, pointsAfter = 0, capTrims = 0;

  for (const { email } of slice) {
    const allRows = await SELECT.from(Users).where`lower(email) = ${String(email).toLowerCase()}`;
    if (allRows.length < 2) continue;
    const { groups } = await partitionMergeable(UserIdentities, allRows);
    const mergeable = groups.filter((g) => g.length > 1);
    skippedCrossProvider += allRows.length - mergeable.reduce((n, g) => n + g.length, 0);
    for (const rows of mergeable) {
      // Tag registration-bearing rows so pickCanonicalRow prefers them.
      for (const r of rows) {
        const reg = await SELECT.one.from(EventRegistrations).where({ user_ID: r.ID });
        r.__hasRegistration = !!reg;
      }
      const primary = pickCanonicalRow(rows);
      const secondaries = rows.filter((r) => r.ID !== primary.ID);

      // Points before = sum across ALL rows in the cluster (primary + secondaries).
      const clusterIds = rows.map((r) => r.ID);
      const before = await sumAwards(CatGameAwards, clusterIds);
      pointsBefore += before;

      if (dryRun) {
        // Dry run: report what WOULD merge, and the capped after-total we WOULD
        // land on (sum, but no event can exceed 100). Approximate the cap by
        // clamping per-event; good enough for review-grade numbers.
        merges += secondaries.length;
        const afterCapped = await projectCappedTotal(CatGameAwards, clusterIds);
        pointsAfter += afterCapped.total;
        capTrims += afterCapped.trimmed;
        continue;
      }

      for (const s of secondaries) {
        try {
          await mergeAccounts(primary.uuid, s.uuid);
          merges++;
        } catch (err) {
          // Already merged by a prior run, or bound to a verified principal —
          // neither is an auto-merge candidate; keep reconciling the rest.
          if (!['ALREADY_MERGED', 'IDENTITY_MERGE_BLOCKED'].includes(err?.code)) throw err;
          skippedCrossProvider++;
        }
      }
      // Points after = sum on the surviving primary row only.
      const after = await sumAwards(CatGameAwards, [primary.ID]);
      pointsAfter += after;
      capTrims += Math.max(0, before - after);
    }
  }

  LOG.info(`reconcile dryRun=${dryRun} clusters=${slice.length} merges=${merges} pointsBefore=${pointsBefore} pointsAfter=${pointsAfter} capTrims=${capTrims} skippedCrossProvider=${skippedCrossProvider}`);
  return { clusters: slice.length, merges, skippedCrossProvider, pointsBefore, pointsAfter, capTrims, executed: !dryRun };
}

// Dry-run helper: project the post-merge per-event total under the 100-cap,
// without mutating. Groups the cluster's awards by (event, awardDate), sums
// per day to the 5-cap, then clamps each event to 100. Returns {total, trimmed}.
async function projectCappedTotal(CatGameAwards, clusterIds) {
  if (!clusterIds.length) return { total: 0, trimmed: 0 };
  const rows = await SELECT.from(CatGameAwards).where({ user_ID: { in: clusterIds } });
  const DAILY = 5, EVENT_CAP = 100;
  const rawByEvent = {};       // event → sum of raw points
  const perDay = {};           // `${event}|${day}` → summed-then-daily-capped
  for (const r of rows) {
    rawByEvent[r.event_ID] = (rawByEvent[r.event_ID] ?? 0) + (r.points ?? 0);
    const k = `${r.event_ID}|${r.awardDate}`;
    perDay[k] = Math.min((perDay[k] ?? 0) + (r.points ?? 0), DAILY);
  }
  const cappedByEvent = {};
  for (const [k, pts] of Object.entries(perDay)) {
    const ev = k.split('|')[0];
    cappedByEvent[ev] = (cappedByEvent[ev] ?? 0) + pts;
  }
  let total = 0, trimmed = 0;
  for (const ev of Object.keys(cappedByEvent)) {
    const capped = Math.min(cappedByEvent[ev], EVENT_CAP);
    total += capped;
    trimmed += (rawByEvent[ev] ?? 0) - capped;
  }
  return { total, trimmed };
}
