'use strict';

// npm overrides do not replace the CDS DK's bundled tar/ws lock entries.
// Record the reviewed upstream replacements used by dependency preparation.
// npm still extracts bundled files; replace-cds-dk-bundles.cjs replaces them
// with the audited root copies before the developer kit is invoked.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const REPLACEMENTS = { tar: '8.1.3', ws: '8.23.1' };

function repairDeveloperKitLock(lock) {
  const kit = lock.packages?.['node_modules/@sap/cds-dk'];
  if (kit?.version !== '10.2.1') throw new Error('Review the CDS DK bundled-dependency repair for this developer-kit version');
  for (const [name, version] of Object.entries(REPLACEMENTS)) {
    const replacement = lock.packages['node_modules/' + name];
    if (replacement?.version !== version || !replacement.resolved || !replacement.integrity) {
      throw new Error('Resolve the reviewed published ' + name + ' replacement before repairing the CDS DK lock');
    }
    const installed = { ...replacement, inBundle: false };
    if (kit.dev) installed.dev = true; else delete installed.dev;
    lock.packages['node_modules/@sap/cds-dk/node_modules/' + name] = installed;
  }
  return lock;
}

if (require.main === module) {
  const file = path.join(ROOT, 'package-lock.json');
  const lock = repairDeveloperKitLock(JSON.parse(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, JSON.stringify(lock, null, 2) + '\n');
  console.log('CDS DK lock uses published tar 8.1.3 and ws 8.23.1; verify with npm ci and cds build.');
}

module.exports = { repairDeveloperKitLock, REPLACEMENTS };
