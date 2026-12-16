// app/explore/src/lib/search-index.ts
//
// Fast client-side Omnibox search across all 19 entity types (label, slug,
// Naming Center aliases) + Topic Galaxies (#3497 Phase 3).

import type { ExploreNode, GalaxyNode } from '../types'

export interface SearchHit {
  kind: 'node' | 'galaxy'
  id: string
  label: string
  slug: string
  type: string
  cluster?: string
  matchedAlias?: string
  score: number
}

export function searchExploreItems(
  query: string,
  nodes: readonly ExploreNode[],
  galaxies: readonly GalaxyNode[],
  limit = 16,
): SearchHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []

  const hits: SearchHit[] = []

  for (const g of galaxies) {
    const labelL = g.label.toLowerCase()
    const slugL = g.slug.toLowerCase()
    let score = 0
    if (labelL === q || slugL === q) score = 120
    else if (labelL.startsWith(q) || slugL.startsWith(q)) score = 95
    else if (labelL.includes(q) || slugL.includes(q)) score = 70
    else if (g.topConcepts.some((c) => c.name.toLowerCase().includes(q))) score = 52

    if (score > 0) {
      hits.push({
        kind: 'galaxy',
        id: g.id,
        label: g.label,
        slug: g.slug,
        type: 'cluster',
        score,
      })
    }
  }

  for (const n of nodes) {
    const labelL = n.label.toLowerCase()
    const slugL = n.slug.toLowerCase()
    let score = 0
    let matchedAlias: string | undefined

    if (labelL === q || slugL === q || n.id.toLowerCase() === q) {
      score = 115
    } else if (labelL.startsWith(q)) {
      score = 92
    } else if (slugL.startsWith(q)) {
      score = 84
    } else if (n.aliases && n.aliases.length > 0) {
      const exactAlias = n.aliases.find((a) => a.toLowerCase() === q)
      const prefixAlias = !exactAlias && n.aliases.find((a) => a.toLowerCase().startsWith(q))
      const subAlias = !exactAlias && !prefixAlias && n.aliases.find((a) => a.toLowerCase().includes(q))
      if (exactAlias) {
        score = 105
        matchedAlias = exactAlias
      } else if (prefixAlias) {
        score = 88
        matchedAlias = prefixAlias
      } else if (subAlias) {
        score = 66
        matchedAlias = subAlias
      }
    }

    if (score === 0 && labelL.includes(q)) {
      score = 64
    } else if (score === 0 && slugL.includes(q)) {
      score = 54
    }

    if (score > 0) {
      // Slight boost for Concepts & Tutorials and higher PageRank authority
      if (n.type === 'concept') score += 6
      else if (n.type === 'tutorial') score += 3
      if (typeof n.rank === 'number') score += n.rank * 8

      hits.push({
        kind: 'node',
        id: n.id,
        label: n.label,
        slug: n.slug,
        type: n.type,
        cluster: n.cluster,
        matchedAlias,
        score,
      })
    }
  }

  hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
  return hits.slice(0, limit)
}
