'use strict';

const { createSecurityContext, errors: { ValidationError } } = require('@sap/xssec');
const { routes, principalFromContext, readGrants, permits } = require('./authorization-policy.cjs');

function respond(res, status, role) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' });
  res.end(status === 503 ? 'Access verification unavailable.' :
    status === 403 && role !== 'end-user' ? 'Access denied. Authoring and administration require SAP ID sign-in and approved access.' : 'Access denied.');
}

function authorizationGuard({ service, router = false, grantSource = () => process.env.CANARY_GRANTS_JSON,
  validate = createSecurityContext, clock = Date.now }) {
  return async function guard(req, res, next) {
    const role = routes[(req.url || '').split('?')[0]];
    if (!role) return next();
    let context;
    try {
      const jwt = router ? req.session?.user?.token?.accessToken : undefined;
      // Fresh configuration per call; always validate even a router session token.
      context = await validate(service, jwt ? { jwt } : { req });
    } catch (error) {
      return respond(res, error instanceof ValidationError ? 401 : 503);
    }
    const principal = principalFromContext(context);
    if (!principal || (role !== 'end-user' && principal.origin !== 'sap.default')) return respond(res, 403, role);
    try {
      const now = clock();
      if (!permits(principal, role, readGrants(grantSource(), now), now)) return respond(res, 403, role);
    } catch { return respond(res, 503); }
    return next();
  };
}

module.exports = { authorizationGuard };
