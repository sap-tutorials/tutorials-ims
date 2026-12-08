import { hugoFrontmatterStringify as yamlStringify } from '../lib/hugo-yaml.js'
import { humanizeTag, cleanPrerequisites } from './frontmatter-utils.js'
import type { TagLabelRegistry } from './frontmatter-utils.js'
import { escapeHugoDelimiters } from './hugo-delimiters.js'
import { stripDangerousHtml } from './sanitize-html.js'
import type { TutorialStep, TutorialNavEntry } from './types.js'
import type { NormalizedVideo } from './types.js'
import type { TutorialVariable } from './variables.js'

export interface RenderHugoFrontmatterArgs {
  slug: string
  title: string
  description: string
  time: number
  level: string
  tags: string[]
  primaryTag: string
  author: string
  authorProfile: string
  youWillLearn: string[]
  prerequisites: string
  steps: TutorialStep[]
  nav: TutorialNavEntry
  lastUpdated: string
  createdAt: string
  contributors: Array<{ name: string; login: string; email: string; avatarUrl: string }>
  registry?: TagLabelRegistry
  /**
   * sm_tech_ids restoration: mdFormat-slug → Semaphore product ID. When
   * present, emits a top-level `smTechIds: string[]` frontmatter key from the
   * page's deduped tag slugs. Absent/empty → key omitted (fail-open).
   */
  semaphoreMap?: Record<string, string>
  /** [#173] When true, page body contains at least one os-options shortcode. */
  hasOsOptions?: boolean
  /** [#2703] Canonical OSes actually present in this tutorial's OS groups,
   *  in Windows/macOS/Linux/BAS order. Drives the picker to show only
   *  supported platforms. Omitted/empty when hasOsOptions is false. */
  osList?: string[]
  /** When true, page body contains at least one tut-compare shortcode. */
  hasCompare?: boolean
  /** When true, page body contains at least one tut-cast shortcode. */
  hasCast?: boolean
  /** When true, page body contains at least one sortable/filterable/sticky table. */
  hasSortable?: boolean
  /** When true, page body contains at least one :::walkthrough directive. Drives
   *  conditional loading of code-walkthrough.ts in single.html. */
  hasWalkthrough?: boolean
  /**
   * [#655] Verbatim rules.vr source. When set + non-empty, emitted as a top-level
   * frontmatter field so Hugo's baseof.html can render
   * `<script id="rules-vr-source" type="application/x-rules-vr">…</script>`
   * for PreviewAINotice components. Preview path only — fetch-tutorials.ts
   * doesn't set this.
   */
  rulesVrSource?: string
  /**
   * [#655] Precomputed flag: true when ANY step has aiInvolved set. Hugo uses
   * this for `<body data-has-ai="…">` so the chrome layer can render a static
   * "AI features previewable after publish" notice without re-walking steps.
   */
  hasAi?: boolean
  /**
   * GitHub login extracted from authorProfile by extractGithubLoginFromProfile().
   * When set, becomes the canonical owner signal that drives Tutorials.author_ID
   * at publish time. Null/undefined/empty → omitted from frontmatter so non-GitHub
   * author_profile values don't produce stray keys in built Hugo pages.
   */
  githubLogin?: string | null
  /**
   * When true, `<img src="data:image/...;base64,...">` references pass
   * through sanitization for the raster MIME allowlist in sanitize-html.ts.
   * Preview-only opt-in (srv-qa/preview-renderer.js); published content
   * stays on the default HTTPS-scheme allowlist.
   */
  allowDataUrls?: boolean
  /** Pre-step passthrough content (e.g. a `## Video Version` iframe) captured
   *  by extractIntro. Emitted as a {{% tutorial-intro %}} shortcode above the
   *  steps. Sanitized like step content. */
  intro?: string
  /** Optional styled video slot, already normalized by normalizeVideo. */
  video?: NormalizedVideo | null
  /**
   * [#2811] Validated tutorial variables declared in source frontmatter.
   * Emitted as `variables:` frontmatter so Hugo's u1-object-page layout can
   * render the `<script id="tutorial-variables">` config block and mount the
   * variables panel island. Omitted (key absent) when no variables are declared.
   */
  variables?: TutorialVariable[]
  /**
   * [synced-tabs] Sync keys used in this tutorial's option groups.
   * Emitted as `syncKeysUsed: string[]` in Hugo frontmatter so the template
   * can skip sync-group bootstrapping for tutorials without sync groups.
   * Omitted/empty → key not emitted.
   */
  syncKeysUsed?: Set<string>
  /**
   * [synced-tabs] Custom sync group declarations forwarded from frontmatter.
   * Emitted as `syncGroups:` so the client runtime has value→canonical
   * mappings for non-preset keys. Omitted when empty or undefined.
   */
  syncGroups?: Record<string, {
    label: string
    values: string[]
    aliases?: Record<string, string[]>
    default?: string
  }>
  /**
   * Author-declared tool/library versions this tutorial has been tested with.
   * e.g. `{ "@sap/cds": "9.x", node: "22" }`.
   * When non-empty, emitted as a YAML map in frontmatter so Hugo templates
   * can read it via `.Params.testedWith`.
   */
  testedWith?: Record<string, string>
  /**
   * Prerequisite tutorial slugs that should be completed before this one.
   * e.g. `['hana-cloud-tutorial-1', 'hana-cloud-tutorial-2']`.
   * When non-empty, emitted as a YAML list in frontmatter.
   */
  requires?: string[]
  /**
   * [#3099] When true, Hugo's sitemap template excludes this page via
   * `.Params.private`. Set for UNLISTED and ROLE_GATED tutorials.
   * Absent/false for LISTED and visibility-unset tutorials.
   */
  private?: boolean
  /**
   * [#3149 Phase 3] Canonical SAP Community discussion thread URL.
   */
  communityThreadUrl?: string
}

/**
 * [#3099] Returns true when a catalog visibility value indicates the tutorial
 * should be excluded from the sitemap (UNLISTED or ROLE_GATED). Returns false
 * for LISTED and for null/undefined (visibility not set = public by default).
 *
 * This is a pure function so it can be unit-tested independently of the full
 * Hugo page rendering pipeline.
 */
export function isPrivateVisibility(visibility: string | null | undefined): boolean {
  return visibility === 'UNLISTED' || visibility === 'ROLE_GATED'
}

export function renderHugoFrontmatter(args: RenderHugoFrontmatterArgs): string {
  const {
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
    registry,
    hasOsOptions,
    osList,
    hasCompare,
    hasCast,
    hasWalkthrough,
    hasSortable,
    rulesVrSource,
    hasAi,
    githubLogin,
    allowDataUrls,
    intro,
    video,
    semaphoreMap,
    variables,
    syncKeysUsed,
    syncGroups,
    testedWith,
    requires,
    private: isPrivate,
    communityThreadUrl,
  } = args

  const cleanTags = tags.map(t => t.replace(/\\/g, ''))
  const cleanPrimaryTag = primaryTag.replace(/\\/g, '')

  const dedupedRawSlugs = [...new Set([cleanPrimaryTag, ...cleanTags])].filter(s => s.length > 0)

  const fm: Record<string, unknown> = {
    type: 'tutorials',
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
    aliases: [`/tutorials/${slug}.html`],
    displayTags: dedupedRawSlugs.map(s => humanizeTag(s, registry)).filter(t => t.length > 0),
    displayTagSlugs: dedupedRawSlugs,
    youWillLearn,
    prerequisites: stripDangerousHtml(cleanPrerequisites(prerequisites), { allowDataUrls }),
    lastUpdated: lastUpdated || null,
    createdAt: createdAt || null,
    contributors: contributors.slice(0, 10).map(c => ({ login: c.login, name: c.name, email: c.email, avatarUrl: c.avatarUrl })),
    steps: steps.map(s => {
      const entry: Record<string, unknown> = { number: s.number, title: s.title }
      if (s.validation?.length) entry.validation = s.validation
      if (s.codeCheck) entry.codeCheck = s.codeCheck
      if (s.asserts?.length) entry.asserts = s.asserts
      // [#172] PR 3 — step-level branch + skip metadata. Optional; only emit
      // when populated. branches.ts pre-pass attaches branchGroup/branchPointId/
      // branches; authors hand-write skipIf/skipLabel/skipReason in YAML.
      if (s.branchGroup)         entry.branchGroup   = s.branchGroup
      if (s.branchPointId)       entry.branchPointId = s.branchPointId
      if (s.branches?.length)    entry.branches      = s.branches
      if (s.skipIf)              entry.skipIf        = s.skipIf
      if (s.skipLabel)           entry.skipLabel     = s.skipLabel
      if (s.skipReason)          entry.skipReason    = s.skipReason
      // [tutorial-step-pacing] Per-step time/optional metadata parsed from a
      // `{time=5m optional}` heading attribute block. Consumed by the
      // tutorial-step.html shortcode (chip/badge/skip) and by client JS
      // (remaining-time indicator).
      if (s.timeSeconds !== undefined) entry.timeSeconds = s.timeSeconds
      if (s.optional)            entry.optional      = true
      // [#2362] json-render challenge widget — the answer-stripped public spec
      // attached by fetch-tutorials' challenge pass. Must be serialized here or
      // .Params.steps[].challenge is dropped and the widget never renders.
      if (s.challenge?.nodes?.length) entry.challenge = s.challenge
      if (s.troubleshootEntries?.length) entry.troubleshootEntries = s.troubleshootEntries
      return entry
    }),
  }

  // sm_tech_ids restoration: product-tag semaphore IDs for this page's tags,
  // in mdFormat. Reuse dedupedRawSlugs (already deduped, already mdFormat).
  // Omit the key when nothing matches so non-product pages carry no stray field.
  if (semaphoreMap) {
    const smTechIds = [...new Set(dedupedRawSlugs.map(s => semaphoreMap[s]).filter(Boolean))]
    if (smTechIds.length > 0) fm.smTechIds = smTechIds
  }

  if (nav.missionId) fm.missionId = nav.missionId
  if (nav.missionTitle) fm.missionTitle = nav.missionTitle
  if (nav.missionSlug) fm.missionSlug = nav.missionSlug
  if (nav.groupId) fm.groupId = nav.groupId
  if (nav.groupTitle) fm.groupTitle = nav.groupTitle
  if (nav.groupSlug) fm.groupSlug = nav.groupSlug
  // [#172] Task 7: mirror missionAltGroups so the mission-side-nav partial can
  // render branch chips. Normally populated only by patchTutorialFrontmatter
  // (CAP phase runs after the first page write), but emit here too if the
  // navEntry already has them — defensive against future call-order changes.
  if (nav.missionAltGroups?.length) fm.missionAltGroups = nav.missionAltGroups

  if (hasOsOptions) fm.hasOsOptions = true
  if (osList && osList.length) fm.osList = osList
  if (hasCompare) fm.hasCompare = true
  if (hasCast) fm.hasCast = true
  if (hasWalkthrough) fm.hasWalkthrough = true
  if (hasSortable) fm.hasSortable = true

  // [tutorial-step-pacing] Optional-step numbers, mirrored at the top level
  // (in addition to each step's own `optional: true`) so the publish pipeline
  // can thread `optionalSteps` straight into Tutorials without re-walking
  // `steps` — see packages/content/content-publish-session.js.
  const optionalSteps = steps.filter(s => s.optional).map(s => s.number)
  if (optionalSteps.length > 0) fm.optionalSteps = optionalSteps

  // [#655] Preview path: pass through verbatim rules.vr source + precomputed
  // AI-involved flag so Hugo's baseof.html can emit a <script id="rules-vr-source">
  // and <body data-has-ai="…"> without re-parsing in the template.
  if (rulesVrSource && rulesVrSource.length > 0) fm.rulesVrSource = rulesVrSource
  if (hasAi) fm.hasAi = true

  if (typeof githubLogin === 'string' && githubLogin.length > 0) {
    fm.githubLogin = githubLogin
  }

  if (video) fm.video = { embedUrl: video.embedUrl, title: video.title, provider: video.provider }

  if (variables && variables.length > 0) fm.variables = variables

  // [synced-tabs] Emit sync metadata so the client runtime can bootstrap
  // sync group state. Only emitted when the tutorial actually uses syncing.
  if (syncKeysUsed && syncKeysUsed.size > 0) {
    fm.syncKeysUsed = [...syncKeysUsed]
  }
  if (syncGroups && Object.keys(syncGroups).length > 0) {
    fm.syncGroups = syncGroups
  }
  if (testedWith && Object.keys(testedWith).length > 0) fm.testedWith = testedWith
  if (requires && requires.length > 0) fm.requires = requires
  if (typeof communityThreadUrl === 'string' && communityThreadUrl.length > 0) {
    fm.communityThreadUrl = communityThreadUrl
  }
  // [#3099] Sitemap suppression: private:true excludes this page from Hugo's
  // sitemap.xml (template gates on `not .Params.private`). Only emitted when
  // true; absent for LISTED / visibility-unset tutorials.
  if (isPrivate) fm.private = true

  const frontmatter = `---\n${yamlStringify(fm).trimEnd()}\n---\n\n`

  const stepsMd = steps.map(step =>
    `{{% tutorial-step number="${step.number}" title="${step.title.replace(/"/g, '&quot;')}" %}}\n\n${escapeHugoDelimiters(stripDangerousHtml(step.content, { allowDataUrls }))}\n\n{{% /tutorial-step %}}`
  ).join('\n\n')

  const introMd = intro && intro.trim()
    ? `{{% tutorial-intro %}}\n\n${escapeHugoDelimiters(stripDangerousHtml(intro, { allowDataUrls }))}\n\n{{% /tutorial-intro %}}\n\n`
    : ''

  const content = `${frontmatter}${introMd}${stepsMd}\n`

  return content
}
