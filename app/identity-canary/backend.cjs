'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { XsuaaService } = require('@sap/xssec');
const { checkRuntime, requireBoundary } = require('./boundary.cjs');
const { routes, readGrants } = require('./authorization-policy.cjs');
const { authorizationGuard } = require('./authorization-middleware.cjs');

const titles = { 'end-user': 'DEV access verified', author: 'DEV author access verified', admin: 'DEV administrator access verified' };

function createBackend(options) {
  const guard = authorizationGuard(options);
  return http.createServer((req, res) => {
    const route = (req.url || '').split('?')[0];
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" };
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }); return res.end(); }
    if (route === '/health') { res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }); return res.end(req.method === 'HEAD' ? undefined : '{"ready":true}'); }
    const role = routes[route];
    if (!role) { res.writeHead(404, headers); return res.end(); }
    guard(req, res, () => {
      const title = titles[role];
      const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + title +
        '</title></head><body><main><h1>' + title + '</h1><p>Your approved access is verified.</p>' +
        '<p><a href="/">Return to sign-in</a></p></main></body></html>';
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : body);
    }).catch(() => { if (!res.headersSent) res.writeHead(503, headers); res.end(); });
  });
}

function start() {
  try {
    checkRuntime(process.env, 'backend');
    for (const folder of new Set([__dirname, process.cwd()])) {
      for (const file of ['default-env.json', 'default-services.json', '.env']) requireBoundary(!fs.existsSync(path.join(folder, file)));
    }
    readGrants(process.env.CANARY_GRANTS_JSON);
    const binding = JSON.parse(process.env.VCAP_SERVICES).xsuaa[0];
    const server = createBackend({ service: new XsuaaService(binding.credentials) });
    server.listen(Number(process.env.PORT || 3000), '0.0.0.0');
  } catch { console.error('Identity canary backend startup rejected; configuration details withheld.'); process.exitCode = 1; }
}

module.exports = { createBackend };
if (require.main === module) start();
