<script setup lang="ts">
import { computed, ref } from 'vue'
import { ENTITY_META, buildEntityUrl } from '../registry'
import { colorForCluster, colorForNodeType } from '../node-colors'
import type { ExploreEdge, ExploreNode, HorizonTheme, UserCoverageState } from '../types'

const props = defineProps<{
  nodes: readonly ExploreNode[]
  edges: readonly ExploreEdge[]
  selectedNodeId: string | null
  searchQuery: string
  coverage: UserCoverageState
  theme: HorizonTheme
}>()

const emit = defineEmits<{
  selectNode: [id: string]
  focusInGraph: [id: string]
}>()

type SortKey = 'label' | 'type' | 'cluster' | 'degree' | 'rank'
const sortKey = ref<SortKey>('rank')
const sortDir = ref<'asc' | 'desc'>('desc')
const pageSize = ref(100)

const degreeById = computed(() => {
  const m = new Map<string, number>()
  for (const e of props.edges) {
    m.set(e.s, (m.get(e.s) || 0) + 1)
    m.set(e.o, (m.get(e.o) || 0) + 1)
  }
  return m
})

const filteredAndSorted = computed(() => {
  const q = props.searchQuery.trim().toLowerCase()
  const base = q
    ? props.nodes.filter(
        (n) =>
          n.label.toLowerCase().includes(q) ||
          n.slug.toLowerCase().includes(q) ||
          (n.aliases && n.aliases.some((a) => a.toLowerCase().includes(q))),
      )
    : [...props.nodes]

  const dir = sortDir.value === 'asc' ? 1 : -1
  base.sort((a, b) => {
    switch (sortKey.value) {
      case 'label':
        return dir * a.label.localeCompare(b.label)
      case 'type':
        return dir * a.type.localeCompare(b.type)
      case 'cluster':
        return dir * (a.cluster || '').localeCompare(b.cluster || '')
      case 'degree':
        return dir * ((degreeById.value.get(a.id) || 0) - (degreeById.value.get(b.id) || 0))
      case 'rank':
      default:
        return dir * ((a.rank ?? -1) - (b.rank ?? -1)) || a.label.localeCompare(b.label)
    }
  })
  return base
})

const visibleRows = computed(() => filteredAndSorted.value.slice(0, pageSize.value))

function toggleSort(key: SortKey) {
  if (sortKey.value === key) {
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    sortKey.value = key
    sortDir.value = key === 'label' || key === 'type' || key === 'cluster' ? 'asc' : 'desc'
  }
}

function sortIndicator(key: SortKey): string {
  if (sortKey.value !== key) return ''
  return sortDir.value === 'asc' ? ' ▲' : ' ▼'
}

function coverageStatus(node: ExploreNode): 'learned' | 'partial' | null {
  if (!props.coverage.authenticated || node.type !== 'concept') return null
  const s = node.slug.toLowerCase()
  if (props.coverage.learned.has(s)) return 'learned'
  if (props.coverage.partial.has(s)) return 'partial'
  return null
}

function onRowKeydown(e: KeyboardEvent, id: string) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('selectNode', id)
  }
}
</script>

<template>
  <section
    class="explore-table-view"
    data-list-id="explore-table-view"
    aria-label="Knowledge graph accessible table view"
  >
    <div class="explore-table-view__bar">
      <span>Showing {{ visibleRows.length }} of {{ filteredAndSorted.length }} matching entities</span>
    </div>

    <div class="explore-table-view__scroll">
      <table class="explore-table">
        <thead>
          <tr>
            <th scope="col">
              <button type="button" class="explore-table__sort" @click="toggleSort('label')">
                Entity{{ sortIndicator('label') }}
              </button>
            </th>
            <th scope="col">
              <button type="button" class="explore-table__sort" @click="toggleSort('type')">
                Type{{ sortIndicator('type') }}
              </button>
            </th>
            <th scope="col">
              <button type="button" class="explore-table__sort" @click="toggleSort('cluster')">
                Topic Galaxy{{ sortIndicator('cluster') }}
              </button>
            </th>
            <th scope="col" class="is-num">
              <button type="button" class="explore-table__sort" @click="toggleSort('degree')">
                Links{{ sortIndicator('degree') }}
              </button>
            </th>
            <th scope="col" class="is-num">
              <button type="button" class="explore-table__sort" @click="toggleSort('rank')">
                Authority{{ sortIndicator('rank') }}
              </button>
            </th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="node in visibleRows"
            :key="node.id"
            tabindex="0"
            class="explore-table__row"
            :class="{ 'is-selected': selectedNodeId === node.id }"
            @click="emit('selectNode', node.id)"
            @keydown="onRowKeydown($event, node.id)"
          >
            <td>
              <div class="explore-table__entity">
                <span
                  class="explore-table__dot"
                  :style="{ backgroundColor: colorForNodeType(node.type, theme) }"
                />
                <span class="explore-table__name">{{ node.label }}</span>
                <span v-if="coverageStatus(node) === 'learned'" class="explore-table__cov is-learned">✓ Learned</span>
                <span v-else-if="coverageStatus(node) === 'partial'" class="explore-table__cov is-partial">◐ Partial</span>
              </div>
              <div v-if="node.aliases?.length" class="explore-table__aliases">
                {{ node.aliases.slice(0, 3).join(' · ') }}
              </div>
            </td>
            <td>
              <span class="explore-table__type-badge">
                {{ ENTITY_META[node.type]?.label || node.type }}
              </span>
            </td>
            <td>
              <span v-if="node.cluster" class="explore-table__cluster">
                <span
                  class="explore-table__dot"
                  :style="{ backgroundColor: colorForCluster(node.cluster, theme) }"
                />
                {{ node.cluster }}
              </span>
              <span v-else class="explore-table__muted">—</span>
            </td>
            <td class="is-num">{{ degreeById.get(node.id) || 0 }}</td>
            <td class="is-num">
              {{ typeof node.rank === 'number' ? `${Math.round(node.rank * 100)}%` : '—' }}
            </td>
            <td @click.stop>
              <div class="explore-table__actions">
                <ui5-button design="Transparent" @click="emit('focusInGraph', node.id)">
                  Focus
                </ui5-button>
                <a
                  v-if="buildEntityUrl(node.type, node.slug)"
                  class="explore-table__open"
                  :href="buildEntityUrl(node.type, node.slug)!"
                  :target="/^https?:\/\//i.test(buildEntityUrl(node.type, node.slug) || '') ? '_blank' : undefined"
                  rel="noopener noreferrer"
                >
                  Open →
                </a>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="filteredAndSorted.length > pageSize" class="explore-table-view__footer">
      <ui5-button design="Default" @click="pageSize += 100">
        Load 100 more ({{ filteredAndSorted.length - pageSize }} remaining)
      </ui5-button>
    </div>
  </section>
</template>
