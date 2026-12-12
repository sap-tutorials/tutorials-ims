# Installing the notify → rebuild workflows

> **Audience:** the `tutorials-ims` maintainer. This doc covers how the three
> "notify" workflows get installed into the org's other repos, how to add
> them to newly-created repos, and how the installer stays safe to re-run.

## What these workflows do

Workflows in *other* `sap-tutorials` repos fire `repository_dispatch` at
`tutorials-ims` to trigger content rebuilds:

| Workflow (in the other repo) | Installed into | Fires event | Consumed by |
| --- | --- | --- | --- |
| `.github/workflows/notify-tutorials-ims.yml` | every **tutorial source repo** (public, non-`-Contribution`), in both models | `tutorial-updated` | `rebuild-content.yml` (PROD content) |
| `.github/workflows/notify-qa.yml` | every **`*-Contribution` repo** (legacy dual-repo only) | `tutorial-qa-updated` | `rebuild-content-qa.yml` (QA preview) |
| `.github/workflows/tutorial-pr.yml` | every **migrated single-repo** public repo (`--only pr`, by hand per repo) | `tutorial-qa-updated` (with `source_repo` + `source_ref`) | `rebuild-content-qa.yml` (QA preview from the PR branch) |

Which templates a repo needs depends on its model (see
[single-repo-migration-runbook.md](single-repo-migration-runbook.md); live
rollout status in [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729)):

| Model | Public repo `<repo>` | `<repo>-Contribution` |
| --- | --- | --- |
| Legacy dual-repo (not yet migrated) | `notify-tutorials-ims.yml` | `notify-qa.yml` |
| Single-repo (migrated) | `notify-tutorials-ims.yml` + `tutorial-pr.yml` | archived; the installer skips it, `notify-qa.yml` is dormant |

Templates (source of truth, edit these):
- PROD: [`docs/authors/tutorial-repo-dispatch.yml`](../../authors/tutorial-repo-dispatch.yml)
- QA (legacy): [`.github/workflows/notify-qa.yml.template`](../../../.github/workflows/notify-qa.yml.template)
- PR QA preview + quiz-answer sync (single-repo): [`.github/workflows/tutorial-pr.yml.template`](../../../.github/workflows/tutorial-pr.yml.template)

All three authenticate via the `sap-tutorials-builder` GitHub App (installation
token) with a classic-PAT fallback — see [github-app-setup.md](github-app-setup.md).

## The installer

`scripts/install-notify-workflows.ts` (`npm run install-notify-workflows`)
discovers the org's repos live and classifies them: every non-archived,
non-fork, non-excluded repo whose name does **not** end in `-Contribution` is a
"source repo"; `*-Contribution` repos are the other class. The `--only` flag
picks which template goes to which class:

| `--only` | Template | Installed into |
| --- | --- | --- |
| `prod` | `notify-tutorials-ims.yml` | all source repos |
| `qa` | `notify-qa.yml` | all (non-archived) `*-Contribution` repos |
| `pr` | `tutorial-pr.yml` | all source repos |
| `both` (default) | PROD + QA templates | source repos / `-Contribution` repos |

> **`--only pr` does not know which repos are migrated.** The classifier works
> by name, so without `--repo=<name>` it would install `tutorial-pr.yml` into
> every source repo, including unmigrated ones. **Always pass `--repo=`** with
> `--only pr`. `--only pr` is also not part of `both`. `--repo=a,b` filters source
> repos by name and `*-Contribution` repos by name or base name.

### It is idempotent — safe to re-run any time

For each repo it GETs the existing workflow file and content-compares
(trailing-whitespace-insensitive) against the rendered template:

| Existing state | Action |
| --- | --- |
| file absent | **install** (create on default branch) |
| identical to template | **skip** — no write |
| differs from template | **update** (overwrite with prior sha) |

Re-running when everything is current commits **nothing**. So it's the single
command to run both for the first rollout and whenever repos are added or a
template changes.

### It is safe by default (dry-run)

```bash
npm run install-notify-workflows              # DRY-RUN: reports per-repo decision, writes nothing
npm run install-notify-workflows -- --execute # commits directly to each repo's default branch
npm run install-notify-workflows -- --only qa     # only the QA / *-Contribution set (legacy dual-repo)
npm run install-notify-workflows -- --only prod   # only the PROD / source-repo set
npm run install-notify-workflows -- --only pr --repo=<repo>                    # tutorial-pr.yml into one migrated repo
npm run install-notify-workflows -- --only pr --repo=<repo> --enforce-squash   # ...and enforce Squash-only settings
```

`--enforce-squash` is honoured only together with `--only pr`. With `--execute`
it PATCHes each matched repo to `allow_squash_merge=true`,
`allow_merge_commit=false`, `allow_rebase_merge=false`,
`delete_branch_on_merge=true` (dry-run only prints `would-enforce-squash-only`).
Repo-settings changes need repo Administration permission on the token, in
addition to Contents: write.

Auth: set `GITHUB_TOKEN` (or `TUTORIALS_GITHUB_TOKEN`) to a token with
**Contents: write** on the target repos. The App private key isn't used here —
this is an operator-run script; a PAT or `gh auth token` is simplest. Apply
mechanism is a **direct commit to the default branch** (no PR), per the #1154
rollout decision — merge-to-main on the *source* content is the review gate;
these notify workflows are infrastructure. Repos that require PRs (the org
ruleset does) are handled by the fallback below.

### Branch-protected repos: automatic PR fallback (#1333)

Some source repos have branch protection / rulesets that reject a direct commit
to the default branch (`409 Repository rule violations found — Changes must be
made through a pull request`). For those, `--execute` **falls back to PR mode
automatically** instead of erroring:

1. resolve the default-branch head sha,
2. create/reuse the feature branch `chore/1154-notify-workflow-refresh`
   (`422 already exists` → reuse),
3. compare the file already on that branch — skip the commit if it's current,
4. PUT the rendered template to the branch,
5. open a PR against the default branch (`422 already open` → reuse and surface
   the existing PR URL).

These land as a distinct outcome in the per-repo log and the summary tally —
`pr-opened` (new PR) / `pr-updated` (PR already open) — so a protected repo
delivered via PR is **not** counted as an `error`. Re-running when the PR branch
is already current opens/commits nothing (idempotent). Unprotected repos still
get the direct commit — unchanged. The maintainer merges the resulting PRs
(e.g. abap-core-development#2722, btp-dev-guidance#953, btp-foundation#2417 in
the manual 2026-07-27 catch-up that motivated this).

> **Dry-run doesn't reveal the PR path.** The 409 only surfaces on a real PUT,
> which dry-run never issues — so a branch-protected repo shows as
> `would-install` / `would-update` in dry-run and only flips to `PR-OPENED` /
> `PR-UPDATED` under `--execute`. This is expected.

## Adding the workflow to a NEW repo

Nothing special — discovery is live. When a new tutorial source repo or
`*-Contribution` repo is created:

```bash
npm run install-notify-workflows                 # dry-run: confirm the new repo shows "would-install"
npm run install-notify-workflows -- --execute    # install it (existing repos skip as no-ops)
```

The new repo is picked up automatically because the installer lists the org
every run. A brand-new repo created from the single-repo template additionally
needs `tutorial-pr.yml` (`--only pr --repo=<name>`); it never needs a
`-Contribution` twin or `notify-qa.yml`. Repos named in `EXCLUDED_REPOS` (`tutorials-ims`, `sandbox`,
`sandbox-Contribution`, `btp-onboarding`, `btp-onboarding-Contribution`, `.github`,
`tutorial-actions`, `tutorial-ci`) are always skipped; archived / disabled / fork repos
are ignored.

> **Enabling App auth per repo:** after the workflow file lands, set the repo
> variable `USE_GITHUB_APP=true` and add the `TUTORIALS_APP_ID` +
> `TUTORIALS_APP_PRIVATE_KEY` Actions secrets so the workflow mints an
> App token instead of the PAT fallback. Until then it uses the legacy PAT
> (`TUTORIALS_DISPATCH_TOKEN` for source repos, `TUTORIALS_POC_DISPATCH_TOKEN`
> for Contribution repos; `tutorial-pr.yml` tries `TUTORIALS_POC_DISPATCH_TOKEN`
> first, then `TUTORIALS_DISPATCH_TOKEN`). `tutorial-pr.yml` also needs the
> `CAP_BASE_URL` and `CONTENT_API_KEY` secrets for the quiz-answer sync (skipped
> with a log line when unset); see [qa-channel-bootstrap.md](qa-channel-bootstrap.md#step-5a-install-the-pr-qa-workflow-into-migrated-public-repos-single-repo).

## Environment routing (source repos)

The PROD template sends `client_payload.environment` (default `prod`, override
per-repo via a `REBUILD_ENVIRONMENT` repo variable). `rebuild-content.yml`
validates it against `dev|qa|prod` and defaults to `dev` when absent. A push to
a source repo's `main` therefore rebuilds the configured environment — branch
protection on that repo is the publish gate; no additional approval is layered
on (deliberate — see the "Trust model" comment in `rebuild-content.yml`).

## Action reference maintenance (#3211)

Remote Action and reusable-workflow references must use full commit SHAs, with
the release version retained in a comment. Docker actions must use a sha256
digest. Local actions remain relative paths. The static guard

```bash
node scripts/check-workflow-pins.cjs
```

parses all workflow YAML, the notify templates (`notify-qa.yml.template`,
`tutorial-pr.yml.template`, `docs/authors/tutorial-repo-dispatch.yml`), and local composite-action
definitions. It runs in the existing static-guards CI job and rejects tags,
branches, abbreviated SHAs, and unresolved expressions in references.

After its configuration reaches the default branch, Dependabot checks GitHub
Actions weekly and opens grouped PRs against `DEV`.
Review the upstream release and commit before merging a pin update. Dependabot
does not discover the notify templates in their current locations: when updating
checkout or create-github-app-token, copy the reviewed SHA and version comment
into every template that references them in the same PR. For major-version changes, review inputs and runner requirements as well.

After template changes merge, use the installer dry-run to inventory drift and
the intended source/Contribution repository scope (for `tutorial-pr.yml`, scope
with `--repo=` to the migrated repos). Deliver the changed references
through feature-branch PRs in those repositories and verify their default-branch
files after merge. The installer's `--execute` mode attempts direct default-branch
writes, so it is not the PR rollout mechanism. Keep `tutorials-ims` excluded;
the executable notify workflows were mistakenly installed here and removed by
`ce49f046f0b54b443dd056e149f465a2a42b2d0b` (PROD) and
`b15bbe7ddea4e7a947fb61e4ed34b6951c231a9e` (QA).

[Sentria issue #3211](https://github.com/sap-tutorials/tutorials-ims/issues/3211)
contains 26 CI-02 findings across 14 historical locations. Seven are in the QA
rebuild workflow, five in the removed notify workflows (maintained through the
templates above), and two in the badge redirect workflow added to `DEV` by
PR #3202. The same-major release tags were resolved in their owning repositories
on 2026-12-01. Pinning does not establish SAP Action approval; this issue lists
zero CI-08 findings. Track upstream rollout and main-branch promotion before
closing the issue.

## Future: scheduling

Currently the installer is run manually. If drift becomes a maintenance burden,
wrap it in a scheduled GitHub Actions workflow (weekly `--execute`) so new
repos are covered without anyone remembering. Not done yet — YAGNI until the
repo set churns enough to justify it.
