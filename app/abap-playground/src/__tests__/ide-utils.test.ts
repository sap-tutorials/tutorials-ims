import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { decodeWorkspaceFromHash, encodeWorkspaceToHash } from '../lib/share-url';
import { buildAbapGitZipBytes } from '../lib/abapgit-zip';
import { STARTER_TEMPLATES } from '../data/starters';

const require = createRequire(import.meta.url);

describe('Web IDE Share URL & abapGit Export Utilities', () => {
  it('roundtrips a multi-file ABAP + CDS workspace through compressed URL hash', async () => {
    const files = [
      { name: 'zi_test.ddls.asddls', content: 'define view entity ZI_Test as select from /dmo/carrier { key carrier_id }' },
      { name: 'zcl_run.clas.abap', content: 'out->write( `Hello Horizon!` ).' },
    ];
    const hash = await encodeWorkspaceToHash(files, 'zcl_run.clas.abap', 'My Demo');
    expect(hash.startsWith('ws=')).toBe(true);

    const decoded = await decodeWorkspaceFromHash(`#${hash}`);
    expect(decoded).not.toBeNull();
    expect(decoded!.title).toBe('My Demo');
    expect(decoded!.active).toBe('zcl_run.clas.abap');
    expect(decoded!.files).toEqual(files);
  });

  it('generates a valid PKZIP archive containing .abapgit.xml and src/ artifacts', () => {
    const zip = buildAbapGitZipBytes([
      { name: 'zcl_demo.clas.abap', content: 'CLASS zcl_demo DEFINITION PUBLIC. ENDCLASS.' },
    ]);
    // Verify PK\x03\x04 local file signature
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);

    const ascii = new TextDecoder().decode(zip);
    expect(ascii).toContain('.abapgit.xml');
    expect(ascii).toContain('src/zcl_demo.clas.abap');
  });

  it('compiles and executes all runnable Web IDE starter templates (including ABAP 2611/2702 & SQL CTE/Window) via WebAssembly', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    for (const tpl of STARTER_TEMPLATES) {
      if (tpl.id === 'clean-core-gatekeeper') continue;
      const res = JSON.parse(
        wasm.runWorkspaceJson(
          JSON.stringify({
            files: tpl.files,
            runUnitTests: Boolean(tpl.runUnitOnLoad),
          })
        )
      );
      expect(res.diagnostics, `template ${tpl.id} diagnostics`).toEqual([]);
      expect(res.execution?.runtimeError, `template ${tpl.id} runtimeError`).toBeUndefined();
    }
  });
});
