<script setup lang="ts">
import { computed, ref } from 'vue'
import { ALL_NODE_TYPES, ALL_PREDICATES, CATEGORY_LABELS, ENTITY_META, PREDICATE_META } from '../registry'
import { colorForNodeType, edgeColorForPredicate } from '../node-colors'
import type { ExploreEdge, ExploreNode, HorizonTheme, NodeType, Predicate } from '../types'

const props = defineProps<{
  nodeTypes: Set<NodeType>
  predicates: Set<Predicate>
  allNodes: readonly ExploreNode[]
  allEdges: readonly ExploreEdge[]
  theme: HorizonTheme
}>()

const emit = defineEmits<{
  toggleNodeType: [type: NodeType]
  togglePredicate: [pred: Predicate]
  selectAllTypes: []
  selectAllPredicates: []
  resetToLens: []
}>()

const open = ref(false)
const activeSection = ref<'types' | 'predicates'>('types')

const nodeCountByType = computed(() => {
  const counts = new Map<string, number>()
  for (const n of props.allNodes) {
    counts.set(n.type, (counts.get(n.type) || 0) + 1)
  }
  return counts
})

const edgeCountByPred = computed(() => {
  const counts = new Map<string, number>()
  for (const e of props.allEdges) {
    counts.set(String(e.p), (counts.get(String(e.p)) || 0) + 1)
  }
  return counts
})

const groupedTypes = computed(() => {
  const order: Array<'core' | 'naming' | 'external' | 'events'> = ['core', 'naming', 'external', 'events']
  return order.map((cat) => ({
    key: cat,
    label: CATEGORY_LABELS[cat],
    items: ALL_NODE_TYPES.filter((t) => ENTITY_META[t].category === cat),
  }))
})

const groupedPredicates = computed(() => {
  const order: Array<'core' | 'naming' | 'external' | 'events'> = ['core', 'naming', 'external', 'events']
  return order.map((cat) => ({
    key: cat,
    label: CATEGORY_LABELS[cat],
    items: ALL_PREDICATES.filter((p) => PREDICATE_META[p].category === cat),
  }))
})

const activeCount = computed(() => props.nodeTypes.size + props.predicates.size)

function togglePanel() {
  open.value = !open.value
}
</script>

<template>
  <div class="filter-dropdown" data-dropdown-id="explore-filters">
    <ui5-button
      class="filter-dropdown__trigger"
      design="Transparent"
      icon="action-settings"
      :aria-expanded="String(open)"
      aria-haspopup="true"
      @click="togglePanel"
    >
      Filters ({{ activeCount }})
    </ui5-button>

    <div
      v-if="open"
      class="filter-dropdown__panel"
      role="dialog"
      aria-label="Filter entity types and relationships"
    >
      <div class="filter-dropdown__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          :aria-selected="activeSection === 'types'"
          class="filter-dropdown__tab"
          :class="{ 'is-active': activeSection === 'types' }"
          @click="activeSection = 'types'"
        >
          Entity Types ({{ nodeTypes.size }}/{{ ALL_NODE_TYPES.length }})
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeSection === 'predicates'"
          class="filter-dropdown__tab"
          :class="{ 'is-active': activeSection === 'predicates' }"
          @click="activeSection = 'predicates'"
        >
          Relationships ({{ predicates.size }}/{{ ALL_PREDICATES.length }})
        </button>
      </div>

      <div class="filter-dropdown__actions">
        <ui5-button
          design="Transparent"
          @click="activeSection === 'types' ? emit('selectAllTypes') : emit('selectAllPredicates')"
        >
          Select All
        </ui5-button>
        <ui5-button design="Transparent" @click="emit('resetToLens')">
          Reset to Lens
        </ui5-button>
        <ui5-button design="Transparent" icon="decline" aria-label="Close filters" @click="open = false" />
      </div>

      <div v-if="activeSection === 'types'" class="filter-dropdown__scroll">
        <section v-for="group in groupedTypes" :key="group.key" class="filter-dropdown__group">
          <h4 class="filter-dropdown__group-title">{{ group.label }}</h4>
          <label
            v-for="t in group.items"
            :key="t"
            class="filter-dropdown__row"
          >
            <input
              type="checkbox"
              :checked="nodeTypes.has(t)"
              @change="emit('toggleNodeType', t)"
            />
            <span
              class="filter-dropdown__swatch"
              :style="{ backgroundColor: colorForNodeType(t, theme) }"
            />
            <span class="filter-dropdown__label">{{ ENTITY_META[t].plural }}</span>
            <span class="filter-dropdown__count">{{ nodeCountByType.get(t) || 0 }}</span>
          </label>
        </section>
      </div>

      <div v-else class="filter-dropdown__scroll">
        <section v-for="group in groupedPredicates" :key="group.key" class="filter-dropdown__group">
          <h4 class="filter-dropdown__group-title">{{ group.label }}</h4>
          <label
            v-for="p in group.items"
            :key="p"
            class="filter-dropdown__row"
          >
            <input
              type="checkbox"
              :checked="predicates.has(p)"
              @change="emit('togglePredicate', p)"
            />
            <span
              class="filter-dropdown__edge-swatch"
              :style="{ backgroundColor: edgeColorForPredicate(p, theme) }"
            />
            <span class="filter-dropdown__label">{{ PREDICATE_META[p].label }}</span>
            <span class="filter-dropdown__count">{{ edgeCountByPred.get(p) || 0 }}</span>
          </label>
        </section>
      </div>
    </div>
  </div>
</template>
