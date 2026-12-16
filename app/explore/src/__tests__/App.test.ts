// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('sigma', () => ({
  default: vi.fn(function MockSigma() {
    return {
      kill: vi.fn(),
      refresh: vi.fn(),
      setSetting: vi.fn(),
      on: vi.fn(),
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

import App from '../App.vue'

function mockFetchRoutes(routes: Record<string, { status?: number; body: unknown }>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    for (const [prefix, cfg] of Object.entries(routes)) {
      if (url.startsWith(prefix)) {
        const status = cfg.status ?? 200
        return {
          ok: status >= 200 && status < 300,
          status,
          json: async () => cfg.body,
        } as Response
      }
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not found' }) } as Response
  })
}

describe('App.vue (#3497)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/explore/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('starts in Topic Galaxies mode when /graph/clusters-data has active clusters', async () => {
    mockFetchRoutes({
      '/graph/clusters-data': {
        body: {
          nodes: [{ id: 'c:cap', type: 'cluster', slug: 'cap', label: 'CAP Galaxy', size: 12, tutorialCount: 30 }],
          edges: [],
          generatedAt: '2026-12-16T00:00:00Z',
        },
      },
      '/graph/explore-data': {
        body: {
          nodes: [{ id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP', cluster: 'cap' }],
          edges: [],
          generatedAt: '2026-12-16T00:00:00Z',
          features: { threeD: true },
        },
      },
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.find('[data-graph-id="explore-graph-galaxies"]').exists()).toBe(true)
    // 3D button is visible when features.threeD is true on desktop
    expect(wrapper.findAll('.explore__viewbtn').some((b) => b.text().trim() === '3D')).toBe(true)
  })

  it('fails open automatically to Core Learning 2D when 0 active TopicClusters exist', async () => {
    mockFetchRoutes({
      '/graph/clusters-data': {
        body: { nodes: [], edges: [], generatedAt: '2026-12-16T00:00:00Z' },
      },
      '/graph/explore-data': {
        body: {
          nodes: [
            { id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP' },
            { id: 't:cap-1', type: 'tutorial', slug: 'cap-1', label: 'CAP 1' },
          ],
          edges: [{ s: 't:cap-1', p: 'teaches', o: 'c:cap' }],
          generatedAt: '2026-12-16T00:00:00Z',
          features: { threeD: false },
        },
      },
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.find('[data-graph-id="explore-graph-2d"]').exists()).toBe(true)
  })

  it('auto-zooms to node-level graph and opens Inspector on ?focus=c:cap', async () => {
    window.history.replaceState(null, '', '/explore/?focus=c:cap')
    mockFetchRoutes({
      '/graph/clusters-data': {
        body: {
          nodes: [{ id: 'c:cap', type: 'cluster', slug: 'cap', label: 'CAP Galaxy', size: 12 }],
          edges: [],
          generatedAt: '2026-12-16T00:00:00Z',
        },
      },
      '/graph/explore-data': {
        body: {
          nodes: [{ id: 'c:cap', type: 'concept', slug: 'cap', label: 'SAP CAP', cluster: 'cap' }],
          edges: [],
          generatedAt: '2026-12-16T00:00:00Z',
          features: { threeD: false },
        },
      },
      '/graph/node-detail': {
        body: {
          id: 'c:cap',
          type: 'concept',
          typeLabel: 'Concept',
          slug: 'cap',
          label: 'SAP CAP',
          summary: 'CAP summary',
          url: '/concepts/cap/',
          isExternalUrl: false,
          aliases: ['CAP'],
          cluster: { slug: 'cap', label: 'CAP Galaxy' },
          naming: null,
          meta: {},
          ontology: { classIri: 'kg:Concept', lens: 'core-learning', studioUrl: '/ontology/', sparqlUrl: '/ontology/' },
        },
      },
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.find('[data-graph-id="explore-graph-2d"]').exists()).toBe(true)
    expect(wrapper.find('[data-panel-id="explore-inspector"]').exists()).toBe(true)
    expect(wrapper.find('[data-panel-id="explore-inspector"]').text()).toContain('SAP CAP')
  })

  it('probes /auth/user without redirect when switching Color-By to My Learning Coverage', async () => {
    const fetchSpy = mockFetchRoutes({
      '/graph/clusters-data': { body: { nodes: [], edges: [], generatedAt: '2026-12-16T00:00:00Z' } },
      '/graph/explore-data': {
        body: {
          nodes: [{ id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP' }],
          edges: [],
          generatedAt: '2026-12-16T00:00:00Z',
          features: { threeD: false },
        },
      },
      '/auth/user': { status: 401, body: { authenticated: false } },
    })

    const wrapper = mount(App)
    await flushPromises()

    const colorSelect = wrapper.find('select[aria-label="Color nodes by"]')
    await colorSelect.setValue('coverage')
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledWith('/auth/user', expect.objectContaining({ credentials: 'include' }))
    expect(wrapper.text()).toContain('Sign in via the SAP Developers shell bar')
  })
})
