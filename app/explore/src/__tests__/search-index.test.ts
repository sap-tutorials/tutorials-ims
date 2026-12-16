import { describe, it, expect } from 'vitest'
import { searchExploreItems } from '../lib/search-index'
import type { ExploreNode, GalaxyNode } from '../types'

const NODES: ExploreNode[] = [
  {
    id: 'c:cap',
    type: 'concept',
    slug: 'cap',
    label: 'SAP Cloud Application Programming Model',
    aliases: ['CAP', '@sap/cds'],
    cluster: 'cap',
    rank: 0.95,
  },
  {
    id: 't:cap-setup',
    type: 'tutorial',
    slug: 'cap-setup',
    label: 'Set Up CAP Development',
    cluster: 'cap',
    rank: 0.4,
  },
]

const GALAXIES: GalaxyNode[] = [
  {
    id: 'cl:cap',
    wireId: 'c:cap',
    type: 'cluster',
    slug: 'cap',
    label: 'CAP & CDS Development',
    memberCount: 30,
    tutorialCount: 80,
    rationale: '',
    topConcepts: [{ slug: 'cap', name: 'CAP' }],
    concepts: [],
    peers: [],
  },
]

describe('searchExploreItems (#3497)', () => {
  it('matches Naming Center aliases and annotates matchedAlias', () => {
    const hits = searchExploreItems('@sap/cds', NODES, GALAXIES)
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].id).toBe('c:cap')
    expect(hits[0].matchedAlias).toBe('@sap/cds')
  })

  it('matches both Topic Galaxies and nodes', () => {
    const hits = searchExploreItems('cap', NODES, GALAXIES)
    expect(hits.some((h) => h.kind === 'galaxy' && h.id === 'cl:cap')).toBe(true)
    expect(hits.some((h) => h.kind === 'node' && h.id === 'c:cap')).toBe(true)
    expect(hits.some((h) => h.kind === 'node' && h.id === 't:cap-setup')).toBe(true)
  })
})
