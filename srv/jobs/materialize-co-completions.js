// srv/jobs/materialize-co-completions.js
//
// Nightly cron that rebuilds the CoCompletions table.
//
// Ports the pair-aggregation body from srv/lib/co-completion.js
// computeCoCompletions() and writes the (sourceSlug, targetSlug, score)
// tuples into the CoCompletions entity so the neighborhood handler can do
// an indexed single-slug lookup at request time instead of a ~60s scan of
// TaskRecords on every cold start.
//
// Design decisions:
//
//   - We store each undirected edge TWICE (A→B and B→A) so runtime reads
//     are a single `WHERE sourceSlug = ?` query.
//   - The cron truncates + repopulates inside one transaction. Readers see
//     the old snapshot until commit, then atomically the new one — no
//     stale-mixed-with-fresh windows for a live query.
//   - TopN cap of 20 per source: matches the runtime helper's default cap
//     (topN=10) with headroom so we don't have to re-materialize when the
//     handler experiments with slightly bigger caps.
//   - Batch insert size 500: keeps HANA transaction memory bounded even
//     for the ~1M rows we'll write at project scale.
//
// The job is registered in srv/jobs/scheduler.js:registerJobs() with a
// daily 04:33 UTC schedule (off-peak, off-minute per project convention).

import { createRequire } from 'node:module';
import cds from '@sap/cds';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
    || process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
  );
}

function getNativeCoCompletions() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.aggregateCoCompletions === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

/**
 * Test-only hook to inspect or override native addon resolution.
 * @param {(() => any) | null} [loader]
 */
export function _setNativeCoCompletionsLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeCoCompletionsActiveForTest() {
  return getNativeCoCompletions() !== null;
}

const LOG = cds.log('materialize-co-completions');
const TOP_N_STORED_PER_SLUG = 20;
const BATCH_SIZE = 500;

/**
 * Aggregate per-user tutorial completions into symmetric top-N co-completion
 * pairs (`sourceSlug`, `targetSlug`, `score`).
 *
 * Delegates to `@sap-tutorials/cap-native` off-heap compute when available and
 * not bypassed via `CAP_NATIVE_COMPUTE_BYPASS=true` or
 * `CAP_NATIVE_GUARDRAILS_BYPASS=true`; otherwise runs the pure-JS fallback.
 *
 * @param {Array<{userId: string, slug: string}>} pairRecords
 * @param {number} [topN=20]
 * @returns {Array<{sourceSlug: string, targetSlug: string, score: number}>}
 */
export function aggregateCoCompletionPairs(pairRecords, topN = TOP_N_STORED_PER_SLUG) {
  if (!Array.isArray(pairRecords) || pairRecords.length === 0) {
    return [];
  }

  const native = getNativeCoCompletions();
  if (native) {
    try {
      const res = native.aggregateCoCompletions(pairRecords, topN);
      if (Array.isArray(res)) return res;
    } catch {
      // Fall back seamlessly to JS aggregation on native failure
    }
  }

  const byUser = new Map();
  for (const r of pairRecords) {
    if (!r || r.userId == null || !r.slug) continue;
    if (!byUser.has(r.userId)) byUser.set(r.userId, new Set());
    byUser.get(r.userId).add(r.slug);
  }

  const pairCounts = new Map();
  for (const slugs of byUser.values()) {
    const arr = [...slugs];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const [a, b] = arr[i] < arr[j] ? [arr[i], arr[j]] : [arr[j], arr[i]];
        const key = `${a}\x1f${b}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }

  // For each slug, keep its top-N neighbors so writes are bounded.
  // Symmetric: an edge (A↔B) contributes to both A's neighbors and B's.
  const neighborsBySlug = new Map(); // slug -> Array<{slug, score}>
  for (const [key, score] of pairCounts) {
    const [a, b] = key.split('\x1f');
    if (!neighborsBySlug.has(a)) neighborsBySlug.set(a, []);
    if (!neighborsBySlug.has(b)) neighborsBySlug.set(b, []);
    neighborsBySlug.get(a).push({ slug: b, score });
    neighborsBySlug.get(b).push({ slug: a, score });
  }

  // Sort + cap each side to topN.
  const rowsToInsert = [];
  for (const [source, neighbors] of neighborsBySlug) {
    neighbors.sort((x, y) => y.score - x.score || x.slug.localeCompare(y.slug));
    const capped = neighbors.slice(0, topN);
    for (const n of capped) {
      rowsToInsert.push({ sourceSlug: source, targetSlug: n.slug, score: n.score });
    }
  }
  return rowsToInsert;
}

/**
 * Cron entry point. Returns a summary object for the scheduler's
 * PipelineLog record and per-job telemetry.
 */
export async function runMaterializeCoCompletions() {
  const db = await cds.connect.to('db');
  const t0 = Date.now();

  // Step 1: aggregate pairs. This is the same logic as
  // computeCoCompletions() but inlined here so we don't have to keep the
  // module's TTL cache warm through the cron path.
  const { Tutorials, TaskRecords, CoCompletions } =
    cds.entities('com.sap.developers.ims');

  const tutorials = await SELECT.from(Tutorials)
    .columns('legacyId', 'slug')
    .where(`status = 'ACTIVE' or status is null`);
  const slugById = new Map(
    tutorials.map((t) => [t.legacyId, t.slug]).filter(([, s]) => !!s),
  );

  const records = await SELECT.from(TaskRecords)
    .columns('user_ID', 'taskLegacyId')
    .where({ taskType: 'TUTORIAL', status: { in: ['COMPLETED', 'SUPERSEDED'] } });

  const distinctUsers = new Set();
  const pairRecords = [];
  for (const r of records) {
    const slug = slugById.get(r.taskLegacyId);
    if (!slug || r.user_ID == null) continue;
    const userId = String(r.user_ID);
    distinctUsers.add(userId);
    pairRecords.push({ userId, slug });
  }

  // Step 2: aggregate pairs + cap each side to TOP_N_STORED_PER_SLUG.
  const rowsToInsert = aggregateCoCompletionPairs(pairRecords, TOP_N_STORED_PER_SLUG);
  const totalPairs = rowsToInsert.length;
  const distinctPairs = new Set();
  for (const row of rowsToInsert) {
    const [a, b] = row.sourceSlug < row.targetSlug
      ? [row.sourceSlug, row.targetSlug]
      : [row.targetSlug, row.sourceSlug];
    distinctPairs.add(`${a}\x1f${b}`);
  }
  const aggregateMs = Date.now() - t0;
  LOG.info(
    `aggregated ${totalPairs} pair rows from ${records.length} records across ${distinctUsers.size} users in ${aggregateMs}ms`,
  );

  // Step 3: swap the whole table in one transaction. DELETE-then-INSERT is
  // fine here because CoCompletions has no FK references; nothing else
  // reads it during the swap (readers block on the commit).
  const writeT0 = Date.now();
  const runInTx = (fn) => (cds.context?.tx ? fn(db.tx(cds.context)) : db.tx(fn));
  await runInTx(async (tx) => {
    await tx.run(DELETE.from(CoCompletions));
    for (let i = 0; i < rowsToInsert.length; i += BATCH_SIZE) {
      const batch = rowsToInsert.slice(i, i + BATCH_SIZE);
      await tx.run(INSERT.into(CoCompletions).entries(batch));
    }
  });
  const writeMs = Date.now() - writeT0;
  LOG.info(`wrote ${totalPairs} rows in ${writeMs}ms`);

  return {
    userCount: distinctUsers.size,
    recordCount: records.length,
    pairCount: distinctPairs.size,
    rowsWritten: totalPairs,
    aggregateMs,
    writeMs,
    totalMs: Date.now() - t0,
  };
}
