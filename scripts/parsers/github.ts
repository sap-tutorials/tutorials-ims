import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CACHE_DIR = join(__dirname, '..', '..', '.tutorial-cache')
const CACHE_FILE = join(CACHE_DIR, 'github-meta.v2.json')
const DISCOVERY_CACHE_FILE = join(CACHE_DIR, '_discovery.json')
// Committed snapshot beside this file. Tier 2 falls back to it when the
// gitignored runtime cache is wiped (e.g. fresh clone, `rm -rf .tutorial-cache/`)
// during a GitHub outage. Refreshed by saveDiscoveryBaseline() on successful
// GraphQL fetches; stale baseline is acceptable — it only loads when GitHub is unreachable.
const DISCOVERY_BASELINE_FILE = join(__dirname, 'discovery-baseline.json')
const ORG = 'sap-tutorials'
const GRAPHQL_URL = 'https://api.github.com/graphql'
const REST_API_BASE = 'https://api.github.com'
const BATCH_SIZE = 20

// Retry policy: 8 attempts, exponential backoff with jitter, capped at 60s.
// GitHub incidents are typically <30 min, so total max wait of ~5 min covers most.
const MAX_RETRIES = 8
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 60_000

// tutorials-ims: this repo itself, never a content source.
// sandbox, sandbox-Contribution: Sage/BAS test fixture repos, not for
// production discovery. Their content (e.g. rbrainey-sandbox-1) is not
// public tutorials. Excluded ahead of the private-repo filter so the
// -Contribution branch of the check doesn't re-admit sandbox-Contribution
// on QA-channel builds.
// Keep retired repositories out of cached discovery snapshots as well.
export const EXCLUDED_REPOS = new Set([
  'tutorials-ims', 'sandbox', 'sandbox-Contribution',
  'btp-onboarding', 'btp-onboarding-Contribution',
  'sapcommunity',
])

// Private repos that SHOULD be discovered + fetched despite being non-public.
// `meta-tutorials` contains showcase tutorials demonstrating platform features
// for authors (CODECHECK_N, VALIDATE_N AI grading, AUTOAUTHOR_*, mermaid,
// codetabs, glossary, lightbox, etc.). The repo is private but the content
// is intended for tutorial-author consumption — we keep it private to gate
// it behind an SAP-internal audience while still surfacing it on the
// platform. -Contribution repos are also private but excluded by name
// pattern; INCLUDED_PRIVATE_REPOS is a separate concept (allowlist for
// non-Contribution private repos).
export const INCLUDED_PRIVATE_REPOS = new Set(['meta-tutorials'])

export interface GitHubContributor {
  name: string
  login: string
  email: string
  avatarUrl: string
}

export interface GitHubMeta {
  lastUpdated: string
  createdAt: string
  lastCommitSha: string
  contributors: GitHubContributor[]
}

// =============================================================================
// Volatile-metadata normalization
// -----------------------------------------------------------------------------
// Three fields in tutorial frontmatter were causing 50%+ daily drift in the
// content-drift-check workflow (issue surfaced via run 27895228770):
//
//  1. avatarUrl — GitHub avatar URLs include "?v=<version>" that increments
//     whenever the user updates their profile picture. ONE author updating
//     their avatar flips EVERY tutorial they've ever contributed to.
//
//  2. email — GitHub may serve either the user's real email OR the noreply
//     form (<id>+<login>@users.noreply.github.com). Toggling email-privacy
//     mid-flight flips email for every commit they've authored.
//
//  3. createdAt — derived from `commits[commits.length-1].commit.author.date`
//     over a sliding 30-commit window. As newer commits accumulate, older
//     commits drop off the window edge and `createdAt` shifts forward in
//     time. Calling it "createdAt" is a misnomer — it's "earliest of last 30
//     commits". Drift was real per-tutorial whenever the 30-commit boundary
//     moved.
//
// These helpers normalize each field deterministically so the tutorial-cache's
// content-addressable SHA (markdown source) is sufficient to keep frontmatter
// stable. The result: drift checks measure REAL content drift, not metadata
// noise.
// =============================================================================

// Drop the volatile "?v=<version>" query from a GitHub avatar URL.
// Result: a stable URL that GitHub still serves (the unversioned form is the
// canonical reference; the ?v param is a cache-buster for browsers).
export function normalizeAvatarUrl(url: string): string {
  if (!url) return ''
  const q = url.indexOf('?')
  return q >= 0 ? url.slice(0, q) : url
}

// Synthesize the GitHub noreply form so email is invariant under email-privacy
// toggles. We prefer the LOGIN form (`<login>@users.noreply.github.com`) over
// the ID form (`<id>+<login>@users.noreply.github.com`) because:
//   - We only have the login, not the numeric user ID
//   - GitHub accepts both as authoritative noreply addresses
//   - The login form is what `git config user.email` defaults to for users
//     who haven't customized it
//
// If the original email is ALREADY a noreply form (either variant), keep it
// as-is to preserve any user-ID information embedded in it. Only synthesize
// when the original email is a real address (or empty).
export function normalizeEmail(rawEmail: string, login: string): string {
  if (!login) return rawEmail || ''
  if (/@users\.noreply\.github\.com$/i.test(rawEmail)) return rawEmail
  return `${login}@users.noreply.github.com`
}

// Returns the path of the gitignored cache file that pins a tutorial's
// createdAt date. Each file holds a single ISO-8601 date string.
function createdAtCacheFile(slug: string): string {
  return join(CACHE_DIR, `${slug}.created`)
}

// Pin a tutorial's createdAt to the FIRST value observed for it. Subsequent
// calls see the cached value regardless of GitHub-side changes.
//
// On a fresh clone or after `rm -rf .tutorial-cache/`, the FIRST observation
// is whatever the sliding-window's earliest-of-30-commits returns at that
// moment — same as the old behavior. The fix is "freeze AFTER first sight"
// not "freeze to a known-correct creation date", because the latter requires
// paginating /commits to its tail (expensive: ~50 API calls for a 5-year-old
// tutorial). Once committed and propagated to a CI run, all subsequent runs
// see the cached value.
export function pinCreatedAt(slug: string, observed: string): string {
  if (!observed) return ''
  const file = createdAtCacheFile(slug)
  try {
    if (existsSync(file)) {
      const cached = readFileSync(file, 'utf-8').trim()
      if (cached) return cached
    }
  } catch {
    // fall through to write
  }
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(file, observed, 'utf-8')
  } catch {
    // best-effort: if we can't write, return the observed value so the
    // current run isn't blocked. Next run will try again.
  }
  return observed
}

// Apply all volatile-field normalizations to a contributors array in place.
// Centralized so all 3 contributor-emission sites stay consistent.
function normalizeContributors(contribs: GitHubContributor[]): GitHubContributor[] {
  return contribs.map(c => ({
    name: c.name,
    login: c.login,
    email: normalizeEmail(c.email, c.login),
    avatarUrl: normalizeAvatarUrl(c.avatarUrl),
  }))
}

export interface DiscoveredTutorial {
  slug: string
  repo: string
  branch: string
}

type CacheData = Record<string, GitHubMeta>

function loadCache(): CacheData {
  if (existsSync(CACHE_FILE)) {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf-8'))
  }
  return {}
}

function saveCache(data: CacheData) {
  mkdirSync(dirname(CACHE_FILE), { recursive: true })
  writeFileSync(CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8')
}

function slugToAlias(slug: string): string {
  return 't_' + slug.replace(/[^a-zA-Z0-9]/g, '_')
}

function aliasToSlug(alias: string, slugs: string[]): string | undefined {
  return slugs.find(s => slugToAlias(s) === alias)
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_DELAY_MS)
  const dateMs = Date.parse(header)
  if (Number.isNaN(dateMs)) return null
  return Math.min(Math.max(0, dateMs - Date.now()), MAX_DELAY_MS)
}

function backoffDelay(attempt: number): number {
  // attempt is 1-indexed; first retry uses BASE_DELAY_MS
  const exp = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS)
  const jitter = Math.floor(Math.random() * 500)
  return exp + jitter
}

interface GraphqlRequestOptions {
  retries?: number
  // When true, surface 5xx as Transient5xxError so caller can degrade page size.
  // See FetchWithRetryOptions.failFastOn5xx.
  failFastOn5xx?: boolean
}

interface GraphqlErrorEntry {
  type?: string
  message: string
}

// Thrown when GitHub returns a 200 with a GraphQL-level `errors` array or a null
// `data` field. Previously graphqlRequest warn-logged and returned the null
// `data`, so callers dereferenced `data.organization`/`data.repository` and blew
// up with an opaque "Cannot read properties of undefined" TypeError — which the
// outer catch handlers then mistook for a generic outage and silently degraded
// to the slow REST fallback. Surfacing the real GraphQL error (with its `type`)
// lets the fallback log the true cause and lets us tell an auth/permission gap
// (App-token missing org-level GraphQL) apart from a transient blip. (#slug-
// targeted-delta-rebuild / tutorial-discovery)
export class GraphqlError extends Error {
  readonly errors: GraphqlErrorEntry[]
  constructor(errors: GraphqlErrorEntry[]) {
    const summary = errors.map(e => (e.type ? `${e.type}: ${e.message}` : e.message)).join('; ')
    super(`GraphQL error: ${summary || 'response contained no data'}`)
    this.name = 'GraphqlError'
    this.errors = errors
  }
  // Permission/scope failures are actionable (fix the token), not transient — so
  // the fallback logs them at error level. A missing org-read on an App
  // installation token surfaces as FORBIDDEN / INSUFFICIENT_SCOPES or a
  // "not accessible by integration" message.
  get isAuthError(): boolean {
    return this.errors.some(e => {
      const type = (e.type ?? '').toUpperCase()
      if (type === 'FORBIDDEN' || type === 'INSUFFICIENT_SCOPES') return true
      return /not accessible by integration|permission|forbidden|scope|must have/i.test(e.message ?? '')
    })
  }
}

export async function graphqlRequest(query: string, opts: GraphqlRequestOptions = {}): Promise<any> {
  const token = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN
  if (!token) throw new Error('GITHUB_TOKEN or TUTORIALS_GITHUB_TOKEN is required for GraphQL API')

  const res = await fetchWithRetry(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tutorials-ims-build',
    },
    body: JSON.stringify({ query }),
  }, { retries: opts.retries ?? MAX_RETRIES, label: 'graphql', failFastOn5xx: opts.failFastOn5xx })

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`GraphQL request failed: ${res.status} ${body}`)
  }

  const json = await res.json()
  if (json.errors?.length) {
    throw new GraphqlError(json.errors as GraphqlErrorEntry[])
  }
  if (json.data == null) {
    throw new GraphqlError([{ message: 'GraphQL response contained null data' }])
  }
  return json.data
}

// One loud error per run is enough — the batch loop fires the catch ~once per
// 20-slug batch (~71× for the Tutorials repo), so gate the error-level line so
// it isn't buried under repetition.
let graphqlAuthFallbackWarned = false

function restAuthHeaders(): Record<string, string> {
  const token = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN
  if (!token) throw new Error('GITHUB_TOKEN or TUTORIALS_GITHUB_TOKEN is required for REST API')
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'tutorials-ims-build',
  }
}

async function restApiRequest<T = any>(path: string): Promise<T | null> {
  const url = path.startsWith('http') ? path : `${REST_API_BASE}${path}`
  const res = await fetchWithRetry(url, { headers: restAuthHeaders() }, { label: 'rest' })
  if (res.status === 404) return null
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`REST ${path} failed: ${res.status} ${body.slice(0, 200)}`)
  }
  return res.json() as Promise<T>
}

async function restApiPaginated<T = any>(initialPath: string): Promise<T[]> {
  let next: string | null = initialPath
  const all: T[] = []
  while (next) {
    const url: string = next.startsWith('http') ? next : `${REST_API_BASE}${next}`
    const res = await fetchWithRetry(url, { headers: restAuthHeaders() }, { label: 'rest' })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`REST ${initialPath} failed: ${res.status} ${body.slice(0, 200)}`)
    }
    const items = await res.json() as T[]
    if (Array.isArray(items)) all.push(...items)

    // Parse Link header for rel="next"
    const linkHeader = res.headers.get('link') ?? ''
    const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/)
    next = nextMatch ? nextMatch[1] : null
  }
  return all
}

export interface FetchWithRetryOptions {
  retries?: number
  label?: string
  // When true, 5xx responses throw Transient5xxError immediately with no retry,
  // so the caller can degrade (e.g., shrink GraphQL page size) instead of burning
  // the full retry chain on identical heavy payloads. Network errors and 429 still
  // retry normally — those are network/budget signals, not complexity signals.
  failFastOn5xx?: boolean
}

// Thrown by fetchWithRetry when failFastOn5xx is set and the server returns 5xx.
// Callers catch this to degrade their request shape (smaller page, narrower query)
// rather than reissuing the same heavy payload that just timed out.
export class Transient5xxError extends Error {
  constructor(public status: number, public label: string) {
    super(`${label} returned ${status}`)
    this.name = 'Transient5xxError'
  }
}

// Generic retry wrapper around fetch().
// Retries on 5xx, 429, and network errors with exponential backoff and jitter.
// Honors Retry-After. Fails fast on other 4xx (404 should not be retried).
// Returns the final Response — caller is responsible for reading the body.
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: FetchWithRetryOptions = {},
): Promise<Response> {
  const retries = opts.retries ?? MAX_RETRIES
  const label = opts.label ?? 'fetch'
  const failFastOn5xx = opts.failFastOn5xx ?? false
  let lastError: Error | null = null

  for (let attempt = 1; attempt <= retries; attempt++) {
    let res: Response
    try {
      res = await fetch(url, init)
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
      if (attempt < retries) {
        const wait = backoffDelay(attempt)
        console.warn(`  [${label}] network error on attempt ${attempt}/${retries}: ${lastError.message}; retrying in ${Math.round(wait / 1000)}s...`)
        await new Promise(r => setTimeout(r, wait))
        continue
      }
      break
    }

    if (res.status >= 500 && failFastOn5xx) {
      throw new Transient5xxError(res.status, label)
    }

    const retryable = res.status >= 500 || res.status === 429
    if (retryable && attempt < retries) {
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'))
      const wait = retryAfter ?? backoffDelay(attempt)
      console.warn(`  [${label}] ${res.status} on attempt ${attempt}/${retries}, retrying in ${Math.round(wait / 1000)}s...`)
      await new Promise(r => setTimeout(r, wait))
      continue
    }

    return res
  }

  throw new Error(`${label} request failed after ${retries} attempts${lastError ? `: ${lastError.message}` : ''}`)
}

function loadDiscoveryCache(): DiscoveredTutorial[] | null {
  const fromRuntime = tryLoadDiscoveryFile(DISCOVERY_CACHE_FILE)
  if (fromRuntime) return fromRuntime

  const fromBaseline = tryLoadDiscoveryFile(DISCOVERY_BASELINE_FILE)
  if (fromBaseline) {
    console.warn(`  [baseline] Runtime cache missing; using committed baseline (${fromBaseline.length} tutorials, ${DISCOVERY_BASELINE_FILE})`)
    console.warn(`  [baseline] Baseline may be stale — re-run when GitHub recovers and commit any diff to refresh.`)
  }
  return fromBaseline
}

function tryLoadDiscoveryFile(path: string): DiscoveredTutorial[] | null {
  if (!existsSync(path)) return null
  try {
    const map = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, DiscoveredTutorial>
    const tutorials = Object.values(map).filter(
      (t): t is DiscoveredTutorial =>
        !!t && typeof t.slug === 'string' && typeof t.repo === 'string' && typeof t.branch === 'string',
    ).filter(
      // #862 reopen — also filter out any repo names in EXCLUDED_REPOS here.
      // The fetch-time GraphQL/REST paths already apply EXCLUDED_REPOS; this
      // second application defends the fallback path from a stale committed
      // baseline that predates a repo being excluded. Without this filter, a
      // GitHub-outage build could silently re-introduce sandbox rows.
      (t) => !EXCLUDED_REPOS.has(t.repo),
    )
    return tutorials.length > 0 ? tutorials : null
  } catch {
    return null
  }
}

// Refreshes the committed baseline snapshot. Idempotent: only writes when
// content actually differs (sorted by slug to avoid pagination-order churn).
// Caller is responsible for gating on a fresh source — never call from disk/hana fallbacks.
export function saveDiscoveryBaseline(tutorials: DiscoveredTutorial[]): void {
  const sorted: Record<string, DiscoveredTutorial> = {}
  for (const slug of [...tutorials.map(t => t.slug)].sort()) {
    const t = tutorials.find(x => x.slug === slug)
    if (t) sorted[slug] = t
  }
  const next = JSON.stringify(sorted, null, 2) + '\n'
  if (existsSync(DISCOVERY_BASELINE_FILE)) {
    const current = readFileSync(DISCOVERY_BASELINE_FILE, 'utf-8')
    if (current === next) return
  }
  writeFileSync(DISCOVERY_BASELINE_FILE, next, 'utf-8')
  console.log(`  [baseline] Updated ${DISCOVERY_BASELINE_FILE} (${tutorials.length} tutorials) — commit this diff to refresh the snapshot`)
}

async function loadDiscoveryFromHana(): Promise<DiscoveredTutorial[] | null> {
  const baseUrl = process.env.CAP_BASE_URL
  if (!baseUrl) {
    console.warn(`  [hana] CAP_BASE_URL not set; Tier 3 (HANA RepoCatalog) fallback unavailable.`)
    console.warn(`  [hana] Export CAP_BASE_URL=<deployed CAP srv URL> to enable this fallback during GitHub outages.`)
    return null
  }
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/build/repo-catalog`, {
      headers: { 'User-Agent': 'tutorials-ims-build' },
    })
    if (!res.ok) return null
    const map = await res.json() as Record<string, DiscoveredTutorial>
    const tutorials = Object.values(map).filter(
      (t): t is DiscoveredTutorial =>
        !!t && typeof t.slug === 'string' && typeof t.repo === 'string' && typeof t.branch === 'string',
    )
    return tutorials.length > 0 ? tutorials : null
  } catch {
    return null
  }
}

export async function uploadDiscoveryToHana(tutorials: DiscoveredTutorial[]): Promise<void> {
  const baseUrl = process.env.CAP_BASE_URL
  const apiKey = process.env.CONTENT_API_KEY
  if (!baseUrl || !apiKey) return
  const entries: Record<string, DiscoveredTutorial> = {}
  for (const t of tutorials) entries[t.slug] = t
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/build/repo-catalog`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': 'tutorials-ims-build',
      },
      body: JSON.stringify({ entries }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      console.warn(`  [repo-catalog] HANA upload failed: ${res.status} ${body.slice(0, 200)}`)
      return
    }
    console.log(`  [repo-catalog] uploaded ${tutorials.length} entries to HANA`)
  } catch (err) {
    console.warn(`  [repo-catalog] HANA upload error: ${err instanceof Error ? err.message : err}`)
  }
}

export type DiscoverySource = 'github' | 'rest' | 'disk' | 'hana'

export interface DiscoveryResult {
  tutorials: DiscoveredTutorial[]
  source: DiscoverySource
  /**
   * [#3429] Active tutorial slugs seen in non-`-Contribution` public/allowlisted
   * repos during GraphQL discovery when `ONLY_CONTRIBUTION_REPOS=true` (QA channel).
   * Kept separate from `tutorials` so QA still builds only `-Contribution` + PR
   * override slugs while `:tutorial` / `::requires` cross-ref validation knows
   * about published tutorials in migrated single-repo topics.
   */
  xrefSlugs?: string[]
}

export interface GraphqlRepoNode {
  name: string
  isArchived?: boolean
  isDisabled?: boolean
  isFork?: boolean
  isPrivate?: boolean
  defaultBranchRef?: { name?: string | null } | null
  tutorials?: { entries?: Array<{ name: string; type: string }> | null } | null
}

export function collectGraphqlRepoPageTutorials(
  nodes: GraphqlRepoNode[],
  opts: { includeContribution: boolean; onlyContribution: boolean },
): { tutorials: DiscoveredTutorial[]; xrefSlugs: string[]; loggedRepos: Array<{ name: string; branch: string; count: number }> } {
  const tutorials: DiscoveredTutorial[] = []
  const xrefSlugs: string[] = []
  const loggedRepos: Array<{ name: string; branch: string; count: number }> = []

  for (const repo of nodes) {
    if (repo.isArchived || repo.isDisabled || repo.isFork) continue
    if (EXCLUDED_REPOS.has(repo.name)) continue
    // Private repos: include only if explicitly allowlisted OR if they're
    // a -Contribution repo (handled by the next filter). This keeps
    // organization-private repos out of the build by default while still
    // letting us surface targeted ones like meta-tutorials.
    if (repo.isPrivate && !INCLUDED_PRIVATE_REPOS.has(repo.name) && !repo.name.endsWith('-Contribution')) continue
    const branch = repo.defaultBranchRef?.name
    if (!branch) continue

    const tree = repo.tutorials
    if (!tree?.entries) continue

    const dirs = tree.entries.filter((e) => e.type === 'tree')
    if (opts.onlyContribution) {
      // QA channel: build only -Contribution repos, but retain active public
      // repo slugs (including migrated single-repo topics whose -Contribution
      // companion is archived) for `:tutorial` / `::requires` validation (#3429).
      if (!repo.name.endsWith('-Contribution')) {
        for (const dir of dirs) xrefSlugs.push(dir.name)
        continue
      }
    } else if (!opts.includeContribution && repo.name.endsWith('-Contribution')) {
      continue
    }

    if (dirs.length > 0) {
      loggedRepos.push({ name: repo.name, branch, count: dirs.length })
      for (const dir of dirs) {
        tutorials.push({ slug: dir.name, repo: repo.name, branch })
      }
    }
  }

  return { tutorials, xrefSlugs, loggedRepos }
}

export async function discoverAllTutorials(): Promise<DiscoveryResult> {
  try {
    const { tutorials, xrefSlugs } = await discoverFromGitHub()
    return xrefSlugs.length > 0
      ? { tutorials, source: 'github', xrefSlugs }
      : { tutorials, source: 'github' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Loud, not silent: a permission/scope GraphQL failure means discovery is
    // running on the slow REST path every rebuild until a human fixes the token
    // scope — surface it at error level so it's not hidden as mere latency.
    if (err instanceof GraphqlError && err.isAuthError) {
      console.error(`  [graphql] ERROR: primary discovery degraded to REST due to a GraphQL permission/auth error (${message}). The fetch token cannot resolve the org-level GraphQL node — fix the token scope (see tutorial-discovery spec).`)
    } else {
      console.warn(`\n  [graphql] Discovery failed (${message})`)
    }

    try {
      console.warn(`  [rest] Attempting REST API discovery fallback...`)
      const tutorials = await discoverFromRest()
      if (tutorials.length > 0) {
        console.warn(`  [rest] Discovered ${tutorials.length} tutorials via REST API\n`)
        return { tutorials, source: 'rest' }
      }
      console.warn(`  [rest] REST discovery returned no tutorials; falling through.`)
    } catch (restErr) {
      const restMessage = restErr instanceof Error ? restErr.message : String(restErr)
      console.warn(`  [rest] REST discovery failed (${restMessage}); falling through.`)
    }

    const cached = loadDiscoveryCache()
    if (cached) {
      console.warn(`  [graphql] Falling back to local disk cache (${cached.length} tutorials, ${DISCOVERY_CACHE_FILE})`)
      console.warn(`  [graphql] Cache may be stale — re-run later when GitHub recovers to refresh.\n`)
      return { tutorials: cached, source: 'disk' }
    }

    const fromHana = await loadDiscoveryFromHana()
    if (fromHana) {
      console.warn(`  [graphql] Local cache empty; falling back to HANA RepoCatalog (${fromHana.length} tutorials)`)
      console.warn(`  [graphql] Catalog may be stale — re-run later when GitHub recovers to refresh.\n`)
      return { tutorials: fromHana, source: 'hana' }
    }

    throw err
  }
}

async function discoverFromGitHub(): Promise<{ tutorials: DiscoveredTutorial[]; xrefSlugs: string[] }> {
  const includeContribution = process.env.INCLUDE_CONTRIBUTION_REPOS === 'true'
  const onlyContribution = process.env.ONLY_CONTRIBUTION_REPOS === 'true'
  const tutorials: DiscoveredTutorial[] = []
  const xrefSlugs: string[] = []
  let cursor: string | null = null
  let page = 0

  // Adaptive page size: halved on each 5xx, restoring on success after a degrade.
  // Starts at 50 (half of GitHub's 100 max) — a balance between throughput and
  // complexity-per-call. Floor of 5 keeps progress possible during prolonged outages
  // before the chain falls through to REST/disk/HANA tiers.
  const INITIAL_PAGE_SIZE = 50
  const MIN_PAGE_SIZE = 5
  let pageSize = INITIAL_PAGE_SIZE

  while (true) {
    page++
    const afterClause = cursor ? `, after: "${cursor}"` : ''
    const query = `{
      organization(login: "${ORG}") {
        repositories(first: ${pageSize}${afterClause}, orderBy: {field: NAME, direction: ASC}) {
          nodes {
            name
            isArchived
            isDisabled
            isFork
            isPrivate
            defaultBranchRef { name }
            tutorials: object(expression: "HEAD:tutorials") {
              ... on Tree {
                entries { name type }
              }
            }
          }
          pageInfo { endCursor hasNextPage }
        }
      }
      rateLimit { cost remaining limit resetAt }
    }`

    console.log(`  [graphql] Discovering repos (page ${page}, first:${pageSize})...`)
    let data: any
    try {
      data = await graphqlRequest(query, { failFastOn5xx: true })
    } catch (err) {
      if (err instanceof Transient5xxError && pageSize > MIN_PAGE_SIZE) {
        const next = Math.max(MIN_PAGE_SIZE, Math.floor(pageSize / 2))
        console.warn(`  [graphql] ${err.status} on page ${page} (first:${pageSize}); halving to first:${next} and resuming from same cursor`)
        pageSize = next
        page-- // retry as same page number
        continue
      }
      throw err
    }
    const repos = data.organization.repositories

    if (data.rateLimit) {
      const { cost, remaining, limit, resetAt } = data.rateLimit
      console.log(`  [graphql] page ${page} cost=${cost} remaining=${remaining}/${limit} resetAt=${resetAt}`)
    }

    const pageCollected = collectGraphqlRepoPageTutorials(repos.nodes, {
      includeContribution,
      onlyContribution,
    })
    for (const r of pageCollected.loggedRepos) {
      console.log(`  ${r.name} (${r.branch}): ${r.count} tutorials`)
    }
    tutorials.push(...pageCollected.tutorials)
    xrefSlugs.push(...pageCollected.xrefSlugs)

    if (!repos.pageInfo.hasNextPage) break
    cursor = repos.pageInfo.endCursor
  }

  return { tutorials, xrefSlugs }
}

interface RestRepoMeta {
  name: string
  archived?: boolean
  disabled?: boolean
  fork?: boolean
  private?: boolean
  default_branch?: string
}

interface RestContentEntry {
  name: string
  type: string
}

export async function discoverFromRest(): Promise<DiscoveredTutorial[]> {
  const includeContribution = process.env.INCLUDE_CONTRIBUTION_REPOS === 'true'
  const onlyContribution = process.env.ONLY_CONTRIBUTION_REPOS === 'true'
  console.log(`  [rest] Listing repos in ${ORG}...`)
  // type=all (was: type=public) to allow discovery of allowlisted private
  // repos like meta-tutorials. Private repos are filtered post-fetch via
  // INCLUDED_PRIVATE_REPOS (mirror of the GraphQL path's check).
  const repos = await restApiPaginated<RestRepoMeta>(`/orgs/${ORG}/repos?per_page=100&type=all`)

  const tutorials: DiscoveredTutorial[] = []
  for (const repo of repos) {
    if (repo.archived || repo.disabled || repo.fork) continue
    if (EXCLUDED_REPOS.has(repo.name)) continue
    if (repo.private && !INCLUDED_PRIVATE_REPOS.has(repo.name) && !repo.name.endsWith('-Contribution')) continue
    if (onlyContribution) {
      if (!repo.name.endsWith('-Contribution')) continue
    } else if (!includeContribution && repo.name.endsWith('-Contribution')) {
      continue
    }
    const branch = repo.default_branch
    if (!branch) continue

    let entries: RestContentEntry[] | null
    try {
      entries = await restApiRequest<RestContentEntry[]>(
        `/repos/${ORG}/${repo.name}/contents/tutorials?ref=${encodeURIComponent(branch)}`,
      )
    } catch (err) {
      console.warn(`  [rest] ${repo.name}: contents fetch failed (${err instanceof Error ? err.message : err}); skipping`)
      continue
    }
    if (!entries || !Array.isArray(entries)) continue

    const dirs = entries.filter(e => e.type === 'dir')
    if (dirs.length > 0) {
      console.log(`  [rest] ${repo.name} (${branch}): ${dirs.length} tutorials`)
      for (const dir of dirs) {
        tutorials.push({ slug: dir.name, repo: repo.name, branch })
      }
    }
  }

  return tutorials
}

interface RestCommit {
  sha: string
  commit?: { author?: { name?: string; date?: string; email?: string } }
  author?: { login?: string; avatar_url?: string } | null
}

export async function fetchMetaFromRest(repo: string, slug: string, branch: string): Promise<GitHubMeta | null> {
  const path = `tutorials/${slug}/${slug}.md`
  let commits: RestCommit[] | null
  try {
    commits = await restApiRequest<RestCommit[]>(
      `/repos/${ORG}/${repo}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(branch)}&per_page=30`,
    )
  } catch {
    return null
  }
  if (!commits || commits.length === 0) return null

  const lastCommitSha = commits[0].sha ?? ''
  const lastUpdated = commits[0].commit?.author?.date ?? ''
  const observedCreatedAt = commits[commits.length - 1].commit?.author?.date ?? ''
  const createdAt = pinCreatedAt(slug, observedCreatedAt)

  const seen = new Set<string>()
  const contributors: GitHubContributor[] = []
  for (const c of commits) {
    const login = c.author?.login ?? ''
    if (!login || seen.has(login)) continue
    seen.add(login)
    contributors.push({
      name: c.commit?.author?.name ?? login,
      login,
      email: c.commit?.author?.email ?? '',
      avatarUrl: c.author?.avatar_url ?? '',
    })
  }

  return { lastCommitSha, lastUpdated, createdAt, contributors: normalizeContributors(contributors) }
}

export async function fetchContributorsFromRestContrib(
  repo: string,
  slug: string,
  branch: string,
): Promise<GitHubContributor[] | null> {
  const contribRepo = repo.endsWith('-Contribution') ? repo : `${repo}-Contribution`
  let commits: RestCommit[] | null
  try {
    commits = await restApiRequest<RestCommit[]>(
      `/repos/${ORG}/${contribRepo}/commits?path=${encodeURIComponent(`tutorials/${slug}`)}&sha=${encodeURIComponent(branch)}&per_page=50`,
    )
  } catch {
    return null
  }
  if (!commits || commits.length === 0) return null

  const seen = new Set<string>()
  const contributors: GitHubContributor[] = []
  for (const c of commits) {
    const login = c.author?.login ?? ''
    if (!login || seen.has(login)) continue
    seen.add(login)
    contributors.push({
      name: c.commit?.author?.name ?? login,
      login,
      email: c.commit?.author?.email ?? '',
      avatarUrl: c.author?.avatar_url ?? '',
    })
  }
  return contributors.length > 0 ? normalizeContributors(contributors) : null
}

export function extractContributors(nodes: any[]): GitHubContributor[] {
  const seen = new Set<string>()
  const contributors: GitHubContributor[] = []
  for (const node of nodes) {
    const login = node.author?.user?.login ?? ''
    if (!login || seen.has(login)) continue
    seen.add(login)
    contributors.push({
      name: node.author?.name ?? login,
      login,
      email: node.author?.email ?? '',
      avatarUrl: node.author?.user?.avatarUrl ?? '',
    })
  }
  return normalizeContributors(contributors)
}

async function fetchContributorsFromContribRepo(
  repo: string,
  slugs: string[],
): Promise<Map<string, GitHubContributor[]>> {
  const contribRepo = repo.endsWith('-Contribution') ? repo : `${repo}-Contribution`
  const results = new Map<string, GitHubContributor[]>()

  for (let i = 0; i < slugs.length; i += BATCH_SIZE) {
    const batch = slugs.slice(i, i + BATCH_SIZE)
    const historyFields = batch.map(slug => {
      const alias = slugToAlias(slug)
      const path = `tutorials/${slug}`
      return `${alias}: history(first: 50, path: "${path}") {
        nodes {
          author {
            name
            email
            user { login avatarUrl }
          }
        }
      }`
    }).join('\n            ')

    const query = `{
      repository(owner: "${ORG}", name: "${contribRepo}") {
        defaultBranchRef {
          target {
            ... on Commit {
              ${historyFields}
            }
          }
        }
      }
    }`

    try {
      const data = await graphqlRequest(query)
      const commit = data.repository?.defaultBranchRef?.target
      if (!commit) continue

      for (const [alias, historyData] of Object.entries(commit) as Array<[string, any]>) {
        if (alias === '__typename') continue
        const slug = aliasToSlug(alias, batch)
        if (!slug) continue
        const nodes = historyData?.nodes ?? []
        if (nodes.length > 0) {
          results.set(slug, extractContributors(nodes))
        }
      }
    } catch {
      // -Contribution repo may not exist or be inaccessible — that's fine
    }
  }

  return results
}

export async function fetchGitHubMetaBatch(
  repo: string,
  branch: string,
  slugs: string[],
): Promise<Map<string, GitHubMeta>> {
  const cache: CacheData = {}
  const results = new Map<string, GitHubMeta>()

  // Fetch contributor history from -Contribution repo (where real edits happen)
  const contribMap = await fetchContributorsFromContribRepo(repo, slugs)

  for (let i = 0; i < slugs.length; i += BATCH_SIZE) {
    const batch = slugs.slice(i, i + BATCH_SIZE)
    const historyFields = batch.map(slug => {
      const alias = slugToAlias(slug)
      const path = `tutorials/${slug}/${slug}.md`
      return `${alias}: history(first: 30, path: "${path}") {
        nodes {
          oid
          authoredDate
          author {
            name
            email
            user { login avatarUrl }
          }
        }
      }`
    }).join('\n            ')

    const query = `{
      repository(owner: "${ORG}", name: "${repo}") {
        defaultBranchRef {
          target {
            ... on Commit {
              ${historyFields}
            }
          }
        }
      }
    }`

    try {
      const data = await graphqlRequest(query)
      const commit = data.repository?.defaultBranchRef?.target
      if (!commit) continue

      for (const [alias, historyData] of Object.entries(commit) as Array<[string, any]>) {
        if (alias === '__typename') continue
        const slug = aliasToSlug(alias, batch)
        if (!slug) continue

        const nodes = historyData?.nodes ?? []
        if (nodes.length === 0) {
          results.set(slug, fallback())
          continue
        }

        const lastCommitSha = nodes[0].oid ?? ''
        const lastUpdated = nodes[0].authoredDate ?? ''
        const observedCreatedAt = nodes[nodes.length - 1].authoredDate ?? ''
        const createdAt = pinCreatedAt(slug, observedCreatedAt)

        // Prefer contributors from -Contribution repo; fall back to main repo.
        // Both code paths already normalize via extractContributors() /
        // fetchContributorsFromRestContrib() which apply normalizeContributors.
        const contributors = contribMap.get(slug) ?? extractContributors(nodes)

        const meta: GitHubMeta = { lastCommitSha, lastUpdated, createdAt, contributors }
        results.set(slug, meta)
        cache[slug] = meta
      }
    } catch (err) {
      if (err instanceof GraphqlError && err.isAuthError && !graphqlAuthFallbackWarned) {
        graphqlAuthFallbackWarned = true
        console.error(`  [graphql] ERROR: metadata fetch degraded to per-slug REST due to a GraphQL permission/auth error (${err.message}). This adds ~1 REST call per slug and risks secondary rate limits — fix the token scope (see tutorial-discovery spec).`)
      }
      console.warn(`  [warn] GraphQL batch failed for ${repo} batch ${Math.floor(i / BATCH_SIZE) + 1}: ${err instanceof Error ? err.message : err}; trying REST per-slug...`)
      for (const slug of batch) {
        if (results.has(slug)) continue
        const restMeta = await fetchMetaFromRest(repo, slug, branch)
        if (restMeta) {
          // Prefer contributors from -Contribution repo (GraphQL or REST), then commit-based
          const restContrib = contribMap.get(slug) ?? await fetchContributorsFromRestContrib(repo, slug, branch)
          const meta: GitHubMeta = { ...restMeta, contributors: restContrib ?? restMeta.contributors }
          results.set(slug, meta)
          cache[slug] = meta
        } else {
          results.set(slug, fallback())
        }
      }
    }
  }

  const existingCache = loadCache()
  Object.assign(existingCache, cache)
  saveCache(existingCache)
  return results
}

export async function fetchGitHubMeta(slug: string, repo: string, branch: string): Promise<GitHubMeta> {
  const cache = loadCache()
  if (cache[slug]) return cache[slug]

  const batchResult = await fetchGitHubMetaBatch(repo, branch, [slug])
  return batchResult.get(slug) ?? fallback()
}

function fallback(): GitHubMeta {
  return { lastCommitSha: '', lastUpdated: '', createdAt: '', contributors: [] }
}

// [#1729] Repos that have been migrated to single-repo rules.vr authoring
// (where `tutorials/<slug>/rules.vr` lives directly in the public `<repo>`
// with secrets stripped to HANA). Controlled via `SINGLE_REPO_RULES_VR_REPOS`
// (`*` for all repos, or comma-separated repo names) or added to
// `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` as each topic repo completes migration.
export const SINGLE_REPO_RULES_VR_DEFAULT_REPOS = new Set<string>([
  'developer-advocates',
  'meta-tutorials',
  'community',
  'data-warehouse-cloud',
  'eda',
  'sap-conversational-ai',
  'sap-btp-sdk-android',
  'xpa-tutorials',
  'sap-btp-sdk-ios',
  'btp-dev-guidance',
  'sap-build-apps',
  'sap-mobile-development-kit',
  'btp-foundation',
  'btp-adai',
  'sap-build-process-automation',
  'abap-core-development',
  'Tutorials',
  'tutorials',
])

export function isSingleRepoRulesVrEnabled(repo: string): boolean {
  const baseRepo = repo.replace(/-Contribution$/, '')
  const rawEnv = (process.env.SINGLE_REPO_RULES_VR_REPOS ?? '').trim()
  if (rawEnv === '*') return true
  if (rawEnv.length > 0) {
    const allowed = new Set(rawEnv.split(',').map(s => s.trim()).filter(Boolean))
    if (allowed.has(baseRepo) || allowed.has(repo)) return true
  }
  return SINGLE_REPO_RULES_VR_DEFAULT_REPOS.has(baseRepo)
}

export async function fetchRulesVr(slug: string, repo: string, branch: string): Promise<string | null> {
  const cacheFile = join(dirname(CACHE_FILE), `${slug}.rules.vr`)
  // Sidecar holding the ETag of the last-fetched rules.vr blob (issue #1940).
  const etagFile = join(dirname(CACHE_FILE), `${slug}.rules.vr.etag`)

  const contribRepo = repo.endsWith('-Contribution') ? repo : `${repo}-Contribution`
  const token = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN
  // Without a token we cannot revalidate against GitHub (the -Contribution
  // repos are private). Fall back to a cached copy if one exists (offline/dev),
  // otherwise report absence.
  if (!token) return existsSync(cacheFile) ? readFileSync(cacheFile, 'utf-8') : null

  const candidateRepos =
    !repo.endsWith('-Contribution') && isSingleRepoRulesVrEnabled(repo)
      ? [repo, contribRepo]
      : [contribRepo]

  const cachedRaw =
    existsSync(cacheFile) && existsSync(etagFile) ? readFileSync(etagFile, 'utf-8').trim() : ''
  // ETag sidecar format: either legacy bare `<etag>` (from contribRepo) or
  // `<sourceRepo>|<etag>` so switching between public and contribution repos
  // never sends a mismatched ETag.
  let cachedRepo = contribRepo
  let cachedEtag = cachedRaw
  const pipeIdx = cachedRaw.indexOf('|')
  if (pipeIdx > 0) {
    cachedRepo = cachedRaw.slice(0, pipeIdx)
    cachedEtag = cachedRaw.slice(pipeIdx + 1)
  }

  for (let i = 0; i < candidateRepos.length; i++) {
    const targetRepo = candidateRepos[i]
    const url = `https://raw.githubusercontent.com/${ORG}/${targetRepo}/${branch}/tutorials/${slug}/rules.vr`
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'tutorials-ims-build',
    }
    if (cachedEtag && cachedRepo === targetRepo) {
      headers['If-None-Match'] = cachedEtag
    }

    try {
      const res = await fetch(url, { headers })
      // Source unchanged — cached copy is authoritative.
      if (res.status === 304 && existsSync(cacheFile)) {
        return readFileSync(cacheFile, 'utf-8')
      }
      if (res.status === 404) {
        // Try next candidate repo (e.g. fall back from public repo to -Contribution)
        continue
      }
      // Transient/other error — prefer the cached copy over dropping validation.
      if (!res.ok) return existsSync(cacheFile) ? readFileSync(cacheFile, 'utf-8') : null

      const content = await res.text()
      mkdirSync(dirname(cacheFile), { recursive: true })
      writeFileSync(cacheFile, content, 'utf-8')
      const etag = res.headers.get('etag')
      if (etag) {
        const storedEtag = targetRepo === contribRepo ? etag : `${targetRepo}|${etag}`
        writeFileSync(etagFile, storedEtag, 'utf-8')
      }
      return content
    } catch {
      // Network failure — fall back to a cached copy if we have one.
      return existsSync(cacheFile) ? readFileSync(cacheFile, 'utf-8') : null
    }
  }

  // rules.vr removed at all candidate sources — stop serving stale validation.
  return null
}

/**
 * Fetch _snippets/ directory contents from GitHub repos.
 * Returns Map<snippetKey, markdownSource>.
 * Key format: `<repo>/_snippets/<name>` or `shared/<name>` for the shared repo.
 * Gated by SNIPPETS_ENABLED_REPOS env var (comma-separated repo names). Returns
 * empty map immediately when the env var is unset or empty.
 */
export async function fetchSnippets(
  _repoNames: string[],
  token: string,
): Promise<Map<string, string>> {
  // Parse the SNIPPETS_ENABLED_REPOS gate first — fail fast if empty.
  const raw = process.env.SNIPPETS_ENABLED_REPOS ?? ''
  const enabledRepos = raw.split(',').map(s => s.trim()).filter(Boolean)
  if (enabledRepos.length === 0) return new Map()

  // Build auth headers from the token parameter (not process.env, so tests can
  // pass a synthetic token without polluting the environment).
  const authHeaders: Record<string, string> = token ? {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'tutorials-ims-build',
  } : {}

  // Always include the shared snippets repo when any per-repo snippets are enabled.
  const SHARED_REPO = 'tutorial-snippets'
  const reposToFetch = [...new Set([...enabledRepos, SHARED_REPO])]

  const snippetMap = new Map<string, string>()

  for (const repo of reposToFetch) {
    try {
      // List .md files under _snippets/ via the Contents API.
      const listUrl = `${REST_API_BASE}/repos/${ORG}/${repo}/contents/_snippets`
      const listRes = await fetchWithRetry(listUrl, { headers: authHeaders }, { label: 'snippets-list' })
      if (listRes.status === 404) {
        // This repo has no _snippets/ directory — skip gracefully.
        console.debug(`  [snippets] ${repo}: no _snippets/ directory (404), skipping`)
        continue
      }
      if (!listRes.ok) {
        const body = await listRes.text().catch(() => '')
        console.warn(`  [snippets] ${repo}: listing failed (${listRes.status}): ${body.slice(0, 200)}`)
        continue
      }

      const entries = await listRes.json() as Array<{ name: string; download_url: string; sha: string; type: string }>
      if (!Array.isArray(entries)) continue

      const mdFiles = entries.filter(e => e.type === 'file' && e.name.endsWith('.md'))

      // Determine the map key prefix for this repo.
      // Shared repo: strip the .md extension from the key so that
      // ::include[shared:cf-cli] (label without extension) resolves to 'shared/cf-cli'.
      // Per-repo: keep the .md extension so that ::include[step.md] (label with extension)
      // suffix-matches 'myrepo/_snippets/step.md'.
      const isShared = repo === SHARED_REPO
      const prefix = isShared ? 'shared/' : `${repo}/_snippets/`

      // Cache directory for this repo's snippets.
      const repoCacheDir = join(CACHE_DIR, 'snippets', repo)

      for (const entry of mdFiles) {
        try {
          const cacheFile = join(repoCacheDir, entry.name)
          const shaFile = `${cacheFile}.sha`

          // Check cache: if both the content file and sha sidecar exist and the
          // sha matches, read from disk to skip the network fetch.
          let content: string | null = null
          if (existsSync(cacheFile) && existsSync(shaFile)) {
            try {
              const cachedSha = readFileSync(shaFile, 'utf-8').trim()
              if (cachedSha === entry.sha) {
                content = readFileSync(cacheFile, 'utf-8')
              }
            } catch {
              // Fall through to re-fetch.
            }
          }

          if (content === null) {
            // Fetch the raw content via download_url.
            const dlRes = await fetchWithRetry(entry.download_url, { headers: authHeaders }, { label: 'snippets-dl' })
            if (!dlRes.ok) {
              console.warn(`  [snippets] ${repo}/${entry.name}: download failed (${dlRes.status}), skipping`)
              continue
            }
            content = await dlRes.text()

            // Persist to cache for subsequent runs.
            try {
              mkdirSync(repoCacheDir, { recursive: true })
              writeFileSync(cacheFile, content, 'utf-8')
              writeFileSync(shaFile, entry.sha, 'utf-8')
            } catch {
              // Cache write failure is non-fatal — content is still usable.
            }
          }

          // LF-normalize and insert into the map.
          // For shared snippets: strip the .md extension from the key so authors can
          // write ::include[shared:cf-cli] without the extension (matching the label
          // convention). For per-repo snippets: keep .md so ::include[step.md] matches.
          const keyName = isShared && entry.name.endsWith('.md')
            ? entry.name.slice(0, -3)
            : entry.name
          snippetMap.set(`${prefix}${keyName}`, content.replace(/\r\n?/g, '\n'))
        } catch (fileErr) {
          console.warn(`  [snippets] ${repo}/${entry.name}: error — ${fileErr instanceof Error ? fileErr.message : String(fileErr)}`)
        }
      }
    } catch (repoErr) {
      // Fail-open: one failing repo must not abort the entire build.
      console.warn(`  [snippets] ${repo}: repo-level error — ${repoErr instanceof Error ? repoErr.message : String(repoErr)}`)
    }
  }

  return snippetMap
}

/**
 * Scan tutorial sources for ::include[] references and build a dep map.
 * @param snippetMap - snippet key → source map
 * @param tutorials - array of { slug, rawMd }
 * @returns SnippetDeps: snippet key → list of dependent slugs
 */
export function buildSnippetDeps(
  snippetMap: Map<string, string>,
  tutorials: Array<{ slug: string; rawMd: string }>,
): Record<string, string[]> {
  const INCLUDE_RE = /::include\[([^\]]+)\]/g
  const depsMap = new Map<string, Set<string>>()

  for (const { slug, rawMd } of tutorials) {
    if (!rawMd) continue

    INCLUDE_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INCLUDE_RE.exec(rawMd)) !== null) {
      const label = match[1]

      // Resolve label to a snippet key using the same logic as resolveSnippetKey in include.ts
      let key: string
      if (label.startsWith('shared:')) {
        // shared: prefix → shared/<name>
        key = 'shared/' + label.slice(7)
      } else if (snippetMap.has(label)) {
        // Exact key match
        key = label
      } else {
        // Suffix match: find a key ending with /_snippets/<label>
        const suffix = `/_snippets/${label}`
        const found = [...snippetMap.keys()].find(k => k.endsWith(suffix))
        key = found ?? label
      }

      // Add slug to the dep set for this key (deduplicates automatically)
      let slugSet = depsMap.get(key)
      if (!slugSet) {
        slugSet = new Set<string>()
        depsMap.set(key, slugSet)
      }
      slugSet.add(slug)
    }
  }

  // Convert Map<string, Set<string>> → Record<string, string[]>
  const result: Record<string, string[]> = {}
  for (const [key, slugSet] of depsMap) {
    result[key] = [...slugSet]
  }
  return result
}

// ---------------------------------------------------------------------------
// Help title cache
// ---------------------------------------------------------------------------

const HELP_TITLE_CACHE_FILE = join(CACHE_DIR, 'help-title-cache.json')
const HELP_TITLE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
const HELP_FETCH_CONCURRENCY = 5
const HELP_FETCH_TIMEOUT_MS = 10_000
const HELP_BASE_URL = 'https://help.sap.com'
// Strip trailing " | SAP Help Portal" or any " | ..." suffix
const HELP_TITLE_SUFFIX_RE = /\s*\|.*$/

type HelpTitleEntry = { title: string; ts: number }

function loadHelpTitleCache(): Record<string, HelpTitleEntry> {
  try {
    if (existsSync(HELP_TITLE_CACHE_FILE)) {
      return JSON.parse(readFileSync(HELP_TITLE_CACHE_FILE, 'utf-8'))
    }
  } catch {
    // corrupt cache — start fresh
  }
  return {}
}

function saveHelpTitleCache(cache: Record<string, HelpTitleEntry>): void {
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(HELP_TITLE_CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8')
  } catch {
    // non-fatal — title lookups degrade gracefully
  }
}

function extractHtmlTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (!m) return null
  return m[1].replace(HELP_TITLE_SUFFIX_RE, '').trim() || null
}

/**
 * Fetch page titles for a list of help.sap.com relative paths.
 *
 * Results are cached on disk for 7 days at `.tutorial-cache/help-title-cache.json`.
 * On any network error or non-200 response, the path itself is used as the title
 * so callers always receive a complete map (fail-open).
 *
 * Concurrency is capped at 5 parallel requests; each request has a 10 s timeout.
 *
 * @param paths  - help.sap.com relative paths, e.g. `/docs/BTP/cloud-foundry/overview`
 * @param _token - GitHub token (reserved for future auth if SAP ever gates the endpoint)
 * @returns Map of path → resolved title
 */
export async function fetchHelpTitles(
  paths: string[],
  _token: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (paths.length === 0) return result

  const cache = loadHelpTitleCache()
  const now = Date.now()

  // Partition: already cached vs. needs fetch
  const toFetch: string[] = []
  for (const p of paths) {
    const entry = cache[p]
    if (entry && now - entry.ts < HELP_TITLE_CACHE_TTL_MS) {
      result.set(p, entry.title)
    } else {
      toFetch.push(p)
    }
  }

  if (toFetch.length === 0) return result

  // Semaphore-based concurrency limiter
  let active = 0
  let idx = 0
  const pending = new Map<string, Promise<void>>()

  async function fetchOne(path: string): Promise<void> {
    const url = `${HELP_BASE_URL}${path}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), HELP_FETCH_TIMEOUT_MS)
    let title: string = path // fail-open default
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'tutorials-ims-bot/1.0' },
      })
      if (res.ok) {
        const html = await res.text()
        title = extractHtmlTitle(html) ?? path
      }
    } catch {
      // network error or timeout — use path as title
    } finally {
      clearTimeout(timer)
    }
    result.set(path, title)
    cache[path] = { title, ts: Date.now() }
  }

  // Dispatch up to HELP_FETCH_CONCURRENCY tasks at a time
  await new Promise<void>((resolve) => {
    function dispatch(): void {
      while (active < HELP_FETCH_CONCURRENCY && idx < toFetch.length) {
        const path = toFetch[idx++]
        active++
        const p = fetchOne(path).then(() => {
          active--
          pending.delete(path)
          dispatch()
          if (active === 0 && idx >= toFetch.length) resolve()
        })
        pending.set(path, p)
      }
      // Edge case: all paths were already cached when we enter (shouldn't happen here
      // because toFetch.length > 0, but guard anyway)
      if (active === 0) resolve()
    }
    dispatch()
  })

  saveHelpTitleCache(cache)
  return result
}
