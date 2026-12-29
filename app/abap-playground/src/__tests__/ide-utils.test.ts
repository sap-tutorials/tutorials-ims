import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { decodeWorkspaceFromHash, encodeWorkspaceToHash } from '../lib/share-url';
import { buildAbapGitZipBytes } from '../lib/abapgit-zip';
import { STARTER_TEMPLATES, buildNewArtifactFile } from '../data/starters';
import { splitPathAndQuery } from '../store/usePlaygroundStore';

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

  it('uses Clean ABAP naming without Hungarian notation across all starter templates', () => {
    const hungarianRe =
      /\b(lv|lt|ls|lo|lr|iv|is|it|io|ir|ev|es|et|cv|cs|ct|rv|rs|rt|mv|ms|mt|ty)_[a-zA-Z0-9_]+/gi;
    const allowedPredicates = new Set(['is_enabled', 'is_2027', 'is_draft', 'is_active']);
    for (const tpl of STARTER_TEMPLATES) {
      for (const f of tpl.files) {
        const hits = [...f.content.matchAll(hungarianRe)]
          .map((m) => m[0])
          .filter((id) => !allowedPredicates.has(id.toLowerCase()));
        expect(hits, `${tpl.id}/${f.name} should not use Hungarian notation`).toEqual([]);
      }
    }
    const scratch = buildNewArtifactFile('scratchpad', 'z_demo');
    const scratchHits = [...scratch.content.matchAll(hungarianRe)].map((m) => m[0]);
    expect(scratchHits).toEqual([]);
  });

  it('compiles and executes all runnable Web IDE starter templates (including ABAP 2611/2702 & SQL CTE/Window) via WebAssembly', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    for (const tpl of STARTER_TEMPLATES) {
      if (tpl.id === 'clean-core-gatekeeper') continue;
      if (tpl.publishOnLoad) {
        const comp = JSON.parse(
          wasm.compileScriptWorkspaceJson(JSON.stringify({ files: tpl.files }))
        );
        expect(comp.ok, `template ${tpl.id} compile ok`).toBe(true);
        expect(comp.diagnostics, `template ${tpl.id} diagnostics`).toEqual([]);
        expect(
          (comp.services?.length ?? 0) + (comp.httpHandlers?.length ?? 0),
          `template ${tpl.id} exposes at least one service`
        ).toBeGreaterThan(0);
        wasm.disposeProgramJson(JSON.stringify({ programId: comp.programId }));
        continue;
      }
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

  it('publishes and serves the RAP OData V4 starter (CSDL $metadata, DCL roles, POST, bound action, and persistent DB)', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'rap-odata-v4-service')!;
    const comp = JSON.parse(
      wasm.compileScriptWorkspaceJson(JSON.stringify({ files: tpl.files }))
    );
    expect(comp.ok).toBe(true);
    expect(comp.services).toHaveLength(1);
    expect(comp.services[0].displayName).toBe('ZUI_Travel_O4');

    const pid = comp.programId;

    // 1. $metadata returns valid CSDL 4.0 XML with bound actions
    const meta = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          serviceName: 'ZUI_TRAVEL_O4',
          request: { method: 'GET', path: '/odata/v4/ZUI_Travel_O4/$metadata' },
        })
      )
    );
    expect(meta.ok).toBe(true);
    expect(meta.result.response.body).toContain('<edmx:Edmx Version="4.0"');
    expect(meta.result.response.body).toContain('ACCEPTTRAVEL');

    // 2. DCL filtering: empty roles sees only Accepted ('A'); '*' sees all travels
    const restricted = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          serviceName: 'ZUI_TRAVEL_O4',
          context: { roles: [] },
          request: { method: 'GET', path: '/odata/v4/ZUI_Travel_O4/Travel', query: { $count: 'true' } },
        })
      )
    );
    const unrestricted = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          serviceName: 'ZUI_TRAVEL_O4',
          context: { roles: ['*'] },
          request: { method: 'GET', path: '/odata/v4/ZUI_Travel_O4/Travel', query: { $count: 'true' } },
        })
      )
    );
    const restrictedRows = JSON.parse(restricted.result.response.body).value;
    const unrestrictedRows = JSON.parse(unrestricted.result.response.body).value;
    expect(unrestrictedRows.length).toBeGreaterThan(restrictedRows.length);

    // 3. POST creates a Travel via RAP + returns updatedTables for session persistence
    const created = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: pid,
          serviceName: 'ZUI_TRAVEL_O4',
          context: { roles: ['*'] },
          request: {
            method: 'POST',
            path: '/odata/v4/ZUI_Travel_O4/Travel',
            body: JSON.stringify({
              AgencyId: '070001',
              CustomerId: '000001',
              BeginDate: '2027-07-01',
              EndDate: '2027-07-10',
              BookingFee: 25,
              TotalPrice: 1200,
              CurrencyCode: 'EUR',
              Description: 'Phase 1 Vitest OData Trip',
            }),
          },
        })
      )
    );
    expect(created.ok).toBe(true);
    expect(created.result.response.status).toBe(201);
    expect(created.updatedTables['/DMO/TRAVEL']).toBeDefined();

    // 4. F8 Data Preview receives updatedTables and sees the new persisted Travel
    const preview = JSON.parse(
      wasm.previewEntityJson(
        JSON.stringify({
          files: tpl.files,
          entityName: 'ZI_RAP_Travel_O4',
          tables: created.updatedTables,
        })
      )
    );
    expect(preview.ok).toBe(true);
    expect(JSON.stringify(preview.preview)).toContain('Phase 1 Vitest OData Trip');

    wasm.disposeProgramJson(JSON.stringify({ programId: pid }));
  });

  it('publishes and serves the ICM HTTP starter (IF_HTTP_SERVICE_EXTENSION) with query filtering', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'abap-http-service')!;
    const comp = JSON.parse(
      wasm.compileScriptWorkspaceJson(JSON.stringify({ files: tpl.files }))
    );
    expect(comp.ok).toBe(true);
    expect(comp.httpHandlers).toEqual(['ZCL_FLIGHT_HTTP_API']);

    const { path, query } = splitPathAndQuery('/flights?carrier=LH');
    const resp = JSON.parse(
      wasm.handleHttpJson(
        JSON.stringify({
          programId: comp.programId,
          className: 'ZCL_FLIGHT_HTTP_API',
          request: { method: 'GET', path, query },
        })
      )
    );
    expect(resp.ok).toBe(true);
    expect(resp.result.response.status).toBe(200);
    const flights = JSON.parse(resp.result.response.body);
    expect(Array.isArray(flights)).toBe(true);
    expect(flights.length).toBeGreaterThan(0);
    expect(flights.every((f: { carrierId: string }) => f.carrierId === 'LH')).toBe(true);

    wasm.disposeProgramJson(JSON.stringify({ programId: comp.programId }));
  });

  it('runs the full RAP100 Travel App starter end-to-end (seed, ABAP Unit, UI metadata, draft lifecycle, actions & feature control)', () => {
    const wasm = require('../../../../srv/lib/abap-wasm/abap_cloud_wasm.js');
    const tpl = STARTER_TEMPLATES.find((t) => t.id === 'rap100-travel-app')!;
    expect(tpl).toBeDefined();

    // 1. Run Ex 8 ABAP Unit test inside WASM
    const unitRes = JSON.parse(
      wasm.runWorkspaceJson(JSON.stringify({ files: tpl.files, runUnitTests: true }))
    );
    expect(unitRes.ok).toBe(true);
    expect(unitRes.execution.unitTests).toHaveLength(1);
    expect(unitRes.execution.unitTests[0].passed).toBe(true);

    // 2. Run Ex 1 data generator -> seeds ZRAP100_ATRAV in sessionTables
    const seedRes = JSON.parse(
      wasm.runWorkspaceJson(JSON.stringify({ files: tpl.files, runUnitTests: false }))
    );
    expect(seedRes.ok).toBe(true);
    const sessionTables: Record<string, unknown[]> = { ...(seedRes.updatedTables || {}) };
    expect(sessionTables['ZRAP100_ATRAV']).toHaveLength(6);

    // 3. Publish OData V4 service -> exposes rich UI metadata & action parameter definitions
    const comp = JSON.parse(
      wasm.compileScriptWorkspaceJson(JSON.stringify({ files: tpl.files }))
    );
    expect(comp.ok).toBe(true);
    const srv = comp.services[0];
    expect(srv.displayName).toBe('ZRAP100_UI_TRAVEL');
    const travelEnt = srv.entities[0];
    expect(travelEnt.withDraft).toBe(true);
    expect(travelEnt.uiMetadata?.headerInfo?.typeName).toBe('Travel');
    const deductDef = travelEnt.actionDefs.find(
      (a: { name: string }) => a.name === 'DEDUCTDISCOUNT'
    );
    expect(deductDef?.params?.[0]?.name).toBe('DISCOUNT_PERCENT');

    // 4. Draft lifecycle across stateless WASM calls: POST draft -> Prepare fail (target field) -> PATCH fix -> Activate!
    const draftCreate = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: '/odata/v4/ZRAP100_UI_TRAVEL/Travel',
            body: JSON.stringify({ IsActiveEntity: false }),
          },
        })
      )
    );
    expect(draftCreate.ok).toBe(true);
    expect(draftCreate.result.response.status).toBe(201);
    Object.assign(sessionTables, draftCreate.updatedTables || {});
    const draftRow = JSON.parse(draftCreate.result.response.body);
    expect(draftRow.IsActiveEntity).toBe(false);
    const draftId = draftRow.travelID;

    // Draft Prepare rejects missing mandatory CustomerID with field target
    const prepFail = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='${draftId}',IsActiveEntity=false)/draftPrepare`,
            body: '{}',
          },
        })
      )
    );
    expect(prepFail.result.response.status).toBe(400);
    const prepErr = JSON.parse(prepFail.result.response.body);
    expect(prepErr.error.details.some((d: { target?: string }) => d.target === 'customerID')).toBe(
      true
    );

    // PATCH draft with valid values, then Activate!
    const patchDraft = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'PATCH',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='${draftId}',IsActiveEntity=false)`,
            body: JSON.stringify({
              AgencyID: '070001',
              CustomerID: '000001',
              BeginDate: '2027-09-01',
              EndDate: '2027-09-10',
              BookingFee: 80,
              TotalPrice: 1200,
              CurrencyCode: 'EUR',
              Description: 'Fiori Draft Travel',
            }),
          },
        })
      )
    );
    expect(patchDraft.ok).toBe(true);
    Object.assign(sessionTables, patchDraft.updatedTables || {});

    const activated = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='${draftId}',IsActiveEntity=false)/draftActivate`,
            body: '{}',
          },
        })
      )
    );
    expect(activated.ok).toBe(true);
    Object.assign(sessionTables, activated.updatedTables || {});
    const actRow = JSON.parse(activated.result.response.body);
    expect(actRow.IsActiveEntity).toBe(true);
    expect(actRow['@sap.features'].update).toBe(true);

    // Parameterized action deductDiscount (25% off 80 -> 60) + acceptTravel -> disables update!
    const disc = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='${draftId}',IsActiveEntity=true)/deductDiscount`,
            body: JSON.stringify({ discount_percent: 25 }),
          },
        })
      )
    );
    expect(disc.ok).toBe(true);
    expect(JSON.parse(disc.result.response.body).bookingFee).toBe(60);
    Object.assign(sessionTables, disc.updatedTables || {});

    const accepted = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='${draftId}',IsActiveEntity=true)/acceptTravel`,
            body: '{}',
          },
        })
      )
    );
    expect(accepted.ok).toBe(true);
    const accRow = JSON.parse(accepted.result.response.body);
    expect(accRow.overallStatus).toBe('A');
    expect(accRow['@sap.features'].update).toBe(false);
    expect(accRow['@sap.features'].actions.EDIT).toBe(false);

    // 5. Invalid deductDiscount reports accurate projection target field (`bookingFee`, not positional!)
    const badDisc = JSON.parse(
      wasm.handleOdataJson(
        JSON.stringify({
          programId: comp.programId,
          tables: sessionTables,
          request: {
            method: 'POST',
            path: `/odata/v4/ZRAP100_UI_TRAVEL/Travel(TravelID='00000002',IsActiveEntity=true)/deductDiscount`,
            body: JSON.stringify({ discount_percent: 150 }),
          },
        })
      )
    );
    expect(badDisc.result.response.status).toBe(400);
    const badDiscErr = JSON.parse(badDisc.result.response.body);
    expect(
      badDiscErr.error.details.some((d: { target?: string }) => d.target === 'bookingFee')
    ).toBe(true);

    // 6. Ex 9 activeFile entrypoint selection runs `zrap100_cl_eml.clas.abap` against sessionTables!
    const emlRes = JSON.parse(
      wasm.runWorkspaceJson(
        JSON.stringify({
          files: tpl.files,
          tables: sessionTables,
          activeFile: 'zrap100_cl_eml.clas.abap',
          runUnitTests: false,
        })
      )
    );
    expect(emlRes.ok).toBe(true);
    expect(emlRes.plainConsole).toContain('Exercise 9.2: READ Travel BO instance (00000001)');

    wasm.disposeProgramJson(JSON.stringify({ programId: comp.programId }));
  });

  it('builds SRVD, DCL, and HTTP artifacts and preserves extensions in abapGit zip export', () => {
    const srvd = buildNewArtifactFile('srvd', 'ZUI_Demo_O4');
    const dcl = buildNewArtifactFile('dcl', 'ZI_Demo');
    const http = buildNewArtifactFile('http', 'zcl_demo_api');
    expect(srvd.name).toBe('zui_demo_o4.srvd.srvdsrv');
    expect(dcl.name).toBe('zi_demo.dcls.asdcls');
    expect(http.name).toBe('zcl_demo_api.clas.abap');

    const zip = buildAbapGitZipBytes([srvd, dcl, http]);
    const ascii = new TextDecoder().decode(zip);
    expect(ascii).toContain('src/zui_demo_o4.srvd.srvdsrv');
    expect(ascii).toContain('src/zi_demo.dcls.asdcls');
    expect(ascii).toContain('src/zcl_demo_api.clas.abap');
  });
});
