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
  backendName: 'tutorials-dev-identity-canary-backend',
  backendHost: 'tutorials-dev-identity-canary-backend.cfapps.eu10-005.hana.ondemand.com',
  serviceName: 'tutorials-identity-canary-xsuaa',
  xsappname: 'tutorials-identity-canary',
  host: 'tutorials-dev-identity-canary.cfapps.eu10-005.hana.ondemand.com'
});

function requireBoundary(condition) {
  if (!condition) throw new Error('Identity canary boundary rejected; configuration details withheld.');
}

function checkRuntime(env, component = 'router') {
  let app, services;
  try {
    app = JSON.parse(env.VCAP_APPLICATION);
    services = JSON.parse(env.VCAP_SERVICES);
  } catch { requireBoundary(false); }
  requireBoundary(app && services && typeof services === 'object' && !Array.isArray(services));
  requireBoundary(app.cf_api === target.cfApi && app.space_id === target.spaceId
    && app.organization_id === target.orgId
    && ['router', 'backend'].includes(component) && env.CANARY_COMPONENT === component
    && app.application_name === (component === 'router' ? target.appName : target.backendName));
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
  const forbidden = ['UAA_SERVICE_NAME', 'UAA_SERVICE',
    'SAP_JWT_TRUST_ACL', 'TENANT_HOST_PATTERN', 'SAAS_APPROUTER', 'XS_ENV_FILE',
    'SERVICE_BINDING_ROOT', 'VCAP_SERVICES_FILE_PATH', 'VCAP_SERVICES_FILE', 'NODE_OPTIONS',
    'XSUAA_PRIVATE_KEY', 'IAS_SERVICE_NAME', 'EXT_SESSION_MGT_INSTANCE'];
  requireBoundary(!forbidden.some(key => Object.hasOwn(env, key)));
  // Windows process.env lookups ignore case; enumerate to distinguish the
  // one allowed lowercase destination from an uppercase override.
  requireBoundary(!Object.keys(env).includes('DESTINATIONS'));
  requireBoundary(env.NODE_ENV === 'production');
  if (component === 'router') {
    requireBoundary(env.DYNAMIC_IDENTITY_PROVIDER === 'true');
    let destinations;
    try { destinations = JSON.parse(env.destinations); } catch { requireBoundary(false); }
    requireBoundary(Array.isArray(destinations) && destinations.length === 1
      && Object.keys(destinations[0]).sort().join(',') === 'forwardAuthToken,name,url'
      && destinations[0].name === 'identity-canary-backend' && destinations[0].forwardAuthToken === true
      && destinations[0].url === 'https://' + target.backendHost);
  } else {
    requireBoundary(!Object.hasOwn(env, 'destinations') && !Object.hasOwn(env, 'DYNAMIC_IDENTITY_PROVIDER'));
  }
  return true;
}

module.exports = { target, requireBoundary, checkRuntime };
