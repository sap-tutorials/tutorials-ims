# Single-Repo Authoring and Quiz (`rules.vr`) Workflow

This is the author guide for topic repos that have been migrated to the **single-repo model** ([#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729)). In this model a tutorial and its quiz file live in one public repo, a pull request (PR) is your QA preview, and squash-merging the PR publishes to production.

> [!IMPORTANT]
> Topic repos migrate one at a time. This page applies **only** to repos that have already migrated. If your repo still has a private `<topic>-Contribution` companion that is not archived, follow the legacy dual-repo procedures in [writing-tutorials.md](writing-tutorials.md) and [meta-tutorials.md](meta-tutorials.md) instead. For rollout status see [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729).

## 1. Which model is my repo on?

Any one of these tells you that your repo is on the single-repo model:

- The repo contains `.github/workflows/tutorial-pr.yml` (workflow name "Tutorial PR (QA Preview & Quiz Answer Sync)").
- The `sap-tutorials/<topic>-Contribution` repo is archived (read-only).
- In the admin UI, the tutorial's **Lifecycle** tab shows no `-Contribution` link.

If none of these is true, you are on the legacy dual-repo model. The two models side by side:

| | Single-repo (migrated) | Legacy dual-repo (not yet migrated) |
| --- | --- | --- |
| Source repos | One public repo per topic | Public repo (production) plus private `<topic>-Contribution` (QA) |
| Where `rules.vr` lives | `tutorials/<slug>/rules.vr`, next to `<slug>.md` | `<topic>-Contribution` only |
| QA preview (`/tutorials-qa/<slug>`) | Built from your PR branch | Built from the `-Contribution` repo |
| Production | Squash and merge the PR | Second PR to the public repo (promotion) |
| Quiz answers | Stored in the platform database; not in git on `main` | Cleartext in `rules.vr` in the `-Contribution` repo |
| Number of PRs per change | 1 | 2 |

## 2. One-time setup

1. **Make a fresh clone of the migrated repo.** Migration compacts the repo's git history to a single baseline commit, so any older clone has unrelated history and cannot be merged with the new one. Do not pull into the old clone:

   ```bash
   rm -rf <repo>
   git clone https://github.com/sap-tutorials/<repo>.git
   ```

   Do this once per migrated repo, not once per change. If you have unpushed work in the old clone, copy your files out first and re-apply them on a branch in the new clone. For `Tutorials` specifically, the default branch is also renamed from `master` to `main` at the end of its migration.
2. **Keep (or request) the `Tutorial.Author` role.** You need it to open `/tutorials-qa/*`, the preview URL posted on your PR. Without it the preview returns 403. See [Requesting QA channel access](README.md#requesting-qa-channel-access); after the role is granted, log out and back in.
3. **Check write access.** Direct pushes to the default branch are blocked by the org ruleset, so you always work on a branch and open a PR; see [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md). If you have no write access to the repo, see [section 6](#_6-forks-and-external-contributors).

The repo also contains an `AGENTS.md` and `.claude/skills/` (installed during migration) that AI coding assistants pick up automatically. You do not need them to author by hand.

## 3. Day-to-day flow

```text
branch  ->  edit <slug>.md + rules.vr  ->  open PR  ->  bot sync commit (git pull)
                                                          |
                                                          v
                      QA preview comment on the PR (~90 s)  ->  review  ->  Squash and merge  ->  production
```

1. **Create a branch** from the latest default branch of the topic repo.
2. **Edit** `tutorials/<slug>/<slug>.md`, images in the same folder, and (if the tutorial has a quiz) `tutorials/<slug>/rules.vr`. Put `auto_validation: true` in the frontmatter whenever a `rules.vr` exists.
3. **Open a PR** against the default branch. The workflow runs on `opened`, `synchronize`, and `reopened`, and only when files under `tutorials/**` changed.
4. **Quiz & CodeCheck answer staging (only if you wrote answers).** If your PR contains a new `[x]` option, a cleartext `###Match`, or a `[CODECHECK_N]` `###ReferenceSolution`, the workflow **stages** the secrets in HANA (`StagedRulesVrAnswers`, via `stageOnly: true`) without touching live Production grading tables (#3483). Only after all staging calls succeed does it commit `chore(rules): sync quiz answers to HANA and strip cleartext (#1729)` back to your PR branch as `sap-tutorials-bot`, rewriting `[x]` to `[ ]` and replacing the answer / reference-solution body with `@stored-in-ims`. **Run `git pull` before your next push**, or your push is rejected as non-fast-forward. If you edited `rules.vr` without supplying new cleartext answers, the workflow still runs a read-only fingerprint and step-order check against HANA so renumbered or reworded questions cannot silently bind to the wrong stored answer. If you close a PR without merging, the workflow automatically discards its staged answers (`DELETE /content/staged-rules-vr/:slug`).
5. **QA preview.** The workflow dispatches a QA build of the PR head commit and posts (or updates) one sticky comment on the PR with a link to `https://developers.sap.com/tutorials-qa/<slug>` for each changed tutorial. The build takes about 90 seconds. Every push to the PR refreshes the same comment and rebuilds the preview.
6. **Review and merge.** A reviewer approves the PR (see [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md)). Use **Squash and merge**; it is the only merge method enabled on migrated repos, and the PR branch is deleted automatically. Merging to the default branch triggers the production rebuild of `/tutorials/<slug>`.

How the preview slug set is detected: the workflow lists the folders under `tutorials/` that your PR touches (deleted files are ignored).

| Changed tutorials in the PR | QA preview |
| --- | --- |
| 1 | Built (`slug`) |
| 2 to 20 | Built (`slugs`) |
| More than 20, or a folder name that is not lowercase `[a-z0-9-]` | **Not built.** Split the PR (see [Troubleshooting](#_8-troubleshooting)) |

### Previewing locally

A local `tutorials-ims` dev server (`npm run fetch-tutorials` + `npm run dev`, see [writing-tutorials.md section 5](writing-tutorials.md)) reads the repo's default branch from GitHub, so it shows merged content only. To preview an unmerged branch use the PR's QA preview or the SAGE VS Code preview.

### Using Git worktrees (recommended for parallel work & AI agents)

If you author multiple tutorials in parallel — or run multiple AI coding agents against the same topic repo at once — use **Git worktrees** from a single direct clone of `sap-tutorials/<repo>` instead of creating multiple clones or forks.

A linked worktree is purely local: it shares the primary clone's `.git` object store and pushes feature branches straight to `origin` (`sap-tutorials/<repo>`), so QA previews, `rules.vr` answer sync, and `gh pr create` all work identically to a normal branch.

```bash
# From your primary clone of sap-tutorials/<repo>
git fetch origin
git worktree add --no-track ../wt-my-tutorial/<repo> -b feat/my-tutorial origin/main
cd ../wt-my-tutorial/<repo>

# Edit tutorials/<slug>/<slug>.md and rules.vr, commit, push, open PR
git push -u origin feat/my-tutorial
gh pr create --base main --title "Add tutorial: my-tutorial"
```

Worktree rules to keep in mind:

- **Branch from `origin/main` with `--no-track`, never `git checkout main` inside a linked worktree.** Git prevents two worktrees from checking out the same branch (`fatal: 'main' is already used by worktree at ...`), and `--no-track` keeps `git pull --rebase` from rebasing onto `origin/main` before your first `git push -u origin <branch>`. Retaining `/<repo>` as the worktree folder basename also keeps older SAGE versions and folder-name tools working seamlessly.
- **Pull after the bot's `rules.vr` sync commit.** Just like a normal clone, run `git pull --rebase origin <your-branch>` inside the worktree before your next push after `sap-tutorials-bot` commits `@stored-in-ims`.
- **Clean up after Squash and merge.** GitHub deletes the remote branch automatically; remove the local worktree and branch with:
  ```bash
  git worktree remove ../wt-my-tutorial/<repo>
  git branch -D feat/my-tutorial
  git fetch --prune
  ```
- **Recreate worktrees after repo compaction.** All linked worktrees share the primary clone's `.git` store — after a repo's one-time `#1729` history compaction, remove old worktrees and create new ones from a fresh clone.
- **Do not combine worktrees with a fork.** A worktree created inside a fork clone still pushes to `<your-username>/<repo>` and opens a fork PR, which loses QA previews and answer sync (see [section 6](#_6-forks-and-external-contributors)).

## 4. Quiz answers and `rules.vr`

### 4.1 What is stored where

On the default branch of a migrated repo, `rules.vr` never contains a correct answer or reference solution:

- Multiple-choice and single-choice options are all written `[ ]`, and the first line under `###Match` is the sentinel `@stored-in-ims`.
- Text and AI-judged questions have `@stored-in-ims` as their `###Match` body.
- `[CODECHECK_N]` blocks with a `###ReferenceSolution` have `@stored-in-ims` as their `###ReferenceSolution` body (#3421).

The real answers live in the platform database (`TutorialValidationRules`, `ValidateAnswerSpecs` for AI-judged questions, and `CodeCheckSpecs` for code checks). When the tutorial is published and a rule carries `@stored-in-ims` (or only `[ ]` options), the platform verifies that the normalized question + options fingerprint still matches the stored question (#3422) and keeps the stored answer; it never overwrites it with a blank or silently binds it to a different question.

Learners are graded on the server. In production builds the correct answers are removed from the page's embedded `tutorial-data`:

- `single-choice`, `multiple-choice`, `exact-match`, and `alpha-only` questions are checked by `POST /content/validate-rule` (anonymous, rate limited per IP, no AI call).
- `ai-judged` questions go through `POST /api/validate-answer`.

This applies to every repo on the platform, migrated or not. See [validation-widget.md](../developers/architecture/validation-widget.md) for the grading details. The author preview (VS Code) grades locally and instantly. Keep the `@stored-in-ims` line and the `[ ]` options exactly as they are: a choice question that has neither a `[x]` option nor the sentinel is dropped from the build.

### 4.2 What you want to do and what to write

Do all of this **on your PR branch**, never directly on the default branch.

| What you want to do | What to write in `rules.vr` |
| --- | --- |
| Edit the **wording** of a `[VALIDATE_N]` question or option, or **renumber / reorder** questions | Whenever you change question text, option text/order, `[VALIDATE_N]` step numbers, or question order within a step, **also mark `[x]` on the correct option(s) (or re-type the cleartext `###Match` answer)** — or edit via SAGE, which hydrates and re-saves answers automatically. Leaving `@stored-in-ims` after changing a question or moving its step fails the PR check (`answer_fingerprint_mismatch`) so an answer can never silently attach to the wrong question (#3422). |
| Add a **new multiple-choice question** | Write the `[VALIDATE_N]` block with `###Rule` `single-choice` or `multiple-choice` and mark the correct option(s) `[x]`. The bot stores the answer and rewrites to `[ ]` + `@stored-in-ims`. |
| **Change the answer** of an existing choice question | Mark `[x]` on the correct option(s). For `multiple-choice` mark **all** correct options, not just the one you changed: the set of `[x]` options replaces the stored set. |
| Add or change an **exact-match / alpha-only** answer | Replace `@stored-in-ims` under `###Match` with the cleartext answer. |
| **AI-judged** free-text question | `###Rule` `exact-match`, `###Grading` `ai-judged`, and the reference answer as cleartext under `###Match`. It is stored server-side and never reaches the page. Do not combine `ai-judged` with a choice rule. |
| **Regex** rule (`regex`, `regex-begins-with`) | Written like an AI-judged question: the cleartext reference goes under `###Match`; the platform grades it with the AI grader and stores the reference server-side. |
| Generate questions at build time | Add `[AUTOAUTHOR_N]`, `[AUTOAUTHOR_ALL]`, or the `[AUTOAUTHOR_VIDEO_*]` forms. Nothing secret is stored in git, so there is nothing to sync. This is the recommended default for new tutorials in #1729; hand-authored `[VALIDATE_N]` questions remain fully supported and always win over `[AUTOAUTHOR_*]` for the same step. |
| Grade pasted code | Add a `[CODECHECK_N]` block (and optionally `###AllowFileUpload` / `###Files` / `###ReferenceSolution`). `###ReferenceSolution` is synced to `CodeCheckSpecs` in HANA and rewritten to `@stored-in-ims` on your PR branch (#3421); editing only `###Goal` or `###Hints` later preserves the stored reference solution. |
| Add domain guidance for the AI grader | One `[GRADING_CONTEXT]` block per `rules.vr` (guidance only — never put literal answers in `[GRADING_CONTEXT]`, as it stays cleartext in git). |
| Add executable verification steps | `[ASSERT_N]` (`cmd` / `http` / `file`). Stays cleartext in `rules.vr` by design because it compiles into the downloadable `verify.sh` bundle. |
| Add an interactive challenge | `[CHALLENGE_N]`, `[CHALLENGE_CAPSTONE]`, or `[CHALLENGE_ALL]` (opt-in only). |
| **Remove** a question | Delete its block. The platform replaces the stored question set for the tutorial with the file's contents when it is published. |
| **No quiz** | Do not create `rules.vr`, and omit `auto_validation`. |

The full syntax of every directive (rule types, `###Grading`, `[GRADING_CONTEXT]`, `[CODECHECK_N]`, `[ASSERT_N]`, `[AUTOAUTHOR_*]`) is unchanged from the legacy model; see [writing-tutorials.md section 2](writing-tutorials.md#quiz-validation-files).

Example of a new question, as you commit it to the PR branch:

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

After the bot commit, the same block on your branch reads:

```text
###Match
@stored-in-ims
[ ] @restrict
[ ] @requires: 'authenticated-user'
[ ] @readonly
```

> [!NOTE]
> **Fingerprint & step-order protection (#3422).** Stored `[VALIDATE_N]` answers are verified against a normalized fingerprint of `(ruleType, questionText, options)` at `(stepNumber, questionId)`. If a PR renumbers `[VALIDATE_N]` steps, reorders questions within a step, or changes question/option wording while leaving `@stored-in-ims`, the PR check fails with an actionable message telling you which question moved or changed so you can re-mark `[x]` / re-supply `###Match` (or save via SAGE). When you renumber steps **and** supply the updated answers, the workflow emits an informational warning confirming the order change and syncs the new positions.

> [!NOTE]
> **Cleartext answers can exist briefly in PR-branch history.** Between your push and the bot's sync commit, and in any earlier commit of the PR, the `[x]` answers are visible in git history of the PR branch. Squash and merge removes them from the default branch. If an answer was committed in cleartext to a **default branch** (for example through a merge that skipped the workflow), tell a maintainer; it is stored in the platform but it is also public in git.

### 4.3 Brand-new tutorials

You can author a brand-new tutorial (`tutorials/<new-slug>/<new-slug>.md`) **and** its hand-authored `rules.vr` (`[VALIDATE_N]`, `[CODECHECK_N]`, or `[AUTOAUTHOR_*]`) in a **single PR** (#3420):

- When the slug has not been published yet, the PR sync stages your answers in `StagedRulesVrAnswers` keyed by `<new-slug>`, and **only strips cleartext from `rules.vr` after every sync call succeeds** (any HTTP error leaves your cleartext untouched on the branch and fails the step loudly).
- Deterministic quizzes on `/tutorials-qa/<new-slug>` grade against those staged rules during QA preview.
- When you **Squash and merge**, the first production publish creates the `Tutorials` record, promotes the staged answers into `TutorialValidationRules` / `ValidateAnswerSpecs` / `CodeCheckSpecs`, and cleans up the staging rows automatically.

## 5. Editing: GitHub web UI, local Git, SAGE

| Where | How |
| --- | --- |
| **GitHub.com web UI** | Open the file, click the pencil, edit, and choose "Create a new branch for this commit and start a pull request". Committing to the default branch is blocked. The `rules.vr` you see is the sanitized one; to change an answer, mark `[x]` / type the cleartext as in section 4.2. After the bot commit, the next edit you make in the web UI starts from the bot's version automatically. |
| **Local Git** | Normal branch (or **Git worktree** for parallel work / parallel AI agents), commit, push to `origin` (`sap-tutorials/<repo>`), PR flow. Do not fork if you have write access. Run `git pull --rebase` after the bot's sync commit before you push again. |
| **SAGE VS Code extension** | SAGE detects single-repo workspaces automatically (a clone of `<repo>` that contains `.github/workflows/tutorial-pr.yml`, or the `sage.singleRepoGroups` setting), shows and saves the real answers instead of the sanitized file, and opens or updates the single PR for QA preview and squash-merge. The support is merged in the extension but ships with the **next SAGE release after 2.1.3**; check the version on `/api-docs/sage/`. With an older version, edit `rules.vr` as in section 4.2. |

SAGE backend operations (available on both `AuthorService`, which requires `Tutorial.Author`, and `AuthorSageService`, which requires a signed-in user; both enforce tutorial ownership via `MyTutorialsView`, with `Admin` bypass on `AuthorService` — #3423):

- `POST /author/hydrateRulesVr` with `{ slug, rulesVrContent }` returns `{ hydratedContent, foundRules }`: the sanitized file with `[x]` / `###Match` / `###ReferenceSolution` filled in from the platform (overlaying any pending staged PR edits on top of live Production answers, #3483), so you can edit the real answers. Returns 404 if the slug is unknown, 403 if you do not own the tutorial.
- `POST /author/saveRulesVrAnswers` with `{ slug, rulesVrContent }` returns `{ sanitizedContent, savedValidationRules, savedAiSpecs, hadCleartextAnswers }`: it stages the answers into `StagedRulesVrAnswers` (verifying question fingerprints on `@stored-in-ims` entries without touching live Production grading tables, #3483) and gives back the sanitized content to commit. Returns 404 if unknown, 403 if non-owner, 409 on sentinel fingerprint mismatch.

See [sage-extension-migration.md](../developers/reference/sage-extension-migration.md) and [author-service.md](../developers/architecture/author-service.md) for the service details.

## 6. Forks and external contributors

**SAP-internal authors with write access should not use forks.** Forks add remote-sync complexity with no benefit under the single-repo model — use **branches in `sap-tutorials/<repo>`** (or **Git worktrees** for parallel work and parallel AI agents).

The main PR workflow (`pr-qa-and-rules`) only runs for PRs from a branch **inside** the repo (`head.repo` equals the repo). GitHub does not give workflows secrets on fork PRs, so for a fork PR:

- There is **no QA preview** and no preview comment.
- There is **no quiz-answer sync** (`rules.vr` answers are not sent to HANA and are not stripped).
- A secret-free **`Fork PR Guard (Block Cleartext rules.vr)`** check runs automatically and **fails the PR check** (red X + `::error` annotations) if any changed `tutorials/*/rules.vr` contains cleartext `[x]` choices, cleartext `###Match` answers (including inline `###Match: ...`), or cleartext `[CODECHECK_N]` `###ReferenceSolution` bodies — preventing reviewers from accidentally merging unstripped answers onto `main` (#3449; hard-enforced when added as a required status check).

Forks are strictly for **external community contributors without write access**, for **Markdown-only** PRs (see [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md)). Leave existing `rules.vr` files (`@stored-in-ims` / `[ ]`) untouched in a fork PR, and reviewers should never merge a fork PR with a red `Fork PR Guard` check. A maintainer who wants a QA preview (or needs to add quiz answers) can push the commits to a branch in `sap-tutorials/<repo>` and open a PR from that branch, which starts the full workflow.

## 7. What happens to answers and history

- **Answers.** They are stored in the platform database and survive rebuilds, merges, and rollbacks of the Markdown. Production rebuilds keep them when `@stored-in-ims` matches the stored normalized `(ruleType, questionText, options)` fingerprint at `(stepNumber, questionId)`.
- **Sync timing & Production isolation (#3483).** Pre-merge syncs (from SAGE or `tutorial-pr.yml`) write exclusively to `StagedRulesVrAnswers`, so **live Production grading is never affected while a PR is open or if a PR is closed unmerged**. QA previews (`/tutorials-qa/<slug>`) grade against staged answers via author-authenticated endpoints (`POST /author/validate-rule-qa` and `channel: "qa"` on `POST /api/validate-answer`). Staged answers are promoted into the live Production tables atomically only when the PR is squash-merged and the Production content rebuild publishes (including answer-only PRs whose Markdown/HTML did not change). Closing a PR without merging automatically discards its staged answers.
- **Contributor credits and dates.** Historic contributors and creation dates are pinned in the platform (`TutorialContributors`, `TutorialMeta`), and new commits add to them. Migration compacts the repo's git history to one baseline commit, so `git log` / `git blame` of migrated repos show the baseline for older lines; the credits on the tutorial page are not affected.
- **Images.** Images are re-compressed once during migration. Keep using relative paths and the slug folder.

## 8. Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| No QA preview comment on my PR | PR is from a fork; or the PR changes nothing under `tutorials/**`; or the repo has not been migrated (no `tutorial-pr.yml`); or the workflow run failed before the comment step | Check the PR's **Checks** / the repo's **Actions** tab for "Tutorial PR (QA Preview & Quiz Answer Sync)". If you have write access, stop using a fork and push a branch (or Git worktree) directly to `sap-tutorials/<repo>`. For an external fork, ask a maintainer to push the branch to the repo. |
| "Fork PR Guard (Block Cleartext rules.vr)" check failed | A fork PR added or modified cleartext `[x]`, `###Match`, or `###ReferenceSolution` values in `rules.vr` | Fork PRs cannot sync answers to HANA or strip cleartext. If you have write access, re-open the PR from a same-repo branch or Git worktree in `sap-tutorials/<repo>`. If you are an external contributor, revert the cleartext `rules.vr` changes and submit Markdown-only edits. |
| `fatal: 'main' is already used by worktree at ...` | You ran `git checkout main` inside a linked Git worktree while `main` is checked out in your primary clone | Run `git fetch origin` and branch directly from `origin/main` with `--no-track` (e.g. `git worktree add --no-track ../wt-<slug>/<repo> -b <branch> origin/main`). |
| Comment appears but the link is 404 | The QA build has not finished (~90 s) or it failed | Wait and refresh. Then check the `tutorials-ims` Actions runs of the QA rebuild (`rebuild-content-qa.yml`). |
| Comment appears but no QA build runs | More than 20 changed tutorials, or a tutorial folder name that is not lowercase `[a-z0-9-]`. The comment is still posted in these cases. | Split the PR into smaller PRs, or rename the folder to a lowercase slug. |
| `/tutorials-qa/<slug>` returns 403 | You do not hold `Tutorial.Author`, or your session predates the grant | Request the role ([README](README.md#requesting-qa-channel-access)); log out and back in. |
| My push is rejected (non-fast-forward) | The bot committed the answer sync to your branch | `git pull --rebase`, then push. If `rules.vr` conflicts, keep the sanitized version (`[ ]` + `@stored-in-ims`): the answers are already stored. Re-mark `[x]` only for edits you made after the sync. |
| Bot commit never appears though I added `[x]` | The workflow skipped or failed the sync step | Open the run and read the "Sync & strip" step. If it says `CAP_BASE_URL or CONTENT_API_KEY unset`, the repo secrets are missing and the answers were **not** stored and **not** stripped: ask a maintainer to set them before you merge. |
| The workflow is red at "Sync & strip" | Either a question/step was renumbered, reordered, or reworded while still carrying `@stored-in-ims` (`HTTP 409 answer_fingerprint_mismatch`), or the platform returned an error (cleartext answers were left untouched) | Read the `::error` annotation on `rules.vr`. For a 409 mismatch, mark `[x]` / write the cleartext `###Match` answer for the moved or edited question (or save via SAGE) and push again. For transient 5xx errors, re-run the failed job. |
| The workflow is red at the QA dispatch step | The dispatch token or GitHub App is not configured for the repo | Ask a maintainer to check the repo's dispatch secrets. |
| My answers show `[ ]` in my local file | Expected. The default branch never has cleartext answers. | Mark `[x]` again if you need to change an answer (section 4.2), or open the tutorial in SAGE to hydrate answers locally. |
| A quiz question is missing from the preview | A choice question with neither `[x]` nor the `@stored-in-ims` line is dropped | Restore the `@stored-in-ims` line (or mark the correct option `[x]`). |
| PR check warns/fails after a step was renumbered or a question was edited | Stored answers verify the question+options fingerprint at `(stepNumber, questionId)` (#3422) | Re-mark `[x]` / re-type the `###Match` answers for the moved or edited questions (section 4.2), or save via SAGE. |
| AI-judged or CodeCheck grading unavailable on a brand-new tutorial's QA preview | Deterministic `[VALIDATE_N]` quizzes grade against staged answers in QA (#3420), whereas AI/CodeCheck endpoints on `tutorials-srv` require the `Tutorials` row created at first merge | Verify deterministic quizzes on QA; AI-judged and CodeCheck staged specs promote automatically on Squash and merge. |
| "Merge blocked" / approval keeps disappearing | A PR needs at least one approval from someone other than the last pusher, and a new push (including the bot's sync commit) can clear earlier approvals | Ask for review after the bot commit has landed and avoid further pushes. See [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md). |
| Only "Squash and merge" is offered | By design on migrated repos | Use it. |
| `git pull` reports unrelated histories | You are using a clone made before the repo's history was compacted | Make a fresh clone (section 2). |

## 9. FAQ

**Do I still need a `-Contribution` repo?** No. After migration it is archived; do not open PRs there. Use [writing-tutorials.md](writing-tutorials.md) for the legacy procedure if you are in a repo that has not migrated.

**Do I still need `tutorial-qa-to-prod` or a second PR?** No. The PR you opened is the preview, and its squash-merge is the promotion.

**Will I keep credit for past contributions after the history is compacted?** Yes. Credits and creation dates are stored in the platform, not derived from the compacted git history.

**Can I still use `[AUTOAUTHOR_*]`, `[CODECHECK_N]`, `[GRADING_CONTEXT]`, `[CHALLENGE_*]`, and `[ASSERT_N]`?** Yes, unchanged. They are written in `rules.vr` as before.

**Who sets this up in a repo?** Operators migrate repos with the runbook at [single-repo-migration-runbook.md](../developers/operations/single-repo-migration-runbook.md). Authors do not need it.

## Related

- [README: Which authoring model is my repo on?](README.md#which-authoring-model-is-my-repo-on)
- [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md): branch, fork, and PR rules
- [writing-tutorials.md](writing-tutorials.md): tutorial Markdown and the full `rules.vr` directive reference
- [single-repo-migration-runbook.md](../developers/operations/single-repo-migration-runbook.md): operator runbook for migrating a repo
- [ADR 0007: single-repo authoring](../decisions/0007-single-repo-authoring.md) and [build.md: single-repo `rules.vr` handling](../developers/architecture/build.md#single-repo-rules-vr-handling-1729)
- [validation-widget.md](../developers/architecture/validation-widget.md): server-side grading
