// app/explore/src/lib/deterministic-layout.ts
//
// Deterministic polar cluster-centroid seeding for Sigma.js graphs (#3497).
// NEVER calls Math.random() — guarantees stable, repeatable initial layouts
// across reloads and filter changes before WebWorker ForceAtlas2 refinement.

import type { ExploreNode, GalaxyNode } from '../types'

export interface Point2D {
  x: number
  y: number
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Deterministic unit float in [0, 1) from string key + salt. */
function hashUnit(key: string, salt: number): number {
  const h = fnv1a(`${key}#${salt}`)
  return (h % 1_000_000) / 1_000_000
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/**
 * Compute deterministic positions for Topic Galaxy super-nodes in a balanced
 * golden-angle spiral ordered by descending weight (largest galaxies near center).
 */
export function computeGalaxyPositions(galaxies: readonly GalaxyNode[]): Map<string, Point2D> {
  const out = new Map<string, Point2D>()
  const sorted = [...galaxies].sort((a, b) => {
    const wa = a.memberCount + a.tutorialCount
    const wb = b.memberCount + b.tutorialCount
    if (wb !== wa) return wb - wa
    return a.slug.localeCompare(b.slug)
  })
  const spacing = 18
  for (let i = 0; i < sorted.length; i++) {
    const r = spacing * Math.sqrt(i + 0.6)
    const theta = i * GOLDEN_ANGLE
    out.set(sorted[i].id, {
      x: Number((r * Math.cos(theta)).toFixed(4)),
      y: Number((r * Math.sin(theta)).toFixed(4)),
    })
  }
  return out
}

/**
 * Compute deterministic initial coordinates for node-level graphs seeded around
 * each node's Louvain Topic Galaxy centroid + deterministic polar jitter.
 * Nodes without a cluster are placed cleanly in a type-grouped outer ring.
 */
export function computeClusterSeededPositions(
  nodes: readonly ExploreNode[],
  galaxies: readonly GalaxyNode[] = [],
): Map<string, Point2D> {
  const out = new Map<string, Point2D>()

  // Build deterministic cluster centroids (prefer known galaxy order, plus any extra clusters on nodes)
  const clusterSlugs = new Set<string>(galaxies.map((g) => g.slug))
  for (const n of nodes) {
    if (n.cluster) clusterSlugs.add(n.cluster)
  }
  const sortedClusters = [...clusterSlugs].sort()
  const clusterCentroids = new Map<string, Point2D>()
  const clusterRingScale = Math.max(40, Math.sqrt(Math.max(1, sortedClusters.length)) * 22)

  for (let i = 0; i < sortedClusters.length; i++) {
    const r = clusterRingScale * Math.sqrt((i + 1) / Math.max(1, sortedClusters.length))
    const theta = i * GOLDEN_ANGLE
    clusterCentroids.set(sortedClusters[i], {
      x: r * Math.cos(theta),
      y: r * Math.sin(theta),
    })
  }

  // Group nodes by type for deterministic outer-ring fallback when unclustered
  const outerRadius = clusterRingScale * 1.25
  const typeIndex = new Map<string, number>()

  for (const n of nodes) {
    const angle = hashUnit(n.id, 1) * Math.PI * 2
    const radial = Math.sqrt(hashUnit(n.id, 2)) // uniform area distribution in disc

    if (n.cluster && clusterCentroids.has(n.cluster)) {
      const c = clusterCentroids.get(n.cluster)!
      // Higher-rank concepts sit closer to the cluster centroid
      const spread = n.type === 'concept' ? 14 : 24
      const rankPull = typeof n.rank === 'number' ? 1 - 0.45 * Math.min(1, n.rank) : 1
      const r = radial * spread * rankPull
      out.set(n.id, {
        x: Number((c.x + r * Math.cos(angle)).toFixed(4)),
        y: Number((c.y + r * Math.sin(angle)).toFixed(4)),
      })
    } else {
      if (!typeIndex.has(n.type)) typeIndex.set(n.type, typeIndex.size)
      const tIdx = typeIndex.get(n.type)!
      const baseAngle = (tIdx * GOLDEN_ANGLE) % (Math.PI * 2)
      const jitterAngle = (hashUnit(n.id, 3) - 0.5) * 0.45
      const r = outerRadius + radial * 26
      out.set(n.id, {
        x: Number((r * Math.cos(baseAngle + jitterAngle)).toFixed(4)),
        y: Number((r * Math.sin(baseAngle + jitterAngle)).toFixed(4)),
      })
    }
  }

  return out
}
