import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CatalogTutorialMeta, CategoryMeta, Mission, MissionHierarchy, StandaloneGroup } from './types.js'

/**
 * Shape of one entry in /build/catalog's `featured` array. Matches the
 * server-side `resolveFeatured()` output in srv/lib/build-catalog.js.
 * Top-6 by FeaturedTasks.featuredOrder, resolved across mission/group/
 * tutorial taskTypes. Consumed by scripts/fetch-tutorials.ts to curate
 * the homepage hp-teaser band (issue #739).
 */
export interface BrowseFeaturedEntry {
  type: 'mission' | 'group' | 'tutorial'
  slug: string
  title: string
  description: string
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const CACHE_FILE = join(__dirname, '..', '..', '.tutorial-cache', 'cap-catalog.json')
const CACHE_TTL_MS = 24 * 60 * 60 * 1000

interface CapCacheData {
  timestamp: number
  missions: Mission[]
  hierarchies: MissionHierarchy[]
  standaloneGroups?: StandaloneGroup[]     // optional — older caches won't have it
  categories?: CategoryMeta[]              // optional — older caches won't have it
  tutorialMetas?: CatalogTutorialMeta[]    // optional — older caches won't have it
  featured?: BrowseFeaturedEntry[]         // optional — pre-#739 caches won't have it
}

export function loadCapCache(): CapCacheData | null {
  if (!existsSync(CACHE_FILE)) return null
  try {
    const data: CapCacheData = JSON.parse(readFileSync(CACHE_FILE, 'utf-8'))
    if (Date.now() - data.timestamp > CACHE_TTL_MS) return null
    // Treat caches missing the new field as stale to force refetch.
    if (!Array.isArray(data.standaloneGroups)) return null
    if (!Array.isArray(data.featured)) return null
    if (!Array.isArray(data.tutorialMetas)) return null
    if (data.tutorialMetas.length > 0 && !data.tutorialMetas.some(m => typeof m.visibility === 'string')) return null
    return data
  } catch {
    return null
  }
}

export function saveCapCache(
  missions: Mission[],
  hierarchies: MissionHierarchy[],
  standaloneGroups: StandaloneGroup[],
  categories: CategoryMeta[] = [],
  tutorialMetas: CatalogTutorialMeta[] = [],
  featured: BrowseFeaturedEntry[] = [],
): void {
  mkdirSync(dirname(CACHE_FILE), { recursive: true })
  const data: CapCacheData = { timestamp: Date.now(), missions, hierarchies, standaloneGroups, categories, tutorialMetas, featured }
  writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8')
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504])

export interface FetchRetryOptions {
  /** Total attempts including the initial request (default: 3). */
  maxAttempts?: number
  /** Base backoff delay in ms; attempt N waits `baseDelayMs * N` (default: 1000). */
  baseDelayMs?: number
  /** Optional log label used for retry warnings. */
  label?: string
}

/**
 * Fetch a CAP build endpoint with bounded retries on transient gateway errors
 * (429 / 502 / 503 / 504) and network failures so a single restarting CF
 * instance does not abort CI jobs like `content-drift-check.yml`.
 */
export async function fetchCapWithRetry(
  url: string,
  init?: RequestInit,
  opts: FetchRetryOptions = {},
): Promise<Response> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3)
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? 1000)
  const label = opts.label ?? 'cap.fetch'

  let lastError: unknown
  let lastResponse: Response | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init)
      if (res.ok || !RETRYABLE_HTTP_STATUSES.has(res.status) || attempt === maxAttempts) {
        return res
      }
      lastResponse = res
      const delayMs = baseDelayMs * attempt
      console.warn(
        `[${label}] ${url} returned ${res.status} ${res.statusText} ` +
        `(attempt ${attempt}/${maxAttempts}) — retrying in ${delayMs}ms`,
      )
      if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs))
    } catch (err) {
      lastError = err
      if (attempt === maxAttempts) throw err
      const delayMs = baseDelayMs * attempt
      console.warn(
        `[${label}] ${url} failed (${err instanceof Error ? err.message : err}) ` +
        `(attempt ${attempt}/${maxAttempts}) — retrying in ${delayMs}ms`,
      )
      if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs))
    }
  }

  if (lastResponse) return lastResponse
  throw lastError
}

export async function fetchBuildCatalog(
  baseUrl: string,
  retryOpts?: FetchRetryOptions,
): Promise<{
  missions: Mission[]
  hierarchies: MissionHierarchy[]
  standaloneGroups: StandaloneGroup[]
  categories: CategoryMeta[]
  tutorialMetas: CatalogTutorialMeta[]
  featured: BrowseFeaturedEntry[]
}> {
  const url = `${baseUrl}/build/catalog`
  const apiKey = process.env.CONTENT_API_KEY
  const res = await fetchCapWithRetry(
    url,
    {
      headers: {
        'Accept': 'application/json',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
      },
    },
    { label: 'cap.fetchBuildCatalog', ...retryOpts },
  )

  if (!res.ok) {
    throw new Error(`CAP build catalog failed: ${res.status} ${res.statusText}`)
  }

  const data = await res.json() as {
    missions: Mission[]
    hierarchies: MissionHierarchy[]
    standaloneGroups?: StandaloneGroup[]
    categories?: CategoryMeta[]
    tutorials?: Array<{ slug: string; title?: string; categorySlugs?: string[]; visibility?: string }>
    featured?: BrowseFeaturedEntry[]
  }
  const tutorialMetas: CatalogTutorialMeta[] = (data.tutorials ?? []).map(t => ({
    slug: t.slug,
    categorySlugs: t.categorySlugs ?? [],
    // #3091 follow-up: carry the real title so the xref/prereq catalog can label
    // :tutorial / ::requires links with it even on slug-targeted rebuilds (where
    // the referenced tutorial's own <slug>.md is not fetched into CACHE_DIR).
    ...(typeof t.title === 'string' && t.title ? { title: t.title } : {}),
    // [#3099] Carry visibility tier so fetch-tutorials can emit `private: true`
    // in Hugo front-matter for UNLISTED / ROLE_GATED tutorials.
    ...(typeof t.visibility === 'string' && t.visibility ? { visibility: t.visibility } : {}),
  }))
  return {
    missions: data.missions,
    hierarchies: data.hierarchies,
    standaloneGroups: data.standaloneGroups ?? [],
    categories: data.categories ?? [],
    tutorialMetas,
    featured: data.featured ?? [],
  }
}

export async function fetchCoCompletions(
  baseUrl: string,
  retryOpts?: FetchRetryOptions,
): Promise<Map<string, Map<string, number>>> {
  const url = `${baseUrl.replace(/\/$/, '')}/build/co-completions`
  try {
    const res = await fetchCapWithRetry(url, undefined, { label: 'cap.fetchCoCompletions', ...retryOpts })
    if (!res.ok) {
      console.warn(`[cap.fetchCoCompletions] ${res.status} ${res.statusText} — falling back to empty`)
      return new Map()
    }
    const json = await res.json() as Record<string, Array<{ slug: string; score: number }>>
    const result = new Map<string, Map<string, number>>()
    for (const [slug, peers] of Object.entries(json)) {
      const inner = new Map<string, number>()
      for (const p of peers) inner.set(p.slug, p.score)
      result.set(slug, inner)
    }
    return result
  } catch (err) {
    console.warn(`[cap.fetchCoCompletions] failed: ${err instanceof Error ? err.message : err} — using empty map`)
    return new Map()
  }
}
