'use strict';
// scripts/seed-naming.cjs
//
// Idempotent (re-)ingest of the SAP Naming Center catalog into NamingEntries,
// NamingTermMappings, and NamingImportRuns (issue #3384).
//
// Supports:
//   1. Reading directly from a Naming Center .xlsx export:
//        npx cds bind --exec -- node scripts/seed-naming.cjs --file D:/tmp/export_745167362143701730.xlsx --commit
//   2. Writing a compressed repo snapshot (.json.gz) from an .xlsx export:
//        node scripts/seed-naming.cjs --file D:/tmp/export_745167362143701730.xlsx --write-snapshot
//   3. Seeding from the committed snapshot when --file is omitted:
//        npx cds bind --exec -- node scripts/seed-naming.cjs --commit
//
// Flags:
//   --commit          Persist changes to DB (default is dry-run)
//   --force           Bypass contentHash skip and re-update all rows
//   --write-snapshot  Write data/naming/naming-center-snapshot.json.gz
//   --snapshot-only   Exit after writing snapshot without connecting to DB

const cds = require('@sap/cds');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const DEFAULT_SNAPSHOT = path.resolve(__dirname, '..', 'data', 'naming', 'naming-center-snapshot.json.gz');

function esm(rel) {
  return import(pathToFileURL(path.join(__dirname, '..', 'srv', 'lib', 'naming', rel)).href);
}

async function loadSource({ file, writeSnapshot }) {
  const { parseNamingWorkbook } = await esm('naming-workbook-parser.js');

  if (file) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.xlsx') {
      const parsed = await parseNamingWorkbook(file);
      if (writeSnapshot) {
        fs.mkdirSync(path.dirname(DEFAULT_SNAPSHOT), { recursive: true });
        const payload = JSON.stringify({
          generatedAt: new Date().toISOString().slice(0, 10),
          sourceFilename: path.basename(file),
          sourceSha256: parsed.sourceSha256,
          rows: parsed.rows,
        });
        const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'), { level: 9 });
        fs.writeFileSync(DEFAULT_SNAPSHOT, gz);
        console.log(`[seed-naming] wrote snapshot ${DEFAULT_SNAPSHOT} (${(gz.length / 1024 / 1024).toFixed(2)} MB, ${parsed.rows.length} rows)`);
      }
      return {
        sourceFilename: path.basename(file),
        sourceSha256: parsed.sourceSha256,
        rows: parsed.rows,
      };
    }

    // .json or .json.gz file
    const rawBuf = fs.readFileSync(file);
    const jsonText = file.endsWith('.gz')
      ? zlib.gunzipSync(rawBuf).toString('utf8')
      : rawBuf.toString('utf8');
    const doc = JSON.parse(jsonText);
    return {
      sourceFilename: doc.sourceFilename || path.basename(file),
      sourceSha256: doc.sourceSha256 || null,
      rows: doc.rows || [],
    };
  }

  if (!fs.existsSync(DEFAULT_SNAPSHOT)) {
    throw new Error(`No --file provided and snapshot not found at ${DEFAULT_SNAPSHOT}`);
  }
  const rawBuf = fs.readFileSync(DEFAULT_SNAPSHOT);
  const doc = JSON.parse(zlib.gunzipSync(rawBuf).toString('utf8'));
  return {
    sourceFilename: doc.sourceFilename || path.basename(DEFAULT_SNAPSHOT),
    sourceSha256: doc.sourceSha256 || null,
    rows: doc.rows || [],
  };
}

async function main() {
  const args = process.argv.slice(2);
  const commit = args.includes('--commit');
  const force = args.includes('--force');
  const writeSnapshot = args.includes('--write-snapshot');
  const snapshotOnly = args.includes('--snapshot-only');
  const fileIdx = args.indexOf('--file');
  const file = fileIdx >= 0 ? args[fileIdx + 1] : null;

  const { sourceFilename, sourceSha256, rows } = await loadSource({ file, writeSnapshot });
  console.log(`[seed-naming] loaded ${rows.length} rows from ${sourceFilename} (sha256=${(sourceSha256 || '').slice(0, 12)})`);

  if (snapshotOnly) return;

  const db = await cds.connect.to('db');
  if (!cds.model) cds.model = await cds.load('*');
  const linked = cds.linked(cds.model);
  const { NamingEntries, NamingTermMappings, NamingImportRuns } = linked.entities('com.sap.developers.ims');

  const { syncNamingCatalog } = await esm('naming-sync.js');
  const res = await syncNamingCatalog({
    db,
    entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
    rows,
    sourceFilename,
    sourceSha256,
    initiatedBy: process.env.USER || process.env.USERNAME || 'cli',
    commit,
    force,
  });

  console.log(
    `[seed-naming] ${commit ? 'COMMIT' : 'DRY-RUN'}${force ? ' (force)' : ''} `
    + `total=${res.totalRows} inserted=${res.insertedCount} updated=${res.updatedCount} `
    + `unchanged=${res.unchangedCount} mappings=${res.mappingsCount}`,
  );
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
