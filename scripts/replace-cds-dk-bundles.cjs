'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const { REPLACEMENTS, repairDeveloperKitLock } = require('./repair-cds-dk-lock.cjs');

// npm extracts CDS DK's bundled files over ordinary lock replacements.
// Copy only the reviewed installed upstream packages, before invoking DK.
function replaceDeveloperKitBundles(root = ROOT) {
  const kit = path.join(root, 'node_modules', '@sap', 'cds-dk');
  if (!fs.existsSync(kit)) return { present: false };
  if (JSON.parse(fs.readFileSync(path.join(kit, 'package.json'), 'utf8')).version !== '10.2.1') {
    throw new Error('Review the security bundle replacement for this CDS developer kit');
  }
  const replaced = [];
  for (const [name, version] of Object.entries(REPLACEMENTS)) {
    const source = path.join(root, 'node_modules', name);
    const target = path.resolve(kit, 'node_modules', name);
    if (target !== path.join(path.resolve(root), 'node_modules', '@sap', 'cds-dk', 'node_modules', name)) {
      throw new Error('CDS DK bundle replacement escaped its expected installation directory');
    }
    if (JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version !== version) {
      throw new Error('Install the reviewed upstream ' + name + ' version before preparing CDS DK');
    }
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
      throw new Error('Refusing to replace a linked CDS DK bundle dependency');
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(source, target, { recursive: true, dereference: false });
    replaced.push(name + '@' + version);
  }
  const lockFile = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    const lock = repairDeveloperKitLock(JSON.parse(fs.readFileSync(lockFile, 'utf8')));
    fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
  }
  return { present: true, replaced };
}
if (require.main === module) console.log('[prepare-cds-dk] ' + JSON.stringify(replaceDeveloperKitBundles()));
module.exports = { replaceDeveloperKitBundles };
