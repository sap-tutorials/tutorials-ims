// app/explore/src/components/threed-graph-data.ts
//
// Pure data transformer for lazy ThreeDGraph.vue (#2517, #3497).
// Supports all 19 entity types, 21 predicates, Horizon light/dark themes,
// Color-By modes, and active connected path highlighting.

import {
  edgeColorForPredicate,
  highlightPathColor,
  mutedEdgeColor,
  mutedNodeColor,
  resolveNodeColor,
} from '../node-colors'
import type {
  ColorByMode,
  ExploreEdge,
  ExploreNode,
  HorizonTheme,
  PathResult,
  UserCoverageState,
} from '../types'

export interface ThreeDNode {
  id: string
  label: string
  type: string
  slug: string
  color: string
  val: number
  isPath?: boolean
  isSelected?: boolean
}

export interface ThreeDLink {
  source: string
  target: string
  predicate: string
  color: string
  particles: number
  width: number
}

export interface ThreeDGraphData {
  nodes: ThreeDNode[]
  links: ThreeDLink[]
}

export interface ToGraphDataOpts {
  theme?: HorizonTheme
  colorBy?: ColorByMode
  coverage?: UserCoverageState
  selectedNodeId?: string | null
  activePath?: PathResult | null
}

export function toGraphData(
  nodes: readonly ExploreNode[],
  edges: readonly ExploreEdge[],
  opts: ToGraphDataOpts = {},
): ThreeDGraphData {
  const theme: HorizonTheme = opts.theme || 'sap_horizon'
  const colorBy: ColorByMode = opts.colorBy || 'type'

  const nodeIds = new Set(nodes.map((n) => n.id))
  const degree = new Map<string, number>()
  const validEdges: ExploreEdge[] = []

  for (const e of edges) {
    if (!nodeIds.has(e.s) || !nodeIds.has(e.o)) continue
    validEdges.push(e)
    degree.set(e.s, (degree.get(e.s) || 0) + 1)
    degree.set(e.o, (degree.get(e.o) || 0) + 1)
  }

  const pathVerts = new Set<string>(opts.activePath?.vertices?.map((v) => v.id) || [])
  const pathPairs = new Set<string>()
  if (opts.activePath) {
    for (const e of opts.activePath.edges || []) {
      pathPairs.add(`${e.s}|${e.o}`)
      pathPairs.add(`${e.o}|${e.s}`)
    }
    const vs = opts.activePath.vertices
    for (let i = 0; i < vs.length - 1; i++) {
      pathPairs.add(`${vs[i].id}|${vs[i + 1].id}`)
      pathPairs.add(`${vs[i + 1].id}|${vs[i].id}`)
    }
  }
  const hasPath = pathVerts.size > 0

  const outNodes: ThreeDNode[] = nodes.map((n) => {
    const deg = degree.get(n.id) || 0
    const val = typeof n.rank === 'number' ? 1 + n.rank * 10 : 1 + deg
    const isPath = pathVerts.has(n.id)
    const isSelected = opts.selectedNodeId === n.id
    let color = resolveNodeColor(n, colorBy, theme, opts.coverage)
    if (hasPath) {
      color = isPath ? highlightPathColor(theme) : mutedNodeColor(theme)
    }
    return {
      id: n.id,
      label: n.label,
      type: n.type,
      slug: n.slug,
      color,
      val: isPath || isSelected ? val * 1.4 : val,
      isPath,
      isSelected,
    }
  })

  const outLinks: ThreeDLink[] = validEdges.map((e) => {
    const pred = String(e.p)
    const onPath = pathPairs.has(`${e.s}|${e.o}`)
    let color = edgeColorForPredicate(pred, theme)
    let particles = pred === 'requires' || pred === 'teaches' ? 2 : 0
    let width = 1

    if (hasPath) {
      if (onPath) {
        color = highlightPathColor(theme)
        particles = 4
        width = 3
      } else {
        color = mutedEdgeColor(theme)
        particles = 0
        width = 0.4
      }
    }

    return {
      source: e.s,
      target: e.o,
      predicate: pred,
      color,
      particles,
      width,
    }
  })

  return { nodes: outNodes, links: outLinks }
}
