import { describe, expect, it } from 'vitest';
import { expandDirectives } from '../directives.js';
import '../directives/index.js';
import {
  detectPlaygroundMode,
  detectPlaygroundRuntime,
  extractPlaygroundFiles,
} from '../directives/tut-playground.js';

const CTX = {
  slug: 'playground-demo',
  repo: 'Tutorials',
  branch: 'main',
} as any;

describe(':::playground container directive', () => {
  it('expands multi-file CDS + ABAP playground into tut-playground shortcode with encoded newlines (100% backward-compatible)', () => {
    const md = [
      ':::playground{title="CDS + ABAP SQL Live" entity="ZI_Carrier"}',
      '```cds [zi_carrier.ddls.asddls]',
      'define view entity ZI_Carrier as select from /dmo/carrier { key carrier_id as Id, name as Name }',
      '```',
      '',
      '```abap [zcl_demo.abap]',
      'SELECT FROM ZI_Carrier FIELDS Id, Name INTO TABLE @FINAL(rows).',
      'out->write( rows ).',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, {
      slug: 'abap-cloud-playground-demo',
      repo: 'Tutorials',
      branch: 'main',
    } as any);

    expect(out).toContain('{{% tut-playground');
    expect(out).toContain('title="CDS + ABAP SQL Live"');
    expect(out).toContain('entity="ZI_Carrier"');
    expect(out).toContain('zi_carrier.ddls.asddls');
    expect(out).toContain('zcl_demo.abap');
    expect(out).not.toContain('runtime=');
    expect(out).not.toMatch(/\bfiles="[^"]*\n/);
    expect(out).toContain('{{% /tut-playground %}}');
  });

  it('auto-detects CAP runtime from CDS + JS + CSV blocks and infers default CAP filenames', () => {
    const md = [
      ':::playground{title="Bookshop OData V4" request="GET /odata/v4/catalog/Books?$top=3" persona="viewer"}',
      '```cds',
      'namespace my.bookshop;',
      'entity Books { key ID : Integer; title : String; stock : Integer; }',
      '```',
      '',
      '```cds',
      'using { my.bookshop as db } from \'../db/schema\';',
      'service CatalogService {',
      '  @readonly entity Books as projection on db.Books;',
      '}',
      '```',
      '',
      '```js',
      'module.exports = (srv) => { srv.after("READ", "Books", (rows) => rows); };',
      '```',
      '',
      '```csv',
      'ID,title,stock',
      '1,Clean Core with CAP,12',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, CTX);
    expect(out).toContain('runtime="cap"');
    expect(out).toContain('request="GET /odata/v4/catalog/Books?$top=3"');
    expect(out).toContain('persona="viewer"');
    expect(out).toContain('db/schema.cds');
    expect(out).toContain('srv/service.cds');
    expect(out).toContain('srv/service.js');
    expect(out).toContain('db/data/Books.csv');
  });

  it('auto-detects Python runtime and defaults filename to main.py', () => {
    const md = [
      ':::playground{title="SAP HANA Cloud Vector Query"}',
      '```python',
      'from hdbcli import dbapi',
      'print("Connected to SAP HANA Cloud")',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, CTX);
    expect(out).toContain('runtime="python"');
    expect(out).toContain('main.py');
  });

  it('auto-detects SAP Business AI Platform simulator runtime from mta.yaml / xs-app.json / CLI blocks and preserves command attr', () => {
    const md = [
      ':::playground{title="AppRouter & MTA Simulator" command="cf apps" request="GET /api/catalog/Books" persona="admin"}',
      '```yaml',
      '_schema-version: "3.1"',
      'ID: bookshop-mta',
      'version: 1.0.0',
      '```',
      '',
      '```json',
      '{"welcomeFile": "/index.html", "routes": [{"source": "^/api/(.*)$", "destination": "cap-srv"}]}',
      '```',
      '',
      '```sh',
      'cf apps',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, CTX);
    expect(out).toContain('runtime="platform"');
    expect(out).toContain('command="cf apps"');
    expect(out).toContain('request="GET /api/catalog/Books"');
    expect(out).toContain('persona="admin"');
    expect(out).toContain('mta.yaml');
    expect(out).toContain('xs-app.json');
    expect(out).toContain('commands.sh');
  });

  it('auto-detects Platform Mesh runtime for mixed CAP + xs-app.json/mta.yaml or CAP + Python blocks', () => {
    const capAndRouter = extractPlaygroundFiles([
      '```cds [srv/service.cds]',
      'service CatalogService { entity Books { key ID : Integer; } }',
      '```',
      '```json [xs-app.json]',
      '{"routes": [{"source": "^/odata/(.*)$", "destination": "cap-srv"}]}',
      '```',
    ].join('\n'));
    expect(detectPlaygroundRuntime(capAndRouter)).toBe('mesh');

    const capAndPython = extractPlaygroundFiles([
      '```cds [db/schema.cds]',
      'entity Embeddings { key ID : UUID; vector : String; }',
      '```',
      '```py [ai_worker.py]',
      'print("Scoring embeddings")',
      '```',
    ].join('\n'));
    expect(detectPlaygroundRuntime(capAndPython)).toBe('mesh');
  });

  it('honors explicit runtime override and preserves ABAP DDLS/BDEF default filenames', () => {
    const abapFiles = extractPlaygroundFiles([
      '```ddls',
      'define view entity ZI_Flight as select from /dmo/flight { key carrier_id }',
      '```',
      '```bdef',
      'managed implementation in class zbp_i_flight unique;',
      '```',
      '```abap',
      'out->write( `Hello` ).',
      '```',
    ].join('\n'));
    expect(abapFiles.map((f) => f.name)).toEqual([
      'zi_view.ddls.asddls',
      'zi_view.bdef.asbdef',
      'demo.abap',
    ]);
    expect(detectPlaygroundRuntime(abapFiles)).toBe('abap');

    const explicitMd = [
      ':::playground{runtime="mesh" title="Explicit Mesh Override"}',
      '```cds [srv/service.cds]',
      'service Demo { entity Items { key ID : Integer; } }',
      '```',
      ':::',
    ].join('\n');
    const out = expandDirectives(explicitMd, CTX);
    expect(out).toContain('runtime="mesh"');
    expect(out).not.toContain('mode=');
  });

  it('infers notebook.ipynb filename for ipynb/notebook fences and auto-detects runtime="python" and mode="notebook"', () => {
    const ipynbJson = JSON.stringify({
      nbformat: 4,
      cells: [
        { cell_type: 'markdown', source: ['# SAP HANA Cloud Vector Analysis\n'] },
        { cell_type: 'code', source: ['import hdbcli\n', 'print("ok")\n'] },
      ],
    });
    const md = [
      ':::playground{title="Vector Notebook"}',
      '```ipynb',
      ipynbJson,
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, CTX);
    expect(out).toContain('runtime="python"');
    expect(out).toContain('mode="notebook"');
    expect(out).toContain('notebook.ipynb');

    const nbFiles = extractPlaygroundFiles(['```notebook', ipynbJson, '```'].join('\n'));
    expect(nbFiles[0].name).toBe('notebook.ipynb');
    expect(detectPlaygroundRuntime(nbFiles)).toBe('python');
    expect(detectPlaygroundMode(nbFiles, 'python')).toBe('notebook');
  });

  it('auto-detects mode="notebook" for Python files with multiple # %% cells unless mode="standard" is explicit', () => {
    const mdAuto = [
      ':::playground{title="Multi-Cell Percent Notebook"}',
      '```python [analysis.py]',
      '# %% [markdown]',
      '# # Sales Summary',
      '# %%',
      'rows = [10, 20, 30]',
      '# %%',
      'print(sum(rows))',
      '```',
      ':::',
    ].join('\n');

    const outAuto = expandDirectives(mdAuto, CTX);
    expect(outAuto).toContain('runtime="python"');
    expect(outAuto).toContain('mode="notebook"');

    const mdStandardOverride = mdAuto.replace(
      'title="Multi-Cell Percent Notebook"',
      'title="Multi-Cell Percent Notebook" mode="standard"',
    );
    const outOverride = expandDirectives(mdStandardOverride, CTX);
    expect(outOverride).toContain('runtime="python"');
    expect(outOverride).not.toContain('mode=');
  });

  it('supports explicit mode="notebook" with multi-fence markdown + python blocks without triggering mesh/abap', () => {
    const md = [
      ':::playground{mode="notebook" title="Step-by-step AI Pipeline"}',
      '```markdown',
      '## Step 1: Load Embeddings',
      '```',
      '',
      '```python',
      'scores = [0.91, 0.87, 0.79]',
      'print(max(scores))',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(md, CTX);
    expect(out).toContain('runtime="python"');
    expect(out).toContain('mode="notebook"');
    expect(out).toContain('notes.md');
    expect(out).toContain('main.py');
  });

  it('passes explicit mode="terminal" and mode="repl" to tut-playground shortcode', () => {
    const termMd = [
      ':::playground{mode="terminal" title="SAP Business AI Platform CLI" command="btp --format json list accounts/subaccount | jq"}',
      '```sh [commands.sh]',
      'btp --format json list accounts/subaccount | jq',
      'cf apps',
      '```',
      ':::',
    ].join('\n');
    const termOut = expandDirectives(termMd, CTX);
    expect(termOut).toContain('runtime="platform"');
    expect(termOut).toContain('mode="terminal"');
    expect(termOut).toContain('command="btp --format json list accounts/subaccount | jq"');

    const replMd = [
      ':::playground{mode="repl" title="CAP Interactive REPL"}',
      '```cds [db/schema.cds]',
      'entity Books { key ID : Integer; title : String; }',
      '```',
      ':::',
    ].join('\n');
    const replOut = expandDirectives(replMd, CTX);
    expect(replOut).toContain('runtime="cap"');
    expect(replOut).toContain('mode="repl"');
  });

  it('infers default filenames for SAP HANA Cloud native artifacts (hdbcalculationview, hdbprocedure, hdbview, xml, sql) and auto-detects CAP runtime', () => {
    const nativeFiles = extractPlaygroundFiles(
      [
        '```hdbcalculationview',
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Calculation:scenario id="V_INTERACTION" />',
        '```',
        '```hdbprocedure',
        'PROCEDURE "sleep"() LANGUAGE SQLSCRIPT AS BEGIN END;',
        '```',
        '```hdbview',
        'VIEW "V_HEADER" AS SELECT * FROM "APP_INTERACTIONS_HEADERS";',
        '```',
        '```xml',
        '<root><item id="1" /></root>',
        '```',
        '```sql',
        'SELECT * FROM "V_INTERACTION";',
        '```',
      ].join('\n'),
    );

    expect(nativeFiles.map((f) => f.name)).toEqual([
      'db/src/view.hdbcalculationview',
      'db/src/proc.hdbprocedure',
      'db/src/view.hdbview',
      'artifact.xml',
      'query.sql',
    ]);
    expect(detectPlaygroundRuntime(nativeFiles)).toBe('cap');

    // Explicit .hdbcalculationview / .hdbprocedure extensions under xml / sql fence langs also detect as CAP (not ABAP)
    const capWithHanaMd = [
      ':::playground{title="CAP + SAP HANA Cloud Native View & Procedure"}',
      '```cds [db/interactions.cds]',
      'namespace app.interactions;',
      'entity Interactions_Header { key ID : Integer; partner : String; }',
      '```',
      '```xml [db/src/V_INTERACTION.hdbcalculationview]',
      '<Calculation:scenario id="V_INTERACTION" />',
      '```',
      '```sql [db/src/sleep.hdbprocedure]',
      'PROCEDURE "sleep"() LANGUAGE SQLSCRIPT AS BEGIN END;',
      '```',
      ':::',
    ].join('\n');

    const out = expandDirectives(capWithHanaMd, CTX);
    expect(out).toContain('runtime="cap"');
    expect(out).toContain('db/src/V_INTERACTION.hdbcalculationview');
    expect(out).toContain('db/src/sleep.hdbprocedure');
  });

  it('auto-detects Platform Mesh runtime for mixed CAP + SAP HANA Cloud native artifacts + AppRouter/MTA workspace', () => {
    const meshHanaFiles = extractPlaygroundFiles(
      [
        '```cds [srv/interaction_srv.cds]',
        'service CatalogService { entity Interactions_Header { key ID : Integer; } }',
        '```',
        '```xml [db/src/V_INTERACTION.hdbcalculationview]',
        '<Calculation:scenario id="V_INTERACTION" />',
        '```',
        '```hdbprocedure [db/src/sleep.hdbprocedure]',
        'PROCEDURE "sleep"() LANGUAGE SQLSCRIPT AS BEGIN END;',
        '```',
        '```json [xs-app.json]',
        '{"routes": [{"source": "^/odata/(.*)$", "destination": "srv-api"}]}',
        '```',
      ].join('\n'),
    );
    expect(detectPlaygroundRuntime(meshHanaFiles)).toBe('mesh');

    // Even HANA native artifact + mta.yaml (without .cds) upgrades cleanly to mesh
    const hanaAndMta = extractPlaygroundFiles(
      [
        '```hdbview [db/src/V_SUMMARY.hdbview]',
        'VIEW "V_SUMMARY" AS SELECT 1 AS CNT FROM DUMMY;',
        '```',
        '```yaml [mta.yaml]',
        '_schema-version: "3.1"',
        'ID: hana-native-app',
        '```',
      ].join('\n'),
    );
    expect(detectPlaygroundRuntime(hanaAndMta)).toBe('mesh');
  });
});
