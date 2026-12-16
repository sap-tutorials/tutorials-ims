// app/explore/src/composables/useSelectedNode.ts
//
// Tracks the active Inspector selection (either an ExploreNode or a GalaxyNode),
// maintains a clickable traversal breadcrumb history for hop-by-hop exploration,
// and loads rich on-demand metadata from GET /graph/node-detail (#3497 Phase 3).

import { computed, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'
import { fetchNodeDetail } from '../api/node-detail'
import type { ExploreEdge, ExploreNode, GalaxyNode, NodeDetailResponse } from '../types'

export interface NeighborEntry {
  node: ExploreNode
  predicate: string
  direction: 'out' | 'in'
}

export interface NeighborGroup {
  predicate: string
  direction: 'out' | 'in'
  items: ExploreNode[]
}

export function useSelectedNode(
  allNodes: Ref<readonly ExploreNode[]>,
  allEdges: Ref<readonly ExploreEdge[]>,
  galaxies: Ref<readonly GalaxyNode[]>,
) {
  const selectedNodeId = ref<string | null>(null)
  const selectedGalaxyId = ref<string | null>(null)
  const history = ref<string[]>([]) // node IDs visited in order

  const detail = shallowRef<NodeDetailResponse | null>(null)
  const detailLoading = ref(false)
  let activeFetchToken = 0

  const nodeById = computed(() => {
    const map = new Map<string, ExploreNode>()
    for (const n of allNodes.value) map.set(n.id, n)
    return map
  })

  const selectedNode = computed<ExploreNode | null>(() => {
    if (!selectedNodeId.value) return null
    return nodeById.value.get(selectedNodeId.value) ?? null
  })

  const selectedGalaxy = computed<GalaxyNode | null>(() => {
    if (!selectedGalaxyId.value) return null
    return galaxies.value.find((g) => g.id === selectedGalaxyId.value) ?? null
  })

  const neighborGroups = computed<NeighborGroup[]>(() => {
    const id = selectedNodeId.value
    if (!id) return []
    const byKey = new Map<string, NeighborGroup>()
    const seen = new Set<string>()

    for (const e of allEdges.value) {
      if (e.s !== id && e.o !== id) continue
      const direction: 'out' | 'in' = e.s === id ? 'out' : 'in'
      const otherId = direction === 'out' ? e.o : e.s
      const other = nodeById.value.get(otherId)
      if (!other) continue
      const dedupeKey = `${direction}|${e.p}|${otherId}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      const groupKey = `${direction}|${e.p}`
      let group = byKey.get(groupKey)
      if (!group) {
        group = { predicate: String(e.p), direction, items: [] }
        byKey.set(groupKey, group)
      }
      group.items.push(other)
    }

    const groups = [...byKey.values()]
    for (const g of groups) {
      g.items.sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0) || a.label.localeCompare(b.label))
    }
    groups.sort((a, b) => b.items.length - a.items.length || a.predicate.localeCompare(b.predicate))
    return groups
  })

  const totalConnections = computed(() =>
    neighborGroups.value.reduce((acc, g) => acc + g.items.length, 0),
  )

  const historyNodes = computed<ExploreNode[]>(() =>
    history.value
      .map((id) => nodeById.value.get(id))
      .filter((n): n is ExploreNode => Boolean(n)),
  )

  async function selectNode(id: string | null, opts: { pushHistory?: boolean } = {}) {
    selectedGalaxyId.value = null
    selectedNodeId.value = id
    detail.value = null

    if (!id) {
      detailLoading.value = false
      return
    }

    if (opts.pushHistory !== false) {
      const idx = history.value.indexOf(id)
      if (idx === -1) {
        history.value = [...history.value.slice(-7), id]
      } else {
        history.value = [...history.value.slice(0, idx + 1)]
      }
    }

    const token = ++activeFetchToken
    detailLoading.value = true
    const fetched = await fetchNodeDetail(id)
    if (token === activeFetchToken && selectedNodeId.value === id) {
      detail.value = fetched
      detailLoading.value = false
    }
  }

  function selectGalaxy(galaxyId: string | null) {
    selectedNodeId.value = null
    detail.value = null
    detailLoading.value = false
    selectedGalaxyId.value = galaxyId
  }

  function clearSelection() {
    selectedNodeId.value = null
    selectedGalaxyId.value = null
    detail.value = null
    detailLoading.value = false
  }

  return {
    selectedNodeId,
    selectedGalaxyId,
    selectedNode,
    selectedGalaxy,
    detail,
    detailLoading,
    neighborGroups,
    totalConnections,
    historyNodes,
    selectNode,
    selectGalaxy,
    clearSelection,
  }
}
