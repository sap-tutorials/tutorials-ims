<script setup lang="ts">
import { computed } from 'vue'
import { ENTITY_META, PREDICATE_META } from '../registry'
import { colorForNodeType } from '../node-colors'
import type { HorizonTheme, NodeType, PathResult, Predicate } from '../types'

const props = defineProps<{
  path: PathResult
  theme: HorizonTheme
}>()

const emit = defineEmits<{
  focusVertex: [nodeId: string]
  zoomToPath: []
  copyPathLink: []
  clearPath: []
}>()

const hops = computed(() => {
  const verts = props.path.vertices
  const edges = props.path.edges || []
  return verts.map((v, idx) => {
    const nextEdge = edges[idx]
    const predKey = nextEdge?.p as Predicate | undefined
    const predLabel = predKey ? PREDICATE_META[predKey]?.label || predKey : 'connects'
    return {
      vertex: v,
      typeLabel: ENTITY_META[v.type as NodeType]?.label || v.type,
      color: colorForNodeType(v.type, props.theme),
      nextPredicate: idx < verts.length - 1 ? predLabel : null,
    }
  })
})
</script>

<template>
  <aside class="path-stepper" aria-label="Connected knowledge path">
    <div class="path-stepper__header">
      <span class="path-stepper__title">
        Connected Path ({{ path.vertices.length }} nodes · {{ Math.max(0, path.vertices.length - 1) }} hops)
      </span>
      <div class="path-stepper__actions">
        <ui5-button design="Transparent" @click="emit('zoomToPath')">Zoom to Path</ui5-button>
        <ui5-button design="Transparent" icon="copy" @click="emit('copyPathLink')">Copy Link</ui5-button>
        <ui5-button design="Transparent" icon="decline" aria-label="Clear path" @click="emit('clearPath')" />
      </div>
    </div>

    <ol class="path-stepper__track">
      <li v-for="(hop, idx) in hops" :key="`${hop.vertex.id}-${idx}`" class="path-stepper__item">
        <button
          type="button"
          class="path-stepper__node"
          @click="emit('focusVertex', hop.vertex.id)"
        >
          <span class="path-stepper__dot" :style="{ backgroundColor: hop.color }" />
          <span class="path-stepper__meta">{{ hop.typeLabel }}</span>
          <span class="path-stepper__label">{{ hop.vertex.label }}</span>
        </button>

        <span v-if="hop.nextPredicate" class="path-stepper__arrow" aria-hidden="true">
          <span class="path-stepper__pred">{{ hop.nextPredicate }}</span>
          <span class="path-stepper__shaft">──▶</span>
        </span>
      </li>
    </ol>
  </aside>
</template>
