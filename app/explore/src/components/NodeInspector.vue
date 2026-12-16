<script setup lang="ts">
import { computed, ref } from 'vue'
import { ENTITY_META, PREDICATE_META, buildEntityUrl, buildOntologyLinks } from '../registry'
import { colorForCluster, colorForNodeType } from '../node-colors'
import { emitExploreEvent } from '../composables/useTelemetry'
import type { NeighborGroup } from '../composables/useSelectedNode'
import type {
  ExploreNode,
  GalaxyNode,
  HorizonTheme,
  NodeDetailResponse,
  Predicate,
  UserCoverageState,
} from '../types'

const props = defineProps<{
  selectedNode: ExploreNode | null
  selectedGalaxy: GalaxyNode | null
  detail: NodeDetailResponse | null
  detailLoading: boolean
  neighborGroups: readonly NeighborGroup[]
  totalConnections: number
  historyNodes: readonly ExploreNode[]
  coverage: UserCoverageState
  theme: HorizonTheme
  isMobile: boolean
  isolateHops: 0 | 1 | 2
  isolateCenterId: string | null
}>()

const emit = defineEmits<{
  close: []
  hopToNode: [id: string]
  hopToGalaxy: [id: string]
  drillIntoGalaxy: [slug: string]
  scopeCluster: [slug: string]
  startPathFrom: [id: string]
  endPathAt: [id: string]
  isolate: [id: string, hops: 0 | 1 | 2]
}>()

const activeTab = ref<'overview' | 'connections' | 'context'>('overview')
const sheetExpanded = ref(true)

const nodeUrl = computed(() => {
  if (!props.selectedNode) return null
  return props.detail?.url || buildEntityUrl(props.selectedNode.type, props.selectedNode.slug)
})

const isExternal = computed(() =>
  Boolean(props.detail?.isExternalUrl || (nodeUrl.value && /^https?:\/\//i.test(nodeUrl.value))),
)

const ontologyLinks = computed(() => {
  if (!props.selectedNode) return null
  return props.detail?.ontology || buildOntologyLinks(props.selectedNode.type, props.selectedNode.slug)
})

const displayAliases = computed<string[]>(() => {
  const fromDetail = props.detail?.aliases || []
  const fromNode = props.selectedNode?.aliases || []
  return [...new Set([...fromDetail, ...fromNode])]
})

const coverageBadge = computed<'learned' | 'partial' | null>(() => {
  const n = props.selectedNode
  if (!n || n.type !== 'concept' || !props.coverage.authenticated) return null
  const s = n.slug.toLowerCase()
  if (props.coverage.learned.has(s)) return 'learned'
  if (props.coverage.partial.has(s)) return 'partial'
  return null
})

const rankPercentileLabel = computed(() => {
  const r = props.selectedNode?.rank
  if (typeof r !== 'number' || !Number.isFinite(r)) return null
  const topPct = Math.max(1, Math.round((1 - Math.min(1, r)) * 100))
  return `Top ${topPct}% PageRank`
})

const isIsolatedHere = computed(
  () => Boolean(props.selectedNode && props.isolateCenterId === props.selectedNode.id && props.isolateHops > 0),
)

function groupHeading(g: NeighborGroup): string {
  const meta = PREDICATE_META[g.predicate as Predicate]
  if (!meta) return g.predicate
  return g.direction === 'out' ? meta.label : meta.inverseLabel
}

function onOutboundClick() {
  if (!props.selectedNode || !nodeUrl.value) return
  emitExploreEvent('kg.explore.node_navigated', {
    nodeId: props.selectedNode.id,
    nodeType: props.selectedNode.type,
    targetUrl: nodeUrl.value,
  })
}

function onTabSelect(e: CustomEvent<{ tab?: HTMLElement }>) {
  const key = e.detail?.tab?.getAttribute('data-tab') as 'overview' | 'connections' | 'context' | undefined
  if (key) activeTab.value = key
}

const metaEntries = computed(() => {
  const m = props.detail?.meta
  if (!m) return []
  return Object.entries(m)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => ({
      key: k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
      value: String(v),
    }))
})
</script>

<template>
  <aside
    v-if="selectedNode || selectedGalaxy"
    class="node-detail node-inspector"
    :class="{
      'node-inspector--mobile': isMobile,
      'node-inspector--collapsed': isMobile && !sheetExpanded,
    }"
    data-panel-id="explore-inspector"
    aria-label="Knowledge graph inspector"
  >
    <!-- Mobile drag handle -->
    <button
      v-if="isMobile"
      type="button"
      class="node-inspector__sheet-handle"
      :aria-label="sheetExpanded ? 'Collapse inspector sheet' : 'Expand inspector sheet'"
      @click="sheetExpanded = !sheetExpanded"
    >
      <span class="node-inspector__sheet-pill" />
    </button>

    <!-- ── GALAXY INSPECTOR ──────────────────────────────────────────── -->
    <div v-if="selectedGalaxy" class="node-inspector__body">
      <div class="node-inspector__head">
        <div class="node-inspector__badges">
          <span
            class="node-inspector__type-pill"
            :style="{ backgroundColor: colorForCluster(selectedGalaxy.slug, theme) }"
          >
            Topic Galaxy
          </span>
          <span class="node-inspector__stat-pill">
            {{ selectedGalaxy.memberCount }} concepts · {{ selectedGalaxy.tutorialCount }} tutorials
          </span>
        </div>
        <ui5-button
          design="Transparent"
          icon="decline"
          aria-label="Close inspector"
          @click="emit('close')"
        />
      </div>

      <h2 class="node-inspector__title">{{ selectedGalaxy.label }}</h2>

      <p v-if="selectedGalaxy.rationale" class="node-inspector__summary">
        {{ selectedGalaxy.rationale }}
      </p>

      <div class="node-inspector__cta-row">
        <ui5-button
          design="Emphasized"
          icon="search"
          @click="emit('drillIntoGalaxy', selectedGalaxy.slug)"
        >
          Zoom into Galaxy
        </ui5-button>
        <a
          class="node-inspector__link-btn"
          :href="`/topics/${encodeURIComponent(selectedGalaxy.slug)}/`"
        >
          Topic Page →
        </a>
      </div>

      <section v-if="selectedGalaxy.concepts.length || selectedGalaxy.topConcepts.length" class="node-inspector__section">
        <h3 class="node-inspector__section-title">Learning Spine Concepts</h3>
        <ul class="node-inspector__rel-list">
          <li
            v-for="c in (selectedGalaxy.concepts.length ? selectedGalaxy.concepts : selectedGalaxy.topConcepts)"
            :key="c.slug"
          >
            <button
              type="button"
              class="node-inspector__neighbor-btn"
              @click="emit('hopToNode', `c:${c.slug}`)"
            >
              <span
                class="node-inspector__dot"
                :style="{ backgroundColor: colorForNodeType('concept', theme) }"
              />
              <span class="node-inspector__neighbor-label">{{ c.name }}</span>
              <span class="node-inspector__neighbor-type">Concept</span>
            </button>
          </li>
        </ul>
      </section>

      <section v-if="selectedGalaxy.peers.length" class="node-inspector__section">
        <h3 class="node-inspector__section-title">Connected Peer Galaxies</h3>
        <div class="node-inspector__chip-list">
          <button
            v-for="peer in selectedGalaxy.peers"
            :key="peer.slug"
            type="button"
            class="node-inspector__chip-btn"
            @click="emit('hopToGalaxy', `cl:${peer.slug}`)"
          >
            <span
              class="node-inspector__dot"
              :style="{ backgroundColor: colorForCluster(peer.slug, theme) }"
            />
            <span>{{ peer.label }}</span>
            <span class="node-inspector__chip-count">{{ peer.weight }}</span>
          </button>
        </div>
      </section>
    </div>

    <!-- ── NODE INSPECTOR ────────────────────────────────────────────── -->
    <div v-else-if="selectedNode" class="node-inspector__body">
      <!-- Traversal Breadcrumb Trail -->
      <nav v-if="historyNodes.length > 1" class="node-inspector__trail" aria-label="Exploration trail">
        <template v-for="(hn, idx) in historyNodes" :key="hn.id">
          <button
            type="button"
            class="node-inspector__trail-item"
            :class="{ 'is-current': hn.id === selectedNode.id }"
            @click="emit('hopToNode', hn.id)"
          >
            {{ hn.label }}
          </button>
          <span v-if="idx < historyNodes.length - 1" class="node-inspector__trail-sep" aria-hidden="true">›</span>
        </template>
      </nav>

      <div class="node-inspector__head">
        <div class="node-inspector__badges">
          <span
            class="node-inspector__type-pill"
            :style="{ backgroundColor: colorForNodeType(selectedNode.type, theme) }"
          >
            {{ ENTITY_META[selectedNode.type]?.label || selectedNode.type }}
          </span>
          <button
            v-if="detail?.cluster || selectedNode.cluster"
            type="button"
            class="node-inspector__galaxy-pill"
            title="Scope graph to this Topic Galaxy"
            @click="emit('scopeCluster', (detail?.cluster?.slug || selectedNode.cluster)!)"
          >
            {{ detail?.cluster?.label || selectedNode.cluster }}
          </button>
        </div>
        <ui5-button
          design="Transparent"
          icon="decline"
          aria-label="Close inspector"
          @click="emit('close')"
        />
      </div>

      <h2 class="node-inspector__title">{{ detail?.label || selectedNode.label }}</h2>

      <div class="node-inspector__metrics">
        <span v-if="rankPercentileLabel" class="node-inspector__metric">{{ rankPercentileLabel }}</span>
        <span v-if="coverageBadge === 'learned'" class="node-inspector__coverage is-learned">✓ Learned</span>
        <span v-else-if="coverageBadge === 'partial'" class="node-inspector__coverage is-partial">◐ In Progress</span>
        <span class="node-inspector__metric">{{ totalConnections }} connections</span>
      </div>

      <ui5-tabcontainer
        class="node-inspector__tabs"
        collapsed
        fixed
        @tab-select="onTabSelect"
      >
        <ui5-tab data-tab="overview" text="Overview" :selected="activeTab === 'overview'" />
        <ui5-tab
          data-tab="connections"
          :text="`Connections (${totalConnections})`"
          :selected="activeTab === 'connections'"
        />
        <ui5-tab data-tab="context" text="Ontology & Path" :selected="activeTab === 'context'" />
      </ui5-tabcontainer>

      <!-- TAB 1: OVERVIEW -->
      <div v-if="activeTab === 'overview'" class="node-inspector__tab-body">
        <p v-if="detailLoading" class="node-inspector__loading">Loading details…</p>
        <p v-else-if="detail?.summary" class="node-inspector__summary">{{ detail.summary }}</p>

        <div v-if="displayAliases.length" class="node-inspector__aliases">
          <span class="node-inspector__aliases-label">Aliases:</span>
          <span v-for="al in displayAliases" :key="al" class="node-inspector__alias-chip">{{ al }}</span>
        </div>

        <!-- Naming Center approved metadata card (#3480 — strictly public columns) -->
        <div v-if="detail?.naming" class="node-inspector__naming-card">
          <div class="node-inspector__naming-head">SAP Naming Center</div>
          <dl class="node-inspector__dl">
            <template v-if="detail.naming.canonicalName">
              <dt>Canonical Name</dt>
              <dd>{{ detail.naming.canonicalName }}</dd>
            </template>
            <template v-if="detail.naming.approvedAbbreviation">
              <dt>Abbreviation</dt>
              <dd>{{ detail.naming.approvedAbbreviation }}</dd>
            </template>
            <template v-if="detail.naming.productCategory">
              <dt>Portfolio Category</dt>
              <dd>{{ detail.naming.productCategory }}</dd>
            </template>
            <template v-if="detail.naming.formerlyKnownAs.length">
              <dt>Formerly Known As</dt>
              <dd>{{ detail.naming.formerlyKnownAs.join(', ') }}</dd>
            </template>
          </dl>
        </div>

        <dl v-if="metaEntries.length" class="node-inspector__dl">
          <template v-for="entry in metaEntries" :key="entry.key">
            <dt>{{ entry.key }}</dt>
            <dd>{{ entry.value }}</dd>
          </template>
        </dl>

        <!-- Primary outbound CTA (works for ALL 19 entity types!) -->
        <div class="node-inspector__cta-row">
          <a
            v-if="nodeUrl"
            class="node-inspector__primary-link"
            :href="nodeUrl"
            :target="isExternal ? '_blank' : undefined"
            :rel="isExternal ? 'noopener noreferrer' : undefined"
            @click="onOutboundClick"
          >
            Open {{ ENTITY_META[selectedNode.type]?.label || 'Item' }} Page {{ isExternal ? '↗' : '→' }}
          </a>
        </div>

        <!-- Graph Actions -->
        <div class="node-inspector__actions-grid">
          <ui5-button design="Default" icon="flight" @click="emit('startPathFrom', selectedNode.id)">
            Start Path
          </ui5-button>
          <ui5-button design="Default" icon="arrow-right" @click="emit('endPathAt', selectedNode.id)">
            Path to Here
          </ui5-button>
          <ui5-button
            :design="isIsolatedHere && isolateHops === 1 ? 'Emphasized' : 'Default'"
            @click="emit('isolate', selectedNode.id, isIsolatedHere && isolateHops === 1 ? 0 : 1)"
          >
            {{ isIsolatedHere && isolateHops === 1 ? 'Show Full' : 'Isolate 1-Hop' }}
          </ui5-button>
          <ui5-button
            :design="isIsolatedHere && isolateHops === 2 ? 'Emphasized' : 'Default'"
            @click="emit('isolate', selectedNode.id, isIsolatedHere && isolateHops === 2 ? 0 : 2)"
          >
            {{ isIsolatedHere && isolateHops === 2 ? 'Show Full' : 'Isolate 2-Hop' }}
          </ui5-button>
        </div>

        <!-- Quick top-connections preview right in Overview -->
        <section v-if="neighborGroups.length" class="node-inspector__section">
          <h3 class="node-inspector__section-title">Direct Relationships</h3>
          <div v-for="group in neighborGroups.slice(0, 3)" :key="`${group.direction}-${group.predicate}`" class="node-inspector__rel-group">
            <h4 class="node-inspector__rel-title">
              {{ groupHeading(group) }} ({{ group.items.length }})
            </h4>
            <ul class="node-inspector__rel-list">
              <li v-for="nb in group.items.slice(0, 5)" :key="nb.id">
                <button
                  type="button"
                  class="node-inspector__neighbor-btn"
                  @click="emit('hopToNode', nb.id)"
                >
                  <span
                    class="node-inspector__dot"
                    :style="{ backgroundColor: colorForNodeType(nb.type, theme) }"
                  />
                  <span class="node-inspector__neighbor-label">{{ nb.label }}</span>
                  <span class="node-inspector__neighbor-type">{{ ENTITY_META[nb.type]?.label || nb.type }}</span>
                </button>
              </li>
            </ul>
          </div>
          <ui5-button
            v-if="neighborGroups.length > 3 || totalConnections > 12"
            design="Transparent"
            @click="activeTab = 'connections'"
          >
            View all {{ totalConnections }} connections →
          </ui5-button>
        </section>
      </div>

      <!-- TAB 2: ALL CONNECTIONS (clickable neighbor hop lists) -->
      <div v-else-if="activeTab === 'connections'" class="node-inspector__tab-body">
        <p v-if="neighborGroups.length === 0" class="node-inspector__empty">
          No visible connections in the current graph payload.
        </p>
        <section
          v-for="group in neighborGroups"
          :key="`${group.direction}-${group.predicate}`"
          class="node-inspector__rel-group"
        >
          <h3 class="node-inspector__rel-title">
            {{ groupHeading(group) }} ({{ group.items.length }})
          </h3>
          <ul class="node-inspector__rel-list">
            <li v-for="nb in group.items" :key="nb.id">
              <button
                type="button"
                class="node-inspector__neighbor-btn"
                @click="emit('hopToNode', nb.id)"
              >
                <span
                  class="node-inspector__dot"
                  :style="{ backgroundColor: colorForNodeType(nb.type, theme) }"
                />
                <span class="node-inspector__neighbor-label">{{ nb.label }}</span>
                <span class="node-inspector__neighbor-type">{{ ENTITY_META[nb.type]?.label || nb.type }}</span>
              </button>
            </li>
          </ul>
        </section>
      </div>

      <!-- TAB 3: ONTOLOGY & SPARQL DEEP-LINKS -->
      <div v-else class="node-inspector__tab-body">
        <section v-if="ontologyLinks" class="node-inspector__section">
          <h3 class="node-inspector__section-title">Knowledge Graph Schema</h3>
          <p class="node-inspector__summary">
            Class <code>{{ ontologyLinks.classIri }}</code> · ID <code>{{ selectedNode.id }}</code>
          </p>
          <div class="node-inspector__stack-links">
            <a class="node-inspector__link-btn" :href="ontologyLinks.studioUrl">
              View Class in Ontology Studio ↗
            </a>
            <a class="node-inspector__link-btn" :href="ontologyLinks.sparqlUrl">
              Query in SPARQL Scratchpad ↗
            </a>
          </div>
        </section>
      </div>
    </div>
  </aside>
</template>
