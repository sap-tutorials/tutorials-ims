<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { MultiDirectedGraph } from 'graphology'
import Sigma from 'sigma'
import { ENTITY_META } from '../registry'
import {
  colorForCluster,
  colorForNodeType,
  edgeColorForPredicate,
  highlightPathColor,
  isDarkTheme,
  mutedEdgeColor,
  mutedNodeColor,
  resolveNodeColor,
} from '../node-colors'
import { computeClusterSeededPositions, computeGalaxyPositions } from '../lib/deterministic-layout'
import type {
  ColorByMode,
  ExploreEdge,
  ExploreNode,
  GalaxyEdge,
  GalaxyNode,
  HorizonTheme,
  NodeType,
  PathResult,
  Predicate,
  UserCoverageState,
} from '../types'

const props = defineProps<{
  mode: 'galaxies' | '2d'
  galaxies: readonly GalaxyNode[]
  galaxyEdges: readonly GalaxyEdge[]
  allNodes: readonly ExploreNode[]
  allEdges: readonly ExploreEdge[]
  visibleNodeIds: Set<string>
  visiblePredicates: Set<Predicate>
  selectedNodeId: string | null
  selectedGalaxyId: string | null
  searchMatchIds: Set<string>
  activePath: PathResult | null
  colorBy: ColorByMode
  coverage: UserCoverageState
  theme: HorizonTheme
  pickTarget: 'from' | 'to' | null
}>()

const emit = defineEmits<{
  selectNode: [id: string]
  selectGalaxy: [id: string]
  drillIntoGalaxy: [slug: string]
  clearSelection: []
  soloNodeType: [type: NodeType]
  copyShareLink: []
  graphReady: []
  exportedPng: [ok: boolean]
}>()

const containerRef = ref<HTMLElement | null>(null)
const hoveredId = ref<string | null>(null)
const hoverPos = ref<{ x: number; y: number }>({ x: 0, y: 0 })
const layoutRunning = ref(false)
const legendCollapsed = ref(false)

let graph: MultiDirectedGraph | null = null
let renderer: Sigma | null = null
let worker: Worker | null = null
let workerRunId = 0

const nodeById = computed(() => new Map(props.allNodes.map((n) => [n.id, n])))
const galaxyById = computed(() => new Map(props.galaxies.map((g) => [g.id, g])))

const pathVertexSet = computed(() => {
  const s = new Set<string>()
  if (props.activePath) {
    for (const v of props.activePath.vertices) s.add(v.id)
  }
  return s
})

const pathEdgeSet = computed(() => {
  const s = new Set<string>()
  if (props.activePath) {
    for (const e of props.activePath.edges || []) {
      s.add(`${e.s}|${e.o}`)
      s.add(`${e.o}|${e.s}`)
    }
    const verts = props.activePath.vertices
    for (let i = 0; i < verts.length - 1; i++) {
      s.add(`${verts[i].id}|${verts[i + 1].id}`)
      s.add(`${verts[i + 1].id}|${verts[i].id}`)
    }
  }
  return s
})

const hoveredNeighbors = computed<Set<string>>(() => {
  const h = hoveredId.value
  const out = new Set<string>()
  if (!h || !graph || !graph.hasNode(h)) return out
  out.add(h)
  graph.forEachNeighbor(h, (nb) => out.add(nb))
  return out
})

const hoveredNode = computed<ExploreNode | null>(() =>
  hoveredId.value && props.mode === '2d' ? nodeById.value.get(hoveredId.value) ?? null : null,
)

const hoveredGalaxy = computed<GalaxyNode | null>(() =>
  hoveredId.value && props.mode === 'galaxies' ? galaxyById.value.get(hoveredId.value) ?? null : null,
)

const legendEntries = computed(() => {
  if (props.mode === 'galaxies') {
    return props.galaxies.slice(0, 8).map((g) => ({
      key: g.slug,
      label: g.label,
      color: colorForCluster(g.slug, props.theme),
      count: g.memberCount,
      clickableType: null as NodeType | null,
    }))
  }

  if (props.colorBy === 'coverage') {
    const dark = isDarkTheme(props.theme)
    return [
      { key: 'learned', label: 'Learned Concepts', color: dark ? '#5DC122' : '#188918', count: props.coverage.learned.size, clickableType: null },
      { key: 'partial', label: 'In Progress', color: dark ? '#FFB464' : '#E76500', count: props.coverage.partial.size, clickableType: null },
      { key: 'unexplored', label: 'Unexplored', color: dark ? '#4A5F75' : '#B8C7D6', count: null, clickableType: null },
    ]
  }

  if (props.colorBy === 'rank') {
    const dark = isDarkTheme(props.theme)
    return [
      { key: 'r-high', label: 'Top Authority (75%+)', color: dark ? '#FF9A3C' : '#C35500', count: null, clickableType: null },
      { key: 'r-mid', label: 'High Authority (45%+)', color: dark ? '#4DB1FF' : '#0070F2', count: null, clickableType: null },
      { key: 'r-low', label: 'Emerging (20%+)', color: dark ? '#9B7BFF' : '#5D36FF', count: null, clickableType: null },
    ]
  }

  const counts = new Map<NodeType, number>()
  for (const n of props.allNodes) {
    if (!props.visibleNodeIds.has(n.id)) continue
    counts.set(n.type, (counts.get(n.type) || 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([type, count]) => ({
      key: type,
      label: ENTITY_META[type]?.plural || type,
      color: colorForNodeType(type, props.theme),
      count,
      clickableType: type,
    }))
})

function terminateWorker() {
  if (worker) {
    worker.terminate()
    worker = null
  }
  layoutRunning.value = false
}

function runWorkerLayout(
  g: MultiDirectedGraph,
  iterations: number,
) {
  terminateWorker()
  if (typeof Worker === 'undefined' || g.order < 3) return

  const runId = ++workerRunId
  const workerNodes: Array<{ id: string; x: number; y: number }> = []
  g.forEachNode((id, attrs) => {
    workerNodes.push({ id, x: Number(attrs.x) || 0, y: Number(attrs.y) || 0 })
  })
  const workerEdges: Array<{ s: string; o: string; weight?: number }> = []
  g.forEachEdge((_edge, attrs, source, target) => {
    workerEdges.push({ s: source, o: target, weight: Number(attrs.weight) || 1 })
  })

  try {
    worker = new Worker(new URL('../workers/force-layout.worker.ts', import.meta.url), {
      type: 'module',
    })
    layoutRunning.value = true
    worker.onmessage = (ev: MessageEvent<{ runId: number; positions: Array<{ id: string; x: number; y: number }>; done?: boolean }>) => {
      const payload = ev.data
      if (!payload || payload.runId !== runId || !graph || !renderer) return
      for (const p of payload.positions || []) {
        if (graph.hasNode(p.id)) {
          graph.setNodeAttribute(p.id, 'x', p.x)
          graph.setNodeAttribute(p.id, 'y', p.y)
        }
      }
      renderer.refresh()
      if (payload.done) {
        layoutRunning.value = false
      }
    }
    worker.onerror = () => {
      layoutRunning.value = false
    }
    worker.postMessage({ runId, nodes: workerNodes, edges: workerEdges, iterations })
  } catch {
    // Graceful skip in environments without module Worker support (e.g. happy-dom)
    layoutRunning.value = false
  }
}

function buildSigmaInstance() {
  const el = containerRef.value
  if (!el) return

  terminateWorker()
  if (renderer) {
    renderer.kill()
    renderer = null
  }
  hoveredId.value = null

  const g = new MultiDirectedGraph()
  graph = g

  if (props.mode === 'galaxies') {
    const pos = computeGalaxyPositions(props.galaxies)
    const maxWeight = props.galaxies.reduce(
      (mx, gl) => Math.max(mx, gl.memberCount + gl.tutorialCount),
      1,
    )
    for (const gl of props.galaxies) {
      const pt = pos.get(gl.id) || { x: 0, y: 0 }
      const weight = gl.memberCount + gl.tutorialCount
      const size = 12 + Math.sqrt(weight / maxWeight) * 20
      g.addNode(gl.id, {
        label: gl.label,
        x: pt.x,
        y: pt.y,
        size,
        color: colorForCluster(gl.slug, props.theme),
        kind: 'galaxy',
      })
    }
    const maxEdgeW = props.galaxyEdges.reduce((mx, e) => Math.max(mx, e.weight), 1)
    for (const e of props.galaxyEdges) {
      if (g.hasNode(e.s) && g.hasNode(e.o) && e.s !== e.o) {
        g.addEdge(e.s, e.o, {
          weight: e.weight,
          size: 1 + (e.weight / maxEdgeW) * 4,
          color: isDarkTheme(props.theme) ? '#4A6078' : '#A9B8C8',
          type: 'line',
        })
      }
    }
  } else {
    const pos = computeClusterSeededPositions(props.allNodes, props.galaxies)
    const degree = new Map<string, number>()
    for (const e of props.allEdges) {
      degree.set(e.s, (degree.get(e.s) || 0) + 1)
      degree.set(e.o, (degree.get(e.o) || 0) + 1)
    }

    for (const n of props.allNodes) {
      const pt = pos.get(n.id) || { x: 0, y: 0 }
      const deg = degree.get(n.id) || 0
      const rankBoost = typeof n.rank === 'number' ? n.rank * 9 : 0
      const degBoost = Math.min(6, Math.log1p(deg) * 1.4)
      const size = Math.max(3.5, Math.min(16, 3.8 + rankBoost + degBoost))
      g.addNode(n.id, {
        label: n.label,
        x: pt.x,
        y: pt.y,
        size,
        color: resolveNodeColor(n, props.colorBy, props.theme, props.coverage),
        nodeType: n.type,
        kind: 'node',
      })
    }

    for (const e of props.allEdges) {
      if (g.hasNode(e.s) && g.hasNode(e.o) && e.s !== e.o) {
        g.addEdge(e.s, e.o, {
          predicate: e.p,
          size: 1.1,
          color: edgeColorForPredicate(String(e.p), props.theme),
          type: 'arrow',
        })
      }
    }
  }

  const dark = isDarkTheme(props.theme)

  try {
    renderer = new Sigma(g, el, {
      renderEdgeLabels: false,
      defaultEdgeType: props.mode === 'galaxies' ? 'line' : 'arrow',
      labelRenderedSizeThreshold: props.mode === 'galaxies' ? 0 : 7,
      labelDensity: props.mode === 'galaxies' ? 1.0 : 0.14,
      labelGridCellSize: props.mode === 'galaxies' ? 60 : 120,
      labelColor: { color: dark ? '#EAECEE' : '#1D2D3E' },
      labelFont: '"72", "72full", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      labelSize: props.mode === 'galaxies' ? 13 : 12,
      zIndex: true,
      enableEdgeEvents: false,
      nodeReducer: (id, data) => {
        const res = { ...data }
        const theme = props.theme

        if (props.mode === 'galaxies') {
          const gl = galaxyById.value.get(id)
          if (!gl) {
            res.hidden = true
            return res
          }
          res.color = colorForCluster(gl.slug, theme)
          const isSelected = props.selectedGalaxyId === id
          const hasSearch = props.searchMatchIds.size > 0
          const isSearchMatch = props.searchMatchIds.has(id)
          const hasHover = hoveredId.value !== null

          if (isSelected) {
            res.highlighted = true
            res.forceLabel = true
            res.zIndex = 3
            res.size = (data.size as number) * 1.18
          } else if (hasHover && !hoveredNeighbors.value.has(id)) {
            res.color = mutedNodeColor(theme)
            res.zIndex = 0
          } else if (hasHover && hoveredNeighbors.value.has(id)) {
            res.forceLabel = true
            res.zIndex = 2
          } else if (hasSearch && !isSearchMatch) {
            res.color = mutedNodeColor(theme)
            res.zIndex = 0
          } else if (isSearchMatch) {
            res.forceLabel = true
            res.highlighted = true
            res.zIndex = 2
          }
          return res
        }

        // Node-level 2D mode — 60fps pure reducer filtering (no renderer.kill!)
        if (!props.visibleNodeIds.has(id)) {
          res.hidden = true
          return res
        }

        const node = nodeById.value.get(id)
        if (!node) {
          res.hidden = true
          return res
        }

        const baseColor = resolveNodeColor(node, props.colorBy, theme, props.coverage)
        res.color = baseColor

        const hasPath = pathVertexSet.value.size > 0
        const inPath = pathVertexSet.value.has(id)
        const hasSearch = props.searchMatchIds.size > 0
        const inSearch = props.searchMatchIds.has(id)
        const hasHover = hoveredId.value !== null
        const inHover = hoveredNeighbors.value.has(id)
        const isSelected = props.selectedNodeId === id

        if (isSelected) {
          res.highlighted = true
          res.forceLabel = true
          res.zIndex = 4
          res.size = Math.max(8, (data.size as number) * 1.35)
        } else if (hasPath) {
          if (inPath) {
            res.color = highlightPathColor(theme)
            res.forceLabel = true
            res.highlighted = true
            res.zIndex = 3
            res.size = Math.max(7.5, (data.size as number) * 1.3)
          } else {
            res.color = mutedNodeColor(theme)
            res.zIndex = 0
          }
        } else if (hasHover) {
          if (inHover) {
            res.forceLabel = id === hoveredId.value || (data.size as number) >= 6
            res.zIndex = 2
          } else {
            res.color = mutedNodeColor(theme)
            res.zIndex = 0
          }
        } else if (hasSearch) {
          if (inSearch) {
            res.highlighted = true
            res.forceLabel = true
            res.zIndex = 3
            res.size = Math.max(7, (data.size as number) * 1.25)
          } else {
            res.color = mutedNodeColor(theme)
            res.zIndex = 0
          }
        }

        return res
      },
      edgeReducer: (edgeId, data) => {
        const res = { ...data }
        const theme = props.theme
        const src = g.source(edgeId)
        const tgt = g.target(edgeId)

        if (props.mode === 'galaxies') {
          const hasHover = hoveredId.value !== null
          if (hasHover && src !== hoveredId.value && tgt !== hoveredId.value) {
            res.color = mutedEdgeColor(theme)
            res.zIndex = 0
          } else if (hasHover) {
            res.color = isDarkTheme(theme) ? '#73C2FF' : '#0070F2'
            res.zIndex = 2
          } else {
            res.color = isDarkTheme(theme) ? '#3A4E63' : '#B9C7D6'
          }
          return res
        }

        const pred = data.predicate as Predicate
        if (
          !props.visiblePredicates.has(pred) ||
          !props.visibleNodeIds.has(src) ||
          !props.visibleNodeIds.has(tgt)
        ) {
          res.hidden = true
          return res
        }

        const hasPath = pathVertexSet.value.size > 0
        const onPath = pathEdgeSet.value.has(`${src}|${tgt}`)
        const hasHover = hoveredId.value !== null
        const touchesHover = src === hoveredId.value || tgt === hoveredId.value

        if (hasPath) {
          if (onPath) {
            res.color = highlightPathColor(theme)
            res.size = 3.2
            res.zIndex = 3
          } else {
            res.color = mutedEdgeColor(theme)
            res.size = 0.6
            res.zIndex = 0
          }
        } else if (hasHover) {
          if (touchesHover) {
            res.color = edgeColorForPredicate(String(pred), theme)
            res.size = 2.0
            res.zIndex = 2
          } else {
            res.color = mutedEdgeColor(theme)
            res.size = 0.5
            res.zIndex = 0
          }
        } else {
          res.color = edgeColorForPredicate(String(pred), theme)
        }
        return res
      },
    })

    renderer.on('clickNode', ({ node }) => {
      if (props.mode === 'galaxies') {
        emit('selectGalaxy', node)
      } else {
        emit('selectNode', node)
      }
    })

    renderer.on('doubleClickNode', ({ node, event }) => {
      if (props.mode === 'galaxies') {
        event.preventSigmaDefault()
        const gl = galaxyById.value.get(node)
        if (gl) emit('drillIntoGalaxy', gl.slug)
      }
    })

    renderer.on('clickStage', () => {
      emit('clearSelection')
    })

    renderer.on('enterNode', ({ node }) => {
      hoveredId.value = node
      if (renderer) {
        const vp = renderer.graphToViewport(
          {
            x: g.getNodeAttribute(node, 'x') as number,
            y: g.getNodeAttribute(node, 'y') as number,
          },
        )
        hoverPos.value = { x: vp.x, y: vp.y }
        renderer.refresh({ skipIndexation: true })
      }
    })

    renderer.on('leaveNode', () => {
      hoveredId.value = null
      renderer?.refresh({ skipIndexation: true })
    })

    // Refine layout off the main thread in WebWorker
    runWorkerLayout(g, props.mode === 'galaxies' ? 36 : 48)
    emit('graphReady')
  } catch {
    // WebGL unavailable (e.g. happy-dom unit tests) — fail gracefully
  }
}

function refreshReducers() {
  if (!renderer) return
  const dark = isDarkTheme(props.theme)
  renderer.setSetting('labelColor', { color: dark ? '#EAECEE' : '#1D2D3E' })
  renderer.refresh({ skipIndexation: true })
}

function focusNode(id: string) {
  if (!renderer || !graph || !graph.hasNode(id)) return
  const display = renderer.getNodeDisplayData(id)
  if (!display) return
  renderer.getCamera().animate(
    { x: display.x, y: display.y, ratio: 0.28 },
    { duration: 360 },
  )
}

function zoomToNodes(ids: string[]) {
  if (!renderer || !graph || ids.length === 0) return
  const pts = ids
    .filter((id) => graph!.hasNode(id))
    .map((id) => renderer!.getNodeDisplayData(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))
  if (pts.length === 0) return
  if (pts.length === 1) {
    focusNode(ids[0])
    return
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const span = Math.max(maxX - minX, maxY - minY, 0.15)
  const ratio = Math.min(1.1, Math.max(0.22, span * 1.35))
  renderer.getCamera().animate({ x: cx, y: cy, ratio }, { duration: 400 })
}

function zoomIn() {
  renderer?.getCamera().animatedZoom({ duration: 220, factor: 1.5 })
}

function zoomOut() {
  renderer?.getCamera().animatedUnzoom({ duration: 220, factor: 1.5 })
}

function resetCamera() {
  renderer?.getCamera().animatedReset({ duration: 300 })
}

function exportPng() {
  const el = containerRef.value
  if (!el) {
    emit('exportedPng', false)
    return
  }
  const canvases = Array.from(el.querySelectorAll('canvas'))
  if (canvases.length === 0) {
    emit('exportedPng', false)
    return
  }
  try {
    const width = el.clientWidth || canvases[0].width || 1200
    const height = el.clientHeight || canvases[0].height || 700
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const ctx = out.getContext('2d')
    if (!ctx) {
      emit('exportedPng', false)
      return
    }
    ctx.fillStyle = isDarkTheme(props.theme) ? '#12171C' : '#F5F6F7'
    ctx.fillRect(0, 0, width, height)
    for (const c of canvases) {
      try { ctx.drawImage(c, 0, 0, width, height) } catch { /* skip tainted */ }
    }
    const link = document.createElement('a')
    link.download = `sap-knowledge-graph-${props.mode}.png`
    link.href = out.toDataURL('image/png')
    link.click()
    emit('exportedPng', true)
  } catch {
    emit('exportedPng', false)
  }
}

defineExpose({ focusNode, zoomToNodes, zoomIn, zoomOut, resetCamera, exportPng })

// Rebuild Sigma graph ONLY when the dataset or Galaxies<->2D mode changes
watch(
  () => [props.mode, props.galaxies, props.allNodes, props.allEdges],
  () => buildSigmaInstance(),
)

// 60fps pure reducer refresh on ALL filter, selection, search, path, color, coverage & theme changes
watch(
  () => [
    props.visibleNodeIds,
    props.visiblePredicates,
    props.selectedNodeId,
    props.selectedGalaxyId,
    props.searchMatchIds,
    props.activePath,
    props.colorBy,
    props.coverage,
    props.theme,
  ],
  () => refreshReducers(),
)

onMounted(() => {
  buildSigmaInstance()
})

onUnmounted(() => {
  terminateWorker()
  if (renderer) {
    renderer.kill()
    renderer = null
  }
  graph = null
})
</script>

<template>
  <div
    class="explore-graph-wrap"
    :class="{ 'is-picking': Boolean(pickTarget) }"
  >
    <div
      ref="containerRef"
      class="explore-graph"
      :data-graph-id="mode === 'galaxies' ? 'explore-graph-galaxies' : 'explore-graph-2d'"
      role="application"
      aria-label="Interactive Knowledge Graph canvas"
    />

    <!-- Subtle WebWorker layout indicator -->
    <div v-if="layoutRunning" class="explore-canvas-status" aria-live="polite">
      Refining layout…
    </div>

    <!-- Floating Hover Card -->
    <div
      v-if="hoveredGalaxy"
      class="explore-hover-card"
      :style="{ left: `${Math.min(Math.max(16, hoverPos.x + 16), 540)}px`, top: `${Math.max(16, hoverPos.y - 12)}px` }"
    >
      <div class="explore-hover-card__eyebrow">Topic Galaxy · Double-click to zoom in</div>
      <div class="explore-hover-card__title">{{ hoveredGalaxy.label }}</div>
      <div class="explore-hover-card__meta">
        {{ hoveredGalaxy.memberCount }} concepts · {{ hoveredGalaxy.tutorialCount }} tutorials
      </div>
      <div v-if="hoveredGalaxy.topConcepts.length" class="explore-hover-card__chips">
        <span v-for="c in hoveredGalaxy.topConcepts.slice(0, 4)" :key="c.slug" class="explore-hover-card__chip">
          {{ c.name }}
        </span>
      </div>
    </div>

    <div
      v-else-if="hoveredNode"
      class="explore-hover-card"
      :style="{ left: `${Math.min(Math.max(16, hoverPos.x + 16), 540)}px`, top: `${Math.max(16, hoverPos.y - 12)}px` }"
    >
      <div class="explore-hover-card__eyebrow">
        {{ ENTITY_META[hoveredNode.type]?.label || hoveredNode.type }}
        <template v-if="hoveredNode.cluster"> · {{ hoveredNode.cluster }}</template>
      </div>
      <div class="explore-hover-card__title">{{ hoveredNode.label }}</div>
      <div v-if="hoveredNode.aliases?.length" class="explore-hover-card__meta">
        Aliases: {{ hoveredNode.aliases.slice(0, 3).join(', ') }}
      </div>
    </div>

    <!-- Interactive Legend (bottom-left) -->
    <aside v-if="legendEntries.length" class="explore-legend" aria-label="Graph legend">
      <button
        type="button"
        class="explore-legend__toggle"
        :aria-expanded="!legendCollapsed"
        @click="legendCollapsed = !legendCollapsed"
      >
        <span>{{ mode === 'galaxies' ? 'Top Galaxies' : 'Legend' }}</span>
        <span aria-hidden="true">{{ legendCollapsed ? '▸' : '▾' }}</span>
      </button>
      <ul v-if="!legendCollapsed" class="explore-legend__list">
        <li v-for="entry in legendEntries" :key="entry.key" class="explore-legend__item">
          <button
            v-if="entry.clickableType"
            type="button"
            class="explore-legend__btn"
            title="Click to solo / restore this entity type"
            @click="emit('soloNodeType', entry.clickableType)"
          >
            <span class="explore-legend__dot" :style="{ backgroundColor: entry.color }" />
            <span class="explore-legend__name">{{ entry.label }}</span>
            <span v-if="entry.count != null" class="explore-legend__count">{{ entry.count }}</span>
          </button>
          <div v-else class="explore-legend__static">
            <span class="explore-legend__dot" :style="{ backgroundColor: entry.color }" />
            <span class="explore-legend__name">{{ entry.label }}</span>
            <span v-if="entry.count != null" class="explore-legend__count">{{ entry.count }}</span>
          </div>
        </li>
      </ul>
    </aside>

    <!-- Floating Camera HUD (bottom-right) -->
    <div class="explore-hud" role="toolbar" aria-label="Canvas camera controls">
      <button type="button" class="explore-hud__btn" title="Zoom in" aria-label="Zoom in" @click="zoomIn">+</button>
      <button type="button" class="explore-hud__btn" title="Zoom out" aria-label="Zoom out" @click="zoomOut">−</button>
      <button type="button" class="explore-hud__btn" title="Fit graph to view" aria-label="Fit graph to view" @click="resetCamera">⊡</button>
      <button type="button" class="explore-hud__btn" title="Export PNG snapshot" aria-label="Export PNG snapshot" @click="exportPng">📷</button>
      <button type="button" class="explore-hud__btn" title="Copy shareable deep-link" aria-label="Copy shareable deep-link" @click="emit('copyShareLink')">🔗</button>
    </div>
  </div>
</template>
