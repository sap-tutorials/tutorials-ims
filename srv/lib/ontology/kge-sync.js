// srv/lib/ontology/kge-sync.js
// Shared HANA Cloud KGE TBox named-graph synchronization helper (#3473).
//
// Rules enforced:
//   - Never issues CREATE GRAPH / DROP GRAPH DDL (unsupported on HANA Cloud KGE).
//   - Uses BOOTSTRAP_TRIPLE → kgGraphClear → batched kgGraphInsert (DEFINER #OO).
//   - Deterministically skolemizes blank nodes to `<graphIri#_bn_<n>>` before
//     splitting into 2,000-triple batches so SHACL sh:PropertyShape blank nodes
//     never fragment across batch boundaries.
//   - Retries once on transient KGE failure before returning `{ synced: false, error }`.

import { serializeNTriples } from './core.js';
import { kgGraphClear, kgGraphInsert } from '../kg-sparql-client.js';
import { BOOTSTRAP_TRIPLE } from '../kg-graph-rebuild.js';

export const NT_BATCH_SIZE = 2000;

export function isHanaDb(db) {
  return Boolean(
    db && (
      db.kind === 'hana' ||
      db.options?.kind === 'hana' ||
      db.constructor?.name === 'HANAService'
    )
  );
}

/**
 * Ensure a HANA Cloud KGE named graph exists under the HDI object-owner (#OO).
 *
 * HANA Cloud KGE rejects implicit graph creation via `INSERT DATA` under
 * `@cap-js/hana`'s default session settings (`AUTOCOMMIT = OFF`,
 * `AUTOCOMMIT DDL = ON`) with:
 *   "Implicit graph creation is not allowed when AUTOCOMMIT is OFF and AUTOCOMMIT DDL is ON"
 *
 * Running the bootstrap `KG_GRAPH_INSERT` inside an isolated `db.tx(...)` after
 * `SET TRANSACTION AUTOCOMMIT DDL OFF` allows implicit graph creation while
 * preserving `SQL SECURITY DEFINER` (#OO) graph ownership (#3503).
 */
export async function bootstrapKgeNamedGraph({ db, graphIri }) {
  if (typeof db?.tx === 'function') {
    await db.tx(async (tx) => {
      await tx.run('SET TRANSACTION AUTOCOMMIT DDL OFF');
      await kgGraphInsert({ db: tx, graphIri, triples: BOOTSTRAP_TRIPLE });
    });
    return;
  }
  await kgGraphInsert({ db, graphIri, triples: BOOTSTRAP_TRIPLE });
}

async function runSyncOnce({ db, graphIri, lines }) {
  // 1) Bootstrap triple guarantees named graph exists before CLEAR GRAPH
  await bootstrapKgeNamedGraph({ db, graphIri });
  // 2) Clear prior TBox triples
  await kgGraphClear({ db, graphIri });
  // 3) Insert fresh skolemized N-Triples in bounded batches
  for (let i = 0; i < lines.length; i += NT_BATCH_SIZE) {
    const batch = lines.slice(i, i + NT_BATCH_SIZE).join('\n');
    await kgGraphInsert({ db, graphIri, triples: batch });
  }
}

/**
 * Sync an N3.Store to a HANA KGE TBox named graph.
 *
 * @param {object} opts
 * @param {object} opts.db
 * @param {string} opts.graphIri
 * @param {object} opts.store     — N3.Store
 * @param {object} [opts.log]
 * @param {boolean} [opts.throwOnError=false] — when false (default), catches after retry and returns `{ synced: false, error }`
 * @returns {Promise<{ synced: boolean, tripleCount?: number, reason?: string, error?: string }>}
 */
export async function syncTboxToHanaKge({ db, graphIri, store, log, throwOnError = false } = {}) {
  if (!isHanaDb(db)) {
    return { synced: false, reason: 'non-hana-db' };
  }
  const nt = serializeNTriples(store, { skolemBaseIri: graphIri });
  const lines = nt ? nt.split('\n').filter(Boolean) : [];

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await runSyncOnce({ db, graphIri, lines });
      log?.info?.(`[ontology] synced ${lines.length} triples to HANA KGE <${graphIri}> (attempt ${attempt})`);
      return { synced: true, tripleCount: lines.length };
    } catch (err) {
      lastErr = err;
      log?.warn?.(`[ontology] KGE sync attempt ${attempt} for <${graphIri}> failed: ${err?.message || err}`);
    }
  }

  if (throwOnError) throw lastErr;
  log?.error?.(`[ontology] KGE sync failed for <${graphIri}> after retries; CDS remains source of truth: ${lastErr?.message || lastErr}`);
  return { synced: false, reason: 'kge-error', error: lastErr?.message || String(lastErr) };
}
