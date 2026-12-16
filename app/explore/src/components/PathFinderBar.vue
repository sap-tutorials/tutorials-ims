<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ENTITY_META } from '../registry'
import { searchExploreItems } from '../lib/search-index'
import type { ExploreNode, NodeType } from '../types'

const props = defineProps<{
  allNodes: readonly ExploreNode[]
  fromId: string
  toId: string
  pickTarget: 'from' | 'to' | null
  loading: boolean
  errorMsg: string | null
}>()

const emit = defineEmits<{
  'update:fromId': [id: string]
  'update:toId': [id: string]
  'update:pickTarget': [target: 'from' | 'to' | null]
  findPath: [from: string, to: string]
  clearPath: []
  close: []
}>()

const fromText = ref('')
const toText = ref('')
const activeField = ref<'from' | 'to' | null>(null)

const nodeById = computed(() => new Map(props.allNodes.map((n) => [n.id, n])))

watch(
  () => props.fromId,
  (id) => {
    const n = nodeById.value.get(id)
    fromText.value = n ? n.label : id
  },
  { immediate: true },
)

watch(
  () => props.toId,
  (id) => {
    const n = nodeById.value.get(id)
    toText.value = n ? n.label : id
  },
  { immediate: true },
)

const fromSuggestions = computed(() =>
  activeField.value === 'from' && fromText.value.trim().length > 0
    ? searchExploreItems(fromText.value, props.allNodes, [], 8).filter((h) => h.kind === 'node')
    : [],
)

const toSuggestions = computed(() =>
  activeField.value === 'to' && toText.value.trim().length > 0
    ? searchExploreItems(toText.value, props.allNodes, [], 8).filter((h) => h.kind === 'node')
    : [],
)

function pickSuggestion(field: 'from' | 'to', id: string, label: string) {
  if (field === 'from') {
    fromText.value = label
    emit('update:fromId', id)
  } else {
    toText.value = label
    emit('update:toId', id)
  }
  activeField.value = null
}

function resolveEndpoint(id: string, text: string): string {
  if (id) return id
  const trimmed = text.trim()
  if (!trimmed) return ''
  const exact = props.allNodes.find(
    (n) =>
      n.id.toLowerCase() === trimmed.toLowerCase() ||
      n.slug.toLowerCase() === trimmed.toLowerCase() ||
      n.label.toLowerCase() === trimmed.toLowerCase(),
  )
  return exact ? exact.id : trimmed
}

function onSubmit() {
  const from = resolveEndpoint(props.fromId, fromText.value)
  const to = resolveEndpoint(props.toId, toText.value)
  if (!from || !to) return
  emit('update:fromId', from)
  emit('update:toId', to)
  emit('findPath', from, to)
}

function swapEndpoints() {
  const prevFromId = props.fromId
  const prevToId = props.toId
  const prevFromText = fromText.value
  const prevToText = toText.value
  emit('update:fromId', prevToId)
  emit('update:toId', prevFromId)
  fromText.value = prevToText
  toText.value = prevFromText
}

function typeLabel(t: string): string {
  return ENTITY_META[t as NodeType]?.label || t
}
</script>

<template>
  <form class="path-finder-bar explore-header__path" @submit.prevent="onSubmit">
    <div class="path-finder-bar__field">
      <label class="path-finder-bar__label" for="path-from-input">From</label>
      <input
        id="path-from-input"
        v-model="fromText"
        type="text"
        class="path-finder-bar__input"
        placeholder="Concept, tutorial, or node…"
        autocomplete="off"
        @focus="activeField = 'from'"
        @input="emit('update:fromId', '')"
      />
      <ui5-button
        type="button"
        :design="pickTarget === 'from' ? 'Emphasized' : 'Transparent'"
        icon="org-chart"
        tooltip="Click a node on the canvas as Start (A)"
        aria-label="Pick start node on canvas"
        @click="emit('update:pickTarget', pickTarget === 'from' ? null : 'from')"
      />
      <ul v-if="fromSuggestions.length" class="path-finder-bar__menu" role="listbox">
        <li
          v-for="s in fromSuggestions"
          :key="s.id"
          role="option"
          class="path-finder-bar__option"
          @mousedown.prevent="pickSuggestion('from', s.id, s.label)"
        >
          <span class="path-finder-bar__opt-label">{{ s.label }}</span>
          <span class="path-finder-bar__opt-type">{{ typeLabel(s.type) }}</span>
        </li>
      </ul>
    </div>

    <ui5-button
      type="button"
      design="Transparent"
      icon="share-2"
      tooltip="Swap Start and End"
      aria-label="Swap Start and End"
      @click="swapEndpoints"
    />

    <div class="path-finder-bar__field">
      <label class="path-finder-bar__label" for="path-to-input">To</label>
      <input
        id="path-to-input"
        v-model="toText"
        type="text"
        class="path-finder-bar__input"
        placeholder="Target concept, tutorial, or node…"
        autocomplete="off"
        @focus="activeField = 'to'"
        @input="emit('update:toId', '')"
      />
      <ui5-button
        type="button"
        :design="pickTarget === 'to' ? 'Emphasized' : 'Transparent'"
        icon="org-chart"
        tooltip="Click a node on the canvas as Target (B)"
        aria-label="Pick target node on canvas"
        @click="emit('update:pickTarget', pickTarget === 'to' ? null : 'to')"
      />
      <ul v-if="toSuggestions.length" class="path-finder-bar__menu" role="listbox">
        <li
          v-for="s in toSuggestions"
          :key="s.id"
          role="option"
          class="path-finder-bar__option"
          @mousedown.prevent="pickSuggestion('to', s.id, s.label)"
        >
          <span class="path-finder-bar__opt-label">{{ s.label }}</span>
          <span class="path-finder-bar__opt-type">{{ typeLabel(s.type) }}</span>
        </li>
      </ul>
    </div>

    <ui5-button
      class="explore-header__find-btn"
      design="Emphasized"
      submits
      :disabled="loading || !fromText.trim() || !toText.trim()"
      @click="onSubmit"
    >
      {{ loading ? 'Finding…' : 'Find Path' }}
    </ui5-button>

    <ui5-button
      type="button"
      design="Transparent"
      @click="emit('clearPath')"
    >
      Clear
    </ui5-button>

    <ui5-button
      type="button"
      design="Transparent"
      icon="decline"
      aria-label="Close Path Finder"
      @click="emit('close')"
    />

    <span v-if="pickTarget" class="path-finder-bar__hint">
      Click any node on the canvas to set {{ pickTarget === 'from' ? 'Start (A)' : 'Target (B)' }}…
    </span>
    <span v-else-if="errorMsg" class="path-finder-bar__error" role="status">
      {{ errorMsg }}
    </span>
  </form>
</template>
