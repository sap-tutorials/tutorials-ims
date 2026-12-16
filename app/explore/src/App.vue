<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, reactive, ref, watch } from 'vue'
import ExploreToolbar from './components/ExploreToolbar.vue'
import PathFinderBar from './components/PathFinderBar.vue'
import ClusterBreadcrumb from './components/ClusterBreadcrumb.vue'
import ExploreGraph from './components/ExploreGraph.vue'
import NodeInspector from './components/NodeInspector.vue'
import PathStepperStrip from './components/PathStepperStrip.vue'
import ExploreTableView from './components/ExploreTableView.vue'

import { useGraphData } from './composables/useGraphData'
import { useFilters } from './composables/useFilters'
import { useSelectedNode } from './composables/useSelectedNode'
import { useTheme } from './composables/useTheme'
import { useViewport } from './composables/useViewport'
import { emitExploreEvent } from './composables/useTelemetry'
import { fetchPath } from './api/path'
import { fetchUserCoverage } from './api/coverage'
import { readUrlState, syncUrlState } from './lib/url-state'
import { searchExploreItems, type SearchHit } from './lib/search-index'
import { LENS_BY_KEY } from './registry'
import type { ColorByMode, LensKey, NodeType, PathResult, Predicate, UserCoverageState, ViewMode } from './types'

// Keep 3D force-graph strictly lazy so entry bundle stays well under 150 KB gzip.
const ThreeDGraph = defineAsyncComponent(() => import('./components/ThreeDGraph.vue'))

const { theme } = useTheme()
const { isMobile } = useViewport()

const {
  galaxies,
  galaxyEdges,
  galaxiesLoading,
  galaxiesLoaded,
  nodes,
  edges,
  features,
  nodesLoading,
  nodesLoaded,
  error,
  loadClusters,
  loadExploreData,
} = useGraphData()

const initialUrl = readUrlState(typeof window !== 'undefined' ? window.location.search : '')
const startLens: LensKey =
  initialUrl.lens ||
  (initialUrl.focus || initialUrl.pathFrom || initialUrl.cluster ? 'full' : 'topic-galaxies')

const {
  state: filterState,
  applyLens,
  toggleNodeType,
  soloNodeType,
  togglePredicate,
  selectAllNodeTypes,
  selectAllPredicates,
  resetFiltersToLens,
  setClusterScope,
  setIsolation,
  visibleNodeIdSet,
  filteredNodes,
  filteredEdges,
} = useFilters(nodes, edges, startLens)

const {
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
} = useSelectedNode(nodes, edges, galaxies)

const viewMode = ref<ViewMode>(
  initialUrl.view ||
    (startLens === 'topic-galaxies' ? 'galaxies' : '2d'),
)
const colorBy = ref<ColorByMode>(initialUrl.color || 'type')
const searchQuery = ref('')

// Path Finder state
const pathOpen = ref(Boolean(initialUrl.pathFrom && initialUrl.pathTo))
const pathFromId = ref(initialUrl.pathFrom || '')
const pathToId = ref(initialUrl.pathTo || '')
const pickTarget = ref<'from' | 'to' | null>(null)
const pathLoading = ref(false)
const pathError = ref<string | null>(null)
const activePath = ref<PathResult | null>(null)

// Zero-wall user learning coverage state (#3497 Phase 4)
const coverage = reactive<UserCoverageState>({
  probed: false,
  authenticated: false,
  loading: false,
  learned: new Set<string>(),
  partial: new Set<string>(),
})
const showAnonCoverageHint = ref(false)

// Toast notification
const toastMessage = ref('')
const toastRef = ref<HTMLElement & { open?: boolean; show?: () => void } | null>(null)

function showToast(msg: string) {
  toastMessage.value = msg
  nextTick(() => {
    const el = toastRef.value
    if (!el) return
    if (typeof el.show === 'function') el.show()
    else el.open = true
  })
}

const graphRef = ref<InstanceType<typeof ExploreGraph> | null>(null)

const hasGalaxies = computed(() => galaxies.value.length > 0)

const activeGalaxyScope = computed(() =>
  filterState.clusterScope
    ? galaxies.value.find((g) => g.slug === filterState.clusterScope) ?? null
    : null,
)

const isolateCenterNode = computed(() =>
  filterState.isolateCenterId
    ? nodes.value.find((n) => n.id === filterState.isolateCenterId) ?? null
    : null,
)

const searchMatchIds = computed<Set<string>>(() => {
  const q = searchQuery.value.trim()
  if (!q) return new Set()
  const hits = searchExploreItems(q, nodes.value, galaxies.value, 80)
  return new Set(hits.map((h) => h.id))
})

function resolveFocusTarget(focus: string): string | null {
  if (!focus) return null
  const lower = focus.toLowerCase()
  // Exact typed ID match (e.g. c:cap, t:cap-handlers)
  const byId = nodes.value.find((n) => n.id.toLowerCase() === lower)
  if (byId) return byId.id
  // Legacy bare slug match: prefer tutorial, then concept, then any type
  const tut = nodes.value.find((n) => n.type === 'tutorial' && n.slug.toLowerCase() === lower)
  if (tut) return tut.id
  const concept = nodes.value.find((n) => n.type === 'concept' && n.slug.toLowerCase() === lower)
  if (concept) return concept.id
  const any = nodes.value.find((n) => n.slug.toLowerCase() === lower)
  return any ? any.id : null
}

function ensureNodeVisible(nodeId: string) {
  const n = nodes.value.find((x) => x.id === nodeId)
  if (!n) return
  if (!filterState.nodeTypes.has(n.type)) {
    toggleNodeType(n.type)
  }
  if (filterState.clusterScope && n.cluster && n.cluster !== filterState.clusterScope) {
    setClusterScope(null)
  }
  if (filterState.isolateCenterId && !visibleNodeIdSet.value.has(nodeId)) {
    setIsolation(null, 0)
  }
}

async function handleLensChange(lensKey: LensKey) {
  applyLens(lensKey)
  const def = LENS_BY_KEY[lensKey]
  if (def?.mode === 'galaxies' && hasGalaxies.value) {
    viewMode.value = 'galaxies'
    clearSelection()
  } else if (viewMode.value === 'galaxies') {
    viewMode.value = '2d'
  }
  emitExploreEvent('kg.explore.filter', { filter: lensKey, kind: 'lens', enabled: true })
}

function handleViewModeChange(next: ViewMode) {
  if (next === 'galaxies') {
    if (!hasGalaxies.value) return
    applyLens('topic-galaxies')
    clearSelection()
    viewMode.value = 'galaxies'
    return
  }
  if (filterState.lens === 'topic-galaxies') {
    applyLens('core-learning')
  }
  viewMode.value = next
}

async function handleColorByChange(next: ColorByMode) {
  colorBy.value = next
  showAnonCoverageHint.value = false
  if (next === 'coverage' && !coverage.probed) {
    coverage.loading = true
    const result = await fetchUserCoverage()
    coverage.authenticated = result.authenticated
    coverage.learned = result.learned
    coverage.partial = result.partial
    coverage.probed = true
    coverage.loading = false
  }
  if (next === 'coverage' && coverage.probed && !coverage.authenticated) {
    showAnonCoverageHint.value = true
  }
}

function handleToggleNodeType(t: NodeType) {
  const enabled = toggleNodeType(t)
  emitExploreEvent('kg.explore.filter', { filter: t, kind: 'nodeType', enabled })
}

function handleTogglePredicate(p: Predicate) {
  const enabled = togglePredicate(p)
  emitExploreEvent('kg.explore.filter', { filter: p, kind: 'predicate', enabled })
}

function handleSelectAllTypes() {
  selectAllNodeTypes()
  emitExploreEvent('kg.explore.filter', { kind: 'nodeType-bulk', enabled: true })
}

function handleSelectNode(id: string) {
  if (pickTarget.value === 'from') {
    pathFromId.value = id
    pickTarget.value = pathToId.value ? null : 'to'
    return
  }
  if (pickTarget.value === 'to') {
    pathToId.value = id
    pickTarget.value = null
    if (pathFromId.value && pathFromId.value !== id) {
      void runFindPath(pathFromId.value, id)
    }
    return
  }

  const node = nodes.value.find((n) => n.id === id)
  if (node) {
    emitExploreEvent('kg.explore.node_clicked', { nodeId: node.id, nodeType: node.type })
  }
  void selectNode(id)
}

function handleHopToNode(id: string) {
  if (viewMode.value === 'galaxies') {
    if (filterState.lens === 'topic-galaxies') applyLens('full')
    viewMode.value = '2d'
  }
  ensureNodeVisible(id)
  void selectNode(id)
  nextTick(() => {
    graphRef.value?.focusNode(id)
  })
}

function handleDrillIntoGalaxy(slug: string) {
  setClusterScope(slug)
  clearSelection()
  viewMode.value = '2d'
  nextTick(() => {
    graphRef.value?.resetCamera()
  })
}

function handleSelectSearchHit(hit: SearchHit) {
  if (hit.kind === 'galaxy') {
    if (viewMode.value === 'galaxies') {
      selectGalaxy(hit.id)
      nextTick(() => graphRef.value?.focusNode(hit.id))
    } else {
      handleDrillIntoGalaxy(hit.slug)
    }
    return
  }
  handleHopToNode(hit.id)
}

async function runFindPath(from: string, to: string) {
  pathError.value = null
  pathLoading.value = true
  try {
    const result = await fetchPath(from, to)
    if (!result) {
      activePath.value = null
      pathError.value = 'No connected path found between those two nodes.'
      return
    }
    activePath.value = result
    if (viewMode.value === 'galaxies') {
      applyLens('full')
      viewMode.value = '2d'
    }
    // Ensure every vertex on the path is visible
    for (const v of result.vertices) {
      ensureNodeVisible(v.id)
    }
    emitExploreEvent('kg.explore.path_drawn', {
      from,
      to,
      stepCount: result.vertices.length || result.steps.length,
    })
    nextTick(() => {
      graphRef.value?.zoomToNodes(result.vertices.map((v) => v.id))
    })
  } catch (err) {
    pathError.value = err instanceof Error ? err.message : 'Path lookup failed.'
  } finally {
    pathLoading.value = false
  }
}

function handleClearPath() {
  activePath.value = null
  pathError.value = null
  pathFromId.value = ''
  pathToId.value = ''
  pickTarget.value = null
}

function handleStartPathFrom(id: string) {
  pathOpen.value = true
  pathFromId.value = id
  pickTarget.value = pathToId.value ? null : 'to'
}

function handleEndPathAt(id: string) {
  pathOpen.value = true
  pathToId.value = id
  pickTarget.value = null
  if (pathFromId.value && pathFromId.value !== id) {
    void runFindPath(pathFromId.value, id)
  }
}

async function handleCopyShareLink() {
  const url = typeof window !== 'undefined' ? window.location.href : ''
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(url)
      showToast('Shareable graph link copied to clipboard')
      return
    }
  } catch { /* fall through */ }
  showToast('Link ready in address bar')
}

function handleExportedPng(ok: boolean) {
  showToast(ok ? 'PNG snapshot downloaded' : 'Unable to export canvas snapshot')
}

// Keep URL query parameters synchronized with workspace state
watch(
  () => [
    filterState.lens,
    filterState.clusterScope,
    selectedNodeId.value,
    activePath.value,
    viewMode.value,
    colorBy.value,
  ],
  () => {
    syncUrlState({
      lens: filterState.lens,
      cluster: filterState.clusterScope,
      focus: selectedNodeId.value,
      pathFrom: activePath.value ? pathFromId.value : null,
      pathTo: activePath.value ? pathToId.value : null,
      view: viewMode.value,
      color: colorBy.value,
    })
  },
)

// Pending focus/path from initial URL, resolved as soon as Stage 2 nodes arrive
let pendingInitialFocus = initialUrl.focus
let pendingInitialPath =
  initialUrl.pathFrom && initialUrl.pathTo
    ? { from: initialUrl.pathFrom, to: initialUrl.pathTo }
    : null

function applyPendingDeepLinks() {
  if (pendingInitialFocus) {
    const targetId = resolveFocusTarget(pendingInitialFocus)
    pendingInitialFocus = null
    if (targetId) {
      handleHopToNode(targetId)
    }
  }
  if (pendingInitialPath) {
    const { from, to } = pendingInitialPath
    pendingInitialPath = null
    void runFindPath(from, to)
  }
}

onMounted(async () => {
  // Stage 1: fast Topic Galaxies super-graph (~30-60ms)
  const stage1Promise = loadClusters()
  // Stage 2: background prefetch of full 19-type, 21-predicate node graph
  const stage2Promise = loadExploreData()

  const loadedGalaxies = await stage1Promise
  // Fail-open: if environment has 0 active TopicClusters, switch seamlessly to Core Learning
  if (loadedGalaxies.length === 0 && viewMode.value === 'galaxies') {
    applyLens('core-learning')
    viewMode.value = '2d'
  }
  if (initialUrl.cluster) {
    setClusterScope(initialUrl.cluster)
    if (viewMode.value === 'galaxies') viewMode.value = '2d'
  }

  const payload = await stage2Promise
  if (payload) {
    emitExploreEvent('kg.explore.viewed', {
      nodeCount: payload.nodes.length,
      edgeCount: payload.edges.length,
    })
    applyPendingDeepLinks()
  }

  if (colorBy.value === 'coverage') {
    void handleColorByChange('coverage')
  }
})
</script>

<template>
  <main
    class="explore"
    :class="{ 'explore--dark': theme === 'sap_horizon_dark' }"
    :data-app-id="isMobile ? 'explore-app-mobile' : 'explore-app-desktop'"
  >
    <ExploreToolbar
      :lens="filterState.lens"
      :view-mode="viewMode"
      :color-by="colorBy"
      :three-d-enabled="Boolean(features.threeD)"
      :is-mobile="isMobile"
      :has-galaxies="hasGalaxies"
      :path-open="pathOpen"
      :node-types="filterState.nodeTypes"
      :predicates="filterState.predicates"
      :all-nodes="nodes"
      :all-edges="edges"
      :galaxies="galaxies"
      :theme="theme"
      @update:lens="handleLensChange"
      @update:view-mode="handleViewModeChange"
      @update:color-by="handleColorByChange"
      @update:search-query="searchQuery = $event"
      @toggle-path="pathOpen = !pathOpen"
      @select-search-hit="handleSelectSearchHit"
      @toggle-node-type="handleToggleNodeType"
      @toggle-predicate="handleTogglePredicate"
      @select-all-types="handleSelectAllTypes"
      @select-all-predicates="selectAllPredicates"
      @reset-to-lens="resetFiltersToLens"
    />

    <PathFinderBar
      v-if="pathOpen"
      :all-nodes="nodes"
      :from-id="pathFromId"
      :to-id="pathToId"
      :pick-target="pickTarget"
      :loading="pathLoading"
      :error-msg="pathError"
      @update:from-id="pathFromId = $event"
      @update:to-id="pathToId = $event"
      @update:pick-target="pickTarget = $event"
      @find-path="runFindPath"
      @clear-path="handleClearPath"
      @close="pathOpen = false; pickTarget = null"
    />

    <ui5-message-strip
      v-if="showAnonCoverageHint"
      class="explore__banner"
      design="Information"
      @close="showAnonCoverageHint = false"
    >
      Sign in via the SAP Developers shell bar to overlay your learned and in-progress concepts on the graph.
    </ui5-message-strip>

    <ui5-message-strip
      v-if="error && viewMode !== 'galaxies'"
      class="explore__banner"
      design="Negative"
      hide-close-button
    >
      {{ error }}
    </ui5-message-strip>

    <ClusterBreadcrumb
      v-if="viewMode !== 'galaxies'"
      :galaxy="activeGalaxyScope"
      :isolate-center="isolateCenterNode"
      :isolate-hops="filterState.isolateHops"
      :visible-node-count="filteredNodes.length"
      :visible-edge-count="filteredEdges.length"
      @return-to-galaxies="handleViewModeChange('galaxies')"
      @clear-cluster="setClusterScope(null)"
      @clear-isolation="setIsolation(null, 0)"
    />

    <div class="explore__body">
      <div class="explore__canvas">
        <!-- Stage 1 / Stage 2 loading skeleton -->
        <div
          v-if="(viewMode === 'galaxies' && galaxiesLoading && !galaxiesLoaded) || (viewMode !== 'galaxies' && nodesLoading && !nodesLoaded)"
          class="explore__loading"
          role="status"
          aria-live="polite"
        >
          <div class="explore__spinner" />
          <p>{{ viewMode === 'galaxies' ? 'Loading Topic Galaxies…' : 'Loading Knowledge Graph…' }}</p>
        </div>

        <!-- Empty state -->
        <div
          v-else-if="viewMode !== 'galaxies' && nodesLoaded && filteredNodes.length === 0"
          class="explore__empty"
        >
          <ui5-illustrated-message
            name="NoSearchResults"
            title-text="No entities match your current lens and filters"
            subtitle-text="Try resetting filters or switching to Full Graph."
          >
            <ui5-button design="Emphasized" @click="handleLensChange('full')">
              Show Full Graph
            </ui5-button>
          </ui5-illustrated-message>
        </div>

        <!-- Accessible Fiori Table View -->
        <ExploreTableView
          v-else-if="viewMode === 'table'"
          :nodes="filteredNodes"
          :edges="filteredEdges"
          :selected-node-id="selectedNodeId"
          :search-query="searchQuery"
          :coverage="coverage"
          :theme="theme"
          @select-node="handleSelectNode"
          @focus-in-graph="handleHopToNode"
        />

        <!-- Lazy 3D Force Graph View -->
        <ThreeDGraph
          v-else-if="viewMode === '3d'"
          :nodes="filteredNodes"
          :edges="filteredEdges"
          :selected-node-id="selectedNodeId"
          :active-path="activePath"
          :color-by="colorBy"
          :coverage="coverage"
          :theme="theme"
          @select-node="handleSelectNode"
        />

        <!-- 60fps Sigma v3 WebGL Canvas (Galaxies + 2D) -->
        <ExploreGraph
          v-else
          ref="graphRef"
          :mode="viewMode === 'galaxies' ? 'galaxies' : '2d'"
          :galaxies="galaxies"
          :galaxy-edges="galaxyEdges"
          :all-nodes="nodes"
          :all-edges="edges"
          :visible-node-ids="visibleNodeIdSet"
          :visible-predicates="filterState.predicates"
          :selected-node-id="selectedNodeId"
          :selected-galaxy-id="selectedGalaxyId"
          :search-match-ids="searchMatchIds"
          :active-path="activePath"
          :color-by="colorBy"
          :coverage="coverage"
          :theme="theme"
          :pick-target="pickTarget"
          @select-node="handleSelectNode"
          @select-galaxy="selectGalaxy"
          @drill-into-galaxy="handleDrillIntoGalaxy"
          @clear-selection="clearSelection"
          @solo-node-type="soloNodeType"
          @copy-share-link="handleCopyShareLink"
          @graph-ready="applyPendingDeepLinks"
          @exported-png="handleExportedPng"
        />
      </div>

      <!-- Desktop Right Drawer / Mobile Bottom-Sheet Inspector -->
      <div v-if="selectedNode || selectedGalaxy" class="explore__side">
        <NodeInspector
          :selected-node="selectedNode"
          :selected-galaxy="selectedGalaxy"
          :detail="detail"
          :detail-loading="detailLoading"
          :neighbor-groups="neighborGroups"
          :total-connections="totalConnections"
          :history-nodes="historyNodes"
          :coverage="coverage"
          :theme="theme"
          :is-mobile="isMobile"
          :isolate-hops="filterState.isolateHops"
          :isolate-center-id="filterState.isolateCenterId"
          @close="clearSelection"
          @hop-to-node="handleHopToNode"
          @hop-to-galaxy="selectGalaxy"
          @drill-into-galaxy="handleDrillIntoGalaxy"
          @scope-cluster="handleDrillIntoGalaxy"
          @start-path-from="handleStartPathFrom"
          @end-path-at="handleEndPathAt"
          @isolate="setIsolation"
        />
      </div>
    </div>

    <PathStepperStrip
      v-if="activePath && activePath.vertices.length > 0"
      :path="activePath"
      :theme="theme"
      @focus-vertex="handleHopToNode"
      @zoom-to-path="graphRef?.zoomToNodes(activePath.vertices.map((v) => v.id))"
      @copy-path-link="handleCopyShareLink"
      @clear-path="handleClearPath"
    />

    <ui5-toast ref="toastRef" placement="BottomCenter">{{ toastMessage }}</ui5-toast>
  </main>
</template>
