import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  encodePlatformIdeHash,
  highlightPlatformSourceToHtml,
  parseHttpRequestString,
  renderWasmSpansToHtml,
  type HighlightSpan,
} from '../platform-playground-embed.ts';

function stripTagsAndUnescape(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

describe('inline :::playground multi-runtime embed (platform-playground-embed)', () => {
  it('highlights CAP CDS annotations, keywords, types, comments, and preserves exact text alignment', () => {
    const src = [
      '// Bookshop domain model',
      'namespace my.bookshop;',
      'using { cuid, managed } from \'@sap/cds/common\';',
      '@requires: \'authenticated-user\'',
      'service CatalogService {',
      '  @readonly entity Books : cuid, managed {',
      '    title : String(111);',
      '    price : Decimal(9, 2);',
      '    stock : Integer;',
      '  }',
      '}',
    ].join('\n');

    const html = highlightPlatformSourceToHtml('srv/service.cds', src);
    expect(html).toContain('<span class="tok-comment">// Bookshop domain model</span>');
    expect(html).toContain('<span class="tok-annotation">@requires</span>');
    expect(html).toContain('<span class="tok-keyword">service</span>');
    expect(html).toContain('<span class="tok-definition">CatalogService</span>');
    expect(html).toContain('<span class="tok-type">String</span>');
    expect(html).toContain('<span class="tok-type">Decimal</span>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('highlights Python decorators, f-strings, comments, keywords, builtins, and escapes HTML', () => {
    const src = [
      '# SAP HANA Cloud + Generative AI Hub example',
      'from hdbcli import dbapi',
      '@app.route("/ask")',
      'def ask_model(prompt: str) -> str:',
      '    tag = f"<prompt>{prompt}</prompt>"',
      '    print(len(tag), True, None)',
      '    return tag',
    ].join('\n');

    const html = highlightPlatformSourceToHtml('main.py', src);
    expect(html).toContain('<span class="tok-comment"># SAP HANA Cloud + Generative AI Hub example</span>');
    expect(html).toContain('<span class="tok-annotation">@app.route</span>');
    expect(html).toContain('<span class="tok-keyword">def</span>');
    expect(html).toContain('<span class="tok-definition">ask_model</span>');
    expect(html).toContain('<span class="tok-function">print</span>');
    expect(html).toContain('<span class="tok-keyword">True</span>');
    expect(html).not.toContain('<prompt>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('highlights YAML (mta.yaml) keys, values, numbers, booleans, and comments without drifting text', () => {
    const src = [
      '# SAP Business AI Platform MTA descriptor',
      '_schema-version: "3.1"',
      'ID: bookshop-app',
      'version: 1.0.0',
      'modules:',
      '  - name: bookshop-srv',
      '    type: nodejs',
      '    parameters:',
      '      instances: 2',
      '      enabled: true # active',
    ].join('\n');

    const html = highlightPlatformSourceToHtml('mta.yaml', src);
    expect(html).toContain('<span class="tok-comment"># SAP Business AI Platform MTA descriptor</span>');
    expect(html).toContain('<span class="tok-definition">_schema-version</span>');
    expect(html).toContain('<span class="tok-definition">modules</span>');
    expect(html).toContain('<span class="tok-number">2</span>');
    expect(html).toContain('<span class="tok-keyword">true</span>');
    expect(html).toContain('<span class="tok-comment"># active</span>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('highlights JavaScript handlers and JSON/CLI files while preserving exact text alignment', () => {
    const jsSrc = [
      'const cds = require("@sap/cds");',
      'module.exports = async function (srv) {',
      '  srv.after("READ", "Books", (rows) => rows.length > 0);',
      '};',
    ].join('\n');
    const jsHtml = highlightPlatformSourceToHtml('srv/service.js', jsSrc);
    expect(jsHtml).toContain('<span class="tok-keyword">async</span>');
    expect(jsHtml).toContain('<span class="tok-function">require</span>');
    expect(stripTagsAndUnescape(jsHtml)).toBe(jsSrc);

    const jsonSrc = '{"routes": [{"source": "^/api/(.*)$", "csrfProtection": false}]}';
    const jsonHtml = highlightPlatformSourceToHtml('xs-app.json', jsonSrc);
    expect(jsonHtml).toContain('<span class="tok-definition">&quot;routes&quot;</span>');
    expect(jsonHtml).toContain('<span class="tok-keyword">false</span>');
    expect(stripTagsAndUnescape(jsonHtml)).toBe(jsonSrc);

    const shSrc = '# List deployed apps\ncf apps --space $TARGET_SPACE';
    const shHtml = highlightPlatformSourceToHtml('commands.sh', shSrc);
    expect(shHtml).toContain('<span class="tok-keyword">cf</span>');
    expect(shHtml).toContain('<span class="tok-annotation">--space</span>');
    expect(shHtml).toContain('<span class="tok-variable_special">$TARGET_SPACE</span>');
    expect(stripTagsAndUnescape(shHtml)).toBe(shSrc);
  });

  it('renders WASM highlightSourceJson spans safely with XSS escaping and kind sanitization', () => {
    const src = 'entity <script>alert(1)</script> {}';
    const spans: HighlightSpan[] = [
      { startUtf16: 0, endUtf16: 6, kind: 'keyword' },
      { startUtf16: 7, endUtf16: 32, kind: 'bad" onmouseover="x' },
    ];
    const html = renderWasmSpansToHtml(src, spans);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('onmouseover');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<span class="tok-keyword">entity</span>');
    expect(stripTagsAndUnescape(html)).toBe(src);
  });

  it('enforces strict CSP compliance (native dynamic import, zero eval/new Function/SharedArrayBuffer) and SAP Business AI Platform branding', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(dir, '..', 'platform-playground-embed.ts'), 'utf8');
    expect(source).not.toMatch(/\bnew\s+Function\b/);
    expect(source).not.toMatch(/\beval\s*\(/);
    expect(source).not.toMatch(/\bSharedArrayBuffer\b/);
    expect(source).toContain('await import(/* @vite-ignore */ wasmJsUrl)');
    expect(source).toContain("'/vendor/platform-wasm/sap_platform_wasm.js'");
    expect(source).toContain("'/vendor/platform-wasm/sap_platform_wasm_bg.wasm'");
    expect(source).toContain('Open in Full SAP Business AI Platform Playground');
    expect(source).not.toMatch(/\bBTP\b/);
  });

  it('encodes deep-link hash #ws=z.<deflate-raw-base64url> carrying runtime, request, persona, and files', async () => {
    const hash = await encodePlatformIdeHash({
      runtime: 'mesh',
      title: 'End-to-End Mesh Demo',
      active: 'srv/service.cds',
      request: 'GET /api/catalog/Books?$top=3',
      persona: 'viewer',
      files: [
        { name: 'srv/service.cds', content: 'service CatalogService {}' },
        { name: 'xs-app.json', content: '{"routes":[]}' },
      ],
    });

    expect(hash).toMatch(/^ws=(z|u)\.[A-Za-z0-9_-]+$/);
    const [prefix, encoded] = hash.slice(3).split('.');
    const bytes = base64UrlToBytes(encoded);
    let jsonText: string;
    if (prefix === 'z' && typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('deflate-raw');
      const w = ds.writable.getWriter();
      void w.write(bytes as unknown as BufferSource);
      void w.close();
      const raw = new Uint8Array(await new Response(ds.readable).arrayBuffer());
      jsonText = new TextDecoder().decode(raw);
    } else {
      jsonText = new TextDecoder().decode(bytes);
    }
    const decoded = JSON.parse(jsonText);
    expect(decoded).toEqual({
      v: 1,
      runtime: 'mesh',
      title: 'End-to-End Mesh Demo',
      active: 'srv/service.cds',
      request: 'GET /api/catalog/Books?$top=3',
      persona: 'viewer',
      files: [
        { name: 'srv/service.cds', content: 'service CatalogService {}' },
        { name: 'xs-app.json', content: '{"routes":[]}' },
      ],
    });
  });

  it('parses HTTP request strings cleanly for CAP and Mesh request bars', () => {
    expect(parseHttpRequestString('POST /odata/v4/catalog/Books')).toEqual({
      method: 'POST',
      path: '/odata/v4/catalog/Books',
    });
    expect(parseHttpRequestString('/odata/v4/catalog/Books?$top=2')).toEqual({
      method: 'GET',
      path: '/odata/v4/catalog/Books?$top=2',
    });
    expect(parseHttpRequestString('', '/api/default')).toEqual({
      method: 'GET',
      path: '/api/default',
    });
  });
});
