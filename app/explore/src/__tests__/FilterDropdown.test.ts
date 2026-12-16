// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import FilterDropdown from '../components/FilterDropdown.vue'
import { ALL_NODE_TYPES, ALL_PREDICATES } from '../registry'
import type { ExploreEdge, ExploreNode } from '../types'

const NODES: ExploreNode[] = [
  { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP' },
  { id: 'tes:ad100', type: 'teched-session', slug: 'ad100', label: 'AD100' },
]

const EDGES: ExploreEdge[] = [
  { s: 'tes:ad100', p: 'covers', o: 'c:cap' },
]

describe('FilterDropdown (#3497)', () => {
  it('renders all 19 entity types and all 21 predicates across tabs', async () => {
    const wrapper = mount(FilterDropdown, {
      props: {
        nodeTypes: new Set(ALL_NODE_TYPES),
        predicates: new Set(ALL_PREDICATES),
        allNodes: NODES,
        allEdges: EDGES,
        theme: 'sap_horizon',
      },
    })

    await wrapper.find('.filter-dropdown__trigger').trigger('click')
    const typeCheckboxes = wrapper.findAll('input[type="checkbox"]')
    expect(typeCheckboxes).toHaveLength(19)

    await wrapper.findAll('.filter-dropdown__tab')[1].trigger('click')
    const predCheckboxes = wrapper.findAll('input[type="checkbox"]')
    expect(predCheckboxes).toHaveLength(21)

    await predCheckboxes[0].trigger('change')
    expect(wrapper.emitted('togglePredicate')).toBeTruthy()
  })
})
