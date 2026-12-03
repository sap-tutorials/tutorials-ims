'use strict';

// Static preflight for the separate-subaccount/separate-IAS-tenant DEV rollout.
// Only public identifiers are accepted. Passing requires a live login/access
// rehearsal afterward; this does not inspect or change BTP/IAS configuration.
const fs = require('node:fs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IAS_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.accounts\.(?:ondemand\.com|cloud\.sap)$/;

function identifier(value) {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

function issuer(value) {
  if (typeof value !== 'string' || value !== value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        url.pathname !== '/' || url.search || url.hash ||
        !IAS_HOST.test(url.hostname)) return null;
    return url.origin;
  } catch { return null; }
}

function evaluateIdentityIsolation(manifest) {
  const errors = [];
  const normalized = {};
  for (const environment of ['dev', 'prod']) {
    const source = manifest?.[environment];
    const entry = normalized[environment] = {};
    for (const field of ['subaccountId', 'xsuaaZoneId', 'loginClientId']) {
      entry[field] = identifier(source?.[field]);
      if (!entry[field]) errors.push({code:'invalid_identifier', environment, field});
    }
    entry.iasIssuer = issuer(source?.iasIssuer);
    if (!entry.iasIssuer) errors.push({code:'invalid_ias_issuer', environment, field:'iasIssuer'});
    if (environment === 'dev' && (!entry.iasIssuer || source?.iasRedirectUri !== entry.iasIssuer + '/oauth2/callback')) {
      errors.push({code:'callback_mismatch', environment, field:'iasRedirectUri'});
    }
  }
  for (const field of ['subaccountId', 'xsuaaZoneId', 'iasIssuer', 'loginClientId']) {
    if (normalized.dev[field] && normalized.dev[field] === normalized.prod[field]) {
      errors.push({code:'shared_boundary', field});
    }
  }
  return {ok:errors.length===0, policy:'separate-subaccount-and-ias-tenant', liveVerificationRequired:true, errors};
}

module.exports = {evaluateIdentityIsolation};

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/check-dev-identity-isolation.cjs <public-identity-manifest.json>');
    process.exitCode = 2;
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
      const result = evaluateIdentityIsolation(manifest);
      // Report field names only, never arbitrary input values or parser errors.
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
    } catch {
      console.error('Identity manifest could not be read as JSON; input values withheld.');
      process.exitCode = 2;
    }
  }
}
