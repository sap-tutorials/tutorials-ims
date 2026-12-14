// srv/lib/naming/naming-sync.js
//
// Idempotent delta upsert engine for the SAP Naming Center catalog (issue #3384).
// Used by both `scripts/seed-naming.cjs` (CLI) and `AdminService.importNamingWorkbook`
// (Admin UI upload action).
//
// Upsert discipline (mirrors srv/lib/teched/seed-core.js and scripts/seed-channels.cjs):
//   - Keyed on `requestId` (stable Naming Center ID, e.g. "16248").
//   - Skips unchanged rows when `contentHash` matches (unless `force: true`).
//   - On UPDATE, patches ONLY source-owned columns — curated overlay columns
//     (`isInLocalBundle`, `isGlossaryTerm`, `shortTooltip`, `publicDocsUrl`,
//     `concept_ID`) are preserved if already set. When `contentHash` changes,
//     stale `embedding`/`embeddingVec` values are cleared so the embedding job
//     re-embeds the updated text (unchanged rows keep their existing vectors).
//   - Rebuilds child `NamingTermMappings` for inserted and updated entries in
//     chunked batch inserts for fast SQLite and HANA execution.

import cds from '@sap/cds';
import {
  normalizeNamingRow,
  indexTrancheEntries,
  loadCuratedTrancheRegistry,
} from './naming-workbook-parser.js';

const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;

// Source-owned columns written on UPDATE (excludes curated overlay fields).
const SOURCE_OWNED_COLS = [
  'canonicalName',
  'status',
  'nameType',
  'productCategory',
  'industryLob',
  'relationships',
  'descriptors',
  'approvedAbbreviation',
  'trademark',
  'approvedDateRaw',
  'approvedAt',
  'definition',
  'formerlyKnownAs',
  'brandUrl',
  'ppmsNumber',
  'usageGuidance',
  'usageNotes',
  'namingHistory',
  'incorrectTermsRaw',
  'translatable',
  'translationNote',
  'onPriceList',
  'forbidSapPrefix',
  'forbidAbbreviation',
  'requiresLowercase',
  'contentHash',
  'ingestBatch',
];

const CHUNK_SIZE = 250;

function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

/**
 * Run idempotent delta sync of parsed Naming Center rows into `NamingEntries`,
 * `NamingTermMappings`, and `NamingImportRuns`.
 *
 * @param {object} opts
 * @param {object} opts.db              Connected CDS db service
 * @param {object} [opts.entities]      Optional { NamingEntries, NamingTermMappings, NamingImportRuns }
 * @param {Array<object>} opts.rows     Raw rows from parseNamingWorkbook() or snapshot JSON
 * @param {string} [opts.sourceFilename]
 * @param {string} [opts.sourceSha256]
 * @param {string} [opts.ingestBatch]
 * @param {string} [opts.initiatedBy]
 * @param {boolean} [opts.commit=false] Dry-run when false
 * @param {boolean} [opts.force=false]  Bypass contentHash skip when true
 * @param {Array<object>} [opts.trancheEntries]
 */
export async function syncNamingCatalog({
  db,
  entities,
  rows,
  sourceFilename = 'naming-center-export.xlsx',
  sourceSha256 = null,
  ingestBatch = new Date().toISOString().slice(0, 10),
  initiatedBy = 'cli',
  commit = false,
  force = false,
  trancheEntries,
}) {
  const resolvedEntities = entities || cds.entities('com.sap.developers.ims');
  const { NamingEntries, NamingTermMappings, NamingImportRuns } = resolvedEntities;

  const existingRows = await db.run(
    SELECT.from(NamingEntries).columns('ID', 'requestId', 'slug', 'contentHash', 'shortTooltip'),
  );
  const byRequestId = new Map(existingRows.map((r) => [String(r.requestId), r]));
  const seenSlugs = new Set(existingRows.map((r) => r.slug).filter(Boolean));
  const trancheByNewNameLower = indexTrancheEntries(trancheEntries ?? loadCuratedTrancheRegistry());

  let insertedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let mappingsCount = 0;

  const entriesToInsert = [];
  const entriesToUpdate = [];
  const entryIdsToReplaceMappings = [];
  const mappingsToInsert = [];

  const sampleAdded = [];
  const sampleUpdated = [];
  const sampleRenames = [];

  for (const rawRow of rows) {
    const prior = byRequestId.get(String(rawRow.requestId));
    const normalized = normalizeNamingRow(rawRow, {
      ingestBatch,
      seenSlugs,
      existingSlug: prior?.slug,
      trancheByNewNameLower,
    });
    if (!normalized) continue;

    const { entry, mappings } = normalized;

    if (prior) {
      if (prior.contentHash === entry.contentHash && !force) {
        unchangedCount++;
        continue;
      }
      const patch = {
        ...pick(entry, SOURCE_OWNED_COLS),
        slug: entry.slug,
        // #3446: Content changed — invalidate cached vector so the embedding
        // backfill job re-embeds the updated canonicalName/definition/formerlyKnownAs.
        embedding: null,
      };
      // Populate shortTooltip only if admin hasn't set one yet
      if (!prior.shortTooltip && entry.shortTooltip) {
        patch.shortTooltip = entry.shortTooltip;
      }
      entriesToUpdate.push({ ID: prior.ID, patch });
      entryIdsToReplaceMappings.push(prior.ID);
      for (const m of mappings) {
        mappingsToInsert.push({
          ID: cds.utils.uuid(),
          entry_ID: prior.ID,
          ...m,
        });
      }
      mappingsCount += mappings.length;
      updatedCount++;
      if (sampleUpdated.length < 15) {
        sampleUpdated.push({ requestId: entry.requestId, canonicalName: entry.canonicalName });
      }
    } else {
      const ID = cds.utils.uuid();
      entriesToInsert.push({
        ID,
        ...entry,
      });
      for (const m of mappings) {
        mappingsToInsert.push({
          ID: cds.utils.uuid(),
          entry_ID: ID,
          ...m,
        });
        if (m.kind === 'DEPRECATED_NAME' && sampleRenames.length < 15) {
          sampleRenames.push({ oldName: m.term, newName: entry.canonicalName, requestId: entry.requestId });
        }
      }
      mappingsCount += mappings.length;
      insertedCount++;
      if (sampleAdded.length < 15) {
        sampleAdded.push({ requestId: entry.requestId, canonicalName: entry.canonicalName });
      }
    }
  }

  if (commit) {
    // 1) Batch-insert new NamingEntries
    for (let i = 0; i < entriesToInsert.length; i += CHUNK_SIZE) {
      const chunk = entriesToInsert.slice(i, i + CHUNK_SIZE);
      await db.run(INSERT.into(NamingEntries).entries(chunk));
    }

    // 2) Update modified NamingEntries (preserving curated overlay columns,
    //    clearing stale embeddings so changed entries re-embed on next backfill)
    const isHanaDb = db?.kind === 'hana' || db?.options?.kind === 'hana' || db?.constructor?.name === 'HANAService';
    for (const { ID, patch } of entriesToUpdate) {
      await db.run(UPDATE(NamingEntries).set(patch).where({ ID }));
    }
    if (isHanaDb && entriesToUpdate.length > 0) {
      const updatedIds = entriesToUpdate.map((u) => u.ID);
      for (let i = 0; i < updatedIds.length; i += CHUNK_SIZE) {
        const chunk = updatedIds.slice(i, i + CHUNK_SIZE);
        const placeholders = chunk.map(() => '?').join(', ');
        await db.run(
          `UPDATE "COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES" SET "EMBEDDINGVEC" = NULL WHERE "ID" IN (${placeholders})`,
          chunk,
        );
      }
    }

    // 3) Replace child NamingTermMappings for updated entries
    for (let i = 0; i < entryIdsToReplaceMappings.length; i += CHUNK_SIZE) {
      const ids = entryIdsToReplaceMappings.slice(i, i + CHUNK_SIZE);
      await db.run(DELETE.from(NamingTermMappings).where({ entry_ID: { in: ids } }));
    }

    // 4) Batch-insert NamingTermMappings for inserted + updated entries
    for (let i = 0; i < mappingsToInsert.length; i += CHUNK_SIZE) {
      const chunk = mappingsToInsert.slice(i, i + CHUNK_SIZE);
      await db.run(INSERT.into(NamingTermMappings).entries(chunk));
    }
  }

  const summaryPayload = {
    sampleAdded,
    sampleUpdated,
    sampleRenames,
  };
  const summaryJson = JSON.stringify(summaryPayload).slice(0, 5000);

  if (commit && NamingImportRuns) {
    await db.run(
      INSERT.into(NamingImportRuns).entries({
        ID: cds.utils.uuid(),
        sourceFilename: String(sourceFilename || 'naming-center-export.xlsx').slice(0, 255),
        sourceSha256: sourceSha256 ? String(sourceSha256).slice(0, 64) : null,
        totalRows: rows.length,
        insertedCount,
        updatedCount,
        unchangedCount,
        mappingsCount,
        initiatedBy: String(initiatedBy || 'cli').slice(0, 255),
        summaryJson,
      }),
    );
  }

  return {
    sourceFilename,
    sourceSha256,
    totalRows: rows.length,
    insertedCount,
    updatedCount,
    unchangedCount,
    mappingsCount,
    dryRun: !commit,
    summary: summaryPayload,
  };
}
