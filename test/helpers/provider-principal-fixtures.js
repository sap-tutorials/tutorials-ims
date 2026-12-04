import cds from '@sap/cds';
import { XsuaaToken, IdentityServiceToken } from '@sap/xssec';

export function xsuaaUser(overrides = {}, roles = []) {
  const payload = {
    iss: 'https://fixture.authentication.eu10.hana.ondemand.com/oauth/token',
    zid: '11111111-1111-4111-8111-111111111111', origin: 'sap.default',
    user_uuid: 'P0009999001', user_id: 'native-shadow', user_name: 'shared@example.invalid',
    grant_type: 'authorization_code', exp: Math.floor(Date.now() / 1000) + 3600, ...overrides,
  };
  const token = new XsuaaToken(null, { header: { alg: 'RS256', typ: 'JWT' }, payload });
  return new cds.User({ id: payload.user_name, roles, attr: { email: 'shared@example.invalid', givenName: 'Fixture' },
    authInfo: { token, checkLocalScope: role => roles.includes(role) } });
}

export function iasUser(overrides = {}) {
  const token = new IdentityServiceToken(null, {
    header: { alg: 'RS256', typ: 'JWT' },
    payload: { iss: 'https://fixture.accounts.ondemand.com',
      app_tid: '11111111-1111-4111-8111-111111111111', sap_id_type: 'user',
      sub: 'shared@example.invalid', user_uuid: '22222222-2222-4222-8222-222222222222',
      exp: Math.floor(Date.now() / 1000) + 3600, ...overrides },
  });
  return new cds.User({ id: 'shared@example.invalid', attr: {}, authInfo: { token } });
}
