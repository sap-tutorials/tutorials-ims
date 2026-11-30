'use strict';

const approuter = require('@sap/approuter');
const { createRedirectHandler, readConfig } = require('./redirects');

function start() {
  const config = readConfig(process.env);
  const router = approuter();
  // Public compatibility redirects run before sessions, CSRF, and login handling.
  // Authorization for the destination remains at developers.sap.com.
  router.first.use(createRedirectHandler(config));
  router.start({ workingDir: __dirname });
  return router;
}

if (require.main === module) start();

module.exports = { start };
