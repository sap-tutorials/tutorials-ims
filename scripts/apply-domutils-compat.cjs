'use strict';

// Standalone QA/admin installs do not inherit root patch-package patches.
// Restore only the deprecated adapter exports, keeping patched v4 algorithms.
const fs = require('node:fs');
const path = require('node:path');
const COMPAT = '// Compatibility with Cheerio 1 / css-select 5\'s DOM adapter surface.\n' +
  'export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";\n';

function applyDomutilsCompat(directory = process.cwd()) {
  const modulePath = path.join(directory, 'node_modules', 'domutils');
  const metadata = JSON.parse(fs.readFileSync(path.join(modulePath, 'package.json'), 'utf8'));
  if (metadata.version !== '4.1.2') throw new Error('Review the domutils adapter compatibility patch before changing versions');
  for (const extension of ['js', 'd.ts']) {
    const file = path.join(modulePath, 'dist', 'index.' + extension);
    const exports = ['feeds', 'helpers', 'legacy', 'manipulation', 'querying', 'stringify', 'traversal']
      .map(name => `export * from "./${name}.js";\n`).join('');
    const map = `//# sourceMappingURL=index.${extension}.map`;
    const original = exports + map;
    const patched = exports + COMPAT + map;
    const actual = fs.readFileSync(file, 'utf8');
    // Published TypeScript output has no final LF; preserve that detail and
    // also accept the identical text with an LF (e.g. generated test fixtures).
    const ending = actual.endsWith('\n') ? '\n' : '';
    if (actual === patched + ending) continue;
    if (actual !== original + ending) throw new Error('Review changed upstream domutils adapter bytes before patching');
    fs.writeFileSync(file, patched + ending);
  }
  return { version: metadata.version, legacyAdapterExports: true };
}

if (require.main === module) console.log('domutils compatibility: ' + JSON.stringify(applyDomutilsCompat()));
module.exports = { applyDomutilsCompat };
