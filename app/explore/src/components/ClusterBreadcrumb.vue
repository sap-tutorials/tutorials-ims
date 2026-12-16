<script setup lang="ts">
import type { ExploreNode, GalaxyNode } from '../types'

defineProps<{
  galaxy: GalaxyNode | null
  isolateCenter: ExploreNode | null
  isolateHops: 0 | 1 | 2
  visibleNodeCount: number
  visibleEdgeCount: number
}>()

const emit = defineEmits<{
  returnToGalaxies: []
  clearCluster: []
  clearIsolation: []
}>()
</script>

<template>
  <nav
    v-if="galaxy || (isolateCenter && isolateHops > 0)"
    class="explore-breadcrumb"
    aria-label="Graph scope breadcrumb"
  >
    <button
      type="button"
      class="explore-breadcrumb__link"
      @click="emit('returnToGalaxies')"
    >
      All Topic Galaxies
    </button>

    <template v-if="galaxy">
      <span class="explore-breadcrumb__sep" aria-hidden="true">›</span>
      <span class="explore-breadcrumb__current">
        <strong>{{ galaxy.label }}</strong>
        <span class="explore-breadcrumb__meta">
          ({{ galaxy.memberCount }} concepts · {{ galaxy.tutorialCount }} tutorials · +1-hop bridges)
        </span>
      </span>
      <ui5-button
        design="Transparent"
        icon="decline"
        tooltip="Clear Topic Galaxy scope"
        aria-label="Clear Topic Galaxy scope"
        @click="emit('clearCluster')"
      />
    </template>

    <template v-if="isolateCenter && isolateHops > 0">
      <span class="explore-breadcrumb__sep" aria-hidden="true">›</span>
      <span class="explore-breadcrumb__pill">
        {{ isolateHops }}-Hop Neighborhood: {{ isolateCenter.label }}
        ({{ visibleNodeCount }} nodes · {{ visibleEdgeCount }} edges)
      </span>
      <ui5-button
        design="Transparent"
        icon="decline"
        tooltip="Clear neighborhood isolation"
        aria-label="Clear neighborhood isolation"
        @click="emit('clearIsolation')"
      />
    </template>
  </nav>
</template>
