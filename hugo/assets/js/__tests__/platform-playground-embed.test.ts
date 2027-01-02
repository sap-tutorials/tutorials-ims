import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyTabCompletion,
  detectPlatformSourceLang,
  encodePlatformIdeHash,
  extractFioriPreviewMetadata,
  extractTerminalStarterCommands,
  hasFioriUiAnnotations,
  highlightPlatformSourceToHtml,
  navigateCommandHistory,
  parseHttpRequestString,
  parseNotebookCells,
  pruneDownstreamNotebookResults,
  renderCapCompileOutput,
  renderNotebookChartSvg,
  renderNotebookTableHtml,
  renderSimpleMarkdownHtml,
  renderTerminalLineHtml,
  renderWasmSpansToHtml,
  resolveFioriFieldValue,
  serializeNotebookToIpynb,
  stripDuplicateTerminalEcho,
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

  it('parses notebook cells from .ipynb JSON, # %% percent scripts, and multi-fence python/markdown blocks', () => {
    const ipynb = JSON.stringify({
      nbformat: 4,
      cells: [
        { id: 'intro', cell_type: 'markdown', source: ['# SAP HANA Cloud\n', 'Vector search'] },
        { id: 'load', cell_type: 'code', source: ['x = 42\n', 'x * 2\n'] },
      ],
    });
    const fromIpynb = parseNotebookCells([{ name: 'demo.ipynb', content: ipynb }]);
    expect(fromIpynb).toEqual([
      { id: 'intro', kind: 'markdown', source: '# SAP HANA Cloud\nVector search' },
      { id: 'load', kind: 'code', source: 'x = 42\nx * 2' },
    ]);

    // Round-trip serializeNotebookToIpynb -> parseNotebookCells
    const roundTripped = parseNotebookCells([
      { name: 'rt.ipynb', content: serializeNotebookToIpynb(fromIpynb) },
    ]);
    expect(roundTripped).toEqual(fromIpynb);

    // Percent format `# %%`
    const fromPercent = parseNotebookCells([
      {
        name: 'analysis.py',
        lang: 'python',
        content: [
          '# %% [markdown]',
          '# ## Quarterly Revenue',
          '# Compare regions',
          '# %% Load Data',
          'totals = [120, 180]',
          '# %%',
          'print(sum(totals))',
          '',
        ].join('\n'),
      },
    ]);
    expect(fromPercent).toEqual([
      { id: 'cell-1', kind: 'markdown', source: '## Quarterly Revenue\nCompare regions' },
      { id: 'cell-2', kind: 'code', source: '# Load Data\ntotals = [120, 180]' },
      { id: 'cell-3', kind: 'code', source: 'print(sum(totals))' },
    ]);

    // Multi-fence python + markdown
    const fromMultiFence = parseNotebookCells([
      { name: 'notes.md', lang: 'markdown', content: '## Intro\n' },
      { name: 'main.py', lang: 'python', content: 'a = 1\n' },
      { name: 'script_3.py', lang: 'python', content: 'print(a + 1)\n' },
      { name: 'data.csv', lang: 'csv', content: 'id,val\n1,10\n' },
    ]);
    expect(fromMultiFence).toEqual([
      { id: 'cell-1', kind: 'markdown', source: '## Intro' },
      { id: 'cell-2', kind: 'code', source: 'a = 1' },
      { id: 'cell-3', kind: 'code', source: 'print(a + 1)' },
    ]);
  });

  it('renders pure-SVG bar and line charts and DataFrame HTML tables safely without script tags', () => {
    const barSvg = renderNotebookChartSvg({
      title: 'Top <Sales> by Region',
      kind: 'bar',
      xLabel: 'Region',
      yLabel: 'EUR',
      series: [
        { label: 'EMEA', value: 1250 },
        { label: 'APJ', value: 940 },
        { label: 'AMER', value: 1580 },
      ],
    });
    expect(barSvg).toContain('<svg');
    expect(barSvg).toContain('class="tut-pg-chart__bar"');
    expect(barSvg).toContain('Top &lt;Sales&gt; by Region');
    expect(barSvg).toContain('1.6k');
    expect(barSvg).not.toContain('<script');

    const lineSvg = renderNotebookChartSvg({
      title: 'Latency Trend',
      kind: 'line',
      series: [
        { label: 'T1', value: 12 },
        { label: 'T2', value: 18 },
        { label: 'T3', value: 15 },
      ],
    });
    expect(lineSvg).toContain('<polyline class="tut-pg-chart__line"');
    expect(lineSvg).toContain('<circle class="tut-pg-chart__dot"');

    const tableHtml = renderNotebookTableHtml({
      title: 'Top Flights',
      columns: ['Carrier', 'Price'],
      rows: [
        ['LH', 420],
        ['<SQ>', 890],
      ],
      totalRows: 50,
    });
    expect(tableHtml).toContain('Showing 2 of 50 rows × 2 cols');
    expect(tableHtml).toContain('<td class="is-num">420</td>');
    expect(tableHtml).toContain('&lt;SQ&gt;');
  });

  it('supports terminal command history navigation, Tab autocomplete, starter extraction, and safe ANSI rendering', () => {
    const hist = ['btp list accounts/subaccount', 'cf apps', 'mbt validate'];
    const u1 = navigateCommandHistory(hist, 3, 'up', 'cf s');
    expect(u1).toEqual({ cursor: 2, value: 'mbt validate' });
    const u2 = navigateCommandHistory(hist, u1.cursor, 'up', 'cf s');
    expect(u2).toEqual({ cursor: 1, value: 'cf apps' });
    const u3 = navigateCommandHistory(hist, u2.cursor, 'up', 'cf s');
    expect(u3).toEqual({ cursor: 0, value: 'btp list accounts/subaccount' });
    // Clamp at top
    expect(navigateCommandHistory(hist, 0, 'up', 'cf s')).toEqual({
      cursor: 0,
      value: 'btp list accounts/subaccount',
    });
    // Down restores unsent draft at end
    expect(navigateCommandHistory(hist, 2, 'down', 'cf s')).toEqual({
      cursor: 3,
      value: 'cf s',
    });

    // Single token completion
    expect(applyTabCompletion('cf a', ['apps'])).toEqual({
      nextInput: 'cf apps',
      suggestions: [],
    });
    // Multiple token completions -> longest common prefix + suggestions
    expect(applyTabCompletion('cf s', ['services', 'service-key', 'spaces'])).toEqual({
      nextInput: 'cf s',
      suggestions: ['services', 'service-key', 'spaces'],
    });
    expect(applyTabCompletion('cf ser', ['services', 'service-key'])).toEqual({
      nextInput: 'cf service',
      suggestions: ['services', 'service-key'],
    });
    // Full-line completion
    expect(applyTabCompletion('btp --for', ['btp --format json'])).toEqual({
      nextInput: 'btp --format json',
      suggestions: [],
    });

    // Starter command extraction
    const starters = extractTerminalStarterCommands(
      [{ name: 'commands.sh', lang: 'sh', content: '# comment\n$ cf apps\nmbt validate\n' }],
      'btp get accounts/subaccount',
      'terminal',
    );
    expect(starters).toEqual(['btp get accounts/subaccount', 'cf apps', 'mbt validate']);

    // ANSI line rendering + XSS safety
    const ansiHtml = renderTerminalLineHtml({
      text: '\u001b[32mOK\u001b[0m <deployed>',
      ansiKind: 'success',
    });
    expect(ansiHtml).toContain('tut-pg-terminal__line--success');
    expect(ansiHtml).toContain('<span class="tut-pg-terminal__ansi--success">OK</span>');
    expect(ansiHtml).toContain('&lt;deployed&gt;');
    expect(ansiHtml).not.toContain('\u001b');
  });

  it('encodes mode in deep-link hash #ws=z... for notebook and terminal modes while wiring v0.2 WASM APIs', async () => {
    const hash = await encodePlatformIdeHash({
      runtime: 'python',
      mode: 'notebook',
      title: 'HANA Vector Notebook',
      active: 'notebook.ipynb',
      files: [{ name: 'notebook.ipynb', content: '{"nbformat":4,"cells":[]}' }],
    });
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
    expect(decoded.mode).toBe('notebook');
    expect(decoded.runtime).toBe('python');

    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(dir, '..', 'platform-playground-embed.ts'), 'utf8');
    expect(source).toContain('runPythonNotebookJson');
    expect(source).toContain('runPlatformCliSessionJson');
    expect(source).toContain('runCapReplJson');
  });

  it('renders notebook Markdown preserving stars inside inline code, safe links, fenced code blocks, and ordered lists', () => {
    // Inline code backtick-star protection (P2 #13)
    const inlineHtml = renderSimpleMarkdownHtml('Use `a * b * c` and *italics* and **bold**');
    expect(inlineHtml).toBe(
      '<p>Use <code>a * b * c</code> and <em>italics</em> and <strong>bold</strong></p>',
    );
    expect(inlineHtml).not.toContain('<code>a <em>');

    // Safe Markdown links vs blocked unsafe schemes
    const safeLinkHtml = renderSimpleMarkdownHtml(
      'Visit [SAP](https://developers.sap.com), [Local](/tutorials/cap), or [Dev](http://localhost:4004).',
    );
    expect(safeLinkHtml).toContain(
      '<a href="https://developers.sap.com" target="_blank" rel="noopener noreferrer">SAP</a>',
    );
    expect(safeLinkHtml).toContain(
      '<a href="/tutorials/cap" target="_blank" rel="noopener noreferrer">Local</a>',
    );
    expect(safeLinkHtml).toContain(
      '<a href="http://localhost:4004" target="_blank" rel="noopener noreferrer">Dev</a>',
    );

    const blockedLinkHtml = renderSimpleMarkdownHtml(
      'Blocked: [xss](javascript:alert(1)) [data](data:text/html,<script>alert(1)</script>) [proto](//evil.example/x)',
    );
    expect(blockedLinkHtml).not.toContain('<a ');
    expect(blockedLinkHtml).not.toContain('javascript:');
    expect(blockedLinkHtml).not.toContain('data:');
    expect(blockedLinkHtml).not.toContain('<script>');
    expect(blockedLinkHtml).toContain('xss');

    // Fenced code blocks + ordered & unordered lists
    const richMd = [
      '## Steps',
      '1. Connect to **SAP HANA Cloud**',
      '2. Run `a * b` query',
      '',
      '```python',
      '# a * b * c',
      'tag = "<script>alert(1)</script>"',
      '',
      'print(tag)',
      '```',
      '',
      '- Verify output',
      '- Export results',
    ].join('\n');
    const richHtml = renderSimpleMarkdownHtml(richMd);
    expect(richHtml).toContain('<h4 class="tut-pg-cell__md-h">Steps</h4>');
    expect(richHtml).toContain('<ol class="tut-pg-cell__md-list tut-pg-cell__md-list--ordered">');
    expect(richHtml).toContain('<li>Connect to <strong>SAP HANA Cloud</strong></li>');
    expect(richHtml).toContain('<li>Run <code>a * b</code> query</li>');
    expect(richHtml).toContain(
      '<pre class="tut-pg-cell__md-pre"><code class="language-python"># a * b * c\ntag = &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;\n\nprint(tag)</code></pre>',
    );
    expect(richHtml).not.toContain('<script>');
    expect(richHtml).toContain('<ul class="tut-pg-cell__md-list"><li>Verify output</li><li>Export results</li></ul>');
  });

  it('strips duplicate terminal command echo lines while preserving real output (P1 #7)', () => {
    const lines = [
      { ansiKind: 'cmd', text: '$ cf apps' },
      { ansiKind: 'default', text: 'Getting apps in org dev / space sap...' },
      { ansiKind: 'success', text: 'bookshop-srv   started' },
    ];
    expect(stripDuplicateTerminalEcho(lines, '  cf apps  ')).toEqual(lines.slice(1));

    // Only skips when ansiKind === 'cmd' AND text === '$ ' + trimmed
    const nonCmd = [{ ansiKind: 'default', text: '$ cf apps' }];
    expect(stripDuplicateTerminalEcho(nonCmd, 'cf apps')).toEqual(nonCmd);

    const diffCmd = [{ ansiKind: 'cmd', text: '$ cf services' }];
    expect(stripDuplicateTerminalEcho(diffCmd, 'cf apps')).toEqual(diffCmd);
  });

  it('prunes stale downstream notebook cell results when re-running an earlier cell (P2 #12)', () => {
    const cells = [
      { id: 'cell-1', kind: 'code' as const, source: 'x = 1' },
      { id: 'cell-2', kind: 'markdown' as const, source: '## Notes' },
      { id: 'cell-3', kind: 'code' as const, source: 'print(x + 1)' },
      { id: 'cell-4', kind: 'code' as const, source: 'print(x + 2)' },
    ];
    const results = new Map([
      ['cell-1', { id: 'cell-1', ok: true, executionCount: 1, stdout: '1' }],
      ['cell-3', { id: 'cell-3', ok: true, executionCount: 2, stdout: '2' }],
      ['cell-4', { id: 'cell-4', ok: true, executionCount: 3, stdout: '3' }],
    ]);

    const cleared = pruneDownstreamNotebookResults(cells, results, 0);
    expect(cleared).toEqual(['cell-2', 'cell-3', 'cell-4']);
    expect(results.has('cell-1')).toBe(true);
    expect(results.has('cell-3')).toBe(false);
    expect(results.has('cell-4')).toBe(false);
  });

  it('detects SQL and XML source languages for SAP HANA Cloud native artifacts and highlights them without text drift', () => {
    expect(detectPlatformSourceLang('db/src/V_INTERACTION.hdbcalculationview')).toBe('xml');
    expect(detectPlatformSourceLang('manifest.xml')).toBe('xml');
    expect(detectPlatformSourceLang('unnamed', 'hdbcalculationview')).toBe('xml');
    expect(detectPlatformSourceLang('unnamed', 'xml')).toBe('xml');

    expect(detectPlatformSourceLang('db/src/sleep.hdbprocedure')).toBe('sql');
    expect(detectPlatformSourceLang('db/src/V_HEADER.hdbview')).toBe('sql');
    expect(detectPlatformSourceLang('query.sql')).toBe('sql');
    expect(detectPlatformSourceLang('unnamed', 'hdbprocedure')).toBe('sql');
    expect(detectPlatformSourceLang('unnamed', 'hdbview')).toBe('sql');
    expect(detectPlatformSourceLang('unnamed', 'sql')).toBe('sql');

    const sqlSrc = [
      '-- SAP HANA Cloud SQLScript procedure',
      '/* Computes interaction count */',
      'PROCEDURE "sleep"(IN seconds INTEGER, OUT msg NVARCHAR(100))',
      'LANGUAGE SQLSCRIPT SQL SECURITY INVOKER READS SQL DATA AS',
      'BEGIN',
      "  SELECT COUNT(*) INTO msg FROM \"APP_INTERACTIONS_HEADERS\" WHERE country_code = 'DE' AND total > 42.5;",
      '  msg := :msg;',
      'END;',
    ].join('\n');
    const sqlHtml = highlightPlatformSourceToHtml('db/src/sleep.hdbprocedure', sqlSrc);
    expect(sqlHtml).toContain('<span class="tok-comment">-- SAP HANA Cloud SQLScript procedure</span>');
    expect(sqlHtml).toContain('<span class="tok-comment">/* Computes interaction count */</span>');
    expect(sqlHtml).toContain('<span class="tok-keyword">PROCEDURE</span>');
    expect(sqlHtml).toContain('<span class="tok-definition">&quot;sleep&quot;</span>');
    expect(sqlHtml).toContain('<span class="tok-type">INTEGER</span>');
    expect(sqlHtml).toContain('<span class="tok-type">NVARCHAR</span>');
    expect(sqlHtml).toContain('<span class="tok-string">&#39;DE&#39;</span>'.replace(/&#39;/g, "'"));
    expect(sqlHtml).toContain('<span class="tok-number">42.5</span>');
    expect(sqlHtml).toContain('<span class="tok-variable_special">:msg</span>');
    expect(stripTagsAndUnescape(sqlHtml)).toBe(sqlSrc);

    const xmlSrc = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!-- Calculation View -->',
      '<Calculation:scenario xmlns:Calculation="http://www.sap.com/ndb/BiModelCalculation.ecore" id="V_INTERACTION">',
      '  <descriptions defaultDescription="Interactions &amp; Items" />',
      '</Calculation:scenario>',
    ].join('\n');
    const xmlHtml = highlightPlatformSourceToHtml('db/src/V_INTERACTION.hdbcalculationview', xmlSrc);
    expect(xmlHtml).toContain('<span class="tok-comment">&lt;!-- Calculation View --&gt;</span>');
    expect(xmlHtml).toContain('<span class="tok-keyword">Calculation:scenario</span>');
    expect(xmlHtml).toContain('<span class="tok-definition">defaultDescription</span>');
    expect(xmlHtml).toContain('<span class="tok-string">&quot;V_INTERACTION&quot;</span>');
    expect(xmlHtml).not.toContain('<Calculation:scenario');
    expect(stripTagsAndUnescape(xmlHtml)).toBe(xmlSrc);
  });

  it('renders Generated xs-security.json (XSUAA) disclosure panel in Compile CDS output when xsuaaJson is returned', () => {
    const withXsuaa = renderCapCompileOutput({
      services: ['CatalogService'],
      entities: ['CatalogService.Interactions_Header'],
      ddl: { sqlite: 'CREATE TABLE T (ID INT);', hana: 'CREATE COLUMN TABLE T (ID INT);' },
      edmx: '<edmx:Edmx Version="4.0" />',
      xsuaaJson: '{"xsappname":"my-hana-app","scopes":[{"name":"$XSAPPNAME.Admin"}]}',
      csn: { definitions: {} },
    });
    expect(withXsuaa).toContain('<summary>SQLite DDL</summary>');
    expect(withXsuaa).toContain('<summary>SAP HANA Cloud DDL</summary>');
    expect(withXsuaa).toContain('<summary>OData V4 EDMX ($metadata)</summary>');
    expect(withXsuaa).toContain('<summary>Generated xs-security.json (XSUAA)</summary>');
    expect(withXsuaa).toContain('&quot;xsappname&quot;:&quot;my-hana-app&quot;');
    expect(withXsuaa).toContain('<summary>Compiled CSN (JSON)</summary>');

    const withoutXsuaa = renderCapCompileOutput({
      ddl: { sqlite: 'CREATE TABLE T (ID INT);' },
      xsuaaJson: '',
    });
    expect(withoutXsuaa).not.toContain('Generated xs-security.json (XSUAA)');
  });

  it('detects Fiori UI annotations and extracts CSN metadata including LineItem, HeaderInfo, FieldGroups, navigation facets, and dotted-path fallbacks', () => {
    expect(
      hasFioriUiAnnotations([
        { name: 'db/schema.cds', content: 'entity Books { key ID : Integer; title : String; }' },
      ]),
    ).toBe(false);
    expect(
      hasFioriUiAnnotations([
        { name: 'notes.md', content: 'Uses @UI.LineItem for Fiori Elements' },
      ]),
    ).toBe(false);
    expect(
      hasFioriUiAnnotations([
        {
          name: 'app/annotations.cds',
          content: 'annotate CatalogService.Interactions_Header with @(UI.LineItem: [{ Value: partner }]);',
        },
      ]),
    ).toBe(true);

    const csn = {
      definitions: {
        CatalogService: {
          kind: 'service',
          '@path': '/odata/v4/catalog',
        },
        'CatalogService.Interactions_Header': {
          kind: 'entity',
          elements: {
            ID: { key: true, type: 'cds.Integer' },
            partner: { type: 'cds.String', '@Common.Label': 'Business Partner' },
            country: { type: 'cds.Association', target: 'sap.common.Countries' },
            createdBy: { type: 'cds.String' },
            items: { type: 'cds.Composition', target: 'CatalogService.Interactions_Items' },
          },
          '@UI.HeaderInfo': {
            TypeName: 'Interaction',
            TypeNamePlural: 'Interactions',
            Title: { Value: { '=': 'partner' } },
            Description: { Value: { '=': 'country.name' } },
          },
          '@UI.LineItem': [
            { Value: { '=': 'ID' }, Label: 'ID' },
            { Value: { '=': 'partner' } },
            { Value: { '=': 'country.name' }, Label: 'Country' },
          ],
          '@UI.FieldGroup#General': {
            Data: [
              { Value: { '=': 'partner' }, Label: 'Business Partner' },
              { Value: { '=': 'country.name' }, Label: 'Country' },
            ],
          },
          '@UI.FieldGroup#Admin': {
            Data: [{ Value: { '=': 'createdBy' }, Label: 'Created By' }],
          },
          '@UI.Facets': [
            { ID: 'GeneralFacet', Label: 'General Information', Target: '@UI.FieldGroup#General' },
            { ID: 'AdminFacet', Label: 'Admin', Target: '@UI.FieldGroup#Admin' },
            { ID: 'ItemsFacet', Label: 'Interaction Items', Target: 'items/@UI.LineItem' },
          ],
        },
        'CatalogService.Interactions_Items': {
          kind: 'entity',
          elements: {
            ID: { key: true, type: 'cds.Integer' },
            text_data: { type: 'cds.String', '@Common.Label': 'Text Data' },
            date: { type: 'cds.Date', '@Common.Label': 'Date' },
          },
          '@UI.LineItem': [
            { Value: { '=': 'text_data' }, Label: 'Note' },
            { Value: { '=': 'date' }, Label: 'Date' },
          ],
        },
      },
    };

    const meta = extractFioriPreviewMetadata(csn);
    expect(meta).not.toBeNull();
    expect(meta!.entityFullName).toBe('CatalogService.Interactions_Header');
    expect(meta!.entityShortName).toBe('Interactions_Header');
    expect(meta!.servicePath).toBe('/odata/v4/catalog');
    expect(meta!.typeName).toBe('Interaction');
    expect(meta!.typeNamePlural).toBe('Interactions');
    expect(meta!.titleField).toBe('partner');
    expect(meta!.descriptionField).toBe('country.name');
    expect(meta!.keyFields).toEqual(['ID']);
    expect(meta!.columns).toEqual([
      { field: 'ID', label: 'ID' },
      { field: 'partner', label: 'Business Partner' },
      { field: 'country.name', label: 'Country' },
    ]);
    expect(meta!.expandNavProperties).toEqual(['country', 'items']);
    expect(meta!.facets).toEqual([
      {
        id: 'GeneralFacet',
        label: 'General Information',
        kind: 'fieldGroup',
        fields: [
          { field: 'partner', label: 'Business Partner' },
          { field: 'country.name', label: 'Country' },
        ],
      },
      {
        id: 'AdminFacet',
        label: 'Admin',
        kind: 'fieldGroup',
        fields: [{ field: 'createdBy', label: 'Created By' }],
      },
      {
        id: 'ItemsFacet',
        label: 'Interaction Items',
        kind: 'navigationTable',
        navigationProperty: 'items',
        targetEntity: 'Interactions_Items',
        fields: [
          { field: 'text_data', label: 'Note' },
          { field: 'date', label: 'Date' },
        ],
      },
    ]);

    // Dotted path resolution: nested expanded object AND CAP foreign-key fallback
    expect(
      resolveFioriFieldValue({ partner: 'SAP SE', country: { name: 'Germany' } }, 'country.name'),
    ).toBe('Germany');
    expect(
      resolveFioriFieldValue({ partner: 'SAP SE', country_code: 'DE' }, 'country.name'),
    ).toBe('DE');
    expect(resolveFioriFieldValue({ partner: 'SAP SE' }, 'partner')).toBe('SAP SE');
  });
});
