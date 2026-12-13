import { extractFrontmatter } from './frontmatter.js'
import { normalizeBlockquotedFences } from './blockquote-fence.js'
import { rewriteHighlightLineFences } from './code-highlight-lines.js'
import { mergeBlockquoteNoteDividers } from './blockquote-notes.js'
import { normalizeBlockquoteAlerts } from './blockquote-alerts.js'
import { extractIntro } from './intro.js'
import { resolveImageURLs } from './images.js'
import { resolveAttachmentLinks } from './attachment-links.js'
import { resolveTutorialSlugLinks } from './tutorial-slug-links.js'
import { prepPrerequisitesMarkup } from './prerequisites-markup.js'
import { convertOptionBlocks } from './options.js'
import { OS_VALUES, type OS } from './os-classifier.js'
import { parseV1Steps } from './v1.js'
import { parseV2Steps } from './v2.js'
import { extractBranchGroups, BranchParseError } from './branches.js'
import type { BranchGroup } from './branches.js'
import { parseRulesVrEnriched, resolveChallengeTargetSteps } from './rules.js'
import { parseCodeCheckBlocks, attachCodeCheckSpecs } from './codecheck.js'
import { parseAssertBlocks, attachAssertSpecs } from './assert.js'
import { collectTroubleshootEntries } from './blockquote-troubleshoot-collect.js'
import type { TutorialStep, TutorialFrontmatter } from './types.js'
import { validateVariables, wrapTokens, validatePlaceholders, wrapPlaceholders } from './variables.js'
import type { TutorialVariable, PlaceholderDef } from './variables.js'
import { expandDirectives } from './directives.js'
import { stripAuthorNotes } from './author-notes.js'
import './directives/qa-only.js' // side-effect: registers qa-only directive
import './directives/callout-directives.js' // side-effect: registers callout container + spoiler directives
import './directives/index.js' // side-effect: registers rich-media directive barrel
import './directives/ui.js' // side-effect: registers menu/kbd/icon/ui/ask directives
import './directives/register-all.js' // side-effect: registers all content-reuse directives

/**
 * Normalize line endings to LF. Catches CRLF (Windows / GitHub-via-Windows-
 * clients) and CR-only (legacy Mac) input so downstream regexes that anchor
 * on `$` see consistent line terminators.
 *
 * Why this matters: JS regex `$` (without the `m` flag) only matches before
 * `\n` or end-of-string, NOT before `\r`. The metacharacter `.` excludes
 * `\r` (and `\n`), so `/^### (.+)$/` against `### foo\r` returns null —
 * `(.+)` cannot consume the `\r`, and `$` cannot match before it. Result:
 * tutorials with CRLF source produce 0 steps from parseV2Steps even when
 * they have valid `### ` H3 step headings. Surfaced by #432 (~30 tutorials
 * quarantined per publish).
 *
 * Spec: docs/superpowers/specs/2026-06-19-validate-tutorials-stepcount-crlf-design.md
 */
export function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n?/g, '\n')
}

export interface ComposeOpts {
  repo: string
  branch: string
  slug: string
  target: 'hugo' | 'vitepress'
  rewriteImages: boolean
  channel?: 'prod' | 'qa'
  /**
   * [#655] Optional rules.vr companion content. When provided, this function
   * parses it and merges validation + codecheck + AI flags into `steps`.
   * The standard fetch-tutorials path does NOT use this — it merges separately
   * because it also writes sidecar JSON files. Preview is the only consumer.
   */
  rulesVr?: string
  /**
   * Snippet source map: snippetKey → raw markdown source.
   * Populated by the fetch pipeline before `composeTutorial` is called.
   * Forwarded to `expandDirectives` for the ::include directive.
   */
  snippetMap?: Map<string, string>
  /**
   * Slim catalog index keyed by tutorial slug. Used by :ref and similar
   * directives to resolve titles and metadata without loading the full nav JSON.
   */
  catalogBySlug?: Map<string, { title: string; time: number; level?: string }>
  missionsBySlug?: Map<string, { title: string }>
  groupsBySlug?: Map<string, { title: string }>
  /**
   * Pre-fetched help.sap.com page titles keyed by path.
   * Populated before the compose loop by fetchHelpTitles() and forwarded to
   * expandDirectives so the :help directive can resolve titles without
   * per-tutorial network requests.
   */
  helpTitleCache?: Map<string, string>
}

export interface ComposeResult {
  title: string
  description: string
  youWillLearn: string[]
  prerequisites: string
  level: string
  frontmatter: TutorialFrontmatter
  steps: TutorialStep[]
  body: string
  hasOsOptions: boolean
  /** Canonical OSes that actually appear in OS option groups on this tutorial
   *  (ordered Windows, macOS, Linux, BAS). Drives the OS picker to show only
   *  supported platforms — #2703. Empty when hasOsOptions is false. */
  osList: string[]
  /** True when the tutorial body contains at least one tut-compare shortcode. */
  hasCompare?: boolean
  /** True when the tutorial body contains at least one tut-cast shortcode. */
  hasCast?: boolean
  /** True when the tutorial body contains at least one sortable/filterable/sticky table. */
  hasSortable?: boolean
  intro: string
  /**
   * [#2811] Validated tutorial variables declared in source frontmatter.
   * Present only when the author declared a non-empty `variables:` block.
   * Undefined when no variables are declared (tutorial behaves as before).
   */
  variables?: TutorialVariable[]
  /**
   * [synced-tabs] Sync keys actually used (emitted) in this tutorial's option
   * groups. Empty set when no sync groups are present. Caller emits this as
   * `syncKeysUsed` in Hugo frontmatter so the template can skip sync-group
   * bootstrapping for tutorials that don't use it.
   */
  syncKeysUsed: Set<string>
  /**
   * [synced-tabs] Custom syncGroups declared in frontmatter, forwarded to Hugo
   * frontmatter when non-empty so the client runtime knows value→canonical
   * mappings for custom keys.
   */
  syncGroups?: TutorialFrontmatter['syncGroups']
  /**
   * [task5] True when the tutorial body contains at least one :::walkthrough
   * container directive. Drives conditional loading of code-walkthrough.ts.
   */
  hasWalkthrough?: boolean
  /**
   * Author-declared tool/library versions this tutorial has been tested with.
   * e.g. `{ "@sap/cds": "9.x", node: "22" }`.
   * Passed through from `TutorialFrontmatter.testedWith`.
   */
  testedWith?: Record<string, string>
  /**
   * Prerequisite tutorial slugs that should be completed before this one.
   * Passed through from `TutorialFrontmatter.requires`.
   */
  requires?: string[]
  /**
   * [#3149 Phase 3] Canonical SAP Community discussion thread URL.
   */
  communityThreadUrl?: string
}

export function composeTutorial(rawMd: string, opts: ComposeOpts): ComposeResult {
  // [#432] Normalize CRLF/CR-only to LF so every downstream parser sees
  // consistent line terminators. parseV2Steps's /^### (.+)$/ would otherwise
  // return 0 steps for CRLF tutorials.
  const normalized = normalizeLineEndings(rawMd)
  const channel = opts.channel ?? 'prod'
  const strippedNotes = stripAuthorNotes(normalized, channel, opts.slug)
  const { title, description, youWillLearn, prerequisites, level, frontmatter, body } =
    extractFrontmatter(strippedNotes)

  const isV2 = frontmatter.parser === 'v2'

  // [#2811] Validate tutorial variables declared in source frontmatter.
  // Hard fail (let it propagate) on any schema error — malformed variables must
  // not silently ship with literal `{{var:X}}` tokens or broken HTML spans.
  // A tutorial with no `variables:` is left completely untouched.
  let tutorialVariables: TutorialVariable[] | undefined
  if (frontmatter.variables && frontmatter.variables.length > 0) {
    // Collect the full body text (pre-split) for undeclared-token detection.
    tutorialVariables = validateVariables(frontmatter.variables, body)
  }

  // [blockquoted-fence] Heal the AEM-legacy pattern where code content lines
  // inside a `>`-blockquoted fenced code block are missing their `>` marker.
  // Under Goldmark the un-prefixed line terminates the blockquote and the code
  // renders as a plain paragraph outside the code window (hana-clients-install
  // step 2). Run before every downstream transform so both steps and intro get
  // the healed markdown.
  const healedBody = normalizeBlockquotedFences(body)
  // [#3076] Rewrite the legacy AEM `LANG[4, 9, 12]` line-highlight fence form
  // into Hugo's native `LANG {hl_lines="4 9 12"}` attribute so Chroma emits the
  // `.hl` line class. Runs right after the blockquote-fence heal so a healed
  // `>`-quoted fence is also normalized, and before every step/directive
  // transform (none of which read the info string's bracket). Fence-aware: a
  // bracket inside code content or a nested fence line is left untouched.
  const highlightedBody = rewriteHighlightLineFences(healedBody)
  // [#parser-commonmark-realign] The three fence healers that used to run here
  // (normalizeListContinuationFences #1931, normalizeListFenceColumnZero #2720,
  // dedentListContinuationProse) are REMOVED. Step segmentation now uses the
  // same CommonMark grammar Goldmark renders with (md-grammar.ts classifyLines
  // via parseV2Steps), so fence-delimiter reshaping is no longer needed to get
  // boundaries right — and #2720 was itself corrupting the body (collapsing
  // multi-step tutorials to one). Non-conformant source (4+-space-indented
  // fences/prose/images) is now fixed AT SOURCE by scripts/scan-markdown-source
  // + author-time lint, not healed invisibly at build. The transforms remain
  // exported and are reused by scan-markdown-source as source fixers.
  const listProseHealedBody = highlightedBody
  // [#1741] Collapse the AEM-legacy "additional details" note pattern where a
  // multi-paragraph blockquote is split by blockquoted thematic breaks (`>---`).
  // CommonMark otherwise renders each `>` block as its own info box with a
  // visible divider; legacy showed one continuous note. Run after the fence
  // healer so `>---` lines inside blockquoted code fences are already recognized
  // as code content and left untouched.
  const mergedBody = mergeBlockquoteNoteDividers(listProseHealedBody)
  // [callout-enhancements] Pre-pass hook for Hugo alert/callout blockquotes.
  // Currently a fence-aware passthrough (identity transform). Provides the
  // normalisation point for any future alert-type aliasing before rendering.
  const alertsBody = normalizeBlockquoteAlerts(mergedBody)
  let processedBody = resolveImageURLs(alertsBody, {
    repo: opts.repo, branch: opts.branch, slug: opts.slug,
    rewriteImages: opts.rewriteImages,
  })
  // [#1931] Rewrite relative attachment links (.txt/.zip/.pdf/...) to raw-GitHub
  // URLs so the render-link hook can route them through /content/attachment-source.
  // Gated by rewriteImages (same "resolve relative repo paths" switch as images).
  processedBody = resolveAttachmentLinks(processedBody, {
    repo: opts.repo, branch: opts.branch, slug: opts.slug,
    rewrite: opts.rewriteImages,
  })

  // [#2752] Rewrite legacy AEM bare-slug tutorial links `[text](some-slug)` to
  // the canonical site-relative `/tutorials/some-slug`. Without this a
  // scheme-less, slash-less href is resolved by the browser against the current
  // tutorial's directory-style URL (so it points at the current page), and the
  // #2680 render-link XSS guard now collapses it to `#` — either way the target
  // tutorial is lost. Runs AFTER resolveAttachmentLinks so attachment-extension
  // targets (.html/.md/...) are already rewritten and only true extension-less
  // bare slugs remain. Not gated by rewriteImages: slug links are site-relative,
  // not repo-relative, so the rewrite is correct regardless of that switch.
  processedBody = resolveTutorialSlugLinks(processedBody)

  // [#2811] Wrap `{{var:NAME}}` tokens in the body.
  // Outside fenced code: emit a `<span class="tut-var">` for the Hugo island.
  // Inside fenced code: emit the letters-only sentinel `TUTVARxNAMEx` (Chroma
  // fragments `{{` in operator-lexing languages like bash — sentinel is opaque).
  // No-op when no variables are declared (tutorialVariables is undefined).
  if (tutorialVariables && tutorialVariables.length > 0) {
    processedBody = wrapTokens(processedBody, tutorialVariables)
  }

  // [task3] Wrap placeholder tokens (`<YOUR_X>`, `<MY_X>`, `<UPPER_CASE>`) when
  // the author has opted in via `placeholders:` frontmatter. Runs AFTER wrapTokens
  // so author-declared `{{var:X}}` tokens are already sentinel-wrapped and won't
  // be touched again. Detected/declared tokens are converted to synthetic
  // TutorialVariable entries and merged into tutorialVariables so the Hugo island
  // knows about them (same "Your values" panel mechanism).
  if (frontmatter.placeholders) {
    const placeholderDefs = validatePlaceholders(frontmatter.placeholders, processedBody)
    if (placeholderDefs.length > 0) {
      processedBody = wrapPlaceholders(processedBody, placeholderDefs)
      // Merge synthetic vars so the Hugo island knows about them
      const synthVars: TutorialVariable[] = placeholderDefs.map((p: PlaceholderDef) => ({
        name: p.token.replace(/^<|>$/g, '').replace(/-/g, '_'),
        label: p.label,
        type: 'string' as const,
        placeholder: p.token,
        display: true,
      }))
      tutorialVariables = [...(tutorialVariables ?? []), ...synthVars]
    }
  }

  // [task5] Detect :::walkthrough container directives BEFORE expandDirectives
  // transforms the source. The flag drives conditional JS loading in single.html.
  const hasWalkthrough = /^:{3}\s*walkthrough\s*$/m.test(processedBody)

  // Expand CommonMark-style directives (:name[label]{attrs}) to Hugo shortcodes.
  // Runs AFTER wrapTokens so {{var:X}} tokens in directive labels have already
  // been wrapped into tut-var spans/sentinels, and BEFORE convertOptionBlocks
  // so directives inside [OPTION BEGIN …] panels are expanded before content
  // is relocated into tab shortcodes. Empty registry → identity transform.
  const directiveCtx = {
    slug: opts.slug,
    variables: tutorialVariables,
    channel,
    repo: opts.repo,
    branch: opts.branch,
    snippetMap: opts.snippetMap,
    catalogBySlug: opts.catalogBySlug,
    missionsBySlug: opts.missionsBySlug,
    groupsBySlug: opts.groupsBySlug,
    helpTitleCache: opts.helpTitleCache,
  }
  processedBody = expandDirectives(processedBody, directiveCtx)

  const hasCompare = processedBody.includes('{{< tut-compare')
  const hasCast = processedBody.includes('{{< tut-cast')
  const hasSortable = /^\{[^}]*(\.sortable|\.filterable|\.sticky)[^}]*\}/m.test(processedBody)

  // [#1637] Prerequisites bypassed the body's image-URL rewriter and, because
  // its content is markdownified as-is, markdown images/links inside a raw
  // <table> (a common QR-code pattern) rendered as literal text. Run the same
  // rewrite + an HTML-block-aware transform so those images and adjacent links
  // render. Single feed point — both emit paths consume compose's output.
  // Bare-slug tutorial links (`[x](some-slug)`, #2752) are rewritten for the body
  // above; prerequisites and youWillLearn are separate sections that bypassed
  // that pass, leaving their tutorial links dead (collapsed to `#`).
  // Prerequisites and youWillLearn live in frontmatter and are rendered via
  // Hugo's `markdownify` (which does NOT evaluate shortcodes), so directives
  // in those sections expand to sanitizer-safe HTML rather than {{< tut-* >}}.
  const resolvedPrerequisites = resolveTutorialSlugLinks(
    prepPrerequisitesMarkup(
      expandDirectives(prerequisites, { ...directiveCtx, outputFormat: 'html' }),
      {
        repo: opts.repo, branch: opts.branch, slug: opts.slug,
        rewriteImages: opts.rewriteImages,
      }
    )
  )

  // [#1637-followup] youWillLearn had the SAME defect prerequisites did: its
  // bullets are markdownified as-is by the Hugo `you-will-learn` partial, but
  // they bypassed the body's image-URL rewriter. When an author folds inline
  // images into that section (against the bullet-list contract), a relative
  // `![alt](img.png)` survived as a bare src and 404'd on the served page
  // (the render-image hook only routes `raw.githubusercontent.com` URLs through
  // /img-cdn/). Resolve each bullet's image URLs so those images serve, exactly
  // as the body and prerequisites do.
  const resolvedYouWillLearn = youWillLearn.map(item =>
    resolveTutorialSlugLinks(
      resolveImageURLs(
        expandDirectives(item, { ...directiveCtx, outputFormat: 'html' }),
        {
          repo: opts.repo, branch: opts.branch, slug: opts.slug,
          rewriteImages: opts.rewriteImages,
        }
      )
    )
  )

  const hasOsOptionsFlag = { value: false }
  const osListSet = new Set<OS>()
  const resolvedStepSlugs = new Set<string>()
  const syncKeysUsedSet = new Set<string>()
  processedBody = convertOptionBlocks(processedBody, opts.target, {
    osOverrides: frontmatter.osOverrides,
    hasOsOptionsOut: hasOsOptionsFlag,
    osListOut: osListSet,
    resolvedStepSlugsOut: resolvedStepSlugs,
    syncTabs: frontmatter.syncTabs,
    syncOverrides: frontmatter.syncOverrides,
    syncGroups: frontmatter.syncGroups,
    syncKeysUsedOut: syncKeysUsedSet,
  })

  // Warn on osOverrides keys that never matched any step heading on the page.
  if (frontmatter.osOverrides && opts.target === 'hugo') {
    const unmatched = Object.keys(frontmatter.osOverrides).filter((k) => !resolvedStepSlugs.has(k))
    if (unmatched.length) {
      console.warn(
        `[compose] osOverrides on tutorial "${opts.slug}" has unmatched step slug(s): ${unmatched.join(', ')}`
      )
    }
  }

  processedBody = processedBody.replace(/^<{4,7} .+\n[\s\S]*?^={4,7}\n([\s\S]*?)^>{4,7} .+\n?/gm, '$1')

  // [#172 PR 3] On the v2 path, run the branches pre-pass BEFORE parseV2Steps.
  // Strips [BRANCH_BEGIN]…[BRANCH_END] blocks from the body and extracts
  // structured BranchGroup metadata to attach to parent step entries.
  let v2Body = processedBody
  let branchGroups: BranchGroup[] = []
  if (isV2) {
    try {
      const r = extractBranchGroups(processedBody, opts.slug)
      v2Body = r.rewrittenBody
      branchGroups = r.branchGroups
    } catch (err) {
      if (err instanceof BranchParseError) {
        // Re-throw with file/slug context so fetch-tutorials.ts surfaces it
        // alongside its existing parse errors. The caller (compose.ts's caller)
        // owns the failure UX — we just preserve the BranchParseError shape.
        throw err
      }
      throw err
    }
  }
  const stepAttrWarnings: string[] = []
  const steps = isV2 ? parseV2Steps(v2Body, stepAttrWarnings) : parseV1Steps(processedBody)
  for (const w of stepAttrWarnings) console.warn(`[compose] ${opts.slug}: ${w}`)

  // [tutorial-step-pacing] Derive the tutorial's total time when frontmatter
  // `time:` is absent, from the sum of step `timeSeconds` (rounded to whole
  // minutes, minimum 1 when any step time exists). Lint-warn (not a hard
  // failure) when a declared frontmatter `time:` differs from the step-time
  // sum by more than 25% (spec "Step time display").
  const stepTimeSecondsSum = steps.reduce((sum, s) => sum + (s.timeSeconds ?? 0), 0)
  if (stepTimeSecondsSum > 0) {
    const derivedMinutes = Math.max(1, Math.round(stepTimeSecondsSum / 60))
    if (typeof frontmatter.time === 'number' && frontmatter.time > 0) {
      const diffRatio = Math.abs(frontmatter.time - derivedMinutes) / frontmatter.time
      if (diffRatio > 0.25) {
        console.warn(
          `[compose] ${opts.slug}: step-attr/time-mismatch — frontmatter time (${frontmatter.time}m) ` +
          `differs from the sum of step times (${derivedMinutes}m) by more than 25%`
        )
      }
    } else {
      frontmatter.time = derivedMinutes
    }
  }
  // "Optional steps" requirement: a tutorial in which EVERY step is optional
  // fails lint (treated as a hard build error — there is nothing left to
  // require for completion, which is almost certainly an authoring mistake).
  if (steps.length > 0 && steps.every(s => s.optional)) {
    throw new Error(
      `[compose] ${opts.slug}: every step is marked {optional} — at least one step must be required`
    )
  }

  const intro = extractIntro(isV2 ? v2Body : processedBody, isV2)

  // Merge branchGroups onto parent step entries by parentStepNumber.
  for (const g of branchGroups) {
    const parent = steps.find(s => s.number === g.parentStepNumber)
    if (!parent) {
      // Shouldn't happen if the parser counted correctly; defensive log only.
      console.warn(`[branch-parse] ${opts.slug}: branch group ${g.id} references missing parent step ${g.parentStepNumber}`)
      continue
    }
    parent.branchGroup = g.groupKey
    parent.branchPointId = g.id
    parent.branches = g.branches
  }

  // [#655] Preview-mode rules.vr merge. Only runs when rulesVr is supplied
  // (preview path). Fetch-tutorials.ts has its own merge that also writes
  // sidecar JSON files; this stays a separate code path.
  if (opts.rulesVr && opts.rulesVr.trim()) {
    const enriched = parseRulesVrEnriched(opts.rulesVr)
    for (const [validateNum, questions] of enriched.map) {
      if (!questions.length) continue
      const target = steps.find(s => s.number === validateNum)
      if (target) {
        target.validation = [...(target.validation ?? []), ...questions]
        if (questions.some(q => q.aiGrading)) target.aiInvolved = true
      }
    }
    // AUTOAUTHOR_ALL marks every step AI-involved (we never expand the
    // questions themselves in preview — the directive itself is shown via
    // the AI notice).
    if (enriched.allDirective) {
      for (const step of steps) step.aiInvolved = true
    }
    const codeCheckMap = parseCodeCheckBlocks(opts.rulesVr)
    if (codeCheckMap.size) {
      attachCodeCheckSpecs(steps, codeCheckMap)
      for (const step of steps) {
        if (step.codeCheck) step.aiInvolved = true
      }
    }
    const assertMap = parseAssertBlocks(opts.rulesVr)
    if (assertMap.size) attachAssertSpecs(steps, assertMap)

    // [#2441] Preview-mode Challenge Widget opt-in merge.
    // Marks targeted steps as AI-involved and attaches a preview placeholder
    // spec so /preview/render (srv-sage & srv-qa) mounts ChallengeRenderer.vue
    // with isPreview=true on the opted-in step(s).
    const challengeTargets = resolveChallengeTargetSteps(steps, {
      challengeSteps: enriched.challengeSteps,
      challengeDirective: enriched.challengeDirective,
      handAuthoredSteps: enriched.handAuthoredSteps,
    })
    for (const [stepNum, types] of challengeTargets) {
      const target = steps.find(s => s.number === stepNum)
      if (!target) continue
      target.aiInvolved = true
      if (!target.challenge) {
        const modeDesc = types === 'mcq-only'
          ? 'MCQ only'
          : types === 'text-only'
            ? 'AI-graded free-text only'
            : 'MCQ + AI-graded free-text'
        target.challenge = {
          nodes: [
            {
              id: `challenge-preview-${stepNum}-1`,
              type: 'heading',
              text: `Step ${stepNum} Practice Challenge (AI-Generated at Build Time)`,
            },
            {
              id: `challenge-preview-${stepNum}-2`,
              type: 'prose',
              text: `Opted in via rules.vr (${modeDesc}). Full interactive challenge nodes are synthesized by AI Core at publish time or can be previewed in SAGE Challenge Studio.`,
            },
          ],
        }
      }
    }
  }

  // [tutorial-callout-enhancements] Collect troubleshoot alert entries per step.
  for (const step of steps) {
    const entries = collectTroubleshootEntries(step.content, step.number)
    if (entries.length > 0) step.troubleshootEntries = entries
  }

  return {
    title,
    description,
    youWillLearn: resolvedYouWillLearn,
    prerequisites: resolvedPrerequisites,
    level,
    frontmatter,
    steps,
    body: processedBody,
    hasOsOptions: hasOsOptionsFlag.value,
    // Emit in canonical order so the picker buttons are always Windows, macOS,
    // Linux, BAS — never author-label order.
    osList: OS_VALUES.filter((os) => osListSet.has(os)),
    ...(hasCompare ? { hasCompare: true } : {}),
    ...(hasCast ? { hasCast: true } : {}),
    ...(hasSortable ? { hasSortable: true } : {}),
    intro,
    ...(tutorialVariables ? { variables: tutorialVariables } : {}),
    syncKeysUsed: syncKeysUsedSet,
    ...(frontmatter.syncGroups && Object.keys(frontmatter.syncGroups).length > 0
      ? { syncGroups: frontmatter.syncGroups }
      : {}),
    ...(hasWalkthrough ? { hasWalkthrough: true } : {}),
    ...(frontmatter.testedWith && Object.keys(frontmatter.testedWith).length > 0
      ? { testedWith: frontmatter.testedWith }
      : {}),
    ...(frontmatter.requires && frontmatter.requires.length > 0
      ? { requires: frontmatter.requires }
      : {}),
    ...(frontmatter.communityThreadUrl
      ? { communityThreadUrl: frontmatter.communityThreadUrl }
      : {}),
  }
}
