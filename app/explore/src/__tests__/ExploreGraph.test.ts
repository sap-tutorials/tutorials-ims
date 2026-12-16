// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ALL_PREDICATES } from '../registry'
import type { ExploreEdge, ExploreNode, GalaxyNode, UserCoverageState } from '../types'

const killSpy = vi.fn()
const refreshSpy = vi.fn()
const setSettingSpy = vi.fn()
const onSpy = vi.fn()

vi.mock('sigma', () => ({
  default: vi.fn(function MockSigma() {
    return {
      kill: killSpy,
      refresh: refreshSpy,
      setSetting: setSettingSpy,
      on: onSpy,
      getCamera: () => ({
        animate: vi.fn(),
        animatedZoom: vi.fn(),
        animatedUnzoom: vi.fn(),
        animatedReset: vi.fn(),
      }),
      getNodeDisplayData: () => ({ x: 0.5, y: 0.5 }),
      graphToViewport: () => ({ x: 100, y: 100 }),
    }
  }),
}))

import ExploreGraph from '../components/ExploreGraph.vue'

const COV: UserCoverageState = {
  probed: false, authenticated: false, loading: false, learned: new Set(), partial: new Set(),
}
const NODES: ExploreNode[] = [
  { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP', cluster: 'cap', rank: 0.9 },
  { id: 't:a', type: 'tutorial', slug: 'a', label: 'A', cluster: 'cap' },
]
const EDGES: ExploreEdge[] = [{ s: 't:a', p: 'teaches', o: 'c:cap' }]
const GALAXIES: GalaxyNode[] = [
  {
    id: 'cl:cap', wireId: 'c:cap', type: 'cluster', slug: 'cap', label: 'CAP',
    memberCount: 10, tutorialCount: 20, rationale: '', topConcepts: [], concepts: [], peers: [],
  },
]

describe('ExploreGraph (60fps reducer filtering, no kill on filter changes, #3497)', () => {
  it('uses reducer refresh instead of renderer.kill() when filters or selection change', async () => {
    killSpy.mockClear()
    refreshSpy.mockClear()

    const wrapper = mount(ExploreGraph, {
      props: {
        mode: '2d',
        galaxies: GALAXIES,
        galaxyEdges: [],
        allNodes: NODES,
        allEdges: EDGES,
        visibleNodeIds: new Set(['c:cap', 't:a']),
        visiblePredicates: new Set(ALL_PREDICATES),
        selectedNodeId: null,
        selectedGalaxyId: null,
        searchMatchIds: new Set<string>(),
        activePath: null,
        colorBy: 'type',
        coverage: COV,
        theme: 'sap_horizon',
        pickTarget: null,
      },
    })

    expect(wrapper.find('[data-graph-id="explore-graph-2d"]').exists()).toBe(true)
    expect(wrapper.find('.explore-hud').exists()).toBe(true)
    expect(wrapper.find('.explore-legend').exists()).toBe(true)

    // Mutate filters + selection + theme -> MUST NOT call renderer.kill()
    await wrapper.setProps({
      visibleNodeIds: new Set(['c:cap']),
      selectedNodeId: 'c:cap',
      theme: 'sap_horizon_dark',
    })

    expect(killSpy).not.toHaveBeenCalled()
    expect(refreshSpy).toHaveBeenCalled()

    wrapper.unmount()
    expect(killSpy).toHaveBeenCalledTimes(1)
  })
})
