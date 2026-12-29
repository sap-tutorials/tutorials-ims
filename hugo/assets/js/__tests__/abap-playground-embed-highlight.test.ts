import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  highlightSourceToHtml,
  renderWasmSpansToHtml,
  type HighlightSpan,
} from '../abap-playground-embed.ts';

function stripTagsAndUnescape(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

describe('inline :::playground syntax highlighting (abap-playground-embed)', () => {
  it('highlights ABAP 2611/2702 typed literals, comments, keywords, templates, and preserves exact text alignment', () => {
    const src = [
      '" ABAP 2611 Typed Literals',
      '* Full-line comment',
      'FINAL(banner) = string`Welcome to ABAP <Cloud>!`.',
      'FINAL(base_fare) = p`849.50`.',
      'DATA is_active TYPE b VALUE true.',
      'FINAL(is_longhaul) = is_active AND base_fare >= p`500.00`.',
      'out->write( |Fare={ base_fare } %chg={ change-%chg }| ).',
    ].join('\n');

    const html = highlightSourceToHtml('step1_literals.abap', src);
    expect(html).toContain('<span class="tok-comment">&quot; ABAP 2611 Typed Literals</span>');
    expect(html).toContain('<span class="tok-comment">* Full-line comment</span>');
    expect(html).toContain('<span class="tok-keyword">FINAL</span>');
    expect(html).toContain(
      '<span class="tok-type">string</span><span class="tok-string">`Welcome to ABAP &lt;Cloud&gt;!`</span>',
    );
    expect(html).toContain('<span class="tok-type">p</span><span class="tok-string">`849.50`</span>');
    expect(html).toContain('<span class="tok-type">b</span>');
    expect(html).toContain('<span class="tok-variable_special">%chg</span>');
    expect(html).not.toContain('<Cloud>');
    // Exact character-for-character alignment between <pre> backdrop and <textarea>
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('highlights CDS annotations, enums, $projection, and keywords without drifting text', () => {
    const src = [
      '@AccessControl.authorizationCheck: #NOT_REQUIRED',
      'define view entity ZI_Accepted_Travel',
      '  as select from /dmo/travel as Travel',
      '  association [0..1] to /dmo/customer as _Customer',
      '    on $projection.CustomerId = _Customer.customer_id',
      '{ key Travel.travel_id as TravelId }',
    ].join('\n');

    const html = highlightSourceToHtml('zi_accepted_travel.ddls.asddls', src);
    expect(html).toContain('<span class="tok-annotation">@AccessControl.authorizationCheck</span>');
    expect(html).toContain('<span class="tok-enum">#NOT_REQUIRED</span>');
    expect(html).toContain('<span class="tok-keyword">define</span>');
    expect(html).toContain('<span class="tok-variable_special">$projection</span>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('highlights BDEF keywords and preserves exact text alignment', () => {
    const src = [
      'managed implementation in class zbp_i_rap_travel unique;',
      'strict ( 2 );',
      'define behavior for ZI_RAP_Travel alias Travel',
      'persistent table /dmo/travel { create; update; delete; }',
    ].join('\n');

    const html = highlightSourceToHtml('zi_rap_travel.bdef.asbdef', src);
    expect(html).toContain('<span class="tok-keyword">managed</span>');
    expect(html).toContain('<span class="tok-keyword">behavior</span>');
    expect(html).toContain('<span class="tok-keyword">persistent</span>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('renders WASM highlightSourceJson spans cleanly, sanitizes unknown kinds, and escapes HTML', () => {
    const src = 'FINAL(banner) = string`<script>alert(1)</script>`.';
    const spans: HighlightSpan[] = [
      { startUtf16: 0, endUtf16: 5, kind: 'keyword' },
      { startUtf16: 6, endUtf16: 12, kind: 'variable' },
      { startUtf16: 14, endUtf16: 15, kind: 'operator' },
      { startUtf16: 16, endUtf16: 22, kind: 'keyword' },
      { startUtf16: 22, endUtf16: 49, kind: 'string' },
      { startUtf16: 49, endUtf16: 50, kind: 'evil" onclick="x' },
    ];

    const html = renderWasmSpansToHtml(src, spans);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('onclick');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<span class="tok-keyword">FINAL</span>');
    expect(html).toContain('<span class="tok-string">`<script>'.replace('<script>', '&lt;script&gt;'));
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('loads WASM lazily with native dynamic import() instead of new Function() so strict CSP passes without unsafe-eval', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(dir, '..', 'abap-playground-embed.ts'), 'utf8');
    expect(source).not.toMatch(/\bnew\s+Function\b/);
    expect(source).not.toMatch(/\beval\s*\(/);
    expect(source).toContain('await import(');
    expect(source).toContain("new URL('/vendor/abap-wasm/abap_cloud_wasm.js', window.location.origin).href");
  });
});
