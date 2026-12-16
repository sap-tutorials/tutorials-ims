// app/explore/src/composables/useFilters.ts
//
// Manages the 6 Curated Lenses, all 19 entity types, all 21 predicates,
// Topic Galaxy cluster scoping (+ 1-hop cross-cluster bridges), and
// 1-Hop / 2-Hop ego isolation (#3497).

import { computed, reactive } from 'vue'
import type { Ref } from 'vue'
import { ALL_NODE_TYPES, ALL_PREDICATES, LENS_BY_KEY } from '../registry'
import type { ExploreEdge, ExploreNode, FilterState, LensKey, NodeType, Predicate } from '../types'

export function useFilters(
  allNodes: Ref<readonly ExploreNode[]>,
  allEdges: Ref<readonly ExploreEdge[]>,
  initialLens: LensKey = 'topic-galaxies',
) {
  const startLens = LENS_BY_KEY[initialLens] || LENS_BY_KEY['topic-galaxies']

  const state = reactive<FilterState>({
    lens: startLens.key,
    nodeTypes: new Set<NodeType>(startLens.nodeTypes),
    predicates: new Set<Predicate>(startLens.predicates),
    clusterScope: null,
    isolateCenterId: null,
    isolateHops: 0,
  })

  function applyLens(lensKey: LensKey) {
    const def = LENS_BY_KEY[lensKey]
    if (!def) return
    state.lens = def.key
    state.nodeTypes = new Set<NodeType>(def.nodeTypes)
    state.predicates = new Set<Predicate>(def.predicates)
    if (def.key === 'topic-galaxies') {
      state.clusterScope = null
      state.isolateCenterId = null
      state.isolateHops = 0
    }
  }

  function toggleNodeType(type: NodeType): boolean {
    const next = new Set(state.nodeTypes)
    let enabled: boolean
    if (next.has(type)) {
      next.delete(type)
      enabled = false
    } else {
      next.add(type)
      enabled = true
    }
    state.nodeTypes = next
    return enabled
  }

  function soloNodeType(type: NodeType) {
    if (state.nodeTypes.size === 1 && state.nodeTypes.has(type)) {
      // Un-solo -> restore current lens defaults
      const def = LENS_BY_KEY[state.lens]
      state.nodeTypes = new Set<NodeType>(def ? def.nodeTypes : ALL_NODE_TYPES)
    } else {
      state.nodeTypes = new Set<NodeType>([type])
    }
  }

  function togglePredicate(pred: Predicate): boolean {
    const next = new Set(state.predicates)
    let enabled: boolean
    if (next.has(pred)) {
      next.delete(pred)
      enabled = false
    } else {
      next.add(pred)
      enabled = true
    }
    state.predicates = next
    return enabled
  }

  function setNodeTypes(types: readonly NodeType[]) {
    state.nodeTypes = new Set<NodeType>(types)
  }

  function selectAllNodeTypes() {
    state.nodeTypes = new Set<NodeType>(ALL_NODE_TYPES)
  }

  function selectAllPredicates() {
    state.predicates = new Set<Predicate>(ALL_PREDICATES)
  }

  function resetFiltersToLens() {
    const def = LENS_BY_KEY[state.lens]
    if (!def) return
    state.nodeTypes = new Set<NodeType>(def.nodeTypes)
    state.predicates = new Set<Predicate>(def.predicates)
    state.isolateCenterId = null
    state.isolateHops = 0
  }

  function setClusterScope(slug: string | null) {
    state.clusterScope = slug
    if (slug && state.lens === 'topic-galaxies') {
      // Drilled into a galaxy -> show full node lens scoped to this cluster + bridges
      state.lens = 'full'
      state.nodeTypes = new Set<NodeType>(ALL_NODE_TYPES)
      state.predicates = new Set<Predicate>(ALL_PREDICATES)
    }
  }

  function setIsolation(centerId: string | null, hops: 0 | 1 | 2) {
    state.isolateCenterId = hops > 0 ? centerId : null
    state.isolateHops = centerId ? hops : 0
  }

  // Adjacency index built once per raw edge payload change
  const adjacency = computed(() => {
    const map = new Map<string, Set<string>>()
    for (const e of allEdges.value) {
      let sa = map.get(e.s)
      if (!sa) { sa = new Set(); map.set(e.s, sa) }
      sa.add(e.o)
      let oa = map.get(e.o)
      if (!oa) { oa = new Set(); map.set(e.o, oa) }
      oa.add(e.s)
    }
    return map
  })

  // Cluster-scoped visible IDs (members + 1-hop cross-cluster bridges)
  const clusterAllowedIds = computed<Set<string> | null>(() => {
    const slug = state.clusterScope
    if (!slug) return null
    const core = new Set<string>()
    for (const n of allNodes.value) {
      if (n.cluster === slug) core.add(n.id)
    }
    // Include 1-hop bridges so users see how this galaxy connects to neighbors
    const allowed = new Set<string>(core)
    for (const id of core) {
      const nbrs = adjacency.value.get(id)
      if (!nbrs) continue
      for (const nb of nbrs) allowed.add(nb)
    }
    return allowed
  })

  // Ego-isolation allowed IDs (1-hop or 2-hop around isolateCenterId)
  const isolateAllowedIds = computed<Set<string> | null>(() => {
    const center = state.isolateCenterId
    const maxHops = state.isolateHops
    if (!center || maxHops === 0) return null
    const allowed = new Set<string>([center])
    let frontier = new Set<string>([center])
    for (let h = 0; h < maxHops; h++) {
      const next = new Set<string>()
      for (const id of frontier) {
        const nbrs = adjacency.value.get(id)
        if (!nbrs) continue
        for (const nb of nbrs) {
          if (!allowed.has(nb)) {
            allowed.add(nb)
            next.add(nb)
          }
        }
      }
      frontier = next
    }
    return allowed
  })

  const visibleNodeIdSet = computed<Set<string>>(() => {
    const out = new Set<string>()
    const types = state.nodeTypes
    const clSet = clusterAllowedIds.value
    const isoSet = isolateAllowedIds.value
    for (const n of allNodes.value) {
      if (!types.has(n.type)) continue
      if (clSet && !clSet.has(n.id)) continue
      if (isoSet && !isoSet.has(n.id)) continue
      out.add(n.id)
    }
    return out
  })

  const filteredNodes = computed<ExploreNode[]>(() => {
    const ids = visibleNodeIdSet.value
    return allNodes.value.filter((n) => ids.has(n.id))
  })

  const filteredEdges = computed<ExploreEdge[]>(() => {
    const ids = visibleNodeIdSet.value
    const preds = state.predicates
    return allEdges.value.filter(
      (e) => preds.has(e.p as Predicate) && ids.has(e.s) && ids.has(e.o),
    )
  })

  const activeFilterCount = computed(() => state.nodeTypes.size + state.predicates.size)

  return {
    state,
    applyLens,
    toggleNodeType,
    soloNodeType,
    togglePredicate,
    setNodeTypes,
    selectAllNodeTypes,
    selectAllPredicates,
    resetFiltersToLens,
    setClusterScope,
    setIsolation,
    visibleNodeIdSet,
    filteredNodes,
    filteredEdges,
    activeFilterCount,
  }
}
