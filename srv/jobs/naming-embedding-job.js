// srv/jobs/naming-embedding-job.js
//
// Issue #3446: Embedding backfill for SAP Naming Center entries (`NamingEntries`).
//
// Architecture (follows the #2810 forward rule in docs/developers/operations/hana-aicore-embeddings.md):
//   - On HANA: defaults to DB-native `VECTOR_EMBEDDING(?, 'DOCUMENT', '<model>', TUTORIALS_AICORE)`
//     directly over the bounded NVARCHAR public-safe text — no Node→AI Core round-trip.
//     If `TUTORIALS_AICORE` is unavailable on a given HANA environment, falls back cleanly
//     to the Node `@sap-ai-sdk/foundation-models` client + `TO_REAL_VECTOR(?)` so backfills
//     never hard-stall.
//   - On SQLite (unit tests): embeds via the shared Node `embed()` client (injectable via
//     `_setTestEmbedClient`) and writes the Float32-LE BLOB into `NamingEntries.embedding`.
//
// Visibility boundary (non-negotiable):
//   ONLY public-safe fields (`canonicalName`, `approvedAbbreviation`, `nameType`,
//   `productCategory`, `descriptors`, `formerlyKnownAs`, `definition`) are included
//   in the embedded text. Author-only fields (`usageGuidance`, `usageNotes`,
//   `incorrectTermsRaw`, `namingHistory`, `brandUrl`, `ppmsNumber`, `translationNote`)
//   are NEVER embedded so public semantic search cannot leak internal brand rules.

import cds from '@sap/cds';
import { embed as defaultEmbed } from '../lib/embedding-client.js';
import { resolveEmbeddingSettings } from '../lib/chat-settings-resolver.js';

const { SELECT, UPDATE } = cds.ql;

const LOG = cds.log('naming-embedding');
const HANA_TABLE = 'COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES';
const DIMS = 1536;
const BYTES_PER_FLOAT = 4;
const NODE_BATCH_SIZE = 100;
const DB_NATIVE_BATCH_SIZE = 25;
const DEFAULT_BATCH_LIMIT = 2000;
const MAX_EMBED_TEXT_LEN = 4800;

const _testState = (globalThis[Symbol.for('ims.namingEmbedding.testState')] ??= {
  embedFn: null,
});

/** Test-only seam: inject a fake Node embed() client returning Float32Array[]. */
export function _setTestEmbedClient(fn) {
  _testState.embedFn = fn;
}

/** Test-only seam: reset injected test state. */
export function _resetForTest() {
  _testState.embedFn = null;
}

function getEmbedFn() {
  return _testState.embedFn || defaultEmbed;
}

function isHana(db) {
  return db?.kind === 'hana' || db?.options?.kind === 'hana' || db?.constructor?.name === 'HANAService';
}

function encodeBlob(vec) {
  const buf = Buffer.alloc(vec.length * BYTES_PER_FLOAT);
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i], i * BYTES_PER_FLOAT);
  return buf;
}

function hanaVecStr(vec) {
  return '[' + Array.from(vec, (x) => Number(x).toFixed(6)).join(',') + ']';
}

function parseArrayField(val) {
  if (Array.isArray(val)) return val.filter(Boolean).map(String);
  let str = val;
  if (Buffer.isBuffer(val)) {
    str = val.toString('utf8');
  } else if (val instanceof Uint8Array) {
    str = Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('utf8');
  }
  if (typeof str === 'string' && str.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Resolve the HANA AI Core model+version string for `VECTOR_EMBEDDING`
 * (e.g. `text-embedding-3-small` → `text-embedding-3-small.1`).
 * Strictly allowlisted to safe identifier characters because HANA requires a
 * SQL string literal for the model argument.
 */
export function resolveHanaEmbeddingModel(baseModel) {
  const raw = String(process.env.NAMING_HANA_EMBEDDING_MODEL || baseModel || 'text-embedding-3-small').trim();
  const versioned = /\.\d+$/.test(raw) ? raw : `${raw}.1`;
  if (!/^[A-Za-z0-9._-]+$/.test(versioned)) {
    return 'text-embedding-3-small.1';
  }
  return versioned;
}

/**
 * Resolve the HANA remote source identifier (`TUTORIALS_AICORE` by default).
 * Strictly allowlisted because HANA requires an unquoted/quoted identifier.
 */
export function resolveHanaRemoteSource() {
  const raw = String(process.env.NAMING_EMBEDDING_REMOTE_SOURCE || 'TUTORIALS_AICORE').trim().toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(raw)) return 'TUTORIALS_AICORE';
  return raw;
}

/**
 * Compose the public-safe embedding document for a single `NamingEntries` row.
 *
 * Includes `formerlyKnownAs` and `approvedAbbreviation` alongside `canonicalName`
 * and `definition` so semantic search matches bidirectionally between old names,
 * abbreviations, and current canonical names.
 *
 * Strictly excludes author-only columns (`usageGuidance`, `usageNotes`,
 * `incorrectTermsRaw`, `namingHistory`, `brandUrl`, `ppmsNumber`, `translationNote`).
 */
export function buildNamingEmbeddingText(entry) {
  if (!entry) return '';
  const name = String(entry.canonicalName ?? entry.CANONICALNAME ?? '').trim();
  if (!name) return '';

  const abbr = String(entry.approvedAbbreviation ?? entry.APPROVEDABBREVIATION ?? '').trim();
  const nameType = String(entry.nameType ?? entry.NAMETYPE ?? '').trim();
  const category = String(entry.productCategory ?? entry.PRODUCTCATEGORY ?? '').trim();
  const descriptors = String(entry.descriptors ?? entry.DESCRIPTORS ?? '').trim();
  const former = parseArrayField(entry.formerlyKnownAs ?? entry.FORMERLYKNOWNAS);
  const definition = String(entry.definition ?? entry.DEFINITION ?? '').trim();

  const header = abbr && abbr.toLowerCase() !== name.toLowerCase()
    ? `${name} (${abbr})`
    : name;

  const metaParts = [];
  if (nameType) metaParts.push(`Type: ${nameType}`);
  if (category) metaParts.push(`Category: ${category}`);
  if (descriptors && descriptors.toLowerCase() !== '(none)') {
    metaParts.push(`Descriptors: ${descriptors}`);
  }

  const lines = [header];
  if (metaParts.length > 0) lines.push(metaParts.join(' | '));
  if (former.length > 0) lines.push(`Formerly known as: ${former.join('; ')}`);
  if (definition) lines.push(definition);

  return lines.join('\n').slice(0, MAX_EMBED_TEXT_LEN).trim();
}

function normalizeRow(row) {
  return {
    ID: row.ID ?? row.id,
    canonicalName: row.canonicalName ?? row.CANONICALNAME,
    approvedAbbreviation: row.approvedAbbreviation ?? row.APPROVEDABBREVIATION,
    nameType: row.nameType ?? row.NAMETYPE,
    productCategory: row.productCategory ?? row.PRODUCTCATEGORY,
    descriptors: row.descriptors ?? row.DESCRIPTORS,
    formerlyKnownAs: row.formerlyKnownAs ?? row.FORMERLYKNOWNAS,
    definition: row.definition ?? row.DEFINITION,
  };
}

/**
 * Update a chunk of rows on HANA using DB-native `VECTOR_EMBEDDING` over
 * `TUTORIALS_AICORE` in a single set-based SQL statement (`CASE "ID" ... END`).
 */
async function embedChunkDbNativeHana(db, items, hanaModel, remoteSource) {
  const caseClauses = [];
  const caseParams = [];
  const idPlaceholders = [];
  const idParams = [];

  for (const item of items) {
    // Explicit CAST(? AS NVARCHAR(5000)) so HANA can always infer the parameter
    // data type inside VECTOR_EMBEDDING(CASE ... END, ...).
    caseClauses.push('WHEN ? THEN CAST(? AS NVARCHAR(5000))');
    caseParams.push(item.ID, item.text);
    idPlaceholders.push('?');
    idParams.push(item.ID);
  }

  const sql = `
    UPDATE "${HANA_TABLE}"
    SET "EMBEDDINGVEC" = VECTOR_EMBEDDING(
      CASE "ID" ${caseClauses.join(' ')} END,
      'DOCUMENT',
      '${hanaModel}',
      ${remoteSource}
    )
    WHERE "ID" IN (${idPlaceholders.join(', ')})`;

  await db.run(sql, [...caseParams, ...idParams]);
  return items.length;
}

/**
 * Embed a chunk of rows via the Node AI Core client and write to HANA or SQLite.
 */
async function embedChunkViaNode(db, entity, items, model, hana) {
  const texts = items.map((i) => i.text);
  const vectors = await getEmbedFn()(texts, model);
  let embedded = 0;
  let failed = 0;

  for (let j = 0; j < items.length; j++) {
    const vec = vectors?.[j];
    if (!vec || vec.length !== DIMS) {
      LOG.warn(`[naming-embedding] skipped ${items[j].ID}: bad vector length ${vec?.length ?? 'null'}`);
      failed++;
      continue;
    }
    const blob = encodeBlob(vec);
    if (hana) {
      await db.run(
        `UPDATE "${HANA_TABLE}" SET "EMBEDDING" = ?, "EMBEDDINGVEC" = TO_REAL_VECTOR(?) WHERE "ID" = ?`,
        [blob, hanaVecStr(vec), items[j].ID],
      );
    } else {
      await db.run(UPDATE(entity).set({ embedding: blob }).where({ ID: items[j].ID }));
    }
    embedded++;
  }

  return { embedded, failed };
}

/**
 * Backfill embeddings for `NamingEntries` rows missing a vector (or paginated
 * across all Approved rows when `force: true` using the `afterId` keyset cursor).
 *
 * @param {string} [_logId]
 * @param {object} [opts]
 * @param {number} [opts.batchLimit=2000]  Max entries to process in this run (clamped [1, 20000]).
 * @param {boolean} [opts.force=false]     Re-embed Approved entries even if already populated (keyset-paginated via `afterId`).
 * @param {string} [opts.afterId]          Optional keyset cursor (`ID > afterId`) for multi-page `force: true` runs.
 * @param {boolean} [opts.useDbNative=true] Prefer HANA DB-native `VECTOR_EMBEDDING` on HANA.
 * @param {object} [opts.db]               Optional connected CDS db service.
 * @returns {Promise<{processed:number, embedded:number, skipped:number, failed:number, remaining:number, nextAfterId:string|null, mode:string}>}
 */
export async function runNamingEmbeddingBackfill(_logId, opts = {}) {
  const db = opts.db || (await cds.connect.to('db'));
  const { NamingEntries } = cds.entities('com.sap.developers.ims');
  if (!NamingEntries) {
    return { processed: 0, embedded: 0, skipped: 0, failed: 0, remaining: 0, nextAfterId: null, mode: 'noop' };
  }

  const batchLimit = Math.min(Math.max(Number(opts.batchLimit) || DEFAULT_BATCH_LIMIT, 1), 20000);
  const force = opts.force === true;
  const afterId = typeof opts.afterId === 'string' && opts.afterId.trim() ? opts.afterId.trim() : null;
  const hana = isHana(db);
  const { model } = await resolveEmbeddingSettings();
  const hanaModel = resolveHanaEmbeddingModel(model);
  const remoteSource = resolveHanaRemoteSource();

  let rawRows;
  if (hana) {
    const conditions = [`("STATUS" IS NULL OR "STATUS" = 'Approved')`];
    const params = [];
    if (!force) {
      conditions.push(`"EMBEDDINGVEC" IS NULL`);
    }
    if (afterId) {
      conditions.push(`"ID" > ?`);
      params.push(afterId);
    }
    const sql = `
      SELECT TOP ${batchLimit}
        "ID", "CANONICALNAME", "APPROVEDABBREVIATION", "NAMETYPE",
        "PRODUCTCATEGORY", "DESCRIPTORS",
        TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 4000)) AS "FORMERLYKNOWNAS",
        "DEFINITION"
      FROM "${HANA_TABLE}"
      WHERE ${conditions.join(' AND ')}
      ORDER BY "ID" ASC`;
    rawRows = (await db.run(sql, params)) || [];
  } else {
    let q = SELECT.from(NamingEntries)
      .columns(
        'ID',
        'canonicalName',
        'approvedAbbreviation',
        'nameType',
        'productCategory',
        'descriptors',
        'formerlyKnownAs',
        'definition',
      )
      .where`status is null or status = 'Approved'`
      .orderBy('ID asc')
      .limit(batchLimit);
    if (!force) {
      q = q.where('embedding is null');
    }
    if (afterId) {
      q = q.where({ ID: { '>': afterId } });
    }
    rawRows = (await db.run(q)) || [];
  }

  const items = [];
  let skipped = 0;
  let lastProcessedId = null;
  for (const r of rawRows) {
    const norm = normalizeRow(r);
    if (norm.ID) lastProcessedId = norm.ID;
    const text = buildNamingEmbeddingText(norm);
    if (!norm.ID || !text) {
      skipped++;
      continue;
    }
    items.push({ ID: norm.ID, text });
  }

  let embedded = 0;
  let failed = 0;
  let useDbNative = hana && opts.useDbNative !== false;
  let mode = useDbNative ? 'hana-db-native' : hana ? 'hana-node' : 'sqlite-node';

  if (useDbNative && items.length > 0) {
    for (let i = 0; i < items.length; i += DB_NATIVE_BATCH_SIZE) {
      const chunk = items.slice(i, i + DB_NATIVE_BATCH_SIZE);
      try {
        embedded += await embedChunkDbNativeHana(db, chunk, hanaModel, remoteSource);
      } catch (err) {
        LOG.warn(
          `[naming-embedding] HANA DB-native VECTOR_EMBEDDING via ${remoteSource} failed (${err.message}); falling back to Node embed() client`,
        );
        useDbNative = false;
        mode = 'hana-node-fallback';
        // Finish this chunk and all remaining items via the Node fallback path.
        const remainingItems = items.slice(i);
        for (let k = 0; k < remainingItems.length; k += NODE_BATCH_SIZE) {
          const nodeChunk = remainingItems.slice(k, k + NODE_BATCH_SIZE);
          const res = await embedChunkViaNode(db, NamingEntries, nodeChunk, model, true);
          embedded += res.embedded;
          failed += res.failed;
        }
        break;
      }
    }
  } else if (items.length > 0) {
    for (let i = 0; i < items.length; i += NODE_BATCH_SIZE) {
      const chunk = items.slice(i, i + NODE_BATCH_SIZE);
      const res = await embedChunkViaNode(db, NamingEntries, chunk, model, hana);
      embedded += res.embedded;
      failed += res.failed;
    }
  }

  // Count remaining rows still needing embeddings so callers/admins know whether
  // another pass is needed. In `force` mode, count rows past the keyset cursor
  // (`ID > lastProcessedId`) so multi-page forced re-embeds paginate cleanly.
  let remaining = 0;
  try {
    if (force) {
      if (lastProcessedId) {
        if (hana) {
          const cntRows = await db.run(
            `SELECT COUNT(*) AS "CNT" FROM "${HANA_TABLE}" WHERE "ID" > ? AND ("STATUS" IS NULL OR "STATUS" = 'Approved')`,
            [lastProcessedId],
          );
          remaining = Number(cntRows?.[0]?.CNT ?? cntRows?.[0]?.cnt ?? 0);
        } else {
          const cntRow = await db.run(
            SELECT.one.from(NamingEntries)
              .columns('count(ID) as cnt')
              .where({ ID: { '>': lastProcessedId } })
              .where`status is null or status = 'Approved'`,
          );
          remaining = Number(cntRow?.cnt ?? cntRow?.CNT ?? 0);
        }
      }
    } else if (hana) {
      const cntRows = await db.run(
        `SELECT COUNT(*) AS "CNT" FROM "${HANA_TABLE}" WHERE "EMBEDDINGVEC" IS NULL AND ("STATUS" IS NULL OR "STATUS" = 'Approved')`,
      );
      remaining = Number(cntRows?.[0]?.CNT ?? cntRows?.[0]?.cnt ?? 0);
    } else {
      const cntRow = await db.run(
        SELECT.one.from(NamingEntries)
          .columns('count(ID) as cnt')
          .where('embedding is null')
          .where`status is null or status = 'Approved'`,
      );
      remaining = Number(cntRow?.cnt ?? cntRow?.CNT ?? 0);
    }
  } catch (err) {
    LOG.warn('[naming-embedding] remaining count check failed:', err.message);
  }

  const nextAfterId = force && remaining > 0 ? lastProcessedId : null;

  LOG.info(
    `[naming-embedding] mode=${mode} processed=${rawRows.length} embedded=${embedded} skipped=${skipped} failed=${failed} remaining=${remaining} nextAfterId=${nextAfterId ?? 'null'}`,
  );
  return {
    processed: rawRows.length,
    embedded,
    skipped,
    failed,
    remaining,
    nextAfterId,
    mode,
  };
}
