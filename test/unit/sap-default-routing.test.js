import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const config=JSON.parse(readFileSync(new URL('../../approuter/xs-app.json',import.meta.url),'utf8'));
const routeFor=path=>config.routes.find(route=>new RegExp(route.source).test(path));
describe('SAP-default privileged entry points',()=>{
  it.each(['/admin-ui/','/admin/VerifiedPrincipals','/author/Tags','/tutorials-qa/example','/content/media-qa/image-source?url=example'])('pins %s while retaining authentication and scope checks',path=>{
    const route=routeFor(path);
    expect(route.authenticationType).toBe('xsuaa');
    expect(route.identityProvider).toBe('sap.default');
    expect(route.dynamicIdentityProvider).toBe(false);
    if(path!=='/admin-ui/')expect(route.scope).toBeTruthy();
  });
  it('keeps provider selection available for end-user login and prerelease',()=>{
    expect(routeFor('/login').dynamicIdentityProvider).toBe(true);
    expect(routeFor('/tutorials-prerelease/example').identityProvider).toBeUndefined();
    expect(routeFor('/tutorials-prerelease/example').scope).toBe('$XSAPPNAME.Tutorial.PreRelease');
  });
  it('protects both registration assets and the broker completion before serving static files',()=>{
    for(const path of ['/account/identity-registration','/account/identity-registration.html','/account/identity-registration.js','/sap-oauth/complete?txn=synthetic']){
      const route=routeFor(path);expect(route.authenticationType).toBe('xsuaa');expect(route.identityProvider).toBe('sap.default');
    }
  });
  it('accepts the routing configuration in the installed AppRouter schema',()=>{
    const validators=require('../../approuter/node_modules/@sap/approuter/lib/configuration/validators.js');
    expect(()=>validators.validateXsApp({ authenticationMethod:config.authenticationMethod, routes:structuredClone(config.routes) }, undefined, fileURLToPath(new URL('../../approuter/',import.meta.url)))).not.toThrow();
  });
});
