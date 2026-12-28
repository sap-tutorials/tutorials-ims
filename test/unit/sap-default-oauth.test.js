import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url);
const { createBroker, configuration, allowedRedirect, SAP_ID } = require('../../approuter/lib/sap-default-oauth.js');
import { SAP_ID as CORE_SAP_ID } from '../../packages/core/provider-principal.js';
const { createCodeStore } = require('../../approuter/lib/github-oidc-code-store.js');
const base = 'https://dev.example.invalid';
const verifier = 'a'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
function fixture(overrides = {}) {
  const markers = new Set();
  const store = {
    allow: vi.fn(async()=>true),
    issue: vi.fn(async (code, issuer) => { const key = issuer + ':' + code; if (markers.has(key)) return false; markers.add(key); return true; }),
    consume: vi.fn(async (code, issuer) => markers.delete(issuer + ':' + code)),
  };
  const env = { SAP_DEFAULT_OAUTH_ENABLED:'true', SAP_DEFAULT_OAUTH_BASE_URL:base,
    SAP_DEFAULT_OAUTH_CLIENTS:JSON.stringify([{ id:'tutorials-mcp-dev', redirectUris:['http://127.0.0.1:0/oauth/callback'], scopes:['openid'], resource:base+'/mcp-auth' }]) };
  const identity = { principalId:'I000001', issuer:'https://xsuaa.example.invalid/oauth/token', zoneId:'synthetic-zone', expiresAt:Math.floor(Date.now()/1000)+3600 };
  const validateToken = vi.fn(async token => ({ ...identity, scopes:token==='browser-token' ? ['openid', 'tutorials.Admin'] : ['openid'] }));
  const exchangeToken = vi.fn(async () => ({ access_token:'narrow-token' }));
  const dependencies = { env, store, validateToken, exchangeToken, getSecret:async ()=>'synthetic-test-key-material-with-more-than-32-bytes', ...overrides };
  return { broker:createBroker(dependencies), env, store, validateToken, exchangeToken, identity };
}
function request(url, { method='GET', body='', headers={}, session, peer='10.0.0.5' } = {}) {
  const req = Readable.from([Buffer.from(body)]);
  Object.assign(req, { url, method, headers, session, socket:{ remoteAddress:peer } });
  return req;
}
function response() {
  return { headers:{}, statusCode:null, body:null,
    setHeader(key,value) { this.headers[key.toLowerCase()] = value; },
    end(body='') { this.body=body; },
  };
}
async function invoke(handler, url, options) {
  const res=response(); const next=vi.fn();
  await handler(request(url,options),res,next);
  return { ...res, next };
}
function authUrl(changes={}) {
  const params=new URLSearchParams({ response_type:'code', client_id:'tutorials-mcp-dev', redirect_uri:'http://127.0.0.1:43210/oauth/callback', scope:'openid', resource:base+'/mcp-auth', state:'client-state', code_challenge:challenge, code_challenge_method:'S256', ...changes });
  return '/sap-oauth/authorize?'+params;
}
async function start(f) {
  const authorized=await invoke(f.broker.publicHandler,authUrl());
  expect(authorized.statusCode).toBe(200);
  expect(authorized.headers['content-security-policy']).not.toContain('form-action');
  const txn=authorized.body.match(/name="txn" value="([^"]+)"/)[1];
  const cookie=authorized.headers['set-cookie'].split(';')[0];
  const consent=await invoke(f.broker.publicHandler,'/sap-oauth/consent',{ method:'POST', headers:{ 'content-type':'application/x-www-form-urlencoded', origin:base, cookie }, body:new URLSearchParams({ txn, decision:'allow' }).toString() });
  expect(consent.statusCode).toBe(302);
  const login=new URL(consent.headers.location,base);
  expect(login.searchParams.get('sap_idp')).toBe('sap.default');
  return { authorized, txn, cookie, completion:login.searchParams.get('returnTo') };
}
async function complete(f, flow) {
  const result=await invoke(f.broker.protectedHandler,flow.completion,{ headers:{ cookie:flow.cookie }, session:{ user:{ token:{ accessToken:'browser-token' } } } });
  expect(result.statusCode).toBe(302);
  const callback=new URL(result.headers.location);
  expect(callback.origin).toBe('http://127.0.0.1:43210');
  expect(callback.searchParams.get('state')).toBe('client-state');
  expect(callback.searchParams.get('iss')).toBe(base+'/sap-oauth');
  return callback.searchParams.get('code');
}
function redemption(code, changes={}) {
  return { method:'POST', headers:{ 'content-type':'application/x-www-form-urlencoded' }, body:new URLSearchParams({ grant_type:'authorization_code', client_id:'tutorials-mcp-dev', redirect_uri:'http://127.0.0.1:43210/oauth/callback', code, code_verifier:verifier, ...changes }).toString() };
}
describe('SAP-default public-client broker', () => {
  it.each([false, true])('240 junk requests do not block verified redemption (shared proxy: %s)', async shared => {
    const f = fixture();
    const code = await complete(f, await start(f));
    const counts = new Map();
    f.store.allow.mockImplementation(async (bucket, issuer, window, limit) => {
      const key = issuer + ':' + bucket;
      counts.set(key, (counts.get(key) || 0) + 1);
      return counts.get(key) <= limit;
    });
    for (let i = 0; i < 240; i++) {
      const options = redemption('junk');
      options.peer = shared ? '10.0.0.5' : `192.0.2.${i + 1}`;
      options.headers.host = `spoof-${i}.invalid`;
      options.headers['x-forwarded-host'] = `spoof-${i}.invalid`;
      options.headers['x-forwarded-for'] = `198.51.100.${i + 1}`;
      const result = await invoke(f.broker.publicHandler, '/sap-oauth/token', options);
      expect([400,429]).toContain(result.statusCode);
      if (shared && i >= 60) expect(result.statusCode).toBe(429);
    }
    const result = await invoke(f.broker.publicHandler, '/sap-oauth/token', redemption(code));
    expect(result.statusCode).toBe(200);
    expect([...counts.keys()].every(key => key.startsWith('oauth-rate-v1:'))).toBe(true);
    expect([...counts.keys()].some(key => key.includes('spoof-') || key.includes('tutorials-mcp-dev'))).toBe(false);
    expect((await invoke(f.broker.publicHandler, '/sap-oauth/token', redemption(code))).statusCode).not.toBe(200);
    expect(f.store.allow.mock.calls.filter(([key]) => key.includes('/token:verified:'))).toHaveLength(1);
  });

  it('another verified SAP user keeps a separate shared-client budget', async () => {
    const f = fixture();
    const first = await complete(f, await start(f));
    f.validateToken.mockImplementation(async () => ({ ...f.identity, principalId:'I000002', scopes:['openid'] }));
    const second = await complete(f, await start(f));
    f.store.allow.mockImplementation(async bucket => !bucket.endsWith(createHash('sha256').update('tutorials-mcp-dev:' + f.identity.zoneId + ':' + f.identity.issuer + ':I000001').digest('hex')));
    f.validateToken.mockImplementationOnce(async () => ({ ...f.identity, scopes:['openid'] }));
    expect((await invoke(f.broker.publicHandler, '/sap-oauth/token', redemption(first))).statusCode).toBe(429);
    expect((await invoke(f.broker.publicHandler, '/sap-oauth/token', redemption(second))).statusCode).toBe(200);
  });

  it('requires native-client S256 even when a GitHub confidential-client omission policy is configured', async () => {
    const f = fixture();
    f.env.GITHUB_OIDC_CONFIDENTIAL_NO_PKCE_CLIENT = 'tutorials-mcp-dev';
    const url = new URL(authUrl(), base);
    url.searchParams.delete('code_challenge');
    url.searchParams.delete('code_challenge_method');
    const result = await invoke(f.broker.publicHandler, url.pathname + url.search);
    expect(result.statusCode).toBe(400);
    expect(f.store.issue).not.toHaveBeenCalled();
  });
  it.each([['xsuaa-imsprod', 302], ['tutorials-xsuaa', 503]])('selects only the explicitly configured production binding: %s', async (bindingName, status) => {
    const payload = { origin: 'sap.default', user_uuid: 'I000001', user_id: 'synthetic-user',
      grant_type: 'authorization_code', scope: ['openid'], exp: Math.floor(Date.now() / 1000) + 3600 };
    const createSecurityContext = vi.fn(async () => ({ token: {
      getPayload: () => payload, issuer: 'https://xsuaa.example.invalid/oauth/token', getZoneId: () => 'synthetic-zone',
    } }));
    const f = fixture({ validateToken: undefined, createSecurityContext });
    f.env.SAP_DEFAULT_OAUTH_XSUAA_SERVICE_NAME = 'xsuaa-imsprod';
    f.env.VCAP_SERVICES = JSON.stringify({ xsuaa: [{ name: bindingName, credentials: {
      url: 'https://xsuaa.example.invalid', identityzoneid: 'synthetic-zone', clientid: 'synthetic-client',
      clientsecret: 'synthetic-test-secret', xsappname: 'tutorials-prod',
    } }] });
    const flow = await start(f);
    const result = await invoke(f.broker.protectedHandler, flow.completion, {
      headers: { cookie: flow.cookie }, session: { user: { token: { accessToken: 'browser-token' } } },
    });
    expect(result.statusCode).toBe(status);
    expect(createSecurityContext).toHaveBeenCalledTimes(status === 302 ? 2 : 0);
    if (status === 503) expect(JSON.parse(result.body).error).toBe('broker_configuration_invalid');
  });

  it.each(['', 'xsuaa prod', ['xsuaa-imsprod'], 123])('rejects a malformed configured binding name: %j', serviceName => {
    const f = fixture();
    expect(() => configuration({ ...f.env, SAP_DEFAULT_OAUTH_XSUAA_SERVICE_NAME: serviceName })).toThrow('broker_configuration_invalid');
  });

  it.each([
    ['valid SAP-default',{},200],
    ['alternative origin',{origin:'sap.custom'},403],
    ['machine grant',{grant_type:'client_credentials'},403],
    ['malformed SAP ID',{user_uuid:'not-a-sap-id'},403],
    ['unsupported SAP ID prefix',{user_uuid:'X1234567'},403],
    ['lowercase C-user SAP ID',{user_uuid:'c1234567'},403],
    ['coerced SAP ID',{user_uuid:['I000001']},403],
    ['missing user ID',{user_id:undefined},403],
    ['malformed user ID',{user_id:123},403],
    ['expired source token',{exp:1},403],
    ['foreign source zone',{zone:'foreign-zone'},403],
    ['foreign source issuer',{issuer:'https://foreign.invalid/oauth/token'},403],
  ])('checks the default SDK-validation path: %s',async(_label,changes,status)=>{
    const identity={origin:'sap.default',user_uuid:'I000001',user_id:'synthetic-user',grant_type:'authorization_code',scope:['openid'],exp:Math.floor(Date.now()/1000)+3600};
    const createSecurityContext=vi.fn(async(_service,{jwt})=>({token:{
      getPayload:()=>({...identity,...(jwt==='browser-token'?changes:{grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer'})}),
      issuer:jwt==='browser-token'&&changes.issuer?changes.issuer:'https://xsuaa.example.invalid/oauth/token',
      getZoneId:()=>jwt==='browser-token'&&changes.zone?changes.zone:'synthetic-zone',
    }}));
    const f=fixture({validateToken:undefined,createSecurityContext});
    f.env.VCAP_SERVICES=JSON.stringify({xsuaa:[{name:'tutorials-xsuaa',credentials:{url:'https://xsuaa.example.invalid',identityzoneid:'synthetic-zone',clientid:'synthetic-client',clientsecret:'synthetic-test-secret',xsappname:'tutorials'}}]});
    const flow=await start(f);
    const r=await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}});
    expect(r.statusCode).toBe(status===200?302:status);
    expect(createSecurityContext).toHaveBeenCalled();
    if(status!==200)expect(f.exchangeToken).not.toHaveBeenCalled();
  });
  it('keeps approuter SAP_ID regex in sync with @tutorials/core provider-principal', () => {
    expect(SAP_ID.source).toBe(CORE_SAP_ID.source);
    expect(SAP_ID.flags).toBe(CORE_SAP_ID.flags);
  });
  it('accepts C-user SAP-default IDs through SDK validation and token exchange',async()=>{
    const identity={origin:'sap.default',user_uuid:'C1234567',user_id:'synthetic-c-user',grant_type:'authorization_code',scope:['openid'],exp:Math.floor(Date.now()/1000)+3600};
    const createSecurityContext=vi.fn(async(_service,{jwt})=>({token:{
      getPayload:()=>({...identity,...(jwt==='browser-token'?{}:{grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer'})}),
      issuer:'https://xsuaa.example.invalid/oauth/token',
      getZoneId:()=>'synthetic-zone',
    }}));
    const f=fixture({validateToken:undefined,createSecurityContext});
    f.env.VCAP_SERVICES=JSON.stringify({xsuaa:[{name:'tutorials-xsuaa',credentials:{url:'https://xsuaa.example.invalid',identityzoneid:'synthetic-zone',clientid:'synthetic-client',clientsecret:'synthetic-test-secret',xsappname:'tutorials'}}]});
    const flow=await start(f);
    const r=await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}});
    expect(r.statusCode).toBe(302);
    expect(createSecurityContext).toHaveBeenCalledTimes(2);
  });
  it('rejects tampered consent, login and code values',async()=>{
    const f=fixture();const flow=await start(f);
    const tamperedConsent=flow.txn.slice(0,-8)+'tampered';
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/consent',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',origin:base,cookie:flow.cookie},body:new URLSearchParams({txn:tamperedConsent,decision:'allow'}).toString()})).statusCode).toBe(400);
    const completion=new URL(flow.completion,base);completion.searchParams.set('txn',completion.searchParams.get('txn').slice(0,-8)+'tampered');
    expect((await invoke(f.broker.protectedHandler,completion.pathname+completion.search,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}})).statusCode).toBe(400);
    const code=await complete(f,flow);
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',redemption(code.slice(0,-8)+'tampered'))).statusCode).toBe(400);
  });
  it('binds completion to the same host-only browser cookie and permits one concurrent completion',async()=>{
    const f=fixture();const flow=await start(f);
    expect(flow.authorized.headers['set-cookie']).toContain('__Host-sap-oauth-binding=');
    expect(flow.authorized.headers['set-cookie']).toContain('Path=/;');
    const options={headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}};
    expect((await invoke(f.broker.protectedHandler,flow.completion,{...options,headers:{cookie:'__Host-sap-oauth-binding=wrong'}})).statusCode).toBe(403);
    const results=await Promise.all([invoke(f.broker.protectedHandler,flow.completion,options),invoke(f.broker.protectedHandler,flow.completion,options)]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([302,400]);expect(f.exchangeToken).toHaveBeenCalledTimes(1);
  });
  it('rejects expired encrypted transactions and codes',async()=>{
    vi.useFakeTimers();
    try{
      const f=fixture();const flow=await start(f);const code=await complete(f,flow);
      vi.advanceTimersByTime(301000);
      expect((await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}})).statusCode).toBe(400);
      expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',redemption(code))).statusCode).toBe(400);
    }finally{vi.useRealTimers();}
  });
  it('fails closed on Redis consume failure and does not issue tokens',async()=>{
    const f=fixture();const flow=await start(f);f.store.consume.mockRejectedValue(new Error('Redis unavailable'));
    expect((await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}})).statusCode).toBe(503);
    expect(f.exchangeToken).not.toHaveBeenCalled();
  });
  it('reduces the browser scopes and atomically permits only one PKCE redemption across instances', async () => {
    const f=fixture(); const flow=await start(f); const code=await complete(f,flow);
    expect(f.exchangeToken).toHaveBeenCalledWith('browser-token',['openid']);
    expect(code).not.toContain('narrow-token');
    const second=fixture({ store:f.store }).broker;
    const results=await Promise.all([invoke(f.broker.publicHandler,'/sap-oauth/token',redemption(code)), invoke(second.publicHandler,'/sap-oauth/token',redemption(code))]);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,400]);
    const success=results.find(r=>r.statusCode===200);
    expect(JSON.parse(success.body)).toMatchObject({ access_token:'narrow-token', token_type:'Bearer', scope:'openid' });
    expect(JSON.parse(success.body)).not.toHaveProperty('refresh_token');
    expect(success.headers['cache-control']).toContain('no-store');
  });
  it.each([
    ['unknown client',{ client_id:'unregistered' }],
    ['remote redirect',{ redirect_uri:'https://attacker.invalid/callback' }],
    ['loopback path wildcard',{ redirect_uri:'http://127.0.0.1:43210/other' }],
    ['extra scope',{ scope:'openid tutorials.Admin' }],
    ['foreign resource',{ resource:'https://prod.example.invalid/mcp-auth' }],
    ['downgraded PKCE',{ code_challenge_method:'plain' }],
  ])('rejects %s before starting login', async (_label,changes) => {
    const f=fixture(); const result=await invoke(f.broker.publicHandler,authUrl(changes));
    expect(result.statusCode).toBe(400); expect(f.store.issue).not.toHaveBeenCalled();
    expect(result.headers.location).toBeUndefined();
  });
  it('rejects duplicate query parameters', async () => {
    const f=fixture();const result=await invoke(f.broker.publicHandler,authUrl()+'&client_id=unregistered');
    expect(result.statusCode).toBe(400);expect(f.store.issue).not.toHaveBeenCalled();
  });
  it('handles malformed request targets without an unhandled rejection', async () => {
    const f=fixture();
    expect((await invoke(f.broker.publicHandler,'http://[')).statusCode).toBe(400);
  });
  it.each([undefined,123])('rejects nonstring registered client IDs (%j)',id=>{
    const f=fixture();const clients=JSON.parse(f.env.SAP_DEFAULT_OAUTH_CLIENTS);clients[0].id=id;
    f.env.SAP_DEFAULT_OAUTH_CLIENTS=JSON.stringify(clients);
    expect(()=>configuration(f.env)).toThrow('broker_configuration_invalid');
  });
  it('binds consent to the originating browser and exact Origin', async () => {
    const f=fixture();const a=await invoke(f.broker.publicHandler,authUrl());const txn=a.body.match(/name="txn" value="([^"]+)"/)[1];
    const body=new URLSearchParams({ txn,decision:'allow' }).toString();
    for(const headers of [{ origin:base },{ origin:'https://attacker.invalid',cookie:a.headers['set-cookie'].split(';')[0] },{ origin:'null',cookie:a.headers['set-cookie'].split(';')[0] }]) {
      const r=await invoke(f.broker.publicHandler,'/sap-oauth/consent',{ method:'POST',headers:{ 'content-type':'application/x-www-form-urlencoded',...headers },body });
      expect(r.statusCode).toBe(403);
    }
    expect(f.store.consume).not.toHaveBeenCalled();
  });
  it('rejects anonymous protected completion and replayed completion', async () => {
    const f=fixture();const flow=await start(f);
    expect((await invoke(f.broker.protectedHandler,flow.completion,{ headers:{cookie:flow.cookie} })).statusCode).toBe(401);
    await complete(f,flow);
    const replay=await invoke(f.broker.protectedHandler,flow.completion,{ headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}} });
    expect(replay.statusCode).toBe(400);expect(f.exchangeToken).toHaveBeenCalledTimes(1);
  });
  it.each([{ client_id:'different-client' },{ redirect_uri:'http://127.0.0.1:43211/oauth/callback' },{ code_verifier:'b'.repeat(43) },{ resource:'https://prod.example.invalid/mcp-auth' }])('rejects code-binding tampering without consuming the valid code (%j)', async changes => {
    const f=fixture();const code=await complete(f,await start(f));
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',redemption(code,changes))).statusCode).toBe(400);
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',redemption(code))).statusCode).toBe(200);
  });
  it.each(['extra-scope','foreign-identity','foreign-issuer','foreign-zone','expired'])('rejects an exchanged token with %s', async defect => {
    const f=fixture();
    f.validateToken.mockImplementation(async token => {
      if(token==='browser-token')return { ...f.identity,scopes:['openid','tutorials.Admin'] };
      return { ...f.identity,scopes:defect==='extra-scope'?['openid','tutorials.Admin']:['openid'],
        ...(defect==='foreign-identity'?{principalId:'I000002'}:{}),...(defect==='foreign-issuer'?{issuer:'https://foreign.invalid'}:{}),
        ...(defect==='foreign-zone'?{zoneId:'foreign-zone'}:{}),...(defect==='expired'?{expiresAt:1}:{}) };
    });
    const flow=await start(f);const r=await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}});
    expect(r.statusCode).toBe(403);expect(r.headers.location).toBeUndefined();
  });
  it('fails closed when SDK validation or Redis is unavailable', async () => {
    const f=fixture();const flow=await start(f);f.validateToken.mockRejectedValue(new Error('SDK rejected token'));
    const r=await invoke(f.broker.protectedHandler,flow.completion,{headers:{cookie:flow.cookie},session:{user:{token:{accessToken:'browser-token'}}}});
    expect(r.statusCode).toBe(503);expect(f.exchangeToken).not.toHaveBeenCalled();
    const unavailable=fixture({store:{allow:async()=>true,issue:async()=>{throw new Error('Redis unavailable');}}});
    expect((await invoke(unavailable.broker.publicHandler,authUrl())).statusCode).toBe(503);
  });
  it('bounds bodies and refuses unknown refresh grants', async () => {
    const f=fixture();
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'x'.repeat(32769)})).statusCode).toBe(413);
    expect((await invoke(f.broker.publicHandler,'/sap-oauth/token',redemption('unused',{grant_type:'refresh_token'}))).statusCode).toBe(400);
  });
  it('is disabled by default and serves standards-path metadata only when configured', async () => {
    const f=fixture();delete f.env.SAP_DEFAULT_OAUTH_ENABLED;
    expect((await invoke(f.broker.publicHandler,authUrl())).statusCode).toBe(404);
    f.env.SAP_DEFAULT_OAUTH_ENABLED='true';
    const r=await invoke(f.broker.publicHandler,'/.well-known/oauth-authorization-server/sap-oauth');
    expect(JSON.parse(r.body)).toMatchObject({issuer:base+'/sap-oauth',grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256']});
    const config=configuration(f.env);
    expect(allowedRedirect('http://127.0.0.1:50000/oauth/callback',config.clients[0])).toBe(true);
    expect(allowedRedirect('http://localhost:50000/oauth/callback',config.clients[0])).toBe(false);
  });
  it('uses separate hashed Redis namespaces for GitHub and SAP-default codes', async () => {
    const markers=new Set();const redis={set:async key=>{markers.add(key);return 'OK';},eval:async(_s,_n,key)=>markers.delete(key)?1:0};
    const github=createCodeStore(async()=>redis);const sap=createCodeStore(async()=>redis,'sap-default-oauth');
    await github.issue('synthetic-code',base,300);
    expect(await sap.consume('synthetic-code',base)).toBe(false);
    expect(await github.consume('synthetic-code',base)).toBe(true);
  });
  it('rejects public work after a distributed rate limit without allocating a transaction',async()=>{
    const f=fixture();f.store.allow.mockResolvedValue(false);
    const r=await invoke(f.broker.publicHandler,authUrl());
    expect(r.statusCode).toBe(429);expect(r.headers['retry-after']).toBe('60');expect(f.store.issue).not.toHaveBeenCalled();
  });
  it('atomically bounds rate counters with expiry and hashed fixed-cardinality keys',async()=>{
    let count=0;const redis={eval:vi.fn(async()=>++count)};
    const store=createCodeStore(async()=>redis,'sap-default-oauth');
    expect(await store.allow('/sap-oauth/authorize',base,60,1)).toBe(true);
    expect(await store.allow('/sap-oauth/authorize',base,60,1)).toBe(false);
    expect(redis.eval.mock.calls[0][0]).toContain('EXPIRE');
    expect(redis.eval.mock.calls[0][2]).not.toContain('/sap-oauth/authorize');
    expect(redis.eval.mock.calls[0][2]).toContain(':rate:');
  });
});
