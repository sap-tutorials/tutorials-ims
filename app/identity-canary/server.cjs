'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkRuntime, requireBoundary } = require('./boundary.cjs');

try {
  // Validate CF bindings before AppRouter can load environment/default-env files.
  checkRuntime(process.env, 'router');
  for (const folder of new Set([__dirname, process.cwd()])) {
    for (const file of ['default-env.json', 'default-services.json', '.env']) {
      requireBoundary(!fs.existsSync(path.join(folder, file)));
    }
  }
  process.chdir(__dirname);
  const { XsuaaService } = require('@sap/xssec');
  const { readGrants } = require('./authorization-policy.cjs');
  const { authorizationGuard } = require('./authorization-middleware.cjs');
  readGrants(process.env.CANARY_GRANTS_JSON);
  const binding = JSON.parse(process.env.VCAP_SERVICES).xsuaa[0];
  const ar = require('@sap/approuter')();
  ar.beforeRequestHandler.use(authorizationGuard({ service: new XsuaaService(binding.credentials), router: true }));
  ar.start();
} catch {
  console.error('Identity canary startup rejected; configuration details withheld.');
  process.exitCode = 1;
}
