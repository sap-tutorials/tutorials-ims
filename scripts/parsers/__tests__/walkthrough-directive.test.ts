import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { resetRegistry, registerDirective, type DirectiveDef } from '../directive-registry.js'
import { DirectiveParseError, expandDirectives } from '../directives.js'

// Import the walkthrough def directly from the module
import { walkthroughDef } from '../directives/tut-walkthrough.js'

const SHORTCODES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'hugo', 'layouts', 'shortcodes',
)

const CTX = { slug: 'test-tutorial' }

describe('walkthrough directive', () => {
  beforeEach(() => {
    resetRegistry()
  })

  it('has name "walkthrough"', () => {
    expect(walkthroughDef.name).toBe('walkthrough')
  })

  it('render: valid body returns { params: { code, notes } }', () => {
    const node = {
      name: 'walkthrough', kind: 'container', line: 1, attrs: {},
      body: '```js\nconst x = 1\nconst y = 2\n```\n\n1. {1} Declare x\n2. {2} Declare y\n'
    }
    const out = walkthroughDef.render(node, CTX) as any
    expect(out.params).toBeDefined()
    expect(out.params.code).toContain('```js')
    expect(out.params.notes).toContain('{1}')
  })

  it('render: out-of-range line reference throws DirectiveParseError with code invalid-attr', () => {
    const node = {
      name: 'walkthrough', kind: 'container', line: 1, attrs: {},
      body: '```js\nconst x = 1\n```\n\n1. {40} Out of range\n'
    }
    try {
      walkthroughDef.render(node, CTX)
      expect.fail('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(DirectiveParseError)
      expect((e as DirectiveParseError).code).toBe('invalid-attr')
    }
  })

  it('render: range end out of bounds throws DirectiveParseError', () => {
    const node = {
      name: 'walkthrough', kind: 'container', line: 1, attrs: {},
      body: '```js\nconst x = 1\nconst y = 2\n```\n\n1. {1-5} Too large\n'
    }
    try {
      walkthroughDef.render(node, CTX)
      expect.fail('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(DirectiveParseError)
      expect((e as DirectiveParseError).code).toBe('invalid-attr')
    }
  })

  it('toText: returns code fence then (lines N) prefixed notes', () => {
    const node = {
      name: 'walkthrough', kind: 'container', line: 1, attrs: {},
      body: '```js\nconst x = 1\n```\n\n1. {1} Declares x\n'
    }
    const text = walkthroughDef.toText(node, CTX)
    expect(text).toContain('const x = 1')
    expect(text).toContain('(lines 1)')
  })

  it('toText: range uses en-dash (lines N–M)', () => {
    const node = {
      name: 'walkthrough', kind: 'container', line: 1, attrs: {},
      body: '```js\nconst x = 1\nconst y = 2\n```\n\n1. {1-2} Both lines\n'
    }
    const text = walkthroughDef.toText(node, CTX)
    expect(text).toContain('(lines 1–2)')  // en-dash
  })
})

describe('walkthrough directive — end-to-end shortcode serialization', () => {
  beforeEach(() => {
    resetRegistry()
    registerDirective(walkthroughDef)
  })

  // Regression for the Hugo build failure "unterminated quoted string in
  // shortcode parameter-argument" (directive-code-blocks.md). The walkthrough
  // directive routes a multi-line code fence into the `code=` shortcode param;
  // escapeShortcodeParam must encode newlines so Hugo's arg lexer accepts it.
  it('emits no raw newline inside a quoted shortcode param', () => {
    const md = [
      ':::walkthrough',
      '```js',
      'const x = 1',
      'const y = 2',
      '```',
      '',
      '1. {1} Declares x',
      '2. {2} Declares y',
      ':::',
    ].join('\n')
    const out = expandDirectives(md, { slug: 'test-tutorial' } as any)
    // No code=/notes= quoted value may contain a literal newline.
    expect(out).not.toMatch(/\b(?:code|notes)="[^"]*\n/)
    // Newlines must survive as encoded entities the template decodes.
    expect(out).toContain('&#10;')
    expect(out).toContain('{{% tut-walkthrough')
  })
})

describe('container directive shortcode templates must evaluate .Inner', () => {
  // buildShortcode wraps every container directive as
  // {{% tut-name ... %}}<body>{{% /tut-name %}} — an opening AND closing tag.
  // Hugo errors "shortcode does not evaluate .Inner or .InnerDeindent, yet a
  // closing tag was provided" if the template never references .Inner. This
  // broke the full rebuild on directive-code-blocks.md (walkthrough). Guard the
  // known container directives whose template name matches their directive name.
  const CONTAINER_TEMPLATES = ['tut-walkthrough', 'tut-figure', 'tut-qa-only']
  for (const name of CONTAINER_TEMPLATES) {
    it(`${name}.html references .Inner`, () => {
      const html = readFileSync(join(SHORTCODES_DIR, `${name}.html`), 'utf-8')
      expect(html).toMatch(/\.Inner\b/)
    })
  }

  it('tut-walkthrough.html aliases cds to sql for Chroma, emits .code-block/.code-block-body for highlight-cds, and wraps fallback lines in .line spans', () => {
    const html = readFileSync(join(SHORTCODES_DIR, 'tut-walkthrough.html'), 'utf-8')
    expect(html).toContain('"cds" "sql"')
    expect(html).toContain('class="code-block" data-lang="{{ $rawLang }}"')
    expect(html).toContain('class="code-block-body"')
    expect(html).toContain('<span class="line"><span class="cl">')
  })

  it('sap-fundamental.src.css overrides .shiki span background-color for .tut-walkthrough-code .shiki .line.wt-hl', () => {
    const css = readFileSync(
      join(SHORTCODES_DIR, '..', '..', 'assets', 'css', 'sap-fundamental.src.css'),
      'utf-8',
    )
    expect(css).toContain('.tut-walkthrough-code .shiki .line.wt-hl')
    expect(css).toContain('.tut-walkthrough-code .shiki .line.wt-hl span')
    expect(css).toContain('background-color: transparent')
  })
})
