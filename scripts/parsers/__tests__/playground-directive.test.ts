import { describe, expect, it } from 'vitest';
import { expandDirectives } from '../directives.js';
import '../directives/index.js';
import {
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
  });
});
