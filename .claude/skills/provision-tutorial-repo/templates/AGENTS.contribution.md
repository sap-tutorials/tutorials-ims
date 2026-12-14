# AGENTS.md — SAP Tutorials Contribution (QA) Repository

This private `-Contribution` repository holds **QA-preview tutorial drafts** and
**`rules.vr` validation / quiz / AI-grading specs** for the `sap-tutorials/tutorials-ims`
platform. Content merged here is published to the author QA preview channel at
`/tutorials-qa/<slug>` (requires the `Tutorial.Author` BTP scope).

AI coding agents (Claude Code, OpenCode, Cursor, GitHub Copilot, Codex) working in this
repository should follow the rules below and load the specialized skills in `.claude/skills/`.

## Installed Authoring Skills (`.claude/skills/`)

| Skill | When to use |
|---|---|
| [`sap-tutorial-author`](.claude/skills/sap-tutorial-author/SKILL.md) | Writing a new tutorial, converting plain Markdown to platform directives (`:ui`, `:menu`, `:kbd`, `:icon`, `:ask`, callouts, `console`/`tree`/diff fences, `:::walkthrough`, `:::figure`, `::compare`, smart links, variables/placeholders), using QA authoring aids (`%%` notes, `:::qa-only`), or validating frontmatter tags. |
| [`sap-tutorial-quiz-and-grading`](.claude/skills/sap-tutorial-quiz-and-grading/SKILL.md) | Authoring or updating `tutorials/<slug>/rules.vr` — single/multiple-choice quizzes (`[VALIDATE_N]`), AI-judged free-text (`###Grading: ai-judged`), build-time AI quizzes (`[AUTOAUTHOR_*]`, `[AUTOAUTHOR_VIDEO_*]`), domain `[GRADING_CONTEXT]`, `[CODECHECK_N]`, and `[ASSERT_N]` verification specs. |
| [`sap-tutorial-branching`](.claude/skills/sap-tutorial-branching/SKILL.md) | Adding OS-conditional blocks (`Windows`/`macOS`/`Linux`/`BAS`), synced option tabs (`sync=runtime\|account\|ide`), in-tutorial branch groups (`[BRANCH_BEGIN ...]`), or step skip-runs (`skipIf`). |
| [`sap-tutorial-freshness-upgrade`](.claude/skills/sap-tutorial-freshness-upgrade/SKILL.md) | Auditing or updating tutorials for deprecated CLI flags (`cf` v8, `@sap/cds` 7–10, `npm`), CAP 10 breaking changes, `testedWith` frontmatter, and the 27 approved Tranche 1 & 2 SAP product/service name changes. |
| [`sap-blog-to-tutorial`](.claude/skills/sap-blog-to-tutorial/SKILL.md) | Converting an existing online blog post (SAP Community, Medium, Dev.to, or local HTML/Markdown) and its images into a `parser: v2` SAP developer tutorial with localized images and verified `/build/tags`. |
| [`sap-architecture-center-to-tutorial`](.claude/skills/sap-architecture-center-to-tutorial/SKILL.md) | Importing and adapting an SAP Architecture Center item (`architecture.learning.sap.com` / `SAP/architecture-center`) into a hands-on `parser: v2` tutorial with exported `.drawio` diagrams (`::diagram`), timed steps, and source attribution. |
| [`sap-tutorial-author-onboarding`](.claude/skills/sap-tutorial-author-onboarding/SKILL.md) | Interactive step-by-step onboarding coach for new SAP tutorial authors following `mission-tutorial-authoring` (GitHub access, `Tutorials Author` BTP role, Git/VS Code/worktrees, SAGE setup, first tutorial, quiz, QA preview, and PR publish). |
| [`tutorial-qa-to-prod`](.claude/skills/tutorial-qa-to-prod/SKILL.md) | Promoting a QA-previewed tutorial from this `-Contribution` repository to the canonical public `sap-tutorials/Tutorials` PROD repository with drift & authoring-aid checks and cross-linked PRs. |

## Repository Conventions & Guardrails

1. **File layout:**
   - Tutorial Markdown: `tutorials/<slug>/<slug>.md` (with images in `tutorials/<slug>/`).
   - Validation & quiz rules: `tutorials/<slug>/rules.vr` (set `auto_validation: true` in `<slug>.md` frontmatter when `rules.vr` is present).
   - Keep `rules.vr` step numbers (`[VALIDATE_N]`, `[AUTOAUTHOR_N]`, `[CODECHECK_N]`, `[ASSERT_N]`) aligned with the 1-based `###` H3 step headings in `<slug>.md`.
2. **`rules.vr` stays private:**
   - Never copy `rules.vr` into a public repository — the PROD build automatically reads `rules.vr` from this `-Contribution` repository.
3. **QA authoring aids (`%%` & `:::qa-only`):**
   - Inline/block author notes (`%% @reviewer: ... %%`) and `:::qa-only[Reason]` blocks render as visible callouts on `/tutorials-qa/<slug>` and are stripped on PROD. Resolve and remove them before promoting a tutorial to PROD.
4. **Promoting to PROD:**
   - After previewing on `/tutorials-qa/<slug>`, use the `tutorial-qa-to-prod` skill to copy `tutorials/<slug>/<slug>.md` to `sap-tutorials/Tutorials` and open cross-linked PRs.
5. **Frontmatter & tag validation (`parser: v2`):**
   - Validate `primary_tag` and `tags` against `GET https://developers.sap.com/build/tags`.
6. **Canonical documentation:**
   - Authoring guide & directive references: <https://github.com/sap-tutorials/tutorials-ims/tree/main/docs/authors>
   - Canonical skills source: <https://github.com/sap-tutorials/tutorials-ims/tree/main/skills>
