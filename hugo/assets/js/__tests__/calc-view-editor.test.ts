// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildCalcGraphLayout,
  discoverWorkspaceDataSources,
  isCalcViewFile,
  parseCalcViewXml,
  propagateOutputsToSemantics,
  serializeCalcViewXml,
} from '../calc-view-model';
import { hydratePlatformPlayground } from '../platform-playground-embed';

const SINGLE_JOIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Calculation:scenario xmlns:Calculation="http://www.sap.com/ndb/BiModelCalculation.ecore" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="V_INTERACTION" applyPrivilegeType="NONE" dataCategory="DIMENSION" dimensionType="STANDARD" schemaVersion="3.0">
  <dataSources>
    <DataSource id="APP_INTERACTIONS_HEADERS">
      <resourceUri>APP_INTERACTIONS_HEADERS</resourceUri>
    </DataSource>
    <DataSource id="APP_INTERACTIONS_ITEMS">
      <resourceUri>APP_INTERACTIONS_ITEMS</resourceUri>
    </DataSource>
  </dataSources>
  <calculationViews>
    <calculationView xsi:type="Calculation:JoinView" id="Join_1" joinType="inner" cardinality="C1_1">
      <viewAttributes>
        <viewAttribute id="ID"/>
        <viewAttribute id="PARTNER"/>
        <viewAttribute id="TEXT_DATA"/>
      </viewAttributes>
      <input node="#APP_INTERACTIONS_HEADERS">
        <mapping xsi:type="Calculation:AttributeMapping" target="ID" source="ID"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="PARTNER" source="PARTNER"/>
      </input>
      <input node="#APP_INTERACTIONS_ITEMS">
        <mapping xsi:type="Calculation:AttributeMapping" target="ID" source="INTERACTION_ID"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="TEXT_DATA" source="TEXT_DATA"/>
      </input>
      <joinAttribute name="ID"/>
    </calculationView>
  </calculationViews>
  <logicalModel id="Join_1">
    <attributes>
      <attribute id="ID" keyMapping="ID" key="true"/>
      <attribute id="PARTNER" keyMapping="PARTNER"/>
      <attribute id="TEXT_DATA" keyMapping="TEXT_DATA"/>
    </attributes>
  </logicalModel>
</Calculation:scenario>
`;

const TWO_STAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Calculation:scenario xmlns:Calculation="http://www.sap.com/ndb/BiModelCalculation.ecore" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="V_INTERACTION_CUBE" dataCategory="CUBE" schemaVersion="3.0">
  <dataSources>
    <DataSource id="APP_INTERACTIONS_HEADERS">
      <resourceUri>APP_INTERACTIONS_HEADERS</resourceUri>
    </DataSource>
    <DataSource id="APP_INTERACTIONS_ITEMS">
      <resourceUri>APP_INTERACTIONS_ITEMS</resourceUri>
    </DataSource>
  </dataSources>
  <calculationViews>
    <calculationView xsi:type="Calculation:JoinView" id="Join_1" joinType="leftOuter" cardinality="C1_N">
      <viewAttributes>
        <viewAttribute id="ID"/>
        <viewAttribute id="PARTNER"/>
        <viewAttribute id="AMOUNT"/>
      </viewAttributes>
      <input node="#APP_INTERACTIONS_HEADERS">
        <mapping xsi:type="Calculation:AttributeMapping" target="ID" source="ID"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="PARTNER" source="PARTNER"/>
      </input>
      <input node="#APP_INTERACTIONS_ITEMS">
        <mapping xsi:type="Calculation:AttributeMapping" target="ID" source="INTERACTION_ID"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="AMOUNT" source="AMOUNT"/>
      </input>
      <joinAttribute name="ID"/>
    </calculationView>
    <calculationView xsi:type="Calculation:ProjectionView" id="Projection_1">
      <viewAttributes>
        <viewAttribute id="ID"/>
        <viewAttribute id="PARTNER"/>
        <viewAttribute id="AMOUNT"/>
      </viewAttributes>
      <filter>"PARTNER" != ''</filter>
      <input node="#Join_1">
        <mapping xsi:type="Calculation:AttributeMapping" target="ID" source="ID"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="PARTNER" source="PARTNER"/>
        <mapping xsi:type="Calculation:AttributeMapping" target="AMOUNT" source="AMOUNT"/>
      </input>
    </calculationView>
  </calculationViews>
  <logicalModel id="Projection_1">
    <attributes>
      <attribute id="ID" order="1" key="true">
        <keyMapping columnObjectName="Projection_1" columnName="ID"/>
      </attribute>
      <attribute id="PARTNER" order="2">
        <keyMapping columnObjectName="Projection_1" columnName="PARTNER"/>
      </attribute>
    </attributes>
    <baseMeasures>
      <measure id="AMOUNT" order="3" aggregationType="sum">
        <measureMapping columnObjectName="Projection_1" columnName="AMOUNT"/>
      </measure>
    </baseMeasures>
  </logicalModel>
</Calculation:scenario>
`;

const SAMPLE_CDS = `
namespace app.interactions;
using { Country, Currency, cuid, managed } from '@sap/cds/common';

entity Headers : cuid, managed {
  partner   : String(100);
  country   : Country;
  currency  : Currency;
  log_date  : Date;
  items     : Composition of many Items on items.interaction = $self;
}

entity Items : cuid {
  interaction : Association to Headers;
  text_data   : String(1024);
  amount      : Decimal(10, 2);
  langu       : String(2);
}

service CatalogService {
  @readonly entity V_Interaction as projection on V_INTERACTION;
}
`;

const SAMPLE_HEADERS_CSV = `ID;partner;log_date;bpcountry_code
1;SAP SE;2026-05-01;DE
2;Acme Corp;2026-05-02;US
`;

describe('Graphical SAP HANA Cloud Calculation View Editor', () => {
  it('parses single-Join (Join_1 -> Semantics) and two-stage (Join_1 -> Projection_1 -> Semantics) .hdbcalculationview XML', () => {
    expect(isCalcViewFile('db/src/V_INTERACTION.hdbcalculationview')).toBe(true);
    expect(isCalcViewFile('db/interactions.cds')).toBe(false);

    const single = parseCalcViewXml(SINGLE_JOIN_XML, 'V_INTERACTION.hdbcalculationview');
    expect(single.id).toBe('V_INTERACTION');
    expect(single.dataCategory).toBe('DIMENSION');
    expect(single.dimensionType).toBe('STANDARD');
    expect(single.rootNodeId).toBe('Join_1');
    expect(single.dataSources).toEqual([
      { id: 'APP_INTERACTIONS_HEADERS', resourceUri: 'APP_INTERACTIONS_HEADERS' },
      { id: 'APP_INTERACTIONS_ITEMS', resourceUri: 'APP_INTERACTIONS_ITEMS' },
    ]);
    expect(single.nodes).toHaveLength(1);
    expect(single.nodes[0]).toMatchObject({
      id: 'Join_1',
      type: 'join',
      joinType: 'inner',
      cardinality: '1..1',
      joinConditions: [{ leftColumn: 'ID', rightColumn: 'INTERACTION_ID' }],
      viewAttributes: ['ID', 'PARTNER', 'TEXT_DATA'],
    });
    expect(single.semanticsColumns).toEqual([
      { id: 'ID', sourceColumn: 'ID', kind: 'attribute', isKey: true },
      { id: 'PARTNER', sourceColumn: 'PARTNER', kind: 'attribute', isKey: false },
      { id: 'TEXT_DATA', sourceColumn: 'TEXT_DATA', kind: 'attribute', isKey: false },
    ]);

    const twoStage = parseCalcViewXml(TWO_STAGE_XML);
    expect(twoStage.id).toBe('V_INTERACTION_CUBE');
    expect(twoStage.dataCategory).toBe('CUBE');
    expect(twoStage.rootNodeId).toBe('Projection_1');
    expect(twoStage.nodes).toHaveLength(2);
    expect(twoStage.nodes[0]).toMatchObject({
      id: 'Join_1',
      type: 'join',
      joinType: 'leftOuter',
      cardinality: '1..N',
      joinConditions: [{ leftColumn: 'ID', rightColumn: 'INTERACTION_ID' }],
    });
    expect(twoStage.nodes[1]).toMatchObject({
      id: 'Projection_1',
      type: 'projection',
      filter: `"PARTNER" != ''`,
    });
    expect(twoStage.semanticsColumns).toEqual([
      { id: 'ID', sourceColumn: 'ID', kind: 'attribute', isKey: true },
      { id: 'PARTNER', sourceColumn: 'PARTNER', kind: 'attribute', isKey: false },
      { id: 'AMOUNT', sourceColumn: 'AMOUNT', kind: 'measure', aggregationType: 'sum', isKey: false },
    ]);

    const layout = buildCalcGraphLayout(twoStage);
    // 4 tiers top-to-bottom: Semantics -> Projection_1 -> Join_1 -> DataSources
    expect(layout.tiers).toHaveLength(4);
    expect(layout.tiers[0][0].key).toBe('__semantics__');
    expect(layout.tiers[1][0].id).toBe('Projection_1');
    expect(layout.tiers[2][0].id).toBe('Join_1');
    expect(layout.tiers[3].map((d) => d.id)).toEqual([
      'APP_INTERACTIONS_HEADERS',
      'APP_INTERACTIONS_ITEMS',
    ]);
    expect(layout.edges).toHaveLength(4);
  });

  it('round-trips graphical mutations (cardinality 1..1 -> 1..N, join condition ID -> INTERACTION_ID, mapped columns, and propagateOutputsToSemantics)', () => {
    const model = parseCalcViewXml(TWO_STAGE_XML);
    const joinNode = model.nodes[0];

    // Mutate cardinality 1..1 -> 1..N and join condition
    joinNode.cardinality = '1..1';
    let xml = serializeCalcViewXml(model);
    expect(xml).toContain('cardinality="C1_1"');

    joinNode.cardinality = '1..N';
    joinNode.joinConditions = [{ leftColumn: 'ID', rightColumn: 'INTERACTION_ID' }];
    // Add a new mapped column `LOG_DATE` to Join_1
    joinNode.inputs[0].mappings.push({ source: 'LOG_DATE', target: 'LOG_DATE' });
    joinNode.viewAttributes.push('LOG_DATE');

    // Propagate from Join_1 through Projection_1 into Semantics
    const propagated = propagateOutputsToSemantics(model, 'Join_1');
    expect(propagated.nodes[1].viewAttributes).toContain('LOG_DATE');
    expect(propagated.semanticsColumns.map((c) => c.id)).toContain('LOG_DATE');
    // Existing measure metadata is preserved
    const amountCol = propagated.semanticsColumns.find((c) => c.id === 'AMOUNT');
    expect(amountCol).toMatchObject({ kind: 'measure', aggregationType: 'sum' });

    xml = serializeCalcViewXml(propagated);
    expect(xml).toContain('cardinality="C1_N"');
    expect(xml).toContain('<input node="#APP_INTERACTIONS_HEADERS">');
    expect(xml).toContain('<input node="#APP_INTERACTIONS_ITEMS">');
    expect(xml).toContain('target="ID" source="INTERACTION_ID"');
    expect(xml).toContain('<joinAttribute name="ID"/>');
    expect(xml).toContain('<viewAttribute id="LOG_DATE"/>');

    // Round-trip back via parseCalcViewXml
    const reparsed = parseCalcViewXml(xml);
    expect(reparsed.nodes[0].cardinality).toBe('1..N');
    expect(reparsed.nodes[0].joinConditions).toEqual([
      { leftColumn: 'ID', rightColumn: 'INTERACTION_ID' },
    ]);
    expect(reparsed.nodes[1].viewAttributes).toContain('LOG_DATE');
    // Attributes appear before baseMeasures in <logicalModel>
    expect(reparsed.semanticsColumns.map((c) => c.id)).toEqual([
      'ID',
      'PARTNER',
      'LOG_DATE',
      'AMOUNT',
    ]);
  });

  it('discovers workspace Data Sources & columns from .csv headers and .cds entities (cuid, managed, Country, Currency, Association)', () => {
    const discovered = discoverWorkspaceDataSources([
      { name: 'db/data/app.interactions-Headers.csv', content: SAMPLE_HEADERS_CSV },
      { name: 'db/interactions.cds', content: SAMPLE_CDS },
    ]);

    const headers = discovered.find((d) => d.name === 'APP_INTERACTIONS_HEADERS');
    expect(headers).toBeDefined();
    expect(headers!.source).toBe('csv');
    expect(headers!.columns).toEqual(
      expect.arrayContaining([
        'ID',
        'PARTNER',
        'LOG_DATE',
        'BPCOUNTRY_CODE',
        'CREATEDAT',
        'CREATEDBY',
        'MODIFIEDAT',
        'MODIFIEDBY',
        'COUNTRY_CODE',
        'CURRENCY_CODE',
      ]),
    );

    const items = discovered.find((d) => d.name === 'APP_INTERACTIONS_ITEMS');
    expect(items).toBeDefined();
    expect(items!.source).toBe('cds');
    expect(items!.columns).toEqual(
      expect.arrayContaining(['ID', 'INTERACTION_ID', 'TEXT_DATA', 'AMOUNT', 'LANGU']),
    );

    // Service projections must NOT be added as physical DB tables
    expect(discovered.find((d) => d.name.includes('V_INTERACTION'))).toBeUndefined();
  });

  it('mounts the Graphical Calculation View Editor in happy-dom, hides raw XML textarea, supports Join Definition & Mapping edits, and switches cleanly between tabs', () => {
    const root = document.createElement('div');
    root.setAttribute('data-platform-playground', '');
    root.dataset.runtime = 'cap';
    root.dataset.title = 'HANA Calculation View Playground';

    const script = document.createElement('script');
    script.type = 'application/json';
    script.className = 'tut-platform-playground-files';
    script.textContent = JSON.stringify([
      { name: 'db/src/V_INTERACTION.hdbcalculationview', content: SINGLE_JOIN_XML },
      { name: 'db/interactions.cds', content: SAMPLE_CDS },
      { name: 'db/data/app.interactions-Headers.csv', content: SAMPLE_HEADERS_CSV },
    ]);
    root.appendChild(script);
    document.body.appendChild(root);

    hydratePlatformPlayground(root);

    const editorWrap = root.querySelector<HTMLElement>('.tut-platform-pg__editor-wrap')!;
    const editor = root.querySelector<HTMLTextAreaElement>('textarea.tut-platform-pg__editor')!;
    const calcViewHost = root.querySelector<HTMLElement>('.tut-calcview-host')!;

    // Raw XML editor MUST be hidden when .hdbcalculationview is active
    expect(editorWrap.hidden).toBe(true);
    expect(calcViewHost.hidden).toBe(false);

    // Graphical nodes and SVG edges are rendered
    const nodeCards = Array.from(calcViewHost.querySelectorAll<HTMLElement>('.tut-calcview__node'));
    const nodeIds = nodeCards.map((el) => el.dataset.nodeId);
    expect(nodeIds).toEqual(
      expect.arrayContaining([
        'Semantics',
        'Join_1',
        'APP_INTERACTIONS_HEADERS',
        'APP_INTERACTIONS_ITEMS',
      ]),
    );
    const svgPaths = calcViewHost.querySelectorAll('svg.tut-calcview__edges path.tut-calcview__edge-path');
    expect(svgPaths.length).toBeGreaterThanOrEqual(3);

    // Click Join_1 node -> Join Definition & Mapping tabs appear
    const joinCard = calcViewHost.querySelector<HTMLElement>('[data-node-id="Join_1"]')!;
    joinCard.click();

    const joinTab = calcViewHost.querySelector<HTMLButtonElement>('[data-calc-tab="join"]')!;
    const mappingTab = calcViewHost.querySelector<HTMLButtonElement>('[data-calc-tab="mapping"]')!;
    expect(joinTab).toBeTruthy();
    expect(mappingTab).toBeTruthy();
    expect(joinTab.textContent).toContain('Join Definition');
    expect(mappingTab.textContent).toContain('Mapping');

    // Change cardinality 1..1 -> 1..N via dropdown and confirm live XML sync
    const cardSelect = calcViewHost.querySelector<HTMLSelectElement>(
      'select[aria-label="Join cardinality"]',
    )!;
    expect(cardSelect.value).toBe('1..1');
    cardSelect.value = '1..N';
    cardSelect.dispatchEvent(new Event('change'));
    expect(editor.value).toContain('cardinality="C1_N"');

    // Change right join condition column in Join Definition tab and confirm live XML sync
    const rightJoinColSelect = calcViewHost.querySelector<HTMLSelectElement>(
      'select[aria-label="Join condition 1 right column"]',
    )!;
    expect(rightJoinColSelect.value).toBe('INTERACTION_ID');
    rightJoinColSelect.value = 'ID';
    rightJoinColSelect.dispatchEvent(new Event('change'));
    expect(editor.value).toContain('target="ID" source="ID"');
    const rightJoinColSelect2 = calcViewHost.querySelector<HTMLSelectElement>(
      'select[aria-label="Join condition 1 right column"]',
    )!;
    rightJoinColSelect2.value = 'INTERACTION_ID';
    rightJoinColSelect2.dispatchEvent(new Event('change'));
    expect(editor.value).toContain('target="ID" source="INTERACTION_ID"');

    // Switch to Mapping tab and toggle LOG_DATE column from Left source
    const refreshedMappingTab = calcViewHost.querySelector<HTMLButtonElement>(
      '[data-calc-tab="mapping"]',
    )!;
    refreshedMappingTab.click();

    const logDateCb = calcViewHost.querySelector<HTMLInputElement>(
      'input[type="checkbox"][data-source-col="LOG_DATE"]',
    )!;
    expect(logDateCb).toBeTruthy();
    expect(logDateCb.checked).toBe(false);
    logDateCb.checked = true;
    logDateCb.dispatchEvent(new Event('change'));

    // Underlying serialized XML immediately includes LOG_DATE
    expect(editor.value).toContain('<viewAttribute id="LOG_DATE"/>');
    expect(editor.value).toContain('target="LOG_DATE" source="LOG_DATE"');

    // Click Propagate to Semantics and verify LOG_DATE appears in <logicalModel>
    const propBtn = Array.from(calcViewHost.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Propagate to Semantics',
    )!;
    propBtn.click();
    expect(editor.value).toContain('<attribute id="LOG_DATE"');

    // Inspect XML (Read-Only) drawer defaults OFF and shows read-only <pre> when toggled ON
    const xmlDrawer = calcViewHost.querySelector<HTMLElement>('.tut-calcview__xml-drawer')!;
    expect(xmlDrawer.hidden).toBe(true);
    const xmlToggleBtn = Array.from(calcViewHost.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Inspect XML'),
    )!;
    xmlToggleBtn.click();
    expect(xmlDrawer.hidden).toBe(false);
    expect(xmlDrawer.querySelector('textarea')).toBeNull();
    expect(xmlDrawer.querySelector('pre')?.textContent).toContain('cardinality="C1_N"');

    // Switch tab to db/interactions.cds -> calcViewHost hides & code editor returns
    const cdsTab = Array.from(root.querySelectorAll<HTMLButtonElement>('.tut-platform-pg__tab')).find(
      (b) => b.textContent === 'db/interactions.cds',
    )!;
    cdsTab.click();
    expect(calcViewHost.hidden).toBe(true);
    expect(editorWrap.hidden).toBe(false);
    expect(editor.value).toContain('namespace app.interactions;');

    // Switch back to .hdbcalculationview -> graphical editor returns with persisted edits
    const cvTab = Array.from(root.querySelectorAll<HTMLButtonElement>('.tut-platform-pg__tab')).find(
      (b) => b.textContent === 'db/src/V_INTERACTION.hdbcalculationview',
    )!;
    cvTab.click();
    expect(editorWrap.hidden).toBe(true);
    expect(calcViewHost.hidden).toBe(false);
    expect(editor.value).toContain('cardinality="C1_N"');
    expect(editor.value).toContain('<viewAttribute id="LOG_DATE"/>');

    root.remove();
  });

  it('uses zero innerHTML in calc-view-model.ts and enforces strict CSP without unsafe constructs', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const modelSrc = readFileSync(join(dir, '..', 'calc-view-model.ts'), 'utf8');
    expect(modelSrc).not.toMatch(/\binnerHTML\b/);
    expect(modelSrc).not.toMatch(/\bnew\s+Function\b/);
    expect(modelSrc).not.toMatch(/\beval\s*\(/);
    expect(modelSrc).not.toMatch(/\bDOMParser\b/);
  });
});
