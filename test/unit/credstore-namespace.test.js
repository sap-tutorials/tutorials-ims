import { describe,it,expect,vi,afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
vi.mock('@sap/xsenv',()=>({getServices:()=>({credstore:{url:'https://credential.example.invalid',username:'synthetic-user',password:'synthetic-test-password'}})}));
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetModules();});
describe('Credential Store namespace isolation',()=>{
  it.each([['tutorials-principals','tutorials-principals'],[undefined,'tutorials']])('uses the configured namespace with the existing safe default (%s)',async(value,expected)=>{
    if(value===undefined)delete process.env.CREDSTORE_NAMESPACE;else vi.stubEnv('CREDSTORE_NAMESPACE',value);
    vi.resetModules();const mod=await import('../../packages/core/credstore.js');mod._resetForTests();
    const fetch=vi.fn().mockResolvedValue({status:404,ok:false});vi.stubGlobal('fetch',fetch);
    expect(await mod.readSecret('PRINCIPAL_FINGERPRINT_KEYRING')).toBeNull();
    expect(fetch.mock.calls[0][1].headers['sapcp-credstore-namespace']).toBe(expected);
  });
  it('rejects invalid namespace configuration before sending a request',async()=>{
    vi.stubEnv('CREDSTORE_NAMESPACE','tutorials\r\nInjected: header');vi.resetModules();
    await expect(import('../../packages/core/credstore.js')).rejects.toThrow('invalid configured namespace');
  });
  it('gives SAGE only read access to its dedicated namespace and requires an explicit environment target',()=>{
    const base=YAML.parse(readFileSync(new URL('../../mta-sage.yaml',import.meta.url),'utf8'));
    const dev=YAML.parse(readFileSync(new URL('../../deploy/mta-sage-dev.mtaext',import.meta.url),'utf8'));
    const module=base.modules.find(module=>module.name==='tutorials-srv-sage');
    expect(module.properties.CREDSTORE_NAMESPACE).toBe('tutorials-principals');
    const binding=module.requires.find(binding=>binding.name==='tutorials-principal-credstore');
    expect(binding.parameters.config.authorization).toEqual({default_permissions:[],namespace_permissions:{'tutorials-principals':['read']}});
    expect(base.parameters['principal-credstore']).toContain('UNSET');
    expect(dev.parameters['principal-credstore']).toBe('tutorials-credstore');
  });
});
