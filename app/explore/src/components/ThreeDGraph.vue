<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { toGraphData, type ThreeDNode } from './threed-graph-data'
import { isDarkTheme } from '../node-colors'
import type {
  ColorByMode,
  ExploreEdge,
  ExploreNode,
  HorizonTheme,
  PathResult,
  UserCoverageState,
} from '../types'

const props = defineProps<{
  nodes: readonly ExploreNode[]
  edges: readonly ExploreEdge[]
  selectedNodeId: string | null
  activePath: PathResult | null
  colorBy: ColorByMode
  coverage: UserCoverageState
  theme: HorizonTheme
}>()

const emit = defineEmits<{
  selectNode: [id: string]
  graphReady: []
}>()

const containerRef = ref<HTMLElement | null>(null)
const loading = ref(true)
const loadError = ref<string | null>(null)

let fgInstance: any = null

function backgroundForTheme(theme: HorizonTheme): string {
  return isDarkTheme(theme) ? '#12171C' : '#F5F6F7'
}

function updateData() {
  if (!fgInstance) return
  const data = toGraphData(props.nodes, props.edges, {
    theme: props.theme,
    colorBy: props.colorBy,
    coverage: props.coverage,
    selectedNodeId: props.selectedNodeId,
    activePath: props.activePath,
  })
  fgInstance.backgroundColor(backgroundForTheme(props.theme))
  fgInstance.graphData(data)
}

onMounted(async () => {
  const el = containerRef.value
  if (!el) return
  try {
    const mod = await import('3d-force-graph')
    const ForceGraph3D = (mod as any).default || mod
    fgInstance = ForceGraph3D()(el)
      .backgroundColor(backgroundForTheme(props.theme))
      .nodeLabel((n: ThreeDNode) => `${n.label} (${n.type})`)
      .nodeColor((n: ThreeDNode) => n.color)
      .nodeVal((n: ThreeDNode) => n.val)
      .linkColor((l: any) => l.color)
      .linkWidth((l: any) => l.width || 1)
      .linkDirectionalArrowLength(3.5)
      .linkDirectionalArrowRelPos(1)
      .linkDirectionalParticles((l: any) => l.particles || 0)
      .linkDirectionalParticleSpeed(0.005)
      .onNodeClick((n: ThreeDNode) => {
        if (n?.id) emit('selectNode', n.id)
      })

    updateData()
    loading.value = false
    emit('graphReady')
  } catch (err) {
    loading.value = false
    loadError.value = err instanceof Error ? err.message : 'Unable to initialize 3D view'
  }
})

watch(
  () => [props.nodes, props.edges, props.theme, props.colorBy, props.coverage, props.selectedNodeId, props.activePath],
  () => updateData(),
)

onUnmounted(() => {
  if (fgInstance && typeof fgInstance._destructor === 'function') {
    fgInstance._destructor()
  }
  fgInstance = null
})
</script>

<template>
  <div class="threed-graph-wrap">
    <div
      ref="containerRef"
      class="threed-graph"
      data-graph-id="explore-3d"
      role="application"
      aria-label="3D Knowledge Graph canvas"
    />
    <div v-if="loading" class="explore-canvas-status">Loading 3D engine…</div>
    <ui5-message-strip v-else-if="loadError" design="Negative" hide-close-button>
      {{ loadError }}
    </ui5-message-strip>
  </div>
</template>
