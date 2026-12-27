'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
function checkDependencySecurity(root = ROOT, lockOnly = false) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  if (!lockOnly && !fs.existsSync(path.join(root, 'node_modules/@sap/cds-dk/package.json'))) {
    throw new Error('Install the pinned developer kit before preparing a build');
  }
  for (const [name, version] of Object.entries({ tar: '8.1.3', ws: '8.23.1' })) {
    const key = 'node_modules/@sap/cds-dk/node_modules/' + name;
    const entry = lock.packages[key];
    if (entry?.version !== version || entry.inBundle || !entry.resolved || !entry.integrity) {
      throw new Error('CDS DK bundled ' + name + ' regressed; run npm run fix:cds-dk-lock and verify npm ci');
    }
    const installed = path.join(root, key, 'package.json');
    if (!lockOnly && fs.existsSync(path.join(root, 'node_modules/@sap/cds-dk')) &&
        (!fs.existsSync(installed) || JSON.parse(fs.readFileSync(installed, 'utf8')).version !== version)) {
      throw new Error('Installed CDS DK ' + name + ' differs from the patched lock; run npm ci');
    }
  }
  if (!lockOnly) {
    const domutils = require('node:module').createRequire(path.join(root, 'package.json'))('domutils');
    if (typeof domutils.isTag !== 'function' || typeof domutils.hasChildren !== 'function') {
      throw new Error('Apply the reviewed domutils DOM adapter compatibility patch before building');
    }
    const glob = require('node:module').createRequire(path.join(root, 'package.json'))('glob');
    if (typeof glob !== 'function' || typeof glob.glob !== 'function' || typeof glob.sync !== 'function') {
      throw new Error('Apply the reviewed Glob callback compatibility patch before building');
    }
  }
  return { developerKit: '10.2.1', tar: '8.1.3', ws: '8.23.1', installed: !lockOnly };
}
if (require.main === module) console.log('[dependency-security] ' + JSON.stringify(checkDependencySecurity(ROOT, process.argv.includes('--lock-only'))));
module.exports = { checkDependencySecurity };
