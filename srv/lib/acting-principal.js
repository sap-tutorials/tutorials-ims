import cds from '@sap/cds';
import xsenv from '@sap/xsenv';
import { XsuaaService, IdentityService, createSecurityContext } from '@sap/xssec';
import { ensurePrincipalUser } from './principal-registry.js';

/** InternalWrite protects the channel; the signed actor JWT protects attribution. */
export async function resolveActingPrincipal(req) {
  const { actingOwnerId, actorToken } = req.data;
  if (typeof actingOwnerId !== 'string' || typeof actorToken !== 'string' || actorToken.length > 16384) return req.reject(403, 'Verified actor required.');
  let authInfo;
  try {
    // Only the target application's bound validators: no caller-provided issuer,
    // audience, tenant or credentials. Both main and MCP adopt these services.
    const { xsuaa } = xsenv.getServices({ xsuaa: { label: 'xsuaa' } });
    const validators = [new XsuaaService(xsuaa)];
    try {
      const { identity } = xsenv.getServices({ identity: { name: 'tutorials-identity' } });
      validators.push(new IdentityService(identity));
    } catch { /* XSUAA-only target still fails closed on IAS actor tokens. */ }
    authInfo = await createSecurityContext(validators, { jwt: actorToken });
  } catch { return req.reject(403, 'Verified actor required.'); }
  const payload = authInfo.token.getPayload();
  const actor = new cds.User({ id: payload.user_name || authInfo.token.userId || payload.sub, roles: [], authInfo, attr: {} });
  const result = await ensurePrincipalUser(actor);
  if (result.owner.ID !== actingOwnerId) return req.reject(403, 'Actor ownership mismatch.');
  actor.attr.dbUserId = result.owner.ID;
  if (result.owner.sapId) actor.attr.sapId = result.owner.sapId;
  return { owner: result.owner, request: new Proxy(req, { get(target, key) {
    if (key === 'user') return actor;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } }) };
}
