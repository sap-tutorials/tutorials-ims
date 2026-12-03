'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkRuntime, requireBoundary } = require('./boundary.cjs');

try {
  // Validate CF bindings before AppRouter can load environment/default-env files.
  checkRuntime(process.env);
  for (const folder of new Set([__dirname, process.cwd()])) {
    for (const file of ['default-env.json', 'default-services.json', '.env']) {
      requireBoundary(!fs.existsSync(path.join(folder, file)));
    }
  }
  process.chdir(__dirname);
  require('@sap/approuter')().start();
} catch {
  console.error('Identity canary startup rejected; configuration details withheld.');
  process.exitCode = 1;
}
