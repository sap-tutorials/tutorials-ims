# QA Channel Bootstrap

One-time setup procedure for the QA author-preview channel (`tutorials-srv-qa` + `tutorials-hana-qa` + `/tutorials-qa/*` route).

For day-to-day QA commands (`fetch-tutorials:qa`, `build:qa`, `publish-content:qa`, `qa:full`) see the Commands section in [CLAUDE.md](https://github.com/sap-tutorials/tutorials-ims/blob/main/CLAUDE.md). For QA-specific gotchas (cache marker, `hugo.qa.toml`, `CONTENT_API_KEY_QA`) see the Gotchas section there.

## Two QA sources (during the single-repo rollout)

Both feed the same `rebuild-content-qa.yml` workflow (event `tutorial-qa-updated`) and the same QA channel; they differ in who fires the dispatch and which repo/ref gets built. Repos are migrated one at a time ([#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729), [single-repo-migration-runbook.md](single-repo-migration-runbook.md)), so both are live until the last repo is migrated.

| | Legacy dual-repo (repos not yet migrated) | Single-repo (migrated repos) |
|---|---|---|
| QA source | private `<repo>-Contribution`, default branch | PR branch of the public `<repo>` |
| Dispatch sender | `notify-qa.yml` (installed in each `*-Contribution` repo, fires on push to `master`/`main`) | `tutorial-pr.yml` (installed in the public repo, fires on same-repo PRs touching `tutorials/**`) |
| Payload scope | `repo`, `slug`/`slugs`, `sha`, optional `deleted_slugs` | `repo`, `source_repo`, `sha`, `source_ref` (both = PR head SHA), `slug`/`slugs` |
| Dispatch token secret | `TUTORIALS_POC_DISPATCH_TOKEN` (or App token) | `TUTORIALS_POC_DISPATCH_TOKEN` or `TUTORIALS_DISPATCH_TOKEN` (or App token) |
| Set up by | Steps 2, 3, 5 below | Step 5a below + [single-repo-migration-runbook.md](single-repo-migration-runbook.md) |

Payload fields are documented in [rebuild-content-workflow.md](rebuild-content-workflow.md#qa-rebuilds-and-the-tutorial-qa-updated-payload).

### What QA discovery enumerates

`npm run fetch-tutorials:qa` (`--channel qa`) sets `ONLY_CONTRIBUTION_REPOS=true`, so `discoverFromGitHub()` / `discoverFromRest()` in `scripts/parsers/github.ts` list **only non-archived `*-Contribution` repos**. Consequences:

- A **full** QA rebuild (no slug) and the post-deploy QA build (`deploy-mta.cjs` Step 2.7) contain only the slugs of repos still in the legacy model. An archived `-Contribution` repo drops out; a migrated repo's tutorials do not appear in a full QA build.
- A migrated repo's slug appears on `/tutorials-qa/<slug>` through a **slug-targeted** build. The dispatch carries `source_repo` + `source_ref`; `applySourceOverride()` in `scripts/fetch-tutorials.ts` re-points that slug at the PR repo and head SHA (workflow env `TUTORIAL_SOURCE_REPO` = `source_repo` or else `repo`, `TUTORIAL_SOURCE_REF` = `source_ref` or else `sha`; legacy `notify-qa.yml` payloads therefore also pin a slug-targeted build to the pushed `-Contribution` commit). The override applies only when the channel is not `prod` **and** a slug filter is set; after stripping an optional `sap-tutorials/` prefix, repo names must match `[A-Za-z0-9._-]+` and refs `[A-Za-z0-9._/-]+`, otherwise it is ignored. If the slug is not in discovery, the override adds it from `source_repo`.
- Each PR dispatch overwrites that slug's QA page with the latest PR head, so QA shows the most recently built PR for a slug, not a merged state. After Squash and Merge, production publishes via `notify-tutorials-ims.yml`; the QA page keeps the last PR build until the next QA dispatch for that slug.

---

## Step 1: Set CI secrets in tutorials-ims

In tutorials-ims repo: `CONTENT_API_KEY_QA`, `CAP_SRV_URL_QA`, `TUTORIAL_FETCH_TOKEN`, `SMOKE_QA_TOKEN`.

```bash
gh secret set CONTENT_API_KEY_QA      -R sap-tutorials/tutorials-ims -b "<value>"
gh secret set CAP_SRV_URL_QA          -R sap-tutorials/tutorials-ims -b "https://tutorial-system-dev-tutorials-srv-qa.cfapps.eu10-005.hana.ondemand.com"
gh secret set TUTORIAL_FETCH_TOKEN    -R sap-tutorials/tutorials-ims -b "<value>"
gh secret set SMOKE_QA_TOKEN          -R sap-tutorials/tutorials-ims -b "<value>"
```

Also set the QA URL repo-level **variables** (not secrets) so the post-deploy smoke step can resolve QA endpoints. `qa-routes.test.ts` self-skips when these are absent — without them, security regressions on `tutorials-srv-qa` won't be caught in CI.

```bash
gh variable set APPROUTER_URL_QA -R sap-tutorials/tutorials-ims -b "https://<approuter-host>"
gh variable set SRV_URL_QA       -R sap-tutorials/tutorials-ims -b "https://tutorial-system-dev-tutorials-srv-qa.cfapps.eu10-005.hana.ondemand.com"
```

## Step 2: Generate the dispatch token (`TUTORIALS_POC_DISPATCH_TOKEN`)

Create a fine-grained PAT (or GitHub App installation token) on a maintainer account with the minimum scope:

- Repository access: `sap-tutorials/tutorials-ims` only.
- Permissions: `Contents: read`, `Metadata: read`, `Actions: write` (for `repository_dispatch`).

Save the token value securely; it must be set as a per-repo secret in EACH `*-Contribution` repo (Step 3, legacy dual-repo) and in each migrated public repo (Step 5a).

> The same App/PAT requirements apply to the single-repo PR workflow: the token must be able to send `repository_dispatch` to `sap-tutorials/tutorials-ims`. See [github-app-setup.md](github-app-setup.md#pr-workflow-dispatch-single-repo).

## Step 3: Distribute the dispatch token to every `-Contribution` repo (legacy dual-repo)

Applies to repos **not yet migrated**. Migrated repos use Step 5a. List the target `-Contribution` repos via the installer's dry-run (it prints
one line per repo it would touch; archived repos are skipped):

```bash
REPOS=$(npm run install-notify-workflows -- --only qa 2>/dev/null \
  | awk '/notify-qa.yml: would-/ {print $1}')

for r in $REPOS; do
  echo "Setting TUTORIALS_POC_DISPATCH_TOKEN in sap-tutorials/$r..."
  gh secret set TUTORIALS_POC_DISPATCH_TOKEN \
    -R "sap-tutorials/$r" \
    -b "<dispatch-token-value>"
done
```

Verify each repo:

```bash
for r in $REPOS; do
  gh secret list -R "sap-tutorials/$r" | grep TUTORIALS_POC_DISPATCH_TOKEN || echo "MISSING: $r"
done
```

Any `MISSING:` line is a bootstrap gap that must be resolved before the matching `notify-qa.yml` PR (from Task 22) is merged — without the secret, the dispatch step in that workflow will fail with a 401.

## Step 4: Local deploy

**Before `cd .deploy && mbt build`, you must build BOTH prod and QA Hugo:**

```bash
npm run build:all                                      # prod hugo → hugo/public/
npm run fetch-tutorials:qa && npm run build:qa         # QA hugo → hugo/public-qa/
```

Without the QA build, `static/qa/` will be empty after `mbt build` and `/tutorials-qa/*` routes will 404. The `.deploy/mta.yaml` approuter `commands` block copies `hugo/public-qa/.` into `static/qa/` (and strips the static `tutorials/` subfolder so the dynamic HANA-served content route wins).

```bash
cd .deploy
mbt build
cf deploy mta_archives/*.mtar -e ../deploy/dev.mtaext
```

Both `tutorials-srv` and `tutorials-srv-qa` apps should be healthy; HDI containers `tutorials-hana` and `tutorials-hana-qa` deployed.

## Step 5: Install the QA notify workflow into `-Contribution` repos (legacy dual-repo)

```bash
npm run install-notify-workflows -- --only qa            # dry-run: preview
npm run install-notify-workflows -- --only qa --execute  # commit to each repo
```

Idempotent — commits `notify-qa.yml` directly to each `-Contribution` repo's
default branch, skipping repos already up to date. Re-run any time (including
when new `-Contribution` repos are added). Full reference:
[notify-workflow-install.md](notify-workflow-install.md).

## Step 5a: Install the PR QA workflow into migrated public repos (single-repo)

Per migrated repo, as part of [single-repo-migration-runbook.md](single-repo-migration-runbook.md) Step 2. Always scope with `--repo`:

```bash
npm run install-notify-workflows -- --only pr --repo=<repo> --enforce-squash            # dry-run
npm run install-notify-workflows -- --only pr --repo=<repo> --enforce-squash --execute
```

This installs `.github/workflows/tutorial-pr.yml` (template `.github/workflows/tutorial-pr.yml.template`) and enforces Squash-only merges. Per-repo secrets (values never in git or logs):

| Secret / variable | Used for | Required |
|---|---|---|
| `CAP_BASE_URL`, `CONTENT_API_KEY` | pushing new quiz answers to HANA (`/content/publish-validation-rules`, `/content/validate-answer-specs`) | optional: when either is unset the answer-sync step is skipped, the QA preview still works |
| `TUTORIALS_POC_DISPATCH_TOKEN` or `TUTORIALS_DISPATCH_TOKEN` | `repository_dispatch` to `tutorials-ims` (tried in that order after the App token) | yes, unless the App path is enabled |
| `USE_GITHUB_APP=true` (variable) + `TUTORIALS_APP_ID` + `TUTORIALS_APP_PRIVATE_KEY` | App installation token scoped to `tutorials-ims` | alternative to the PATs |

The workflow runs only for PRs whose head is in the same repo (`head.repo.full_name == github.repository`); **fork PRs get no QA preview and no answer sync** because secrets are unavailable. It needs `contents: write` and `pull-requests: write` (commit the sanitized `rules.vr` back to the PR branch, post the sticky preview comment).

## Step 6: Manually trigger first QA rebuild

```bash
gh workflow run rebuild-content-qa.yml -f slug=
```

An empty `slug` is a full QA rebuild, which covers legacy `*-Contribution` repos only (see [What QA discovery enumerates](#what-qa-discovery-enumerates)). To refresh a single migrated-repo slug without a PR, a manual dispatch has no `source_repo`/`source_ref` inputs, so the slug will not be found in QA discovery; open a PR in the repo instead.

## Step 7: Sanity check

```bash
curl -H "Cookie: ${SESSION_COOKIE_QA}" https://${APPROUTER_URL}/tutorials-qa/<known-slug> | grep "QA preview"
```

Expect: yellow banner present in HTML.

For the single-repo path, open a PR on a migrated repo and confirm the sticky `<!-- tutorial-qa-preview -->` comment appears and its `/tutorials-qa/<slug>` link loads after about 90 seconds.

## Step 8: Assign role collection to first authors

Out-of-band via BTP cockpit: assign the **"Tutorials Author"** role collection (declared in `xs-security.json`, granting scope `$XSAPPNAME.Tutorial.Author`) to author user emails. Users must log out and back in for the new scope to appear in their JWT — until then, `/tutorials-qa/*` returns 403 even for assigned users. This applies to both QA sources: authors on migrated repos still need `Tutorial.Author` to open the preview link posted on their PR.

## Lint-Token Setup (PR 5 author observability)

The `branch-staleness` lint rule reads from AuthorService with the `Tutorial.Author` scope. The XSUAA service-broker client gets `Tutorial.Author` automatically via `xs-security.json`'s `oauth2-configuration.authorities` block, so the token mint is a single CF + curl pair:

1. **Read the deployed XSUAA service-broker key:**

   ```bash
   cf service-key tutorials-xsuaa tutorials-xsuaa-key
   ```
   Reuse the existing key, or create a fresh one with `cf create-service-key tutorials-xsuaa <key-name>`. Read the `clientid`, `clientsecret`, and `url` fields from the output.
2. **Exchange for a bearer token** via the XSUAA `/oauth/token` endpoint with `grant_type=client_credentials`:

   ```bash
   curl -s -X POST "$XSUAA_URL/oauth/token" \
     -u "$CLIENTID:$CLIENTSECRET" \
     -d 'grant_type=client_credentials' \
     -H 'Content-Type: application/x-www-form-urlencoded' \
     | jq -r '.access_token'
   ```
   The token's `scope` array must include `<xsappname>.Tutorial.Author` — verify by base64-decoding the JWT payload (the `.` separator's middle segment).
3. **Store as the GitHub Actions secret** `TUTORIAL_AUTHOR_TOKEN`:

   ```bash
   gh secret set TUTORIAL_AUTHOR_TOKEN --repo sap-tutorials/tutorials-ims --body "$TOKEN"
   ```

No separate CI service-user / role-collection grant is required — the SB client gets `Tutorial.Author` directly from the XSUAA `authorities` declaration. (The "Tutorials Author" role collection is still needed for human authors who preview QA tutorials at `/tutorials-qa/*`; that flow is unchanged.)

**Token rotation note (v1):** XSUAA client-credentials tokens typically expire after ~12 hours. The v1 release path is `workflow_dispatch` only — when the operator manually kicks off the workflow, they refresh the token first. Cron-triggered runs may find the token expired; in that case the staleness rule silently skips, which is fine because findings are non-blocking notices. A v2 follow-up could add a token-refresh step to the workflow.

The rule skips silently when the token is missing or expired, so this is a soft-deploy step — the lint stays green throughout rollout.
