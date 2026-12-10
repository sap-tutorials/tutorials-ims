export interface NormalizedVideo {
  embedUrl: string
  title: string
  provider: 'youtube' | 'vimeo' | 'opensap' | 'sapvideo'
}

export interface TutorialFrontmatter {
  time: number
  author_name: string
  author_profile: string
  tags: string[]
  primary_tag: string
  parser?: string
  title?: string
  description?: string
  /**
   * [#2811] Author-declared interactive variables. Each entry describes a
   * user-fillable slot (name, label, type, optional default/placeholder).
   * Validated by `scripts/parsers/variables.ts:validateVariables` — hard fail
   * on schema errors (duplicate name, bad regex, off-allowlist from, undeclared
   * token in body). A declared-but-unused variable is allowed (soft).
   */
  variables?: Array<{
    name: string
    /** Required when displayed; optional for a hidden (`display:false`) variable. */
    label?: string
    type: 'string' | 'number'
    maxLength?: number
    required?: boolean
    placeholder?: string
    /** [#2852] Author-fixed literal value; overrides `default`. */
    value?: string
    /** [#2852] Show the input to the reader. Absent/`true` = shown; `false` = hidden. */
    display?: boolean
    default?: { from: 'email' | 'id' | 'givenName' | 'familyName'; pattern: string }
  }>
  /**
   * Optional author-supplied intro video. Object `{ url, title?, provider? }`
   * or a bare URL/id string. Normalized by scripts/parsers/video.ts →
   * emitted as the `video` Hugo frontmatter object. Unrecognized hosts are
   * dropped (warn) rather than rendered as a broken frame.
   */
  video?: { url?: string; title?: string; provider?: string } | string
  /**
   * Computed during fetch (not present in source markdown). Extracted from
   * author_profile when it is a github.com URL. Null when the URL is not
   * GitHub. Used by the publish pipeline to resolve the canonical owner.
   */
  githubLogin?: string | null
  /**
   * [#173] Per-step overrides for the OS-classifier in
   * `scripts/parsers/options.ts`. Keyed by slugified step heading.
   * `'os'` forces the OS picker (lookup label via classifier rules);
   * `'regular'` keeps the legacy option-tabs shortcode even if labels
   * heuristically look OS-shaped.
   */
  osOverrides?: Record<string, 'os' | 'regular'>
  /**
   * [synced-tabs] Opt-in auto-classification of option groups to sync presets.
   * `'auto'`: each group whose labels ALL resolve to a built-in sync preset
   * (runtime/account/ide) is automatically assigned that preset key and emits
   * `sync=` + per-tab `syncValue=` attributes. Absent = no auto-classification.
   */
  syncTabs?: 'auto'
  /**
   * [synced-tabs] Per-step sync overrides keyed by slugified step heading.
   * `'none'`: disable sync for this step's option group even if `sync=` is
   * authored or auto-classified. Any other string value (matching `[a-z][a-z0-9-]*`)
   * forces a specific sync key for this step's group.
   */
  syncOverrides?: Record<string, string>
  /**
   * [synced-tabs] Custom sync-group declarations for tutorial-specific keys
   * that are not built-in presets (runtime/account/ide). Keyed by sync key.
   * Each entry declares a label for UI and the ordered canonical values
   * (tab names); aliases maps legacy tab names to canonical values.
   */
  syncGroups?: Record<string, {
    label: string
    values: string[]
    aliases?: Record<string, string[]>
    default?: string
  }>
  /**
   * [task3] Opt-in fill-in placeholder detection.
   * `'auto'` — automatically detect `<YOUR_X>`, `<MY_X>`, and `<UPPER_CASE>` tokens.
   * Array — explicit list of `{ token, label? }` objects; only those tokens are wrapped.
   * Absent — placeholder wrapping is skipped entirely (default behavior).
   */
  placeholders?: 'auto' | Array<{ token: string; label?: string }>
  /**
   * Author-declared tool/library versions this tutorial has been tested with.
   * e.g. `{ "@sap/cds": "9.x", node: "22" }`.
   * Keys and values must be non-empty strings; max 10 entries (extras silently
   * dropped). Parsed by frontmatter.ts from the `testedWith` YAML map.
   */
  testedWith?: Record<string, string>
  /**
   * Prerequisite tutorial slugs that should be completed before this one.
   * e.g. `['hana-cloud-tutorial-1', 'hana-cloud-tutorial-2']`.
   * Empty/non-string entries are filtered out. Parsed by frontmatter.ts.
   */
  requires?: string[]
  /**
   * [#3149 Phase 3] Optional canonical SAP Community discussion thread URL
   * (authored as `community_thread_url` or `communityThreadUrl`). Must be an
   * https:// URL on community.sap.com or pages.community.sap.com.
   */
  communityThreadUrl?: string
}

/**
 * Maps snippet file paths to the list of tutorial slugs that include them.
 * Used by the content-reuse pipeline to track which tutorials depend on which
 * snippet files (for cache invalidation and dependency graph construction).
 */
export type SnippetDeps = Record<string, string[]>

/**
 * Canonical question-type discriminators. Source of truth for the
 * `ValidationQuestion.type` union — import these instead of writing the
 * string literals so a future schema drift (`'free-text'`, `'long-text'`)
 * surfaces at the type-check level rather than as silently-broken
 * anti-leak filters.
 *
 * Test fixtures intentionally use the literals as inputs and don't
 * import these constants.
 */
export const QUESTION_TYPE_TEXT = 'text' as const
export const QUESTION_TYPE_MCQ = 'multiple-choice' as const
export type QuestionType = typeof QUESTION_TYPE_TEXT | typeof QUESTION_TYPE_MCQ

export interface ValidationQuestion {
  id: string
  question: string
  type: 'multiple-choice' | 'text'
  options?: string[]
  // [#1740] Choice cardinality for MCQ questions. Mirrors the legacy AEM
  // distinction between `###Rule single-choice` (radio, exactly one correct)
  // and `###Rule multiple-choice` (checkbox, one-or-more correct). Absent for
  // `text` questions and treated as 'single' by consumers when undefined
  // (backward compat with questions emitted before this field existed).
  choiceMode?: 'single' | 'multiple'
  // CHANGED: correctAnswer is now optional. Omitted for AI-graded
  // questions (issue #209) — the reference answer ships server-side
  // via ValidateAnswerSpecs and never enters the public Hugo
  // frontmatter or <script id="tutorial-data"> JSON.
  // Also omitted for multiple-choice questions (choiceMode === 'multiple'),
  // which carry their reference set in `correctAnswers` instead (#1740).
  // The hugo-apps consumer (`hugo-apps/src/validation/grading.ts`) defines its own local
  // interface that keeps correctAnswer: string required; AI-graded questions are routed
  // away from gradeAnswers() at the call site (Task 10).
  correctAnswer?: string
  // [#1740] The full set of correct options for a multi-select
  // (choiceMode === 'multiple') question. Grading is exact set match —
  // every entry here must be selected and nothing else. Populated only for
  // non-AI multiple-choice; single-choice/text use `correctAnswer`.
  correctAnswers?: string[]
  // NEW — opted in via ###Grading: ai-judged OR via regex rule types (issue #209).
  aiGrading?: boolean
  // [#208] Set true when this question was generated by the AI quiz
  // generator. Joins to the eval harness; ships in public frontmatter
  // for MCQ + sidecar for text. Indistinguishable from hand-authored
  // questions to the validation widget.
  aiAuthored?: boolean
  /**
   * [#208] Build-time sentinel set by the AI quiz generator (`srv/lib/ai-quiz-generator.js`)
   * for AI-authored text questions. Carries the reference answer through
   * the cache + eval harness; ALWAYS stripped before public Hugo
   * frontmatter emission (`materializeForPipeline` in
   * `scripts/lib/expand-ai-authored.ts` moves it to `correctAnswer` for
   * the pipeline shape, and the bridge strip in `scripts/fetch-tutorials.ts`
   * deletes `correctAnswer` again before frontmatter emit).
   *
   * Should NEVER appear in:
   *  - Hugo frontmatter / `<script id="tutorial-data">` JSON
   *  - Network responses
   *  - Logs
   *
   * Only legitimate readers: `materializeForPipeline`, the eval CSV emitter
   * (`scripts/evaluate-ai-quizzes.ts`), and the cache JSON file at
   * `.tutorial-cache/<slug>.ai-quiz-cache.json`.
   */
  __aiCorrectAnswer?: string
}

export interface TutorialStep {
  number: number
  title: string
  content: string
  validation?: ValidationQuestion[]
  codeCheck?: PublicCodeCheckSpec

  // [tutorial-step-pacing] Parsed from a trailing `{time=5m optional}` heading
  // attribute block (scripts/parsers/step-attrs.ts), stripped from `title`
  // before slug computation. `timeSeconds` powers the per-step time chip +
  // tutorial total-time derivation; `optional` powers the Optional badge/Skip
  // control and excludes the step from the tutorial-completion requirement.
  timeSeconds?: number
  optional?: boolean

  // [#2800] Source discriminator for video-quiz steps: 'captions' when the
  // quiz was generated from YouTube caption tracks (uploaded or auto-generated);
  // 'description' when generated from the video description fallback tier.
  // Absent on non-video-quiz steps. Read by the Vue quiz island (Task 6).
  questionSource?: 'captions' | 'description'

  // [#2362] json-render challenge widget — the public UI spec authored by the
  // AI (srv/lib/ai-challenge-spec.js) and rendered by the challenge-render
  // island. Reference answers for freeText nodes are NOT here (anti-leak):
  // they ride in the <slug>.challenge-answers.json sidecar. Present only in
  // builds where CHALLENGE_WIDGET_ENABLED was set.
  challenge?: { nodes: Array<Record<string, unknown>> }

  // Issue #172 PR 3 — step-level branches (populated by branches.ts pre-pass
  // before parseV2Steps walks the rewritten body; merged onto the parent step
  // entry by index in scripts/fetch-tutorials.ts).
  branchGroup?: string          // e.g. "deployment"
  branchPointId?: string        // e.g. "1-deployment"
  branches?: Array<{
    key: string
    label: string
    condition: string | null
    embeddingHint: string | null
    steps: Array<{ title: string; body: string }>
  }>

  // Issue #172 PR 3 — skip-runs (per-step frontmatter, no parser changes;
  // /api/branches/decide reads these at runtime to compute skip recommendations).
  skipIf?: string               // condition expression
  skipLabel?: string            // optional override for the [Skip] button text
  skipReason?: string           // optional human-readable reason string

  /**
   * [#655] Preview-mode hint: true when this step's validation or codecheck
   * block involves AI (free-text aiGrading, AUTOAUTHOR-expanded, or
   * [CODECHECK_N] spec). Drives Hugo + widget rendering of the static
   * "AI features previewable after publish" notice. Not present in non-preview
   * builds — fetch-tutorials.ts doesn't set this field.
   */
  aiInvolved?: boolean

  asserts?: AssertBlock[]

  // [tutorial-callout-enhancements] Troubleshoot entry collection.
  troubleshootEntries?: TroubleshootEntry[]
}

export interface TroubleshootEntry {
  title: string
  anchor: string
}

export interface ParsedTutorial {
  slug: string
  title: string
  description: string
  time: number
  level: string
  tags: string[]
  primaryTag: string
  author: string
  authorProfile: string
  repo: string
  branch: string
  youWillLearn: string[]
  prerequisites: string
  steps: TutorialStep[]
}

export interface TutorialNavEntry {
  slug: string
  title: string
  description: string
  time: number
  level: string
  stepCount: number
  primaryTag: string
  displayTags: string[]
  displayTagSlugs: string[]
  repo?: string
  branch?: string
  missionId?: number
  missionTitle?: string
  groupId?: number
  groupTitle?: string
  missionSlug?: string
  groupSlug?: string
  // Ordering hints for the breadcrumb nav-dropdown (#group-nav-dropdown-order).
  // groupOrder = this tutorial's 0-based index within its canonical group's
  // itemOrder sequence. missionGroupSeq = that group's 0-based position within
  // the canonical mission's ordered group list. The dropdown sorts by
  // (missionGroupSeq, groupOrder) so groups and tutorials render in real
  // sequence rather than the alphabetical _nav.json array order.
  groupOrder?: number
  missionGroupSeq?: number
  prev: string | null
  next: string | null
  recommendations?: string[]
  // ISO timestamp of the oldest commit on the tutorial markdown file —
  // used by the navigator to render a "NEW" badge for tutorials authored in the last 31 days.
  createdAt?: string
  /**
   * [#172] PR 2 Task 7. Mission-level alt-groups copied from the mission's
   * MissionMeta.altGroups so the tutorial page's frontmatter (and thus the
   * `mission-side-nav.html` partial rendering on this tutorial page) can
   * render branch chips without round-tripping to the mission page (which
   * doesn't exist as a static `.md` — it's SSR'd by catalog-renderer).
   */
  missionAltGroups?: AltGroup[]
}

export interface GroupRef {
  id: number
  title: string
  slug: string
  missionId: number
  tutorials: string[]
}

export interface MissionMeta {
  id: number
  title: string
  slug: string
  groups: GroupRef[]
  /**
   * [#172] Branched-mission alt-groups. Set when a mission's CompletionPathItems
   * carry altGroupKey/altGroupLabel/altCondition. PR 3's hydration island reads
   * these from `_nav.json` to render branch tabs.
   */
  altGroups?: AltGroup[]
}

export interface NavData {
  tutorials: TutorialNavEntry[]
  missions: MissionMeta[]
  groups: GroupRef[]
}

export const RAW_BASE_URL = 'https://raw.githubusercontent.com'

export interface GitHubContributor {
  name: string
  login: string
  avatarUrl: string
}

export interface Mission {
  imsId: number
  title: string
  slug: string
  description: string
  level: string
  time: number
  icon: string
  tasksCount: number
  categorySlugs?: string[]
}

export interface HierarchyGroup {
  imsId: number
  title: string
  slug: string
  description: string
  tutorialSlugs: string[]
  categorySlugs?: string[]
  /**
   * [#172] Alt-group branches collected from CompletionPathItems on the
   * underlying CompletionPath. Optional — only present when the path has at
   * least one alt-group fork.
   */
  altGroups?: AltGroup[]
}

export interface MissionHierarchy {
  missionImsId: number
  groups: HierarchyGroup[]
  tutorialSlugs: string[]
  /**
   * [#172] Lifted from the synthetic single-path group when /build/catalog
   * collapses an isFlat mission. Consumers should look here AND on
   * `groups[*].altGroups` (only one of the two will be populated for a given
   * mission).
   */
  altGroups?: AltGroup[]
}

/** [#172] One branch within an alt-group (e.g. "HANA Cloud" alongside "PostgreSQL"). */
export interface AltGroupBranch {
  key: string
  label: string
  tutorialSlug: string
  condition: string | null
}

/** [#172] An alt-group is a single fork-point in a mission with N branches. */
export interface AltGroup {
  groupKey: string
  branches: AltGroupBranch[]
}

export interface StandaloneGroup {
  imsId: number
  title: string
  slug: string
  description: string
  tutorialSlugs: string[]
  categorySlugs?: string[]
}

/** A single entry from the top-level categories[] array in /build/catalog. */
export interface CategoryMeta {
  slug: string
  label: string
  sortOrder: number
  activeCount: number
}

/** Slim per-tutorial metadata from /build/catalog (categorySlugs only — nav data lives in TutorialNavEntry). */
export interface CatalogTutorialMeta {
  slug: string
  categorySlugs: string[]
  title?: string
  /** [#3099] Visibility tier from the catalog. 'LISTED' | 'UNLISTED' | 'ROLE_GATED' | undefined */
  visibility?: string
}

export interface CodeCheckFileExpectation {
  path: string
  required: boolean
}

// Full CodeCheckSpec — used by the publish pipeline. NEVER ship to the
// client; the referenceSolution field is author-only.
export interface CodeCheckSpec {
  stepNumber: number
  goal: string             // required
  language?: string
  hints?: string[]
  allowFileUpload?: boolean
  files?: CodeCheckFileExpectation[]
  referenceSolution?: string
}

// Trimmed shape that ships in Hugo frontmatter / data-* attributes.
// Includes hasReference flag so the grader can know one exists without
// the spec having to ship it.
export interface PublicCodeCheckSpec {
  goal: string
  language?: string
  hints?: string[]
  allowFileUpload?: boolean
  files?: CodeCheckFileExpectation[]
  hasReference: boolean
}

export type AssertType = 'cmd' | 'http' | 'file';

export interface AssertBlock {
  index: number;        // assertIndex within the step, 0-based (order of appearance)
  stepNumber: number;   // N from [ASSERT_N]
  type: AssertType;
  run?: string;         // cmd
  expectExit?: number;  // cmd
  method?: string;      // http, upper-cased
  path?: string;        // http
  expectStatus?: number;// http
  filePath?: string;    // file
  expectContains?: boolean; // file: false ⇒ "exists"; true ⇒ "contains"
  match?: string;       // shared, optional regex source (required for file+contains)
}
