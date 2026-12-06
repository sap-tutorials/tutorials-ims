'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AUDIT_MAP } = require('./fields.cjs');

const FEEDS = [
  ['homepage_shelves.json', 'shelves', 'HomepageShelves'],
  ['verb_definitions.json', 'verbs', 'VerbDefinitions'],
  ['shelf_definitions.json', 'shelves', 'ShelfDefinitions'],
  ['channels.json', 'channels', 'Channels'],
  ['channel_collections.json', 'collections', 'ChannelCollections'],
];

function collectBuildCache(directory) {
  const candidates = [], coverage = [];
  for (const [file, list, entity] of FEEDS) {
    const filename = path.join(directory, file);
    if (!fs.existsSync(filename)) { coverage.push({ file, status: 'missing' }); continue; }
    const payload = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const rows = payload[list];
    if (!Array.isArray(rows)) throw new Error(`Expected ${list} array in ${filename}`);
    const meta = AUDIT_MAP.find(m => m.entity.endsWith(`.${entity}`));
    coverage.push({ file, entity: meta.entity, rows: rows.length, buildAt: payload.buildAt || null,
      status: 'cached-build-data', fields: meta.textFields });
    for (const row of rows) {
      for (const field of meta.textFields) {
        if (typeof row[field] !== 'string') continue;
        candidates.push({ source: 'build-cache', entity: meta.entity, key: row.ID || null,
          lookup: row.slug || row.sourceId || row.url || null, file: filename, field, value: row[field],
          context: ['title', 'name', 'label'].includes(field) ? 'label' : 'body', ownership: meta.ownership });
      }
    }
  }
  return { candidates, coverage };
}
module.exports = { collectBuildCache };
