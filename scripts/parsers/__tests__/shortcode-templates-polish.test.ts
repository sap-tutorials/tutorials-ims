import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '../directives.js'
import { walkthroughDef } from '../directives/tut-walkthrough.js'

const SHORTCODES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'hugo', 'layouts', 'shortcodes',
)

describe('tut-*.html shortcode entity decoding & inline whitespace', () => {
  const HTML_UNESCAPE_SHORTCODES = [
    'tut-ui',
    'tut-mission',
    'tut-group',
    'tut-tutorial',
    'tut-requires',
    'tut-help',
    'tut-note',
    'tut-api',
    'tut-ask',
    'tut-icon',
    'tut-kbd',
    'tut-menu',
    'tut-figure',
    'tut-diagram',
    'tut-image',
    'tut-compare',
    'tut-alert',
    'tut-since',
    'tut-spoiler',
    'tut-qa-only',
    'tut-walkthrough',
    'tut-playground',
    'tut-echo',
  ]

  it.each(HTML_UNESCAPE_SHORTCODES)('%s.html decodes escapeShortcodeParam entities via htmlUnescape', (name) => {
    const src = readFileSync(join(SHORTCODES_DIR, `${name}.html`), 'utf-8')
    expect(src).toMatch(/\bhtmlUnescape\b/)
  })

  const INLINE_SHORTCODES = [
    'tut-ui',
    'tut-mission',
    'tut-group',
    'tut-tutorial',
    'tut-icon',
    'tut-kbd',
    'tut-menu',
    'tut-since',
    'tut-spoiler',
    'tut-help',
    'tut-note',
    'tut-api',
    'tut-ask',
    'tut-echo',
    'tut-image',
  ]

  it.each(INLINE_SHORTCODES)('%s.html chomps leading comments and emits no trailing newline', (name) => {
    const src = readFileSync(join(SHORTCODES_DIR, `${name}.html`), 'utf-8')
    // Must not start with un-chomped {{/* which leaks leading newlines before inline tags
    expect(src).not.toMatch(/^\{\{\/\*/)
    // Must not end with a trailing newline which inserts spaces before punctuation or breaks lists
    expect(src.endsWith('\n')).toBe(false)
  })

  it('tut-icon.html wraps <ui5-icon> in <span class="tut-icon-wrap"> to preserve spaces under Hugo --minify', () => {
    const src = readFileSync(join(SHORTCODES_DIR, 'tut-icon.html'), 'utf-8')
    expect(src).toMatch(/<span class="tut-icon-wrap"><ui5-icon\b[\s\S]*<\/ui5-icon><\/span>$/)
  })

  it('walkthroughDef.render sanitizes dangerous HTML in notes before shortcode serialization', () => {
    const out = walkthroughDef.render(
      {
        name: 'walkthrough',
        kind: 'container',
        line: 1,
        attrs: {},
        body: '```js\nconst ok = a && b < c\n```\n\n1. {1} Safe `a && b` <script>alert(1)</script>\n',
      },
      { slug: 'test' },
    ) as any
    expect(out.params.code).toContain('const ok = a && b < c')
    expect(out.params.notes).toContain('`a && b`')
    expect(out.params.notes).not.toContain('<script>')
  })
})
