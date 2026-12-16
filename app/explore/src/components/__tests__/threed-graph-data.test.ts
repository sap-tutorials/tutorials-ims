import { describe, it, expect } from 'vitest'
import { toGraphData } from '../threed-graph-data'
import type { ExploreEdge, ExploreNode } from '../../types'

const NODES: ExploreNode[] = [
  { id: 't:a', type: 'tutorial', slug: 'a', label: 'A', rank: 0.8 },
  { id: 'c:b', type: 'concept', slug: 'b', label: 'B' },
]

const EDGES: ExploreEdge[] = [
  { s: 't:a', p: 'teaches', o: 'c:b' },
  { s: 't:a', p: 'requires', o: 't:missing' }, // dangling — must be dropped
]

describe('toGraphData (#2517, #3497)', () => {
  it('maps nodes & links, drops dangling edges, and sizes by rank/degree', () => {
    const data = toGraphData(NODES, EDGES, { theme: 'sap_horizon' })
    expect(data.nodes).toHaveLength(2)
    expect(data.links).toHaveLength(1)

    const a = data.nodes.find((n) => n.id === 't:a')
    const b = data.nodes.find((n) => n.id === 'c:b')
    expect(a).toBeDefined()
    expect(b).toBeDefined()
    expect(a!.val).toBeCloseTo(9, 5) // 1 + 0.8 * 10
    expect(b!.val).toBe(2) // 1 + degree(1)
    expect(data.links[0].particles).toBe(2)
  })

  it('highlights active path vertices and adapts colors to sap_horizon_dark', () => {
    const light = toGraphData(NODES, EDGES, { theme: 'sap_horizon' })
    const dark = toGraphData(NODES, EDGES, {
      theme: 'sap_horizon_dark',
      activePath: {
        from: 't:a',
        to: 'c:b',
        engine: 'bfs',
        vertices: [
          { id: 't:a', type: 'tutorial', slug: 'a', label: 'A' },
          { id: 'c:b', type: 'concept', slug: 'b', label: 'B' },
        ],
        edges: [{ s: 't:a', p: 'teaches', o: 'c:b' }],
        steps: [],
      },
    })
    expect(dark.nodes[0].isPath).toBe(true)
    expect(dark.links[0].particles).toBe(4)
    expect(dark.nodes[0].color).not.toBe(light.nodes[0].color)
  })
})
