// app/explore/src/node-colors.ts
//
// SAP Horizon Morning (light) & Evening (dark) semantic color helpers for
// entity types, predicates, Topic Galaxies, PageRank authority, and user
// learning coverage (#3497).

import { ENTITY_META, PREDICATE_META } from './registry'
import type { ColorByMode, ExploreNode, HorizonTheme, NodeType, Predicate, UserCoverageState } from './types'

const GALAXY_PALETTE_LIGHT = [
  '#0070F2', '#5D36FF', '#07838F', '#188918', '#C35500',
  '#DF1278', '#A100C2', '#0057D2', '#256F3A', '#AA0808',
  '#046C7A', '#7800A4', '#A93E00', '#470CED', '#B81D65',
]

const GALAXY_PALETTE_DARK = [
  '#4DB1FF', '#9B7BFF', '#45E6D3', '#5DC122', '#FF9A3C',
  '#FF6EB4', '#E17BFF', '#73C2FF', '#72D66A', '#FF7B7B',
  '#2CE0BF', '#C97BFF', '#FFB464', '#B296FF', '#FF85BC',
]

// Backward-compatible map exports (Horizon light defaults)
export const NODE_COLORS: Record<NodeType, string> = Object.fromEntries(
  Object.values(ENTITY_META).map((m) => [m.type, m.colorLight]),
) as Record<NodeType, string>

export const EDGE_COLORS: Record<Predicate, string> = Object.fromEntries(
  Object.values(PREDICATE_META).map((m) => [m.predicate, m.colorLight]),
) as Record<Predicate, string>

function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function isDarkTheme(theme: HorizonTheme): boolean {
  return theme === 'sap_horizon_dark'
}

export function colorForNodeType(type: string, theme: HorizonTheme = 'sap_horizon'): string {
  const meta = ENTITY_META[type as NodeType]
  if (!meta) return isDarkTheme(theme) ? '#9EB2C5' : '#5B738B'
  return isDarkTheme(theme) ? meta.colorDark : meta.colorLight
}

export function edgeColorForPredicate(predicate: string, theme: HorizonTheme = 'sap_horizon'): string {
  const meta = PREDICATE_META[predicate as Predicate]
  if (!meta) return isDarkTheme(theme) ? '#788FA6' : '#8396A8'
  return isDarkTheme(theme) ? meta.colorDark : meta.colorLight
}

export function colorForCluster(slug: string | undefined, theme: HorizonTheme = 'sap_horizon'): string {
  if (!slug) return isDarkTheme(theme) ? '#6B7D8F' : '#9EB2C5'
  const palette = isDarkTheme(theme) ? GALAXY_PALETTE_DARK : GALAXY_PALETTE_LIGHT
  return palette[fnv1a(slug) % palette.length]
}

export function colorForRank(rank: number | undefined, theme: HorizonTheme = 'sap_horizon'): string {
  const r = typeof rank === 'number' && Number.isFinite(rank) ? Math.max(0, Math.min(1, rank)) : 0
  if (isDarkTheme(theme)) {
    if (r >= 0.75) return '#FF9A3C' // High authority: warm Horizon Mango
    if (r >= 0.45) return '#4DB1FF' // Mid-high: Horizon Blue
    if (r >= 0.2) return '#9B7BFF'  // Mid: Horizon Indigo
    return '#556B82'                // Low/unranked: muted slate
  }
  if (r >= 0.75) return '#C35500'
  if (r >= 0.45) return '#0070F2'
  if (r >= 0.2) return '#5D36FF'
  return '#9EB2C5'
}

export function colorForCoverage(
  node: ExploreNode,
  coverage: UserCoverageState,
  theme: HorizonTheme = 'sap_horizon',
): string {
  const dark = isDarkTheme(theme)
  if (node.type === 'concept') {
    const slug = node.slug.toLowerCase()
    if (coverage.learned.has(slug)) return dark ? '#5DC122' : '#188918' // Learned (Positive)
    if (coverage.partial.has(slug)) return dark ? '#FFB464' : '#E76500' // In Progress (Critical/Warning)
    return dark ? '#4A5F75' : '#B8C7D6'                                  // Unexplored
  }
  return dark ? '#3D4F61' : '#D1DCE6'
}

export function resolveNodeColor(
  node: ExploreNode,
  colorBy: ColorByMode,
  theme: HorizonTheme,
  coverage?: UserCoverageState,
): string {
  switch (colorBy) {
    case 'cluster':
      return colorForCluster(node.cluster, theme)
    case 'rank':
      return colorForRank(node.rank, theme)
    case 'coverage':
      return coverage ? colorForCoverage(node, coverage, theme) : colorForNodeType(node.type, theme)
    case 'type':
    default:
      return colorForNodeType(node.type, theme)
  }
}

export function mutedNodeColor(theme: HorizonTheme): string {
  return isDarkTheme(theme) ? '#26323F' : '#DCE4EC'
}

export function mutedEdgeColor(theme: HorizonTheme): string {
  return isDarkTheme(theme) ? '#1D2732' : '#E8EEF3'
}

export function highlightPathColor(theme: HorizonTheme): string {
  return isDarkTheme(theme) ? '#FFB464' : '#E76500'
}
