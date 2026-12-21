import { describe, it, expect } from 'vitest'
import { unresolvedLinkRule } from '../unresolved-link'

function runRule(source: string, slug = 'fixture') {
  const lines = source.split('\n')
  return unresolvedLinkRule.scan(slug, lines, lines)
}

describe('unresolved-link', () => {
  it('warns with a tailored hint on invalid tutorials.<slug> and tutorial.<slug> prefixes', () => {
    const src = [
      '---',
      'parser: v2',
      '---',
      '',
      'Covered at [Access Remote Sources](tutorials.hana-dbx-remote-sources).',
      'Also see [RFC](tutorial.abap-env-rfc).',
    ].join('\n')

    const findings = runRule(src)
    expect(findings).toHaveLength(2)
    expect(findings[0]).toMatchObject({
      rule: 'unresolved-link',
      line: 5,
      severity: 'warning',
    })
    expect(findings[0].message).toContain('Invalid tutorial link prefix')
    expect(findings[0].message).toContain(':tutorial[hana-dbx-remote-sources]')
    expect(findings[1]).toMatchObject({
      rule: 'unresolved-link',
      line: 6,
      severity: 'warning',
    })
    expect(findings[1].message).toContain(':tutorial[abap-env-rfc]')
  })

  it('warns on missing leading slash, malformed schemes, ../ traversal, and non-attachment files', () => {
    const src = [
      '[Missing slash](tutorials/hana-clients-x509)',
      '[Bad scheme](ttps://hub.docker.com/u/saplabs)',
      '[Bang scheme](!https://example.com/page)',
      '[Parent dir](../other-tutorial/)',
      '[Missing https](help.sap.com/docs/BTP/foo)',
      '[Image linked as link](step4a-comm-system.png)',
      '[XSS scheme](javascript:alert(1))',
    ].join('\n')

    const findings = runRule(src)
    expect(findings).toHaveLength(7)
    expect(findings[0].message).toContain('Missing leading "/"')
    expect(findings[1].message).toContain('Malformed URL scheme')
    expect(findings[2].message).toContain('Malformed URL scheme')
    expect(findings[3].message).toContain('Relative traversal link')
    expect(findings[4].message).toContain('Unresolved link destination')
    expect(findings[5].message).toContain('Unresolved link destination')
    expect(findings[6].message).toContain('Unresolved link destination')
  })

  it('does not warn on allowlisted URL schemes, angle-bracketed URLs, site-relative paths, anchors, or mailto', () => {
    const src = [
      '[HTTPS](https://help.sap.com/docs/hana-cloud)',
      '[HTTP](http://example.com)',
      '[Angle](<https://help.sap.com/docs/help/foo?locale=en-US>)',
      '[Site relative](/tutorials/hana-dbx-remote-sources)',
      '[Anchor](#step-2)',
      '[Email](mailto:dev@example.com)',
    ].join('\n')

    expect(runRule(src)).toHaveLength(0)
  })

  it('does not warn on bare tutorial slugs, group.<slug>, mission.<slug>, or repo attachments', () => {
    const src = [
      '[Tutorial](hana-cloud-mission-trial-2)',
      '[Group](group.hana-cloud-extend-2-data-replication)',
      '[Mission](mission.hana-cloud-clients)',
      '[Nested [RAP100]](group.abap-build-fiori-element-rap)',
      '[Attachment](sample-data.csv)',
      '[Nested attachment](files/schema.sql)',
      '[Archive](demo.zip)',
    ].join('\n')

    expect(runRule(src)).toHaveLength(0)
  })

  it('does not warn on markdown images (![]) or links inside inline code spans', () => {
    const src = [
      '![Diagram](cloud-to-cloud.png)',
      '![Alt [v2]](img/step1.png)',
      'Do not write `[Title](tutorials.hana-dbx-remote-sources)` in your markdown.',
      'Or double backticks ``[x](tutorials/foo)``.',
    ].join('\n')

    expect(runRule(src)).toHaveLength(0)
  })

  it('still catches unresolved links whose label contains inline code', () => {
    const src = 'See [`CREATE REMOTE SOURCE`](tutorials.hana-dbx-remote-sources).'
    const findings = runRule(src)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('tutorials.hana-dbx-remote-sources')
  })

  it('skips YAML frontmatter', () => {
    const src = [
      '---',
      'parser: v2',
      'note: "[yaml](tutorials.not-a-link)"',
      '---',
      'Body [ok](https://example.com).',
    ].join('\n')

    expect(runRule(src)).toHaveLength(0)
  })
})
