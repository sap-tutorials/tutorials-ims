# Free-text Grader

The free-text grader is an AI-backed extension of the
[validation widget](./validation-widget.md). When an author marks a
`[VALIDATE_N]` text question with `###Grading: ai-judged` (or uses the
`regex` rule type, which auto-routes to AI grading), the answer is
graded server-side by an LLM with the correctAnswer kept off the wire.
Deterministic questions (`single-choice`, `multiple-choice`, `exact-match`,
`alpha-only`) no longer ship `correctAnswer` in the public page JSON
either since #1729: they are checked by the anonymous, LLM-free
`POST /content/validate-rule` (see [validation widget](./validation-widget.md)).
Client-side grading remains only in author preview (and for QA builds whose
source still contains cleartext answers).

This grader is the production hardening of the issue #205 code-check
spike — it reuses the same prompt-redaction layer, the same per-user
rate-limit pattern, and the same admin-driven feature flag wiring.

## End-to-end flow

```text
Author writes [VALIDATE_N] block in rules.vr (single-repo: public repo; legacy dual-repo: -Contribution)
  → ###Grading: ai-judged directive (or rule type === 'regex')
    → scripts/parsers/rules.ts strips correctAnswer from public frontmatter
      → fetch-tutorials writes .tutorial-cache/<slug>.validate-answer.json sidecar
        → scripts/lib/publish-validate-answer.js POSTs sidecars to
          /content/validate-answer-specs (bearer-auth via CONTENT_API_KEY)
            → ValidateAnswerSpecs HANA entity (correctAnswer + question + slug + step + qi)

At runtime:
  Validation.vue (hugo-apps) sees the question marked aiJudged: true
    → POST /api/validate-answer { slug, stepNumber, qi, learnerAnswer }
      → /api/validate-answer Express handler (XSUAA, rate-limited)
        → dispatchValidateAnswer (srv/lib/validate-answer-tool.js)
          → defaultLoadQuestion — pulls correctAnswer from ValidateAnswerSpecs
            → defaultCallModel — forced tool call against the configured LLM
              → redactReferenceLeaks (reused from PR #205)
                → 3-state verdict: pass / partial / fail (+ optional model hint)
                  → telemetry row in ValidateAnswerSubmissions
                    → response back to Validation.vue
                      → step-validated CustomEvent + data-validated="true" gate
```

## Verdict semantics & progression (v3, #2348)

The grader prompt is `srv/lib/validate-answer-prompt.js`, versioned via
`PROMPT_VERSION` (telemetry on `ValidateAnswerSubmissions.promptVersion`).

- **v3 (2026-09-16, #2348)** relaxed the verdict scale: the grader grades the
  *core idea*, not completeness. Omitting a minor supporting detail, example,
  or anecdote the author happened to mention is a **pass**. `partial` is now
  reserved for missing a *distinct* thing the question explicitly asked for,
  or a materially wrong/imprecise core term.
- **Progression gating** (`hugo-apps/src/validation/Validation.vue`): a
  `partial` verdict is now an **accepting** verdict — the step unlocks
  (fires `step-validated`, re-enables the Done button) and surfaces the hint
  as advisory guidance (`result: 'accepted'`), instead of blocking + forcing
  retries. Only a hard `fail` (or a local MCQ mismatch) still blocks. This
  removes the retry loop that risked exhausting the per-user LLM token /
  rate-limit budget.

The server still returns the raw `pass`/`partial`/`fail` verdict verbatim and
logs it accurately; "accepting on partial" is a pure client-gating decision,
so verdict-distribution analytics are unaffected.

## Feature flag

`ChatSettings.validateAnswerEnabled` (boolean, default **false**).
The CAP `ChatSettings` singleton is admin-edited via the Joule Chat
Settings tile in `/admin-ui/`. Per-environment rollout is the
expected pattern: flip on in dev, then QA, then prod after smoke.

When the flag is `false`, `/api/validate-answer` returns **HTTP 503
with `{ error: 'disabled' }`**. The widget treats 503-disabled as a
fourth UI state — "Answer checking is temporarily unavailable" — and
specifically does **not** mark the question wrong, so a learner whose
admin has the flag off can still proceed (the Done-button gate falls
through to the live-submit path on the other questions in the step).

## Anti-leak guarantees

| Surface | Carries `correctAnswer`? | Notes |
| --- | --- | --- |
| `<script id="tutorial-data">` (public) | **No** for AI-graded questions | Parser strips before frontmatter emit |
| `<slug>.validate-answer.json` sidecar | Yes | Never copied into `approuter/static/`; consumed only by `publish-content.ts` |
| `ValidateAnswerSpecs` HANA table | Yes | Server-side only; XSUAA-protected publish endpoint |
| LLM prompt | Yes (the model needs it to grade) | `redactReferenceLeaks` (reused from PR #205) scrubs the model's *response* before it reaches the learner |
| `ValidateAnswerSubmissions` telemetry | Yes | Documented trade-off — captured for explainability and admin review; covered by `@PersonalData.cascade` so anonymization clears it |

The local-first path (multiple-choice + plain-text equality) is
unchanged and continues to ship `correctAnswer` in `<script
id="tutorial-data">` — see the
[validation widget anti-leak section](./validation-widget.md#anti-leak-documented-trade-off).

## Rate limits

Same shape as `/api/codecheck` (see
[testing-endpoints.md](../operations/testing-endpoints.md) for the
full endpoint table):

| Scope | Window | Cap | Returns on breach |
| --- | --- | --- | --- |
| Per user | 1 hour | 30 calls | HTTP 429 |
| Per (user, slug, step) | 5 minutes | 5 calls | HTTP 429 |

Both windows are sliding and tracked in process memory; restarts reset
both. This is intentional — the AI cost ceiling is a soft guardrail
around classroom abuse, not a hard quota.

## Local development

To exercise the AI path on a hybrid run:

```bash
# In a hybrid CAP shell
cds repl --bind capdb-dev
```

```js
// At the prompt
await UPDATE('com.sap.developers.ims.ChatSettings').set({ validateAnswerEnabled: true });
```

Or, equivalently, from a one-shot script:

```bash
npx cds bind --exec -- node -e "const cds = require('@sap/cds'); \
  cds.connect.to('db').then(db => db.run(UPDATE('com.sap.developers.ims.ChatSettings').set({ validateAnswerEnabled: true })));"
```

The flag is also editable via the Joule Chat Settings tile at
`/admin-ui/#joule-display`. To disable, set back to `false` — the
widget will display the 503-disabled UI state on next submit.

## Author flow

To opt a `[VALIDATE_N]` text question into AI grading, either:

1. **Explicit:** add a `###Grading: ai-judged` directive line in the
   block.
2. **Implicit (auto-route):** use a `regex` rule type — the parser
   recognizes that the question can't be exact-matched client-side
   and routes it to the AI path.

Multiple-choice questions can be marked `###Grading: ai-judged` and the
parser will accept the directive (setting `aiGrading: true` on the emitted
question), but routing them through the LLM grader is not recommended:
the prompt is structured for free-text answers and option-letter
submissions produce low-quality verdicts. Author guidance: only use
`###Grading: ai-judged` on text-typed questions.

**Two-layer guard (#238):**

- Build-time: the parser emits a `console.warn` for any AI-graded MCQ,
  surfacing the typo during `npm run fetch-tutorials`.
- Runtime: `dispatchValidateAnswer` rejects AI-graded MCQs with
  `errorReason: 'wrong_question_type'` based on the original `ruleType`
  captured in `ValidateAnswerSpecs`. The submission row is persisted
  (for offline analysis) but no LLM call is made — no token spend.

See the [tutorial authoring guide](../../authors/writing-tutorials.md) for the
complete `[VALIDATE_N]` syntax. For single-repo topics the author preview at `/tutorials-qa/<slug>`
is built from the PR branch; for legacy dual-repo topics it is built from the
`-Contribution` repo. It is the recommended way to verify a new question type before
publishing — the QA srv has its own `validateAnswerEnabled` flag and
its own `ValidateAnswerSpecs` table.

## Token-spend monitoring

5 canonical SavedQueries are seeded into `AnalyticsSavedQuery` on boot
(see `srv/lib/ai-grading-saved-queries.js`) and surface in the
[Analytics Explorer](../../authors/analytics-admin.md) under "shared-admins"
visibility:

- **AI grading — Daily token spend (validate-answer)** — sum prompt + completion
  tokens per day, grouped by `modelName`. Multiply by your model's ¢/1K-token
  rate in your runbook for USD.
- **AI grading — Daily token spend (code-check)** — sibling rollup for
  `/api/codecheck` (PR #205).
- **AI grading — Verdict outcome distribution (validate-answer)** — last 7
  days; useful for prompt tuning and detecting operator-mistakes (e.g. spike
  in `errorReason: 'wrong_question_type'` means an author marked a
  multiple-choice question `ai-judged`).
- **AI grading — Top tutorials by token spend, last 7 days
  (validate-answer)** — hot-spot detector. Surfaces tutorials with
  too-many AI-graded questions or too-long answers.
- **AI grading — Combined daily spend (both features)** — UNION ALL across
  both submissions tables. Useful for daily-spend dashboards where the
  per-feature split is less interesting than total burn.

All queries exclude `errorReason = 'disabled'` from token totals (the
flag-off path short-circuits before any LLM call, but the row still
counts as a submission and would inflate the count if not filtered).
The verdict-distribution query intentionally INCLUDES disabled to
surface "how often did this happen?".

A scheduled-aggregate cron job (Layer 2 of #240) is deferred until
Layer 1 reveals real burn. If spend grows non-trivially, see #240 for
the design sketch.

## Reference

- Tool dispatcher: [`srv/lib/validate-answer-tool.js`](../../../srv/lib/validate-answer-tool.js)
- Express handler: [`srv/lib/validate-answer-handler.js`](../../../srv/lib/validate-answer-handler.js)
- Question loader: [`srv/lib/validate-answer-question-loader.js`](../../../srv/lib/validate-answer-question-loader.js)
- Spec publish endpoint: [`srv/lib/validate-answer-spec-publish.js`](../../../srv/lib/validate-answer-spec-publish.js)
- Prompt + tool schema: [`srv/lib/validate-answer-prompt.js`](../../../srv/lib/validate-answer-prompt.js)
- Publish-content extension: [`scripts/lib/publish-validate-answer.js`](../../../scripts/lib/publish-validate-answer.js)
- Validation island: [`hugo-apps/src/validation/Validation.vue`](../../../hugo-apps/src/validation/Validation.vue)
- Sibling docs:
  - [Validation widget](./validation-widget.md) (PR #226 — local-first widget this extends)
  - AI code-check spike: `docs/superpowers/specs/2026-06-02-ai-code-check-spike-design.md` (PR #205 — same prompt redaction + rate-limit pattern)
  - [Tutorial-level grading context](../reference/grading-context.md) (#3090 — `[GRADING_CONTEXT]` block in `rules.vr` for domain grounding; applies to all three graders)
- Spec: `docs/superpowers/specs/2026-06-04-209-free-text-grader-design.md`
- Tracking: [sap-tutorials/tutorials-ims#209](https://github.com/sap-tutorials/tutorials-ims/issues/209)
