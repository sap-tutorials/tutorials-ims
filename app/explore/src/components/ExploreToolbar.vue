<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import FilterDropdown from './FilterDropdown.vue'
import { CURATED_LENSES, ENTITY_META, LENS_BY_KEY } from '../registry'
import { colorForCluster, colorForNodeType } from '../node-colors'
import { searchExploreItems, type SearchHit } from '../lib/search-index'
import { emitExploreEvent } from '../composables/useTelemetry'
import type {
  ColorByMode,
  ExploreEdge,
  ExploreNode,
  GalaxyNode,
  HorizonTheme,
  LensKey,
  NodeType,
  Predicate,
  ViewMode,
} from '../types'

const props = defineProps<{
  lens: LensKey
  viewMode: ViewMode
  colorBy: ColorByMode
  threeDEnabled: boolean
  isMobile: boolean
  hasGalaxies: boolean
  pathOpen: boolean
  nodeTypes: Set<NodeType>
  predicates: Set<Predicate>
  allNodes: readonly ExploreNode[]
  allEdges: readonly ExploreEdge[]
  galaxies: readonly GalaxyNode[]
  theme: HorizonTheme
}>()

const emit = defineEmits<{
  'update:lens': [lens: LensKey]
  'update:viewMode': [mode: ViewMode]
  'update:colorBy': [mode: ColorByMode]
  'update:searchQuery': [query: string]
  togglePath: []
  selectSearchHit: [hit: SearchHit]
  toggleNodeType: [type: NodeType]
  togglePredicate: [pred: Predicate]
  selectAllTypes: []
  selectAllPredicates: []
  resetToLens: []
}>()

const searchQuery = ref('')
const searchOpen = ref(false)
const activeHitIndex = ref(0)
const helpOpen = ref(false)
const searchInputRef = ref<HTMLElement | null>(null)
let searchDebounce: ReturnType<typeof setTimeout> | null = null

const hits = computed<SearchHit[]>(() =>
  searchExploreItems(searchQuery.value, props.allNodes, props.galaxies, 14),
)

const ontologyHref = computed(() => {
  const def = LENS_BY_KEY[props.lens]
  const lensParam = def?.ontologyLens || 'core-learning'
  return `/ontology/?lens=${encodeURIComponent(lensParam)}`
})

watch(searchQuery, (q) => {
  activeHitIndex.value = 0
  emit('update:searchQuery', q)
  if (searchDebounce) clearTimeout(searchDebounce)
  searchDebounce = setTimeout(() => {
    emitExploreEvent('kg.explore.search', { query: q, resultCount: hits.value.length })
  }, 200)
})

function onSearchInput(e: Event) {
  const target = e.target as HTMLInputElement & { value?: string }
  searchQuery.value = target?.value ?? ''
  searchOpen.value = searchQuery.value.trim().length > 0
}

function chooseHit(hit: SearchHit) {
  searchOpen.value = false
  emit('selectSearchHit', hit)
}

function clearSearch() {
  searchQuery.value = ''
  searchOpen.value = false
  emit('update:searchQuery', '')
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    clearSearch()
    return
  }
  if (!hits.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    searchOpen.value = true
    activeHitIndex.value = (activeHitIndex.value + 1) % hits.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    searchOpen.value = true
    activeHitIndex.value = (activeHitIndex.value - 1 + hits.value.length) % hits.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const picked = hits.value[activeHitIndex.value] || hits.value[0]
    if (picked) chooseHit(picked)
  }
}

function onGlobalKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  const isTyping =
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.tagName === 'UI5-INPUT' ||
      target.isContentEditable)

  if (e.key === '/' && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()
    searchInputRef.value?.focus()
    searchOpen.value = searchQuery.value.trim().length > 0
  } else if (e.key === 'Escape') {
    searchOpen.value = false
    helpOpen.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  if (searchDebounce) clearTimeout(searchDebounce)
})

function hitColor(hit: SearchHit): string {
  if (hit.kind === 'galaxy') return colorForCluster(hit.slug, props.theme)
  return colorForNodeType(hit.type, props.theme)
}

function hitTypeLabel(hit: SearchHit): string {
  if (hit.kind === 'galaxy') return 'Topic Galaxy'
  return ENTITY_META[hit.type as NodeType]?.label || hit.type
}
</script>

<template>
  <header class="explore-header explore-toolbar" data-header-id="explore-header">
    <!-- Left: Lens selector + Omnibox Search -->
    <div class="explore-toolbar__group explore-toolbar__primary">
      <label class="explore-toolbar__select-wrap" aria-label="Curated Graph Lens">
        <span class="explore-toolbar__select-prefix">Lens</span>
        <select
          class="explore-toolbar__select"
          :value="lens"
          aria-label="Curated Graph Lens"
          @change="emit('update:lens', ($event.target as HTMLSelectElement).value as LensKey)"
        >
          <option
            v-for="l in CURATED_LENSES"
            :key="l.key"
            :value="l.key"
            :disabled="l.key === 'topic-galaxies' && !hasGalaxies"
          >
            {{ l.label }}
          </option>
        </select>
      </label>

      <div class="explore-omnibox explore-header__search">
        <ui5-input
          ref="searchInputRef"
          class="explore-omnibox__input"
          :value="searchQuery"
          placeholder="Search concepts, tutorials, aliases… (/)"
          show-clear-icon
          accessible-name="Search knowledge graph"
          @input="onSearchInput"
          @focus="searchOpen = searchQuery.trim().length > 0"
          @keydown="onSearchKeydown"
        />

        <div
          v-if="searchOpen && searchQuery.trim().length > 0"
          class="explore-omnibox__results"
          role="listbox"
          aria-label="Search results"
        >
          <div v-if="hits.length === 0" class="explore-omnibox__empty">
            No matching nodes or galaxies for “{{ searchQuery }}”.
          </div>
          <button
            v-for="(hit, idx) in hits"
            :key="`${hit.kind}:${hit.id}`"
            type="button"
            role="option"
            :aria-selected="idx === activeHitIndex"
            class="explore-omnibox__row"
            :class="{ 'is-active': idx === activeHitIndex }"
            @mousedown.prevent="chooseHit(hit)"
          >
            <span class="explore-omnibox__dot" :style="{ backgroundColor: hitColor(hit) }" />
            <span class="explore-omnibox__main">
              <span class="explore-omnibox__label">{{ hit.label }}</span>
              <span v-if="hit.matchedAlias" class="explore-omnibox__alias">
                Alias: {{ hit.matchedAlias }}
              </span>
            </span>
            <span class="explore-omnibox__badge">{{ hitTypeLabel(hit) }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Middle: Filters, Path A→B, Color-By -->
    <div class="explore-toolbar__group explore-toolbar__controls">
      <FilterDropdown
        :node-types="nodeTypes"
        :predicates="predicates"
        :all-nodes="allNodes"
        :all-edges="allEdges"
        :theme="theme"
        @toggle-node-type="emit('toggleNodeType', $event)"
        @toggle-predicate="emit('togglePredicate', $event)"
        @select-all-types="emit('selectAllTypes')"
        @select-all-predicates="emit('selectAllPredicates')"
        @reset-to-lens="emit('resetToLens')"
      />

      <ui5-button
        data-testid="explore-path-toggle"
        :design="pathOpen ? 'Emphasized' : 'Transparent'"
        icon="flight"
        @click="emit('togglePath')"
      >
        Path A→B
      </ui5-button>

      <label v-if="viewMode !== 'galaxies'" class="explore-toolbar__select-wrap" aria-label="Color nodes by">
        <span class="explore-toolbar__select-prefix">Color</span>
        <select
          class="explore-toolbar__select"
          :value="colorBy"
          aria-label="Color nodes by"
          @change="emit('update:colorBy', ($event.target as HTMLSelectElement).value as ColorByMode)"
        >
          <option value="type">Entity Type</option>
          <option value="cluster">Topic Galaxy</option>
          <option value="rank">PageRank Authority</option>
          <option value="coverage">My Learning Coverage</option>
        </select>
      </label>
    </div>

    <!-- Right: View Switcher + Ontology Studio + Help -->
    <div class="explore-toolbar__group explore-toolbar__right">
      <div class="explore__viewtoggle" role="group" aria-label="Graph view mode">
        <button
          v-if="hasGalaxies"
          type="button"
          class="explore__viewbtn"
          :class="{ 'explore__viewbtn--active': viewMode === 'galaxies' }"
          :aria-pressed="viewMode === 'galaxies'"
          @click="emit('update:viewMode', 'galaxies')"
        >
          Galaxies
        </button>
        <button
          type="button"
          class="explore__viewbtn"
          :class="{ 'explore__viewbtn--active': viewMode === '2d' }"
          :aria-pressed="viewMode === '2d'"
          @click="emit('update:viewMode', '2d')"
        >
          2D
        </button>
        <button
          v-if="threeDEnabled && !isMobile"
          type="button"
          class="explore__viewbtn"
          :class="{ 'explore__viewbtn--active': viewMode === '3d' }"
          :aria-pressed="viewMode === '3d'"
          @click="emit('update:viewMode', '3d')"
        >
          3D
        </button>
        <button
          type="button"
          class="explore__viewbtn"
          :class="{ 'explore__viewbtn--active': viewMode === 'table' }"
          :aria-pressed="viewMode === 'table'"
          @click="emit('update:viewMode', 'table')"
        >
          Table
        </button>
      </div>

      <a
        class="explore-header__ontology-link"
        :href="ontologyHref"
        title="Open Knowledge Graph Ontology Studio (TBox schema & SPARQL)"
      >
        Ontology ↗
      </a>

      <a
        class="explore-header__ontology-link explore-header__prompt-optimizer-link"
        href="/prompt-optimizer/"
        title="Open SAP Prompt Optimizer Workbench"
      >
        Prompt Optimizer
      </a>

      <div class="explore-toolbar__help-wrap">
        <ui5-button
          design="Transparent"
          icon="question-mark"
          tooltip="Shortcuts & About"
          aria-label="Shortcuts and about this graph"
          :aria-expanded="String(helpOpen)"
          @click="helpOpen = !helpOpen"
        />
        <div v-if="helpOpen" class="explore-help-popover" role="dialog" aria-label="Explorer guide">
          <h4>Knowledge Graph Explorer</h4>
          <p class="explore-help-popover__desc">
            {{ LENS_BY_KEY[lens]?.description }}
          </p>
          <ul class="explore-help-popover__keys">
            <li><kbd>/</kbd> Focus Omnibox search (labels, slugs, aliases)</li>
            <li><kbd>Esc</kbd> Close popovers / clear selection</li>
            <li><strong>Click</strong> a Topic Galaxy to inspect; <strong>Double-click</strong> to zoom in</li>
            <li><strong>Click</strong> any legend item to solo/restore that entity type</li>
          </ul>
          <a class="explore-help-popover__link" href="/explore/about/">
            About the Knowledge Graph →
          </a>
        </div>
      </div>
    </div>
  </header>
</template>
