'use strict';

const target = Object.freeze({
  cfApi: 'https://api.cf.eu10-005.hana.ondemand.com',
  orgName: 'tutorial-system-dev',
  orgId: 'f1fc9ed0-c0fa-4524-a9a1-9b3343062cec',
  spaceName: 'identity-canary',
  spaceId: '39cd3116-ae26-4d73-945c-e9ddba580934',
  subaccountId: 'd3112154-a234-460b-bc41-b4b0aa07d037',
  uaaUrl: 'https://tutorial-system-dev.authentication.eu10.hana.ondemand.com',
  iasIssuer: 'https://al7quhru7.accounts.ondemand.com',
  appName: 'tutorials-dev-identity-canary',
  serviceName: 'tutorials-identity-canary-xsuaa',
  xsappname: 'tutorials-identity-canary',
  host: 'tutorials-dev-identity-canary.cfapps.eu10-005.hana.ondemand.com'
});

function requireBoundary(condition) {
  if (!condition) throw new Error('Identity canary boundary rejected; configuration details withheld.');
}

function checkRuntime(env) {
  let app, services;
  try {
    app = JSON.parse(env.VCAP_APPLICATION);
    services = JSON.parse(env.VCAP_SERVICES);
  } catch { requireBoundary(false); }
  requireBoundary(app && services && typeof services === 'object' && !Array.isArray(services));
  requireBoundary(app.cf_api === target.cfApi && app.space_id === target.spaceId
    && app.organization_id === target.orgId && app.application_name === target.appName);
  requireBoundary(Object.keys(services).length === 1 && Array.isArray(services.xsuaa)
    && services.xsuaa.length === 1);
  const binding = services.xsuaa[0];
  requireBoundary(binding && binding.name === target.serviceName
    && binding.label === 'xsuaa' && binding.plan === 'application');
  const credentials = binding.credentials;
  requireBoundary(credentials && credentials.subaccountid === target.subaccountId
    && credentials.identityzoneid === target.subaccountId && credentials.url === target.uaaUrl
    && typeof credentials.xsappname === 'string'
    && credentials.xsappname.startsWith(target.xsappname + '!t')
    && typeof credentials.clientid === 'string' && credentials.clientid.length > 0
    && typeof credentials.clientsecret === 'string' && credentials.clientsecret.length > 0);
  const forbidden = ['destinations', 'DESTINATIONS', 'UAA_SERVICE_NAME', 'UAA_SERVICE',
    'SAP_JWT_TRUST_ACL', 'TENANT_HOST_PATTERN', 'SAAS_APPROUTER', 'XS_ENV_FILE',
    'SERVICE_BINDING_ROOT', 'VCAP_SERVICES_FILE_PATH', 'VCAP_SERVICES_FILE', 'NODE_OPTIONS',
    'XSUAA_PRIVATE_KEY', 'IAS_SERVICE_NAME', 'EXT_SESSION_MGT_INSTANCE'];
  requireBoundary(!forbidden.some(key => Object.hasOwn(env, key)));
  requireBoundary(env.NODE_ENV === 'production' && env.DYNAMIC_IDENTITY_PROVIDER === 'true');
  return true;
}

module.exports = { target, requireBoundary, checkRuntime };
