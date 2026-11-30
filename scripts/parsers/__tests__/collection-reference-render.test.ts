import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandDirectives } from '../directives.js';
import { registerAllDirectives } from '../directives/register-all.js';

const hugo = process.env.PREVIEW_HUGO_BIN || 'hugo';
const hasHugo = spawnSync(hugo, ['version']).status === 0;

describe.skipIf(!hasHugo)('collection reference Hugo rendering', () => {
  it('renders issue #3177 examples as titled links without tutorial progress attributes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'collection-reference-'));
    try {
      mkdirSync(join(dir, 'content'));
      mkdirSync(join(dir, 'layouts', '_default'), { recursive: true });
      mkdirSync(join(dir, 'layouts', 'shortcodes'));
      writeFileSync(join(dir, 'hugo.toml'), 'baseURL = "https://example.com/"');
      writeFileSync(join(dir, 'layouts', '_default', 'single.html'), '{{ .Content }}');
      for (const name of ['mission', 'group']) {
        copyFileSync(`hugo/layouts/shortcodes/tut-${name}.html`,
          join(dir, 'layouts', 'shortcodes', `tut-${name}.html`));
      }
      registerAllDirectives();
      const body = expandDirectives(
        'See :mission[mission-odata-deep-dive] and :group[group-cap-and-mcp]{label="CAP and MCP tutorials"}. ' +
        'Also :group[group-cap-and-mcp] and :mission[odata-deep-dive]{label="OData & <script>"}.',
        {
          slug: 'references',
          missionsBySlug: new Map([['odata-deep-dive', { title: 'OData Deep Dive' }]]),
          groupsBySlug: new Map([['cap-and-mcp', { title: 'CAP & <MCP>' }]]),
        },
      );
      writeFileSync(join(dir, 'content', 'references.md'), `---\ntitle: References\n---\n${body}`);
      execFileSync(hugo, ['--source', dir], { stdio: 'pipe' });
      const html = readFileSync(join(dir, 'public', 'references', 'index.html'), 'utf8');
      expect(html).toContain('href="/tutorials/mission-odata-deep-dive"');
      expect(html).toContain('>OData Deep Dive</a>');
      expect(html).toContain('href="/tutorials/group-cap-and-mcp"');
      expect(html).toContain('>CAP and MCP tutorials</a>');
      expect(html).toContain('>CAP &amp; &lt;MCP&gt;</a>');
      expect(html).toContain('>OData &amp; &lt;script&gt;</a>');
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('&amp;amp;');
      expect(html).not.toContain('data-slug=');
      expect(html).not.toContain(':mission[');
      expect(html).not.toContain(':group[');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
