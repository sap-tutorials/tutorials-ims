# GitHub App Setup — `sap-tutorials-builder`

> **Audience:** the SAP GitHub org admin who owns `https://github.com/sap-tutorials`, and the `tutorials-ims` repo maintainer who will set the Actions secrets and flip the activation variable. This doc is intentionally short and copy-pasteable.

For the *why* behind this change, see [`github-app-migration.md`](../../historic/github-app-migration.md). The short version: replace a long-lived classic PAT (which expires under SAP rotation policy and is tied to one human) with a GitHub App that mints a fresh 1-hour token per workflow run.

## What this changes operationally

- Today: `tutorials-ims` runs `npm run fetch-tutorials` in CI using the `TUTORIALS_GITHUB_TOKEN` secret (a classic PAT). When the PAT expires, the build breaks until someone with access regenerates and re-pastes it.
- After: the workflow asks GitHub for a short-lived installation token at the start of each run. Nothing to rotate.

## What's already in the repo

The workflow change is already merged (see `.github/workflows/rebuild-content.yml`):

- A `Generate GitHub App token` step gated on the **repo variable** `USE_GITHUB_APP == 'true'`.
- The `Fetch tutorials` step picks `steps.app-token.outputs.token || secrets.TUTORIALS_GITHUB_TOKEN`.

So:
- Until the org admin completes setup → the variable stays unset → step is skipped → PAT continues to be used.
- Once secrets + variable are in place → App token is used automatically.
- To roll back at any time → set the variable to anything other than `true` (or delete it).

No code changes required in `scripts/parsers/github.ts`. Installation tokens are standard Bearer tokens.

---

## Part 1 — Org admin steps (sap-tutorials)

These run once. Estimated time: 15 minutes.

### 1.1 Register the App

1. Go to **https://github.com/organizations/sap-tutorials/settings/apps/new**
2. Fill in:
   - **GitHub App name:** `sap-tutorials-builder`
   - **Homepage URL:** `https://github.com/sap-tutorials/tutorials-ims` (or wherever the repo lives)
   - **Webhook → Active:** **uncheck** (we don't consume events)
   - **Repository permissions:**
     - `Contents`: **Read-only** (Phase 3 note: bump to **Read and write** only if you migrate `TUTORIALS_POC_DISPATCH_TOKEN` — needed for `repository_dispatch`)
     - `Metadata`: **Read-only** (auto-selected)
     - `Actions`: **Read and write** (runtime `workflow_dispatch` from the CAP app — Phase 2)
     - `Issues`: **Read and write** (#2384 — lets the QA rebuild file a per-tutorial "source error" issue on the triggering source repo (`-Contribution` for legacy dual-repo, the public repo for single-repo PR builds), assigned to / @-mentioning the author, when a tutorial's markdown is missing/misnamed. The default job `GITHUB_TOKEN` is scoped to `tutorials-ims` only and **cannot** write issues cross-repo, so this must come from the App.)
     - everything else: **No access**
   - **Organization permissions:** all No access
   - **Account permissions:** all No access
   - **Where can this GitHub App be installed?** Only on this account
3. Click **Create GitHub App**.

### 1.2 Generate a private key

On the App's settings page, scroll to **Private keys** → **Generate a private key**. A `.pem` file downloads automatically. **Save this file** — you'll paste its contents into a repo secret in Part 2. The key cannot be recovered later; if lost, generate a new one and rotate.

### 1.3 Note the App ID

At the top of the App's settings page: **App ID:** `XXXXXXX`. Copy this number.

### 1.4 Install the App on the org

1. On the App settings page, left sidebar → **Install App**.
2. Click **Install** next to `sap-tutorials`.
3. Choose either:
   - **All repositories** (simpler; covers public tutorials + private `*-Contribution` repos automatically as new ones are added), **or**
   - **Only select repositories** → pick every public tutorial repo plus every `*-Contribution` private repo that is still in use (legacy dual-repo). Migrated single-repo topics only need their public repo.
4. Click **Install**.
5. After installation, the URL contains `/installations/<INSTALLATION_ID>`. Copy this number.

### 1.5 Hand off to the repo maintainer

Send to whoever owns `tutorials-ims` Actions secrets:

- **App ID** (the number from 1.3)
- **The full contents of the `.pem` file** from 1.2 — paste between `-----BEGIN RSA PRIVATE KEY-----` and `-----END RSA PRIVATE KEY-----` inclusive
- **Installation ID** (the number from 1.4)

Use a secure channel (e.g. SAP password vault, encrypted email, in-person). Treat the private key like any other credential — anyone with it can mint tokens with the App's permissions.

---

## Part 2 — Repo maintainer steps (tutorials-ims)

### 2.1 GitHub Actions OIDC (Workload Federation) — current default

All five `tutorials-ims` workflows (`content-drift-check.yml`, `rebuild-content.yml`, `rebuild-content-qa.yml`, `retire-btp-onboarding.yml`, and `security-txt-drift.yml`) authenticate via keyless **GitHub Actions OIDC** (`actions/create-github-app-token@v3.5.0`+) rather than storing `TUTORIALS_APP_PRIVATE_KEY` in `tutorials-ims` Actions secrets:

1. **Workload federation policies on `sap-tutorials-builder`** (`https://github.com/organizations/sap-tutorials/settings/apps/sap-tutorials-builder` → **Credentials** → **Workload federation**):
   - Issuer: `https://token.actions.githubusercontent.com`
   - Audience: `https://github.com/login/oauth`
   - Repository: `sap-tutorials/tutorials-ims`
   - One policy per `(workflow file, branch)` pair (`DEV` and `main`) for each workflow that mints an App token. Untrusted feature branches are rejected with `HTTP 401: Federated credential authentication failed`.
2. **Repository variables** (`Settings` → `Secrets and variables` → `Actions` → **Variables**):

| Name | Value |
|---|---|
| `TUTORIALS_APP_CLIENT_ID` | `Iv23liDSGThl5z20wQbt` (public Client ID from App settings; OIDC rejects legacy numeric `app-id`) |
| `USE_GITHUB_APP` | `true` |

3. **Workflow requirements:**
   - Each job that calls `actions/create-github-app-token` must grant `permissions: { id-token: write }`. Workflows that also trigger on `pull_request` (e.g. `security-txt-drift.yml`) isolate OIDC minting into a separate job gated on `github.event_name != 'pull_request'` so PR jobs never receive `id-token: write`.
   - Each workflow scopes its minted token via explicit `permission-*` inputs (e.g. `permission-contents: read`, `permission-metadata: read`; `permission-issues: write` only where cross-repo issues are filed; `permission-contents: write` + `permission-pull-requests: write` + `repositories: tutorials-ims` for `security-txt-drift.yml`).

> **Runtime boundary:** The CAP backend (`tutorials-srv`, `tutorials-srv-qa`) and approuter run on SAP BTP Cloud Foundry outside GitHub Actions and cannot use GitHub Actions OIDC. Keep `TUTORIALS_APP_ID`, `TUTORIALS_APP_INSTALLATION_ID`, and `TUTORIALS_APP_PRIVATE_KEY` in the **BTP Credential Store** (Part 3 & Part 6). The legacy `tutorials-ims` Actions secrets (`TUTORIALS_APP_PRIVATE_KEY`, `TUTORIALS_APP_ID`, `TUTORIALS_APP_INSTALLATION_ID`) have been retired.

### 2.2 Source-repo templates (`v3.5.0` OIDC-ready + transitional private-key fallback)

The three distributed source-repo workflow templates (`docs/authors/tutorial-repo-dispatch.yml`, `.github/workflows/notify-qa.yml.template`, and `.github/workflows/tutorial-pr.yml.template`) all pin `actions/create-github-app-token@v3.5.0`, grant `id-token: write`, default `client-id` to `Iv23liDSGThl5z20wQbt` (overridable via `vars.TUTORIALS_APP_CLIENT_ID`), and scope minted tokens to `repositories: tutorials-ims`, `permission-contents: write`, and `permission-metadata: read`. All 44 existing workflows across the 21 PROD source repos, 6 `-Contribution` repos, and 17 single-repo migrated repos have been updated to these templates.

> **GitHub Workload Federation Preview limit (10 policies per App):** GitHub currently enforces a hard cap of **10 trust policies per GitHub App** (`HTTP 422: "You can only have 10 trust policies"`). `sap-tutorials-builder` uses all 10 slots for the 5 `tutorials-ims` workflows × 2 branches (`DEV` and `main`). Until GitHub raises that limit or adds org-level / wildcard repository matching at GA, source-repo workflows cannot add per-repo policies on `sap-tutorials-builder` and remain on the `TUTORIALS_APP_PRIVATE_KEY` (or PAT) fallback while still benefiting from `v3.5.0` and least-privilege `permission-*` scoping. Once GitHub lifts the cap, adding the policy and deleting `TUTORIALS_APP_PRIVATE_KEY` from each source repo switches them to keyless OIDC automatically with no workflow edits.

- **Push-on-default-branch workflows (`notify-tutorials-ims.yml` and `notify-qa.yml`):** OIDC-ready in workflow YAML; awaiting the Workload Federation policy-cap increase or org/wildcard repository support. While `TUTORIALS_APP_PRIVATE_KEY` is populated, `v3.5.0` transparently uses private-key auth.
- **PR-triggered workflow (`tutorial-pr.yml`):** Runs on `pull_request` (same-repo branches only — never forks), where GitHub emits `ref: refs/pull/<n>/merge`. GitHub's Workload Federation preview UI also requires a fixed branch name, so `tutorial-pr.yml` remains on `TUTORIALS_APP_PRIVATE_KEY` (or PAT fallback) until GitHub supports both higher policy limits / wildcard repos and `pull_request` base-branch matching.

Legacy private-key Actions secrets (only needed on source repos not yet using OIDC):

| Name | Value |
|---|---|
| `TUTORIALS_APP_PRIVATE_KEY` | Full `.pem` contents from 1.2 (including BEGIN/END lines); omit for OIDC |

> `actions/create-github-app-token@v3.5.0` resolves the installation ID from `client-id` + `owner` automatically and defaults `client-id` to `Iv23liDSGThl5z20wQbt`, so neither `TUTORIALS_APP_ID` nor `TUTORIALS_APP_INSTALLATION_ID` is needed in source repos.

### 2.3 Verify with a manual run

1. Go to **Actions** → **Rebuild Content** → **Run workflow**.
2. Choose `dev`, leave `slug` empty.
3. Watch the run. You should see:
   - `Generate GitHub App token` step: ✅ **runs** (was previously skipped)
   - `Fetch tutorials` step: ✅ uses the App token (no observable difference in output)
4. If the run succeeds end-to-end, the migration is complete.

### 2.4 Cleanup (after one successful unattended run)

Once you've confirmed at least one scheduled or dispatch-triggered run works without manual help:

1. Delete the `TUTORIALS_GITHUB_TOKEN` repo secret.
2. Revoke the underlying classic PAT in the source account's developer settings (so it can't be used elsewhere by accident).

> Keep the `TUTORIALS_GITHUB_TOKEN` secret for at least one full successful run cycle before deleting. It's the rollback path if the App turns out to have a permission gap.

---

## Part 3 — Runtime activation (Phase 2)

The CAP app (`tutorials-srv`) mints its own installation token via
`srv/lib/github-app-token.js` for the rebuild dispatcher and the two fetch
crons. This needs the App secrets in the **BTP Credential Store** (not just
GitHub Actions) plus a runtime flag.

### 3.1 Load the App secrets into the Credential Store

At `/admin-ui/#secrets-display` on the target env's approuter, set values for
the three registry rows (seeded by `scripts/seed-secrets.cjs`):

| Alias | Value |
|---|---|
| `TUTORIALS_APP_ID` | App ID from 1.3 |
| `TUTORIALS_APP_INSTALLATION_ID` | Installation ID from 1.4 |
| `TUTORIALS_APP_PRIVATE_KEY` | Full `.pem` contents from 1.2 (multi-line, incl. BEGIN/END) |

### 3.2 Flip the runtime flag

```bash
cf set-env tutorials-srv USE_GITHUB_APP true && cf restart tutorials-srv
```

Verify: trigger an admin save (fires a debounced `workflow_dispatch`) and
confirm `rebuild-content` ran; check srv logs for `[github-app-token]` warnings
(none expected on success). Roll back with `cf set-env tutorials-srv USE_GITHUB_APP false && cf restart tutorials-srv` — the PAT path resumes.

## Part 4 — Contribution-repo migration (Phase 3) (legacy dual-repo)

Applies to topics **not yet migrated** to single-repo authoring (#1729). Each `*-Contribution` repo fires `repository_dispatch` at `tutorials-ims` via
`notify-qa.yml`. To migrate off `TUTORIALS_POC_DISPATCH_TOKEN`:

1. Ensure the App is **installed on the Contribution repo** and holds
   **Contents: write** on `tutorials-ims` (dispatch permission).
2. Add `TUTORIALS_APP_ID` + `TUTORIALS_APP_PRIVATE_KEY` Actions secrets to the
   Contribution repo.
3. Set repo variable `USE_GITHUB_APP=true` on the Contribution repo.
4. Push a tutorial change; confirm a `tutorial-qa-updated` dispatch reaches
   `tutorials-ims`.
5. After a clean run, delete `TUTORIALS_POC_DISPATCH_TOKEN` from that repo.

Roll out per-repo; each is independent.

### PR workflow dispatch (single-repo)

Migrated repos replace `notify-qa.yml` with `.github/workflows/tutorial-pr.yml`
(template [`.github/workflows/tutorial-pr.yml.template`](../../../.github/workflows/tutorial-pr.yml.template)).
It fires `tutorial-qa-updated` at `tutorials-ims` from the **public** repo on
same-repo pull requests, so the same credential rules apply, but on the public
repo instead of `*-Contribution`:

| Need | Where | Detail |
|---|---|---|
| Dispatch credential | public repo Actions secrets/variables | Preferred: repo variable `USE_GITHUB_APP=true` plus `TUTORIALS_APP_ID` + `TUTORIALS_APP_PRIVATE_KEY` secrets. The template also accepts `vars.TUTORIALS_DISPATCH_APP_ID` / `secrets.TUTORIALS_DISPATCH_APP_PRIVATE_KEY` and has a built-in default App ID. The minted token is scoped to the `tutorials-ims` repository (`repositories: tutorials-ims`). The mint step is `continue-on-error`, so a failure silently falls through to the PAT. |
| PAT fallback | public repo Actions secrets | `TUTORIALS_POC_DISPATCH_TOKEN`, then `TUTORIALS_DISPATCH_TOKEN` (first non-empty wins). Needs write access to `tutorials-ims` for `repository_dispatch`, same as the PROD notify PAT ([github-dispatch-pat-rotation.md](github-dispatch-pat-rotation.md)). |
| App permission | App settings | **Contents: Read and write** on `tutorials-ims` (what `repository_dispatch` requires). No new App permission was added for the PR flow. |
| App installation | org installation | Must include the migrated public repo (it already does under "All repositories"; with a selected-repo installation add the repo). |
| Workflow token | set in the workflow file | `permissions: contents: write, pull-requests: write` on the job `GITHUB_TOKEN`: used to push the sanitized `rules.vr` commit to the PR branch (as `sap-tutorials-bot`) and to create/update the sticky preview comment. The repo's Actions settings must allow workflow `GITHUB_TOKEN` write permissions. |
| Quiz-answer sync | public repo Actions secrets | `CAP_BASE_URL` + `CONTENT_API_KEY` (the PROD srv URL and content API key). Not an App concern; when unset the sync is skipped and the preview still builds. |

Limits: the workflow runs only for PRs from branches in the same repository
(`head.repo.full_name == github.repository`); fork PRs have no secrets and
get no dispatch or preview. It sends a dispatch only when the PR changes 1 to
20 tutorials with valid lowercase slugs; with more, or an invalid directory name,
the PR still gets the answer sync but no QA build.

Verify: open a PR in the migrated repo and confirm a `Rebuild Content (QA)` run
appears in `tutorials-ims` Actions with the payload's `source_repo` set. Roll
back the credential the same way as the Phase 3 steps above.

## Part 5 — Grant Issues:RW for per-tutorial source-error issues (#2384)

When a slug-targeted QA rebuild can't fetch a tutorial's source markdown
(missing/misnamed file — e.g. `tutorials/<slug>/architecture.md` instead of the
required `<slug>.md`), `rebuild-content-qa.yml` **skips that slug, keeps the job
green**, and files a per-tutorial issue on the **triggering source repo**
(the `*-Contribution` repo for legacy dual-repo pushes; the public repo named in the
payload's `repo` for PR-driven single-repo builds),
assigned to / @-mentioning the tutorial's author. That cross-repo issue
write needs the App to hold **Issues: Read and write** — the default job
`GITHUB_TOKEN` is scoped to `tutorials-ims` only.

For an **already-registered** App (the usual case — the App exists from Parts
1–4), granting a new permission is a two-step manual action by an org owner:

1. App settings → **Permissions & events** → **Repository permissions** →
   set `Issues` to **Read and write** → **Save changes**.
2. GitHub then marks the change *pending* on every installation. **Re-accept**
   it: org → **Settings → GitHub Apps → `sap-tutorials-builder` → Review
   request**, and approve the new Issues permission. Until this is accepted the
   installation token still lacks Issues — the workflow step self-warns and the
   job stays green, but no author issue is filed.

The App installation must already cover the source repos (Part 1.4 /
Part 4 install "All repositories" or the specific repos). No token
or secret changes are needed — the workflow files the issue with the existing
`TUTORIALS_APP_*` token, gated on `vars.USE_GITHUB_APP == 'true'`.

**Verify:** re-trigger a QA rebuild for a deliberately-misnamed slug (or wait for
a real one). Expect the job to succeed with a `⚠️ Skipped (author source error)`
line in the run summary, and a `tutorial-source-error`-labelled issue on the
source repo. If no issue appears, confirm the Issues permission was *accepted*
(step 2) and `USE_GITHUB_APP=true`.

---

## Part 6 — Runtime image and attachment authentication (#3217)

Backend ingestion/publication warming, `/content/image-source` store-miss
self-healing, and the approuter `/img-cdn` GitHub fallback now use the same
installation-token engine. Attachments share that fetcher and policy. Stored
originals remain the first source; public GitHub requests remain anonymous.
App credentials are resolved only after an anonymous raw GitHub request returns
404. A missing public file can also trigger that retry and remains a 404.

### Repository coverage and reduced permissions

Reuse `TUTORIALS_APP_ID`, `TUTORIALS_APP_INSTALLATION_ID`, and
`TUTORIALS_APP_PRIVATE_KEY` in the target environment's Credential Store. The
main backend, QA backend, and approuter already bind `tutorials-credstore`;
GitHub Actions secrets alone do not configure these runtime processes.

The installation must cover each tutorial repository and each private
`*-Contribution` repository (legacy dual-repo only; archived after migration) whose assets are served. With a selected-repository
installation, add new Contribution repositories before their first QA publish.
With an all-repositories installation, new repositories are covered automatically.
Image tokens are still restricted to **one source repository per token** through
the exchange's `repositories` field, with `permissions: { contents: "read" }`.
Metadata read is implicit; the builder App's Actions/Issues/Contents write
permissions are not inherited by image tokens. Builder/dispatcher tokens and
tokens for other image repositories have separate cache entries.
Image credential callbacks remain tracked through signing/exchange body
completion. The builder's `githubTokenSnapshot()` covers its own token holders;
the separate image-token cache and image-body consumers are outside that
snapshot. Neither snapshot nor a successful image request proves full
credential-rotation readiness or that all image-token holders have drained.

Only HTTPS `raw.githubusercontent.com` URLs for `IMG_GITHUB_OWNER` (default
`sap-tutorials`) receive authentication. Host/DNS/redirect allowlists and the
existing 429/5xx retries remain enforced by the fetchers. The token-exchange
request rejects redirects and has a 15-second timeout. Diagnostics report
authentication/exchange status without printing tokens, keys, or API bodies.

### Rollout and explicit PAT rollback

`IMG_GITHUB_AUTH_MODE` is independent of the builder's `USE_GITHUB_APP` flag:

| Mode | Behavior after anonymous 404 |
| --- | --- |
| `app` (default) | Use a read-only App token; App failure returns the upstream error without resolving an image PAT. |
| `app-with-pat-fallback` | Try the App; if minting fails, explicitly permit `TUTORIALS_GITHUB_TOKEN` as a temporary fallback. |
| `pat` | Explicit rollback: resolve the image PAT without reading App credentials. |

The base MTA sets `app` and `IMG_GITHUB_OWNER` for `tutorials-srv`,
`tutorials-srv-qa`, and `tutorials-approuter`. Override the properties for those
modules in the target `deploy/<env>.mtaext` for a staged rollout or rollback.
Keep credentials in Credential Store. A manual CF environment override does
not survive a subsequent MTA deployment. An invalid mode fails without
resolving credentials.

### Renewal and key rotation

Tokens refresh **five minutes before GitHub's `expires_at`**. Concurrent
requests for the same repository coalesce into one credential lookup/exchange;
expired tokens are never reused after refresh failure. Missing/invalid/already
expiring token responses are rejected. Caches are process-local and bounded.

Saving/rotating/clearing an App credential through the admin secrets UI
invalidates all token scopes in that backend immediately. An exchange already
in flight cannot repopulate the invalidated cache. Other backend instances and
the approuter compare the resolved credentials on every authenticated request,
so they stop reusing old-key tokens after their secret cache expires (up to
five minutes), rather than waiting for the token's hour-long lifetime. Allow
that convergence window before revoking the previous App key; for immediate
convergence, restart the affected processes under the deployment runbook.

### Packaging and acceptance proof

Run `npm run prebuild:shared-bundle`, then
`node scripts/check-image-github-app-packaging.cjs`. The build copies the
canonical `packages/core/github-app-token.cjs` engine beside main/QA shared
bundles and into `approuter/lib/`; the backend core/content ESM bundles also
include it. The approuter build runs the parity/load guard before packaging.
No runtime import reaches outside the deployed approuter or requires a
workspace package there. No additional npm dependency is introduced.

Before an authorized rollout, run the scoped token/fetch/ingest/source tests.
Live acceptance requires explicit environment and write scope authorization
because a previously unstored image read can populate the image store:

1. Confirm installation coverage and `app` mode in all three target modules,
   with no image PAT configured. Choose an existing private Contribution asset
   whose exact source URL has no stored original or cached variant.
2. Read it through the target backend's `/content/image-source?u=<encoded-url>`.
   Confirm successful bytes and `X-Content-Source: image-store`; repeat and
   verify the store path needs no new upstream authentication.
3. Independently test approuter GitHub fallback with another unstored private
   asset and a controlled store-unavailable response (or a temporary
   `IMG_CDN_SOURCE=github` override on the authorized target). Confirm
   `/img-cdn` succeeds, then restore store-first delivery and confirm stored
   delivery after the existing healer completes. The fallback must be exercised
   independently because successful backend self-healing bypasses it.
4. Repeat with another uncached URL in the same repository after at least
   55 minutes, verifying a fresh token exchange and success without a PAT.
   Public production images must still succeed anonymously/on store hits;
   a deliberately missing source must remain an error.
5. After successful live renewal/coverage proof, retire the **runtime image**
   PAT dependency. Audit other workflows, fetch jobs, and rollback users before
   removing/revoking `TUTORIALS_GITHUB_TOKEN` globally; their migration policy is
   independent of the image mode.

## Rollback

If anything misbehaves after activation:

1. Set `USE_GITHUB_APP` repo variable to `false` (or delete it).
2. Re-add `TUTORIALS_GITHUB_TOKEN` secret if it was already deleted.
3. Re-run the workflow. It falls back to the PAT path automatically.

No code change needed.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Resource not accessible by integration` on a source repo (`*-Contribution` or a migrated public repo) | App not installed on that repo | Re-run install (1.4), pick "All repositories" or add the missing repo to the selected list |
| `Bad credentials` on GraphQL | Private key pasted incorrectly (missing BEGIN/END lines, line endings mangled) | Re-paste the `.pem` exactly as downloaded; GitHub's secret editor preserves newlines correctly when pasted whole |
| `app-token` step is skipped even after activation | `USE_GITHUB_APP` variable name typo, or value is not exactly `true` | The check is `vars.USE_GITHUB_APP == 'true'` — must be lowercase string |
| Rate limit errors after migration | App installation rate limit (5000 req/hr) shared with other workflows | Unlikely with current build cadence; check if other workflows now use the same install |

## References

- [`github-app-migration.md`](../../historic/github-app-migration.md) — engineering rationale, current state analysis, comparison table
- [`actions/create-github-app-token`](https://github.com/actions/create-github-app-token) — the GitHub-published action used in the workflow
- [GitHub Apps documentation](https://docs.github.com/en/apps/creating-github-apps)
