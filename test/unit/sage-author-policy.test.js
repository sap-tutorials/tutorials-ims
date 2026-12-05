import { describe, expect, it } from 'vitest';
import cds from '@sap/cds';
import { xsuaaUser, iasUser } from '../helpers/provider-principal-fixtures.js';
import { isSapDefaultAuthor } from '../../srv-sage/author-policy.js';

describe('SAGE author provenance independently of registry migration', () => {
  const production = { production: true };

  it('accepts a SAP-default SAP ID with native author scope', () => {
    expect(isSapDefaultAuthor(xsuaaUser({}, ['Tutorial.Author']), production)).toBe(true);
  });

  it('rejects a narrowed token with no author scope', () => {
    const user = xsuaaUser();
    user.roles = { 'Tutorial.Author': 1 };
    expect(isSapDefaultAuthor(user, production)).toBe(false);
  });

  it('retains removal of authority by current-grant enforcement', () => {
    const user = xsuaaUser({}, ['Tutorial.Author']);
    user.roles = {};
    expect(isSapDefaultAuthor(user, production)).toBe(false);
  });

  it('rejects alternative XSUAA origins even with author scope', () => {
    const user = xsuaaUser({ origin: 'sap.custom', user_uuid: '22222222-2222-4222-8222-222222222222' }, ['Tutorial.Author']);
    user.attr.origin = 'sap.default';
    expect(isSapDefaultAuthor(user, production)).toBe(false);
  });

  it('does not accept SAP-looking IAS claims or injected author roles', () => {
    const user = iasUser({ origin: 'sap.default', user_uuid: 'P0009999001' });
    user.roles = { 'Tutorial.Author': 1 };
    expect(isSapDefaultAuthor(user, production)).toBe(false);
  });

  it('rejects machine grants and invalid native SAP identifiers', () => {
    expect(isSapDefaultAuthor(xsuaaUser({ grant_type: 'client_credentials' }, ['Tutorial.Author']), production)).toBe(false);
    expect(isSapDefaultAuthor(xsuaaUser({ user_uuid: 'shared@example.invalid' }, ['Tutorial.Author']), production)).toBe(false);
  });

  it('allows configured local mocks after owner resolution attaches synthetic authInfo', () => {
    const originalAuth = cds.env.requires.auth;
    const user = new cds.User({ id: 'local-author', roles: ['Tutorial.Author'] });
    try {
      cds.env.requires.auth = { kind: 'mocked' };
      expect(isSapDefaultAuthor(user, { production: false })).toBe(true);
      user.authInfo = { token: { userId: 'local-author' } };
      expect(isSapDefaultAuthor(user, { production: false })).toBe(true);
      expect(isSapDefaultAuthor(user, production)).toBe(false);
      expect(isSapDefaultAuthor(new cds.User.Privileged(), { production: false })).toBe(false);
    } finally {
      cds.env.requires.auth = originalAuth;
    }
  });

  it('rejects non-SDK users outside explicitly configured mocked authentication', () => {
    const originalAuth = cds.env.requires.auth;
    const user = new cds.User({ id: 'local-author', roles: ['Tutorial.Author'] });
    try {
      for (const kind of ['xsuaa', 'ias', 'jwt', 'basic', undefined]) {
        cds.env.requires.auth = { kind };
        expect(isSapDefaultAuthor(user, { production: false })).toBe(false);
        user.authInfo = { token: { origin: 'sap.default', userId: 'I123456' } };
        expect(isSapDefaultAuthor(user, { production: false })).toBe(false);
        delete user.authInfo;
      }
    } finally {
      cds.env.requires.auth = originalAuth;
    }
  });
});
