import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { hugoFrontmatterStringify as yamlStringify } from './lib/hugo-yaml.js'
import { flushDimensionsCache, populateImageDimensions, exportDimensionsForHugo } from './parsers/image-dimensions.js'
import { composeTutorial } from './parsers/compose.js'
import { extractFrontmatter } from './parsers/frontmatter.js'
import { DirectiveParseError } from './parsers/directives.js'
import './parsers/directives/register-all.js' // side-effect: registers all content-reuse directives
import { findUnexpandedDirectives } from './parsers/guard-unexpanded-directives.js'
import { discoverAllTutorials, fetchGitHubMetaBatch, fetchGitHubMeta, fetchRulesVr, fetchWithRetry, uploadDiscoveryToHana, saveDiscoveryBaseline, buildSnippetDeps, fetchSnippets, fetchHelpTitles, isSingleRepoRulesVrEnabled, EXCLUDED_REPOS, type DiscoveredTutorial, type DiscoverySource } from './parsers/github.js'
import { fetchBuildCatalog, fetchCapWithRetry, fetchCoCompletions, loadCapCache, saveCapCache, type BrowseFeaturedEntry } from './parsers/cap.js'
import {
  computeFeedFingerprint,
  readSidecar,
  writeSidecar,
  decideFastPath,
  navEntriesBySlug,
  SIDECAR_VERSION,
} from './lib/content-cache.js'
import { computePipelineToken } from './lib/pipeline-token.js'
import { parseRulesVrEnriched, resolveChallengeTargetSteps, collectAiGradedSpecs, collectAllRules, stripPublicValidationAnswers } from './parsers/rules.js'
import { expandAiAuthoredQuestions, populateAiAuthoredSiblingMaps, isStepSubstantive, type ExpandStats } from './lib/expand-ai-authored.js'
import { loadAiQuizCache, saveAiQuizCache } from './lib/ai-quiz-cache.js'
import { seedAiQuizCache, autoDetectPrimaryCacheDir } from './lib/ai-quiz-cache-seed.js'
import { callQuizModel } from '../srv/lib/ai-quiz-llm.js'
import { resolveAiAuthorGate } from './lib/ai-author-gate.js'
import { resolveChatLlmSettings } from '../srv/lib/chat-settings-resolver.js'
import { generateChallengeSpec } from '../srv/lib/ai-challenge-spec.js'
import { PROMPT_VERSION as CHALLENGE_PROMPT_VERSION } from '../srv/lib/ai-challenge-spec.js'
import { loadChallengeSpecCache, saveChallengeSpecCache, hashKey as challengeHashKey } from './lib/challenge-spec-cache.js'
import { parseCodeCheckBlocks, attachCodeCheckSpecs } from './parsers/codecheck.js'
import { parseAssertBlocks, attachAssertSpecs } from './parsers/assert.js'
import { computeRecommendations } from './parsers/recommendations.js'
import { computeCanonicalNav, type NavContainer } from './parsers/nav-owner.js'
import { humanizeTag, cleanPrerequisites } from './parsers/frontmatter-utils.js'
import type { TagLabelRegistry } from './parsers/frontmatter-utils.js'
import { renderHugoFrontmatter, isPrivateVisibility } from './parsers/render-frontmatter.js'
import { normalizeVideo } from './parsers/video.js'
import { extractGithubLoginFromProfile } from './parsers/github-login-from-profile.js'
import type { CatalogTutorialMeta, CategoryMeta, Mission, MissionHierarchy, HierarchyGroup, StandaloneGroup, TutorialStep, TutorialNavEntry, NavData, MissionMeta, GroupRef } from './parsers/types.js'
import { QUESTION_TYPE_TEXT } from './parsers/types.js'
import { advocateLoginToSlug, normalizeAuthorLogin, type AuthorTutorialRow } from './parsers/author-index.js'
import { writeAuthorPages } from './lib/author-pages-writer.js'
import { matchTechEdSessions, matchDevtoberfestSessions } from '../srv/lib/session-speaker-match.js'
import type { AuthorSessions } from './parsers/author-index.js'
import { buildContributorsSidecar } from './parsers/contributors-sidecar.js'
import { fetchExcludedSlugs } from './lib/publish-client.js'
import { applyExclusion } from './lib/discovery-exclusion.js'
// [#2800] In-process transcript fetcher replacing the HTTP round-trip to the
// deployed backend (which is blocked in CF during builds). fetchTranscript is
// the three-tier orchestrator from Task 4 of the video-transcript work.
import { fetchTranscript as fetchTranscriptInProcess } from '../srv/lib/youtube-official-transcript.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Load .env file for local development (TUTORIALS_GITHUB_TOKEN, etc.)
const envPath = join(__dirname, '..', '.env')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq)
    const val = trimmed.slice(eq + 1)
    if (!process.env[key]) process.env[key] = val
  }
}

let CACHE_DIR = join(__dirname, '..', '.tutorial-cache')
const CONCURRENCY = 5

// [#208] Build-wide AI quiz generation stats. Accumulates across all
// tutorials in one fetch run; logged at the end as a one-line summary.
const globalCallStats: ExpandStats = { calls: 0, hits: 0, errors: 0 }

export type Channel = 'prod' | 'qa' | 'prerelease'

export function parseChannel(argv: string[] = process.argv): Channel {
  const idx = argv.indexOf('--channel')
  if (idx === -1) return 'prod'
  const v = argv[idx + 1]
  if (v !== 'prod' && v !== 'qa' && v !== 'prerelease') throw new Error(`Unknown channel: ${v}`)
  return v
}

export function getQaCacheDir(channel: Channel): string {
  if (channel === 'qa') return join(__dirname, '..', '.tutorial-cache-qa')
  if (channel === 'prerelease') return join(__dirname, '..', '.tutorial-cache-prerelease')
  return join(__dirname, '..', '.tutorial-cache')
}

export function getHugoContentDir(channel: Channel): string {
  if (channel === 'qa') return join(__dirname, '..', 'hugo', 'content-qa')
  if (channel === 'prerelease') return join(__dirname, '..', 'hugo', 'content-prerelease')
  return join(__dirname, '..', 'hugo', 'content')
}

/**
 * #2974 — Decide whether a QA-channel discovery result is a *degraded* (stale)
 * fetch that the deploy must reject rather than silently ship.
 *
 * The QA channel (`ONLY_CONTRIBUTION_REPOS=true`) fetches the private
 * `sap-tutorials/*-Contribution` repos over github.com **only**. A wrong-host
 * token (e.g. a `github.tools.sap` PAT bridged in by the deploy-watcher WSL
 * wrapper) or an expired one makes GraphQL + REST discovery 401, and
 * `discoverAllTutorials()` fails *soft* — it falls back to the on-disk
 * `_discovery.json` (`source: 'disk'`) or HANA RepoCatalog (`source: 'hana'`)
 * and the per-slug content 404s are collected into an error list that never
 * throws. The step exits 0 and the deploy ships a QA channel built from stale
 * cache minus the private slugs the bad token couldn't reach.
 *
 * A QA fetch is only trustworthy when discovery actually reached GitHub this
 * run — `'github'` (GraphQL) or `'rest'` (live REST fallback, which still
 * proves the token is valid). `'disk'`/`'hana'` mean GitHub was unreachable or
 * the token was rejected → degraded.
 *
 * Scoped to QA: the prod channel tolerates cache fallback by design (it keeps
 * the public site serving during a GitHub outage). `allowStale` is the
 * `ALLOW_STALE_QA` opt-out for a *genuine* github.com outage, where proceeding
 * on stale QA cache is the lesser evil.
 */
export function qaDiscoveryIsDegraded(
  channel: Channel,
  source: DiscoverySource,
  allowStale: boolean,
): boolean {
  if (channel !== 'qa') return false
  if (allowStale) return false
  return source === 'disk' || source === 'hana'
}

/**
 * Front matter for the QA site's root `_index.md`.
 *
 * The QA site has NO rich homepage — the tutorial navigator IS the QA root.
 * Prod renders its navigator from the committed
 * `content/tutorial-navigator/_index.md` (a separate `/tutorial-navigator/`
 * section) while `content/_index.md` renders the homepage. But `content-qa/`
 * is fully gitignored + generated, and the QA fetch only writes `tutorials/**`
 * — so without an explicit root `_index.md`, the QA home falls through to a
 * default layout that emits neither `#browse-data` nor `#tutorial-navigator`,
 * and `verify-qa-build` fails with "#browse-data script tag is absent".
 *
 * `type: tutorial-navigator` + `layout: list` resolves the navigator layout
 * (`layouts/tutorial-navigator/list.html`) at the QA root. That template keys
 * its QA affordances (`data-search-base="/qa-search"`, `data-nav-base`) off
 * `site.Params.qa`, which `hugo.qa.toml` sets — so the same layout produces
 * the QA-correct markers the verify gate requires.
 */
export function qaHomeIndexMarkdown(): string {
  return [
    '---',
    'title: "[QA] Tutorial navigator"',
    'description: "QA preview — browse tutorials built from -Contribution branches."',
    'type: "tutorial-navigator"',
    'layout: "list"',
    '---',
    '',
  ].join('\n')
}

/**
 * Front matter for the QA site's dedicated `/tutorial-navigator/` section
 * (`content-qa/tutorial-navigator/_index.md`).
 *
 * Prod serves its navigator from the committed
 * `content/tutorial-navigator/_index.md` section, flipped to CAP under the
 * `page-tutorial-navigator` BLOB key (#1659 Phase 2) and routed at
 * `/tutorial-navigator/`. The QA channel mirrors that (#1675): this page is
 * emitted by `build:qa` at `public-qa/tutorial-navigator/index.html`,
 * discovered by `discoverPageFiles` (page-key-map.js), and uploaded by
 * `publish-content:qa` as `page-tutorial-navigator` to `tutorials-hana-qa`.
 * The AppRouter route `^/tutorial-navigator-qa/` → `srv-qa`
 * `/content/pages/tutorial-navigator/` (xs-app.json) then serves it,
 * `Tutorial.Author`-scoped.
 *
 * Frontmatter is identical to the root (`qaHomeIndexMarkdown`) — same navigator
 * layout + QA markers. The two coexist: the root renders at `/tutorials-qa/`
 * (served statically), this section at `/tutorial-navigator-qa/` (served from
 * srv-qa HANA), just as prod's homepage and navigator are distinct pages.
 */
export function qaNavigatorPageMarkdown(): string {
  return qaHomeIndexMarkdown()
}

/**
 * Front matter for the prerelease site's root `_index.md`.
 *
 * Mirrors `qaHomeIndexMarkdown` exactly, but uses `params.prerelease` (set by
 * `hugo.prerelease.toml`) instead of `params.qa` to gate nav affordances
 * (data-search-base="/prerelease-search", etc.) in the layouts.
 * The prerelease channel shows ROLE_GATED tutorials only — the navigator IS
 * the root, same as QA.
 */
export function prereleaseHomeIndexMarkdown(): string {
  return [
    '---',
    'title: "[Prerelease] Tutorial navigator"',
    'description: "Prerelease preview — browse ROLE_GATED tutorials not yet publicly listed."',
    'type: "tutorial-navigator"',
    'layout: "list"',
    '---',
    '',
  ].join('\n')
}

/**
 * Front matter for the prerelease site's dedicated `/tutorial-navigator/` section
 * (`content-prerelease/tutorial-navigator/_index.md`).
 *
 * Mirrors the QA pattern (#1675): emitted at `public-prerelease/tutorial-navigator/index.html`,
 * published as `page-tutorial-navigator` BLOB to `tutorials-hana-prerelease`.
 * Byte-identical to `prereleaseHomeIndexMarkdown` (same navigator layout + prerelease markers).
 */
export function prereleaseNavigatorPageMarkdown(): string {
  return prereleaseHomeIndexMarkdown()
}

/**
 * [#3168 Phase 2] Filter `navEntries` for public discovery surfaces (`_nav.json`
 * and `browse.json`). On the `prod` channel, `UNLISTED` and `ROLE_GATED`
 * tutorials must be suppressed from the public navigator and browse cards even
 * when their pages are rendered for direct-URL serving. On `prerelease`, only
 * `ROLE_GATED` entries are already present; on `qa`, all entries pass.
 */
export function filterPublicNavEntries<T extends { slug: string }>(
  entries: T[],
  visibilityBySlug: Map<string, string>,
  channel: Channel,
): T[] {
  if (channel !== 'prod') return entries
  return entries.filter(e => !isPrivateVisibility(visibilityBySlug.get(e.slug.toLowerCase())))
}

/**
 * Visibility predicate for channel-based filtering.
 *
 * - prerelease: only ROLE_GATED tutorials are included (they are not publicly
 *   listed and are exclusively for the prerelease gated navigator shell).
 * - prod: all tutorials pass so Hugo renders HTML pages for LISTED, UNLISTED,
 *   and ROLE_GATED tutorials into hugo/public/tutorials/<slug>/index.html for
 *   single-pass atomic publication to ContentCurrent (#3168 Phase 3).
 *   Public discovery surfaces (_nav.json, browse.json, author_index.json,
 *   sitemaps, RSS, llms-full.txt) independently filter out UNLISTED and
 *   ROLE_GATED via filterPublicNavEntries / .Params.private; serveHandler
 *   hard-gates ROLE_GATED on the public route (404).
 * - qa: all tutorials pass (QA filters by repo, not by visibility).
 *
 * @param visibility — the tutorial's CAP catalog `visibility` field value
 * @param channel — the active build channel
 */
export function keepForChannel(visibility: string | undefined, channel: Channel): boolean {
  const v = visibility ?? ''
  if (channel === 'prerelease') return v === 'ROLE_GATED'
  // prod + qa: keep all tutorials for page generation; public discovery
  // surfaces filter via filterPublicNavEntries / isPrivateVisibility.
  return true
}


/**
 * Prune stale `<slug>.md` files from `cacheDir` — any whose slug is NOT in
 * `discoveredSlugs` gets unlinked. Used at the end of a fetch run to
 * reconcile `actions/cache@v4` restorations against the current discovery
 * set. See the comment block at the call site in `main()` for the full
 * rationale (and the 2026-06-30 orphan-purge regression that prompted it).
 *
 * Pure-ish (no logging — caller decides whether/how to log). Returns the
 * list of pruned slugs and any failures. Sidecar files (`.sha`, `.rules.vr`,
 * `.ai-quiz-cache.json`, etc.) are not touched here — they have independent
 * lifecycles. Special `_*` files are skipped via the same prefix check the
 * downstream consumers use.
 *
 * Slug matching is case-insensitive on both sides to handle the rare legacy
 * cache file that landed in mixed case (CLAUDE.md > "Tutorial slugs are
 * lowercase canonical").
 */
export function pruneStaleTutorialCache(
  cacheDir: string,
  discoveredSlugs: Set<string>
): { stale: string[]; failed: Array<{ slug: string; error: string }> } {
  if (!existsSync(cacheDir)) return { stale: [], failed: [] }
  const cachedMdFiles = readdirSync(cacheDir).filter(f => f.endsWith('.md') && !f.startsWith('_'))
  const stale: string[] = []
  const failed: Array<{ slug: string; error: string }> = []
  for (const f of cachedMdFiles) {
    const slug = f.replace(/\.md$/, '')
    if (discoveredSlugs.has(slug.toLowerCase())) continue
    try {
      unlinkSync(join(cacheDir, f))
      stale.push(slug)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      failed.push({ slug, error })
    }
  }
  return { stale, failed }
}

export type BuildTarget = 'vitepress' | 'hugo'

export function parseTarget(argv: string[]): BuildTarget {
  const idx = argv.indexOf('--target')
  if (idx !== -1 && idx + 1 < argv.length) {
    const val = argv[idx + 1]
    if (val === 'hugo') return 'hugo'
    if (val === 'vitepress') return 'vitepress'
    throw new Error(`Unknown target: ${val}. Must be 'vitepress' or 'hugo'.`)
  }
  return 'vitepress'
}

export function getOutputDir(target: BuildTarget, channel: Channel = 'prod'): string {
  if (target === 'hugo') return join(getHugoContentDir(channel), 'tutorials')
  return join(__dirname, '..', 'site', 'tutorials')
}

export function getNavJsonDir(target: BuildTarget, channel: Channel = 'prod'): string {
  if (target === 'hugo') {
    const staticDir =
      channel === 'qa' ? 'static-qa' :
      channel === 'prerelease' ? 'static-prerelease' :
      'static'
    return join(__dirname, '..', 'hugo', staticDir, 'tutorials')
  }
  return join(__dirname, '..', 'site', 'tutorials')
}

/**
 * Parse the single-slug `slug` input + the comma-separated `slugs` input
 * into a unified `Set<string>` filter, or `null` for full rebuild.
 *
 * - Both empty → `null` (full rebuild).
 * - `slug=foo` → `Set(['foo'])` (back-compat with single-slug refresh).
 * - `slugs=foo,bar,baz` → `Set(['foo','bar','baz'])`.
 * - `slugs="foo, bar , baz"` → `Set(['foo','bar','baz'])` (spaces tolerated).
 * - Both provided → union with dedupe.
 * - Empty tokens (`"foo,,bar"`) silently dropped.
 *
 * Spec: docs/superpowers/specs/2026-06-19-rebuild-content-multi-slug-design.md (#433).
 */
export function parseSlugFilter(slug?: string, slugs?: string): Set<string> | null {
  const set = new Set<string>()
  const single = (slug ?? '').trim()
  if (single) set.add(single)
  for (const tok of (slugs ?? '').split(',')) {
    const t = tok.trim()
    if (t) set.add(t)
  }
  return set.size > 0 ? set : null
}

/**
 * Resolve a requested slug filter against the set of slugs discovery actually
 * returned, tolerating stale/retired slugs.
 *
 * The old guard (#433) hard-failed if ANY requested slug was unknown — correct
 * for an interactive author typo, but wrong for an AUTO-DISPATCHED rebuild whose
 * `TUTORIAL_SLUGS` payload still names a tutorial that has since been retired
 * from source (e.g. `teched2025-genaihub-basic-trial`). One stale slug would nuke
 * the whole QA rebuild on every run until the external dispatch was corrected.
 *
 * Rule: drop unknown slugs with a warning and proceed with the valid ones.
 * Only when EVERY requested slug is unknown (real typo, or the whole batch is
 * stale → nothing to do) is it `fatal` — the caller exits non-zero as before.
 *
 * @param filter — the requested slugs (non-null `Set`)
 * @param discoveredSlugs — slugs discovery returned this run
 * @returns `valid` (requested ∩ discovered), `dropped` (requested − discovered),
 *          and `fatal` (true iff `valid` is empty)
 */
export function applySourceOverride(
  allTutorials: DiscoveredTutorial[],
  slugFilter: Set<string> | null,
  sourceRepo?: string,
  sourceRef?: string,
): DiscoveredTutorial[] {
  if (!slugFilter || slugFilter.size === 0) return allTutorials
  const rawRepo = (sourceRepo ?? '').trim().replace(/^sap-tutorials\//i, '')
  const rawRef = (sourceRef ?? '').trim()
  if (!rawRepo && !rawRef) return allTutorials
  // Strict validation: repo must be alphanumeric/hyphen/underscore/dot; ref must be a safe git ref or 40-hex SHA
  if (rawRepo && !/^[A-Za-z0-9._-]+$/.test(rawRepo)) return allTutorials
  if (rawRef && !/^[A-Za-z0-9._/-]+$/.test(rawRef)) return allTutorials

  const result = [...allTutorials]
  for (const slug of slugFilter) {
    const idx = result.findIndex(t => t.slug === slug)
    if (idx >= 0) {
      result[idx] = {
        slug,
        repo: rawRepo || result[idx].repo,
        branch: rawRef || result[idx].branch,
      }
    } else if (rawRepo) {
      result.push({
        slug,
        repo: rawRepo,
        branch: rawRef || 'main',
      })
    }
  }
  return result
}

export function resolveSlugFilter(
  filter: Set<string>,
  discoveredSlugs: Set<string>,
): { valid: Set<string>; dropped: string[]; fatal: boolean } {
  const valid = new Set<string>()
  const dropped: string[] = []
  for (const slug of filter) {
    if (discoveredSlugs.has(slug)) valid.add(slug)
    else dropped.push(slug)
  }
  return { valid, dropped, fatal: valid.size === 0 }
}

/**
 * [#3429] Seed additional active public/single-repo slugs into `catalogBySlug`
 * on the QA channel without overwriting entries already populated from
 * `allTutorials` (which carry on-disk frontmatter `title` + `time`).
 */
export function seedXrefSlugsIntoCatalog(
  catalogBySlug: Map<string, { title: string; time: number }>,
  xrefSlugs: Iterable<string>,
  catalogTitleBySlug: ReadonlyMap<string, string>,
  excludedSlugs?: ReadonlySet<string>,
): number {
  let added = 0
  for (const rawSlug of xrefSlugs) {
    const slugLc = rawSlug.toLowerCase()
    if (!slugLc || catalogBySlug.has(slugLc)) continue
    if (excludedSlugs?.has(slugLc)) continue
    catalogBySlug.set(slugLc, {
      title: catalogTitleBySlug.get(slugLc) ?? rawSlug,
      time: 0,
    })
    added++
  }
  return added
}

/**
 * Decide how an all-unknown (fatal) slug-targeted filter should be handled,
 * based on who triggered the run.
 *
 * A human `manual` dispatch with an all-unknown filter is a typo → fail-fast
 * (#433). An AUTO-dispatched run (admin-write / scheduled / admin-action — e.g.
 * saving an Admin-UI edit to a tutorial whose slug was retired from the source
 * repos) legitimately resolves to a now-absent slug; that is "nothing to
 * publish", not an error, so it should exit cleanly instead of hard-failing the
 * whole rebuild and firing a false #1373 channel alert.
 *
 * @param triggerSource — the `trigger-source` workflow input (defaults to
 *   'manual' when unset, i.e. an interactive local/CLI run).
 * @returns true to no-op (exit 0); false to keep the fail-fast (exit 1).
 */
export function isAutoDispatchedTrigger(triggerSource: string | undefined): boolean {
  const normalized = (triggerSource ?? '').trim()
  // Empty/unset (including whitespace-only) means an interactive local/CLI run —
  // treat as manual so the #433 fail-fast is preserved. Only an explicit
  // non-manual source (admin-write / scheduled / admin-action:*) is auto-dispatched.
  if (normalized === '' || normalized === 'manual') return false
  return true
}

/**
 * Plan the Phase 2 GitHub metadata prefetch — one task per repo, with the
 * per-repo slug list narrowed to `tutorialSlugFilter` when set.
 *
 * Why this exists (#613): the old Phase 2 code called
 * `fetchGitHubMetaBatch(repo, branch, slugs)` for every repo with every
 * discovered slug, regardless of `tutorialSlugFilter`. For a one-slug
 * rebuild that meant ~4m 40s of GraphQL traffic against ~1400 slugs
 * across ~30 repos. The slug filter was honored at Phase 3 (per-tutorial
 * loop) but never reached Phase 2.
 *
 * This pure helper applies the filter once, drops repos that contribute
 * zero in-filter slugs, and returns the minimal plan. Repos that retain at
 * least one slug pass through with the branch of the first retained
 * tutorial — matching the existing `tuts[0].branch` idiom.
 *
 * @param allTutorials — full discovered tutorial list
 * @param filter — `null` for full rebuild, or a non-null `Set<string>` of
 *                  slugs to keep
 * @returns array of `{ repo, branch, slugs[] }` — one entry per repo that
 *           survived the filter
 */
export function planMetadataPrefetch(
  allTutorials: DiscoveredTutorial[],
  filter: Set<string> | null,
): Array<{ repo: string; branch: string; slugs: string[] }> {
  const byRepo = new Map<string, DiscoveredTutorial[]>()
  for (const t of allTutorials) {
    if (filter && !filter.has(t.slug)) continue
    const list = byRepo.get(t.repo) ?? []
    list.push(t)
    byRepo.set(t.repo, list)
  }
  return Array.from(byRepo.entries()).map(([repo, tuts]) => ({
    repo,
    branch: tuts[0].branch,
    slugs: tuts.map(t => t.slug),
  }))
}

interface ErrorEntry {
  slug: string
  repo: string
  error: string
  timestamp: string
}

/**
 * Select the fetch errors that correspond to *author-requested* slugs on a
 * slug-targeted run — the "missing/misnamed source file" class (e.g. discovery
 * saw `tutorials/<slug>/` but `<slug>.md` 404'd because the author named the
 * file `architecture.md`). These are author content errors, NOT infra
 * failures: the slug never rendered, so it's already absent from `_nav.json`
 * and the publish set, and the rebuild intentionally continues (exit 0) rather
 * than letting one author typo fail the whole job. The CI workflow reads
 * `errors.json` to file a per-tutorial issue against the source repo; this
 * function is the shared, unit-testable definition of "which errored slugs are
 * targeted skips". Returns [] when not slug-targeted (`filter` is null) so the
 * caller emits no per-slug markers on a full rebuild.
 *
 * Pure over its inputs so it's testable without the filesystem/network.
 */
export function targetedSourceErrors(
  errors: ErrorEntry[],
  filter: Set<string> | null,
): ErrorEntry[] {
  if (!filter) return []
  return errors.filter(e => filter.has(e.slug))
}

interface TutorialTiming {
  slug: string
  repo: string
  durationMs: number
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = []
  let idx = 0

  async function worker() {
    while (idx < tasks.length) {
      const i = idx++
      results[i] = await tasks[i]()
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()))
  return results
}

type CacheStatus = 'cached' | 'refreshed' | 'fetched'

async function fetchMarkdown(slug: string, repo: string, branch: string, currentSha: string): Promise<{ content: string; cacheStatus: CacheStatus }> {
  const cacheFile = join(CACHE_DIR, `${slug}.md`)
  const shaFile = join(CACHE_DIR, `${slug}.sha`)

  if (existsSync(cacheFile) && currentSha) {
    const storedSha = existsSync(shaFile) ? readFileSync(shaFile, 'utf-8').trim() : ''
    if (storedSha === currentSha) {
      return { content: readFileSync(cacheFile, 'utf-8'), cacheStatus: 'cached' }
    }
  }

  const hadCache = existsSync(cacheFile)
  const url = `https://raw.githubusercontent.com/sap-tutorials/${repo}/${branch}/tutorials/${slug}/${slug}.md`
  // raw.githubusercontent.com returns 404 (not 401) for unauthenticated reads of
  // private repos. The QA channel only fetches from -Contribution repos, all of
  // which are private — so QA fetches without GITHUB_TOKEN look like missing
  // tutorials. Pass the token through when present; public repos work either way.
  const token = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN
  const headers: Record<string, string> = { 'User-Agent': 'tutorials-ims-build' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetchWithRetry(url, { headers }, { label: `raw:${slug}` })
  if (!res.ok) throw new Error(`Failed to fetch ${slug}: ${res.status}`)
  const content = await res.text()

  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(cacheFile, content, 'utf-8')
  if (currentSha) writeFileSync(shaFile, currentSha, 'utf-8')

  return { content, cacheStatus: hadCache ? 'refreshed' : 'fetched' }
}

function writeVitePressPage(
  slug: string,
  title: string,
  description: string,
  time: number,
  level: string,
  tags: string[],
  primaryTag: string,
  author: string,
  authorProfile: string,
  youWillLearn: string[],
  prerequisites: string,
  steps: TutorialStep[],
  nav: TutorialNavEntry,
  lastUpdated: string,
  createdAt: string,
  contributors: Array<{ name: string; login: string; email: string; avatarUrl: string }>,
  outputDir: string,
  registry: TagLabelRegistry = {},
): void {
  const OUTPUT_DIR = outputDir
  const cleanTags = tags.map(t => t.replace(/\\/g, ''))
  const cleanPrimaryTag = primaryTag.replace(/\\/g, '')

  const dedupedRawSlugs = [...new Set([cleanPrimaryTag, ...cleanTags])].filter(s => s.length > 0)

  const fm: Record<string, unknown> = {
    layout: 'tutorial',
    slug,
    title,
    description,
    time,
    level,
    tags: cleanTags,
    primaryTag: cleanPrimaryTag,
    author,
    authorProfile,
    stepCount: steps.length,
    prev: nav.prev,
    next: nav.next,
    displayTags: dedupedRawSlugs.map(s => humanizeTag(s, registry)).filter(t => t.length > 0),
    displayTagSlugs: dedupedRawSlugs,
    youWillLearn,
    prerequisites: sanitizeStepContent(cleanPrerequisites(prerequisites)),
    lastUpdated: lastUpdated || null,
    createdAt: createdAt || null,
    contributors: contributors.slice(0, 10).map(c => ({ login: c.login, name: c.name, email: c.email, avatarUrl: c.avatarUrl })),
    steps: steps.map(s => ({ number: s.number, title: s.title })),
  }

  if (nav.missionId) fm.missionId = nav.missionId
  if (nav.missionTitle) fm.missionTitle = nav.missionTitle
  if (nav.missionSlug) fm.missionSlug = nav.missionSlug
  if (nav.groupId) fm.groupId = nav.groupId
  if (nav.groupTitle) fm.groupTitle = nav.groupTitle
  if (nav.groupSlug) fm.groupSlug = nav.groupSlug

  const frontmatter = `---\n${yamlStringify(fm).trimEnd()}\n---\n\n`

const ALLOWED_TAGS = new Set(['TutorialStep', 'OptionTabs', 'template'])

function escapeHtmlTags(text: string): string {
  return text
    .replace(/<(\/?)\s*([a-zA-Z][a-zA-Z0-9:._-]*)[^>]*\/?>/g, (match, _slash: string, tagName: string) => {
      if (ALLOWED_TAGS.has(tagName)) return match
      return match.replace(/</g, '&lt;').replace(/>/g, '&gt;')
    })
    .replace(/<\?[^>]*\?>/g, (match) => match.replace(/</g, '&lt;').replace(/>/g, '&gt;'))
    .replace(/\{\{/g, '&#123;&#123;')
    .replace(/\}\}/g, '&#125;&#125;')
}

function sanitizeStepContent(content: string): string {
  const lines = content.split('\n')
  let inCodeFence = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceIndent = 0

  const result = lines.map(line => {
    if (inCodeFence) {
      const closeMatch = line.match(/^(\s*)(```+|~~~+)\s*$/)
      if (closeMatch && closeMatch[2].charAt(0) === fenceChar && closeMatch[2].length >= fenceLen) {
        inCodeFence = false
        return closeMatch[2]
      }
      if (fenceIndent > 0 && line.length > 0) {
        const stripped = line.replace(new RegExp(`^ {0,${fenceIndent}}`), '')
        return stripped
      }
      return line
    }

    const openMatch = line.match(/^(\s*)(```+|~~~+)(.*)$/)
    if (openMatch) {
      inCodeFence = true
      fenceChar = openMatch[2].charAt(0)
      fenceLen = openMatch[2].length
      fenceIndent = openMatch[1].length
      return openMatch[2] + openMatch[3]
    }

    return escapeHtmlTags(line)
  })

  return result.join('\n')
}

function balanceComponentTags(content: string): string {
  const tagStack: string[] = []
  const opens: Array<{ tag: string; idx: number }> = []
  const closes: Array<{ tag: string; idx: number; len: number }> = []

  const openRe = /<(OptionTabs|template)[\s>]/g
  const closeRe = /<\/(OptionTabs|template)\s*>/g

  let m
  while ((m = openRe.exec(content)) !== null) {
    opens.push({ tag: m[1], idx: m.index })
  }
  while ((m = closeRe.exec(content)) !== null) {
    closes.push({ tag: m[1], idx: m.index, len: m[0].length })
  }

  const openStack: string[] = []
  const orphanCloses: Array<{ idx: number; len: number }> = []

  const all = [
    ...opens.map(o => ({ ...o, type: 'open' as const, len: 0 })),
    ...closes.map(c => ({ ...c, type: 'close' as const })),
  ].sort((a, b) => a.idx - b.idx)

  for (const item of all) {
    if (item.type === 'open') {
      openStack.push(item.tag)
    } else {
      const lastIdx = openStack.lastIndexOf(item.tag)
      if (lastIdx !== -1) {
        openStack.splice(lastIdx, 1)
      } else {
        orphanCloses.push({ idx: item.idx, len: item.len })
      }
    }
  }

  let result = content
  for (const orphan of orphanCloses.reverse()) {
    result = result.slice(0, orphan.idx) + result.slice(orphan.idx + orphan.len)
  }

  let suffix = ''
  for (let i = openStack.length - 1; i >= 0; i--) {
    suffix += `\n</${openStack[i]}>`
  }
  return suffix ? result + suffix : result
}

  const stepsMd = steps.map(step =>
    `<TutorialStep :number="${step.number}" title="${step.title.replace(/"/g, '&quot;')}" slug="${slug}">\n\n${balanceComponentTags(sanitizeStepContent(step.content))}\n\n</TutorialStep>`
  ).join('\n\n')

  const content = `${frontmatter}${stepsMd}\n`

  mkdirSync(OUTPUT_DIR, { recursive: true })
  writeFileSync(join(OUTPUT_DIR, `${slug}.md`), content, 'utf-8')
}

export function writeHugoPage(
  slug: string,
  title: string,
  description: string,
  time: number,
  level: string,
  tags: string[],
  primaryTag: string,
  author: string,
  authorProfile: string,
  youWillLearn: string[],
  prerequisites: string,
  steps: TutorialStep[],
  nav: TutorialNavEntry,
  lastUpdated: string,
  createdAt: string,
  contributors: Array<{ name: string; login: string; email: string; avatarUrl: string }>,
  githubLogin: string | null,
  outputDir: string,
  registry: TagLabelRegistry = {},
  hasOsOptions: boolean = false,
  intro: string = '',
  video: import('./parsers/types.js').NormalizedVideo | null = null,
  semaphoreMap: Record<string, string> = {},
  osList: string[] = [],
  variables?: import('./parsers/variables.js').TutorialVariable[],
  syncKeysUsed?: Set<string>,
  syncGroups?: import('./parsers/types.js').TutorialFrontmatter['syncGroups'],
  testedWith?: import('./parsers/types.js').TutorialFrontmatter['testedWith'],
  requires?: import('./parsers/types.js').TutorialFrontmatter['requires'],
  visibility?: string,
  communityThreadUrl?: string,
): void {
  const content = renderHugoFrontmatter({
    slug,
    title,
    description,
    time,
    level,
    tags,
    primaryTag,
    author,
    authorProfile,
    youWillLearn,
    prerequisites,
    steps,
    nav,
    lastUpdated,
    createdAt,
    contributors,
    githubLogin,
    registry,
    hasOsOptions,
    osList,
    intro,
    video,
    semaphoreMap,
    variables,
    syncKeysUsed,
    syncGroups,
    testedWith,
    requires,
    private: isPrivateVisibility(visibility),
    communityThreadUrl,
  })

  mkdirSync(outputDir, { recursive: true })
  writeFileSync(join(outputDir, `${slug}.md`), content, 'utf-8')
}

function serializeYamlValue(val: unknown): string {
  if (val === null || val === undefined) return 'null'
  if (Array.isArray(val)) {
    // String arrays — keep the original simple inline-friendly emission so
    // existing patched fields (recommendations, etc.) read identically.
    if (val.every(v => typeof v === 'string')) {
      return `\n${(val as string[]).map(s => `  - ${JSON.stringify(s)}`).join('\n')}`
    }
    // Rich arrays (e.g. [#172] missionAltGroups). Render via YAML and indent
    // so the value lands as a block sequence under the key.
    const yaml = yamlStringify(val).trimEnd()
    const indented = yaml.split('\n').map(l => `  ${l}`).join('\n')
    return `\n${indented}`
  }
  if (typeof val === 'string') return JSON.stringify(val)
  return String(val)
}

function patchTutorialFrontmatter(slug: string, nav: TutorialNavEntry, outputDir: string, target: BuildTarget = 'vitepress'): void {
  const filePath = join(outputDir, `${slug}.md`)
  if (!existsSync(filePath)) return

  const raw = readFileSync(filePath, 'utf-8')
  const endOfFm = raw.indexOf('\n---\n\n', 4)
  if (endOfFm === -1) return

  const body = raw.slice(endOfFm + 6)
  const fmBlock = raw.slice(4, endOfFm)
  const lines = fmBlock.split('\n')

  // Widened from `string | number | string[] | null` to `unknown` so this map
  // can carry [#172] missionAltGroups (an `AltGroup[]` of objects).
  // serializeYamlValue handles each shape.
  const patchFields: Record<string, unknown> = {
    prev: nav.prev,
    next: nav.next,
  }
  if (nav.missionId) patchFields.missionId = nav.missionId
  if (nav.missionTitle) patchFields.missionTitle = nav.missionTitle
  if (nav.missionSlug) patchFields.missionSlug = nav.missionSlug
  if (nav.groupId) patchFields.groupId = nav.groupId
  if (nav.groupTitle) patchFields.groupTitle = nav.groupTitle
  if (nav.groupSlug) patchFields.groupSlug = nav.groupSlug
  if (nav.recommendations && nav.recommendations.length > 0) {
    patchFields.recommendations = nav.recommendations
  }
  if (nav.missionAltGroups && nav.missionAltGroups.length > 0) {
    patchFields.missionAltGroups = nav.missionAltGroups
  }

  const existingKeys = new Set(lines.map(l => l.match(/^(\w+):/)?.[1]).filter(Boolean))
  const updatedLines = lines.map(line => {
    const keyMatch = line.match(/^(\w+):/)
    if (keyMatch && keyMatch[1] in patchFields) {
      const val = patchFields[keyMatch[1]]
      return `${keyMatch[1]}: ${serializeYamlValue(val)}`
    }
    return line
  })

  for (const [key, val] of Object.entries(patchFields)) {
    if (!existingKeys.has(key)) {
      updatedLines.push(`${key}: ${serializeYamlValue(val)}`)
    }
  }

  const content = `---\n${updatedLines.join('\n')}\n---\n\n${body}`
  writeFileSync(filePath, content, 'utf-8')
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = ((ms % 60_000) / 1000).toFixed(1)
  return `${mins}m ${secs}s`
}

async function fetchTagLabelRegistry(): Promise<TagLabelRegistry> {
  const capBaseUrl = process.env.CAP_BASE_URL ?? 'http://localhost:4004'
  const url = `${capBaseUrl}/build/tag-labels`
  try {
    const res = await fetchCapWithRetry(url, undefined, { label: 'tag-labels' })
    if (!res.ok) {
      console.warn(`[tag-labels] ${url} returned ${res.status} — falling back to heuristic for all tags`)
      return {}
    }
    const map = await res.json() as TagLabelRegistry
    console.log(`[tag-labels] loaded ${Object.keys(map).length} (slug, label) pairs from ${url}`)
    return map
  } catch (e) {
    console.warn(`[tag-labels] fetch failed (${(e as Error).message}) — falling back to heuristic for all tags`)
    return {}
  }
}

async function fetchSemaphoreMap(): Promise<Record<string, string>> {
  const capBaseUrl = process.env.CAP_BASE_URL ?? 'http://localhost:4004'
  const url = `${capBaseUrl}/build/tag-semaphore`
  try {
    const res = await fetchCapWithRetry(url, undefined, { label: 'tag-semaphore' })
    if (!res.ok) {
      console.warn(`[tag-semaphore] ${url} returned ${res.status} — no sm_tech_ids will be emitted`)
      return {}
    }
    const body = await res.json() as { map?: Record<string, string> }
    const map = body.map ?? {}
    console.log(`[tag-semaphore] loaded ${Object.keys(map).length} (mdFormat, semaphoreId) pairs from ${url}`)
    return map
  } catch (e) {
    console.warn(`[tag-semaphore] fetch failed (${(e as Error).message}) — no sm_tech_ids will be emitted`)
    return {}
  }
}

// [#2800] Transcript fetcher for the build-time AI video-quiz path. Uses the
// in-process fetchTranscript from youtube-official-transcript.js (Task 4),
// which uses the YouTube OAuth + Data API directly and never needs a deployed
// CAP backend — eliminating the CF-blocked HTTP round-trip of the old impl.
// Returns { source:'none', segments:[] } on any failure so expandAiAuthored
// drops the video quiz and the build never fails on a bad/unreachable video.
async function fetchTranscriptViaHttp(
  videoId: string,
): Promise<{ source: 'uploaded' | 'auto' | 'description' | 'none'; segments: Array<{ start: number; text: string }> }> {
  try {
    return await fetchTranscriptInProcess(videoId)
  } catch (e) {
    console.warn(`[ai-author] transcript fetch failed (${(e as Error).message}) — dropping video quiz`)
    return { source: 'none', segments: [] }
  }
}

async function main() {
  const totalStart = performance.now()
  const regenerateMode = process.argv.includes('--regenerate')
  const discoverOnly = process.argv.includes('--discover-only')
  let tutorialSlugFilter = parseSlugFilter(process.env.TUTORIAL_SLUG, process.env.TUTORIAL_SLUGS)
  const target = parseTarget(process.argv)
  const channel = parseChannel(process.argv)
  // QA channel: discover only -Contribution repos via inverse filter in github.ts.
  // Set BEFORE discoverAllTutorials() runs so the filter sees the env var.
  if (channel === 'qa') process.env.ONLY_CONTRIBUTION_REPOS = 'true'
  // Reassign module-level CACHE_DIR so fetchMarkdown() and helper functions
  // referencing it transparently use the channel-specific cache.
  CACHE_DIR = getQaCacheDir(channel)
  const OUTPUT_DIR = getOutputDir(target, channel)
  const NAV_JSON_DIR = getNavJsonDir(target, channel)

  // Defense-in-depth: write a .channel marker into the cache dir so an accidental
  // cross-channel run is detectable post-hoc.
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(join(CACHE_DIR, '.channel'), channel, 'utf-8')

  console.log(`[channel] ${channel} (cache: ${CACHE_DIR}, content: ${OUTPUT_DIR})\n`)

  // [ai-quiz cold-cache guard] The AI-quiz cache (.tutorial-cache/<slug>.ai-quiz-cache.json)
  // is git-ignored and worktree-local. In CI it's restored by actions/cache@v4, but a
  // LOCAL deploy from a FRESH worktree starts cold, forcing every [AUTOAUTHOR_*] tutorial
  // to regenerate from the LLM (~30 min on a full rebuild) — the "deploy is just slow"
  // trap. Seed from a warm primary-tree cache when AI_QUIZ_CACHE_SEED_DIR points at one,
  // and ALWAYS warn loudly when the cache is still cold so it's never a silent surprise.
  {
    // Resolve the primary-tree cache to seed from. Explicit env var wins; else
    // auto-detect when running inside a .claude/worktrees/<name>/ checkout by
    // walking up to the main repo root and using its matching cache dir. This
    // makes the common "deploy from a fresh worktree" path warm with zero config.
    const seedDir = process.env.AI_QUIZ_CACHE_SEED_DIR ?? autoDetectPrimaryCacheDir(CACHE_DIR)
    const seedResult = seedAiQuizCache(CACHE_DIR, seedDir)
    if (seedResult.cold) console.warn(seedResult.message)
    else console.log(seedResult.message)
    console.log()
  }

  // QA channel: the QA site has NO rich homepage — the tutorial navigator IS
  // the QA root. Without an explicit `content-qa/_index.md`, the QA home falls
  // through to a default layout that emits neither `#browse-data` nor
  // `#tutorial-navigator`, and `verify-qa-build` fails. Emit the navigator-as-
  // root index (see qaHomeIndexMarkdown for the full rationale).
  if (target === 'hugo' && channel === 'qa') {
    const qaRoot = getHugoContentDir(channel)
    mkdirSync(qaRoot, { recursive: true })
    writeFileSync(join(qaRoot, '_index.md'), qaHomeIndexMarkdown(), 'utf-8')
    console.log('  [channel] wrote content-qa/_index.md (navigator layout as QA root)\n')

    // #1675: also emit a dedicated `/tutorial-navigator/` section so `build:qa`
    // produces `public-qa/tutorial-navigator/index.html`, which
    // `publish-content:qa` uploads as the `page-tutorial-navigator` BLOB to
    // `tutorials-hana-qa`. The AppRouter route `/tutorial-navigator-qa/` →
    // srv-qa `/content/pages/tutorial-navigator/` then serves it, mirroring
    // prod's CAP-served navigator (#1659 Phase 2). See qaNavigatorPageMarkdown.
    const qaNavDir = join(qaRoot, 'tutorial-navigator')
    mkdirSync(qaNavDir, { recursive: true })
    writeFileSync(join(qaNavDir, '_index.md'), qaNavigatorPageMarkdown(), 'utf-8')
    console.log('  [channel] wrote content-qa/tutorial-navigator/_index.md (page-tutorial-navigator)\n')
  }

  // Prerelease channel: same no-homepage pattern as QA — the navigator IS the
  // root. Mirrors QA's _index.md + tutorial-navigator/ section pattern so the
  // same navigator layout resolves, using site.Params.prerelease for gating.
  if (target === 'hugo' && channel === 'prerelease') {
    const prereleaseRoot = getHugoContentDir(channel)
    mkdirSync(prereleaseRoot, { recursive: true })
    writeFileSync(join(prereleaseRoot, '_index.md'), prereleaseHomeIndexMarkdown(), 'utf-8')
    console.log('  [channel] wrote content-prerelease/_index.md (navigator layout as prerelease root)\n')

    const prereleaseNavDir = join(prereleaseRoot, 'tutorial-navigator')
    mkdirSync(prereleaseNavDir, { recursive: true })
    writeFileSync(join(prereleaseNavDir, '_index.md'), prereleaseNavigatorPageMarkdown(), 'utf-8')
    console.log('  [channel] wrote content-prerelease/tutorial-navigator/_index.md (page-tutorial-navigator)\n')
  }

  let allTutorials: DiscoveredTutorial[]
  // Tier of the discovery result. Only 'github' is authoritative enough to drive
  // the fail-loud slug-existence catalog below — a disk/hana/rest fallback may be
  // a stale or partial slug set, so we fail-open (undefined catalog) on those.
  let discoverySource: DiscoverySource | undefined
  let extraXrefSlugs: string[] = []
  let discoveryMs = 0
  let metaMs = 0

  const DISCOVERY_CACHE = join(CACHE_DIR, '_discovery.json')

  if (discoverOnly) {
    if (!process.env.GITHUB_TOKEN && !process.env.TUTORIALS_GITHUB_TOKEN) {
      console.error('ERROR: GITHUB_TOKEN or TUTORIALS_GITHUB_TOKEN is required for --discover-only.')
      process.exit(1)
    }
    console.log('Running DISCOVERY ONLY mode (builds repo mapping for image URLs)\n')
    const discoveryStart = performance.now()
    const { tutorials: discovered } = await discoverAllTutorials()
    const discoveryMap: Record<string, { slug: string; repo: string; branch: string }> = {}
    for (const t of discovered) discoveryMap[t.slug] = t
    mkdirSync(dirname(DISCOVERY_CACHE), { recursive: true })
    writeFileSync(DISCOVERY_CACHE, JSON.stringify(discoveryMap, null, 2), 'utf-8')
    console.log(`\nSaved discovery map for ${discovered.length} tutorials to ${DISCOVERY_CACHE}`)
    console.log(`Done in ${formatDuration(performance.now() - discoveryStart)}`)
    return
  }

  if (regenerateMode) {
    console.log('Running in REGENERATE mode (from cache only, no GitHub API calls)\n')
    const cachedFiles = existsSync(CACHE_DIR)
      ? readdirSync(CACHE_DIR).filter(f => f.endsWith('.md')).map(f => f.replace('.md', ''))
      : []
    if (cachedFiles.length === 0) {
      console.error('ERROR: No cached tutorials found. Run without --regenerate first.')
      process.exit(1)
    }
    const discoveryMap: Record<string, { slug: string; repo: string; branch: string }> = existsSync(DISCOVERY_CACHE)
      ? JSON.parse(readFileSync(DISCOVERY_CACHE, 'utf-8'))
      : {}
    allTutorials = cachedFiles.map(slug => discoveryMap[slug] || { slug, repo: 'unknown', branch: 'main' })
    {
      const excluded = await fetchExcludedSlugs({
        baseUrl: process.env.CAP_BASE_URL ?? 'http://localhost:4004',
        apiKey: process.env.CONTENT_API_KEY,
      })
      if (excluded.size) allTutorials = applyExclusion(allTutorials, excluded)
    }
    const unknownCount = allTutorials.filter(t => t.repo === 'unknown').length
    if (unknownCount > 0) {
      console.warn(`WARNING: ${unknownCount}/${allTutorials.length} tutorials have unknown repo (images will break).`)
      console.warn(`  Run with --discover-only first to build the repo mapping.\n`)
    }
    console.log(`Found ${allTutorials.length} cached tutorials\n`)
  } else {
    if (!process.env.GITHUB_TOKEN && !process.env.TUTORIALS_GITHUB_TOKEN) {
      console.error('ERROR: GITHUB_TOKEN or TUTORIALS_GITHUB_TOKEN is required for the GraphQL API.')
      console.error('  Set the token in .env or as an environment variable.')
      console.error('  Or use --regenerate to rebuild from cache.\n')
      process.exit(1)
    }

    // ── Phase 1: Discovery via GraphQL ──
    console.log('Phase 1: Discovering tutorials via GraphQL...\n')
    const discoveryStart = performance.now()

    const discovery = await discoverAllTutorials()
    allTutorials = discovery.tutorials
    discoverySource = discovery.source
    extraXrefSlugs = discovery.xrefSlugs ?? []

    // #2974 — Fail LOUD on a degraded QA fetch. QA discovery that fell back to
    // the disk/HANA cache means the github.com token couldn't reach the private
    // *-Contribution repos (wrong-host or expired token), so the QA channel
    // would bake from stale cache minus the private slugs. Exit non-zero so the
    // deploy (deploy-mta.cjs Step 2.7) aborts instead of shipping degraded QA.
    // Opt out with ALLOW_STALE_QA=true during a genuine github.com outage.
    if (qaDiscoveryIsDegraded(channel, discovery.source, process.env.ALLOW_STALE_QA === 'true')) {
      console.error(
        `\n✗ [channel=qa] discovery degraded to '${discovery.source}' fallback — the github.com token ` +
        `could not reach the private sap-tutorials/*-Contribution repos.\n` +
        `  A QA channel built now would ship STALE cache missing private slugs (see #2974).\n` +
        `  Fix: bridge a github.com token (NOT github.tools.sap) with read access to the\n` +
        `  *-Contribution repos into GITHUB_TOKEN/TUTORIALS_GITHUB_TOKEN.\n` +
        `  To proceed anyway during a genuine github.com outage, set ALLOW_STALE_QA=true.\n`,
      )
      process.exit(1)
    }
    // #2585 — skip DELETED/INACTIVE tutorials before any downstream consumer
    // (cache write, HANA baseline, task map). Fail-open: unreachable endpoint
    // → empty set → no filtering.
    {
      const excluded = await fetchExcludedSlugs({
        baseUrl: process.env.CAP_BASE_URL ?? 'http://localhost:4004',
        apiKey: process.env.CONTENT_API_KEY,
      })
      if (excluded.size) {
        const before = allTutorials.length
        allTutorials = applyExclusion(allTutorials, excluded)
        extraXrefSlugs = extraXrefSlugs.filter((s) => !excluded.has(s.toLowerCase()))
        console.log(`[fetch] excluded ${before - allTutorials.length} DELETED/INACTIVE tutorial(s) from discovery`)
      }
    }
    discoveryMs = performance.now() - discoveryStart

    // [#1729] Single-repo PR-driven QA override: when TUTORIAL_SOURCE_REPO
    // and/or TUTORIAL_SOURCE_REF are set on a slug-targeted QA build, point the
    // target slug(s) at that repository and PR ref/SHA before writing the
    // discovery cache or resolving the slug filter.
    if (channel !== 'prod' && tutorialSlugFilter) {
      allTutorials = applySourceOverride(
        allTutorials,
        tutorialSlugFilter,
        process.env.TUTORIAL_SOURCE_REPO,
        process.env.TUTORIAL_SOURCE_REF,
      )
    }

    // Persist discovery mapping so --regenerate can resolve image URLs
    const discoveryMap: Record<string, { slug: string; repo: string; branch: string }> = {}
    for (const t of allTutorials) discoveryMap[t.slug] = t
    mkdirSync(dirname(DISCOVERY_CACHE), { recursive: true })
    writeFileSync(DISCOVERY_CACHE, JSON.stringify(discoveryMap, null, 2), 'utf-8')

    // Only refresh HANA RepoCatalog when discovery came from GitHub AND the run
    // covers all tutorials AND we're on the prod channel. The discovery baseline
    // (disk + HANA RepoCatalog) is a prod artifact: QA's Contribution-only repo
    // set must never poison the prod fallback list. Uploading disk/HANA fallback
    // data would also advance lastSyncedAt and falsely signal freshness during a
    // prolonged GitHub outage. Slug-filtered runs are partial by design.
    if (channel !== 'prod') {
      console.log(`[fetch-tutorials] channel=${channel} — skipping discovery baseline + HANA RepoCatalog upload (prod-only artifact)`)
    } else if (discovery.source === 'github') {
      // Always upload full GraphQL discovery to HANA RepoCatalog on prod (even when
      // tutorialSlugFilter is set for a slug-targeted webhook rebuild), because
      // discoverAllTutorials() discovers the complete org catalog BEFORE slug
      // filtering at line 1115. Skipping this left newly created tutorials with
      // repositoryName=null in MyTutorialsView until the next full rebuild.
      await uploadDiscoveryToHana(allTutorials)
      if (!tutorialSlugFilter) {
        saveDiscoveryBaseline(allTutorials)
      }
    } else {
      console.log(`  [repo-catalog] skipping HANA upload — discovery came from ${discovery.source} fallback`)
    }

    console.log(`\nDiscovered ${allTutorials.length} tutorials (${formatDuration(discoveryMs)})\n`)

    // Validate slug filter and bust its markdown cache so it gets re-fetched.
    // Other tutorials will be regenerated from cached markdown (see Phase 3).
    if (tutorialSlugFilter) {
      // Resolve the requested slugs against what discovery actually returned.
      // A stale/retired slug in an auto-dispatched TUTORIAL_SLUGS payload is
      // dropped with a warning so the rest of the rebuild proceeds (#2873);
      // only an ALL-unknown filter (real typo / fully-stale batch) is fatal,
      // preserving the #433 fail-fast for author typos.
      const discoveredSlugs = new Set(allTutorials.map(t => t.slug))
      const { valid, dropped, fatal } = resolveSlugFilter(tutorialSlugFilter, discoveredSlugs)
      if (dropped.length > 0) {
        console.warn(`WARNING: dropping ${dropped.length} unknown slug(s) from filter: ${dropped.join(', ')}`)
        console.warn(`  Discovery returned ${allTutorials.length} slugs from source: ${discovery.source}`)
      }
      if (fatal) {
        // An all-unknown filter means every requested slug is gone from source
        // discovery. For a HUMAN-authored manual dispatch this is a typo — keep
        // the #433 fail-fast. But an AUTO-dispatched run (admin-write / scheduled /
        // admin-action — e.g. saving an edit to a tutorial whose slug was retired
        // from the source repos) legitimately resolves to a now-absent slug; that
        // is "nothing to publish", not an error. Exit 0 so it doesn't hard-fail the
        // whole rebuild and fire a false #1373 channel alert.
        const triggerSource = process.env.TRIGGER_SOURCE
        const slugList = [...tutorialSlugFilter].join(', ')
        if (isAutoDispatchedTrigger(triggerSource)) {
          console.warn(`NOTE: auto-dispatched (${(triggerSource ?? '').trim() || 'unknown'}) slug-targeted run resolved only retired slug(s): ${slugList}`)
          console.warn(`  Discovery returned ${allTutorials.length} slugs from source: ${discovery.source}. Nothing to publish — exiting cleanly.`)
          process.exit(0)
        }
        console.error(`ERROR: no known slug(s) in filter (all ${tutorialSlugFilter.size} unknown): ${slugList}`)
        console.error(`  Discovery returned ${allTutorials.length} slugs from source: ${discovery.source}`)
        process.exit(1)
      }
      // Narrow the filter to the valid slugs for all downstream use.
      tutorialSlugFilter = valid
      // Source-attributed log line so authors can see how their inputs combined.
      const fromSlug = (process.env.TUTORIAL_SLUG ?? '').trim()
      const fromSlugs = (process.env.TUTORIAL_SLUGS ?? '')
        .split(',').map(s => s.trim()).filter(Boolean)
      const filterList = [...tutorialSlugFilter].join(', ')
      if (fromSlug && fromSlugs.length > 0) {
        console.log(`[slug-filter] ${tutorialSlugFilter.size} slug(s) (1 from slug, ${fromSlugs.length} from slugs): ${filterList}`)
      } else {
        console.log(`[slug-filter] ${tutorialSlugFilter.size} slug(s): ${filterList}`)
      }
      // Bust each requested slug's markdown cache so it gets re-fetched.
      for (const slug of tutorialSlugFilter) {
        const match = allTutorials.find(t => t.slug === slug)!  // already validated above
        const targetCacheFile = join(CACHE_DIR, `${slug}.md`)
        if (existsSync(targetCacheFile)) {
          unlinkSync(targetCacheFile)
          console.log(`[slug-filter] busted cache for ${slug} (${match.repo}@${match.branch}) — will be re-fetched`)
        } else {
          console.log(`[slug-filter] no cache to bust for ${slug} — fresh fetch will run`)
        }
      }
      const remaining = allTutorials.length - tutorialSlugFilter.size
      console.log(`[slug-filter] ${remaining} other tutorials will be regenerated from cache\n`)
    }

    // ── Phase 2: Batch prefetch GitHub metadata via GraphQL ──
    // #613: scope the prefetch to `tutorialSlugFilter` when set. Without this
    // filter, a one-slug rebuild paid ~4m 40s of GraphQL traffic against the
    // full ~1400-slug catalog. The plan helper drops repos with no in-filter
    // slugs entirely and narrows each retained repo's slug list. The Phase 3
    // loop downstream still reads non-target slug metadata from the disk cache
    // (`.tutorial-cache/github-meta.json`), with a per-call singleton fetch
    // as the cache-miss fallback. Net effect: slug-targeted runs go from ~5m
    // to a few seconds in this phase.
    console.log('Phase 2: Prefetching GitHub metadata (batched GraphQL)...\n')
    const metaStart = performance.now()

    const repoPlan = planMetadataPrefetch(allTutorials, tutorialSlugFilter)
    if (tutorialSlugFilter) {
      const totalSlugs = repoPlan.reduce((n, p) => n + p.slugs.length, 0)
      console.log(`  [slug-filter] scoped Phase 2 to ${repoPlan.length} repo(s) / ${totalSlugs} slug(s) — skipping ${allTutorials.length - totalSlugs} slug(s) outside the filter\n`)
    }

    const metaTasks = repoPlan.map(({ repo, branch, slugs }) => async () => {
      console.log(`  ${repo}: ${slugs.length} tutorials...`)
      await fetchGitHubMetaBatch(repo, branch, slugs)
    })

    await runWithConcurrency(metaTasks, 3)

    metaMs = performance.now() - metaStart
    console.log(`\nMetadata prefetch complete (${formatDuration(metaMs)})\n`)
  }

  // ── Phase 3: Process tutorials (fetch markdown, parse, generate pages) ──
  console.log('Phase 3: Processing tutorials...\n')
  const processStart = performance.now()

  // Fetch tag label registry once before the tutorial loop.
  // An empty map is returned on failure; all tags fall back to the heuristic.
  const tagRegistry = await fetchTagLabelRegistry()

  // sm_tech_ids restoration: product-tag semaphore IDs for frontmatter emit.
  // Empty on failure → no sm_tech_ids meta (fail-open).
  const semaphoreMap = await fetchSemaphoreMap()

  // ── Content-cache fast path (Workstream C, flag-gated: CONTENT_CACHE_FAST_PATH) ──
  // On a slug-targeted run, reuse the previously-generated content for non-target
  // slugs instead of recomposing all ~1400 (the bulk of Phase 3's cost). TWO gates,
  // both must hold or we full-regenerate:
  //   1. The CI actions/cache KEY (parser-source hash) governs whether the generated
  //      tree + sidecar were even restored — a parser change misses the cache.
  //   2. A runtime feed fingerprint over the CAP catalog + tag-labels — the
  //      deterministic drivers of non-target frontmatter (prev/next/mission/
  //      displayTags). Co-completions are excluded: they are empty on warm-CAP-cache
  //      runs (fetched only on a cold cache in Phase 4) and their recommendations are
  //      client-hydrated, so they can't make a cached page's static output wrong.
  // Fail-open everywhere: no sidecar / fingerprint mismatch / missing file → full regen.
  const CONTENT_CACHE_FAST_PATH = process.env.CONTENT_CACHE_FAST_PATH === 'true'
  // Sidecar lives in a dedicated dir cached by the SAME parser-source-hashed
  // actions/cache key as hugo/content/tutorials, so a parser change busts both
  // together (the generated .md files vanish → the per-slug existsSync guard
  // falls through to recompose). Kept OUT of .tutorial-cache (whose key has no
  // parser hash) and OUT of hugo/data (Hugo would load it as site.Data).
  const contentSidecarPath = join(__dirname, '..', '.content-cache', 'content-cache-sidecar.json')
  const decisionFingerprint = computeFeedFingerprint({ catalog: loadCapCache(), tagLabels: tagRegistry, semaphore: semaphoreMap })
  // #2766 — render-pipeline token over parser/template/CSS source. Folded into
  // the reuse decision so a parser/compose CODE change on unchanged source busts
  // build-time reuse even on QA (where allowFeedDrift waives the feed gate).
  // Computed from the worktree root (__dirname is scripts/, so one level up).
  const currentPipelineToken = computePipelineToken({ root: join(__dirname, '..') })
  const restoredSidecar = CONTENT_CACHE_FAST_PATH ? readSidecar(contentSidecarPath) : null
  const fastPath = decideFastPath({
    flagEnabled: CONTENT_CACHE_FAST_PATH,
    isSlugTargeted: !!tutorialSlugFilter,
    sidecar: restoredSidecar,
    currentFingerprint: decisionFingerprint,
    currentPipelineToken,
    sidecarPipelineToken: restoredSidecar?.pipelineToken,
    // QA and prerelease are author-preview channels that rebuild rarely, so
    // their cached feed fingerprints are almost always stale vs prod's
    // frequently-republished catalog — which would force a ~10-min full regen
    // for a single-slug preview. Allow reuse of cached non-target pages despite
    // feed drift on QA/prerelease (the target slug is always regenerated).
    // Prod keeps strict freshness.
    allowFeedDrift: channel === 'qa' || channel === 'prerelease',
  })
  const reuseNavBySlug = restoredSidecar ? navEntriesBySlug(restoredSidecar) : new Map<string, Record<string, unknown>>()
  const reuseAuthorRowsBySlug = new Map<string, AuthorTutorialRow[]>()
  if (restoredSidecar?.authorRows) {
    for (const row of restoredSidecar.authorRows as unknown as AuthorTutorialRow[]) {
      const s = (row?.slug ?? '').toLowerCase()
      if (!s) continue
      const arr = reuseAuthorRowsBySlug.get(s) ?? []
      arr.push(row)
      reuseAuthorRowsBySlug.set(s, arr)
    }
  }
  let reusedCount = 0
  if (CONTENT_CACHE_FAST_PATH) {
    console.log(`[content-cache] fast path ${fastPath.eligible ? 'ENABLED' : 'disabled'} — ${fastPath.reason}`)
  }

  mkdirSync(OUTPUT_DIR, { recursive: true })

  const navEntries: TutorialNavEntry[] = []
  const authorRows: AuthorTutorialRow[] = []
  const errors: ErrorEntry[] = []
  const timings: TutorialTiming[] = []
  let successCount = 0
  let cacheHits = 0
  let cacheRefreshes = 0
  let cacheFetches = 0

  // [#2761] Resolve ONCE whether the AI-author phase (AI-quiz expansion +
  // json-render challenge specs) runs this build. SKIP_AI_AUTHOR skips it on
  // deploy builds (the rendered bodies are discarded by the approuter); a
  // missing AI Hub binding fails open to a single warning instead of a
  // per-step throw loop that burns the AI_AUTHOR_BUILD_CAP. See ai-author-gate.ts.
  const aiAuthorGate = await resolveAiAuthorGate({ resolveSettings: resolveChatLlmSettings })
  console.log(`[ai-author] ${aiAuthorGate.enabled ? 'ENABLED' : 'DISABLED'} — ${aiAuthorGate.reason}`)

  // ── Gather all :help[...] paths from cached markdown and pre-fetch titles ──
  // Scan all cached tutorial markdown files for :help[<path>] directives, then
  // batch-fetch the help.sap.com page titles (7-day disk cache, 5 concurrent,
  // 10s timeout, fail-open). The resulting map is forwarded into each
  // composeTutorial call so the :help directive can resolve titles without
  // making per-tutorial network requests.
  const HELP_PATH_RE = /:help\[([^\]]+)\]/g
  const allHelpPathsSet = new Set<string>()
  for (const t of allTutorials) {
    const cacheFile = join(CACHE_DIR, `${t.slug}.md`)
    if (existsSync(cacheFile)) {
      const raw = readFileSync(cacheFile, 'utf-8')
      for (const m of raw.matchAll(HELP_PATH_RE)) {
        allHelpPathsSet.add(m[1])
      }
    }
  }
  const allHelpPaths = Array.from(allHelpPathsSet)
  // GitHub token for help-title prefetch (same resolution as the snippet
  // prefetch below). Was an undefined `token` reference — a latent bug that
  // only fires once some tutorial actually contains a :help[...] directive
  // (allHelpPaths.length > 0), which the directive rollout made true in PROD.
  const helpToken = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN ?? ''
  const helpTitleCache: Map<string, string> = allHelpPaths.length > 0
    ? await fetchHelpTitles(allHelpPaths, helpToken)
    : new Map()
  if (allHelpPaths.length > 0) {
    console.log(`[help-titles] fetched/cached ${helpTitleCache.size} title(s) for ${allHelpPaths.length} path(s)`)
  }

  // ── Snippet pre-fetch (content-reuse Task 6) ─────────────────────────────
  // Fetch _snippets/*.md from opted-in repos and the shared tutorial-snippets
  // repo. Gated by SNIPPETS_ENABLED_REPOS env var; empty/absent → no fetch,
  // no behavior change for existing tutorials.
  const uniqueRepos = [...new Set(allTutorials.map(t => t.repo).filter(Boolean))]
  const snippetToken = process.env.GITHUB_TOKEN ?? process.env.TUTORIALS_GITHUB_TOKEN ?? ''
  const snippetMap = await fetchSnippets(uniqueRepos, snippetToken)
  if (snippetMap.size > 0) {
    console.log(`[snippets] fetched ${snippetMap.size} snippet(s) from ${uniqueRepos.length} repo(s)`)
  }

  // Load CAP once before composition so smart references have titles on cold builds.
  console.log('\nFetching mission & group reference catalogs...\n')
  const capStart = performance.now()

  let missions: Mission[] = []
  let hierarchies: MissionHierarchy[] = []
  let standaloneGroups: StandaloneGroup[] = []
  let categories: CategoryMeta[] = []
  let tutorialMetas: CatalogTutorialMeta[] = []
  let featured: BrowseFeaturedEntry[] = []
  let capCacheUsed = false
  let coCompletions: Map<string, Map<string, number>> = new Map()

  const forceRefresh = process.argv.includes('--force-cap')
  const cached = forceRefresh ? null : loadCapCache()

  if (cached) {
    missions = cached.missions
    hierarchies = cached.hierarchies
    standaloneGroups = cached.standaloneGroups ?? []
    categories = cached.categories ?? []
    tutorialMetas = cached.tutorialMetas ?? []
    featured = cached.featured ?? []
    capCacheUsed = true
    console.log(`  [cap] Using cached data (${missions.length} missions, ${standaloneGroups.length} standalone groups)`)
  } else {
    try {
      const capBaseUrl = process.env.CAP_BASE_URL || 'http://localhost:4004'
      const catalog = await fetchBuildCatalog(capBaseUrl)
      missions = catalog.missions
      hierarchies = catalog.hierarchies
      standaloneGroups = catalog.standaloneGroups
      categories = catalog.categories
      tutorialMetas = catalog.tutorialMetas
      featured = catalog.featured
      saveCapCache(missions, hierarchies, standaloneGroups, categories, tutorialMetas, featured)
      console.log(`  [cap] Fetched ${missions.length} missions, ${standaloneGroups.length} standalone groups`)
      coCompletions = await fetchCoCompletions(capBaseUrl)
      console.log(`  [cap] co-completion map: ${coCompletions.size} source slugs`)
    } catch (err) {
      // Fail loudly. A silent fall-through to "0 missions" produced builds
      // where every Group/Mission page was missing — every navigator link
      // then hit the runtime DB-render fallback (issue #77). The script must
      // fail so CI doesn't ship a half-built site. Set ALLOW_EMPTY_CAP=1
      // only for the rare smoke test that genuinely wants no mission/group
      // pages.
      const msg = err instanceof Error ? err.message : String(err)
      if (process.env.ALLOW_EMPTY_CAP === '1') {
        console.warn(`  [cap-warn] CAP fetch failed: ${msg}`)
        console.warn('  [cap-warn] ALLOW_EMPTY_CAP=1 — continuing without missions/groups')
      } else {
        console.error(`\n  [cap-error] CAP fetch failed: ${msg}`)
        console.error(`  [cap-error] CAP_BASE_URL=${process.env.CAP_BASE_URL || 'http://localhost:4004'}`)
        console.error('  [cap-error] Hugo build would emit 0 mission/group pages — refusing to continue.')
        console.error('  [cap-error] Set CAP_BASE_URL to a reachable srv, or pass ALLOW_EMPTY_CAP=1 to opt out.\n')
        throw err
      }
    }
  }

  const capFetchMs = performance.now() - capStart
  const missionsBySlug = new Map(missions.map(m => [m.slug.toLowerCase(), { title: m.title }]))
  const groupsBySlug = new Map([
    ...hierarchies.flatMap(h => h.groups), ...standaloneGroups,
  ].map(g => [g.slug.toLowerCase(), { title: g.title }]))

  // #directive-xref-validation: existence + metadata catalog for the `:tutorial`
  // and `::requires` directives. Both validate their slug against ctx.catalogBySlug
  // and throw DirectiveParseError (→ fatal composeFailures) when it's present but
  // the slug is missing; when it's undefined they fail-open. We enable the fatal
  // path ONLY when discovery came from the authoritative GitHub tier, because the
  // key set is the FULL discovery slug list (complete even on slug-targeted runs —
  // the filter never shrinks allTutorials). A disk/hana/rest fallback could be a
  // stale/partial set and would throw false positives, so we pass undefined there.
  //
  // Value carries the REAL title + time, read from each tutorial's frontmatter in
  // the on-disk cache (every <slug>.md is already written to CACHE_DIR by this
  // point — the :help prefetch loop above reads the same files). `::requires`
  // renders entry.title/entry.time into its card and `:tutorial` uses entry.title
  // as the link label; without real values they showed the raw slug + "0 min".
  // Fail-open to slug/0 when the file or field is missing (existence still holds).
  let catalogBySlug: Map<string, { title: string; time: number }> | undefined
  if (discoverySource === 'github') {
    catalogBySlug = new Map()
    // #3091 follow-up: the CAP /build/catalog carries a real title for EVERY
    // tutorial slug (not just the ones composed this run). On a slug-targeted
    // rebuild the referenced tutorial's own <slug>.md is NOT fetched into
    // CACHE_DIR, so the per-file lookup below falls back to slug-as-title and the
    // xref/prereq card renders a raw slug. Seed a slug→title map from the cached
    // catalog first; the on-disk frontmatter (which also has `time`) overrides it
    // when present. loadCapCache() is already read at the fingerprint step above,
    // so this is a cheap disk read with no extra network.
    const catalogTitleBySlug = new Map<string, string>()
    try {
      for (const m of (loadCapCache()?.tutorialMetas ?? [])) {
        if (m.title) catalogTitleBySlug.set(m.slug.toLowerCase(), m.title)
      }
    } catch { /* no cache yet — per-file + slug fallback still hold */ }
    for (const t of allTutorials) {
      const slugLc = t.slug.toLowerCase()
      let title = catalogTitleBySlug.get(slugLc) ?? t.slug
      let time = 0
      const cacheFile = join(CACHE_DIR, `${t.slug}.md`)
      if (existsSync(cacheFile)) {
        try {
          const fm = extractFrontmatter(readFileSync(cacheFile, 'utf-8'))
          // title is a top-level field on FrontmatterResult; time lives on the
          // nested `frontmatter` object (coerced to a number by extractFrontmatter).
          if (fm.title) title = fm.title
          const t = fm.frontmatter?.time
          if (typeof t === 'number' && Number.isFinite(t)) time = t
        } catch {
          // Corrupt/unreadable cache entry — keep catalog/slug fallback (existence
          // check is what the fatal guard depends on; metadata is best-effort).
        }
      }
      catalogBySlug.set(slugLc, { title, time })
    }
    const extraAdded = seedXrefSlugsIntoCatalog(catalogBySlug, extraXrefSlugs, catalogTitleBySlug)
    console.log(`[xref] slug catalog enabled (${catalogBySlug.size} slugs${extraAdded ? ` incl. ${extraAdded} public xref slugs` : ''}; ${catalogTitleBySlug.size} titles from CAP catalog, frontmatter overrides where cached; dead :tutorial/::requires refs now fail the build)`)
  } else {
    console.log(`[xref] slug catalog DISABLED — discovery source '${discoverySource ?? 'cache'}' is not authoritative (fail-open on cross-ref validation)`)
  }

  // Build-time safety net (#directive-rollout): names of directives that SHOULD
  // expand at compose time. If a token survives raw in a composed body, the
  // registry was not populated when compose ran → the raw token would publish
  // and render as literal prose (the directive-ui-instructions leak). Collected
  // per slug below and thrown after the worker pool so the build FAILS loudly.
  // NB: uses the STATIC EXPECTED_DIRECTIVE_NAMES, NOT the live registry — if a
  // directive fails to register, its name is absent from getRegistry() and the
  // guard would be blind to the very failure it exists to catch.
  // [#3099] Build a slug→visibility map from the cached CAP catalog so each
  // writeHugoPage call can emit `private: true` for UNLISTED / ROLE_GATED
  // tutorials. loadCapCache() is already called above (fingerprint step) so
  // this is a cheap disk read with no extra network. Fail-open: an empty map
  // means no tutorials get the private flag, which is the safe default.
  const cachedVisibility = loadCapCache()?.tutorialMetas ?? []
  const visibilityBySlug = new Map<string, string>()
  for (const m of cachedVisibility) {
    if (m.visibility) visibilityBySlug.set(m.slug.toLowerCase(), m.visibility)
  }

  // [#3168] Channel visibility filter. Applied after the discovery baseline so
  // the prod/HANA catalog upload above still sees the full set.
  // - prerelease: keep only ROLE_GATED (gated surface, not publicly listed).
  // - prod: exclude ROLE_GATED (must not appear on the public site; mirrors the
  //   semantic search exclusion from Task 1 of #3168).
  // - qa: no-op (QA scopes by -Contribution repo discovery, not visibility).
  //
  // Fail-open: if visibilityBySlug is empty (cold cache, no catalog yet) every
  // tutorial passes keepForChannel because visibility is undefined → treated as
  // LISTED. That means prod ships normally and prerelease ships empty — both are
  // safe defaults while the catalog warms up.
  if (channel !== 'qa') {
    const before = allTutorials.length
    allTutorials = allTutorials.filter(t =>
      keepForChannel(visibilityBySlug.get(t.slug.toLowerCase()), channel)
    )
    if (allTutorials.length !== before) {
      console.log(`[channel=${channel}] visibility filter: ${allTutorials.length} of ${before} tutorials kept`)
    }
  }

  const unexpandedDirectiveHits: Array<{ slug: string; tokens: string[] }> = []

  // A compose-time DirectiveParseError (e.g. ::include of a snippet that didn't
  // resolve, or any directive that can't expand) is a content-integrity bug, NOT
  // an author typo like a 404'd <slug>.md. The per-slug catch below is non-fatal
  // by design (one bad source file shouldn't nuke a rebuild), which means a
  // directive that throws would silently DROP the tutorial and leave PROD serving
  // stale/raw-token content (the directive-content-reuse incident). Collect those
  // slugs here and fail the build loudly after the pool — same contract as
  // unexpandedDirectiveHits above.
  const composeFailures: Array<{ slug: string; repo: string; error: string }> = []

  const tasks = allTutorials.map((t, idx) => async () => {
    const tutStart = performance.now()
    const label = `[${idx + 1}/${allTutorials.length}] ${t.repo}/${t.slug}`
    try {
      // Fast-path reuse: for a non-target slug on an eligible run, reuse the
      // cached generated page + sidecar nav/author rows and skip compose /
      // fetchRulesVr / AI-quiz / writeHugoPage entirely. Fail-open: if the
      // generated file or the sidecar entry is missing, fall through to a
      // normal (re)generation for this slug.
      if (fastPath.eligible && tutorialSlugFilter && !tutorialSlugFilter.has(t.slug)) {
        const cachedNav = reuseNavBySlug.get(t.slug.toLowerCase())
        const generatedFile = join(OUTPUT_DIR, `${t.slug}.md`)
        if (cachedNav && existsSync(generatedFile)) {
          navEntries.push(cachedNav as unknown as TutorialNavEntry)
          for (const row of reuseAuthorRowsBySlug.get(t.slug.toLowerCase()) ?? []) authorRows.push(row)
          reusedCount++
          cacheHits++
          console.log(`${label} [reused]`)
          timings.push({ slug: t.slug, repo: t.repo, durationMs: performance.now() - tutStart })
          return
        }
      }
      let rawMd: string
      let lastUpdated = ''
      let createdAt = ''
      let contributors: Array<{ name: string; login: string; email: string; avatarUrl: string }> = []

      if (regenerateMode || (tutorialSlugFilter && !tutorialSlugFilter.has(t.slug))) {
        const cacheFile = join(CACHE_DIR, `${t.slug}.md`)
        if (!existsSync(cacheFile)) throw new Error(`Cache file not found: ${cacheFile}`)
        rawMd = readFileSync(cacheFile, 'utf-8')
        const ghMeta = await fetchGitHubMeta(t.slug, t.repo, t.branch)
        lastUpdated = ghMeta.lastUpdated
        createdAt = ghMeta.createdAt
        contributors = ghMeta.contributors
        // #2245: persist commit SHA sidecar so publish-content can thread it into
        // the append body's sourceCommits map. Uses lowercase-canonical slug to
        // match the sidecar convention (see validate-answer.json, codecheck.json).
        if (ghMeta.lastCommitSha) {
          writeFileSync(join(CACHE_DIR, `${t.slug.toLowerCase()}.commit-sha`), ghMeta.lastCommitSha, 'utf-8')
        }
        // Emit the source-repo sidecar (owner/name) alongside .commit-sha so
        // publish-content can carry sourceRepo into the publish payload for the
        // public-namespace -Contribution guard. `t.repo` is the bare repo name;
        // the owner is always the `sap-tutorials` org, so compose the full name.
        if (t.repo) {
          writeFileSync(join(CACHE_DIR, `${t.slug.toLowerCase()}.source-repo`), `sap-tutorials/${t.repo}`, 'utf-8')
        }
        cacheHits++
        console.log(`${label} [cached]`)
      } else {
        const ghMeta = await fetchGitHubMeta(t.slug, t.repo, t.branch)
        const { content, cacheStatus } = await fetchMarkdown(t.slug, t.repo, t.branch, ghMeta.lastCommitSha)
        rawMd = content
        lastUpdated = ghMeta.lastUpdated
        createdAt = ghMeta.createdAt
        contributors = ghMeta.contributors
        // #2245: persist commit SHA sidecar so publish-content can thread it into
        // the append body's sourceCommits map.
        if (ghMeta.lastCommitSha) {
          writeFileSync(join(CACHE_DIR, `${t.slug.toLowerCase()}.commit-sha`), ghMeta.lastCommitSha, 'utf-8')
        }
        // Emit the source-repo sidecar (owner/name) alongside .commit-sha so
        // publish-content can carry sourceRepo into the publish payload for the
        // public-namespace -Contribution guard. `t.repo` is the bare repo name;
        // the owner is always the `sap-tutorials` org, so compose the full name.
        if (t.repo) {
          writeFileSync(join(CACHE_DIR, `${t.slug.toLowerCase()}.source-repo`), `sap-tutorials/${t.repo}`, 'utf-8')
        }

        if (cacheStatus === 'cached') cacheHits++
        else if (cacheStatus === 'refreshed') cacheRefreshes++
        else cacheFetches++

        console.log(`${label} [${cacheStatus}]`)
      }

      const composed = composeTutorial(rawMd, {
        repo: t.repo, branch: t.branch, slug: t.slug, target, rewriteImages: true,
        snippetMap,
        catalogBySlug,
        missionsBySlug,
        groupsBySlug,
        helpTitleCache,
      })
      const { title, description, youWillLearn, prerequisites, level, frontmatter } = composed

      // Safety net: flag any registered directive left UNEXPANDED in the
      // composed body, prerequisites, or youWillLearn (raw :name[…] in live
      // prose, code spans/fences excluded).
      const rawTokens = [
        ...findUnexpandedDirectives(composed.body),
        ...findUnexpandedDirectives(composed.prerequisites),
        ...composed.youWillLearn.flatMap(item => findUnexpandedDirectives(item)),
      ]
      if (rawTokens.length > 0) {
        unexpandedDirectiveHits.push({ slug: t.slug, tokens: [...new Set(rawTokens)] })
      }

      // Populate intrinsic-dimension cache for the Hugo render-image hook.
      // The hook reads site.Data.image_dimensions to emit width/height attrs;
      // markdown attribute syntax can't be used because goldmark renders it
      // as literal text for inline images.
      if (target === 'hugo') {
        await populateImageDimensions(composed.body)
      }

      const steps = composed.steps

      // Fetch and attach validation questions from rules.vr
      const rulesContent = await fetchRulesVr(t.slug, t.repo, t.branch)
      if (rulesContent) {
        const {
          map: validationMap,
          ruleTypeByStepAndId,
          correctAnswerByStepAndId,
          allDirective,
          handAuthoredSteps,
          gradingContext,
          challengeSteps,
          challengeDirective,
          stageRev,
        } = parseRulesVrEnriched(rulesContent)

        // [#208/#312] AI-authored quiz expansion. Always-on as of #312
        // (2026-06-27 — soak window 2026-06-13..2026-06-27 produced 0 errors /
        // 0 empty-step skips across ~20 rebuilds). Still hard-capped by
        // AI_AUTHOR_BUILD_CAP per build; cache lives at
        // .tutorial-cache/<slug>.ai-quiz-cache.json. Tutorials without any
        // [AUTOAUTHOR_*] directives are no-ops (validationMap stays empty),
        // so the cost is bounded by author opt-in, not by enablement. See:
        // docs/superpowers/specs/2026-06-05-208-ai-authored-quizzes-design.md
        //
        // Kill-switch if a model regression sneaks in: set repo secret
        // AI_AUTHOR_AICORE_SERVICE_KEY to empty (the SDK then fails fast on
        // first call) or revert this commit.
        //
        // TutorialStep type has `.number` + `.content` fields (per
        // scripts/parsers/types.ts — verified during plan review). Use
        // `s.content`, NOT `s.body`.
        const stepBodies = new Map<number, string>(
          steps.map(s => [s.number, s.content ?? '']),
        )
        const aiCache = loadAiQuizCache(t.slug)
        // [#2761] Gate the only model-calling line in this block. When disabled
        // (SKIP_AI_AUTHOR, or no AI Hub binding), hand-authored [VALIDATE_N]
        // questions in validationMap still flow through untouched — only the
        // [AUTOAUTHOR_*] expansion is skipped, and its placeholders are dropped
        // below so no unmaterialized placeholder leaks into the page.
        if (aiAuthorGate.enabled) {
          await expandAiAuthoredQuestions(validationMap, stepBodies, {
            cache: aiCache,
            callModel: callQuizModel,
            onCallStats: globalCallStats,
            allDirective,
            // [#208 precedence-fix] forward the set of hand-authored steps
            // so AI never fires on top of regex-substring or other [VALIDATE_N]
            // blocks where parseBlock returned [].
            handAuthoredSteps,
            // [#2345] video-sourced quizzes ([AUTOAUTHOR_VIDEO_*]) fetch the
            // transcript from the deployed transcript endpoint (CAP_BASE_URL).
            fetchTranscript: fetchTranscriptViaHttp,
          })
          saveAiQuizCache(t.slug, aiCache)
        } else {
          // Drop any unmaterialized [AUTOAUTHOR_*] placeholders so a skipped
          // AI phase never ships a placeholder as a real question.
          for (const [stepNum, questions] of validationMap) {
            if (questions.some(q => (q as { __autoauthor?: boolean }).__autoauthor === true)) {
              validationMap.set(stepNum, questions.filter(q => (q as { __autoauthor?: boolean }).__autoauthor !== true))
            }
          }
        }

        // [#208] Populate sibling maps for AI-authored text questions so
        // collectAiGradedSpecs (below) emits the validate-answer-spec
        // sidecar. parseBlock populates these for hand-authored questions;
        // AI-authored ones arrive after parseRulesVrEnriched returns.
        // No-op when no AI-authored questions exist (flag off, or no
        // [AUTOAUTHOR_*] directives in rules.vr).
        populateAiAuthoredSiblingMaps(validationMap, ruleTypeByStepAndId, correctAnswerByStepAndId)

        const testSteps = steps.filter(s => /^test yourself$/i.test(s.title))
        for (const [validateNum, questions] of validationMap) {
          if (!questions.length) continue
          // Prefer a dedicated "Test yourself" step at or after position N (legacy / aggregated style).
          // If none exists, attach inline to the step whose number matches validateNum
          // (V2 sources with auto_validation: false use [VALIDATE_N] markers per step).
          const target = testSteps.find(s => s.number >= validateNum)
            ?? testSteps[testSteps.length - 1]
            ?? steps.find(s => s.number === validateNum)
          if (target) {
            target.validation = [...(target.validation ?? []), ...questions]
            // [#2800] Lift per-step questionSource discriminator from the first
            // question that carries it onto the step object. This is a build-internal
            // carrier set by expandAiAuthoredQuestions for video-quiz steps; it is
            // stripped from individual questions in the anti-leak pass below.
            const qs = (questions[0] as any)?.questionSource as 'captions' | 'description' | undefined
            if (qs) target.questionSource = qs
          }
        }

        // Collect AI-graded specs (issue #209) and write sibling sidecar.
        // The sidecar carries the reference answer + ruleType server-side
        // (publish pipeline, Task 8); the public Hugo frontmatter never
        // includes correctAnswer for AI-graded questions (anti-leak).
        //
        // [#3090] Also include gradingContext in the sidecar so the publish
        // pipeline can persist it to TutorialGradingContext. Write the sidecar
        // whenever either aiGradedSpecs are present OR a gradingContext was
        // parsed from the [GRADING_CONTEXT] block — the context can exist on
        // tutorials that have no AI-graded specs (e.g. context written for
        // future use, or a hand-authored tutorial whose grader needs domain
        // framing). Absent gradingContext is omitted from the payload so the
        // server's DELETE-only logic applies on re-publishes.
        const aiGradedSpecs = collectAiGradedSpecs(validationMap, ruleTypeByStepAndId, correctAnswerByStepAndId)
        if (aiGradedSpecs.length > 0 || (typeof gradingContext === 'string' && gradingContext.length > 0)) {
          const validateSidecarPath = join(CACHE_DIR, `${t.slug.toLowerCase()}.validate-answer.json`)
          // Lowercase the slug in the JSON payload + filename: Tutorials.slug
          // in HANA is lowercase canonical. Source directories like extend-RAP-App
          // produce mixed-case t.slug; the publish path matches against the
          // lowercase HANA row.
          const sidecarPayload: Record<string, unknown> = { slug: t.slug.toLowerCase(), specs: aiGradedSpecs }
          if (typeof gradingContext === 'string' && gradingContext.length > 0) {
            sidecarPayload.gradingContext = gradingContext
          }
          if (stageRev) sidecarPayload.stageRev = stageRev
          writeFileSync(validateSidecarPath, JSON.stringify(sidecarPayload, null, 2))
        }

        // Write full validation-rules sidecar (all rule types, all steps).
        // Consumed by the publish pipeline to upsert TutorialValidationRules rows.
        const allRules = collectAllRules(validationMap, ruleTypeByStepAndId, correctAnswerByStepAndId)
        if (allRules.length > 0) {
          writeFileSync(
            join(CACHE_DIR, `${t.slug.toLowerCase()}.validation-rules.json`),
            JSON.stringify(
              stageRev
                ? { slug: t.slug.toLowerCase(), rules: allRules, stageRev }
                : { slug: t.slug.toLowerCase(), rules: allRules },
              null,
              2,
            ),
          )
        }

        // [#1729] On the public prod channel, strip correctAnswer and
        // correctAnswers from ALL questions in validationMap before Hugo
        // frontmatter emission so quiz answers never leak into the public page
        // HTML `<script id="tutorial-data">`. On the QA channel (gated by
        // Tutorial.Author scope, where srv-qa does not load
        // TutorialValidationRules), keep client answers intact unless already
        // stripped at source (e.g. `@stored-in-ims` single-repo rules.vr, which
        // validates against main CAP's /content/validate-rule).
        if (channel === 'prod') {
          stripPublicValidationAnswers(validationMap)
        } else {
          for (const [, questions] of validationMap) {
            for (const q of questions) {
              if (q.aiAuthored && q.type === QUESTION_TYPE_TEXT) {
                delete q.correctAnswer
              }
            }
          }
        }
        for (const [, questions] of validationMap) {
          for (const q of questions) {
            // [#2345] __videoContext is server-only grader grounding (captured
            // into the validate-answer sidecar above). Strip from every emitted
            // question so the transcript excerpt never lands in public Hugo
            // frontmatter shipped to clients.
            if ((q as any).__videoContext !== undefined) {
              delete (q as any).__videoContext
            }
            // [#2800] questionSource is per-step metadata (lifted to target.questionSource
            // above). Strip from individual questions so it is not duplicated in
            // every question object in the public Hugo frontmatter.
            if ((q as any).questionSource !== undefined) {
              delete (q as any).questionSource
            }
          }
        }

        const codeCheckMap = parseCodeCheckBlocks(rulesContent)
        if (codeCheckMap.size) {
          const sidecar = attachCodeCheckSpecs(steps, codeCheckMap)
          if (sidecar.length) {
            const sidecarPath = join(CACHE_DIR, `${t.slug.toLowerCase()}.codecheck.json`)
            // Lowercase the slug in the JSON payload: Tutorials.slug in HANA is lowercase
            // canonical (see CLAUDE.md gotcha "Tutorial slugs are lowercase canonical").
            // Source directories like extend-RAP-App produce mixed-case t.slug; the
            // Task 2.1 publish path matches against the lowercase HANA row, so a
            // mixed-case slug here would cause spec_missing at runtime.
            writeFileSync(
              sidecarPath,
              JSON.stringify(
                stageRev
                  ? { slug: t.slug.toLowerCase(), specs: sidecar, stageRev }
                  : { slug: t.slug.toLowerCase(), specs: sidecar },
                null,
                2,
              ),
            )
          }
        }

        const assertMap = parseAssertBlocks(rulesContent)
        if (assertMap.size) {
          const assertSidecar = attachAssertSpecs(steps, assertMap)
          if (assertSidecar.length) {
            const assertPath = join(CACHE_DIR, `${t.slug.toLowerCase()}.assert.json`)
            // slug lowercased: Tutorials.slug in HANA is lowercase canonical, and
            // the publish handler resolves against the lowercase row.
            writeFileSync(assertPath, JSON.stringify({ slug: t.slug.toLowerCase(), specs: assertSidecar }, null, 2))
          }
        }

        // [#2362/#2441] Opt-in json-render challenge widget.
        // Strictly opt-in via rules.vr directives ([CHALLENGE_N], [CHALLENGE_CAPSTONE],
        // [CHALLENGE_ALL]). Tutorials without a [CHALLENGE_*] directive in rules.vr
        // never generate challenge widgets. Emergency build-time kill switch:
        // set CHALLENGE_WIDGET_ENABLED=false or SKIP_AI_AUTHOR=true.
        const targetChallengeSteps = resolveChallengeTargetSteps(steps, {
          challengeSteps,
          challengeDirective,
          handAuthoredSteps,
          isSubstantive: (body) => isStepSubstantive(body),
        })
        if (
          targetChallengeSteps.size > 0 &&
          process.env.CHALLENGE_WIDGET_ENABLED !== 'false' &&
          aiAuthorGate.enabled
        ) {
          const challengeAnswers: Array<{ stepNumber: number; nodeId: string; reference: string }> = []
          // [#2441 gate 2] Per-slug spec cache mirroring the AI-quiz cache above.
          // A HIT reconstructs step.challenge + the reference sidecar with no model
          // call. Keyed by step number; stepHash folds in the challenge prompt
          // version + mode so a PROMPT_VERSION bump or mode change invalidates.
          const chCache = loadChallengeSpecCache(t.slug)
          let challengeCacheHits = 0
          // Clean up any stale cache entries for steps that are no longer opted in
          for (const existingKey of Object.keys(chCache.entries)) {
            if (!targetChallengeSteps.has(Number(existingKey))) {
              delete chCache.entries[existingKey]
            }
          }
          for (const [stepNum, mode] of targetChallengeSteps) {
            const step = steps.find(s => s.number === stepNum)
            if (!step) continue
            const entryKey = String(step.number)
            const stepHash = challengeHashKey({
              stepBody: step.content ?? '',
              promptVersion: CHALLENGE_PROMPT_VERSION,
              modelName: chCache.modelName,
              mode,
            })
            const hit = chCache.entries[entryKey]
            if (hit && hit.stepHash === stepHash) {
              // Cache HIT — no model call, no cap consumption.
              challengeCacheHits++
              step.challenge = hit.spec as typeof step.challenge
              for (const ra of hit.referenceAnswers) {
                challengeAnswers.push({ stepNumber: step.number, nodeId: ra.nodeId, reference: ra.reference })
              }
              continue
            }
            // Reuse the AI-quiz build cap as a shared LLM-spend ceiling across the
            // whole build (challenge + quiz calls both count).
            if (globalCallStats.calls >= (Number(process.env.AI_AUTHOR_BUILD_CAP) || 200)) {
              console.warn(`[challenge] hit AI_AUTHOR_BUILD_CAP; skipping ${t.slug} step ${step.number}`)
              break
            }
            globalCallStats.calls++
            const res = await generateChallengeSpec({
              stepBody: step.content ?? '',
              stepNumber: step.number,
              slug: t.slug,
              mode,
              deps: { callModel: callQuizModel },
            })
            if (!res.spec) {
              console.warn(`[challenge] ${t.slug} step ${step.number}: ${res.errorReason ?? 'empty result'}`)
              continue
            }
            step.challenge = res.spec
            for (const ra of res.referenceAnswers) {
              challengeAnswers.push({ stepNumber: step.number, nodeId: ra.nodeId, reference: ra.reference })
            }
            // Adopt the model name from the first successful call so the cache
            // header records which model produced these specs. A subsequent build
            // on a different model → stepHash mismatch → regenerate.
            if (res.modelName) chCache.modelName = res.modelName
            chCache.promptVersion = CHALLENGE_PROMPT_VERSION
            chCache.entries[entryKey] = {
              stepHash: challengeHashKey({
                stepBody: step.content ?? '',
                promptVersion: CHALLENGE_PROMPT_VERSION,
                modelName: chCache.modelName,
                mode,
              }),
              generatedAt: new Date().toISOString(),
              spec: res.spec,
              referenceAnswers: res.referenceAnswers,
            }
          }
          saveChallengeSpecCache(t.slug, chCache)
          if (challengeCacheHits > 0) {
            console.log(`[challenge] ${t.slug}: ${challengeCacheHits} spec cache hit(s)`)
          }
          if (challengeAnswers.length > 0) {
            // slug lowercased: Tutorials.slug in HANA is lowercase canonical.
            writeFileSync(
              join(CACHE_DIR, `${t.slug.toLowerCase()}.challenge-answers.json`),
              JSON.stringify({ slug: t.slug.toLowerCase(), answers: challengeAnswers }, null, 2),
            )
          }
        }
      }

      const contribSidecar = buildContributorsSidecar(t.slug, contributors, {
        preserveExisting: isSingleRepoRulesVrEnabled(t.repo),
      })
      if (contribSidecar) {
        writeFileSync(
          join(CACHE_DIR, `${t.slug.toLowerCase()}.contributors.json`),
          JSON.stringify(contribSidecar, null, 2),
        )
      }

      const rawNavSlugs = [...new Set([frontmatter.primary_tag ?? '', ...(frontmatter.tags ?? [])])]
        .map(s => s.replace(/\\/g, '')).filter(s => s.length > 0)

      const nav: TutorialNavEntry = {
        slug: t.slug,
        title,
        description,
        time: frontmatter.time ?? 15,
        level,
        stepCount: steps.length,
        primaryTag: humanizeTag(frontmatter.primary_tag ?? '', tagRegistry),
        displayTags: rawNavSlugs.map(s => humanizeTag(s, tagRegistry)).filter(tag => tag.length > 0),
        displayTagSlugs: rawNavSlugs,
        repo: t.repo,
        branch: t.branch,
        prev: null,
        next: null,
        createdAt: createdAt || undefined,
      }

      if (target === 'hugo') {
        const githubLogin = extractGithubLoginFromProfile(frontmatter.author_profile ?? '')
        writeHugoPage(
          t.slug,
          title,
          description,
          frontmatter.time ?? 15,
          level,
          frontmatter.tags ?? [],
          frontmatter.primary_tag ?? '',
          frontmatter.author_name ?? 'Unknown',
          frontmatter.author_profile ?? '',
          youWillLearn,
          prerequisites,
          steps,
          nav,
          lastUpdated,
          createdAt,
          contributors,
          githubLogin,
          OUTPUT_DIR,
          tagRegistry,
          composed.hasOsOptions,
          composed.intro,
          normalizeVideo(frontmatter.video, t.slug),
          semaphoreMap,
          composed.osList,
          composed.variables,
          composed.syncKeysUsed.size > 0 ? composed.syncKeysUsed : undefined,
          composed.syncGroups,
          composed.testedWith,
          composed.requires,
          // [#3099] Pass visibility so writeHugoPage emits `private: true` for
          // UNLISTED / ROLE_GATED tutorials (sitemap suppression).
          visibilityBySlug.get(t.slug.toLowerCase()),
          composed.communityThreadUrl,
        )
        authorRows.push({
          authorProfile: frontmatter.author_profile ?? '',
          displayName: frontmatter.author_name ?? 'Unknown',
          slug: t.slug,
          title,
          time: frontmatter.time ?? 15,
          level,
          tags: frontmatter.tags ?? [],
          createdAt: createdAt || undefined,
          isNew: browseIsWithinNewWindow(createdAt),
          // #1758: top git-contributor login — fallback attribution when
          // author_profile is absent (only attaches to an existing author page).
          topContributorLogin: contributors[0]?.login ?? '',
        })
      } else {
        writeVitePressPage(
          t.slug,
          title,
          description,
          frontmatter.time ?? 15,
          level,
          frontmatter.tags ?? [],
          frontmatter.primary_tag ?? '',
          frontmatter.author_name ?? 'Unknown',
          frontmatter.author_profile ?? '',
          youWillLearn,
          prerequisites,
          steps,
          nav,
          lastUpdated,
          createdAt,
          contributors,
          OUTPUT_DIR,
          tagRegistry,
        )
      }

      navEntries.push(nav)
      successCount++

      const tutMs = performance.now() - tutStart
      timings.push({ slug: t.slug, repo: t.repo, durationMs: tutMs })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      errors.push({ slug: t.slug, repo: t.repo, error: message, timestamp: new Date().toISOString() })
      console.error(`  ✗ ${label}: ${message}`)

      // A DirectiveParseError means a directive could not expand (missing
      // snippet, parse error, cycle, …). Unlike a source-fetch 404 (plain Error,
      // a genuine author typo that stays non-fatal), this is a content-integrity
      // failure: leaving it non-fatal silently drops the tutorial and ships stale
      // or raw-token content to PROD. Flag it for a hard fail after the pool.
      if (err instanceof DirectiveParseError) {
        composeFailures.push({ slug: t.slug, repo: t.repo, error: message })
      }

      const tutMs = performance.now() - tutStart
      timings.push({ slug: t.slug, repo: t.repo, durationMs: tutMs })
    }
  })

  await runWithConcurrency(tasks, CONCURRENCY)
  const processMs = performance.now() - processStart

  // Fail the build if any tutorial's compose threw a DirectiveParseError — a
  // directive that could not expand (missing snippet, parse error, cycle). The
  // per-slug catch is non-fatal by design for author source errors, but a
  // directive failure is a content-integrity bug: left non-fatal it silently
  // drops the tutorial and leaves PROD serving stale/raw-token content (the
  // directive-content-reuse incident — ::include[btp-trial-setup] threw because
  // SNIPPETS_ENABLED_REPOS wasn't set in CI, so the slug never re-published).
  // Fail loudly here so a dropped directive tutorial can never pass as success.
  if (composeFailures.length > 0) {
    const detail = composeFailures
      .map((f) => `  ${f.slug} (${f.repo}): ${f.error}`)
      .join('\n')
    throw new Error(
      `Directive compose failed in ${composeFailures.length} tutorial(s) — a directive could not expand ` +
      `(missing snippet / parse error). These slugs were dropped from the rebuild and would leave stale ` +
      `or raw-token content on the target env:\n${detail}`,
    )
  }

  // Fail the build if any registered directive survived unexpanded in a composed
  // body — means the directive registry was not populated at compose time, which
  // would silently publish raw `:name[…]` tokens (the directive-ui-instructions
  // regression). Fail loudly here instead of shipping literal directive prose.
  if (unexpandedDirectiveHits.length > 0) {
    const detail = unexpandedDirectiveHits
      .map((h) => `  ${h.slug}: ${h.tokens.join(' ')}`)
      .join('\n')
    throw new Error(
      `Unexpanded directive tokens in ${unexpandedDirectiveHits.length} composed tutorial(s) — ` +
      `the directive registry was not populated at compose time (raw tokens would publish as literal prose):\n${detail}`,
    )
  }

  // Phase 4: Generate mission/group pages from the already loaded catalog.
  const capRenderStart = performance.now()
  const navBySlug = new Map(navEntries.map(n => [n.slug, n]))
  const missionsMeta: MissionMeta[] = []
  const allGroupRefs: GroupRef[] = []
  let matchedTutorials = 0
  let unmatchedTutorials = 0
  const navContainers: NavContainer[] = []

  for (const mission of missions) {
    const hierarchy = hierarchies.find(h => h.missionImsId === mission.imsId)
    if (!hierarchy) continue

    const missionGroups: GroupRef[] = []
    const isFlat = hierarchy.groups.length === 0 && hierarchy.tutorialSlugs.length > 0

    // [#172] Task 7: hoist alt-group collection above the per-tutorial loop so
    // every tutorial in this mission can stamp `missionAltGroups` onto its
    // navEntry. isFlat missions carry altGroups on the hierarchy itself;
    // non-flat missions carry them on inner HierarchyGroup entries.
    const collectedAltGroups = hierarchy.altGroups?.length
      ? hierarchy.altGroups
      : hierarchy.groups.flatMap(g => g.altGroups ?? [])

    const groupsToProcess: HierarchyGroup[] = isFlat
      ? [{
          imsId: mission.imsId,
          title: mission.title,
          slug: mission.slug,
          description: mission.description,
          tutorialSlugs: hierarchy.tutorialSlugs,
        }]
      : hierarchy.groups

    let missionGroupSeq = 0
    for (const group of groupsToProcess) {
      const groupRef: GroupRef = {
        id: group.imsId,
        title: group.title,
        slug: group.slug,
        missionId: mission.imsId,
        tutorials: [],
      }

      for (let i = 0; i < group.tutorialSlugs.length; i++) {
        const tSlug = group.tutorialSlugs[i]
        const nav = navBySlug.get(tSlug)
        if (!nav) {
          unmatchedTutorials++
          continue
        }

        matchedTutorials++
        groupRef.tutorials.push(tSlug)
      }

      navContainers.push({
        kind: 'mission',
        missionLegacyId: mission.imsId,
        groupLegacyId: group.imsId,
        missionGroupSeq: missionGroupSeq++,
        slugs: group.tutorialSlugs,
        stamp: {
          missionId: mission.imsId,
          missionTitle: mission.title,
          missionSlug: mission.slug,
          ...(collectedAltGroups.length ? { missionAltGroups: collectedAltGroups } : {}),
          ...(isFlat ? {} : { groupId: group.imsId, groupTitle: group.title, groupSlug: group.slug }),
        },
      })

      missionGroups.push(groupRef)
      if (!isFlat) {
        allGroupRefs.push(groupRef)
      }
    }

    // [#172] Surface alt-groups so PR 3's hydration island and Task 7's
    // mission-side-nav partial can read them from `_nav.json`. `collectedAltGroups`
    // was computed above (hoisted for navEntry stamping); reuse it here for
    // the missionsMeta payload.
    missionsMeta.push({
      id: mission.imsId,
      title: mission.title,
      slug: mission.slug,
      groups: missionGroups,
      ...(collectedAltGroups.length ? { altGroups: collectedAltGroups } : {}),
    })
  }

  for (const sg of standaloneGroups) {
    const groupRef: GroupRef = {
      id: sg.imsId,
      title: sg.title,
      slug: sg.slug,
      missionId: 0,  // sentinel: standalone group, no parent mission
      tutorials: [],
    }

    for (let i = 0; i < sg.tutorialSlugs.length; i++) {
      const tSlug = sg.tutorialSlugs[i]
      const nav = navBySlug.get(tSlug)
      if (!nav) {
        unmatchedTutorials++
        continue
      }
      matchedTutorials++
      groupRef.tutorials.push(tSlug)
    }

    navContainers.push({
      kind: 'standalone',
      missionLegacyId: null,
      groupLegacyId: sg.imsId,
      missionGroupSeq: 0,
      slugs: sg.tutorialSlugs,
      stamp: { groupId: sg.imsId, groupTitle: sg.title, groupSlug: sg.slug },
    })

    allGroupRefs.push(groupRef)
  }

  const navAssignments = computeCanonicalNav(navContainers, new Set(navBySlug.keys()))
  for (const [slug, a] of navAssignments) {
    const nav = navBySlug.get(slug)
    if (!nav) continue
    nav.prev = a.prev
    nav.next = a.next
    nav.groupOrder = a.groupOrder
    nav.missionGroupSeq = a.missionGroupSeq
    if (a.missionId !== undefined) {
      nav.missionId = a.missionId
      nav.missionTitle = a.missionTitle
      nav.missionSlug = a.missionSlug
    }
    if (a.missionAltGroups !== undefined) nav.missionAltGroups = a.missionAltGroups as typeof nav.missionAltGroups
    if (a.groupId !== undefined) {
      nav.groupId = a.groupId
      nav.groupTitle = a.groupTitle
      nav.groupSlug = a.groupSlug
    }
  }

  const listedNavEntries = filterPublicNavEntries(navEntries, visibilityBySlug, channel)
  const recommendations = computeRecommendations(
    channel === 'prod' ? listedNavEntries : navEntries,
    { coCompletions },
  )
  for (const nav of navEntries) {
    const recs = recommendations.get(nav.slug) ?? []
    if (recs.length > 0) nav.recommendations = recs
  }

  let patchedCount = 0
  for (const nav of navEntries) {
    if (nav.missionId || nav.prev || nav.next || nav.recommendations || nav.missionAltGroups?.length) {
      patchTutorialFrontmatter(nav.slug, nav, OUTPUT_DIR, target)
      patchedCount++
    }
  }

  const capMs = capFetchMs + performance.now() - capRenderStart
  console.log(`\nCAP phase complete: ${missions.length} missions, ${allGroupRefs.length} groups, ${matchedTutorials} tutorials matched, ${unmatchedTutorials} unmatched, ${patchedCount} pages patched (${formatDuration(capMs)})`)

  // Task 2.1: emit hugo/data/browse.json for /browse/ SSR (issue #174 PR 2).
  // Skip when catalog data is empty (ALLOW_EMPTY_CAP=1 path) — /browse/
  // degrades gracefully if browse.json is missing, and we don't want to
  // ship an empty rail file from a deliberately-degraded build.
  // [#3168 Phase 2] On prod, exclude UNLISTED/ROLE_GATED from browse.json and _nav.json.
  if (missions.length > 0) {
    try {
      writeBrowseData(listedNavEntries, missions, hierarchies, standaloneGroups, categories, tutorialMetas, featured, channel)
    } catch (err) {
      // Non-fatal — don't block the existing build pipeline on this.
      console.warn(`  [browse] writeBrowseData failed: ${err instanceof Error ? err.message : err}`)
    }
  } else {
    console.log('  [browse] skipped (no missions loaded — ALLOW_EMPTY_CAP path)')
  }

  if (target === 'hugo') {
    try {
      const roster = await fetchAdvocateRoster()
      const advocates = advocateLoginToSlug(roster)
      const dataDir = join(__dirname, '..', 'hugo',
        channel === 'qa' ? 'data-qa' :
        channel === 'prerelease' ? 'data-prerelease' :
        'data')
      // Active/published catalog slugs (lowercase) — same ACTIVE-only set the
      // navigator/browse use (status='ACTIVE' or null, srv/lib/build-catalog.js).
      // Excludes INACTIVE/soft-deleted tutorials + stale-cache slugs + non-LISTED
      // (UNLISTED / ROLE_GATED) tutorials from the author pages, "more from author"
      // rail, and byline eligibility. Empty in degraded/ALLOW_EMPTY_CAP builds →
      // buildAuthorIndex fail-opens (no filter).
      const activeSlugs = new Set(
        tutorialMetas
          .filter((m) => channel !== 'prod' || !isPrivateVisibility(m.visibility))
          .map((m) => m.slug.toLowerCase())
      )
      // Publish a served copy of author_index.json (prod channel only) so a
      // catalog-only rebuild — which skips this GitHub fetch and therefore
      // cannot rebuild authorRows — can re-hydrate it from the deployed
      // approuter and avoid wiping /authors/* (scripts/seed-authors-from-deployed.ts).
      const publishFile =
        channel === 'qa' || channel === 'prerelease'
          ? undefined
          : join(__dirname, '..', 'hugo', 'static', 'author_index.json')
      // Issue #2354: conference sessions per author (fail-open — empty map on
      // any feed miss). Built from the same running CAP the roster came from.
      const sessionsByLogin = await computeAuthorSessions(authorRows, roster)
      const { pagesWritten } = writeAuthorPages({
        rows: authorRows,
        advocates,
        activeSlugs,
        publishFile,
        sessionsByLogin,
        dataFile: join(dataDir, 'author_index.json'),
        contentDir: join(getHugoContentDir(channel), 'authors'),
      })
      const withSessions = [...sessionsByLogin.keys()].length
      console.log(`  [authors] wrote author_index.json + ${pagesWritten} author page(s) (${withSessions} with sessions)`)
    } catch (err) {
      console.warn(`  [authors] emit failed: ${err instanceof Error ? err.message : err}`)
    }
  }

  // ── Phase 5: Write outputs ──
  navEntries.sort((a, b) => a.slug.localeCompare(b.slug))
  listedNavEntries.sort((a, b) => a.slug.localeCompare(b.slug))

  const navData: NavData = {
    tutorials: listedNavEntries,
    missions: missionsMeta,
    groups: allGroupRefs,
  }

  const navJsonDir = NAV_JSON_DIR
  mkdirSync(navJsonDir, { recursive: true })
  const navPath = join(navJsonDir, '_nav.json')
  writeFileSync(navPath, JSON.stringify(navData, null, 2), 'utf-8')

  // ── Snippet-deps manifest (Task 7 / content-reuse Task 8) ──────────────────
  // Build and cache a snippet-key → [dependent slugs] map so the rebuild
  // workflow can expand _snippets/ file changes to only the affected tutorials
  // (slug-targeted O(N)) rather than triggering a full ~10-min rebuild.
  //
  // This runs post-Phase-4 so navEntries is complete. rawMd for each slug is
  // read from the disk cache (fail-open: empty string if missing). The cache
  // file is picked up by publish-content.ts and uploaded to HANA as
  // `_manifest_snippet-deps` for the workflow to fetch via
  // GET /content/manifest/snippet-deps.
  try {
    const rawMdBySlug = navEntries.map(n => ({
      slug: n.slug,
      rawMd: (() => { try { return readFileSync(join(CACHE_DIR, `${n.slug.toLowerCase()}.md`), 'utf-8') } catch { return '' } })(),
    }))
    const snippetDeps = buildSnippetDeps(snippetMap, rawMdBySlug)
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(
      join(CACHE_DIR, 'snippet-deps.json'),
      JSON.stringify(snippetDeps, null, 2),
      'utf-8',
    )
    console.log(`[snippet-deps] wrote snippet-deps.json (${Object.keys(snippetDeps).length} snippet keys)`)
  } catch (err) {
    console.warn(`[snippet-deps] failed to build/write snippet-deps.json: ${err instanceof Error ? err.message : err}`)
  }

  // ── Content-cache sidecar (Workstream C) ──
  // Persist the full post-Phase-4 navEntries + author rows + the feed fingerprint
  // so the NEXT slug-targeted run can reuse non-target content (see the fast-path
  // block above). Written on every content-producing run (full or slug-targeted)
  // when the flag is on, so the sidecar always reflects the latest complete set.
  // Guarded on a resolvable catalog; fail-open (never blocks the build).
  if (CONTENT_CACHE_FAST_PATH) {
    try {
      const writeCatalog = loadCapCache()
      if (writeCatalog) {
        mkdirSync(dirname(contentSidecarPath), { recursive: true })
        writeSidecar(contentSidecarPath, {
          version: SIDECAR_VERSION,
          feedFingerprint: computeFeedFingerprint({ catalog: writeCatalog, tagLabels: tagRegistry }),
          pipelineToken: currentPipelineToken,
          navEntries: navEntries as unknown as Record<string, unknown>[],
          authorRows: authorRows as unknown as Record<string, unknown>[],
        })
        console.log(`[content-cache] wrote sidecar: ${navEntries.length} nav entries, ${authorRows.length} author rows (${reusedCount} slug(s) reused this run)`)
      } else {
        console.log('[content-cache] sidecar not written (no CAP catalog available to fingerprint)')
      }
    } catch (err) {
      console.warn(`[content-cache] sidecar write failed: ${err instanceof Error ? err.message : err}`)
    }
  }

  if (target === 'vitepress') {
    // Also write to public/ so VitePress copies it to dist as a static asset
    const publicNavDir = join(__dirname, '..', 'site', 'public', 'tutorials')
    mkdirSync(publicNavDir, { recursive: true })
    writeFileSync(join(publicNavDir, '_nav.json'), JSON.stringify(navData, null, 2), 'utf-8')
  }

  // Write error log
  if (errors.length > 0) {
    mkdirSync(CACHE_DIR, { recursive: true })
    const errorPath = join(CACHE_DIR, 'errors.json')
    writeFileSync(errorPath, JSON.stringify(errors, null, 2), 'utf-8')
    console.log(`\nError log written to ${errorPath}`)

    // A tutorial the author *requested* (slug-targeted run) but whose source
    // markdown we could not fetch — almost always a missing/misnamed file, e.g.
    // `tutorials/<slug>/architecture.md` instead of the required
    // `tutorials/<slug>/<slug>.md`. These are AUTHOR content errors, not infra
    // failures: the slug simply never rendered, so it's already absent from
    // `_nav.json` and the publish set. We intentionally do NOT exit non-zero
    // here — a single author typo must not fail the whole rebuild. Instead we
    // emit an explicit, greppable marker per errored target slug so the CI
    // workflow can file a per-tutorial issue against the source repo (assigned
    // to / @-mentioning the author) while the rest of the build continues.
    // The unknown-slug fail-fast above (slug absent from *discovery*) is a
    // different case and still exits 1; this fires when discovery saw the
    // tutorial folder but the `<slug>.md` fetch 404'd.
    for (const e of targetedSourceErrors(errors, tutorialSlugFilter)) {
      console.warn(
        `[source-error] targeted slug "${e.slug}" (${e.repo}) could not be fetched: ${e.error}. ` +
        `Expected primary markdown at tutorials/${e.slug}/${e.slug}.md — ` +
        `SKIPPING this slug and continuing. See ${errorPath}.`,
      )
    }
  }

  // ── Prune stale tutorial-cache entries ──
  // actions/cache@v4 in CI restores the entire `.tutorial-cache/` dir from a
  // prior run — including `<slug>.md` files for tutorials whose upstream
  // sources have since been deleted from the sap-tutorials GitHub org. Those
  // stale files satisfy `localSlugs.has(s)` despite no upstream source,
  // which (a) breaks `publish-content.ts --purge-orphans`'s
  // `serverSlugs.filter(s => !localSlugs.has(s))` orphan detection
  // (caught 2026-06-30: 21 of 24 ghosts purged; 3 survived because their
  // stale cache files persisted across many CI runs), and (b) leaks stale
  // bytes into any downstream consumer that walks the cache dir.
  //
  // Reconcile here so the cache always reflects the current discovery set:
  // any `<slug>.md` file whose slug is NOT in `allTutorials` gets deleted.
  // Operates on `.md` files only — sidecar files (`<slug>.sha`,
  // `<slug>.rules.vr`, `<slug>.ai-quiz-cache.json`, `<slug>.parser-validation.json`)
  // have independent lifecycles and aren't pruned here.
  //
  // Skipped in --regenerate (cache IS the source of truth) and --discover-only
  // (no fetching happened, can't infer staleness).
  if (!regenerateMode && !discoverOnly && existsSync(CACHE_DIR)) {
    const discoveredSlugs = new Set(allTutorials.map(t => t.slug.toLowerCase()))
    const { stale, failed } = pruneStaleTutorialCache(CACHE_DIR, discoveredSlugs)
    if (stale.length > 0) {
      console.log(`\nPruned ${stale.length} stale .tutorial-cache entries (slug no longer in discovery):`)
      for (const slug of stale) console.log(`  ✗ ${slug}`)
      if (failed.length > 0) {
        console.warn(`  ! ${failed.length} prune failures:`)
        for (const { slug, error } of failed) console.warn(`    ${slug}: ${error}`)
      }
    } else {
      console.log(`\nNo stale cache entries to prune`)
    }
  }

  // ── Timing Summary ──
  const totalMs = performance.now() - totalStart
  const sortedTimings = [...timings].sort((a, b) => b.durationMs - a.durationMs)
  const avgMs = timings.length > 0 ? timings.reduce((s, t) => s + t.durationMs, 0) / timings.length : 0

  console.log('\n' + '═'.repeat(60))
  console.log('  BUILD SUMMARY')
  console.log('═'.repeat(60))
  console.log(`  Tutorials:  ${successCount} succeeded, ${errors.length} failed`)
  console.log(`  Cache:      ${cacheHits} cached, ${cacheRefreshes} refreshed, ${cacheFetches} fetched`)
  console.log(`  Missions:   ${missionsMeta.length} missions, ${allGroupRefs.length} groups`)
  console.log(`  Mapping:    ${matchedTutorials} tutorials mapped, ${unmatchedTutorials} unmatched`)
  console.log('─'.repeat(60))
  console.log('  PHASE TIMING')
  console.log(`    Discovery (GraphQL):     ${formatDuration(discoveryMs)}`)
  console.log(`    Metadata prefetch:       ${formatDuration(metaMs)}`)
  console.log(`    Tutorial processing:     ${formatDuration(processMs)}`)
  console.log(`    CAP missions/groups:     ${formatDuration(capMs)}${capCacheUsed ? ' (cached)' : ''}`)
  console.log(`    Total:                   ${formatDuration(totalMs)}`)
  console.log('─'.repeat(60))
  console.log('  PER-TUTORIAL STATS')
  console.log(`    Average:   ${formatDuration(avgMs)}`)
  if (sortedTimings.length > 0) {
    console.log(`    Slowest:   ${formatDuration(sortedTimings[0].durationMs)} (${sortedTimings[0].repo}/${sortedTimings[0].slug})`)
    console.log(`    Fastest:   ${formatDuration(sortedTimings[sortedTimings.length - 1].durationMs)} (${sortedTimings[sortedTimings.length - 1].repo}/${sortedTimings[sortedTimings.length - 1].slug})`)
  }
  console.log(`    Throughput: ${(timings.length / (totalMs / 1000)).toFixed(1)} tutorials/sec`)
  console.log('─'.repeat(60))

  if (errors.length > 0) {
    console.log('  ERRORS')
    for (const e of errors) {
      console.log(`    ✗ ${e.repo}/${e.slug}: ${e.error}`)
    }
    console.log('─'.repeat(60))
  }

  // [#312] AI-author summary line is always emitted post-graduation. CI
  // regex-matches this shape to assert `0 errors` / `0 empty-step skipped`
  // across the catalog. Tutorials without [AUTOAUTHOR_*] directives
  // contribute 0/0/0/0 to the totals — harmless.
  console.log(
    `[ai-author] expanded directives across all tutorials: ` +
    `${globalCallStats.calls} cache miss (LLM call), ` +
    `${globalCallStats.hits} cache hit, ` +
    `${globalCallStats.errors} errors, ` +
    `${globalCallStats.skips ?? 0} empty-step skipped. ` +
    `Build cap: ${process.env.AI_AUTHOR_BUILD_CAP ?? '200'}.`,
  )

  console.log('═'.repeat(60))
}

// ──────────────────────────────────────────────────────────────────────────
//  /browse/ SSR data dump (issue #174 PR 2 — Task 2.1)
//
//  writeBrowseData() emits hugo/data/browse.json so Hugo's /browse/ template
//  can render rails + grid statically at build time. The data shape mirrors
//  what TutorialNavigator.vue's allCards computed produces at runtime, so the
//  same MissionCard/GroupCard/TutorialCard SFCs render byte-identically in
//  both contexts (verified by the card-template-parity test in Task 2.5).
// ──────────────────────────────────────────────────────────────────────────

// Channel-aware browse.json target. Prod → hugo/data/browse.json (Hugo default
// dataDir); QA → hugo/data-qa/browse.json (hugo.qa.toml sets dataDir="data-qa");
// prerelease → hugo/data-prerelease/browse.json (hugo.prerelease.toml sets dataDir="data-prerelease").
export function browseDataFile(channel: Channel): string {
  const dataSubDir =
    channel === 'qa' ? 'data-qa' :
    channel === 'prerelease' ? 'data-prerelease' :
    'data'
  const dir = join(__dirname, '..', 'hugo', dataSubDir)
  return join(dir, 'browse.json')
}

export const FEATURED_MAX = 10
const RECENT_MAX = 10
const BROWSE_NEW_WINDOW_MS = 31 * 24 * 60 * 60 * 1000

// Featured-missions filter (homepage hp-teaser). The catalog ordering
// that backs browse.featured isn't editorial — it falls out of GitHub
// repo discovery — so without a filter the top of the homepage tends to
// surface whichever event-bound missions happen to be processed first.
// We exclude:
//   - Devtoberfest YYYY (covers #ABCDEF-prefixed 2024 batch + plain 2025)
//   - App Space (TechEd App Space, Developer Garage App Space, etc.)
//   - TechEd YYYY (the rare title that mentions a TechEd year without "App Space")
// Exported so test/unit/scripts/featured-mission-filter.test.ts can lock
// the behaviour in. Replace with a proper Mission.featuredOrder admin
// column when curation requirements outgrow this allowlist.
export const EVENT_MISSION_RE = /(Devtoberfest\s*\d{4}|App\s*Space|TechEd\s*\d{4})/i
export function isFeaturedMissionCandidate(title: string): boolean {
  return !EVENT_MISSION_RE.test(title)
}

/**
 * Pick the homepage hp-teaser band's mission slugs (issue #739).
 *
 * Two-path picker:
 *   1. If `catalogFeatured` contains any type==='mission' entries, return
 *      their slugs in order (already sorted by FeaturedTasks.featuredOrder
 *      by the server-side query), trimmed to FEATURED_MAX. This is the
 *      "explicit curation wins" semantic — admins setting exactly 3 missions
 *      get exactly 3 cards on the homepage, NOT padded by the fallback.
 *   2. Otherwise (curated set empty or only TUTORIAL/GROUP entries), fall
 *      back to the catalog-order picker with the EVENT_MISSION_RE sieve
 *      applied (PR #738's behavior, preserved for pre-curation states).
 *
 * Defensively drops any curated slug that doesn't resolve to a card in
 * `all[]` — guards against the rare case where resolveFeatured() emitted
 * a slug that didn't survive buildAllCards()'s downstream filtering
 * (e.g. unpublished mission).
 *
 * Exported for unit testing.
 */
export function pickFeaturedMissions(
  catalogFeatured: BrowseFeaturedEntry[],
  all: BrowseCardItem[],
): string[] {
  const allMissionSlugs = new Set(
    all.filter(c => c.type === 'mission').map(c => c.id),
  )
  const curatedMissionSlugs = catalogFeatured
    .filter(f => f.type === 'mission')
    .map(f => f.slug)
    .filter(slug => allMissionSlugs.has(slug))

  if (curatedMissionSlugs.length > 0) {
    return curatedMissionSlugs.slice(0, FEATURED_MAX)
  }
  // No curation — fall back to the regex-sieved catalog-order top FEATURED_MAX.
  return all
    .filter(c => c.type === 'mission' && isFeaturedMissionCandidate(c.title))
    .slice(0, FEATURED_MAX)
    .map(c => c.id)
}
const BROWSE_LEVEL_ORDER: Record<string, number> = { beginner: 0, intermediate: 1, advanced: 2 }

export interface BrowseCardItem {
  type: 'mission' | 'group' | 'tutorial'
  id: string
  title: string
  description: string
  time: number
  level: string
  tutorialCount: number
  primaryTag: string
  displayTags: string[]
  displayTagSlugs: string[]
  href: string
  stepCount: number
  categorySlugs: string[]
  isNew?: boolean
  createdAt?: string
  updatedAt?: string
}

interface BrowseData {
  all: BrowseCardItem[]
  featured: string[]
  recent: string[]
  categories: CategoryMeta[]
  buildAt: string
}

function browseLowestLevel(levels: string[]): string {
  return levels.sort((a, b) => (BROWSE_LEVEL_ORDER[a] ?? 9) - (BROWSE_LEVEL_ORDER[b] ?? 9))[0] || 'beginner'
}

async function fetchAdvocateRoster(): Promise<unknown[]> {
  try {
    const base = process.env.CAP_BASE_URL || 'http://localhost:4004'
    const res = await fetch(`${base}/api/advocates`)
    if (!res.ok) return []
    const body = await res.json()
    return Array.isArray((body as any)?.advocates) ? (body as any).advocates : []
  } catch (err) {
    console.warn(`  [authors] advocate roster fetch failed (no redirects): ${err instanceof Error ? err.message : err}`)
    return []
  }
}

async function fetchJsonSafe(path: string): Promise<any | null> {
  try {
    const base = process.env.CAP_BASE_URL || 'http://localhost:4004'
    const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/**
 * Build login → { teched, devtoberfest } session cards for author pages
 * (issue #2354). Fetches the public TechEd (/build/teched) and Devtoberfest
 * (/api/devtoberfest/schedule) feeds ONCE, then matches each author.
 *
 * Match keys: advocate-authors (in the roster) match on email + name; all other
 * authors match on displayName (name only — the build has no DB email for
 * non-advocate authors, and the public feeds carry no speaker email). Fully
 * fail-open: any feed miss / fetch fault yields an empty map, so author pages
 * never blank on a session-feed hiccup.
 */
async function computeAuthorSessions(
  authorRows: AuthorTutorialRow[],
  roster: unknown[],
): Promise<Map<string, AuthorSessions>> {
  const out = new Map<string, AuthorSessions>()
  try {
    const [techedFeed, dtfFeed] = await Promise.all([
      fetchJsonSafe('/build/teched'),
      fetchJsonSafe('/api/devtoberfest/schedule'),
    ])
    if (!techedFeed && !dtfFeed) return out

    // login → { email?, name } from the advocate roster (email-match for the
    // advocate-authors); everyone else falls back to displayName name-match.
    const personByLogin = new Map<string, { email?: string; name: string }>()
    if (Array.isArray(roster)) {
      for (const a of roster as any[]) {
        const login = a?.githubLogin ? String(a.githubLogin).toLowerCase() : null
        if (!login) continue
        const name = `${a.firstName || ''} ${a.lastName || ''}`.trim()
        personByLogin.set(login, { email: a.email || undefined, name })
      }
    }

    // Unique authors from the rows (login + displayName).
    const displayByLogin = new Map<string, string>()
    for (const r of authorRows) {
      const login = normalizeAuthorLogin(r.authorProfile)
      if (login && !displayByLogin.has(login)) displayByLogin.set(login, r.displayName || login)
    }

    for (const [login, displayName] of displayByLogin) {
      const rosterPerson = personByLogin.get(login)
      const person = {
        email: rosterPerson?.email,
        name: rosterPerson?.name || displayName,
      }
      const teched = techedFeed ? matchTechEdSessions(person, techedFeed) : []
      const devtoberfest = dtfFeed ? matchDevtoberfestSessions(person, dtfFeed) : []
      if (teched.length || devtoberfest.length) out.set(login, { teched, devtoberfest })
    }
  } catch (err) {
    console.warn(`  [authors] session compute failed (pages proceed without sessions): ${err instanceof Error ? err.message : err}`)
    return new Map()
  }
  return out
}

function browseIsWithinNewWindow(createdAt: string | undefined): boolean {
  if (!createdAt) return false
  const t = Date.parse(createdAt)
  if (!Number.isFinite(t)) return false
  return Date.now() - t <= BROWSE_NEW_WINDOW_MS
}

function browseMissionGroupCount(missionId: number, tuts: TutorialNavEntry[]): number {
  const groupIds = new Set<number>()
  for (const t of tuts) {
    if (t.missionId === missionId && t.groupId != null) {
      groupIds.add(t.groupId)
    }
  }
  return groupIds.size
}

/**
 * Build-time mirror of TutorialNavigator.vue's allCards computed. MUST stay
 * in sync with that computed — the card-template-parity test in Task 2.5
 * verifies byte-equivalence of the rendered output.
 */
export function buildAllCards(
  tuts: TutorialNavEntry[],
  missions: Mission[],
  hierarchies: MissionHierarchy[],
  standaloneGroups: StandaloneGroup[],
  tutorialMetaMap: Map<string, CatalogTutorialMeta>,
  hrefBase = '/tutorials',
): BrowseCardItem[] {
  if (!tuts.length) return []

  const items: BrowseCardItem[] = []

  // Build mission/group → MissionRef/GroupRef lookups so we can resolve href slugs
  // (matches missionsMeta.value / groupsMeta.value lookups in the Vue computed).
  const missionsByIdLookup = new Map<number, Mission>()
  for (const m of missions) {
    missionsByIdLookup.set(m.imsId, m)
  }

  const groupsByIdLookup = new Map<number, HierarchyGroup | StandaloneGroup>()
  for (const h of hierarchies) {
    for (const g of h.groups) {
      groupsByIdLookup.set(g.imsId, g)
    }
  }
  for (const sg of standaloneGroups) {
    groupsByIdLookup.set(sg.imsId, sg)
  }

  // Phase 1: bucket tutorials by missionId / groupId.
  const missionGroups = new Map<number, TutorialNavEntry[]>()
  const groupMap = new Map<number, TutorialNavEntry[]>()

  for (const t of tuts) {
    if (t.missionId) {
      const mList = missionGroups.get(t.missionId) ?? []
      mList.push(t)
      missionGroups.set(t.missionId, mList)
    }

    if (t.groupId) {
      const gList = groupMap.get(t.groupId) ?? []
      gList.push(t)
      groupMap.set(t.groupId, gList)
    }
  }

  // Phase 2: mission cards.
  for (const [missionId, mTuts] of missionGroups) {
    const allTags = [...new Set(mTuts.flatMap(t => t.displayTags))]
    const allTagSlugs = [...new Set(mTuts.flatMap(t => t.displayTagSlugs))]
    const mMeta = missionsByIdLookup.get(missionId)
    const groupCount = browseMissionGroupCount(missionId, tuts)
    items.push({
      type: 'mission',
      id: `mission-${missionId}`,
      title: mTuts[0].missionTitle ?? '',
      // Topic-neutral description — the runtime allCards in TutorialNavigator.vue
      // hard-codes a CAP-specific string that mis-texts non-CAP missions on /;
      // the build-time mirror here intentionally diverges with a generic
      // template until that bug is fixed at the runtime callsite too.
      // See follow-up tracked in the PR description.
      description: `${mTuts.length} tutorials across ${groupCount} ${groupCount === 1 ? 'group' : 'groups'}.`,
      time: mTuts.reduce((sum, t) => sum + t.time, 0),
      level: browseLowestLevel(mTuts.map(t => t.level)),
      tutorialCount: mTuts.length,
      primaryTag: mTuts[0].primaryTag,
      displayTags: allTags,
      displayTagSlugs: allTagSlugs,
      href: mMeta ? `${hrefBase}/mission-${mMeta.slug}` : `${hrefBase}/${mTuts[0].slug}`,
      stepCount: mTuts.reduce((sum, t) => sum + t.stepCount, 0),
      categorySlugs: mMeta?.categorySlugs ?? [],
    })
  }

  // Phase 3: group cards.
  for (const [groupId, gTuts] of groupMap) {
    const allTags = [...new Set(gTuts.flatMap(t => t.displayTags))]
    const allTagSlugs = [...new Set(gTuts.flatMap(t => t.displayTagSlugs))]
    const gMeta = groupsByIdLookup.get(groupId)
    items.push({
      type: 'group',
      id: `group-${groupId}`,
      title: gTuts[0].groupTitle ?? '',
      description: `${gTuts.length} tutorials covering ${gTuts.map(t => t.title).join(', ')}.`,
      time: gTuts.reduce((sum, t) => sum + t.time, 0),
      level: browseLowestLevel(gTuts.map(t => t.level)),
      tutorialCount: gTuts.length,
      primaryTag: gTuts[0].primaryTag,
      displayTags: allTags,
      displayTagSlugs: allTagSlugs,
      href: gMeta ? `${hrefBase}/group-${gMeta.slug}` : `${hrefBase}/${gTuts[0].slug}`,
      stepCount: gTuts.reduce((sum, t) => sum + t.stepCount, 0),
      categorySlugs: gMeta?.categorySlugs ?? [],
    })
  }

  // Phase 4: tutorial cards.
  for (const t of tuts) {
    items.push({
      type: 'tutorial',
      id: t.slug,
      title: t.title,
      description: t.description,
      time: t.time,
      level: t.level,
      tutorialCount: 1,
      primaryTag: t.primaryTag,
      displayTags: t.displayTags,
      displayTagSlugs: t.displayTagSlugs,
      href: `${hrefBase}/${t.slug}`,
      isNew: browseIsWithinNewWindow(t.createdAt),
      createdAt: t.createdAt,
    })
  }

  return items
}

function writeBrowseData(
  tuts: TutorialNavEntry[],
  missions: Mission[],
  hierarchies: MissionHierarchy[],
  standaloneGroups: StandaloneGroup[],
  categories: CategoryMeta[],
  tutorialMetas: CatalogTutorialMeta[],
  catalogFeatured: BrowseFeaturedEntry[],
  channel: Channel,
): void {
  const tutorialMetaMap = new Map<string, CatalogTutorialMeta>(
    tutorialMetas.map(m => [m.slug, m]),
  )
  const all: BrowseCardItem[] = buildAllCards(tuts, missions, hierarchies, standaloneGroups, tutorialMetaMap,
    channel === 'qa' ? '/tutorials-qa' :
    channel === 'prerelease' ? '/tutorials-prerelease' :
    '/tutorials')

  // Featured: prefer admin-curated FeaturedTasks (top 10 missions ordered by
  // featuredOrder); fall back to the regex-sieved catalog-order picker
  // (PR #738) when no admin has curated any mission rows yet. See
  // pickFeaturedMissions for the full semantics (#739).
  const featured = pickFeaturedMissions(catalogFeatured, all)

  // Recent: top RECENT_MAX tutorial cards by createdAt desc.
  const recent = all
    .filter(c => c.type === 'tutorial' && c.createdAt)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, RECENT_MAX)
    .map(c => c.id)

  const data: BrowseData = {
    all,
    featured,
    recent,
    categories,
    buildAt: new Date().toISOString(),
  }

  const outFile = browseDataFile(channel)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, JSON.stringify(data, null, 2), 'utf-8')
  console.log(`  [browse] wrote ${all.length} cards (${featured.length} featured, ${recent.length} recent) → ${outFile}`)
}

// Only run main() when this file is executed directly (not when imported)
const isMainModule = process.argv[1] && (
  process.argv[1].endsWith('fetch-tutorials.ts') ||
  process.argv[1].endsWith('fetch-tutorials.js')
)
if (isMainModule) {
  const channelForExport = parseChannel(process.argv)
  const dimensionsPath =
    channelForExport === 'qa' ? join(__dirname, '..', 'hugo', 'data-qa', 'image_dimensions.json') :
    channelForExport === 'prerelease' ? join(__dirname, '..', 'hugo', 'data-prerelease', 'image_dimensions.json') :
    join(__dirname, '..', 'hugo', 'data', 'image_dimensions.json')
  main()
    .then(() => {
      flushDimensionsCache()
      exportDimensionsForHugo(dimensionsPath)
    })
    .catch(err => {
      console.error(err)
      flushDimensionsCache()
      process.exit(1)
    })
}
