import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import cds from '@sap/cds';
import { xsuaaUser, iasUser } from '../helpers/provider-principal-fixtures.js';

vi.mock('../../srv-sage/lib/principal-policy.js', () => ({ applyPrincipalPolicy: vi.fn() }));
import { applyPrincipalPolicy } from '../../srv-sage/lib/principal-policy.js';
import { previewIasAuthMiddleware, __resetForTests } from '../../srv-sage/preview-auth-mw.js';

const require = createRequire(import.meta.url);
const xsenv = require('@sap/xsenv');
const factoryPath = require.resolve('@sap/cds/lib/srv/middlewares/auth/ias-auth');
require(factoryPath);
const originalFactory = require.cache[factoryPath].exports;
const originalMode = process.env.PROVIDER_PRINCIPAL_MODE;
let authenticatedUser;
// Stub only the SDK middleware boundary. These checks exercise the raw route's
// context establishment and authorization after authentication, not JWT validation.
require.cache[factoryPath].exports = () => (_req, _res, next) => {
  cds.context.user = authenticatedUser;
  next();
};
const bindings = vi.spyOn(xsenv, 'getServices').mockImplementation(selector =>
  selector.ias ? { ias: { clientid: 'fixture-ias' } } : { xsuaa: { clientid: 'fixture-xsuaa' } });

afterAll(() => {
  require.cache[factoryPath].exports = originalFactory;
  bindings.mockRestore();
  __resetForTests();
  if (originalMode === undefined) delete process.env.PROVIDER_PRINCIPAL_MODE;
  else process.env.PROVIDER_PRINCIPAL_MODE = originalMode;
});
beforeEach(() => {
  __resetForTests();
  applyPrincipalPolicy.mockReset();
});

async function invoke(user) {
  authenticatedUser = user;
  return new Promise(resolve => {
    const req = { headers: {} };
    const res = { status(code) { this.code = code; return this; },
      json(body) { resolve({ status: this.code, body, reachedParser: false }); } };
    previewIasAuthMiddleware(req, res, () => resolve({ status: 200, reachedParser: true }));
  });
}

describe.each(['legacy', 'capture', 'strict'])('SAGE preview author gate (%s)', mode => {
  beforeEach(() => { process.env.PROVIDER_PRINCIPAL_MODE = mode; });

  it('permits a native SAP-default author before the body parser', async () => {
    expect(await invoke(xsuaaUser({}, ['Tutorial.Author']))).toEqual({ status: 200, reachedParser: true });
    expect(applyPrincipalPolicy).toHaveBeenCalledTimes(mode === 'legacy' ? 0 : 1);
  });

  it('denies MCP-only and alternative identities before parsing the body', async () => {
    const alternative = iasUser();
    alternative.roles = { 'Tutorial.Author': 1 };
    for (const user of [xsuaaUser(), alternative,
      xsuaaUser({ origin: 'sap.custom' }, ['Tutorial.Author'])]) {
      expect(await invoke(user)).toMatchObject({ status: 403, reachedParser: false });
    }
  });

  it('rejects anonymous authentication before parsing the body', async () => {
    expect(await invoke(new cds.User.Anonymous())).toMatchObject({ status: 401, reachedParser: false });
  });

  if (mode !== 'legacy') it('preserves current-grant removal of native author authority', async () => {
    applyPrincipalPolicy.mockImplementation(async user => { user.roles = {}; });
    expect(await invoke(xsuaaUser({}, ['Tutorial.Author']))).toMatchObject({ status: 403, reachedParser: false });
  });
});
