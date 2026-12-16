// app/explore/src/api/node-detail.ts
//
// On-demand metadata client for GET /graph/node-detail?id=<short>:<slug> (#3497).

import type { NodeDetailResponse } from '../types'

const detailCache = new Map<string, NodeDetailResponse | null>()

export async function fetchNodeDetail(id: string): Promise<NodeDetailResponse | null> {
  if (!id) return null
  if (detailCache.has(id)) return detailCache.get(id) ?? null

  try {
    const res = await fetch(`/graph/node-detail?id=${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      detailCache.set(id, null)
      return null
    }
    const data = (await res.json()) as NodeDetailResponse
    detailCache.set(id, data)
    return data
  } catch {
    return null
  }
}

export function clearNodeDetailCache(): void {
  detailCache.clear()
}
