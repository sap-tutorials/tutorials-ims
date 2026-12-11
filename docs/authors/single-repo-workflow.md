# Single-Repo Authoring & Quiz (`rules.vr`) Workflow

> **Status:** Rolling out topic-by-topic (#1729), starting with `sap-tutorials/developer-advocates`.

## Overview

Historically, authoring an SAP tutorial required editing two separate repositories in lockstep:
- `<topic>-Contribution` (private) — for QA previews (`/tutorials-qa/<slug>`) and `rules.vr` quiz answers
- `<topic>` or `Tutorials` (public) — for Production (`/tutorials/<slug>`)

Under the **Single-Repo Authoring** model:
1. **One Repository per Topic:** Both `<slug>.md` and `rules.vr` live side-by-side under `tutorials/<slug>/` in the single public repository (`sap-tutorials/<topic>` or `sap-tutorials/Tutorials`).
2. **One Pull Request (PR = QA Preview, Merge = Production):** Opening or updating a Pull Request automatically builds `/tutorials-qa/<slug>` from the PR branch. Squash-merging that PR to `main` publishes to Production.
3. **Server-Side Quiz Validation:** All quiz types (`single-choice`, `multiple-choice`, `exact-match`, `alpha-only`, and `ai-judged`) are validated server-side against HANA (`POST /content/validate-rule` and `POST /api/validate-answer`). Reference answers are **never** embedded in the public page HTML.
4. **Automatic Answer Sync & Stripping:** In the public repository on `main`, multiple-choice options appear unchecked (`[ ]`) and text answers carry `@stored-in-ims` because the actual reference answers live in HANA.

---

## Day-to-Day Authoring Workflow

### 1. Editing Directly on GitHub.com or via Local Git

1. **Create a branch / Pull Request** against `main` in your topic repository (e.g., `sap-tutorials/developer-advocates`).
2. **Edit `<slug>.md` and `tutorials/<slug>/rules.vr` in the same PR:**
   - **If you are only editing tutorial Markdown or fixing a typo in a quiz question/option:**
     Leave the `[ ]` checkboxes and `@stored-in-ims` marker untouched. When the tutorial publishes, HANA automatically retains the stored answer for that question.
   - **If you are adding a new question or changing the correct answer:**
     Simply mark `[x]` on the correct option(s) or write your answer under `###Match` on your PR branch and commit!
     ```text
     [VALIDATE_1]
     ###Rule
     single-choice

     ###Question
     Which annotation restricts a CAP service to signed-in users?

     ###Match
     [ ] @restrict
     [x] @requires: 'authenticated-user'
     [ ] @readonly
     [VALIDATE_1]
     ```
   - **Automatic PR Sync & Strip:**
     When you push to the PR, the repository's `Tutorial PR (QA Preview & Quiz Answer Sync)` GitHub Action automatically:
     1. Sends your `[x]` / `###Match` answer to CAP HANA (`TutorialValidationRules` / `ValidateAnswerSpecs`).
     2. Rewrites `[x]` → `[ ]` + `@stored-in-ims` on your PR branch so cleartext answers never land on `main`.
3. **Preview on QA (`/tutorials-qa/<slug>`):**
   - The PR workflow triggers a slug-targeted QA build from your PR branch and posts a sticky comment on your PR with the direct `/tutorials-qa/<slug>` link (~90 seconds).
4. **Publish to Production (`/tutorials/<slug>`):**
   - Once verified on QA, click **Squash and Merge** on your PR. Merging to `main` triggers the Production rebuild and deletes the PR branch.

---

### 2. Using the SAGE VS Code Extension

- **Viewing & Editing Answers Inline:**
  SAGE calls `POST /author/hydrateRulesVr` (`@requires: 'Tutorial.Author'`) to hydrate the live `[x]` and `###Match` answers from HANA into your editor buffer.
- **Saving Answers:**
  When saving in SAGE, SAGE calls `POST /author/saveRulesVrAnswers`, which persists the reference answers to HANA and returns the sanitized `rules.vr` content (`@stored-in-ims`) to commit to Git.
- **Single-Repo QA & Promotion:**
  SAGE opens/updates a single PR on the public repository for QA preview and squash-merges that PR when promoting to Production.

---

## Re-Cloning After Repository History Migration

As each topic repository transitions to the single-repo workflow and its legacy packfile history is compacted:
- All historical contributor credits and creation dates remain permanently preserved in HANA (`TutorialContributors` and `TutorialMeta`).
- If you have an existing local clone on your workstation, perform a one-time fresh clone:
  ```bash
  rm -rf <repo>
  git clone https://github.com/sap-tutorials/<repo>.git
  ```
