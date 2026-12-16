// Text-grep test on /explore/about/ Hugo sources (#3498). No Hugo runtime
// needed — asserts the Ontology Studio section, TBox/ABox details, and
// /ontology/ links are wired cleanly across layout, CSS, frontmatter, and SVG.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const LAYOUT = path.join(ROOT, 'hugo/layouts/explore/about.html')
const CONTENT = path.join(ROOT, 'hugo/content/explore/about/_index.md')
const CSS = path.join(ROOT, 'hugo/assets/css/kg-overview.css')
const ARCH_SVG = path.join(ROOT, 'hugo/static/img/knowledge-graph/architecture.svg')

describe('hugo/layouts/explore/about.html — Ontology Studio (#3498)', () => {
  const html = readFileSync(LAYOUT, 'utf8')
  const frontmatter = readFileSync(CONTENT, 'utf8')
  const css = readFileSync(CSS, 'utf8')
  const svg = readFileSync(ARCH_SVG, 'utf8')

  it('documents TBox vs ABox named graph separation', () => {
    expect(html).toContain('id="kg-ontology"')
    expect(html).toContain('TBox')
    expect(html).toContain('ABox')
    expect(html).toContain('https://developers.sap.com/kg/ontology/core')
    expect(html).toContain('https://developers.sap.com/kg/tutorials-v3')
  })

  it('covers the core Ontology Studio capabilities for visitors', () => {
    expect(html).toContain('Ontology Studio')
    expect(html).toMatch(/Turtle/i)
    expect(html).toMatch(/SHACL/i)
    expect(html).toMatch(/SPARQL 1\.1/i)
    expect(html).toContain('KG_ONTOLOGY_SPARQL')
    expect(html).toContain('Fork to Sandbox')
    expect(html).toContain('IndexedDB')
    expect(html).toMatch(/sample instances/i)
  })

  it('provides clear CTA links to /ontology/ in both the ontology section and CTA strip', () => {
    const matches = html.match(/href="\/ontology\/"/g) ?? []
    expect(matches.length).toBeGreaterThanOrEqual(3)
    expect(html).toContain('Open Ontology Studio')
  })

  it('keeps the security-reviewed annotation adjacent to safeHTML', () => {
    expect(html).toMatch(/security-reviewed:[\s\S]{0,160}safeHTML/)
  })

  it('includes /ontology/ in the architecture diagram SVG', () => {
    expect(svg).toContain('/ontology/')
    expect(svg).toContain('Ontology Studio')
  })

  it('defines styles for the ontology section in kg-overview.css', () => {
    expect(css).toContain('.kg-overview__ontology-header')
    expect(css).toContain('.kg-overview__graph-split')
    expect(css).toContain('.kg-overview__ontology-features')
  })

  it('mentions OWL 2 / SHACL in the page frontmatter description', () => {
    expect(frontmatter).toContain('OWL 2 / SHACL')
  })

  it('showcases Topic Galaxies, curated lenses, connected paths, and Naming & Portfolio on /explore/ (#3497)', () => {
    expect(html).toContain('Topic Galaxies')
    expect(html).toContain('Naming &amp; Portfolio')
    expect(html).toContain('Events &amp; TechEd')
    expect(html).toMatch(/A→B learning paths/i)
    expect(html).toContain('Table')
  })
})
