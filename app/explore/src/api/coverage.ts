// app/explore/src/api/coverage.ts
//
// Zero-wall user learning coverage client (#3497 Phase 4):
//   1. Probes GET /auth/user with credentials: 'include'.
//   2. Anonymous visitors get 401 { authenticated: false } — NEVER redirected.
//   3. Signed-in developers call GET /graph/conceptsForUser(userId='') to color
//      Concept nodes by Learned / In Progress / Unexplored.

export interface CoverageFetchResult {
  authenticated: boolean
  learned: Set<string>
  partial: Set<string>
}

export async function fetchUserCoverage(): Promise<CoverageFetchResult> {
  try {
    const authRes = await fetch('/auth/user', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!authRes.ok) {
      return { authenticated: false, learned: new Set(), partial: new Set() }
    }
    const authBody = (await authRes.json()) as { authenticated?: boolean }
    if (!authBody?.authenticated) {
      return { authenticated: false, learned: new Set(), partial: new Set() }
    }

    const covRes = await fetch(`/graph/conceptsForUser(userId='')`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!covRes.ok) {
      return { authenticated: true, learned: new Set(), partial: new Set() }
    }
    const covBody = (await covRes.json()) as {
      learned?: Array<{ slug?: string }>
      partial?: Array<{ slug?: string }>
    }
    const learned = new Set(
      (covBody?.learned || [])
        .map((c) => (c?.slug || '').toLowerCase())
        .filter(Boolean),
    )
    const partial = new Set(
      (covBody?.partial || [])
        .map((c) => (c?.slug || '').toLowerCase())
        .filter(Boolean),
    )
    return { authenticated: true, learned, partial }
  } catch {
    return { authenticated: false, learned: new Set(), partial: new Set() }
  }
}
