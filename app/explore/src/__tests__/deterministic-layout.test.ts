import { describe, it, expect } from 'vitest'
import { computeClusterSeededPositions, computeGalaxyPositions } from '../lib/deterministic-layout'
import type { ExploreNode, GalaxyNode } from '../types'

const GALAXIES: GalaxyNode[] = [
  {
    id: 'cl:cap', wireId: 'c:cap', type: 'cluster', slug: 'cap', label: 'CAP',
    memberCount: 25, tutorialCount: 60, rationale: '', topConcepts: [], concepts: [], peers: [],
  },
  {
    id: 'cl:hana', wireId: 'c:hana', type: 'cluster', slug: 'hana', label: 'HANA',
    memberCount: 20, tutorialCount: 40, rationale: '', topConcepts: [], concepts: [], peers: [],
  },
]

const NODES: ExploreNode[] = [
  { id: 'c:cds', type: 'concept', slug: 'cds', label: 'CDS', cluster: 'cap', rank: 0.9 },
  { id: 't:cap-1', type: 'tutorial', slug: 'cap-1', label: 'CAP 1', cluster: 'cap', rank: 0.5 },
  { id: 'c:hana-vec', type: 'concept', slug: 'hana-vec', label: 'Vector Engine', cluster: 'hana', rank: 0.8 },
  { id: 'p:btp', type: 'product', slug: 'btp', label: 'SAP BTP' },
]

describe('deterministic-layout (#3497)', () => {
  it('produces identical coordinates across repeated calls (zero Math.random)', () => {
    const first = computeClusterSeededPositions(NODES, GALAXIES)
    const second = computeClusterSeededPositions(NODES, GALAXIES)
    expect([...first.entries()]).toEqual([...second.entries()])
    for (const pt of first.values()) {
      expect(Number.isFinite(pt.x)).toBe(true)
      expect(Number.isFinite(pt.y)).toBe(true)
    }
  })

  it('produces deterministic spiral coordinates for Topic Galaxies', () => {
    const g1 = computeGalaxyPositions(GALAXIES)
    const g2 = computeGalaxyPositions(GALAXIES)
    expect([...g1.entries()]).toEqual([...g2.entries()])
    expect(g1.get('cl:cap')).not.toEqual(g1.get('cl:hana'))
  })
})
