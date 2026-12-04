'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AUDIT_MAP } = require('./fields.cjs');
const { propose, registry } = require('./policy.cjs');

function validateMap(model) {
  for (const meta of AUDIT_MAP) {
    const entity = model.definitions[meta.entity];
    if (!entity || !entity.elements[meta.keyField]?.key) throw new Error(`Missing entity/key: ${meta.entity}.${meta.keyField}`);
    for (const field of meta.textFields) {
      if (!['cds.String', 'cds.LargeString'].includes(entity.elements[field]?.type)) {
        throw new Error(`Missing or non-text field: ${meta.entity}.${field}`);
      }
    }
  }
}

async function materialize(value) {
  if (value == null || typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (value[Symbol.asyncIterator]) {
    const chunks = [];
    for await (const chunk of value) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Unsupported text/LOB result; export aborted rather than omitting content.');
}

async function collectCandidates(model, readRows, readLargeText, progress = () => {}, selectedEntities, readLargeTextField) {
  validateMap(model);
  const candidates = [], coverage = [];
  for (const meta of AUDIT_MAP) {
    const elements = model.definitions[meta.entity].elements;
    if (selectedEntities && !selectedEntities.has(meta.entity.split('.').at(-1))) {
      coverage.push({ entity: meta.entity, status: 'not selected', rows: null, fields: meta.textFields, matchedFields: null, ownership: meta.ownership });
      continue;
    }
    const short = meta.textFields.filter(field => elements[field].type === 'cds.String');
    const large = meta.textFields.filter(field => elements[field].type === 'cds.LargeString');
    const rows = await readRows(meta, [meta.keyField, ...short]);
    progress(`Reading ${rows.length} rows from ${meta.entity}.`);
    const largeValues = new Map();
    if (readLargeTextField) {
      for (const field of large) {
        largeValues.set(field, await readLargeTextField(meta, field));
      }
    }
    let matchedFields = 0;
    for (const row of rows) {
      for (const field of meta.textFields) {
        // Consume a LOB immediately, separately from metadata (HANA locator lifetime).
        const value = await materialize(large.includes(field)
          ? largeValues.has(field) ? largeValues.get(field).get(row[meta.keyField])
            : await readLargeText(meta, row[meta.keyField], field)
          : row[field]);
        if (propose(value)) {
          candidates.push({ entity: meta.entity, key: row[meta.keyField], field, value,
            ownership: meta.ownership, maxLength: elements[field].length,
            context: meta.entity.endsWith('.Concepts') && field === 'name' ? 'body'
              : ['title', 'label', 'name', 'displayTitle', 'alias'].includes(field) ? 'label' : 'body' });
          matchedFields++;
        }
      }
    }
    coverage.push({ entity: meta.entity, rows: rows.length, fields: meta.textFields, matchedFields, ownership: meta.ownership });
    progress(`Completed ${meta.entity}: ${matchedFields} candidate fields.`);
  }
  return { candidates, coverage };
}

async function main() {
  const args = process.argv.slice(2);
  const out = args[0];
  const entityFlag = args.indexOf('--entities');
  const selectedEntities = entityFlag >= 0 ? new Set((args[entityFlag + 1] || '').split(',').filter(Boolean)) : null;
  if (!out || args.length !== (entityFlag >= 0 ? 3 : 1) || entityFlag >= 0 && !selectedEntities.size) {
    throw new Error('Usage: node scripts/product-naming/export.cjs <output.json> [--entities HomepageShelves,VerbDefinitions,...]');
  }
  const cds = require('@sap/cds');
  console.log('Loading the database model for a read-only display-text export.');
  // The db model avoids combining the main/QA/MCP sibling service definitions.
  const model = await cds.load('db');
  cds.model = cds.linked(model);
  const db = await cds.connect.to('db');
  try {
    const hana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
    const { SELECT } = cds.ql;
    const result = await collectCandidates(model,
      (meta, cols) => db.run(SELECT.from(meta.entity).columns(...cols)),
      async (meta, key, field) => {
        if (hana) {
          // All identifiers come from the fixed, validated map; values are bound.
          const table = meta.entity.replace(/\./g, '_').toUpperCase();
          const rows = await db.run(`SELECT "${field.toUpperCase()}" FROM "${table}" WHERE "${meta.keyField.toUpperCase()}" = ?`, [key]);
          return rows[0]?.[field.toUpperCase()];
        }
        const row = await db.run(SELECT.one.from(meta.entity).columns(field).where({ [meta.keyField]: key }));
        return row?.[field];
      }, console.log, selectedEntities, async (meta, field) => {
        if (!hana) {
          const rows = await db.run(SELECT.from(meta.entity).columns(meta.keyField, field));
          return new Map(await Promise.all(rows.map(async row => [row[meta.keyField], await materialize(row[field])])));
        }
        // Raw SQL returns/materializes HANA text without CDS QL locator expiry.
        // Read one LOB column at a time, then consume every stream before the
        // next statement. A single key lookup for every row took over ten minutes
        // on the external samples catalogue.
        const table = meta.entity.replace(/\./g, '_').toUpperCase();
        const keyCol = meta.keyField.toUpperCase();
        const fieldCol = field.toUpperCase();
        const rows = await db.run(`SELECT "${keyCol}", "${fieldCol}" FROM "${table}"`);
        const values = new Map();
        for (const row of rows) values.set(row[keyCol], await materialize(row[fieldCol]));
        return values;
      });
    const output = path.resolve(out);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify({ generatedAt: new Date().toISOString(),
      registryVersion: registry.version, databaseKind: db.options?.kind, selectedEntities: selectedEntities ? [...selectedEntities] : null, ...result }, null, 2) + '\n');
    console.log(`Exported ${result.candidates.length} candidate fields across ${result.coverage.length} entities to ${output}. No database writes.`);
  } finally { await db.disconnect(); }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { validateMap, materialize, collectCandidates };
