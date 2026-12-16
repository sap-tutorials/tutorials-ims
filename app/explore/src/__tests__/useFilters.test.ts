import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { useFilters } from '../composables/useFilters'
import type { ExploreEdge, ExploreNode } from '../types'

const NODES: ExploreNode[] = [
  { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP', cluster: 'cap' },
  { id: 't:cap-1', type: 'tutorial', slug: 'cap-1', label: 'CAP 1', cluster: 'cap' },
  { id: 'p:btp', type: 'product', slug: 'btp', label: 'SAP BTP' },
  { id: 'c:hana', type: 'concept', slug: 'hana', label: 'HANA', cluster: 'hana' },
  { id: 'tes:ad100', type: 'teched-session', slug: 'ad100', label: 'AD100' },
]

const EDGES: ExploreEdge[] = [
  { s: 't:cap-1', p: 'teaches', o: 'c:cap' },
  { s: 'c:cap', p: 'partOfPortfolio', o: 'p:btp' },
  { s: 'c:cap', p: 'relatedTo', o: 'c:hana' },
  { s: 'tes:ad100', p: 'covers', o: 'c:hana' },
]

describe('useFilters (6 curated lenses + cluster scope + hop isolation, #3497)', () => {
  it('applies curated lenses cleanly', () => {
    const f = useFilters(ref(NODES), ref(EDGES), 'core-learning')
    expect(f.filteredNodes.value.map((n) => n.id)).toEqual(['c:cap', 't:cap-1', 'c:hana'])

    f.applyLens('naming-portfolio')
    expect(f.filteredNodes.value.map((n) => n.id)).toEqual(['c:cap', 'p:btp', 'c:hana'])
    expect(f.filteredEdges.value.map((e) => e.p)).toEqual(['partOfPortfolio', 'relatedTo'])

    f.applyLens('events-teched')
    expect(f.filteredNodes.value.some((n) => n.id === 'tes:ad100')).toBe(true)
  })

  it('scopes to a Topic Galaxy plus 1-hop cross-cluster bridges', () => {
    const f = useFilters(ref(NODES), ref(EDGES), 'topic-galaxies')
    f.setClusterScope('cap')
    const ids = f.filteredNodes.value.map((n) => n.id).sort()
    // cap members: c:cap, t:cap-1; 1-hop bridges: p:btp, c:hana; NOT tes:ad100 (2 hops away)
    expect(ids).toEqual(['c:cap', 'c:hana', 'p:btp', 't:cap-1'])
  })

  it('supports 1-hop and 2-hop ego isolation and solo entity type toggle', () => {
    const f = useFilters(ref(NODES), ref(EDGES), 'full')
    f.setIsolation('t:cap-1', 1)
    expect(f.filteredNodes.value.map((n) => n.id).sort()).toEqual(['c:cap', 't:cap-1'])

    f.setIsolation('t:cap-1', 2)
    expect(f.filteredNodes.value.map((n) => n.id).sort()).toEqual(['c:cap', 'c:hana', 'p:btp', 't:cap-1'])

    f.setIsolation(null, 0)
    f.soloNodeType('product')
    expect(f.filteredNodes.value.map((n) => n.id)).toEqual(['p:btp'])
    // Clicking solo again restores lens
    f.soloNodeType('product')
    expect(f.filteredNodes.value.length).toBe(NODES.length)
  })
})
