import { describe, it, expect } from 'vitest';
import { xsuaaUser, iasUser } from '../helpers/provider-principal-fixtures.js';
import {
  verifiedPrincipalFromUser, principalKey, isSapDefaultPrincipal,
  principalMayHoldRole, principalMode, observedPrincipalRoles,
  enforceSapDefaultPrivilegedRoles, isHumanProviderToken,
  PRIVILEGED_PRINCIPAL_ROLES,
} from '../../packages/core/provider-principal.js';

describe('verified provider principal', () => {
  it('accepts signed SAP-default SAP IDs including C and migrated D numbers', () => {
    for (const user_uuid of ['C1234567', 'I123456', 'D123456', 'P0009999001', 'S0123456789']) {
      const principal = verifiedPrincipalFromUser(xsuaaUser({ user_uuid }));
      expect(principal.principalId).toBe(user_uuid);
      expect(isSapDefaultPrincipal(principal)).toBe(true);
    }
  });

  it('keeps provider IDs independent despite shared subject, email and native IDs', () => {
    const a = verifiedPrincipalFromUser(xsuaaUser({ origin: 'sap.custom', sub: 'same-native',
      user_uuid: '22222222-2222-4222-8222-222222222222' }));
    const b = verifiedPrincipalFromUser(xsuaaUser({ origin: 'sap.custom', sub: 'same-native',
      user_uuid: '33333333-3333-4333-8333-333333333333' }));
    expect(principalKey(a)).not.toBe(principalKey(b));
    const renamed = verifiedPrincipalFromUser(xsuaaUser({ origin: 'sap.custom', sub: 'renamed',
      user_name: 'new@example.invalid', email: 'new@example.invalid',
      user_uuid: '22222222-2222-4222-8222-222222222222' }));
    expect(principalKey(renamed)).toBe(principalKey(a));
  });

  it('does not grant SAP-default provenance to alternate SAP-looking IDs', () => {
    expect(verifiedPrincipalFromUser(xsuaaUser({ origin: 'sap.custom' }))).toBeNull();
    const principal = verifiedPrincipalFromUser(xsuaaUser({
      user_uuid: '22222222-2222-4222-8222-222222222222' }));
    expect(isSapDefaultPrincipal(principal)).toBe(false);
  });

  it('normalizes UUID case without normalizing malformed SAP IDs', () => {
    const p = verifiedPrincipalFromUser(xsuaaUser({ origin: 'sap.custom',
      user_uuid: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }));
    expect(p.principalId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    for (const user_uuid of ['p0009999001', ' P0009999001', 'P0009999001 ', 'c1234567', ' C1234567', 'X1234567', 'shared@example.invalid']) {
      expect(verifiedPrincipalFromUser(xsuaaUser({ user_uuid }))).toBeNull();
    }
  });

  it('requires a real SDK token object rather than payload-shaped input', () => {
    const user = xsuaaUser();
    user.authInfo.token = { payload: user.authInfo.token.getPayload() };
    expect(verifiedPrincipalFromUser(user)).toBeNull();
    expect(verifiedPrincipalFromUser({ id: 'P0009999001', attr: { origin: 'sap.default' } })).toBeNull();
  });

  it('rejects technical and unsupported grants even with human-looking claims', () => {
    for (const grant_type of ['client_credentials', 'client_x509', 'password', undefined]) {
      expect(verifiedPrincipalFromUser(xsuaaUser({ grant_type }))).toBeNull();
    }
    expect(verifiedPrincipalFromUser(iasUser({ sap_id_type: 'app' }))).toBeNull();
  });

  it('accepts supported delegated human grants', () => {
    for (const grant_type of ['refresh_token', 'user_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer']) {
      expect(verifiedPrincipalFromUser(xsuaaUser({ grant_type, user_id: undefined }))).not.toBeNull();
    }
  });

  it('rejects missing issuer, zone and native user identity', () => {
    for (const override of [{ iss: undefined }, { zid: '' }, { user_id: '', user_name: '' },
      { iss: 'http://fixture.invalid' }, { origin: ' sap.default' }]) {
      expect(verifiedPrincipalFromUser(xsuaaUser(override))).toBeNull();
    }
  });

  it('treats IAS as end-user provenance even if it carries an origin claim', () => {
    const principal = verifiedPrincipalFromUser(iasUser({ origin: 'sap.default' }));
    expect(principal.kind).toBe('ias');
    expect(principal.origin).toBe('ias');
    expect(isSapDefaultPrincipal(principal)).toBe(false);
    expect(principalMayHoldRole(principal, 'Admin')).toBe(false);
  });

  it('accepts IAS SCIM identity but never email or names as identity keys', () => {
    expect(verifiedPrincipalFromUser(iasUser({ user_uuid: undefined,
      scim_id: '22222222-2222-4222-8222-222222222222' }))).not.toBeNull();
    expect(verifiedPrincipalFromUser(iasUser({ user_uuid: undefined }))).toBeNull();
  });

  it('keeps issuer, zone and origin in the binding key', () => {
    const p = verifiedPrincipalFromUser(xsuaaUser());
    for (const override of [{ issuer: p.issuer + '/foreign' }, { zoneId: 'other-zone' }, { origin: 'sap.custom' }]) {
      expect(principalKey({ ...p, ...override })).not.toBe(principalKey(p));
    }
  });

  it('observes SDK scopes rather than caller-supplied user roles', () => {
    const user = xsuaaUser({}, ['Tutorial.Author']);
    user.is = () => true;
    expect(observedPrincipalRoles(user)).toEqual(['Tutorial.Author']);
    expect(observedPrincipalRoles(iasUser())).toEqual([]);
  });

  it('allows preview grants for verified end users and rejects unknown roles', () => {
    const p = verifiedPrincipalFromUser(iasUser());
    expect(principalMayHoldRole(p, 'Tutorial.PreRelease')).toBe(true);
    expect(principalMayHoldRole(p, 'Unknown')).toBe(false);
    expect(principalMayHoldRole(null, 'Tutorial.PreRelease')).toBe(false);
  });

  it('fails configuration errors closed', () => {
    expect(principalMode({})).toBe('legacy');
    expect(principalMode({ PROVIDER_PRINCIPAL_MODE: 'capture' })).toBe('capture');
    expect(principalMode({ PROVIDER_PRINCIPAL_MODE: 'strict' })).toBe('strict');
    expect(() => principalMode({ PROVIDER_PRINCIPAL_MODE: 'tru' })).toThrow('Identity verification unavailable');
  });
});

describe('legacy-mode privileged-role enforcement (#3306)', () => {
  const withRoles = (user, roles) => { user.roles = Object.fromEntries(roles.map(r => [r, 1])); return user; };

  it('keeps privileged roles for a verified sap.default principal (including C-users)', () => {
    for (const user_uuid of ['P0009999001', 'C1234567']) {
      const user = withRoles(xsuaaUser({ user_uuid }), ['Admin', 'Tutorial.Author', 'authenticated-user']);
      expect(enforceSapDefaultPrivilegedRoles(user)).toEqual([]);
      expect(user.roles.Admin).toBe(1);
      expect(user.roles['Tutorial.Author']).toBe(1);
    }
  });

  it('strips privileged roles (including DPP, Consolidation, MobileApp) from a non-sap.default human token but keeps others (#3611)', () => {
    expect(PRIVILEGED_PRINCIPAL_ROLES).toEqual(expect.arrayContaining([
      'Admin', 'SuperAdmin', 'ContentAuthor', 'Tutorial.Author', 'KnowledgeGraph.Admin',
      'PersonalDataManagerUser', 'DataRetentionManagerUser', 'ConsolidationScope', 'MobileApp',
    ]));
    const user = withRoles(xsuaaUser({ origin: 'sap.custom',
      user_uuid: '22222222-2222-4222-8222-222222222222' }), [
      'Admin', 'SuperAdmin', 'ContentAuthor', 'Tutorial.Author', 'KnowledgeGraph.Admin',
      'PersonalDataManagerUser', 'DataRetentionManagerUser', 'ConsolidationScope', 'MobileApp',
      'authenticated-user',
    ]);
    expect(enforceSapDefaultPrivilegedRoles(user).sort()).toEqual([
      'Admin', 'ConsolidationScope', 'ContentAuthor', 'DataRetentionManagerUser',
      'KnowledgeGraph.Admin', 'MobileApp', 'PersonalDataManagerUser', 'SuperAdmin', 'Tutorial.Author',
    ]);
    expect(user.roles.Admin).toBeUndefined();
    expect(user.roles.PersonalDataManagerUser).toBeUndefined();
    expect(user.roles.DataRetentionManagerUser).toBeUndefined();
    expect(user.roles.ConsolidationScope).toBeUndefined();
    expect(user.roles.MobileApp).toBeUndefined();
    expect(user.roles['authenticated-user']).toBe(1);
  });

  it('strips privileged roles from an IAS human token (IAS can never be sap.default)', () => {
    const user = withRoles(iasUser(), ['Admin', 'PersonalDataManagerUser', 'DataRetentionManagerUser', 'ConsolidationScope', 'MobileApp']);
    expect(enforceSapDefaultPrivilegedRoles(user).sort()).toEqual([
      'Admin', 'ConsolidationScope', 'DataRetentionManagerUser', 'MobileApp', 'PersonalDataManagerUser',
    ]);
  });

  it('leaves technical client-credential tokens and non-SDK users alone', () => {
    const tech = withRoles(
      xsuaaUser({ grant_type: 'client_credentials' }),
      ['Admin', 'PersonalDataManagerUser', 'DataRetentionManagerUser', 'ConsolidationScope', 'MobileApp'],
    );
    expect(isHumanProviderToken(tech)).toBe(false);
    expect(enforceSapDefaultPrivilegedRoles(tech)).toEqual([]);
    expect(tech.roles.Admin).toBe(1);
    expect(tech.roles.PersonalDataManagerUser).toBe(1);
    expect(tech.roles.DataRetentionManagerUser).toBe(1);
    expect(tech.roles.ConsolidationScope).toBe(1);
    expect(tech.roles.MobileApp).toBe(1);
    const mocked = { id: 'alice', roles: { Admin: 1 }, attr: {} };
    expect(enforceSapDefaultPrivilegedRoles(mocked)).toEqual([]);
  });
});
