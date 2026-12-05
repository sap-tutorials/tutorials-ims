'use strict';

const { target, requireBoundary } = require('../app/identity-canary/boundary.cjs');

async function main() {
  requireBoundary(process.argv.length === 2);
  const base = 'https://' + target.host;
  const get = route => fetch(base + route, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
  const home = await get('/');
  requireBoundary(home.status === 200 && home.headers.get('cache-control')?.includes('no-store'));
  const html = await home.text();
  requireBoundary(html.includes('Tutorials DEV sign-in check') && !html.includes('DEV access verified'));
  for (const route of ['/verified.html', '/private/verified.html', '/public/../private/verified.html']) {
    const response = await get(route);
    requireBoundary(response.status === 404);
    requireBoundary(!(await response.text()).includes('DEV access verified'));
  }
  for (const route of ['/verified', '/verified?sap_idp=sap.default', '/verified?sap_idp=sap.custom,GitHub',
    '/author-check?sap_idp=sap.default', '/admin-check?sap_idp=sap.default']) {
    const response = await get(route);
    const body = await response.text();
    // AppRouter may return its browser-login bootstrap (200), or a redirect.
    requireBoundary(!body.includes('DEV access verified'));
    requireBoundary([200, 302, 303].includes(response.status));
    if (response.status === 200) {
      const bootstrap = body.match(/location="([^"]+)"/);
      requireBoundary(bootstrap && new URL(bootstrap[1]).origin === target.uaaUrl);
    }
    else {
      const location = new URL(response.headers.get('location'), base);
      requireBoundary(location.origin === target.uaaUrl);
    }
  }
  const backend = 'https://' + target.backendHost;
  const health = await fetch(backend + '/health', { signal: AbortSignal.timeout(20000) });
  requireBoundary(health.status === 200 && health.headers.get('cache-control')?.includes('no-store'));
  requireBoundary((await health.json()).ready === true);
  for (const route of ['/verified', '/author-check', '/admin-check']) {
    const response = await fetch(backend + route, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    requireBoundary(response.status === 401 && !(await response.text()).includes('access verified'));
  }
  console.log('CANARY HTTP CHECKS PASSED; authenticated role denial and login success remain required.');
}

if (require.main === module) main().catch(() => {
  console.error('CANARY HTTP CHECK FAILED; response and login details withheld.');
  process.exitCode = 1;
});
