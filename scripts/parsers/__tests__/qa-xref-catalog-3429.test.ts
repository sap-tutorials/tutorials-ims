import { describe, it, expect } from 'vitest'
import { collectGraphqlRepoPageTutorials, type GraphqlRepoNode } from '../github.js'
import { seedXrefSlugsIntoCatalog } from '../../fetch-tutorials.js'
import { composeTutorial } from '../compose.js'

describe('QA single-repo cross-reference catalog (#3429)', () => {
  const sampleNodes: GraphqlRepoNode[] = [
    {
      name: 'abap-core-development-Contribution',
      isPrivate: true,
      defaultBranchRef: { name: 'main' },
      tutorials: { entries: [{ name: 'abap-qa-draft', type: 'tree' }] },
    },
    {
      // Archived -Contribution companion after #1729 single-repo migration
      name: 'meta-tutorials-Contribution',
      isArchived: true,
      isPrivate: true,
      defaultBranchRef: { name: 'main' },
      tutorials: { entries: [{ name: 'sage-agentic-authoring-and-studios', type: 'tree' }] },
    },
    {
      // Migrated single-repo public source
      name: 'meta-tutorials',
      isArchived: false,
      isPrivate: false,
      defaultBranchRef: { name: 'main' },
      tutorials: {
        entries: [
          { name: 'sage-getting-started', type: 'tree' },
          { name: 'sage-agentic-authoring-and-studios', type: 'tree' },
          { name: 'README.md', type: 'blob' },
        ],
      },
    },
    {
      // Excluded platform repo must never leak into tutorials or xrefSlugs
      name: 'tutorials-ims',
      isArchived: false,
      isPrivate: false,
      defaultBranchRef: { name: 'main' },
      tutorials: { entries: [{ name: 'internal-fixture', type: 'tree' }] },
    },
    {
      // Non-allowlisted private non-Contribution repo must be ignored
      name: 'secret-internal-sandbox',
      isArchived: false,
      isPrivate: true,
      defaultBranchRef: { name: 'main' },
      tutorials: { entries: [{ name: 'secret-slug', type: 'tree' }] },
    },
  ]

  it('in QA mode (onlyContribution=true), builds only -Contribution repos while retaining active public slugs in xrefSlugs', () => {
    const res = collectGraphqlRepoPageTutorials(sampleNodes, {
      includeContribution: false,
      onlyContribution: true,
    })

    expect(res.tutorials).toEqual([
      { slug: 'abap-qa-draft', repo: 'abap-core-development-Contribution', branch: 'main' },
    ])
    expect(res.xrefSlugs).toEqual([
      'sage-getting-started',
      'sage-agentic-authoring-and-studios',
    ])
  })

  it('in PROD mode (onlyContribution=false), keeps xrefSlugs empty and discovers public repos normally', () => {
    const res = collectGraphqlRepoPageTutorials(sampleNodes, {
      includeContribution: false,
      onlyContribution: false,
    })

    expect(res.tutorials).toEqual([
      { slug: 'sage-getting-started', repo: 'meta-tutorials', branch: 'main' },
      { slug: 'sage-agentic-authoring-and-studios', repo: 'meta-tutorials', branch: 'main' },
    ])
    expect(res.xrefSlugs).toEqual([])
  })

  it('seeds xrefSlugs into catalogBySlug so single-repo PR tutorials can resolve :tutorial[...] to untouched sibling slugs', () => {
    const catalogBySlug = new Map<string, { title: string; time: number }>([
      ['sage-getting-started', { title: 'Install and Set Up SAGE', time: 25 }],
    ])
    const catalogTitleBySlug = new Map<string, string>([
      ['sage-agentic-authoring-and-studios', 'Author with SAGE Studios'],
    ])
    const excluded = new Set(['retired-slug'])

    const added = seedXrefSlugsIntoCatalog(
      catalogBySlug,
      ['sage-getting-started', 'sage-agentic-authoring-and-studios', 'retired-slug'],
      catalogTitleBySlug,
      excluded,
    )

    expect(added).toBe(1)
    expect(catalogBySlug.get('sage-getting-started')).toEqual({
      title: 'Install and Set Up SAGE',
      time: 25,
    })
    expect(catalogBySlug.get('sage-agentic-authoring-and-studios')).toEqual({
      title: 'Author with SAGE Studios',
      time: 0,
    })
    expect(catalogBySlug.has('retired-slug')).toBe(false)

    // Verify end-to-end compose with `:tutorial[sage-agentic-authoring-and-studios]` no longer throws
    const md = [
      '---',
      'parser: v2',
      'primary_tag: tutorial>tutorial',
      'tags: [tutorial>beginner, tutorial>tutorial]',
      'time: 10',
      'author_name: Thomas Jung',
      'author_profile: https://github.com/jung-thomas',
      '---',
      '',
      '# Install SAGE',
      '<!-- description -->Set up SAGE.',
      '',
      '---',
      '',
      '### Next step',
      '',
      'Continue with :tutorial[sage-agentic-authoring-and-studios].',
    ].join('\n')

    const composed = composeTutorial(md, {
      repo: 'meta-tutorials',
      branch: 'main',
      slug: 'sage-getting-started',
      target: 'hugo',
      rewriteImages: false,
      channel: 'qa',
      catalogBySlug,
    })

    expect(composed.steps).toHaveLength(1)
    expect(composed.steps[0].content).toContain('Author with SAGE Studios')
  })
})
