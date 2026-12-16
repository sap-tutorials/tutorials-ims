// app/explore/src/api/path.ts
//
// Client for GET /graph/path?from=<idOrSlug>&to=<idOrSlug> (#3497).

import type { PathResult } from '../types'

export async function fetchPath(from: string, to: string): Promise<PathResult | null> {
  const f = from.trim()
  const t = to.trim()
  if (!f || !t || f === t) return null
  const url = `/graph/path?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (res.status === 404 || res.status === 400) return null
  if (!res.ok) throw new Error(`Path lookup failed (${res.status})`)
  const data = (await res.json()) as Partial<PathResult>
  const vertices = Array.isArray(data.vertices) ? data.vertices : []
  const edges = Array.isArray(data.edges) ? data.edges : []
  const steps = Array.isArray(data.steps) ? data.steps : []
  if (vertices.length === 0 && steps.length === 0) return null
  return {
    from: data.from || f,
    to: data.to || t,
    engine: data.engine || 'v1',
    vertices,
    edges,
    steps,
  }
}
