# Single-repo migration runbook (#1729)

> **Audience:** the `tutorials-ims` maintainer (with an Org Admin on standby for Step 7) migrating one `sap-tutorials/<REPO>` topic repo from the dual-repo model (public `<REPO>` + private `<REPO>-Contribution`) to the single-repo model. Run once per repo.
>
> **Live status** (which repos are done, which are next) is tracked in [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729). This page does not carry a rollout checklist on purpose.

Decision record: [ADR 0007](../../decisions/0007-single-repo-authoring.md). Author-facing workflow: [single-repo-workflow.md](../../authors/single-repo-workflow.md).

## What changes, in one screen

| | Legacy dual-repo (repos not yet migrated) | Single-repo (migrated repos) |
|---|---|---|
| Repos per topic | public `<REPO>` (PROD source) + private `<REPO>-Contribution` (QA source, only home of `rules.vr`) | public `<REPO>` only; `<REPO>-Contribution` archived |
| `rules.vr` | in `-Contribution`, cleartext answers | in `<REPO>` next to `<slug>.md`, answers & `###ReferenceSolution` replaced by `@stored-in-ims`; real answers in HANA (`TutorialValidationRules`, `ValidateAnswerSpecs`, `CodeCheckSpecs`, plus `StagedRulesVrAnswers` prior to first publish) |
| QA preview | push to `-Contribution` default branch fires `notify-qa.yml` | open a same-repo PR; `tutorial-pr.yml` builds `/tutorials-qa/<slug>` from the PR branch |
| Production | second PR, promote Contribution to public | Squash and Merge the same PR; `notify-tutorials-ims.yml` publishes |
| Merge methods / history | unchanged | Squash only, auto-delete head branches; `.git` compacted to a one-commit baseline |

Answer stripping from public HTML (`stripPublicValidationAnswers()`, `POST /content/validate-rule`) applies to **every** repo on `channel=prod` builds, migrated or not. It is not a per-repo switch.

A repo is treated as migrated by the platform when it is in `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` (`scripts/parsers/github.ts`) or named in the `SINGLE_REPO_RULES_VR_REPOS` env var (`*` or a comma list). The Admin Lifecycle link logic mirrors this in `SINGLE_REPO_DEFAULTS` (`srv/lib/tutorial-links.js`). Both lists must change together (Step 5).

## Prerequisites

- `gh` authenticated to **github.com** (`export GH_HOST=github.com`), with admin on `sap-tutorials/<REPO>` and read access to `<REPO>-Contribution`.
- `cf` CLI logged in to the BTP org `tutorial-system` (eu10-005), so the PROD `CONTENT_API_KEY` can be read from `tutorials-credstore` in-process. Reset the CF target to `dev` when done. See [rotate-content-api-key.md](rotate-content-api-key.md) and [content-publishing-credential-map.md](content-publishing-credential-map.md) for where the key lives.
- A `tutorials-ims` checkout on a branch that contains the single-repo tooling (`scripts/migrate-single-repo-rules-vr.ts`, `scripts/install-notify-workflows.ts`, `scripts/sync-author-skills-to-repos.sh`, `.github/workflows/tutorial-pr.yml.template`).
- For Step 7 only: an **Organization Admin** elevation on `sap-tutorials` (to bypass the org ruleset `Protect default branch (org-wide)`, which blocks non-fast-forward pushes). `gh api orgs/sap-tutorials/memberships/<user> --jq .role` must read `admin`.
- A heads-up to the repo's authors: open PRs will be stranded (see [Things that bite](#things-that-bite)).

Shell variables used below:

```bash
export GH_HOST=github.com
REPO="<repo-name>"                       # e.g. eda, btp-dev-guidance
DEF_BRANCH=$(gh api "repos/sap-tutorials/$REPO" --jq '.default_branch')
CAP="https://tutorial-system-prod-tutorials-srv.cfapps.eu10-005.hana.ondemand.com"
```

**Secret hygiene:** `CONTENT_API_KEY` must never reach stdout, shell history, a file in the repo, or CI logs. Read it in-process from the credstore and pipe it to `gh secret set` on stdin. Do not `echo` it, do not pass it with `-b`/`--body` on the command line, and do not run any step under `set -x`.

---

## Step 1 - Pre-flight: HANA already holds the contributor credits

History compaction (Step 7) deletes the git record of who contributed. `TutorialContributors` / `TutorialMeta` in PROD HANA must already hold it for every slug.

```bash
curl -fsS "$CAP/content/contributor-hashes" | jq -r 'keys[]' | sort > hana-contrib-slugs.txt
gh api "repos/sap-tutorials/$REPO/contents/tutorials?ref=$DEF_BRANCH" \
  --jq '.[] | select(.type=="dir") | .name | ascii_downcase' | sort > repo-slugs.txt
comm -23 repo-slugs.txt hana-contrib-slugs.txt
```

`/content/contributor-hashes` is public-read and returns `{ "<slug>": "<hash>" }`. The `comm` output must be empty. Any slug listed is missing from HANA: run a slug rebuild first (`gh workflow run rebuild-content.yml --repo sap-tutorials/tutorials-ims --ref main -f slug=<slug>`, or `-f slugs="a,b,c"`) and re-check. This also guarantees each slug exists in PROD `Tutorials`, which Step 3 needs (answer publish returns 404 `tutorial_not_found` for a slug HANA has never seen).

**Rollback:** read-only step, nothing to undo.

## Step 2 - Repo secrets and squash-only settings

1. Set the two Actions secrets on `sap-tutorials/$REPO` that the PR workflow needs for the quiz-answer sync: `CAP_BASE_URL` (the `$CAP` value) and `CONTENT_API_KEY` (PROD key). Pipe the key on stdin:

   ```bash
   gh secret set CAP_BASE_URL -R "sap-tutorials/$REPO" --body "$CAP"
   # CONTENT_API_KEY: read in-process from the PROD credstore and pipe on stdin; never print it.
   <credstore-read-command> | gh secret set CONTENT_API_KEY -R "sap-tutorials/$REPO"
   ```

   The dispatch credential for the QA build needs no new secret if the repo already has `TUTORIALS_DISPATCH_TOKEN` (the PROD notify PAT) or the App variables (`USE_GITHUB_APP`, `TUTORIALS_APP_ID`, `TUTORIALS_APP_PRIVATE_KEY`). The template falls back in this order: App token, `TUTORIALS_POC_DISPATCH_TOKEN`, `TUTORIALS_DISPATCH_TOKEN`. Requirements: [github-app-setup.md](github-app-setup.md#pr-workflow-dispatch-single-repo) and [qa-channel-bootstrap.md](qa-channel-bootstrap.md).

2. Install `tutorial-pr.yml` and enforce Squash-only + auto-delete-head-branches. **Always pass `--repo=`**: `--only pr` otherwise installs the workflow into every non-Contribution repo in the org, including unmigrated ones. Dry-run is the default.

   ```bash
   export GITHUB_TOKEN=$(gh auth token)      # needs Contents:write and repo Administration on the target
   npx tsx scripts/install-notify-workflows.ts --only pr --repo="$REPO" --enforce-squash            # dry-run
   npx tsx scripts/install-notify-workflows.ts --only pr --repo="$REPO" --enforce-squash --execute
   ```

   `--enforce-squash` only takes effect together with `--only pr`. It PATCHes the repo to `allow_squash_merge=true`, `allow_merge_commit=false`, `allow_rebase_merge=false`, `delete_branch_on_merge=true`.

   > [!TIP]
   > **Hard merge gate for fork PRs (optional ruleset hardening, #3449):** `tutorial-pr.yml` includes the secret-free `Fork PR Guard (Block Cleartext rules.vr)` job, which fails with a red X on fork PRs containing cleartext `rules.vr` answers. To turn that red X into a hard merge block (so a maintainer cannot merge a failing fork PR), add `Fork PR Guard (Block Cleartext rules.vr)` as a required status check in the repository/org ruleset. Same-repo PRs mark this job `skipped`, which GitHub treats as passing for required checks.

   The org ruleset requires PRs on default branches, so the direct commit is rejected (409) and the installer falls back to a PR from branch `chore/1154-notify-workflow-refresh` (reported as `PR-OPENED` / `PR-UPDATED`). Either merge that PR, or close it and fold `tutorial-pr.yml` into the Step 3 migration PR (the file is identical). If the repo's `notify-tutorials-ims.yml` predates the `**.vr` path trigger, also run `--only prod --repo="$REPO"`; it reuses the same branch and PR.

**Verify:** `gh secret list -R "sap-tutorials/$REPO"` shows both names (never values); `gh api "repos/sap-tutorials/$REPO" --jq '{s:.allow_squash_merge,m:.allow_merge_commit,r:.allow_rebase_merge,d:.delete_branch_on_merge}'` returns `true/false/false/true`.

**Rollback:** fully reversible. `gh secret delete`, re-enable merge/rebase via `PATCH repos/sap-tutorials/$REPO`, and revert or delete the `tutorial-pr.yml` PR.

## Step 3 - Sync answers to HANA, sanitize `rules.vr`, optimize images (one PR)

1. Clone the public repo to a scratch directory (`/tmp/mig-$REPO`). The clone must be of `$DEF_BRANCH`.

2. Dry-run the migration CLI, then run it for real. It lists slugs from the public repo, fetches each `tutorials/<slug>/rules.vr` from `<REPO>-Contribution` (same `--branch` on both repos), runs `sanitizeRulesVr()` (`[x]` becomes `[ ]` + `@stored-in-ims`; text `###Match` becomes `@stored-in-ims`; `[CODECHECK_N] ###ReferenceSolution` becomes `@stored-in-ims`), pushes `validationRules` to `POST /content/publish-validation-rules`, AI specs to `POST /content/validate-answer-specs`, and CodeCheck specs to `POST /content/code-check-specs` **before** writing any file (failing fast on any HTTP error or skipped slug), and only writes into slug directories that exist in `--write-dir`. It also removes `rules.vr`, `**/rules.vr`, `/tutorials/**/rules.vr` lines from `.gitignore`.

   ```bash
   export GITHUB_TOKEN=$(gh auth token)      # must be able to read the private -Contribution repo
   # dry-run (no HANA writes, no files written)
   npx tsx scripts/migrate-single-repo-rules-vr.ts --repo="$REPO" --branch="$DEF_BRANCH" --dry-run
   # real run: CAP_BASE_URL and CONTENT_API_KEY must be in the process environment (from the credstore), never echoed
   npx tsx scripts/migrate-single-repo-rules-vr.ts --repo="$REPO" --branch="$DEF_BRANCH" \
     --push-hana --write-dir="/tmp/mig-$REPO"
   ```

   Other flags: `--slug=<slug>` (one tutorial), `--dry-run`. `--push-hana` fails fast if `CAP_BASE_URL` or `CONTENT_API_KEY` is unset. The summary line reports how many tutorials had `rules.vr`, how many had cleartext stripped, how many were pushed and written. The push is replace-per-slug and idempotent, and the existing HANA rules are the same content the prod build already published from `-Contribution`.

3. Put the two workflows in the working tree if Step 2 did not already merge them: copy `.github/workflows/tutorial-pr.yml.template` to `.github/workflows/tutorial-pr.yml` and `docs/authors/tutorial-repo-dispatch.yml` to `.github/workflows/notify-tutorials-ims.yml`.

4. Check that no cleartext answers remain and `rules.vr` is no longer ignored:

   ```bash
   ! grep -rnE '^\s*\[\s*x\s*\]' "/tmp/mig-$REPO/tutorials/" --include=rules.vr
   (cd "/tmp/mig-$REPO" && git check-ignore -v tutorials/*/rules.vr)   # must print nothing
   ```

   The grep only covers multiple-choice. Open one text/AI-judged `rules.vr` and confirm `###Match` is `@stored-in-ims`.

5. Compress images. This is **not scripted in the repo**; the pilot used an ad-hoc `sharp` script over `tutorials/**` with PNG `{ compressionLevel: 9, palette: true, quality: 85, effort: 8 }` and JPEG `{ quality: 82, mozjpeg: true }`, keeping a file only if it shrank by at least 5%. GIFs were left alone.

6. Commit to `chore/1729-single-repo-migration`, open a PR against `$DEF_BRANCH`, wait for the checks (`Tutorial PR` and any org-required checks), and **Squash and Merge**.

**Verify (HANA side):** every slug that has quiz rules is now in the rules hash feed.

```bash
curl -fsS "$CAP/content/validation-rule-hashes" | jq -r 'keys[]' | sort > hana-rule-slugs.txt
(cd "/tmp/mig-$REPO" && ls tutorials/*/rules.vr | awk -F/ '{print tolower($2)}' | sort) > local-rule-slugs.txt
comm -23 local-rule-slugs.txt hana-rule-slugs.txt
```

The `comm` output must be empty, except for a slug whose `rules.vr` has only `[AUTOAUTHOR_*]` / `[CODECHECK_N]` style directives and no questions (the CLI prints `0 rule(s)` for those).

**Rollback:** until the PR merges, close it and nothing in git changed. The HANA push is an idempotent re-publish of existing answers and can be repeated; `-Contribution` stays untouched and is still the source of truth until Step 5. After merge, revert the squash commit.

## Step 4 - Single-repo `AGENTS.md` and authoring skills

Once `.github/workflows/tutorial-pr.yml` is on the default branch:

```bash
bash scripts/sync-author-skills-to-repos.sh --repo "$REPO" --dry-run
bash scripts/sync-author-skills-to-repos.sh --repo "$REPO" --pr
```

The script auto-detects `kind=single-repo` by the presence of `tutorial-pr.yml` on the default branch, writes `AGENTS.md` from `.claude/skills/provision-tutorial-repo/templates/AGENTS.single-repo.md`, `CLAUDE.md`, and the skills `sap-tutorial-author`, `sap-tutorial-branching`, `sap-tutorial-freshness-upgrade`, `sap-blog-to-tutorial`, `sap-architecture-center-to-tutorial`, `sap-tutorial-author-onboarding`, and `sap-tutorial-quiz-and-grading` under `.claude/skills/`. It opens (or reuses) a PR from `chore/sync-author-skills`. Squash and Merge it.

**Verify:** the PR output says `kind=single-repo`; after merge, a re-run prints `All N files already match`.

**Rollback:** close or revert the PR; the files are documentation/skills only.

## Step 5 - Enable the repo in `tutorials-ims`

Add `'<REPO>'` to both lists (keep them identical):

1. `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` in `scripts/parsers/github.ts`
2. `SINGLE_REPO_DEFAULTS` in `srv/lib/tutorial-links.js`

Follow the normal flow: feature PR to `DEV`, DEV verification, promotion PR `DEV` to `main` (see [CLAUDE.md](https://github.com/sap-tutorials/tutorials-ims/blob/main/CLAUDE.md) "DEV-first development and promotion"). Effects:

- Build side: `fetchRulesVr()` tries the public repo first and falls back to `-Contribution`; contributor sidecars are published with `preserveExisting` (union with HANA) so credits survive history compaction. `rebuild-content.yml` reads `scripts/parsers/github.ts` from `main` at run time, so this needs no CF redeploy.
- Admin UI side: `tutorial-links.js` is `tutorials-srv` code, so the Lifecycle tab only drops the `-Contribution` link after a `tutorials-srv` deploy.

Alternative without a code change (for a trial): set env `SINGLE_REPO_RULES_VR_REPOS=<repo>` (or `*`) on the build workflow / backend.

**Order matters:** do this only after Step 3 has pushed the answers to HANA. An enabled repo whose public `rules.vr` is already sanitized relies on HANA holding the real `correctAnswer`.

**Verify:** after promotion, `gh workflow run rebuild-content.yml --repo sap-tutorials/tutorials-ims --ref main -f slug=<one-slug>`; the run log shows the `rules.vr` read from the public repo, and a quiz on the rebuilt `/tutorials/<slug>` still validates.

**Rollback:** revert the PR (or unset the env var). The build falls back to `-Contribution` for `rules.vr`, which keeps working as long as that repo still exists (archived repos stay readable).

## Step 6 - Prune stale branches, archive `<REPO>-Contribution`

1. Check for stranded work, in **both** repos:

   ```bash
   gh pr list -R "sap-tutorials/$REPO" --state open
   gh pr list -R "sap-tutorials/${REPO}-Contribution" --state open
   ```

   Open `-Contribution` PRs cannot be merged after archiving. Ask each author to re-open the change as a PR against `$REPO` after the fresh clone (Step 7), or land/close them first.

2. Delete stale merged/abandoned remote branches on `$REPO`, keeping only `$DEF_BRANCH`. Record the branch names and SHAs first (`gh api "repos/sap-tutorials/$REPO/branches" --paginate --jq '.[]|"\(.name) \(.commit.sha)"'`).

3. Archive the Contribution repo (**archive, do not delete**: the build still falls back to it, and it is the only copy of the pre-migration QA history):

   ```bash
   gh api -X PATCH "repos/sap-tutorials/${REPO}-Contribution" -F archived=true \
     -f description="ARCHIVED - Migrated to Single-Repo workflow in sap-tutorials/${REPO} (#1729)"
   ```

   Archived repos are skipped by QA discovery and by `install-notify-workflows.ts` (`classifyRepos` drops archived repos), so the legacy `notify-qa.yml` stops firing.

**Verify:** `gh api "repos/sap-tutorials/${REPO}-Contribution" --jq .archived` returns `true`.

**Rollback:** archive is reversible (`-F archived=false`). Deleted branches are recoverable only by recreating them from the SHAs you recorded.

## Step 7 - Compact history to one commit (and `master` to `main` for `Tutorials`)

This step **rewrites the default branch with a force push and is not reversible in practice**. Do it last, with the Org Admin elevation active, and only after Steps 1-6 are green.

1. Make a safety copy first: `git clone --mirror https://github.com/sap-tutorials/$REPO.git ../${REPO}-pre-compaction.git` and keep it until the post-migration checklist is done. (Recommended addition to the #1729 playbook.)

2. Fresh shallow clone, drop `.git`, re-init and force-push:

   ```bash
   git clone --depth 1 "https://github.com/sap-tutorials/$REPO.git" "/tmp/compact-$REPO" && cd "/tmp/compact-$REPO"
   rm -rf .git
   git init -b main
   git add -A
   git commit -m "chore: single-repo compacted baseline snapshot (#1729)"
   git remote add origin "https://github.com/sap-tutorials/${REPO}.git"
   git push --force origin main:main
   ```

   For `Tutorials` (default branch `master`): first rename with `gh api -X POST repos/sap-tutorials/Tutorials/branches/master/rename -f new_name=main`, then push the baseline. The notify templates already list `branches: [master, main]`, so the rename does not break them. Check anything outside this repo that hard-codes `master` for `Tutorials` (local clones, links, branch rulesets).

3. Verify with a fresh clone and a slug rebuild:

   ```bash
   git clone "https://github.com/sap-tutorials/$REPO.git" "/tmp/verify-$REPO"
   git -C "/tmp/verify-$REPO" rev-list --count HEAD        # 1
   du -sh "/tmp/verify-$REPO/.git" "/tmp/verify-$REPO"
   gh workflow run rebuild-content.yml --repo sap-tutorials/tutorials-ims --ref main -f slug=<one-slug-in-repo>
   ```

   Expect the force push to fire `notify-tutorials-ims.yml`. Its changed-slug step diffs `github.event.before..github.sha`, and `before` no longer exists in the new history, so that run may fail or fall back; watch it, and rely on the manual slug rebuild above (and a `-f mode=full` rebuild if you want everything re-published) rather than the automatic one. (Behaviour not verified against a live run.)

**Rollback:** only from your mirror clone (`git push --force` the old history back) or via GitHub support. Contributor credits are not at risk: HANA holds them (Step 1).

---

## Rollout order

Smallest repos first, `Tutorials` (default branch rename) last, SAGE extension release after pilot sign-off. The ordered list and per-repo status live in [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729). Migrate one repo at a time; both models coexist until the last one is done, so do not remove legacy instructions or `notify-qa.yml` from unmigrated repos.

How to tell which model a repo is on:

- The Admin Tutorials Lifecycle tab shows no `<repo>-Contribution` link for its tutorials.
- The repo has `.github/workflows/tutorial-pr.yml`.
- `<repo>-Contribution` is archived (read-only).

## Post-migration verification checklist

- [ ] **Fresh clone**: `git clone` is one commit and small (pilot: about 402 MB across two clones down to 37.7 MB, clone about 2.6 s). Authors must re-clone; old clones have unrelated history.
- [ ] **Slug rebuild**: `rebuild-content.yml -f slug=<slug>` is green and `/tutorials/<slug>` renders with images.
- [ ] **No answers in public HTML**: view source of a tutorial with a quiz; `<script id="tutorial-data">` has no `correctAnswer` / `correctAnswers`. A wrong answer returns `{"correct":false,...}` from `POST $CAP/content/validate-rule` (body `{"tutorialSlug","stepNumber","answers"}`; question ids look like `validate-<step>`), and the correct answer in the UI is accepted.
- [ ] **QA preview PR smoke test**: push a one-line markdown change on a branch **in the repo itself** (not a fork), open a PR. Within about 90 s the sticky comment (`<!-- tutorial-qa-preview -->`) lists `https://developers.sap.com/tutorials-qa/<slug>`; the page loads for a `Tutorials Author` user and shows the change. Close the PR without merging. Fork PRs get no preview by design.
- [ ] **Answer-sync smoke test**: on a throwaway branch, change one quiz answer; the PR workflow pushes a `chore(rules): sync quiz answers to HANA and strip cleartext (#1729)` commit as `sap-tutorials-bot` and the branch `rules.vr` shows `[ ]` + `@stored-in-ims`.
- [ ] **Admin Lifecycle tab**: open a tutorial from this repo in the Admin Tutorials app; Lifecycle shows source repo, QA preview, and live links, and **no** `-Contribution` link (needs the Step 5 `tutorials-srv` deploy).
- [ ] **Settings**: only Squash and Merge is offered on a PR; merged head branches auto-delete.
- [ ] **Skills/AGENTS**: `AGENTS.md` in the repo describes the single-repo flow.

## Things that bite

- **Never print secrets.** `CONTENT_API_KEY` goes credstore to `gh secret set` on stdin only. The migration CLI reads it from the environment; do not paste it on a command line.
- **Org-admin bypass for Step 7.** The default-branch ruleset blocks the force push for everyone but Org Admins; repo admins cannot bypass. Ask the maintainer to elevate right before Step 7 and drop it right after.
- **`Tutorials` is `master`.** Rename to `main` as part of Step 7. The other repos are already `main` (check with `$DEF_BRANCH`). `migrate-single-repo-rules-vr.ts` uses one `--branch` for both repos; if the public and Contribution default branches differ, run it per slug with the right branch or fix the branch first.
- **Open PRs in both repos.** `-Contribution` PRs die with the archive; PRs on the public repo are based on pre-compaction history and cannot be rebased onto the new baseline. Land or re-create them before Step 6/7 and announce a freeze window.
- **In-flight QA.** A QA build dispatched for an old `-Contribution` push may still be running or queued (QA rebuilds are serialized, `concurrency: rebuild-content-qa`). Let the queue drain before archiving. QA full rebuilds enumerate only non-archived `-Contribution` repos, so a migrated repo's slugs appear on `/tutorials-qa/` only through PR-driven slug-targeted builds (see [qa-channel-bootstrap.md](qa-channel-bootstrap.md#what-qa-discovery-enumerates)).
- **New (never-published) tutorials.** The answer sync and the migration CLI tolerate a 404 `tutorial_not_found` from the publish endpoints, because a slug that PROD HANA has not published yet has no `Tutorials` row. For such a slug the cleartext answer could be stripped without having been stored. Publish the tutorial once (so the slug exists) before relying on the sync, and re-check the answer on the QA preview. (Observed from the template and endpoint code; not live-tested.)
- **Bot commit on the PR branch.** After the sync commit, authors must `git pull` before pushing again. Cleartext answers can exist transiently in PR-branch history; squash-merge removes them from the default branch.
- **Fork PRs** get no QA preview and no answer sync (no secrets). A maintainer must push the contributor's change to a branch in the repo.
- **Admin Lifecycle link** only changes after a `tutorials-srv` deploy, not after the `main` promotion alone.
- **Image compression is manual** and rewrites many files in one PR. A PR over 20 changed slugs sends no QA dispatch (the PR workflow caps at 20 slugs), and the merge fires a broad PROD rebuild; check images afterwards.
- **SAGE single-repo support is merged but not yet in a release.** It landed in `developer-relations/sage-tutorial-extension` (PR #108, merged 2026-12-12); the latest published release when this was written (2.1.3) predates it. The server endpoints (`POST /author/hydrateRulesVr`, `POST /author/saveRulesVrAnswers` on `AuthorService` and `AuthorSageService`) are deployed. Until a release containing it is hosted on `/api-docs/sage/`, authors on a migrated repo edit `rules.vr` in the GitHub UI or an editor and use the PR flow. Cut and host a SAGE release before announcing a migrated repo to SAGE users.
- **Do not delete `<REPO>-Contribution`.** Archive it. The build falls back to it for `rules.vr` and contributor history until the repo is removed from every code path.

## Related

- [qa-channel-bootstrap.md](qa-channel-bootstrap.md) - QA infrastructure, both QA sources
- [notify-workflow-install.md](notify-workflow-install.md) - the installer and the three workflow templates
- [github-app-setup.md](github-app-setup.md) - App permissions for the PR dispatch
- [rebuild-content-workflow.md](rebuild-content-workflow.md) - `tutorial-qa-updated` payload and QA builds
- [content-rollback.md](content-rollback.md) - reverting a bad publish
- [Branch protection and pull requests (authors)](../../authors/branch-protection-and-pull-requests.md)
