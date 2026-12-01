# Installing the notify → rebuild workflows

> **Audience:** the `tutorials-ims` maintainer. This doc covers how the two
> "notify" workflows get installed into the org's other repos, how to add
> them to newly-created repos, and how the installer stays safe to re-run.

## What these workflows do

Two workflows in *other* `sap-tutorials` repos fire `repository_dispatch` at
`tutorials-ims` to trigger content rebuilds:

| Workflow (in the other repo) | Installed into | Fires event | Consumed by |
| --- | --- | --- | --- |
| `.github/workflows/notify-tutorials-ims.yml` | every **tutorial source repo** | `tutorial-updated` | `rebuild-content.yml` (PROD content) |
| `.github/workflows/notify-qa.yml` | every **`*-Contribution` repo** | `tutorial-qa-updated` | `rebuild-content-qa.yml` (QA preview) |

Templates (source of truth, edit these):
- PROD: [`docs/authors/tutorial-repo-dispatch.yml`](../../authors/tutorial-repo-dispatch.yml)
- QA: [`.github/workflows/notify-qa.yml.template`](../../../.github/workflows/notify-qa.yml.template)

Both authenticate via the `sap-tutorials-builder` GitHub App (installation
token) with a classic-PAT fallback — see [github-app-setup.md](github-app-setup.md).

## The installer

`scripts/install-notify-workflows.ts` (`npm run install-notify-workflows`)
discovers the org's repos live, classifies them (source vs `*-Contribution`),
and installs the right template into each.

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
npm run install-notify-workflows -- --only qa     # only the QA / *-Contribution set
npm run install-notify-workflows -- --only prod   # only the PROD / source-repo set
```

Auth: set `GITHUB_TOKEN` (or `TUTORIALS_GITHUB_TOKEN`) to a token with
**Contents: write** on the target repos. The App private key isn't used here —
this is an operator-run script; a PAT or `gh auth token` is simplest. Apply
mechanism is a **direct commit to the default branch** (no PR), per the #1154
rollout decision — merge-to-main on the *source* content is the review gate;
these notify workflows are infrastructure.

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
every run. Repos named in `EXCLUDED_REPOS` (`tutorials-ims`, `sandbox`,
`sandbox-Contribution`) are always skipped; archived / disabled / fork repos
are ignored.

> **Enabling App auth per repo:** after the workflow file lands, set the repo
> variable `USE_GITHUB_APP=true` and add the `TUTORIALS_APP_ID` +
> `TUTORIALS_APP_PRIVATE_KEY` Actions secrets so the notify workflow mints an
> App token instead of the PAT fallback. Until then it uses the legacy PAT
> (`TUTORIALS_DISPATCH_TOKEN` for source repos, `TUTORIALS_POC_DISPATCH_TOKEN`
> for Contribution repos).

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

parses all workflow YAML, both notify templates, and local composite-action
definitions. It runs in the existing static-guards CI job and rejects tags,
branches, abbreviated SHAs, and unresolved expressions in references.

After its configuration reaches the default branch, Dependabot checks GitHub
Actions weekly and opens grouped PRs against `DEV`.
Review the upstream release and commit before merging a pin update. Dependabot
does not discover the notify templates in their current locations: when updating
checkout or create-github-app-token, copy the reviewed SHA and version comment
into both templates in the same PR. Also review the QA template's
`peter-evans/repository-dispatch` release during that weekly maintenance; resolve
its release tag in the owning repository and pin the resulting full commit SHA.
For major-version changes, review inputs and runner requirements as well.

After template changes merge, use the installer dry-run to inventory drift and
the intended source/Contribution repository scope. Deliver the changed references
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
