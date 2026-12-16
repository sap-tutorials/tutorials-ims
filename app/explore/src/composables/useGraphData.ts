// app/explore/src/composables/useGraphData.ts
//
// Two-stage progressive hydration for /explore/ (#3497):
//   Stage 1 (~30-60 ms): GET /graph/clusters-data -> Topic Galaxies super-graph
//     (remaps wire IDs `c:<slug>` -> `cl:<slug>` so they never collide with
//      concept node IDs `c:<slug>`).
//   Stage 2 (background prefetch): GET /graph/explore-data -> full 19-type,
//     21-predicate node/edge ABox payload + `features.threeD`.

import { ref, shallowRef } from 'vue'
import type {
  ClustersWirePayload,
  ExploreEdge,
  ExploreFeatures,
  ExploreNode,
  ExplorePayload,
  GalaxyEdge,
  GalaxyNode,
} from '../types'

function toClientClusterId(wireId: string, slug: string): string {
  if (wireId && wireId.startsWith('cl:')) return wireId
  return `cl:${slug}`
}

export function mapClustersWirePayload(raw: ClustersWirePayload | null | undefined): {
  galaxies: GalaxyNode[]
  galaxyEdges: GalaxyEdge[]
} {
  if (!raw || !Array.isArray(raw.nodes)) {
    return { galaxies: [], galaxyEdges: [] }
  }
  const wireToClient = new Map<string, string>()
  const galaxies: GalaxyNode[] = raw.nodes.map((n) => {
    const clientId = toClientClusterId(n.id, n.slug)
    wireToClient.set(n.id, clientId)
    return {
      id: clientId,
      wireId: n.id,
      type: 'cluster',
      slug: n.slug,
      label: n.label || n.slug,
      memberCount: Number(n.size) || 1,
      tutorialCount: Number(n.tutorialCount) || 0,
      rationale: n.rationale || '',
      topConcepts: Array.isArray(n.topConcepts) ? n.topConcepts : [],
      concepts: Array.isArray(n.concepts) ? n.concepts : [],
      peers: Array.isArray(n.peers) ? n.peers : [],
    }
  })

  const galaxyEdges: GalaxyEdge[] = []
  for (const e of raw.edges || []) {
    const s = wireToClient.get(e.s) || (e.s.startsWith('c:') ? `cl:${e.s.slice(2)}` : e.s)
    const o = wireToClient.get(e.o) || (e.o.startsWith('c:') ? `cl:${e.o.slice(2)}` : e.o)
    if (s && o && s !== o) {
      galaxyEdges.push({ s, o, weight: Number(e.weight) || 1 })
    }
  }

  return { galaxies, galaxyEdges }
}

export function useGraphData() {
  // Stage 1: Topic Galaxies
  const galaxies = shallowRef<GalaxyNode[]>([])
  const galaxyEdges = shallowRef<GalaxyEdge[]>([])
  const galaxiesLoading = ref(true)
  const galaxiesLoaded = ref(false)

  // Stage 2: Full node-level graph
  const nodes = shallowRef<ExploreNode[]>([])
  const edges = shallowRef<ExploreEdge[]>([])
  const features = ref<ExploreFeatures>({ threeD: false })
  const generatedAt = ref<string>('')
  const nodesLoading = ref(true)
  const nodesLoaded = ref(false)
  const error = ref<string | null>(null)

  async function loadClusters(): Promise<GalaxyNode[]> {
    galaxiesLoading.value = true
    try {
      const res = await fetch('/graph/clusters-data', {
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        galaxies.value = []
        galaxyEdges.value = []
        return []
      }
      const data = (await res.json()) as ClustersWirePayload
      const mapped = mapClustersWirePayload(data)
      galaxies.value = mapped.galaxies
      galaxyEdges.value = mapped.galaxyEdges
      return mapped.galaxies
    } catch {
      galaxies.value = []
      galaxyEdges.value = []
      return []
    } finally {
      galaxiesLoading.value = false
      galaxiesLoaded.value = true
    }
  }

  async function loadExploreData(): Promise<ExplorePayload | null> {
    nodesLoading.value = true
    error.value = null
    try {
      const res = await fetch('/graph/explore-data', {
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        throw new Error(`Failed to load graph data (${res.status})`)
      }
      const data = (await res.json()) as ExplorePayload
      nodes.value = Array.isArray(data.nodes) ? data.nodes : []
      edges.value = Array.isArray(data.edges) ? data.edges : []
      features.value = { threeD: Boolean(data.features?.threeD) }
      generatedAt.value = data.generatedAt || ''
      return data
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to load graph data'
      return null
    } finally {
      nodesLoading.value = false
      nodesLoaded.value = true
    }
  }

  return {
    galaxies,
    galaxyEdges,
    galaxiesLoading,
    galaxiesLoaded,
    nodes,
    edges,
    features,
    generatedAt,
    nodesLoading,
    nodesLoaded,
    error,
    loadClusters,
    loadExploreData,
  }
}
