#!/usr/bin/env node
// scripts/seed-secrets.cjs
//
// Seed the Secrets HANA entity with the known tracked-secret registry.
// Run via: npx cds bind --exec -- node scripts/seed-secrets.cjs [--commit] [--sync-metadata] [--keys K1,K2]
//
// Safe-by-default: WITHOUT --commit this script is a dry-run — it only
// reports which rows would be inserted/patched and which are already in
// sync. Use --commit to actually write. Idempotent on `key`, so re-running
// is safe even after admin edits.
//
// Two write modes:
//   1) INSERT new rows for keys missing from the table (default behaviour).
//   2) PATCH metadata drift on existing rows (opt-in via --sync-metadata).
//      Optionally scope the patch to specific keys with
//      `--sync-metadata --keys FOO,BAR` so an unrelated admin-UI edit on
//      key BAZ isn't trampled by a targeted sync of FOO + BAR.
//
// Drift is detected unconditionally and surfaced in the dry-run output as
// an early warning. Without --sync-metadata, existing rows are NEVER
// modified — admin-UI edits to description / rotation* fields are
// preserved. Pass --sync-metadata when this file is the intended source of
// truth (e.g. a PR changes the runtime contract and updates the
// description here; rerun with `--commit --sync-metadata` to propagate to
// DEV / QA / PROD).
//
// Values (in credstore, not HANA) and admin-owned timestamps
// (lastRotatedAt, expiresAt) are NEVER touched by this script regardless
// of flags.
//
// The Secrets CSV seed (db/data/com.sap.developers.ims-Secrets.csv) is
// intentionally empty to avoid HDI clobbering admin-edited rows on every
// deploy. This script is the one-shot bootstrap for any environment
// (DEV / QA / PROD) where the Secrets table is empty.
//
// Add NEW tracked secrets via:
//   1) Admin UI at /admin-ui/#secrets-display, OR
//   2) Edit scripts/lib/credential-registry.cjs + re-run with --commit
//
// Note: this script SEEDS the metadata rows (key, description, rotation
// owner). It does NOT set the secret VALUES — those go in via the admin
// UI's "Set Value" / "Rotate" controls, which write to the BTP Credential
// Store (not HANA).

const cds = require('@sap/cds');

const { CREDENTIAL_REGISTRY, INITIAL_SECRETS, seedRecord, parseSeedFlags, seedCommitCommand } = require('./lib/credential-registry.cjs');

function showBinding() {
  // cds.env.requires.db gets the resolved binding (HANA when cds bind --exec'd,
  // sqlite for local dev, etc.). We print just enough to confirm the operator
  // is pointing at the right environment before committing writes.
  const dbReq = cds.env.requires?.db ?? {};
  const kind = dbReq.kind ?? '(unknown)';
  const creds = dbReq.credentials ?? {};
  const url = creds.url ?? creds.host ?? '(no host)';
  const schema = creds.schema ?? creds.user ?? '(default)';
  console.log('────────────────────────────────────────────────────────────');
  console.log(`DB binding:  kind=${kind}`);
  console.log(`             host/url=${url}`);
  console.log(`             schema=${schema}`);
  console.log('────────────────────────────────────────────────────────────');
}

async function main() {
  // Validate scope before connecting to any database. A malformed scope must
  // never fall back to inserting the default registry.
  const options = parseSeedFlags(process.argv.slice(2));
  const { commit, syncMetadata, keysFilter } = options;

  // Per [[feedback_cds_entities_runtime_only]], `cds.entities(...)` can be
  // undefined in plain CJS scripts even after `cds bind --exec` has wired the
  // DB binding. We don't fight it — use raw SQL like the other one-shots
  // (setup-dev-data.cjs, repair-mixed-case-tutorial-duplicates.cjs). The HANA
  // table name follows the namespace-to-uppercase-underscore convention.
  const db = await cds.connect.to('db');
  showBinding();

  const TABLE = 'COM_SAP_DEVELOPERS_IMS_SECRETS';
  // HANA quotes "KEY" because it's a reserved word. The column name itself is
  // just KEY (no trailing underscore — that would only happen if the CSV/CDS
  // escape strategy added one; CAP's HANA emitter uses bare quoted "KEY").
  // Pull the full metadata row (not just the key) so we can detect drift
  // between the registry above and the seeded rows on this environment.
  const existing = await db.run(
    `SELECT "KEY", "DESCRIPTION", "KIND", "ROTATIONOWNER", "ROTATIONDOCSURL", "EXPIRESAT" FROM ${TABLE}`,
  );
  const existingByKey = new Map(existing.map(r => [r.KEY, r]));
  // Explicit --keys opts into newly discovered/optional aliases too, without
  // inserting unrelated rows or falsely alarming on inactive features.
  const registry = keysFilter ? CREDENTIAL_REGISTRY.filter(s => keysFilter.has(s.key)).map(seedRecord) : INITIAL_SECRETS;
  const toInsert = registry.filter(s => !existingByKey.has(s.key));
  const alreadyPresent = registry.filter(s => existingByKey.has(s.key));

  // #796 — reconcile description / kind / rotation metadata drift. Detected
  // unconditionally so the dry-run report surfaces drift (early-warning),
  // but only APPLIED when --sync-metadata is passed alongside --commit. This
  // preserves the original INSERT-only semantics for re-runs — admins can
  // edit description / rotation fields in the UI and a vanilla
  // `seed-secrets.cjs --commit` won't trample those edits. Use
  // `--sync-metadata --commit` when this file is the intended source of
  // truth (e.g. a runtime contract changed and the description here was
  // updated in the same PR).
  //
  // Values live in credstore (not in this row) and lastRotatedAt /
  // expiresAt are admin-owned — neither is ever touched by this script.
  const SYNCABLE_FIELDS = [
    { reg: 'description',     col: 'DESCRIPTION' },
    { reg: 'kind',            col: 'KIND' },
    { reg: 'rotationOwner',   col: 'ROTATIONOWNER' },
    { reg: 'rotationDocsUrl', col: 'ROTATIONDOCSURL' },
  ];
  const drifted = [];
  for (const s of alreadyPresent) {
    const row = existingByKey.get(s.key);
    const diff = SYNCABLE_FIELDS.filter(f => (row[f.col] ?? '') !== (s[f.reg] ?? ''));
    if (diff.length > 0) {
      drifted.push({ secret: s, fields: diff });
    }
  }
  const toUpdate = syncMetadata
    ? (keysFilter ? drifted.filter(d => keysFilter.has(d.secret.key)) : drifted)
    : [];

  if (alreadyPresent.length > 0) {
    console.log(`\nAlready present (${alreadyPresent.length}/${registry.length} selected):`);
    alreadyPresent.forEach(s => {
      const drift = drifted.find(u => u.secret.key === s.key);
      if (drift) {
        console.log(`  ~ ${s.key.padEnd(36)} (metadata drift in: ${drift.fields.map(d => d.reg).join(', ')})`);
      } else {
        console.log(`  ✓ ${s.key}`);
      }
    });
  }

  // Surface drift even when --sync-metadata is off, so a vanilla run still
  // tells you the registry has diverged from the DB — early-warning only,
  // no action taken without the explicit flag.
  if (drifted.length > 0 && !syncMetadata) {
    console.log(`\n${drifted.length} row(s) have metadata drift from this file's registry.`);
    console.log('Drift is NOT applied by default (preserves admin-UI edits).');
    console.log('Pass --sync-metadata to overwrite description / kind / rotation*');
    console.log('with the registry values above (values + lastRotatedAt / expiresAt');
    console.log('are never touched, regardless of flags).');
  }

  if (toInsert.length === 0 && toUpdate.length === 0) {
    console.log(`\nNothing to write — ${toInsert.length === 0 ? 'all known secrets present' : ''}${toInsert.length === 0 && drifted.length === 0 ? ' and in sync' : ''}.`);
    return;
  }

  if (toInsert.length > 0) {
    console.log(`\nWould insert ${toInsert.length} row(s):`);
    toInsert.forEach(s => console.log(`  + ${s.key.padEnd(36)} kind=${s.kind}`));
  }
  if (toUpdate.length > 0) {
    console.log(`\nWould patch ${toUpdate.length} row(s) (metadata-only — no values touched):`);
    toUpdate.forEach(u => console.log(`  ~ ${u.secret.key.padEnd(36)} fields: ${u.fields.map(d => d.reg).join(', ')}`));
  }

  if (!commit) {
    console.log('\nDry-run mode — no rows written.');
    console.log('Re-run with --commit to actually apply:');
    console.log('  ' + seedCommitCommand(options));
    return;
  }

  // Raw-SQL INSERT (see comment above on cds.entities-not-callable). Generate
  // UUIDs explicitly since cuid's auto-fill only fires through CDS QL.
  // managed-aspect timestamps default to NULL when omitted — first admin write
  // (set/rotate/clear value) updates lastRotatedAt + modifiedAt, which is
  // exactly the audit story we want anyway.
  const { randomUUID } = require('node:crypto');
  for (const s of toInsert) {
    await db.run(
      `INSERT INTO ${TABLE} ("ID", "KEY", "DESCRIPTION", "KIND", "ROTATIONOWNER", "ROTATIONDOCSURL", "EXPIRESAT")
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), s.key, s.description, s.kind, s.rotationOwner, s.rotationDocsUrl, s.expiresAt],
    );
  }

  // #796 — apply metadata drift updates only when --sync-metadata opt-in. The
  // value lives in credstore (not in this row); lastRotatedAt + expiresAt are
  // admin-owned (set via the UI when the value is rotated). Neither is
  // touched here.
  for (const { secret: s } of toUpdate) {
    await db.run(
      `UPDATE ${TABLE} SET "DESCRIPTION" = ?, "KIND" = ?, "ROTATIONOWNER" = ?, "ROTATIONDOCSURL" = ? WHERE "KEY" = ?`,
      [s.description, s.kind, s.rotationOwner, s.rotationDocsUrl, s.key],
    );
  }

  if (toInsert.length > 0) {
    console.log(`\nInserted ${toInsert.length} new tracked secrets.`);
  }
  if (toUpdate.length > 0) {
    console.log(`Patched ${toUpdate.length} existing row(s) — metadata-only, values unchanged.`);
  }
  console.log('Next: visit /admin-ui/#secrets-display to set each row\'s value');
  console.log('and (optionally) expiresAt + lastRotatedAt. The daily 04:11 UTC');
  console.log('expiry-check cron surfaces warnings via the bell-icon popover.');
}

main()
  .catch(err => { console.error('Seed failed:', err.message); process.exit(1); })
  .finally(() => process.exit(0));
