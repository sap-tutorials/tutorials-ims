import { describe, it, expect, vi, beforeEach } from 'vitest';
import { xsuaaUser } from '../helpers/provider-principal-fixtures.js';
const mocks = vi.hoisted(() => ({ validate: vi.fn(), ensure: vi.fn() }));
vi.mock('@sap/xsenv', () => ({ default: { getServices: () => ({ xsuaa: { clientid: 'fixture', url: 'https://fixture.example.invalid', xsappname: 'fixture', uaadomain: 'example.invalid' } }) } }));
vi.mock('@sap/xssec', async original => ({ ...await original(), createSecurityContext: mocks.validate }));
vi.mock('../../srv/lib/principal-registry.js', () => ({ ensurePrincipalUser: mocks.ensure }));
import { resolveActingPrincipal } from '../../srv/lib/acting-principal.js';

beforeEach(() => vi.clearAllMocks());
function request(values = {}) {
  return { data: { actingOwnerId: '22222222-2222-4222-8222-222222222222', actorToken: 'fixture-opaque-token', ...values },
    user: { id: 'system' }, reject: (status, message) => { throw Object.assign(new Error(message), { status }); } };
}
describe('InternalWrite actor attribution', () => {
  it('independently validates the supplied JWT and requires its resolved owner to match', async () => {
    const req = request();
    const authInfo = xsuaaUser().authInfo;
    mocks.validate.mockResolvedValue(authInfo);
    mocks.ensure.mockResolvedValue({ owner: { ID: req.data.actingOwnerId, sapId: 'P0009999001' } });
    const result = await resolveActingPrincipal(req);
    expect(mocks.validate).toHaveBeenCalledWith(expect.any(Array), { jwt: 'fixture-opaque-token' });
    expect(result.request.user.attr.dbUserId).toBe(req.data.actingOwnerId);
    expect(result.request.user.authInfo.token).toBe(authInfo.token);
    expect(req.user.id).toBe('system');
    await expect(resolveActingPrincipal(request({ actingOwnerId: '33333333-3333-4333-8333-333333333333' }))).rejects.toMatchObject({ status: 403 });
  });
  it('rejects absent tokens, invalid SDK authentication and cross-environment audience failures', async () => {
    await expect(resolveActingPrincipal(request({ actorToken: null }))).rejects.toMatchObject({ status: 403 });
    mocks.validate.mockRejectedValue(new Error('WrongAudienceError'));
    await expect(resolveActingPrincipal(request())).rejects.toMatchObject({ status: 403 });
    expect(mocks.ensure).not.toHaveBeenCalled();
  });
});
