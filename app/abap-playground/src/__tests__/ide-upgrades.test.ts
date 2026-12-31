import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  AFF_FILE_ACCEPT,
  buildAbapGitZipBytes,
  importAbapGitZip,
  normalizeAbapGitFilename,
} from '../lib/abapgit-zip';
import {
  MAX_SAFE_SHARE_URL_LEN,
  encodeWorkspaceToShareUrl,
} from '../lib/share-url';
import {
  buildODataSearchQuery,
  classifyAffFile,
  computeAbapCdsFoldRange,
  evaluateDebugCondition,
  extractDocumentSymbolsFallback,
  extractODataEtag,
  parseCsdlMetadata,
  parseSapMessagesHeader,
  replaceInWorkspaceFile,
  resolveDebugPath,
  searchWorkspaceFiles,
} from '../lib/ide-helpers';
import {
  STARTER_TEMPLATES,
  buildNewArtifactFile,
  type ArtifactKind,
} from '../data/starters';
import type { DebugValueView, SyState } from '../types/playground';

const require = createRequire(import.meta.url);

/** Helper that builds a real Deflate-compressed (method 8) PKZIP buffer using standard CompressionStream. */
async function buildDeflatedZip(entries: Array<{ path: string; content: string }>): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const compressedEntries: Array<{
    pathBytes: Uint8Array;
    comp: Uint8Array;
    uncompLen: number;
  }> = [];

  for (const e of entries) {
    const raw = enc.encode(e.content);
    const cs = new CompressionStream('deflate-raw');
    const w = cs.writable.getWriter();
    void w.write(raw as unknown as BufferSource);
    void w.close();
    const comp = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    compressedEntries.push({
      pathBytes: enc.encode(e.path),
      comp,
      uncompLen: raw.length,
    });
  }

  let localTotal = 0;
  let centralTotal = 0;
  for (const e of compressedEntries) {
    localTotal += 30 + e.pathBytes.length + e.comp.length;
    centralTotal += 46 + e.pathBytes.length;
  }

  const out = new Uint8Array(localTotal + centralTotal + 22);
  const view = new DataView(out.buffer);
  let off = 0;
  const offsets: number[] = [];

  for (const e of compressedEntries) {
    offsets.push(off);
    view.setUint32(off, 0x04034b50, true);
    view.setUint16(off + 4, 20, true);
    view.setUint16(off + 6, 0x0800, true);
    view.setUint16(off + 8, 8, true); // Deflate!
    view.setUint32(off + 18, e.comp.length, true);
    view.setUint32(off + 22, e.uncompLen, true);
    view.setUint16(off + 26, e.pathBytes.length, true);
    out.set(e.pathBytes, off + 30);
    out.set(e.comp, off + 30 + e.pathBytes.length);
    off += 30 + e.pathBytes.length + e.comp.length;
  }

  const cdStart = off;
  compressedEntries.forEach((e, idx) => {
    view.setUint32(off, 0x02014b50, true);
    view.setUint16(off + 4, 20, true);
    view.setUint16(off + 6, 20, true);
    view.setUint16(off + 8, 0x0800, true);
    view.setUint16(off + 10, 8, true); // Deflate!
    view.setUint32(off + 20, e.comp.length, true);
    view.setUint32(off + 24, e.uncompLen, true);
    view.setUint16(off + 28, e.pathBytes.length, true);
    view.setUint32(off + 42, offsets[idx], true);
    out.set(e.pathBytes, off + 46);
    off += 46 + e.pathBytes.length;
  });

  view.setUint32(off, 0x06054b50, true);
  view.setUint16(off + 8, compressedEntries.length, true);
  view.setUint16(off + 10, compressedEntries.length, true);
  view.setUint32(off + 12, off - cdStart, true);
  view.setUint32(off + 16, cdStart, true);

  return out;
}

describe('1. Full AFF Object Support & abapGit .zip Import/Export Round-Trip', () => {
  it('scaffolds all 7 new AFF/CDS object types with valid DDL / AFF JSON', () => {
    const newKinds: ArtifactKind[] = [
      'table_entity',
      'cds_type',
      'dtel',
      'doma',
      'stru',
      'msag',
      'srvb',
    ];
    for (const k of newKinds) {
      const f = buildNewArtifactFile(k, `Z_${k}_demo`);
      expect(f.name.length).toBeGreaterThan(4);
      expect(f.content.length).toBeGreaterThan(20);
      if (f.name.endsWith('.json')) {
        const parsed = JSON.parse(f.content) as { formatVersion?: string; header?: unknown };
        expect(parsed.formatVersion).toBe('1');
        expect(parsed.header).toBeDefined();
      }
    }

    expect(buildNewArtifactFile('table_entity', 'ZTE_DEMO').content).toContain(
      'define root table entity ZTE_DEMO'
    );
    expect(buildNewArtifactFile('cds_type', 'ZTY_STAT').content).toContain('define type ZTY_STAT');
    expect(buildNewArtifactFile('stru', 'zstr_item').name).toBe('zstr_item.stru.abap');
    expect(buildNewArtifactFile('stru', 'zstr_item').content).toContain('define structure zstr_item');
    expect(buildNewArtifactFile('dtel', 'ZDE_ID').name).toBe('zde_id.dtel.json');
    expect(buildNewArtifactFile('doma', 'ZDO_CODE').name).toBe('zdo_code.doma.json');
    expect(buildNewArtifactFile('msag', 'ZCM_ERR').name).toBe('zcm_err.msag.json');
    expect(buildNewArtifactFile('srvb', 'ZUI_SRV').name).toBe('zui_srv.srvb.json');
  });

  it('classifies all 13 AFF object types with proper badges, groups, and mode labels', () => {
    const cases: Array<[string, string, string]> = [
      ['zcl_a.clas.abap', 'CLAS', 'abap'],
      ['zif_a.intf.abap', 'INTF', 'abap'],
      ['zi_v.ddls.asddls', 'DDLS', 'cds'],
      ['zi_v.bdef.asbdef', 'BDEF', 'cds'],
      ['zc_v.ddlx.asddlxs', 'DDLX', 'cds'],
      ['zi_v.dcls.asdcls', 'DCLS', 'cds'],
      ['zui_s.srvd.srvdsrv', 'SRVD', 'service'],
      ['zui_s.srvb.json', 'SRVB', 'service'],
      ['ztab.tabl.abap', 'TABL', 'ddic'],
      ['zstr.stru.abap', 'STRU', 'ddic'],
      ['zde.dtel.json', 'DTEL', 'ddic'],
      ['zdo.doma.json', 'DOMA', 'ddic'],
      ['zcm.msag.json', 'MSAG', 'ddic'],
    ];
    for (const [fname, badge, group] of cases) {
      const info = classifyAffFile(fname);
      expect(info.badge).toBe(badge);
      expect(info.group).toBe(group);
      expect(normalizeAbapGitFilename(fname)).toBe(fname);
    }
    expect(AFF_FILE_ACCEPT).toContain('.zip');
    expect(AFF_FILE_ACCEPT).toContain('.json');
    expect(AFF_FILE_ACCEPT).toContain('.stru');
  });

  it('round-trips Stored (method 0) and Deflate (method 8) abapGit .zip archives cleanly', async () => {
    const sourceFiles = [
      buildNewArtifactFile('class', 'zcl_zip_test'),
      buildNewArtifactFile('dtel', 'zde_zip_test'),
      buildNewArtifactFile('doma', 'zdo_zip_test'),
      buildNewArtifactFile('stru', 'zstr_zip_test'),
      buildNewArtifactFile('msag', 'zcm_zip_test'),
      buildNewArtifactFile('srvb', 'zui_zip_test'),
    ];

    // Stored ZIP round-trip
    const storedBytes = buildAbapGitZipBytes(sourceFiles);
    const restoredStored = await importAbapGitZip(storedBytes);
    expect(restoredStored).toEqual(sourceFiles);

    // Deflate-compressed ZIP (typical GitHub / abapGit download with repo-main/src/ prefix + .abapgit.xml)
    const deflatedBytes = await buildDeflatedZip([
      { path: 'my-repo-main/.abapgit.xml', content: '<abapGit/>' },
      { path: 'my-repo-main/README.md', content: '# Demo' },
      { path: 'my-repo-main/src/zcl_zip_test.clas.xml', content: '<abapGit/>' },
      ...sourceFiles.map((f) => ({ path: `my-repo-main/src/${f.name}`, content: f.content })),
    ]);
    const restoredDeflated = await importAbapGitZip(deflatedBytes);
    expect(restoredDeflated).toEqual(sourceFiles);
  });
});

describe('2. Editor Upgrades: Code Folding, Symbols Outline & Workspace Find/Replace', () => {
  it('computes fold ranges for ABAP block statements and CDS/BDEF curly-brace blocks', () => {
    const abapLines = [
      'CLASS zcl_demo DEFINITION PUBLIC.',
      '  PUBLIC SECTION.',
      '    METHODS run.',
      'ENDCLASS.',
      'CLASS zcl_demo IMPLEMENTATION.',
      '  METHOD run.',
      '    IF sy-subrc = 0.',
      '      LOOP AT lt_items INTO DATA(ls_i).',
      '        TRY.',
      '          CASE ls_i-code.',
      "            WHEN 'A'.",
      '          ENDCASE.',
      '        ENDTRY.',
      '      ENDLOOP.',
      '    ENDIF.',
      '  ENDMETHOD.',
      'ENDCLASS.',
    ];
    expect(computeAbapCdsFoldRange(abapLines, 0)).toEqual({ fromLine: 0, toLine: 3 });
    expect(computeAbapCdsFoldRange(abapLines, 4)).toEqual({ fromLine: 4, toLine: 16 });
    expect(computeAbapCdsFoldRange(abapLines, 5)).toEqual({ fromLine: 5, toLine: 15 });
    expect(computeAbapCdsFoldRange(abapLines, 6)).toEqual({ fromLine: 6, toLine: 14 });
    expect(computeAbapCdsFoldRange(abapLines, 7)).toEqual({ fromLine: 7, toLine: 13 });
    expect(computeAbapCdsFoldRange(abapLines, 8)).toEqual({ fromLine: 8, toLine: 12 });
    expect(computeAbapCdsFoldRange(abapLines, 9)).toEqual({ fromLine: 9, toLine: 11 });

    const cdsLines = [
      'define root table entity ZTE_ORDER {',
      '  key order_id : abap.char(10);',
      '      amount   : abap.int4;',
      '}',
    ];
    expect(computeAbapCdsFoldRange(cdsLines, 0)).toEqual({ fromLine: 0, toLine: 3 });
  });

  it('extracts fallback document symbols across ABAP, BDEF, CDS, and AFF JSON', () => {
    const abapSyms = extractDocumentSymbolsFallback(
      'zcl_demo.clas.abap',
      'CLASS zcl_demo IMPLEMENTATION.\n  METHOD if_oo_adt_classrun~main.\n  ENDMETHOD.\nENDCLASS.'
    );
    expect(abapSyms.map((s) => `${s.kind}:${s.name}`)).toEqual([
      'class:zcl_demo',
      'method:if_oo_adt_classrun~main',
    ]);

    const bdefSyms = extractDocumentSymbolsFallback(
      'zi_ord.bdef.asbdef',
      'define behavior for ZI_ORD alias Ord {\n  static action markAll;\n  function calcTax result [1] $self;\n  validation checkAmt on save { create; }\n}'
    );
    expect(bdefSyms.map((s) => `${s.kind}:${s.name}`)).toContain('action:markAll');
    expect(bdefSyms.map((s) => `${s.kind}:${s.name}`)).toContain('function:calcTax');
    expect(bdefSyms.map((s) => `${s.kind}:${s.name}`)).toContain('validation:checkAmt');

    const msagFile = buildNewArtifactFile('msag', 'zcm_test');
    const msagSyms = extractDocumentSymbolsFallback(msagFile.name, msagFile.content);
    expect(msagSyms.some((s) => s.name === 'MSG 001')).toBe(true);
  });

  it('performs workspace-wide Find & Replace with plain, case-sensitive, and regex modes', () => {
    const files = [
      { name: 'a.abap', content: 'DATA lv_foo TYPE i.\nlv_foo = 1.\nlv_FOO = 2.' },
      { name: 'b.abap', content: 'out->write( lv_foo ).' },
    ];

    const ci = searchWorkspaceFiles(files, 'lv_foo', { caseSensitive: false });
    expect(ci.totalMatches).toBe(4);
    expect(ci.groups).toHaveLength(2);

    const cs = searchWorkspaceFiles(files, 'lv_foo', { caseSensitive: true });
    expect(cs.totalMatches).toBe(3);

    const singleRep = replaceInWorkspaceFile(files[0].content, 'lv_foo', 'lv_bar', {
      caseSensitive: true,
      onlyIndex: 1,
    });
    expect(singleRep.count).toBe(1);
    expect(singleRep.content).toBe('DATA lv_foo TYPE i.\nlv_bar = 1.\nlv_FOO = 2.');

    const regexRep = replaceInWorkspaceFile('lv_a = 10; lv_b = 20;', 'lv_([a-z])', 'gv_$1', {
      regex: true,
      caseSensitive: true,
    });
    expect(regexRep.count).toBe(2);
    expect(regexRep.content).toBe('gv_a = 10; gv_b = 20;');

    const badRegex = searchWorkspaceFiles(files, '[unclosed', { regex: true });
    expect(badRegex.regexError).toBeDefined();
  });
});

describe('3. OData V4 Helpers ($search, sap-messages, ETag, CSDL $metadata) & New Starters in WASM', () => {
  it('builds OData V4 $search expressions, parses sap-messages severities 1-4, and extracts ETags', () => {
    expect(buildODataSearchQuery('EUR')).toBe('EUR');
    expect(buildODataSearchQuery('Berlin Munich')).toBe('"Berlin Munich"');
    expect(buildODataSearchQuery('Berlin OR Munich')).toBe('Berlin OR Munich');
    expect(buildODataSearchQuery('   ')).toBeNull();

    const msgs = parseSapMessagesHeader({
      'Sap-Messages': JSON.stringify([
        { code: 'Z01', message: 'Saved OK', numericSeverity: 1 },
        { code: 'Z02', message: 'Note', numericSeverity: 2 },
        { code: 'Z03', message: 'Price high', target: 'TotalPrice', numericSeverity: 3 },
        { code: 'Z04', message: 'Rejected', numericSeverity: 4 },
      ]),
    });
    expect(msgs).toHaveLength(4);
    expect(msgs.map((m) => m.numericSeverity)).toEqual([1, 2, 3, 4]);
    expect(msgs[2].target).toBe('TotalPrice');

    expect(extractODataEtag({ '@odata.etag': 'W/"20261231120000"' })).toBe('W/"20261231120000"');
    expect(extractODataEtag({}, { etag: 'W/"abc123"' })).toBe('W/"abc123"');
  });

  it('runs the XCO Cloud Library Tour starter cleanly in WebAssembly', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'xco-cloud-library-tour')!;
    expect(tpl).toBeDefined();
    const res = JSON.parse(
      wasm.runWorkspaceJson(JSON.stringify({ files: tpl.files, runUnitTests: false }))
    );
    expect(res.ok).toBe(true);
    expect(res.diagnostics).toEqual([]);
    expect(res.plainConsole).toContain('SAP-ABAP_CLOUD_XCO-2026');
    expect(res.plainConsole).toContain('XCO_CP_TIME / DATE');
    expect(res.plainConsole).toContain('carrierId');
    expect(res.plainConsole).toContain('XCO_CP_ABAP exists=X; RTTI found 4 struct components');
  });

  it('publishes CDS Table Entity + RAP Functions starter, parses CSDL $metadata, and runs $search + Deep Insert + Functions', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'cds-table-entity-rap-functions')!;
    expect(tpl).toBeDefined();

    // 1. Seed CDS Table Entities via classrun
    const seed = JSON.parse(
      wasm.runWorkspaceJson(JSON.stringify({ files: tpl.files, runUnitTests: false }))
    );
    expect(seed.ok).toBe(true);
    expect(seed.plainConsole).toContain('Seeded 2 Orders & 2 Items');
    expect(seed.plainConsole).toContain('getOrderSummary: 2');
    const sessionTables: Record<string, unknown[]> = { ...(seed.updatedTables || {}) };

    // 2. Publish OData V4 Service & parse `$metadata` via parseCsdlMetadata
    const comp = JSON.parse(
      wasm.compileScriptWorkspaceJson(JSON.stringify({ files: tpl.files }))
    );
    expect(comp.ok).toBe(true);
    const pid = comp.programId;

    const metaRes = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          tables: sessionTables,
          request: { method: 'GET', path: '/odata/v4/ZUI_Order_TE_O4/$metadata' },
        })
      )
    );
    expect(metaRes.ok).toBe(true);
    const parsed = parseCsdlMetadata(metaRes.result.response.body);
    expect(parsed.entitySets.map((e) => e.name)).toEqual(['Orders', 'OrderItems']);
    const ordType = parsed.entityTypes.find((et) => et.name === 'OrdersType')!;
    expect(
      ordType.navigationProperties.some(
        (n) => n.name.toUpperCase() === '_ITEM' && n.isCollection
      )
    ).toBe(true);
    expect(parsed.actions.some((a) => a.name === 'MARKALLOPEN' && a.isCollectionBound)).toBe(true);
    expect(parsed.functions.some((f) => f.name === 'GETORDERSUMMARY' && f.isCollectionBound)).toBe(
      true
    );
    expect(parsed.functions.some((f) => f.name === 'CALCDISCOUNT' && !f.isCollectionBound)).toBe(
      true
    );

    // 3. Real OData V4 `$search`
    const searchRes = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          tables: sessionTables,
          request: {
            method: 'GET',
            path: '/odata/v4/ZUI_Order_TE_O4/Orders',
            query: { $search: buildODataSearchQuery('Acme')! },
          },
        })
      )
    );
    expect(searchRes.ok).toBe(true);
    const searchRows = JSON.parse(searchRes.result.response.body).value;
    expect(searchRows).toHaveLength(1);
    expect(searchRows[0].orderId).toBe('ORD-1001');

    // 4. OData V4 Deep Insert (POST /Orders with inline `_Item` child rows)
    const deepRes = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: '/odata/v4/ZUI_Order_TE_O4/Orders',
            body: JSON.stringify({
              OrderId: 'ORD-2001',
              CustomerName: 'Deep Insert Corp',
              Quantity: 3,
              UnitCode: 'EA',
              TotalAmount: 900,
              CurrencyCode: 'EUR',
              Status: 'O',
              _Item: [
                {
                  ItemNo: '0010',
                  Product: 'SAP Build Work Zone',
                  ItemQty: 3,
                  UnitCode: 'EA',
                  ItemPrice: 300,
                },
              ],
            }),
          },
        })
      )
    );
    expect(deepRes.ok).toBe(true);
    expect(deepRes.result.response.status).toBe(201);
    expect(deepRes.updatedTables['ZTE_ORDER_ITEM']?.length).toBeGreaterThanOrEqual(3);

    wasm.disposeProgramJson(JSON.stringify({ programId: pid }));
  });
});

describe('4. Debugger Conditional Breakpoints, Watch Expressions & Share-URL Guard', () => {
  const sampleSy: SyState = {
    subrc: 0,
    tabix: 2,
    index: 4,
    dbcnt: 10,
    datum: '20261231',
    uzeit: '120000',
    mandt: '100',
    sysid: 'CLD',
    uname: 'DEVELOPER',
    langu: 'E',
  };

  const sampleVars: Array<[string, DebugValueView]> = [
    ['LV_I', { kind: 'scalar', typeLabel: 'I', value: '5' }],
    ['LV_EMPTY', { kind: 'scalar', typeLabel: 'STRING', value: '' }],
    [
      'LS_ROW',
      {
        kind: 'struct',
        typeLabel: 'TY_FLIGHT',
        fields: [
          ['CARRID', { kind: 'scalar', typeLabel: 'C(3)', value: 'LH' }],
          ['PRICE', { kind: 'scalar', typeLabel: 'P(8,2)', value: '849.50' }],
        ],
      },
    ],
    [
      'LT_FLIGHTS',
      {
        kind: 'table',
        typeLabel: 'TY_FLIGHTS',
        rowCount: 2,
        columns: ['CARRID', 'PRICE'],
        rows: [
          ['LH', '849.50'],
          ['SQ', '1290.00'],
        ],
      },
    ],
  ];

  it('resolves watch expression paths for scalars, structs, indexed tables, and sy fields', () => {
    expect(resolveDebugPath(sampleVars, sampleSy, 'lv_i').value).toBe('5');
    expect(resolveDebugPath(sampleVars, sampleSy, 'ls_row-price').value).toBe('849.50');
    expect(resolveDebugPath(sampleVars, sampleSy, 'lt_flights[2]-carrid').value).toBe('SQ');
    expect(resolveDebugPath(sampleVars, sampleSy, 'sy-index').value).toBe('4');
    expect(resolveDebugPath(sampleVars, sampleSy, 'sy-uname').value).toBe('DEVELOPER');
    expect(resolveDebugPath(sampleVars, sampleSy, 'lv_missing').found).toBe(false);
  });

  it('evaluates conditional breakpoint expressions accurately', () => {
    expect(evaluateDebugCondition(sampleVars, sampleSy, 'lv_i > 3')).toBe(true);
    expect(evaluateDebugCondition(sampleVars, sampleSy, 'lv_i < 3')).toBe(false);
    expect(
      evaluateDebugCondition(sampleVars, sampleSy, "ls_row-carrid = 'LH' AND ls_row-price >= 500")
    ).toBe(true);
    expect(
      evaluateDebugCondition(sampleVars, sampleSy, "ls_row-carrid = 'SQ' OR sy-index = 4")
    ).toBe(true);
    expect(evaluateDebugCondition(sampleVars, sampleSy, 'lv_empty IS INITIAL')).toBe(true);
    expect(evaluateDebugCondition(sampleVars, sampleSy, 'lv_i IS NOT INITIAL')).toBe(true);
    expect(evaluateDebugCondition(sampleVars, sampleSy, "ls_row-carrid <> 'AA'")).toBe(true);
  });

  it('enforces MAX_SAFE_SHARE_URL_LEN (8000 chars) guard on oversized workspaces', async () => {
    expect(MAX_SAFE_SHARE_URL_LEN).toBe(8000);

    const small = await encodeWorkspaceToShareUrl(
      [{ name: 'demo.abap', content: 'out->write( `hi` ).' }],
      'demo.abap',
      'Small',
      'https://developers.sap.com/abap-playground/'
    );
    expect(small.exceedsSafeLimit).toBe(false);
    expect(small.warning).toBeUndefined();

    // Generate high-entropy incompressible content so compressed URL still exceeds 8000 chars
    let seed = 0x12345678;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}';
    let noisy = '';
    for (let i = 0; i < 12000; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noisy += alphabet[seed % alphabet.length];
    }
    const huge = await encodeWorkspaceToShareUrl(
      [{ name: 'huge.abap', content: noisy }],
      'huge.abap',
      'Huge',
      'https://developers.sap.com/abap-playground/'
    );
    expect(huge.exceedsSafeLimit).toBe(true);
    expect(huge.length).toBeGreaterThan(MAX_SAFE_SHARE_URL_LEN);
    expect(huge.warning).toContain('abapGit .zip');
  });
});
