// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ExploreTableView from '../components/ExploreTableView.vue'
import type { ExploreEdge, ExploreNode, UserCoverageState } from '../types'

const NODES: ExploreNode[] = [
  { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP', cluster: 'cap', rank: 0.9, aliases: ['@sap/cds'] },
  { id: 't:alpha', type: 'tutorial', slug: 'alpha', label: 'Alpha Tutorial', cluster: 'cap', rank: 0.2 },
]

const EDGES: ExploreEdge[] = [{ s: 't:alpha', p: 'teaches', o: 'c:cap' }]

const COV: UserCoverageState = {
  probed: true,
  authenticated: true,
  loading: false,
  learned: new Set(['cap']),
  partial: new Set(),
}

describe('ExploreTableView (#3497 Phase 4)', () => {
  it('sorts rows, displays coverage badges, and supports keyboard selection & Focus in Graph', async () => {
    const wrapper = mount(ExploreTableView, {
      props: {
        nodes: NODES,
        edges: EDGES,
        selectedNodeId: null,
        searchQuery: '',
        coverage: COV,
        theme: 'sap_horizon',
      },
    })

    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(2)
    // Default sort by authority desc -> CAP first
    expect(rows[0].text()).toContain('CAP')
    expect(rows[0].text()).toContain('✓ Learned')

    // Sort by label asc -> Alpha Tutorial first
    await wrapper.findAll('.explore-table__sort')[0].trigger('click')
    expect(wrapper.findAll('tbody tr')[0].text()).toContain('Alpha Tutorial')

    // Keyboard Enter selects row
    await wrapper.findAll('tbody tr')[0].trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('selectNode')?.[0]).toEqual(['t:alpha'])

    // Focus button emits focusInGraph
    await wrapper.find('tbody tr ui5-button').trigger('click')
    expect(wrapper.emitted('focusInGraph')?.[0]).toEqual(['t:alpha'])
  })
})
