---
title: 0007 - Single-repo tutorial authoring with HANA-held quiz answers
date: 2026-12-12
status: Accepted
deciders: (project team)
related:
  - "https://github.com/sap-tutorials/tutorials-ims/issues/1729"
  - "docs/developers/operations/single-repo-migration-runbook.md"
  - "docs/authors/single-repo-workflow.md"
---

# ADR 0007 - Single-repo tutorial authoring with HANA-held quiz answers

> **Status:** Accepted &nbsp;·&nbsp; **Date:** 2026-12-12 &nbsp;·&nbsp; **Deciders:** (project team)

## Context

Every topic had two GitHub repos: a public `sap-tutorials/<topic>` (production source) and a private `<topic>-Contribution` (QA source, and the only home of `tutorials/<slug>/rules.vr`, the file holding quiz questions **and correct answers**). Authors opened two lockstep PRs per change and a promotion step copied content Contribution to public. The private twin existed for exactly one reason: a public `rules.vr` would let a learner read the answers on GitHub. The live site already kept answers out of Hugo frontmatter for AI-graded questions, but deterministic questions (`single-choice`, `multiple-choice`, `exact-match`, `alpha-only`) still shipped `correctAnswer` in the public `<script id="tutorial-data">`.

The constraints agreed in the issue: markdown stays in a public repo (community PRs), authors want quizzes as files next to the markdown, and the only privacy requirement is that a learner browsing public GitHub cannot find the answers. Internal staff seeing them is acceptable.

## Decision

One public repo per topic. `tutorials/<slug>/<slug>.md` and `tutorials/<slug>/rules.vr` live side by side, with **no encryption**. Answers are not in git on the default branch; they live in HANA (`TutorialValidationRules`, `ValidateAnswerSpecs`).

- **Sentinel.** On the default branch, MCQ options are all `[ ]` with `@stored-in-ims` as the first line under `###Match`, and text/AI reference answers are `@stored-in-ims`. Publish paths (`replaceValidationRulesForSlug`, `replaceValidationRulesBulk`, `publishValidateAnswerSpecs`) preserve the existing HANA `correctAnswer` when the incoming rule carries the sentinel.
- **PR = QA, merge = production.** `tutorial-pr.yml` (same-repo PRs only) stages any new cleartext answers in `StagedRulesVrAnswers` (`stageOnly: true`, #3483) without mutating live Production grading tables, commits a sanitized `rules.vr` back to the PR branch, and dispatches a QA rebuild whose source is the PR head (`TUTORIAL_SOURCE_REPO` / `TUTORIAL_SOURCE_REF`). QA previews grade against staged answers via author-authenticated endpoints (`POST /author/validate-rule-qa` and `channel: 'qa'` on `POST /api/validate-answer`). Squash & Merge publishes to production and promotes staged answers atomically into the live tables; closing a PR without merging discards its staged answers (`DELETE /content/staged-rules-vr/:slug`).
- **Server-side validation everywhere.** On `channel=prod` builds, `stripPublicValidationAnswers()` removes `correctAnswer`/`correctAnswers` from public HTML for **all** repos, migrated or not. Deterministic questions are checked by the anonymous, IP-rate-limited `POST /content/validate-rule`; AI-judged questions keep using `POST /api/validate-answer`.
- **History compaction.** Contributor credits and creation dates are pinned in HANA (`TutorialContributors`, `TutorialMeta`), so `.git` history of a migrated repo is compacted to a one-commit baseline (which also drops historical cleartext answers and bulky image history).
- **Rollout.** Topic by topic, `Tutorials` last. A repo is "single-repo" when it is in `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` (`scripts/parsers/github.ts`) or named in env `SINGLE_REPO_RULES_VR_REPOS`; the mirror `SINGLE_REPO_DEFAULTS` in `srv/lib/tutorial-links.js` must be updated together. Both models coexist until the last repo is migrated. Current status is tracked in #1729.

For new tutorials the issue recommends `[AUTOAUTHOR_ALL]` (AI-generated questions and answers, nothing private in git) as the default. Hand-authored `rules.vr` remains fully supported.

## Consequences

- Positive: one repo and one PR per change; QA preview straight from the PR branch; the pilot (`developer-advocates`) went from about 402 MB across two repos to 37.7 MB in one, clone from ~30-45 s to ~2.6 s. Reference answers leave public HTML for every repo, not just migrated ones.
- Negative: cleartext answers can transiently exist in a PR branch's history (authors mark `[x]` before the bot sanitizes). Squash-merge keeps them off the default branch, but anyone watching an open PR could read them. Accepted trade-off given the loose privacy constraint.
- Negative: **fork PRs get no QA preview and no answer sync** (no secrets); a maintainer must push the change to a same-repo branch. Fork contributors can only edit Markdown.
- Negative: validation of deterministic questions now needs a network round trip in public pages; author preview and the QA channel keep instant local grading.
- Neutral: QA discovery (`ONLY_CONTRIBUTION_REPOS`) still enumerates only `*-Contribution` repos, so PR-sourced QA builds rely on `applySourceOverride()` and only work for a slug-targeted rebuild. Authors still need `Tutorial.Author` to view `/tutorials-qa/*`.
- Neutral: `fetchRulesVr()` for an enabled repo tries the public repo first and falls back to `-Contribution`, which keeps in-flight migrations safe.
- Neutral: authors must make a one-time fresh clone of a migrated repo (compacted history is unrelated to old clones). `Tutorials` also renames its default branch `master` to `main` at the very end.

## Alternatives Considered

- **A: whole-file encryption (git-crypt).** Simplest authoring once unlocked, but quiz PR diffs become opaque, key distribution/rotation touches every author and CI, and external contributors cannot touch quizzes. Rejected: complexity with no benefit over holding answers in HANA, which already exists.
- **B: partial-field encryption (SOPS + age) on a `quiz.yaml`.** Best reviewability, but needs a format migration away from `rules.vr`, per-author age keys, and moving the `[x]` marker into encrypted fields. Rejected: format churn for every existing tutorial.
- **C: `[AUTOAUTHOR_*]` as the only path.** Eliminates `rules.vr` entirely, but cannot express hand-authored questions with specific answers. Kept as the recommended default for new tutorials, not the only option.
- **Keep two repos, automate the sync.** Lowest risk, but keeps the second repo, the promotion step and the storage cost. Rejected: the friction was the problem.

## References

- Issue and playbook: [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729)
- Operator runbook: [single-repo-migration-runbook.md](../developers/operations/single-repo-migration-runbook.md)
- Author guide: [single-repo-workflow.md](../authors/single-repo-workflow.md)
- Build pipeline: [build.md](../developers/architecture/build.md), gotchas: [tutorials-ims-gotchas.md](../developers/reference/tutorials-ims-gotchas.md)
- Related ADR: [0002](0002-qa-channel-parallel-srv.md) (QA channel; its source is no longer only `-Contribution` repos)
- Code entry points: `scripts/fetch-tutorials.ts` (`applySourceOverride`), `scripts/parsers/github.ts`, `scripts/parsers/rules.ts`, `srv/lib/check-validation-rule-handler.js`, `srv/lib/validation-rules-publish.js`, `.github/workflows/tutorial-pr.yml.template`
