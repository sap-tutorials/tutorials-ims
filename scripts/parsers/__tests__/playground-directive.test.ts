import { describe, expect, it } from 'vitest';
import { expandDirectives } from '../directives.js';
import '../directives/index.js';

describe(':::playground container directive', () => {
  it('expands multi-file CDS + ABAP playground into tut-playground shortcode with encoded newlines', () => {
    const md = [
      ':::playground{title="CDS + ABAP SQL Live" entity="ZI_Carrier"}',
      '```cds [zi_carrier.ddls.asddls]',
      'define view entity ZI_Carrier as select from /dmo/carrier { key carrier_id as Id, name as Name }',
      '```',
      '',
      '```abap [zcl_demo.abap]',
      'SELECT FROM ZI_Carrier FIELDS Id, Name INTO TABLE @FINAL(lt_rows).',
      'out->write( lt_rows ).',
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
    expect(out).not.toMatch(/\bfiles="[^"]*\n/);
    expect(out).toContain('{{% /tut-playground %}}');
  });
});
