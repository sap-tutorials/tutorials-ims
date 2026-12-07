import { describe,it,expect,beforeEach,afterEach } from 'vitest';
import { createRequire } from 'node:module';
const { wellKnownOAuthHandler,authorizationServerMetadata,protectedResourceMetadata }=createRequire(import.meta.url)('../../approuter/lib/well-known-oauth.js');
const names=['SAP_DEFAULT_OAUTH_ENABLED','SAP_DEFAULT_MCP_OAUTH_ENABLED','SAP_DEFAULT_OAUTH_BASE_URL','SAP_DEFAULT_OAUTH_CLIENTS','XSUAA_MCP_URL','MCP_ISSUER_KIND','MCP_CONSENT_ENABLED'];
let saved;
beforeEach(()=>{
  saved=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  Object.assign(process.env,{SAP_DEFAULT_OAUTH_ENABLED:'true',SAP_DEFAULT_MCP_OAUTH_ENABLED:'true',SAP_DEFAULT_OAUTH_BASE_URL:'https://dev.example.invalid',
    SAP_DEFAULT_OAUTH_CLIENTS:JSON.stringify([{id:'tutorials-mcp-dev',redirectUris:['http://127.0.0.1:0/oauth/callback'],scopes:['openid'],resource:'https://dev.example.invalid/mcp-auth'}]),
    XSUAA_MCP_URL:'https://ias.example.invalid',MCP_ISSUER_KIND:'ias',MCP_CONSENT_ENABLED:'true'});
});
afterEach(()=>{for(const name of names)if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];});
describe('SAP-default discovery opt-in',()=>{
  it('advertises the configured broker, PKCE and approved scopes without unsupported refresh or DCR',()=>{
    const metadata=authorizationServerMetadata('https://untrusted-header.invalid','https://ias.example.invalid','openid');
    expect(metadata).toMatchObject({issuer:'https://dev.example.invalid/sap-oauth',authorization_endpoint:'https://dev.example.invalid/sap-oauth/authorize',grant_types_supported:['authorization_code'],scopes_supported:['openid']});
    expect(metadata).not.toHaveProperty('registration_endpoint');
    expect(protectedResourceMetadata('https://untrusted-header.invalid','openid')).toMatchObject({resource:'https://dev.example.invalid/mcp-auth',authorization_servers:['https://dev.example.invalid/sap-oauth']});
  });
  it('fails closed when enabled metadata lacks approved configuration',()=>{
    delete process.env.SAP_DEFAULT_OAUTH_CLIENTS;
    const res={writeHead(status){this.statusCode=status;},end(body){this.body=body;}};
    wellKnownOAuthHandler({method:'GET',url:'/.well-known/oauth-authorization-server',headers:{host:'dev.example.invalid'}},res,()=>{});
    expect(res.statusCode).toBe(503);
  });
  it('preserves existing IAS/PROD discovery while the new flag is unset',()=>{
    delete process.env.SAP_DEFAULT_MCP_OAUTH_ENABLED;
    delete process.env.SAP_DEFAULT_OAUTH_ENABLED;
    const metadata=authorizationServerMetadata('https://prod.example.invalid','https://ias.example.invalid','openid');
    expect(metadata.authorization_endpoint).toBe('https://prod.example.invalid/mcp-oauth/authorize');
    expect(metadata.grant_types_supported).toContain('refresh_token');
  });
  it.each(['dev','prod'])('preserves MCP consent/DCR when only the %s SAGE broker is enabled',environment=>{
    delete process.env.SAP_DEFAULT_MCP_OAUTH_ENABLED;
    process.env.SAP_DEFAULT_OAUTH_BASE_URL=`https://${environment}.example.invalid`;
    // MCP discovery must not depend on SAGE client configuration.
    delete process.env.SAP_DEFAULT_OAUTH_CLIENTS;
    const base=process.env.SAP_DEFAULT_OAUTH_BASE_URL;
    expect(authorizationServerMetadata(base,'https://ias.example.invalid','openid')).toMatchObject({
      authorization_endpoint:base+'/mcp-oauth/authorize',registration_endpoint:base+'/mcp-oauth/register',
      grant_types_supported:['authorization_code','refresh_token']
    });
    expect(protectedResourceMetadata(base,'openid')).toMatchObject({resource:base+'/mcp-auth',authorization_servers:[base]});
  });
  it.each(['dev','prod'])('selects the %s MCP resource rather than a fixed client ID or SAGE scopes',environment=>{
    const base=`https://${environment}.example.invalid`;
    process.env.SAP_DEFAULT_OAUTH_BASE_URL=base;
    process.env.SAP_DEFAULT_OAUTH_CLIENTS=JSON.stringify([
      {id:'sage-'+environment,redirectUris:['http://127.0.0.1:0/oauth/callback'],scopes:['openid','Tutorial.Author'],resource:base+'/sage'},
      {id:'tutorials-mcp-'+environment,redirectUris:['http://127.0.0.1:0/oauth/callback'],scopes:['openid'],resource:base+'/mcp-auth'}
    ]);
    expect(authorizationServerMetadata(base,'https://ias.example.invalid','openid').scopes_supported).toEqual(['openid']);
    expect(protectedResourceMetadata(base,'openid')).toMatchObject({resource:base+'/mcp-auth',authorization_servers:[base+'/sap-oauth']});
  });
  it.each(['missing','ambiguous','disabled'])('fails both discovery documents closed for %s MCP opt-in configuration',scenario=>{
    const clients=JSON.parse(process.env.SAP_DEFAULT_OAUTH_CLIENTS);
    if(scenario==='missing') clients[0].resource='https://dev.example.invalid/sage';
    if(scenario==='ambiguous') clients.push({...clients[0],id:'another-mcp'});
    if(scenario==='disabled') process.env.SAP_DEFAULT_OAUTH_ENABLED='false';
    process.env.SAP_DEFAULT_OAUTH_CLIENTS=JSON.stringify(clients);
    for(const url of ['/.well-known/oauth-protected-resource','/.well-known/oauth-authorization-server']) {
      const res={writeHead(status){this.statusCode=status;},end(body){this.body=body;}};
      wellKnownOAuthHandler({method:'GET',url,headers:{host:'dev.example.invalid'}},res,()=>{});
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({error:'oauth_metadata_unavailable'});
    }
  });
});
