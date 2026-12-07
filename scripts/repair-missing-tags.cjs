#!/usr/bin/env node
/**
 * repair-missing-tags.cjs — reconcile dangling Tag references after the
 * 2026-12-07 cleanupUnusedTags() incident (#3299).
 *
 * The pre-fix job deleted Tags rows still referenced by GroupTags, MissionTags,
 * AdvocateTopics and *.primaryTagRef_ID. Tag IDs are deterministic
 * (uuidv5(String(legacyId), NAMESPACES.tag), see scripts/lib/migration-uuid-namespaces.cjs),
 * so each missing row can be rebuilt from the legacy IMS_TAG source table:
 *
 *   1. AUDIT   — collect every referenced tag ID that has no Tags row.
 *   2. RESOLVE — read IMS_TAG, derive UUIDs, keep only rows whose derived ID is missing.
 *   3. RESTORE — INSERT those rows (never UPDATE/DELETE an existing Tags row).
 *
 * Read-only by default; pass --commit to INSERT. Idempotent: a second run finds
 * 0 missing. IDs that cannot be resolved from IMS_TAG are listed for manual
 * handling (HANA point-in-time recovery or a re-import) and are never invented.
 *
 * Usage (target = current `cf target` space; PROD only via the approved path):
 *   node scripts/repair-missing-tags.cjs                       # audit + dry-run
 *   node scripts/repair-missing-tags.cjs --audit-only          # skip the IMS source
 *   node scripts/repair-missing-tags.cjs --prune [--commit]    # no source: export dangling refs to CSV (--out=<file>),
 *                                                              # then DELETE dangling link rows / NULL dangling primaryTagRef_ID
 *   node scripts/repair-missing-tags.cjs --commit              # restore
 *   --source-instance=<svc> --source-key=<key>                 # IMS source (defaults as migrate-from-hana)
 *   --source-json=<file>   rows exported from another env/backup (array of Tags rows, UPPERCASE columns:
 *                          ID, LEGACYID, NAME, SEMAPHOREID, TITLEPATH, ISACTUALTAG, ISINTERESTITEM); matched on ID; replaces IMS source
 *   --target-instance=<svc> --target-key=<key>                 # default tutorials-hana / tutorials-hana-key
 * Env overrides: IMS_HANA_CREDENTIALS / CAP_HANA_CREDENTIALS (JSON service-key credentials).
 *
 * After --commit run `scripts/backfill-tag-labels.cjs --commit` (LABEL := NAME), then
 * trigger a catalog rebuild: gh workflow run rebuild-content.yml -f mode=catalog.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const hdb = require('hdb');
const { v5: uuidv5 } = require('uuid');
const { NAMESPACES } = require('./lib/migration-uuid-namespaces.cjs');

const argv = process.argv.slice(2);
const opt = (name, dflt) => argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? dflt;
const COMMIT = argv.includes('--commit');
const AUDIT_ONLY = argv.includes('--audit-only');
const PRUNE = argv.includes('--prune');
const SOURCE_JSON = opt('source-json', null);
const T_INSTANCE = opt('target-instance', 'tutorials-hana');
const T_KEY = opt('target-key', 'tutorials-hana-key');
const S_INSTANCE = opt('source-instance', 'ims-hana-qa-container');
const S_KEY = opt('source-key', 'ims-hana-qa-container-key');

const P = 'COM_SAP_DEVELOPERS_IMS_';
// [table, column] pairs that reference Tags.ID
const REFS = [
  ['TUTORIALTAGS', 'TAG_ID'], ['GROUPTAGS', 'TAG_ID'], ['MISSIONTAGS', 'TAG_ID'], ['ADVOCATETOPICS', 'TAG_ID'],
  ...['TUTORIALS', 'MISSIONS', 'GROUPS', 'STEPS', 'CHECKPOINTS', 'PUZZLES', 'PETOBERFESTS']
    .map(t => [t, 'PRIMARYTAGREF_ID']),
];

function creds(envName, instance, key) {
  if (process.env[envName]) return JSON.parse(process.env[envName]);
  const out = execFileSync('cf', ['service-key', instance, key], { encoding: 'utf-8' });
  return JSON.parse(out.slice(out.indexOf('{'))).credentials;
}

function connect(c) {
  return new Promise((resolve, reject) => {
    const client = hdb.createClient({
      host: c.host, port: parseInt(c.port, 10), user: c.user, password: c.password,
      useTLS: true, encrypt: true,
      ...(c.certificate ? { ca: c.certificate } : {}),
      sslValidateCertificate: true,
    });
    client.connect(err => (err ? reject(err) : resolve(client)));
  });
}
const exec = (client, sql, params) => new Promise((resolve, reject) => {
  const cb = (err, rows) => (err ? reject(err) : resolve(rows));
  params ? client.exec(sql, params, cb) : client.exec(sql, cb);
});

async function main() {
  console.log(`repair-missing-tags — mode: ${COMMIT ? '--commit (will INSERT)' : 'dry-run (no writes)'}${AUDIT_ONLY ? ', audit-only' : ''}`);
  const tc = creds('CAP_HANA_CREDENTIALS', T_INSTANCE, T_KEY);
  const target = await connect(tc);
  const schema = `"${tc.schema}"`;
  console.log(`Target schema: ${tc.schema}`);

  // 1. AUDIT — dangling references per table
  const missing = new Map(); // tagId -> Set(of "TABLE.COLUMN")
  const perRef = [];
  for (const [table, col] of REFS) {
    let rows;
    try {
      rows = await exec(target,
        `SELECT DISTINCT r."${col}" AS ID, COUNT(*) AS N
           FROM ${schema}."${P}${table}" r
          WHERE r."${col}" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ${schema}."${P}TAGS" t WHERE t."ID" = r."${col}")
          GROUP BY r."${col}"`);
    } catch (e) {
      console.log(`  ⊘ ${table}.${col}: ${e.message.split('\n')[0]}`);
      continue;
    }
    const total = rows.reduce((s, r) => s + Number(r.N), 0);
    perRef.push({ ref: `${table}.${col}`, danglingRows: total, distinctMissingTags: rows.length });
    for (const r of rows) {
      if (!missing.has(r.ID)) missing.set(r.ID, new Set());
      missing.get(r.ID).add(`${table}.${col}`);
    }
  }
  console.log('\nDangling references:');
  console.table(perRef);
  console.log(`Distinct missing Tags.ID: ${missing.size}`);
  if (missing.size === 0 || AUDIT_ONLY) { target.disconnect(); return; }

  // 2b. PRUNE — tags can't be restored; the tag importer re-creates tags with NEW random IDs, so the
  // old IDs never come back. Export every dangling reference to CSV (so nothing is lost), then
  // DELETE dangling link rows and NULL dangling primaryTagRef_ID. Never touches Tags.
  if (PRUNE) {
    const fs = require('node:fs');
    const out = opt('out', `.migration-data/dangling-tag-refs-${tc.schema.slice(0, 6)}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`);
    const lines = ['table,column,row_json'];
    for (const [table, col] of REFS) {
      let rows;
      try {
        rows = await exec(target,
          `SELECT r.* FROM ${schema}."${P}${table}" r
            WHERE r."${col}" IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM ${schema}."${P}TAGS" t WHERE t."ID" = r."${col}")`);
      } catch (e) { continue; }
      for (const r of rows) {
        const json = JSON.stringify(r, (k, v) => (typeof v === 'string' && v.length > 200 ? v.slice(0, 200) : v));
        lines.push(`${table},${col},"${json.replace(/"/g, '""')}"`);
      }
    }
    fs.mkdirSync(require('node:path').dirname(out), { recursive: true });
    fs.writeFileSync(out, lines.join('\n') + '\n');
    console.log(`\nExported ${lines.length - 1} dangling reference row(s) to ${out}`);
    if (!COMMIT) { console.log('Dry-run complete. Re-run with --prune --commit to delete link rows / null primaryTagRef_ID.'); target.disconnect(); return; }
    for (const [table, col] of REFS) {
      const dangling = `${col}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${schema}."${P}TAGS" t WHERE t."ID" = ${schema}."${P}${table}"."${col}")`;
      const sql = col === 'TAG_ID'
        ? `DELETE FROM ${schema}."${P}${table}" WHERE "${dangling}`
        : `UPDATE ${schema}."${P}${table}" SET "${col}" = NULL WHERE "${dangling}`;
      try {
        const n = await exec(target, sql);
        console.log(`  ${col === 'TAG_ID' ? 'deleted' : 'nulled '} ${n} row(s) in ${table}`);
      } catch (e) { console.log(`  ⊘ ${table}: ${e.message.split('\n')[0]}`); }
    }
    target.disconnect();
    return;
  }

  // 2. RESOLVE — derive UUIDs from the legacy IMS_TAG source
  const restore = [];
  const seen = new Set();
  if (SOURCE_JSON) {
    const rows = JSON.parse(require('node:fs').readFileSync(SOURCE_JSON, 'utf-8'));
    console.log(`Read ${rows.length} rows from ${SOURCE_JSON}`);
    for (const r of rows) {
      if (!missing.has(r.ID)) continue;
      restore.push({
        id: r.ID,
        r: {
          ID: r.LEGACYID, NAME: r.NAME, SEMAPHORE_ID: r.SEMAPHOREID, TITLE_PATH: r.TITLEPATH,
          IS_ACTUAL_TAG: r.ISACTUALTAG, IS_INTEREST_ITEM: r.ISINTERESTITEM,
        },
      });
      seen.add(r.ID);
    }
  } else {
    const sc = creds('IMS_HANA_CREDENTIALS', S_INSTANCE, S_KEY);
    const source = await connect(sc);
    const S = `"${sc.schema || 'IMSDBUSER'}"`;
    const srcRows = await exec(source,
      `SELECT "ID","NAME","SEMAPHORE_ID","TITLE_PATH","IS_ACTUAL_TAG","IS_INTEREST_ITEM" FROM ${S}."IMS_TAG"`);
    source.disconnect();
    console.log(`Read ${srcRows.length} rows from IMS_TAG`);
    for (const r of srcRows) {
      const id = uuidv5(String(r.ID), NAMESPACES.tag);
      if (missing.has(id)) { restore.push({ id, r }); seen.add(id); }
    }
  }
  const unresolved = [...missing.keys()].filter(id => !seen.has(id));
  console.log(`Resolvable from source: ${restore.length}; unresolved: ${unresolved.length}`);
  for (const id of unresolved) console.log(`  UNRESOLVED ${id}  used by: ${[...missing.get(id)].join(', ')}`);
  for (const { id, r } of restore.slice(0, 15)) console.log(`  restore ${id}  legacy=${r.ID}  name='${r.NAME}'`);
  if (restore.length > 15) console.log(`  …and ${restore.length - 15} more`);

  if (!COMMIT) { console.log('\nDry-run complete. Re-run with --commit to INSERT.'); target.disconnect(); return; }

  // 3. RESTORE — INSERT only (NOT EXISTS guard keeps it idempotent / never overwrites)
  const trunc = (s) => (s == null ? null : String(s).slice(0, 255));
  let inserted = 0;
  for (const { id, r } of restore) {
    const n = await exec(target,
      `INSERT INTO ${schema}."${P}TAGS" ("ID","LEGACYID","NAME","SEMAPHOREID","TITLEPATH","ISACTUALTAG","ISINTERESTITEM")
       SELECT ?,?,?,?,?,?,? FROM DUMMY
        WHERE NOT EXISTS (SELECT 1 FROM ${schema}."${P}TAGS" WHERE "ID" = ?)`,
      [id, r.ID, trunc(r.NAME), trunc(r.SEMAPHORE_ID), trunc(r.TITLE_PATH),
        r.IS_ACTUAL_TAG === 1 || r.IS_ACTUAL_TAG === true,
        r.IS_INTEREST_ITEM === 1 || r.IS_INTEREST_ITEM === true, id]);
    inserted += typeof n === 'number' ? n : 1;
  }
  console.log(`\nInserted ${inserted} Tags row(s) (expected ${restore.length}). Re-run to confirm 0 missing.`);
  target.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('FAILED:', e.message); process.exit(1); });
