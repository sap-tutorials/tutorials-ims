import { describe, it, expect } from 'vitest'
import { composeTutorial } from '../compose.js'
import { renderHugoFrontmatter } from '../render-frontmatter.js'

describe('composeTutorial branches integration (#172 PR 3)', () => {
  it('attaches branchGroup + branches to the parent step on v2 with [BRANCH_BEGIN]', () => {
    const md = [
      '---',
      'parser: v2',
      'title: Test',
      'time: 5',
      'tags: [tutorial>beginner]',
      'primary_tag: tutorial>beginner',
      'author_name: Tester',
      'author_profile: https://example.com',
      '---',
      '',
      '# Test',
      '',
      '### Step 1 — Setup',
      '',
      'Pick deployment:',
      '',
      '[BRANCH_BEGIN group="deployment" key="hana" label="HANA Cloud"]',
      '### Sub HANA',
      'HANA content.',
      '[BRANCH_END]',
      '',
      '[BRANCH_BEGIN group="deployment" key="postgres" label="PostgreSQL"]',
      '### Sub Postgres',
      'Postgres content.',
      '[BRANCH_END]',
      '',
      '### Step 2 — Continue',
      '',
      'Done.',
    ].join('\n')

    const result = composeTutorial(md, {
      repo: 'test-repo',
      branch: 'main',
      slug: 'test-slug',
      target: 'hugo',
      rewriteImages: false,
    })
    const step1 = result.steps.find(s => s.number === 1)
    expect(step1?.branchGroup).toBe('deployment')
    expect(step1?.branchPointId).toBe('1-deployment')
    expect(step1?.branches).toHaveLength(2)
    expect(step1?.branches?.[0].key).toBe('hana')
    expect(step1?.branches?.[1].key).toBe('postgres')

    // Step 2 should be untouched.
    const step2 = result.steps.find(s => s.number === 2)
    expect(step2?.branchGroup).toBeUndefined()
    expect(step2?.branches).toBeUndefined()
  })

  it('leaves v1 tutorials unchanged (no branch metadata, no errors)', () => {
    const md = [
      '---',
      'title: V1 Test',
      'time: 5',
      'tags: [tutorial>beginner]',
      'primary_tag: tutorial>beginner',
      'author_name: Tester',
      'author_profile: https://example.com',
      '---',
      '',
      '# V1 Test',
      '',
      '[ACCORDION-BEGIN [Step 1: ](Setup)]',
      'Some content.',
      '[ACCORDION-END]',
    ].join('\n')

    const result = composeTutorial(md, {
      repo: 'test-repo',
      branch: 'main',
      slug: 'test-v1',
      target: 'hugo',
      rewriteImages: false,
    })
    // No assertion on step contents — just that no error was thrown and
    // no branch fields ended up populated.
    for (const s of result.steps) {
      expect(s.branchGroup).toBeUndefined()
      expect(s.branches).toBeUndefined()
    }
  })
})

describe('composeTutorial "You will learn" image rewriting', () => {
  // Regression: an author put prose + inline images inside the `## You will
  // learn` section. extractBulletList folds that trailing content into the last
  // bullet, but youWillLearn bypassed the body/prerequisites image-URL rewriter,
  // so relative `![alt](HCC.png)` survived as a bare relative src that 404s on
  // the served page. Mirror the #1637 prerequisites fix: youWillLearn images
  // must resolve to absolute raw.githubusercontent URLs (which the Hugo
  // render-image hook then routes through /img-cdn/).
  const md = [
    '---',
    'title: HANA Cloud Automation CLI',
    'time: 20',
    'tags: [tutorial>intermediate]',
    'primary_tag: tutorial>intermediate',
    'author_name: Tester',
    'author_profile: https://example.com',
    '---',
    '',
    '# HANA Cloud Automation CLI',
    '',
    '## You will learn',
    '  - How to execute SQL commands from the command line',
    '  - An overview of two runtimes',
    '',
    'SAP HANA Cloud Central can be used to perform many administrative tasks.',
    '',
    '![SAP HANA Cloud Central](HCC.png)',
    '',
    'A text-based interface can be faster.',
    '',
    '![running and scheduling tasks](running-scheduling.png)',
    '',
    '### First step',
    '',
    'Body.',
  ].join('\n')

  it('rewrites relative image URLs in youWillLearn to absolute raw URLs', () => {
    const result = composeTutorial(md, {
      repo: 'Tutorials',
      branch: 'master',
      slug: 'hana-cloud-automation-cli',
      target: 'hugo',
      rewriteImages: true,
    })
    const joined = result.youWillLearn.join('\n')
    const base =
      'https://raw.githubusercontent.com/sap-tutorials/Tutorials/master/tutorials/hana-cloud-automation-cli'
    expect(joined).toContain(`${base}/HCC.png`)
    expect(joined).toContain(`${base}/running-scheduling.png`)
    // The bare relative form must be gone (it resolves against the page URL → 404).
    expect(joined).not.toContain('](HCC.png)')
    expect(joined).not.toContain('](running-scheduling.png)')
  })

  it('leaves youWillLearn image URLs untouched when rewriteImages is false', () => {
    const result = composeTutorial(md, {
      repo: 'Tutorials',
      branch: 'master',
      slug: 'hana-cloud-automation-cli',
      target: 'hugo',
      rewriteImages: false,
    })
    const joined = result.youWillLearn.join('\n')
    expect(joined).toContain('](HCC.png)')
  })
})

describe('composeTutorial CRLF regression (#432)', () => {
  it('produces non-zero steps for a real-world CRLF v2 tutorial shape', () => {
    // This fixture mirrors the actual structure of btp-cockpit-setup.md as it
    // arrived in the upstream repo: parser: v2 declared, three ### H3 step
    // headings, and \r\n line endings throughout.
    const md = [
      '---',
      'parser: v2',
      'author_name: Tester',
      'time: 5',
      'tags: [tutorial>beginner, software-product>sap-business-technology-platform]',
      'primary_tag: software-product>sap-business-technology-platform',
      '---',
      '',
      '# Get an SAP BTP Account for Tutorials',
      '<!-- description --> Learn which account model on SAP Business Technology Platform is best suited for your purposes.',
      '',
      '## You will learn',
      '  - How to decide which account model is suited for you',
      '',
      '---',
      '',
      '### Understanding Trial vs. Free Tier',
      '',
      'Body of step one.',
      '',
      '### Which to choose?',
      '',
      'Body of step two.',
      '',
      '### How to set up an account',
      '',
      'Body of step three.',
    ].join('\r\n')  // <- critical: full CRLF input

    const result = composeTutorial(md, {
      repo: 'sap-tutorials/sap-cloud-platform',
      branch: 'main',
      slug: 'btp-cockpit-setup',
      target: 'hugo',
      rewriteImages: false,
    })

    expect(result.steps).toHaveLength(3)
    expect(result.steps.map(s => s.title)).toEqual([
      'Understanding Trial vs. Free Tier',
      'Which to choose?',
      'How to set up an account',
    ])
  })
})

describe('composeTutorial osList (#2703)', () => {
  const base = {
    repo: 'test-repo',
    branch: 'main',
    slug: 'os-list-test',
    target: 'hugo' as const,
    rewriteImages: false,
  }
  const fm = [
    '---',
    'parser: v2',
    'title: OS Test',
    'time: 5',
    'tags: [tutorial>beginner]',
    'primary_tag: tutorial>beginner',
    'author_name: Tester',
    'author_profile: https://example.com',
    '---',
    '',
    '# OS Test',
    '',
    '### Install',
    '',
  ]

  it('lists only the OSes present, in canonical order (Windows, macOS, Linux, BAS)', () => {
    const md = [
      ...fm,
      '[OPTION BEGIN [Linux]]',
      'linux body',
      '[OPTION END]',
      '',
      '[OPTION BEGIN [Windows]]',
      'win body',
      '[OPTION END]',
      '',
    ].join('\n')
    const result = composeTutorial(md, base)
    expect(result.hasOsOptions).toBe(true)
    // Authored Linux-then-Windows, but emitted in canonical order.
    expect(result.osList).toEqual(['Windows', 'Linux'])
  })

  it('expands combined labels into every covered OS', () => {
    const md = [
      ...fm,
      '[OPTION BEGIN [Windows]]',
      'win body',
      '[OPTION END]',
      '',
      '[OPTION BEGIN [Mac and Linux]]',
      'nix body',
      '[OPTION END]',
      '',
    ].join('\n')
    const result = composeTutorial(md, base)
    expect(result.osList).toEqual(['Windows', 'macOS', 'Linux'])
  })

  it('is empty for a non-OS (legacy tabs) tutorial', () => {
    const md = [
      ...fm,
      '[OPTION BEGIN [JSON]]',
      'json',
      '[OPTION END]',
      '',
      '[OPTION BEGIN [XML]]',
      'xml',
      '[OPTION END]',
      '',
    ].join('\n')
    const result = composeTutorial(md, base)
    expect(result.hasOsOptions).toBe(false)
    expect(result.osList).toEqual([])
  })
})

describe('composeTutorial testedWith/requires passthrough (task 4 review fix)', () => {
  // Verifies that the `testedWith` and `requires` frontmatter fields declared
  // in tutorials are surfaced in ComposeResult so freshness-detector.js can
  // read them for the testedWith outdated-version check.
  //
  // Note on CRLF: the CRLF fix for the testedWith frontmatter parser lives in
  // srv/lib/freshness-detector.js (src.markdown.replace(/\r\n/g, '\n') before
  // the /^---\n...\n---/ regex). The compose parser itself normalises line
  // endings earlier via normaliseLineEndings() — see parser-crlf-regression.test.ts.

  it('passes testedWith through to ComposeResult', () => {
    const rawMd = [
      '---',
      'title: Test',
      'description: A test tutorial',
      'auto_validation: true',
      'time: 5',
      'tags: [ tutorial>beginner ]',
      'testedWith:',
      '  "@sap/cds": "9.x"',
      '  node: "22"',
      '---',
      '',
      '## Overview',
      '',
    ].join('\n')
    const result = composeTutorial(rawMd, {
      slug: 'test-slug',
      repo: 'test-repo',
      branch: 'main',
      rewriteImages: false,
    })
    expect(result.testedWith).toEqual({ '@sap/cds': '9.x', node: '22' })
  })

  it('passes requires through to ComposeResult', () => {
    const rawMd = [
      '---',
      'title: Test',
      'description: A test tutorial',
      'auto_validation: true',
      'time: 5',
      'tags: [ tutorial>beginner ]',
      'requires:',
      '  - hana-cloud-tutorial-1',
      '---',
      '',
      '## Overview',
      '',
    ].join('\n')
    const result = composeTutorial(rawMd, {
      slug: 'test-slug',
      repo: 'test-repo',
      branch: 'main',
      rewriteImages: false,
    })
    expect(result.requires).toEqual(['hana-cloud-tutorial-1'])
  })
})

describe('composeTutorial bare-slug tutorial links in Prerequisites / You will learn', () => {
  // Regression: #2752 rewrote `[x](slug)` -> `/tutorials/<slug>` in the body only,
  // so tutorial links in `## Prerequisites` rendered dead
  // (btp-transport-management-cpi-01-use-case).
  const md = [
    '---',
    'parser: v2',
    'title: Scenario Overview',
    'time: 5',
    'tags: [tutorial>intermediate]',
    'primary_tag: tutorial>intermediate',
    'author_name: Tester',
    'author_profile: https://example.com',
    '---',
    '',
    '# Scenario Overview',
    '',
    '## You will learn',
    '  - Use [the other tutorial](learn-slug)',
    '',
    '## Prerequisites',
    ' - Follow [Get an Account](hcp-create-trial-account) or [docs](https://example.com/x).',
    '',
    '### Step',
    '',
    'See [body](body-slug).',
  ].join('\n')

  it('rewrites bare slugs in prerequisites and youWillLearn, leaving absolute URLs alone', () => {
    const r = composeTutorial(md, {
      repo: 'Tutorials-Contribution',
      branch: 'master',
      slug: 'x',
      target: 'hugo',
      rewriteImages: true,
    })
    expect(r.prerequisites).toContain('[Get an Account](/tutorials/hcp-create-trial-account)')
    expect(r.prerequisites).toContain('(https://example.com/x)')
    expect(r.youWillLearn.join('\n')).toContain('(/tutorials/learn-slug)')
  })

  it('rewrites legacy AEM group.<slug> and mission.<slug> links in body, prerequisites, and youWillLearn', () => {
    const gmMd = [
      '---',
      'parser: v2',
      'title: Remote Sources',
      'time: 10',
      'tags: [tutorial>beginner]',
      'primary_tag: tutorial>beginner',
      'author_name: Tester',
      'author_profile: https://example.com',
      '---',
      '',
      '# Remote Sources',
      '',
      '## You will learn',
      '- Explore [clients](mission.hana-cloud-clients)',
      '',
      '## Prerequisites',
      '- Completed [Setup [RAP100]](group.abap-build-fiori-element-rap)',
      '',
      '### Step 1',
      '',
      'See [Data Replication](group.hana-cloud-extend-2-data-replication) and [Clients](mission.hana-cloud-clients).',
    ].join('\n')

    const r = composeTutorial(gmMd, {
      repo: 'Tutorials',
      branch: 'master',
      slug: 'remote-sources',
      target: 'hugo',
      rewriteImages: true,
    })
    expect(r.prerequisites).toContain('[Setup [RAP100]](/tutorials/group-abap-build-fiori-element-rap)')
    expect(r.youWillLearn.join('\n')).toContain('[clients](/tutorials/mission-hana-cloud-clients)')
    expect(r.steps[0].content).toContain('[Data Replication](/tutorials/group-hana-cloud-extend-2-data-replication)')
    expect(r.steps[0].content).toContain('[Clients](/tutorials/mission-hana-cloud-clients)')
  })
})

describe('composeTutorial inline directives in Prerequisites / You will learn', () => {
  const md = [
    '---',
    'parser: v2',
    'title: Authoring Workspace Setup',
    'time: 20',
    'tags: [tutorial>beginner]',
    'primary_tag: tutorial>beginner',
    'author_name: Tester',
    'author_profile: https://example.com',
    '---',
    '',
    '# Authoring Workspace Setup',
    '',
    '## You will learn',
    '  - How to follow :tutorial[authoring-big-picture] and click :ui[Fork]{type=button}',
    '',
    '## Prerequisites',
    '- Completion of :tutorial[authoring-big-picture]',
    '- Reference :note[2471802] and :mission[tutorial-authoring] and :group[setup-machine]',
    '- Press :kbd[Mod+S] in :menu[File > Save] :since[CAP 9]',
    '',
    '### Step 1',
    '',
    '> [!NOTE]',
    '> Simply click :ui[Fork]{type=button} on any public `sap-tutorials/<repo>` repository.',
  ].join('\n')

  it('expands directives in prerequisites and youWillLearn to sanitizer-safe HTML (survives renderHugoFrontmatter)', () => {
    const catalogBySlug = new Map([
      ['authoring-big-picture', { title: 'Authoring: The Big Picture', time: 10 }],
    ])
    const missionsBySlug = new Map([
      ['tutorial-authoring', { title: 'Tutorial Authoring' }],
    ])
    const groupsBySlug = new Map([
      ['setup-machine', { title: 'Set Up Your Machine' }],
    ])

    const r = composeTutorial(md, {
      repo: 'meta-tutorials',
      branch: 'main',
      slug: 'authoring-workspace-setup',
      target: 'hugo',
      rewriteImages: true,
      catalogBySlug,
      missionsBySlug,
      groupsBySlug,
    })

    expect(r.prerequisites).not.toContain(':tutorial[')
    expect(r.prerequisites).not.toContain('{{<')
    expect(r.prerequisites).toContain(
      '<a class="tut-xref" href="/tutorials/authoring-big-picture" data-slug="authoring-big-picture">Authoring: The Big Picture</a>'
    )
    expect(r.prerequisites).toContain(
      '<a href="https://me.sap.com/notes/2471802" rel="noopener noreferrer" target="_blank">SAP Note 2471802</a>'
    )
    expect(r.prerequisites).toContain(
      '<a class="tut-xref" href="/tutorials/mission-tutorial-authoring" data-mission-slug="tutorial-authoring">Tutorial Authoring</a>'
    )
    expect(r.prerequisites).toContain(
      '<a class="tut-xref" href="/tutorials/group-setup-machine" data-group-slug="setup-machine">Set Up Your Machine</a>'
    )
    expect(r.prerequisites).toContain('<kbd class="tut-kbd" data-kbd')
    expect(r.prerequisites).toContain('<span class="tut-menu"')
    expect(r.prerequisites).toContain('<span class="tut-since-tag">CAP 9</span>')

    expect(r.youWillLearn[0]).not.toContain(':tutorial[')
    expect(r.youWillLearn[0]).toContain(
      '<a class="tut-xref" href="/tutorials/authoring-big-picture" data-slug="authoring-big-picture">Authoring: The Big Picture</a>'
    )
    expect(r.youWillLearn[0]).toContain(
      '<span class="tut-ui tut-ui--button" data-ui-type="button">Fork</span>'
    )

    // Round-trip through renderHugoFrontmatter (which calls stripDangerousHtml on prerequisites and steps)
    const rendered = renderHugoFrontmatter({
      slug: 'authoring-workspace-setup',
      title: r.title,
      description: r.description,
      time: 20,
      level: r.level,
      tags: ['tutorial>beginner'],
      primaryTag: 'tutorial>beginner',
      author: 'Tester',
      authorProfile: 'https://example.com',
      youWillLearn: r.youWillLearn,
      prerequisites: r.prerequisites,
      steps: r.steps,
      nav: {
        slug: 'authoring-workspace-setup',
        title: r.title,
        description: r.description,
        time: 20,
        level: r.level,
        stepCount: r.steps.length,
        primaryTag: 'tutorial>beginner',
        displayTags: ['Beginner'],
        prev: null,
        next: null,
      },
      lastUpdated: '',
      createdAt: '',
      contributors: [],
    })

    // Prerequisites HTML link survives stripDangerousHtml intact
    expect(rendered).toContain('href="/tutorials/authoring-big-picture"')
    expect(rendered).toContain('data-slug="authoring-big-picture"')
    // Step shortcode alongside `sap-tutorials/<repo>` backtick span survives stripDangerousHtml intact
    expect(rendered).toContain('{{< tut-ui label="Fork" type="button" >}}')
    expect(rendered).toContain('`sap-tutorials/<repo>`')
    expect(rendered).not.toContain('{{&lt;')
  })
})
