// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ExploreToolbar from '../components/ExploreToolbar.vue'
import { ALL_NODE_TYPES, ALL_PREDICATES } from '../registry'
import type { ExploreNode, GalaxyNode } from '../types'

const NODES: ExploreNode[] = [
  {
    id: 'c:cap',
    type: 'concept',
    slug: 'cap',
    label: 'SAP Cloud Application Programming Model',
    aliases: ['CAP', '@sap/cds'],
  },
]

const GALAXIES: GalaxyNode[] = [
  {
    id: 'cl:cap', wireId: 'c:cap', type: 'cluster', slug: 'cap', label: 'CAP Galaxy',
    memberCount: 15, tutorialCount: 40, rationale: '', topConcepts: [], concepts: [], peers: [],
  },
]

describe('ExploreToolbar (#3497)', () => {
  it('renders 6 curated lenses, Omnibox alias search results, and Ontology Studio deep-link', async () => {
    const wrapper = mount(ExploreToolbar, {
      props: {
        lens: 'naming-portfolio',
        viewMode: '2d',
        colorBy: 'type',
        threeDEnabled: true,
        isMobile: false,
        hasGalaxies: true,
        pathOpen: false,
        nodeTypes: new Set(ALL_NODE_TYPES),
        predicates: new Set(ALL_PREDICATES),
        allNodes: NODES,
        allEdges: [],
        galaxies: GALAXIES,
        theme: 'sap_horizon',
      },
    })

    // Lens select has all 6 curated lenses
    const lensOptions = wrapper.findAll('select[aria-label="Curated Graph Lens"] option')
    expect(lensOptions).toHaveLength(6)

    // Ontology Studio link aligns with active lens
    const ontLink = wrapper.find('.explore-header__ontology-link')
    expect(ontLink.attributes('href')).toBe('/ontology/?lens=naming-portfolio')

    // Prompt Optimizer Workbench link is present
    const poLink = wrapper.find('.explore-header__prompt-optimizer-link')
    expect(poLink.attributes('href')).toBe('/prompt-optimizer/')

    // Omnibox finds Naming Center alias and emits selectSearchHit
    const input = wrapper.find('.explore-omnibox__input')
    Object.defineProperty(input.element, 'value', { value: '@sap/cds', writable: true })
    await input.trigger('input')
    const rows = wrapper.findAll('.explore-omnibox__row')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0].text()).toContain('Alias: @sap/cds')

    await rows[0].trigger('mousedown')
    expect(wrapper.emitted('selectSearchHit')?.[0]?.[0]).toMatchObject({ id: 'c:cap', kind: 'node' })
  })
})
