import type { ValidationQuestion } from './types.js'
import { QUESTION_TYPE_TEXT, QUESTION_TYPE_MCQ } from './types.js'

const VALIDATE_MARKER = /^\[VALIDATE_(\d+)\]\s*$/

// [#208] Per-step `[AUTOAUTHOR_N]` / `[AUTOAUTHOR_N:mcq]` / `[AUTOAUTHOR_N:text]`
// directive — instructs Phase 3 (`expandAiAuthoredQuestions`) to synthesize a
// validation question for step N. The optional suffix selects question type
// (default: `mcq-and-text`).
const AUTOAUTHOR_PER_STEP_MARKER = /^\[AUTOAUTHOR_(\d+)(?::(mcq|text))?\]\s*$/
// [#208] Tutorial-wide `[AUTOAUTHOR_ALL]` / `[AUTOAUTHOR_ALL:mcq|text]` directive.
// The parser doesn't know the step list, so it just records the directive on
// the result and lets Phase 3 expand against the actual step count.
const AUTOAUTHOR_ALL_MARKER = /^\[AUTOAUTHOR_ALL(?::(mcq|text))?\]\s*$/

// [#3090] Tutorial-wide [GRADING_CONTEXT] block — captures Domain, GradingCriteria,
// and CommonMistakes sub-sections and assembles them into a single string for the
// AI grader. Top-level sibling marker (like AUTOAUTHOR_ALL); flushes any in-progress
// VALIDATE block before capturing its content.
const GRADING_CONTEXT_MARKER = /^\[GRADING_CONTEXT\]\s*$/

// [#2345] Video-transcript variants. Same shape as the markers above plus a
// mandatory `url=<youtube-url>`. Phase 3 resolves the URL to a transcript and
// feeds it to generateQuiz(source:'video') instead of step markdown.
//   [AUTOAUTHOR_VIDEO_N url=...] / [AUTOAUTHOR_VIDEO_N:mcq|text url=...]
//   [AUTOAUTHOR_VIDEO_ALL url=...] / [AUTOAUTHOR_VIDEO_ALL:mcq|text url=...]
const AUTOAUTHOR_VIDEO_PER_STEP_MARKER = /^\[AUTOAUTHOR_VIDEO_(\d+)(?::(mcq|text))?\s+url=(\S+)\]\s*$/
const AUTOAUTHOR_VIDEO_ALL_MARKER = /^\[AUTOAUTHOR_VIDEO_ALL(?::(mcq|text))?\s+url=(\S+)\]\s*$/

// [#2441] Opt-in directives for the json-render Challenge Widget:
//   [CHALLENGE_N] / [CHALLENGE_N:mcq|text] (or [AUTOAUTHOR_CHALLENGE_N...])
//   [CHALLENGE_CAPSTONE] / [CHALLENGE_CAPSTONE:mcq|text]
//   [CHALLENGE_ALL] / [CHALLENGE_ALL:mcq|text]
const CHALLENGE_PER_STEP_MARKER = /^\[(?:AUTOAUTHOR_)?CHALLENGE_(\d+)(?::(mcq|text))?\]\s*$/
const CHALLENGE_GLOBAL_MARKER = /^\[(?:AUTOAUTHOR_)?CHALLENGE_(ALL|CAPSTONE)(?::(mcq|text))?\]\s*$/

export type AutoAuthorTypes = 'mcq-and-text' | 'mcq-only' | 'text-only'
export interface ChallengeGlobalDirective {
  scope: 'all' | 'capstone'
  types: AutoAuthorTypes
}
function suffixToTypes(suffix: 'mcq' | 'text' | undefined): AutoAuthorTypes {
  if (suffix === 'mcq') return 'mcq-only'
  if (suffix === 'text') return 'text-only'
  return 'mcq-and-text'
}

// Rule types whose semantics are "match a regex/prefix pattern" — these are
// auto-routed to AI grading (issue #209). Historically the loader treated
// them as plain string equality, so authors who chose them never got the
// pattern semantics they wanted. AI grading gives them the spirit-of-the-
// answer evaluation that matches their original intent.
const REGEX_RULE_TYPES = new Set(['regex', 'regex-begins-with'])

// [#1729] Sentinel indicating the reference answer is stored in HANA
// (TutorialValidationRules / ValidateAnswerSpecs) rather than in the public
// rules.vr file. When present (or when an MCQ block in a public rules.vr has
// all `[ ]` options unchecked), the parser still emits the question and
// marks its correctAnswer as `@stored-in-ims` so the publish pipeline
// preserves the existing HANA answer instead of overwriting it.
export const STORED_IN_IMS_SENTINEL = '@stored-in-ims'

const STAGE_REV_LINE_RE = /^#\s*@ims-stage:\s*([a-f0-9]{8,64})\s*$/im

/**
 * [#3483] Extract the `# @ims-stage: <rev>` stage revision token from `rules.vr`,
 * or `undefined` when absent.
 */
export function extractRulesVrStageRev(content: string): string | undefined {
  if (typeof content !== 'string' || !content) return undefined
  const m = content.match(STAGE_REV_LINE_RE)
  return m && m[1] ? m[1].trim().toLowerCase() : undefined
}

export function parseRulesVr(content: string): Map<number, ValidationQuestion[]> {
  return parseRulesVrEnriched(content).map
}

/**
 * Enriched variant of parseRulesVr that also returns two sibling maps —
 * keyed by `${stepNumber}:${questionId}` — capturing per-question metadata
 * that is INTENTIONALLY excluded from the public ValidationQuestion shape
 * for AI-graded questions (anti-leak, issue #209):
 *
 *   - ruleTypeByStepAndId: original ###Rule string (lowercased), e.g. "regex"
 *   - correctAnswerByStepAndId: the reference answer (matchContent for text,
 *     selected option for multiple-choice). For AI-graded questions this is
 *     the only place the answer survives — the public q.correctAnswer field
 *     is omitted.
 *
 * Both sibling maps are populated for EVERY emitted question (AI-graded or
 * not), so they remain a complete index of build-time metadata for any
 * downstream consumer. Filtering to AI-graded specs happens inside
 * collectAiGradedSpecs.
 */
export function parseRulesVrEnriched(content: string): {
  map: Map<number, ValidationQuestion[]>
  ruleTypeByStepAndId: Map<string, string>
  correctAnswerByStepAndId: Map<string, string>
  // [#208] tutorial-wide [AUTOAUTHOR_ALL] / [AUTOAUTHOR_ALL:mcq|text] directive,
  // captured for the post-parse expansion step (it doesn't know the step list
  // until fetch-tutorials.ts iterates `steps`).
  // [#2345] `videoUrl` is set when the directive is the [AUTOAUTHOR_VIDEO_ALL]
  // variant — Phase 3 generates a single video-sourced quiz from that URL.
  allDirective?: { types: 'mcq-and-text' | 'mcq-only' | 'text-only'; present: true; videoUrl?: string }
  // [#208 precedence-fix] Set of step numbers that have ANY hand-authored
  // [VALIDATE_N] block, regardless of whether parseBlock emitted a
  // ValidationQuestion (e.g. regex-substring blocks without ###Question
  // intentionally return []). Phase 3 (`expandAiAuthoredQuestions`) and the
  // per-step AUTOAUTHOR materialization both consult this set so AI never
  // fires on top of a hand-authored step.
  handAuthoredSteps: Set<number>
  // [#3090] Assembled grading context string from [GRADING_CONTEXT] block.
  // Fixed order: Domain → GradingCriteria → CommonMistakes, each under a
  // labeled header line. Empty sections omitted. Undefined when block absent
  // or all sub-sections empty.
  gradingContext?: string
  // [#2441] Explicit opt-in challenge widget directives from rules.vr.
  // Zero challenge widgets are generated unless challengeSteps is non-empty
  // or challengeDirective is set.
  challengeSteps: Map<number, AutoAuthorTypes>
  challengeDirective?: ChallengeGlobalDirective
  // [#3483] Stage revision token (`# @ims-stage: <rev>`) stamped when a PR or
  // SAGE stages quiz answers, binding promotion strictly to the merged commit.
  stageRev?: string
} {
  const result = new Map<number, ValidationQuestion[]>()
  const ruleTypeByStepAndId = new Map<string, string>()
  const correctAnswerByStepAndId = new Map<string, string>()
  // [#208 precedence-fix] populated on every [VALIDATE_N] marker seen.
  const handAuthoredSteps = new Set<number>()
  // [#208] per-step AUTOAUTHOR directives — materialized into placeholders
  // AFTER the main loop so hand-authored [VALIDATE_N] content always wins.
  const perStepAutoAuthor = new Map<number, AutoAuthorTypes>()
  // [#2345] per-step video directives: stepNum → { types, videoUrl }.
  const perStepVideoAutoAuthor = new Map<number, { types: AutoAuthorTypes; videoUrl: string }>()
  let allDirective: { types: AutoAuthorTypes; present: true; videoUrl?: string } | undefined
  // [#2441] per-step + tutorial-wide opt-in challenge widget directives
  const challengeSteps = new Map<number, AutoAuthorTypes>()
  let challengeDirective: ChallengeGlobalDirective | undefined
  const lines = content.split('\n')

  let currentNum: number | null = null
  let blockLines: string[] = []

  // [#3090] GRADING_CONTEXT capture state
  let capturingGradingContext = false
  let gradingContextLines: string[] = []

  // Emits the in-progress block to the result map, then resets state.
  // Idempotent — safe to call when no block is in progress (returns early on currentNum === null).
  const flush = () => {
    if (currentNum === null) return
    // [#2514] Ordinal = how many questions the step already holds. It makes each
    // question's id unique within the step (validate-N, validate-N-1, …) so the
    // client's id-keyed answer/verdict state doesn't collide when an author puts
    // multiple [VALIDATE_N] blocks in one step. parseBlock needs it up front so
    // its sibling-map keys (`${stepNum}:${q.id}`) match the emitted id.
    const ordinal = result.get(currentNum)?.length ?? 0
    const questions = parseBlock(blockLines, currentNum, ordinal, ruleTypeByStepAndId, correctAnswerByStepAndId)
    if (questions.length) {
      const existing = result.get(currentNum) ?? []
      existing.push(...questions)
      result.set(currentNum, existing)
    }
    currentNum = null
    blockLines = []
  }

  for (const line of lines) {
    // [#208] AUTOAUTHOR directive recognition. These are top-level markers
    // (sibling to [VALIDATE_N]) and must terminate any in-progress VALIDATE
    // block before being recorded — otherwise the directive line would leak
    // into the previous block's content. flush() handles the terminate.
    const allMatch = line.match(AUTOAUTHOR_ALL_MARKER)
    if (allMatch) {
      flush()
      capturingGradingContext = false
      allDirective = { types: suffixToTypes(allMatch[1] as 'mcq' | 'text' | undefined), present: true }
      continue
    }
    // [#2345] Video variants are checked before the non-video per-step marker
    // so their `url=` payload isn't misread. (The regexes are disjoint anyway
    // — the VIDEO markers require the AUTOAUTHOR_VIDEO_ prefix — but ordering
    // them first keeps the intent obvious.)
    const videoAllMatch = line.match(AUTOAUTHOR_VIDEO_ALL_MARKER)
    if (videoAllMatch) {
      flush()
      capturingGradingContext = false
      allDirective = {
        types: suffixToTypes(videoAllMatch[1] as 'mcq' | 'text' | undefined),
        present: true,
        videoUrl: videoAllMatch[2],
      }
      continue
    }
    const videoPerStepMatch = line.match(AUTOAUTHOR_VIDEO_PER_STEP_MARKER)
    if (videoPerStepMatch) {
      flush()
      capturingGradingContext = false
      const num = Number(videoPerStepMatch[1])
      const types = suffixToTypes(videoPerStepMatch[2] as 'mcq' | 'text' | undefined)
      perStepVideoAutoAuthor.set(num, { types, videoUrl: videoPerStepMatch[3] })
      continue
    }
    const perStepMatch = line.match(AUTOAUTHOR_PER_STEP_MARKER)
    if (perStepMatch) {
      flush()
      capturingGradingContext = false
      const num = Number(perStepMatch[1])
      const types = suffixToTypes(perStepMatch[2] as 'mcq' | 'text' | undefined)
      perStepAutoAuthor.set(num, types)
      continue
    }
    // [#2441] Opt-in Challenge Widget markers ([CHALLENGE_N], [CHALLENGE_CAPSTONE], [CHALLENGE_ALL])
    const challengeGlobalMatch = line.match(CHALLENGE_GLOBAL_MARKER)
    if (challengeGlobalMatch) {
      flush()
      capturingGradingContext = false
      const scope = challengeGlobalMatch[1] === 'CAPSTONE' ? 'capstone' : 'all'
      const types = suffixToTypes(challengeGlobalMatch[2] as 'mcq' | 'text' | undefined)
      challengeDirective = { scope, types }
      continue
    }
    const challengeStepMatch = line.match(CHALLENGE_PER_STEP_MARKER)
    if (challengeStepMatch) {
      flush()
      capturingGradingContext = false
      const num = Number(challengeStepMatch[1])
      const types = suffixToTypes(challengeStepMatch[2] as 'mcq' | 'text' | undefined)
      challengeSteps.set(num, types)
      continue
    }
    // [#3090] GRADING_CONTEXT marker — flush any in-progress VALIDATE block,
    // stop capturing (idempotent), then start accumulating the context block.
    if (line.match(GRADING_CONTEXT_MARKER)) {
      flush()
      capturingGradingContext = true
      gradingContextLines = []
      continue
    }
    const match = line.match(VALIDATE_MARKER)
    if (match) {
      const num = parseInt(match[1], 10)
      // [#208 precedence-fix] Record presence regardless of whether
      // parseBlock will emit a ValidationQuestion. This covers regex-substring
      // blocks (no ###Question), case-only-mismatched [X]/[x] markers, and
      // any other malformed-but-present hand-authored content.
      handAuthoredSteps.add(num)
      capturingGradingContext = false
      if (currentNum === null) {
        currentNum = num
        blockLines = []
      } else {
        // Consecutive [VALIDATE_*] markers (no intervening close marker):
        // flush the previous block, then re-enter start-of-block state for
        // this marker so its number isn't lost.
        flush()
        currentNum = num
        blockLines = []
      }
      continue
    }
    if (capturingGradingContext) {
      gradingContextLines.push(line)
    } else if (currentNum !== null) {
      blockLines.push(line)
    }
  }

  // EOF flush — captures the final block when there's no closing marker.
  flush()

  // [#3090] Assemble gradingContext from captured [GRADING_CONTEXT] lines.
  // Fixed order: Domain → GradingCriteria → CommonMistakes. Empty sections omitted.
  let gradingContext: string | undefined
  if (gradingContextLines.length > 0) {
    const raw = gradingContextLines.join('\n')
    // Reuse the section() shape from codecheck.ts: ###Name through next ### or EOF.
    const sectionRe = (name: string) => {
      const re = new RegExp(`###${name}[^\n]*\n([\\s\\S]*?)(?=\n###|$)`)
      const m = raw.match(re)
      return m ? m[1].trim() : ''
    }
    const domain = sectionRe('Domain')
    const gradingCriteria = sectionRe('GradingCriteria')
    const commonMistakes = sectionRe('CommonMistakes')
    const parts: string[] = []
    if (domain) parts.push(`Domain:\n${domain}`)
    if (gradingCriteria) parts.push(`Grading criteria:\n${gradingCriteria}`)
    if (commonMistakes) parts.push(`Common mistakes:\n${commonMistakes}`)
    if (parts.length > 0) gradingContext = parts.join('\n')
  }

  // [#208] Materialize per-step AUTOAUTHOR placeholders for steps that don't
  // already have hand-authored [VALIDATE_N] content. The sentinel fields
  // (`__autoauthor`, `__directiveTypes`) are NOT on the exported
  // ValidationQuestion type — they're an internal contract with Phase 3's
  // `expandAiAuthoredQuestions`, which swaps them for real questions.
  for (const [num, types] of perStepAutoAuthor) {
    if (handAuthoredSteps.has(num)) continue // hand-authored wins (regardless of whether parseBlock emitted a ValidationQuestion — see #208 precedence fix)
    result.set(num, [{
      id: `autoauthor-${num}`,
      question: '__autoauthor_placeholder__',
      type: QUESTION_TYPE_TEXT,
      __autoauthor: true,
      __directiveTypes: types,
    } as any]) // sentinel fields not on ValidationQuestion's exported type
  }

  // [#2345] Same materialization for per-step video directives, plus the
  // `__videoUrl` sentinel Phase 3 uses to fetch the transcript. Hand-authored
  // [VALIDATE_N] still wins.
  for (const [num, { types, videoUrl }] of perStepVideoAutoAuthor) {
    if (handAuthoredSteps.has(num)) continue
    result.set(num, [{
      id: `autoauthor-${num}`,
      question: '__autoauthor_placeholder__',
      type: QUESTION_TYPE_TEXT,
      __autoauthor: true,
      __directiveTypes: types,
      __videoUrl: videoUrl,
    } as any]) // sentinel fields not on ValidationQuestion's exported type
  }

  const stageRev = extractRulesVrStageRev(content)

  return {
    map: result,
    ruleTypeByStepAndId,
    correctAnswerByStepAndId,
    allDirective,
    handAuthoredSteps,
    gradingContext,
    challengeSteps,
    challengeDirective,
    stageRev,
  }
}

/**
 * [#2441] Resolves which tutorial steps (if any) are opted into the json-render
 * Challenge Widget based on `rules.vr` directives:
 *   - No `[CHALLENGE_*]` directives → empty Map (strict opt-in; never auto-runs globally).
 *   - `[CHALLENGE_CAPSTONE]` → selects the last substantive step of the tutorial.
 *   - `[CHALLENGE_ALL]` → selects every substantive step that does not have a
 *     hand-authored `[VALIDATE_N]` block.
 *   - `[CHALLENGE_N]` → selects step N (if substantive), overriding global mode on step N.
 */
export function resolveChallengeTargetSteps(
  steps: ReadonlyArray<{ number: number; content?: string }>,
  opts: {
    challengeSteps?: Map<number, AutoAuthorTypes>
    challengeDirective?: ChallengeGlobalDirective
    handAuthoredSteps?: Set<number>
    isSubstantive?: (body: string) => boolean
  },
): Map<number, AutoAuthorTypes> {
  const targeted = new Map<number, AutoAuthorTypes>()
  const perStep = opts.challengeSteps
  const globalDir = opts.challengeDirective
  if ((!perStep || perStep.size === 0) && !globalDir) {
    return targeted
  }
  const checkSubstantive = opts.isSubstantive ?? ((body: string) => body.trim().length > 0)
  const handAuthored = opts.handAuthoredSteps ?? new Set<number>()

  if (globalDir?.scope === 'capstone') {
    const substantiveSteps = steps.filter(s => checkSubstantive(s.content ?? ''))
    const unvalidatedSubstantive = substantiveSteps.filter(s => !handAuthored.has(s.number))
    const capstone = unvalidatedSubstantive[unvalidatedSubstantive.length - 1]
      ?? substantiveSteps[substantiveSteps.length - 1]
    if (capstone) {
      targeted.set(capstone.number, globalDir.types)
    }
  } else if (globalDir?.scope === 'all') {
    for (const s of steps) {
      if (handAuthored.has(s.number)) continue
      if (!checkSubstantive(s.content ?? '')) continue
      targeted.set(s.number, globalDir.types)
    }
  }

  if (perStep) {
    for (const [stepNum, types] of perStep) {
      const step = steps.find(s => s.number === stepNum)
      if (!step) continue
      if (!checkSubstantive(step.content ?? '')) continue
      targeted.set(stepNum, types)
    }
  }

  return targeted
}

function parseBlock(
  lines: string[],
  stepNum: number,
  ordinal: number,
  ruleTypeByStepAndId: Map<string, string>,
  correctAnswerByStepAndId: Map<string, string>
): ValidationQuestion[] {
  const raw = lines.join('\n')

  const ruleMatch = raw.match(/###Rule\s*\n([\s\S]*?)(?=\n\s*###|$)/)
  const questionMatch = raw.match(/###Question\s*\n([\s\S]*?)(?=\n\s*###|$)/)
  const matchSection = raw.match(/###Match\s*\n([\s\S]*?)(?=\n\s*###|$)/)
  // NEW: parse ###Grading directive (case-insensitive value).
  const gradingMatch = raw.match(/###Grading\s*\n([\s\S]*?)(?=\n\s*###|$)/)

  if (!questionMatch) return []

  // [#2514] First question in a step keeps the legacy `validate-N` id (so
  // single-question steps and all existing published content are byte-for-byte
  // unchanged); subsequent questions get `validate-N-<ordinal>` to stay unique.
  const questionId = ordinal === 0 ? `validate-${stepNum}` : `validate-${stepNum}-${ordinal}`

  const ruleType = (ruleMatch?.[1] ?? '').trim().toLowerCase()
  const question = questionMatch[1].trim()
  const matchContent = (matchSection?.[1] ?? '').trim()

  const gradingValue = gradingMatch?.[1]?.trim().toLowerCase()
  const explicitlyAiGraded = gradingValue === 'ai-judged'
  const autoAiGraded = REGEX_RULE_TYPES.has(ruleType)
  const aiGrading = explicitlyAiGraded || autoAiGraded

  const type = ruleType === 'single-choice' || ruleType === 'multiple-choice'
    ? QUESTION_TYPE_MCQ
    : QUESTION_TYPE_TEXT

  if (type === QUESTION_TYPE_MCQ) {
    const { options, correctAnswers, hasStoredSentinel } = parseChoiceOptions(matchContent)
    if (!options.length || (!correctAnswers.length && !hasStoredSentinel)) return []

    // [#1740] Honor the author-declared cardinality. `single-choice` → radio
    // (one correct), `multiple-choice` → checkbox (one-or-more correct). This
    // restores the legacy AEM behaviour; the pre-fix widget rendered every MCQ
    // as a radio group, so multi-answer `multiple-choice` blocks could not be
    // completed. Default to 'single' for any unrecognized rule type.
    const choiceMode: 'single' | 'multiple' = ruleType === 'multiple-choice' ? 'multiple' : 'single'
    // Single-answer reference. For single-choice we keep the first [X]; the
    // multi-answer set lives in `correctAnswers` and ships instead of this.
    // [#1729] When no `[x]` is marked and `@stored-in-ims` is present (sanitized
    // public rules.vr), record the `@stored-in-ims` sentinel in the sibling map
    // so HANA preserves the stored answer on publish.
    const hasExplicitAnswer = correctAnswers.length > 0
    const correctAnswer = correctAnswers[0]

    // [#238] AI-graded multiple-choice is a footgun: the LLM prompt is
    // structured for free-text answers and option-letter "submissions"
    // produce nonsensical verdicts. We accept the directive at parse time
    // (so authors don't get a build break) but warn loudly so the typo
    // surfaces during fetch-tutorials. The dispatch (#238 runtime guard)
    // also rejects with errorReason: 'wrong_question_type'.
    if (aiGrading) {
      // Use console.warn rather than throw — partial-fetch resiliency matters.
      console.warn(
        `[#238] step ${stepNum}: multiple-choice question marked "###Grading: ai-judged" — ` +
        `the AI grader is text-only by design. Either remove the directive or change ` +
        `the rule type to a text/regex variant. ` +
        `Letting it pass parses with aiGrading: true; runtime will reject with errorReason: 'wrong_question_type'.`
      )
    }
    // ANTI-LEAK: when aiGrading is true, OMIT the reference answer(s) from the
    // public shape. The reference answer ships server-side via
    // ValidateAnswerSpecs and never enters the public Hugo frontmatter /
    // <script id="tutorial-data">.
    // For non-AI questions the correct answer(s) stay on the in-memory object
    // for preview mode (compose.ts) and unit tests, and are stripped by
    // stripPublicValidationAnswers() in fetch-tutorials.ts before writing
    // public Hugo frontmatter (#1729).
    const q: ValidationQuestion = {
      id: questionId,
      question,
      type,
      options,
      choiceMode,
      ...(aiGrading
        ? { aiGrading: true }
        : !hasExplicitAnswer
          ? {}
          : choiceMode === 'multiple'
            ? { correctAnswers }
            : { correctAnswer }),
    }
    // Populate sibling maps for EVERY emitted question (AI-graded or not),
    // so downstream consumers have a complete index. AI-graded filtering
    // happens in collectAiGradedSpecs. For multi-select, the sibling map
    // stores the joined set (newline-delimited).
    const key = `${stepNum}:${q.id}`
    if (ruleType) ruleTypeByStepAndId.set(key, ruleType)
    correctAnswerByStepAndId.set(
      key,
      hasExplicitAnswer ? correctAnswers.join('\n') : STORED_IN_IMS_SENTINEL,
    )
    return [q]
  }

  if (!matchContent) return []
  const isStoredSentinel = matchContent === STORED_IN_IMS_SENTINEL
  const q: ValidationQuestion = {
    id: questionId,
    question,
    type,
    ...(aiGrading
      ? { aiGrading: true }
      : isStoredSentinel
        ? {}
        : { correctAnswer: matchContent }),
  }
  const key = `${stepNum}:${q.id}`
  if (ruleType) ruleTypeByStepAndId.set(key, ruleType)
  correctAnswerByStepAndId.set(key, matchContent)
  return [q]
}

function parseChoiceOptions(content: string): { options: string[]; correctAnswers: string[]; hasStoredSentinel: boolean } {
  const options: string[] = []
  // [#1740] Collect EVERY [X] marker, not just the last one. The pre-fix
  // parser overwrote a single `correctAnswer` on each match, so a
  // multiple-choice block with N correct answers silently kept only the Nth —
  // making the question unanswerable in the single-select widget.
  const correctAnswers: string[] = []
  let hasStoredSentinel = false

  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === STORED_IN_IMS_SENTINEL) {
      hasStoredSentinel = true
      continue
    }
    // Correct marker: [x] / [X] / [ x ] — tolerate whitespace inside brackets.
    const correctMatch = trimmed.match(/^\[\s*x\s*\]\s*(.+)$/i)
    if (correctMatch) {
      const opt = correctMatch[1].trim()
      options.push(opt)
      correctAnswers.push(opt)
      continue
    }
    // [#1740] Incorrect marker: [ ] AND [] (empty brackets, no space) and any
    // interior whitespace. The pre-fix regex required a literal single space
    // (`[ ]`), so distractor options written as `[]` — as in the
    // hana-clients-choose-hana-instance step-6 quiz — were silently dropped,
    // hiding the false statement the learner is meant to reject.
    const incorrectMatch = trimmed.match(/^\[\s*\]\s*(.+)$/)
    if (incorrectMatch) {
      options.push(incorrectMatch[1].trim())
    }
  }

  return { options, correctAnswers, hasStoredSentinel }
}

export { parseCodeCheckBlocks } from './codecheck.js'

export interface AllRuleRow {
  stepNumber: number
  questionId: string
  questionText: string
  ruleType: string
  questionType: 'MCQ' | 'TEXT'
  choiceMode: string | null
  options: string | null
  correctAnswer: string | null
  aiGrading: boolean
}

/**
 * Collect ALL validation rules across all steps for a tutorial — both
 * AI-graded and client-graded (MCQ single/multiple, exact-match text).
 *
 * Parallel to collectAiGradedSpecs but returns every emitted question so the
 * publish pipeline can persist a full all-rules sidecar and the admin UI can
 * surface a complete rule facet (issue WS3).
 *
 * Anti-leak contract preserved: correctAnswer is null for AI-graded rows —
 * the reference answer stays server-side in ValidateAnswerSpecs only.
 */
export function collectAllRules(
  map: Map<number, ValidationQuestion[]>,
  ruleTypeByStepAndId: Map<string, string>,
  correctAnswerByStepAndId: Map<string, string>,
): AllRuleRow[] {
  const rows: AllRuleRow[] = []
  for (const [stepNumber, questions] of map.entries()) {
    for (const q of questions) {
      const key = `${stepNumber}:${q.id}`
      const isMcq = q.type === QUESTION_TYPE_MCQ
      const ai = Boolean((q as any).aiGrading)
      rows.push({
        stepNumber,
        questionId: q.id,
        questionText: q.question,
        ruleType: ruleTypeByStepAndId.get(key) ?? '',
        questionType: isMcq ? 'MCQ' : 'TEXT',
        choiceMode: (q as any).choiceMode ?? null,
        options: isMcq && (q as any).options ? JSON.stringify((q as any).options) : null,
        correctAnswer: ai ? null : (correctAnswerByStepAndId.get(key) ?? (q as any).correctAnswer ?? null),
        aiGrading: ai,
      })
    }
  }
  return rows
}

export interface AiGradedSpec {
  stepNumber: number
  questionId: string
  questionText: string
  correctAnswer: string
  ruleType: string | undefined
  aiGrading: boolean
  // [#2345] Transcript excerpt for video-sourced quizzes; omitted otherwise.
  videoContext?: string
}

/**
 * Collect AI-graded questions across all steps for a tutorial.
 * Returns the spec entries that should be persisted server-side via
 * the publish pipeline (issue #209). Mirrors attachCodeCheckSpecs from
 * PR #205.
 */
export function collectAiGradedSpecs(
  validationByStep: Map<number, ValidationQuestion[]>,
  ruleTypeByStepAndId: Map<string, string>,
  correctAnswerByStepAndId: Map<string, string>
): AiGradedSpec[] {
  const specs: AiGradedSpec[] = []
  for (const [stepNumber, questions] of validationByStep) {
    for (const q of questions) {
      if (!q.aiGrading) continue
      const key = `${stepNumber}:${q.id}`
      const correctAnswer = correctAnswerByStepAndId.get(key)
      if (correctAnswer === undefined) {
        // Should never happen: parseBlock populates this map for every
        // question it emits, AI-graded or not. Defensive log + skip.
        continue
      }
      const spec: AiGradedSpec = {
        stepNumber,
        questionId: q.id,
        questionText: q.question,
        correctAnswer,                    // <-- from sibling map, NOT q.correctAnswer
        ruleType: ruleTypeByStepAndId.get(key),
        aiGrading: true
      }
      // [#2345] Carry the transcript excerpt stamped by expandAiAuthoredQuestions
      // onto the emitted question, so it reaches ValidateAnswerSpecs.videoContext.
      const videoContext = (q as any).__videoContext
      if (typeof videoContext === 'string' && videoContext.length > 0) {
        spec.videoContext = videoContext
      }
      specs.push(spec)
    }
  }
  return specs
}

/**
 * [#1729] Strip `correctAnswer` and `correctAnswers` from all questions in
 * a validationMap before emitting public Hugo frontmatter / `<script id="tutorial-data">`.
 * Must be called AFTER `collectAiGradedSpecs` and `collectAllRules` have
 * snapshotted the answers into their server-side sidecar payloads.
 */
export function stripPublicValidationAnswers(
  validationByStep: Map<number, ValidationQuestion[]>,
): void {
  for (const [, questions] of validationByStep) {
    for (const q of questions) {
      delete q.correctAnswer
      delete (q as any).correctAnswers
    }
  }
}
