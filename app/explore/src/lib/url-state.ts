// app/explore/src/lib/url-state.ts
//
// Bidirectional URL query-param parser & serializer for /explore/ (#3497).
// Supports: ?focus=, ?cluster=, ?lens=, ?path=<from>,<to>, ?view=, ?color=.

import { LENS_BY_KEY, parseExploreNodeId } from '../registry'
import { parseFocusParam } from '../focus-param'
import type { ColorByMode, LensKey, ViewMode } from '../types'

const CLUSTER_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,120}$/
const VALID_VIEWS = new Set<ViewMode>(['galaxies', '2d', '3d', 'table'])
const VALID_COLORS = new Set<ColorByMode>(['type', 'cluster', 'rank', 'coverage'])

export interface ExploreUrlState {
  focus: string | null
  cluster: string | null
  lens: LensKey | null
  pathFrom: string | null
  pathTo: string | null
  view: ViewMode | null
  color: ColorByMode | null
}

function parsePathPart(raw: string): string | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  if (s.includes(':')) {
    const parsed = parseExploreNodeId(s)
    return parsed ? parsed.id : null
  }
  return /^[a-z0-9][a-z0-9-]{0,80}$/.test(s) ? s : null
}

export function readUrlState(search: string): ExploreUrlState {
  const params = new URLSearchParams(search || '')
  const focus = parseFocusParam(search || '')

  const rawCluster = (params.get('cluster') || '').trim().toLowerCase()
  const cluster = CLUSTER_SLUG_RE.test(rawCluster) ? rawCluster : null

  const rawLens = (params.get('lens') || '').trim().toLowerCase() as LensKey
  const lens = rawLens && LENS_BY_KEY[rawLens] ? rawLens : null

  let pathFrom: string | null = null
  let pathTo: string | null = null
  const rawPath = params.get('path') || ''
  if (rawPath.includes(',')) {
    const [a, b] = rawPath.split(',', 2)
    const pa = parsePathPart(a)
    const pb = parsePathPart(b)
    if (pa && pb && pa !== pb) {
      pathFrom = pa
      pathTo = pb
    }
  }

  const rawView = (params.get('view') || '').trim().toLowerCase() as ViewMode
  const view = VALID_VIEWS.has(rawView) ? rawView : null

  const rawColor = (params.get('color') || '').trim().toLowerCase() as ColorByMode
  const color = VALID_COLORS.has(rawColor) ? rawColor : null

  return { focus, cluster, lens, pathFrom, pathTo, view, color }
}

export function buildUrlSearch(state: Partial<ExploreUrlState>): string {
  const params = new URLSearchParams()
  if (state.lens && state.lens !== 'topic-galaxies') params.set('lens', state.lens)
  if (state.cluster) params.set('cluster', state.cluster)
  if (state.focus) params.set('focus', state.focus)
  if (state.pathFrom && state.pathTo) params.set('path', `${state.pathFrom},${state.pathTo}`)
  if (state.view && state.view !== 'galaxies' && state.view !== '2d') params.set('view', state.view)
  if (state.color && state.color !== 'type') params.set('color', state.color)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export function syncUrlState(state: Partial<ExploreUrlState>): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  const search = buildUrlSearch(state)
  const nextUrl = `${window.location.pathname}${search}${window.location.hash || ''}`
  try {
    window.history.replaceState(null, '', nextUrl)
  } catch {
    /* ignore security errors in sandboxed frames */
  }
}
