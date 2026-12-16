// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import NodeInspector from '../components/NodeInspector.vue'
import type { ExploreNode, GalaxyNode, NodeDetailResponse, UserCoverageState } from '../types'

const COV: UserCoverageState = {
  probed: true,
  authenticated: true,
  loading: false,
  learned: new Set(['cap']),
  partial: new Set(),
}

const GALAXY: GalaxyNode = {
  id: 'cl:cap',
  wireId: 'c:cap',
  type: 'cluster',
  slug: 'cap',
  label: 'CAP & CDS',
  memberCount: 24,
  tutorialCount: 70,
  rationale: 'Full-stack enterprise service development on SAP BTP.',
  topConcepts: [{ slug: 'cap', name: 'CAP' }],
  concepts: [{ slug: 'cap', name: 'CAP' }, { slug: 'cds', name: 'CDS Views' }],
  peers: [{ slug: 'hana', label: 'HANA Cloud', weight: 6 }],
}

const NODE: ExploreNode = {
  id: 'c:cap',
  type: 'concept',
  slug: 'cap',
  label: 'SAP Cloud Application Programming Model',
  cluster: 'cap',
  rank: 0.96,
  aliases: ['CAP', '@sap/cds'],
}

const NEIGHBOR: ExploreNode = {
  id: 't:cap-setup',
  type: 'tutorial',
  slug: 'cap-setup',
  label: 'Set Up CAP Development',
}

const DETAIL: NodeDetailResponse = {
  id: 'c:cap',
  type: 'concept',
  typeLabel: 'Concept',
  slug: 'cap',
  label: 'SAP Cloud Application Programming Model',
  summary: 'Enterprise framework for cloud services.',
  url: '/concepts/cap/',
  isExternalUrl: false,
  aliases: ['CAP', '@sap/cds'],
  cluster: { slug: 'cap', label: 'CAP & CDS' },
  naming: {
    canonicalName: 'SAP Cloud Application Programming Model',
    approvedAbbreviation: 'CAP',
    nameType: 'Framework',
    productCategory: 'SAP BTP',
    formerlyKnownAs: ['Cloud Application Programming'],
  },
  meta: {},
  ontology: {
    classIri: 'kg:Concept',
    lens: 'core-learning',
    studioUrl: '/ontology/?lens=core-learning&focus=kg%3AConcept',
    sparqlUrl: '/ontology/?lens=core-learning&sparql=SELECT',
  },
}

describe('NodeInspector (#3497)', () => {
  it('renders Galaxy Inspector with Zoom into Galaxy and clickable learning spine', async () => {
    const wrapper = mount(NodeInspector, {
      props: {
        selectedNode: null,
        selectedGalaxy: GALAXY,
        detail: null,
        detailLoading: false,
        neighborGroups: [],
        totalConnections: 0,
        historyNodes: [],
        coverage: COV,
        theme: 'sap_horizon',
        isMobile: false,
        isolateHops: 0,
        isolateCenterId: null,
      },
    })

    expect(wrapper.text()).toContain('CAP & CDS')
    expect(wrapper.text()).toContain('24 concepts · 70 tutorials')
    expect(wrapper.find('a[href="/topics/cap/"]').exists()).toBe(true)

    const zoomBtn = wrapper.findAll('ui5-button').find((b) => b.text().includes('Zoom into Galaxy'))
    expect(zoomBtn).toBeTruthy()
    await zoomBtn!.trigger('click')
    expect(wrapper.emitted('drillIntoGalaxy')?.[0]).toEqual(['cap'])

    // Learning spine concepts render as styled clickable Horizon list buttons (not unregistered ui5-li-standard)
    const spineBtn = wrapper.find('.node-inspector__neighbor-btn')
    expect(spineBtn.exists()).toBe(true)
    expect(spineBtn.text()).toContain('CAP')
    await spineBtn.trigger('click')
    expect(wrapper.emitted('hopToNode')?.[0]).toEqual(['c:cap'])
  })

  it('renders Node Inspector with Naming Center card, clickable neighbors, outbound URL, and mobile sheet handle', async () => {
    const wrapper = mount(NodeInspector, {
      props: {
        selectedNode: NODE,
        selectedGalaxy: null,
        detail: DETAIL,
        detailLoading: false,
        neighborGroups: [{ predicate: 'teaches', direction: 'in', items: [NEIGHBOR] }],
        totalConnections: 1,
        historyNodes: [NEIGHBOR, NODE],
        coverage: COV,
        theme: 'sap_horizon',
        isMobile: true,
        isolateHops: 0,
        isolateCenterId: null,
      },
    })

    expect(wrapper.find('.node-inspector__sheet-handle').exists()).toBe(true)
    expect(wrapper.text()).toContain('SAP Naming Center')
    expect(wrapper.text()).toContain('✓ Learned')
    expect(wrapper.find('a.node-inspector__primary-link').attributes('href')).toBe('/concepts/cap/')

    // Clickable neighbor item hops to neighbor node
    const nbBtn = wrapper.find('.node-inspector__neighbor-btn')
    expect(nbBtn.text()).toContain('Set Up CAP Development')
    await nbBtn.trigger('click')
    expect(wrapper.emitted('hopToNode')?.[0]).toEqual(['t:cap-setup'])
  })
})
