// scripts/lib/expand-ai-authored.ts
//
// Post-parse expansion: walks parser-emitted placeholders + the
// tutorial-wide [AUTOAUTHOR_ALL] directive, calls the LLM via the
// injected callModel (or hits cache), swaps real questions in.
//
// Pure module — no I/O beyond the cache and the injected callModel.
//
// Spec: docs/superpowers/specs/2026-06-05-208-ai-authored-quizzes-design.md

import { generateQuiz } from '../../srv/lib/ai-quiz-generator.js'
import { hashKey, type AiQuizCache, type AiQuizCacheEntry } from './ai-quiz-cache.js'
import { youtubeId } from './youtube-id.js'
import type { ValidationQuestion } from '../parsers/types.js'
import { QUESTION_TYPE_TEXT } from '../parsers/types.js'
import { renderDirectivesAsText } from '../parsers/directives.js'

// [#2345] Transcript fetcher signature. Injected so the build path can supply
// an in-process impl and unit tests can mock it. Mirrors the return shape of
// srv/lib/youtube-official-transcript.js's fetchTranscript (#2800).
export type TranscriptFetcher = (videoId: string) => Promise<{
  source: 'uploaded' | 'auto' | 'description' | 'none'
  segments: Array<{ start: number; text: string }>
}>

// [#2345] Cap for the transcript excerpt persisted as grader context. Matches
// STEP_BODY_CAP in ai-quiz-generator.js so the excerpt stays bounded.
const VIDEO_CONTEXT_CAP = 4000

export interface ExpandStats {
  calls: number    // cache miss → LLM call
  hits: number     // cache hit
  errors: number   // generator returned errorReason; placeholder dropped
  skips?: number   // [#311] step skipped: body below MIN_SUBSTANTIVE_WORDS
}

export interface AllDirective {
  types: 'mcq-and-text' | 'mcq-only' | 'text-only'
  present: true
  // [#2345] When set, the tutorial-wide directive is the video variant:
  // generate ONE quiz from this video's transcript (attached to the first step).
  videoUrl?: string
}

interface PlaceholderQuestion extends ValidationQuestion {
  __autoauthor?: true
  __directiveTypes?: 'mcq-and-text' | 'mcq-only' | 'text-only'
  // [#2345] present on video-sourced placeholders emitted by rules.ts.
  __videoUrl?: string
}

const DEFAULT_HARD_CAP = parseInt(process.env.AI_AUTHOR_BUILD_CAP ?? '200', 10)

/**
 * [#311] Minimum substantive word count for a step body to be eligible for
 * AI-quiz generation. Steps below this threshold are skipped with a warning.
 *
 * Rationale: when a step body is effectively empty (e.g. an unfilled
 * `### Test yourself` placeholder, or a step that's just a link to another
 * tutorial), the LLM has nothing to ground against and produces plausible-but-
 * off-topic questions — the canonical failure mode caught in the #275 pilot
 * (abap-create-project step 5 generated SAP BTP cockpit questions for a
 * tutorial about installing Eclipse-based ABAP Development Tools).
 *
 * The fix is at the data layer, not the prompt. No amount of "don't
 * hallucinate" nudging helps when there's no content to anchor the
 * generation to.
 */
const MIN_SUBSTANTIVE_WORDS = 50

/**
 * [#311] Strip non-prose noise from a step body and count words.
 *
 * Excluded from the count:
 *   - Fenced code blocks (\`\`\`...\`\`\`) — code mass != tutorial intent for
 *     a question generator.
 *   - Author directives ([VALIDATE_N], [AUTOAUTHOR_N], [CODECHECK_N], etc.)
 *     — these are sentinels, not content.
 *   - Lines that are nothing but a single markdown link or list-item link
 *     (e.g. "- [Tutorial: Foo](foo)") — common pattern in placeholder
 *     "Test yourself" sections.
 *
 * Exported for unit-test reuse.
 */
export function countSubstantiveWords(stepBody: string): number {
  if (!stepBody) return 0
  const stripped = stepBody
    .replace(/```[\s\S]*?```/g, '')                       // fenced code blocks
    .replace(/\[[A-Z_]+(?:_\d+)?\]/g, '')                  // author directives
    .replace(/^\s*[-*]\s*\[[^\]]+\]\([^)]+\)\s*$/gm, '')   // bullet-of-link lines
    .trim()
  return stripped.split(/\s+/).filter(Boolean).length
}

/**
 * [#311] True when a step has enough substantive content for the LLM to
 * ground its question generation against. See countSubstantiveWords for the
 * extraction rules and MIN_SUBSTANTIVE_WORDS for the threshold.
 */
export function isStepSubstantive(stepBody: string): boolean {
  return countSubstantiveWords(stepBody) >= MIN_SUBSTANTIVE_WORDS
}

/**
 * Walk the parsedMap for sentinel placeholders + apply the all-directive.
 * For each step that needs expansion, consult cache; on miss, call generator.
 *
 * Mutates parsedMap in place: placeholders are replaced with real questions,
 * or with `[]` if the cap is hit / generator errored.
 *
 * @param parsedMap   — Map<stepNumber, ValidationQuestion[]> from parseRulesVrEnriched()
 * @param stepBodies  — Map<stepNumber, string> markdown body per step
 * @param deps
 *   - cache         — loaded AiQuizCache (mutated; persist after this call)
 *   - callModel     — passes through to generateQuiz
 *   - onCallStats   — tracks calls/hits/errors across the build (caller persists)
 *   - hardCap       — defaults to AI_AUTHOR_BUILD_CAP env var or 200
 *   - allDirective  — optional tutorial-wide directive from parseRulesVrEnriched
 *   - minSubstantiveWords — test-only: override MIN_SUBSTANTIVE_WORDS guard threshold
 *   - hashKeyOverride — test-only: override hashKey() for deterministic cache lookups
 */
export async function expandAiAuthoredQuestions(
  parsedMap: Map<number, ValidationQuestion[]>,
  stepBodies: Map<number, string>,
  deps: {
    cache: AiQuizCache
    callModel: Parameters<typeof generateQuiz>[0]['deps']['callModel']
    onCallStats: ExpandStats
    hardCap?: number
    allDirective?: AllDirective
    // [#208 precedence-fix] Set of step numbers that have ANY hand-authored
    // [VALIDATE_N] block, including those whose parseBlock returned [] (e.g.
    // regex-substring without ###Question). Phase 3 must NOT fire AI on top
    // of these regardless of whether parsedMap has an entry.
    handAuthoredSteps?: Set<number>
    // [#311] Override the minimum-substantive-words guard threshold. Defaults
    // to MIN_SUBSTANTIVE_WORDS (50). Set to 0 in unit tests that don't
    // care about the empty-step guard.
    minSubstantiveWords?: number
    hashKeyOverride?: (input: any) => string
    // [#2345] Injected transcript fetcher. Required for [AUTOAUTHOR_VIDEO_*]
    // directives; when absent, video placeholders are dropped with a warning
    // (a non-video build simply never provides it).
    fetchTranscript?: TranscriptFetcher
  },
): Promise<void> {
  const hardCap = deps.hardCap ?? DEFAULT_HARD_CAP
  const minWords = deps.minSubstantiveWords ?? MIN_SUBSTANTIVE_WORDS
  const hk = deps.hashKeyOverride ?? hashKey

  // 1. Apply allDirective: materialize placeholders for steps that don't
  //    already have content in parsedMap. (Per-step directives have already
  //    been materialized by the parser.)
  if (deps.allDirective?.present) {
    if (deps.allDirective.videoUrl) {
      // [#2345] Tutorial-wide VIDEO directive: generate ONE quiz from the
      // single video, attached to the first step that has no hand-authored
      // content. (Non-video [AUTOAUTHOR_ALL] fans out per-step below.)
      const firstStep = [...stepBodies.keys()].sort((a, b) => a - b)
        .find(n => !deps.handAuthoredSteps?.has(n) && (parsedMap.get(n) ?? []).length === 0)
      if (firstStep != null) {
        parsedMap.set(firstStep, [{
          id: `autoauthor-${firstStep}`,
          question: '__autoauthor_placeholder__',
          type: QUESTION_TYPE_TEXT,
          __autoauthor: true,
          __directiveTypes: deps.allDirective.types,
          __videoUrl: deps.allDirective.videoUrl,
        } as PlaceholderQuestion])
      }
    } else {
      for (const [stepNum] of stepBodies) {
        // [#208 precedence-fix] hand-authored wins over [AUTOAUTHOR_ALL],
        // even when parseBlock didn't emit a ValidationQuestion (e.g.
        // regex-substring blocks without ###Question).
        if (deps.handAuthoredSteps?.has(stepNum)) continue
        if ((parsedMap.get(stepNum) ?? []).length > 0) continue
        parsedMap.set(stepNum, [{
          id: `autoauthor-${stepNum}`,
          question: '__autoauthor_placeholder__',
          type: QUESTION_TYPE_TEXT,
          __autoauthor: true,
          __directiveTypes: deps.allDirective.types,
        } as PlaceholderQuestion])
      }
    }
  }

  // 2. Walk all placeholders.
  for (const [stepNum, questions] of parsedMap) {
    const placeholder = questions.find(q => (q as PlaceholderQuestion).__autoauthor === true) as PlaceholderQuestion | undefined
    if (!placeholder) continue

    // Cap check: at-or-over the cap → drop placeholder, log warning.
    if (deps.onCallStats.calls >= hardCap) {
      console.warn(`[ai-author] hit hard cap ${hardCap}; skipping step ${stepNum}`)
      parsedMap.set(stepNum, [])
      continue
    }

    // [#2345] Resolve the effective generation body + provenance. For a normal
    // placeholder the body is the tutorial step markdown. For a video
    // placeholder we fetch the transcript and generate from THAT instead; the
    // step markdown is irrelevant to a video quiz.
    const source: 'step' | 'video' = placeholder.__videoUrl ? 'video' : 'step'
    // Strip directive syntax (:::details, :kbd[, etc.) so word-count and the LLM
    // see plain prose. Video path overwrites stepBody below; no-op there.
    let stepBody = renderDirectivesAsText(stepBodies.get(stepNum) ?? '')
    let videoContext: string | undefined
    let videoId: string | undefined
    // [#2800] Per-step questionSource discriminator; set inside the video branch.
    let questionSource: 'captions' | 'description' | undefined
    if (source === 'video') {
      videoId = youtubeId(placeholder.__videoUrl!) ?? undefined
      if (!videoId) {
        console.warn(`[ai-author][EMPTY-QUIZ] step ${stepNum}: invalid YouTube URL "${placeholder.__videoUrl}" — dropping video quiz`)
        parsedMap.set(stepNum, [])
        continue
      }
      if (!deps.fetchTranscript) {
        console.warn(`[ai-author][EMPTY-QUIZ] step ${stepNum}: no transcript fetcher available — dropping video quiz`)
        parsedMap.set(stepNum, [])
        continue
      }
      let transcript
      try {
        transcript = await deps.fetchTranscript(videoId)
      } catch (err: any) {
        console.warn(`[ai-author][EMPTY-QUIZ] step ${stepNum}: transcript fetch failed for ${videoId}: ${err?.message ?? err} — dropping video quiz`)
        parsedMap.set(stepNum, [])
        continue
      }
      // [#2800] Only 'none' (no transcript at all) drops. 'description', 'uploaded',
      // and 'auto' all flow through to generation. Emit a LOUD greppable marker for
      // the none case so operators can grep the build log for skipped video quizzes.
      if (!transcript || transcript.source === 'none' || !transcript.segments?.length) {
        console.warn(`[ai-author][EMPTY-QUIZ] step ${stepNum}: no transcript for ${videoId} — dropping video quiz`)
        deps.onCallStats.skips = (deps.onCallStats.skips ?? 0) + 1
        parsedMap.set(stepNum, [])
        delete deps.cache.entries[String(stepNum)]
        continue
      }
      // [#2800] Derive the per-step questionSource discriminator from the transcript
      // source. 'captions' for uploaded/auto (actual caption tracks); 'description'
      // for the description fallback tier. This is stamped onto emitted questions
      // below so fetch-tutorials.ts can propagate it to the step frontmatter.
      questionSource =
        transcript.source === 'description' ? 'description' : 'captions'
      stepBody = transcript.segments.map(s => s.text).join(' ')
      // Excerpt persisted alongside the emitted questions so the runtime
      // grader can reference the video (bounded — see VIDEO_CONTEXT_CAP).
      videoContext = stepBody.slice(0, VIDEO_CONTEXT_CAP)
    }

    // [#311] Empty-step guard. Catch the abap-create-project step-5
    // failure mode: a step with no substantive body + an [AUTOAUTHOR_*]
    // directive made the LLM confabulate questions about completely
    // unrelated topics. Skip the LLM call entirely and clear any stale
    // cache entry so a future re-seed against substantive content
    // doesn't surface ghosts. Applies to transcript text too (#2345).
    const wordCount = countSubstantiveWords(stepBody)
    if (wordCount < minWords) {
      console.warn(
        `[ai-author] skipping empty ${source} ${stepNum} — body has ${wordCount} substantive words, threshold is ${minWords}`,
      )
      deps.onCallStats.skips = (deps.onCallStats.skips ?? 0) + 1
      parsedMap.set(stepNum, [])
      delete deps.cache.entries[String(stepNum)]
      continue
    }

    const directive = source === 'video'
      ? `[AUTOAUTHOR_VIDEO_${stepNum}${placeholder.__directiveTypes !== 'mcq-and-text' ? ':' + (placeholder.__directiveTypes === 'mcq-only' ? 'mcq' : 'text') : ''} url=${placeholder.__videoUrl}]`
      : `[AUTOAUTHOR_${stepNum}${placeholder.__directiveTypes !== 'mcq-and-text' ? ':' + (placeholder.__directiveTypes === 'mcq-only' ? 'mcq' : 'text') : ''}]`
    const types = placeholder.__directiveTypes ?? 'mcq-and-text'

    const entryKey = String(stepNum)
    const computeHash = () =>
      hk({
        stepBody,
        directive,
        types,
        promptVersion: deps.cache.promptVersion,
        modelName: deps.cache.modelName,
        // [#2345] videoId disambiguates the cache entry even if two videos
        // ever produced byte-identical transcript text under the same directive.
        videoId,
      })
    const stepHash = computeHash()

    const cached = deps.cache.entries[entryKey]
    if (cached && cached.stepHash === stepHash) {
      deps.onCallStats.hits++
      // Cache stored the cache-snapshot shape (correctAnswer absent on
      // text); restore correctAnswer on the parsedMap pass-through so
      // collectAiGradedSpecs sees what it expects.
      parsedMap.set(stepNum, cached.questions.map(materializeForPipeline))
      continue
    }

    // Cache miss — call the generator.
    deps.onCallStats.calls++
    const result = await generateQuiz({
      stepBody,
      stepNumber: stepNum,
      slug: '<unknown>',  // expand-ai-authored doesn't know the slug; loaded by caller
      types,
      source,
      deps: { callModel: deps.callModel },
    })

    if (result.errorReason || result.questions.length === 0) {
      deps.onCallStats.errors++
      console.warn(`[ai-author] ${source} ${stepNum}: ${result.errorReason ?? 'empty result'}`)
      parsedMap.set(stepNum, [])
      continue
    }

    // [#2345] Stamp the transcript excerpt onto every emitted question so the
    // pipeline (collectAiGradedSpecs -> ValidateAnswerSpecs.videoContext) and
    // the eval cache both carry it. Server-only, never shipped to the client.
    if (videoContext) {
      for (const q of result.questions) (q as any).__videoContext = videoContext
    }

    // [#2800] Stamp the per-step questionSource discriminator onto every emitted
    // question so fetch-tutorials.ts can read it and propagate it to the step
    // frontmatter object. Only set for video-sourced questions ('captions' or
    // 'description'); step-sourced questions carry no questionSource.
    if (source === 'video' && questionSource) {
      for (const q of result.questions) (q as any).questionSource = questionSource
    }

    // Two transforms — same questions, different shape per consumer:
    //
    //   forCache       — cache snapshot. Keeps __aiCorrectAnswer for the
    //                    eval harness (Task 8/9). correctAnswer absent on
    //                    text questions per the generator's anti-leak strip.
    //
    //   forParsedMap   — what fetch-tutorials.ts uses downstream. Restores
    //                    correctAnswer on text questions from
    //                    __aiCorrectAnswer so the existing collectAiGradedSpecs
    //                    (PR #234) sees what it expects. fetch-tutorials.ts
    //                    runs a final strip before emitting to public Hugo
    //                    frontmatter (the strip lives in fetch-tutorials.ts
    //                    Task 6 Step 5b, NOT here, because
    //                    collectAiGradedSpecs runs in fetch-tutorials between
    //                    expansion and frontmatter emission).
    const forCache = result.questions.map(stripParserSentinels)
    const forParsedMap = result.questions.map(materializeForPipeline)

    // Adopt the response's modelName before snapshotting the entry's
    // stepHash. Otherwise the first-pass hash uses cache.modelName='' and
    // the second-pass hash uses cache.modelName=<result.modelName>,
    // causing a guaranteed cache miss on the second pass for the very
    // first step expanded in the first pass.
    if (!deps.cache.modelName && result.modelName) {
      deps.cache.modelName = result.modelName
    }
    const finalStepHash = computeHash()

    const newEntry: AiQuizCacheEntry = {
      stepHash: finalStepHash,
      directive,
      types,
      generatedAt: new Date().toISOString(),
      questions: forCache,
    }
    deps.cache.entries[entryKey] = newEntry
    parsedMap.set(stepNum, forParsedMap)
  }
}

/**
 * For AI-authored text questions in the validation map, populate the
 * sibling maps that collectAiGradedSpecs uses to emit the
 * validate-answer-spec sidecar. Hand-authored questions are populated
 * by parseBlock; AI-authored questions arrive after parseRulesVrEnriched
 * returns and need this catch-up step.
 *
 * #208 final-review fix: without this, AI-authored text questions are
 * silently dropped from aiGradedSpecs and /api/validate-answer returns
 * spec_missing at runtime.
 */
export function populateAiAuthoredSiblingMaps(
  validationMap: Map<number, ValidationQuestion[]>,
  ruleTypeByStepAndId: Map<string, string>,
  correctAnswerByStepAndId: Map<string, string>,
): void {
  for (const [stepNumber, questions] of validationMap) {
    for (const q of questions) {
      if (q.aiAuthored && q.type === QUESTION_TYPE_TEXT) {
        const correctAnswer = q.correctAnswer
        if (typeof correctAnswer !== 'string' || correctAnswer.length === 0) continue
        const key = `${stepNumber}:${q.id}`
        correctAnswerByStepAndId.set(key, correctAnswer)
        ruleTypeByStepAndId.set(key, 'ai-authored')
      } else if (q.aiAuthored && q.type === 'multiple-choice') {
        const correctAnswer = q.correctAnswer
        if (typeof correctAnswer !== 'string' || correctAnswer.length === 0) continue
        const key = `${stepNumber}:${q.id}`
        correctAnswerByStepAndId.set(key, correctAnswer)
        ruleTypeByStepAndId.set(key, 'single-choice')
      }
    }
  }
}

/**
 * Cache-snapshot transform. Strips parser sentinels (__autoauthor,
 * __directiveTypes) but KEEPS __aiCorrectAnswer for the eval harness.
 *
 * For text questions: correctAnswer is absent (generator stripped it),
 * __aiCorrectAnswer carries the reference answer.
 */
function stripParserSentinels(q: ValidationQuestion): ValidationQuestion {
  const clean: any = { ...q }
  delete clean.__autoauthor
  delete clean.__directiveTypes
  return clean
}

/**
 * Pipeline-pass-through transform. Strips parser sentinels AND
 * restores correctAnswer on text questions from __aiCorrectAnswer
 * so the downstream collectAiGradedSpecs (PR #234) sees what it
 * expects. fetch-tutorials.ts will strip correctAnswer again from
 * the public emission for AI-graded text questions — that strip
 * happens AFTER collectAiGradedSpecs runs.
 */
function materializeForPipeline(q: ValidationQuestion): ValidationQuestion {
  const clean: any = { ...q }
  delete clean.__autoauthor
  delete clean.__directiveTypes
  if (q.type === QUESTION_TYPE_TEXT && q.__aiCorrectAnswer != null) {
    clean.correctAnswer = q.__aiCorrectAnswer
    delete clean.__aiCorrectAnswer
  }
  return clean
}
