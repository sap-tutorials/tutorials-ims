# Validation Widget

The `[VALIDATE_N]` validation widget renders quiz questions on tutorial steps.
Authors mark steps with `[VALIDATE_N]` blocks in their `rules.vr` files;
those parse into a per-step `validation` array on the Hugo frontmatter,
which the build serializes into the public `<script id="tutorial-data">`
JSON on each tutorial page. The Vue island reads from there.

## Architecture

- **Mount point:** `<div class="step-validation-mount" data-step="{N}">` in
  `hugo/layouts/shortcodes/tutorial-step.html` (line 17). Rendered for
  every step; the island's `main.ts` only mounts on steps where the
  parsed `validation` array is non-empty.
- **Bundle:** `hugo-apps/src/validation/` → `validation.js` (~2 KB gzipped,
  8 KB budget enforced by Vite plugin).
- **Loaded by:** `hugo/layouts/tutorials/u1-object-page.html` via
  `<script type="module" src="/js/validation.js" defer>` inside
  `{{ if not site.Params.previewMode }}` block. NOT the
  `qa AND previewMode` block — validation runs in QA mode so authors
  previewing their `[VALIDATE_N]` blocks see them rendered.
- **Done-button gate:** `hugo/assets/js/tutorial.ts` defines
  `initDoneButtonGate()`. It disables Done buttons for validation-gated
  steps at module init, and re-enables them via two paths:
  - **Initial-load (persisted-correct) path:** `validation.js` is a
    `defer`-loaded ES module that runs in document order, *before*
    `DOMContentLoaded`. Its `onMounted` sets `data-validated="true"`
    **synchronously** on the `.tutorial-step` element and then dispatches
    `step-validated`. Because the `step-validated` listener is only
    attached inside `DOMContentLoaded`, that event is lost. The DOM
    attribute is not lost. `initDoneButtonGate` therefore does a second
    pass after the disable loop: it iterates the validation-gated steps
    and re-enables the Done button for any step where
    `data-validated="true"` is already set. This covers returning
    learners whose correct answer was persisted in `localStorage`.
  - **Live-submit path:** the `step-validated` `CustomEvent` listener
    (attached after both passes) handles new correct submissions during
    the same page visit. The event payload is `{ stepNumber: number }`.
  The `data-validated="true"` attribute is therefore the **source of
  truth for initial load**; the event handles live submits.

## Question types

- **Multiple-choice:** rendered as `<ui5-radio-button>` per option, scoped
  by question name (`q-${stepNumber}-${qi}`). Exact-match grading.
- **Text:** rendered as `<ui5-textarea>`. Case-insensitive equality grading
  after trim.

Both types are graded **all-or-nothing per step**: ALL questions in a
step's `validation` array must be correct for the step to pass.

## Persistence

A learner who answers correctly is not re-quizzed on reload. The flag
lives in `localStorage` under key `tutorial-validation-${slug}-${stepNumber}`,
where `slug` is read from `document.documentElement.dataset.pageSlug`
(the project's standard convention used by `cmd-palette` and
`tutorial-breadcrumbs` islands):

```json
{ "correct": true, "timestamp": 1717459200000 }
```

Only `correct: true` is persisted. Failed attempts don't get cached;
the learner can keep trying without state.

`readPersisted` and `writePersisted` are tolerant of localStorage
failures (private mode, quota exceeded) — both return null/silently
on error.

## Anti-leak: server-side validation (#1729)

Reference answers are **not** shipped to learners. On `channel=prod` builds
`stripPublicValidationAnswers()` (`scripts/parsers/rules.ts`, called from
`scripts/fetch-tutorials.ts`) deletes `correctAnswer` / `correctAnswers`
from every question before the Hugo frontmatter and the public
`<script id="tutorial-data">` JSON are written. This applies to **all**
repos, migrated to single-repo authoring or not. The answers live in HANA
(`TutorialValidationRules` for deterministic types, `ValidateAnswerSpecs`
for AI-judged) and are written there from sidecars by the publish step.

Grading routes per question:

| Question | Where graded |
|---|---|
| `single-choice`, `multiple-choice`, `exact-match`, `alpha-only` | Anonymous `POST /content/validate-rule` (`srv/lib/check-validation-rule-handler.js`). Body `{ tutorialSlug, stepNumber, answers }`, response `{ correct, perQuestion: [{ id, correct }] }`. No sign-in, no LLM call. Limits: 25 questions per call, 5000 chars per answer, 64 KB body, 60 requests/minute per IP (HTTP 429, surfaced as `rate_limited`). |
| `###Grading: ai-judged` text | `POST /api/validate-answer` (free-text grader, see [free-text-grader.md](./free-text-grader.md)). |
| Any question that still carries a client answer | Local `gradeAnswers()` in the browser. |

`Validation.vue` decides per question with `hasClientAnswer()`
(`grading.ts`): if the question has no `correctAnswer` / `correctAnswers`
and the widget is not in preview mode, it is sent to `/content/validate-rule`;
local failures short-circuit before any server call. In **author preview**
(`isPreview`, the VS Code preview), grading stays local and instant. The **QA channel** (`/tutorials-qa/*`) builds keep client answers unless the source
`rules.vr` is already sanitized (`@stored-in-ims`), in which case `Validation.vue`
routes deterministic checks to the author-authenticated `POST /author/validate-rule-qa`
(and passes `channel: 'qa'` to `POST /api/validate-answer`), which prefer pending
`StagedRulesVrAnswers` over live Production rows (#3483). Production pages always call
anonymous `/content/validate-rule` (or `/api/validate-answer` without QA staging),
which read only live Production tables until the PR is squash-merged and published. `/content/validate-rule`
is served by the main `tutorials-srv` only (it reads `TutorialValidationRules`;
`srv-qa` has no such entity, see `scripts/check-srv-qa-route-drift.ts`).

The endpoint is a `POST`, so it is not edge-cached; see [cdn-caching.md](./cdn-caching.md).
For how answers get into HANA and what `@stored-in-ims` means, see
[build.md](./build.md#single-repo-rules-vr-handling-1729) and
[ADR 0007](../../decisions/0007-single-repo-authoring.md).

Residual trade-off: a determined learner can still probe `/content/validate-rule`
by brute force; the per-IP rate limit and the all-or-nothing per-step result
bound that, they do not eliminate it.

## Related opt-in widgets

- **Challenge widgets (#2441)** are strictly author opt-in: they are generated only for tutorials whose `rules.vr` contains `[CHALLENGE_N]`, `[CHALLENGE_CAPSTONE]` or `[CHALLENGE_ALL]` (optional `:mcq` / `:text`). Authors can preview them on demand with `AuthorService.generateChallengePreview`. Grading is disabled in preview. Sizing: [challenge-widget-cost-sizing.md](../reference/challenge-widget-cost-sizing.md).
- **CodeCheck file upload (#3367)** is opt-in per `[CODECHECK_N]` block: `###AllowFileUpload` (or a `###Files` list of up to 5 expected files, which implies it). Submissions are capped at 5 files and 20,000 bytes in total and every file passes a fail-closed BTP Malware Scanning gate before grading (`srv/lib/code-check-handler.js`).

## Adding a new question type

To add (say) a "match this regex" question type:

1. Extend `ValidationQuestion` in `hugo-apps/src/validation/grading.ts`
   to include a new `type: 'regex'` case.
2. Update `gradeAnswers` to handle the new type. Add a unit test in
   `test/unit/validation-grading.test.js`.
3. If the type is deterministic, add it to `evaluateDeterministicRule()` in
   `srv/lib/check-validation-rule-handler.js` so it is graded server-side
   once answers are stripped.
4. Add a `<template v-else-if="q.type === 'regex'">` branch in
   `Validation.vue` rendering the appropriate input.
5. Update the parser at `scripts/parsers/rules.ts` to emit the new type.

For AI-graded variants, see issue #209's design at
`docs/superpowers/specs/2026-06-04-209-free-text-grader-design.md`.

## Reference

- Module: [`hugo-apps/src/validation/grading.ts`](../../../hugo-apps/src/validation/grading.ts)
- Component: [`hugo-apps/src/validation/Validation.vue`](../../../hugo-apps/src/validation/Validation.vue)
- Mount: [`hugo/layouts/shortcodes/tutorial-step.html:17`](../../../hugo/layouts/shortcodes/tutorial-step.html#L17)
- Done-button gate: [`hugo/assets/js/tutorial.ts`](../../../hugo/assets/js/tutorial.ts) — search for `initDoneButtonGate`
- Spec: [`docs/superpowers/specs/2026-06-04-212-validation-widget-modernisation-design.md`](../../superpowers/specs/2026-06-04-212-validation-widget-modernisation-design.md)
- Tracking: [sap-tutorials/tutorials-ims#212](https://github.com/sap-tutorials/tutorials-ims/issues/212)
