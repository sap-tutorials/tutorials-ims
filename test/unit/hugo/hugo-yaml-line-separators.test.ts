import { it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { renderHugoFrontmatter } from '../../../scripts/parsers/render-frontmatter.js'

// This suite belongs to unit-hugo, whose environment provides the Hugo binary.
it.each(['\u0085', '\u2028', '\u2029'])('Hugo preserves Unicode line break %j in rendered tutorial frontmatter', separator => {
  const directory = mkdtempSync(join(tmpdir(), 'hugo-yaml-line-separators-'))
  const prerequisites = `| Agency ID | Select from the ${separator} **F4 help** |\n \n` +
    'A long prerequisite with original whitespace that must survive YAML serialization. '.repeat(3) +
    '\n| Currency | EUR |'
  try {
    mkdirSync(join(directory, 'content'), { recursive: true })
    mkdirSync(join(directory, 'layouts', '_default'), { recursive: true })
    writeFileSync(join(directory, 'hugo.toml'), 'baseURL = "https://example.invalid/"\n')
    writeFileSync(join(directory, 'layouts', '_default', 'single.html'), '{{ .Params.prerequisites | jsonify | safeHTML }}')
    const frontmatter = renderHugoFrontmatter({
      slug: 'fixture', title: 'Fixture', description: 'Unicode separator regression',
      time: 10, level: 'beginner', tags: [], primaryTag: '',
      author: 'Fixture', authorProfile: '', youWillLearn: [], prerequisites,
      steps: [], nav: { prev: null, next: null }, lastUpdated: '', createdAt: '', contributors: [],
    })
    writeFileSync(join(directory, 'content', 'fixture.md'), `${frontmatter}Fixture body\n`)
    const result = spawnSync('hugo', ['--source', directory], { encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(directory, 'public', 'fixture', 'index.html'), 'utf8')))
      .toBe(prerequisites)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
