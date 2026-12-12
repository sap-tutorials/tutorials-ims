# Center Admin

Operational manual for the developer center administrator — the operator role responsible for the catalog (groups, missions, events), content publishing, taxonomy, BTP user access, and pipeline health for the tutorial system.

## Persona summary

- **Role:** Day-to-day operator of the tutorial platform.
- **Tools and access:**
  - BTP subaccount admin (community-tools subaccount)
  - CF Space Developer in the prod space
  - GitHub admin in the `sap-tutorials` organization (granted via SAP OSPO)
  - "Tutorials Admin" role collection (scopes: `Admin`, `DisplayApp`, `DeveloperApp`, `Everyone`) — sufficient for day-to-day operations.
  - "Tutorials SuperAdmin" role collection (adds `SuperAdmin` scope) — required for destructive operations such as DB schema changes and publishing/unpublishing missions.
  - `CONTENT_API_KEY` secret in BTP Credential Store (rotated via `/admin-ui/#secrets`, which lists tracked secrets, flags missing values, and sets values in the Credential Store; required for `POST /content/publish` and `POST /content/rollback`). In migrated single-repo topics the same key (plus `CAP_BASE_URL`) is also a secret on each tutorial repo, used by the PR workflow's quiz-answer sync; see [secrets-tracking.md](../developers/operations/secrets-tracking.md)
  - Local clone of `tutorials-ims` for emergency operations and rebuilds

## Layout of this guide

The tasks below are grouped by concern:

- [Content & catalog ops](#content--catalog-ops)
- [Pipeline & operations](#pipeline--operations)
- [Access & identity](#access--identity)
- [Author support & coordination](#author-support--coordination)

A short [decommissioned-tasks.md](../historic/decommissioned-tasks.md) appendix maps tasks from the old run-book to their replacements.

---

## Content & catalog ops

### Task: Add / revise / delete a Group

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Groups are thematic collections of tutorials (with automatic rollup completion tracking when all member tutorials are completed). They appear as filtered views in the Tutorial Navigator. Every group needs a slug for the build pipeline to generate a page at `/groups/<slug>/`.

**Prerequisites:**
- `Tutorials Admin` role collection in BTP cockpit (scope: `Admin`)
- Access to `/admin-ui/` in the deployed app

**Steps:**

1. Navigate to `<approuter-url>/admin-ui/` and open the **Groups** tile.
2. To add: press **+** (Create). To revise: select the row and press **Edit**. To delete: select the row and press **Delete**.
3. Fill in or update:
   - **Title** — display name shown in the navigator.
   - **Description** — short paragraph surfaced on the group landing page.
   - **Slug** — URL segment used at `/groups/<slug>/`. Use only lowercase letters, digits, and `-` as word separators. Choose a prefix based on the primary product topic:

     | Primary topic | Prefix |
     |---|---|
     | Business Technology Platform | `btp` |
     | Integration Suite | `integration` |
     | ABAP | `abap` |
     | CAP | `cap` |
     | Kyma | `kyma` |
     | AI Business Suite | `ai` |
     | Joule Studio | `joule` |
     | SAP Build | `build` |

     Example: `btp-security-best-practices`.

   - **Tags** — link to taxonomy tags that have been imported (see [Task: Import a new tag from the SAP taxonomy](#task-import-a-new-tag-from-the-sap-taxonomy)).
   - **Tutorials** — ordered list of tutorial slugs belonging to the group.

4. Save. The change is now in HANA, and the admin-write hook automatically dispatches a debounced `catalog-only` rebuild after 60 seconds (`srv/lib/rebuild-trigger.js`).
5. (Optional) If you need to trigger a manual rebuild immediately:
   - GitHub → `tutorials-ims` → **Actions** → **Rebuild Content** → **Run workflow** → choose `mode=catalog-only` (or `full`) → choose environment → **Run workflow**.
6. Verify: `GET /build/catalog` returns the group with the new slug. The navigator at `/tutorials/` reflects the update after the rebuild completes.

**Slug population check:** If after a fresh environment deploy group slugs are missing (the navigator shows numeric IDs), run:

```bash
cf login   # DEV space
npx cds bind --exec -- node scripts/setup-dev-data.cjs
```

**Related:**
- [repo-group-owners.md](repo-group-owners.md)
- [writing-tutorials.md](writing-tutorials.md)

---

### Task: Add / revise / delete a Mission

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Missions are structured learning paths with completion tracking and badge/prize awards. A mission contains one or more **Completion Paths** (ordered sequences of tutorials). The build pipeline generates a page at `/missions/<slug>/`.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Missions** tile

**Steps:**

1. Navigate to `/admin-ui/` → **Missions** tile.
2. To add: press **+** (Create). To revise: select the row and press **Edit**. To delete: select the row and press **Delete**.
3. Fill in:
   - **Title** and **Description** — shown on the mission landing page and in the navigator.
   - **Slug** — follows the same conventions as group slugs above.
   - **Completion Paths → Path Items** — a mission's tutorials live *two levels down*: a mission has one or more **Completion Paths** (e.g., one for Node.js, one for Java), and each path holds ordered **Path Items**. Every Path Item has a **Type** you must set explicitly — **Tutorial**, **Group**, or **Checkpoint** — followed by a **Task** (the specific tutorial or group, or the checkpoint title). Set the Type *first*, then use the **Task** value-help to pick the target. A Path Item left with no Type is incomplete and blocks publishing (`unknown taskType`), so delete any empty rows before saving.
   - **Tags** — taxonomy tags (same pool as groups).
   - **Accomplishments** — optional: link to an accomplishment record for badge awards on completion.

4. Save. Saving automatically triggers a debounced `catalog-only` rebuild after 60 seconds so the navigator catalog and mission page are regenerated (or trigger **Rebuild Content** manually if needed).
5. Verify: `GET /build/catalog` returns the mission with the correct slug and all paths populated.

**Mass edit (#3297):** In the **Missions** (and **Groups**) list, select several rows and use **Edit** (mass edit) to change `status`, `experienceTag`, and `published` on all of them in one step. Other fields still need per-record editing.

**Batch curation:** For larger changes (many missions or groups, or composition changes such as adding or reordering path items), use the batch curation action `curate_missions_and_groups` instead of clicking through the UI. It defaults to a dry run that shows a field-level diff, rejects changes while a draft is open in `/admin-ui/` (409), and triggers a catalog-only rebuild on commit. Run it with `npm run admin:curate -- --env <dev|prod> --file changes.json` (add `--commit` to apply) or through the `/mcp-admin` and `/mcp-pat/admin` MCP surfaces. The same mechanism covers homepage shelves (`curate_homepage_shelves`), For-You candidates (`curate_for_you_candidates`), and concepts (`curate_concepts`); see [Homepage architecture](../developers/architecture/homepage.md) and [MCP server](../developers/architecture/mcp-server.md). Do not curate ongoing content by editing seed files.

> **Note — "Group" cards vs. real Groups.** A mission page shows its tutorials in cards under "Groups in this Mission". There are **two** ways a card appears, and they look identical to learners:
>
> 1. **Synthetic (path-as-group)** — a Completion Path whose Path Items are all **Tutorial**-type renders as a single card *titled with the path's name* (not a `Groups` record). This is the simplest way to bundle tutorials under one heading, and it's why a mission can look correct on the live page even though the admin shows only **Tutorial**-type Path Items. If you named the path like a group ("Use Joule Work to contextualize and reason"), that path name becomes the card title.
> 2. **Real Group** — a Path Item of Type **Group** points to an existing `Groups` record (create it first under the **Groups** tile). The card uses the group's own title/slug and pulls in the group's tutorials.
>
> Choose **path-as-group** when you just want to bundle a few tutorials under a heading unique to this mission. Choose a **real Group** when the same curated collection is reused across missions or needs its own `/groups/<slug>/` page.


**Slug population check:** Same as for groups — run `setup-dev-data.cjs` if slugs are blank after a fresh deploy.

**Related:**
- [repo-group-owners.md](repo-group-owners.md)

---

### Task: Define an App Space event

- **Interval:** Per-event
- **Status:** Active
- **Purpose and Objective:** App Space events configure the event-themed tutorial space (Joule/Sapphire/default visual themes, QR-code registration, real-time display dashboard). An event record links an event display to a mission and controls what is shown on the event monitor.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Events** tile
- Optional: `DisplayApp` scope to view the display dashboard at `/display-app/`

**Steps:**

1. Navigate to `/admin-ui/` → **Events** tile → **+** (Create).
2. Fill in:
   - **Event name**, **Start/End dates**, **Location**.
   - **Mission** — link the mission whose completion paths constitute the event curriculum.
   - **Theme** — choose `horizon` (default SAP Fundamental), `joule`, or `sapphire`. The display dashboard at `/display-app/?eventId=<id>&theme=<theme>` applies the corresponding palette.
   - **Active** — toggle on when the event goes live. Only one event should be active at a time for the AppSpace to display the correct theme.

3. **QR code generation:** After creating the event, retrieve the registration QR code:

   ```bash
   curl -s "<approuter-url>/api/qrcode?eventId=<event-id>" -o event-qr.png
   ```

   The `/api/qrcode` endpoint is unauthenticated and returns a PNG suitable for printing on name badges and banners.

4. **Event display (big monitors):** Open the display dashboard on the event monitor browser:

   ```
   <approuter-url>/display-app/?eventId=<id>&chartCount=6&theme=joule
   ```

   The dashboard connects via Socket.IO to `EventStreamService` on the `/ws/event-stream` namespace (anonymous WebSocket). It rotates through views (Board, Statistics, Leaderboard) automatically.

5. **Switching the live event:** To change which event is active mid-conference, update the **Active** flag in the admin UI. The display dashboard and AppSpace pick up the change in real-time via WebSocket without a page reload.

**Related:**
- [docs/developers/reference/theme-variants.md](../developers/reference/theme-variants.md) — detailed palette variables for Joule, Sapphire, and TechEd

---

### Task: Set tutorial visibility (Unlisted / Pre-release)

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Control whether a published tutorial is publicly discoverable (`LISTED`, default), hidden from discovery for App Space / CodeJam direct-link use (`UNLISTED`), or hard-gated behind the `Tutorial.PreRelease` scope for unreleased product features (`ROLE_GATED`).

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Tutorials** tile

**Visibility tiers:**

| Tier | Public Navigator / Search / Sitemaps / RSS | Public URL (`/tutorials/<slug>`) | Pre-release Surface (`/tutorials-prerelease/*`) |
|---|---|---|---|
| `LISTED` (default) | Visible | Served (`200`) | Not listed |
| `UNLISTED` | Hidden | Served (`200`) via direct link | Not listed |
| `ROLE_GATED` | Hidden | Returns `404` | Listed in `/tutorials-prerelease/` and served at `/tutorials-prerelease/<slug>` (requires `Tutorials PreRelease` role collection) |

**Steps:**

1. Navigate to `/admin-ui/` → **Tutorials** tile.
2. Search for the tutorial by **Title**, **Slug**, or filter by **Visibility**, then open the tutorial Object Page.
3. Click **Edit** and go to the **Lifecycle** section.
4. Set **Visibility** to `LISTED`, `UNLISTED`, or `ROLE_GATED`, then click **Save**.
5. Saving automatically triggers a debounced `slug-targeted` content rebuild with `force-cap-refetch=true` (`--force-cap`), which refreshes the CAP catalog cache and updates the published frontmatter (`private: true`), navigator feeds, and sitemaps.
6. If setting `ROLE_GATED`, ensure intended reviewers are assigned to the **`Tutorials PreRelease`** (DEV) or **`Tutorials PreRelease (Prod)`** (PROD) role collection in the BTP Cockpit (see [xsuaa-role-collection-assignment.md](../developers/operations/xsuaa-role-collection-assignment.md)) and share the gated URL: `<approuter-url>/tutorials-prerelease/` (browse navigator) or `<approuter-url>/tutorials-prerelease/<slug>` (direct link).

**Lifecycle tab links.** For an ACTIVE tutorial the **Lifecycle** section also shows read-only links: **Source Repo (GitHub)**, **Contributions Repo (GitHub)**, **QA Preview** (`/tutorials-qa/<slug>`), and **Live Tutorial** (`/tutorials/<slug>`). The **Contributions Repo** link appears only for repos on the legacy dual-repo model. For a repo migrated to [single-repo authoring](single-repo-workflow.md) it is omitted, because the `<repo>-Contribution` repo is archived; this is also the quickest way to tell which model a repo is on. Which repos count as migrated is decided by `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` in `scripts/parsers/github.ts` (mirrored in `srv/lib/tutorial-links.js`) plus the optional `SINGLE_REPO_RULES_VR_REPOS` environment variable (`*` or a comma-separated list); the rollout is tracked in #1729.

**Related:**
- [private-tutorials-research.md](../developers/reference/private-tutorials-research.md)
- [xsuaa-role-collection-assignment.md](../developers/operations/xsuaa-role-collection-assignment.md)

---

### Task: Retire a tutorial (admin side)

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Source-side retirement (removing the Markdown file from the `sap-tutorials` repo) is handled by the tutorial author. See [repo-group-owners.md#task-retire-a-tutorial](repo-group-owners.md#task-retire-a-tutorial). The admin's residual responsibility is to set up a redirect if the retired slug had meaningful production traffic.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Operations** tile and optionally the Analytics Explorer at `/analytics-ui/`

**Steps:**

1. Confirm whether the slug had production traffic. Check `/analytics-ui/` → SQL tab → query `CompletionAnalytics` or `Tasks` filtered by tutorial slug, or check with the Analytics Admin (see [analytics-admin.md](analytics-admin.md)).
2. If the slug had significant traffic:
   1. Navigate to `/admin-ui/` → **Operations** tile.
   2. Create a redirect rule mapping the old slug path to the successor tutorial or a relevant landing page.
   3. Save and verify the redirect resolves correctly in the deployed environment.
3. Confirm the publish pipeline has run since the Markdown was deleted. After the next rebuild, `GET /content/hashes` will no longer include the retired slug, and `/tutorials/<slug>` will return 404.

**Related:**
- [repo-group-owners.md#task-retire-a-tutorial](repo-group-owners.md#task-retire-a-tutorial)

---

### Task: Import a new tag from the SAP taxonomy

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Tutorial authors reference taxonomy tags in frontmatter (`primary_tag`, `tags`). Tags not yet in the platform database will cause validation warnings during fetch. Adding a tag makes it available to the next build.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Tags** tile

**Steps:**

1. Obtain the tag details from the product owner making the request:
   - **ID** — machine-readable identifier (e.g., `software-product>sap-btp-build-code`).
   - **Internal Name** — slug-derived legacy field (e.g., `sap btp build code`); kept for migration compatibility, not user-facing.
   - **Display Label** — the human-readable label shown to users on the navigator filter and tutorial cards (e.g., `SAP BTP Build Code`). This is the field that recovers slug information lossy formats can't preserve, like `S/4HANA` instead of `S 4hana`. Inline-editable in the admin Tags app.
   - **Parent tag** — the parent in the taxonomy hierarchy (e.g., `software-product`).
   - **Taxonomy URL** — link to the tag definition in the SAP taxonomy system (for reference).

2. Navigate to `/admin-ui/` → **Tags** tile → **+** (Create) — or use the **Import Tags** action for bulk CSV/JSON imports (two-step preview + commit flow with upsert / skip-duplicates / abort-on-duplicate strategies).
3. Enter the ID, internal name, display label, parent, and taxonomy URL. Save.
4. The tag is immediately available in the HANA catalog. On the next `npm run fetch-tutorials` (or rebuild), the fetch script reads `/build/tag-labels` from CAP and resolves the slug against the registered Display Label — authors' tutorials referencing it will render with the correct label everywhere.
5. Notify the requesting author that the tag is live.

> **Automated Semaphore sync (#2184):** The platform also syncs tags automatically from Semaphore via a scheduled job configured at `/admin-ui/#semaphoreConfig`. Manual creation or bulk CSV/JSON import in `/admin-ui/#tags` remains available for ad-hoc additions or label overrides.

#### Legacy origin: Semaphore → IMS/AEM (Riley's documented process)

Historical reference for how a brand-new product tag entered the tag catalog before the CAP Admin UI Tags app replaced the AEM/IMS tooling. Recorded from Riley Rainey's guidance on the thread *"Re: Request to Contribute CAP Operator Tutorials to SAP Tutorials Repository"* — kept because tag IDs still originate in Semaphore and the same registration dependency applies today.

**Where a tag comes from — it must be registered in Semaphore first.** If a tutorial references a *new* product tag, the product (or related tag) must first be registered in Semaphore, typically via the SAP Metadata team. Riley's worked example named **DUFY, Frederique** as the contact for getting a product registered.

**The Semaphore process, as Riley described it:**

1. **Register the product/tag in Semaphore** (SAP Metadata team; e.g., contact Frederique DUFY). Nothing can be imported until this exists.
2. **Obtain the Semaphore tag ID.** Riley's request was explicit: *"would you have the ID of the tag in Semaphore? With that, I can manually import the tag into IMS."* In the worked example the ID supplied was `73554900106100266475`.
3. **Import the tag into IMS.** Riley: *"Our team can then import it for use in the Tutorial system."* He referenced manually importing the tag into IMS after obtaining the Semaphore ID.
4. **Verify the tag appears in the IMS tag catalog.**
5. **If it does not appear, check the scheduled import/update job** — or trigger the update manually (see propagation notes below).

**AEM / tag-maintenance synchronization.** When troubleshooting an import that hadn't shown up, Riley referenced a **tag maintenance page** and a tag path, and believed the import should be performed from that page:

- Tag path: `/content/cq:tags/197f4ec4-6c14-5b5e-9fb3-058e21403d41/tech`

**Propagation timing** (per the EPAM response copied into the same thread):

- Tags are imported into **production IMS first**.
- **QA Blue** receives new tags via a **periodic import process**.
- A missed environment refresh once prevented the scheduled tag update; **manually triggering the update** caused the tag to appear in both AEM and IMS.

**Architecture note.** A later tutorial-system architecture document by Riley Rainey states: *"IMS also imports tag metadata on demand from Semaphore. This is implemented via an AEM page in 'Tools'."*

> **Today's equivalent:** the AEM/IMS import tooling is decommissioned (see [historic/decommissioned-tasks.md](../historic/decommissioned-tasks.md)). Tag IDs still originate in Semaphore, but registration into the platform is now done through the Admin UI **Tags** app above. The Semaphore-first dependency in step 1 is unchanged — a tag the SAP Metadata team hasn't registered still can't be resolved.

**Related:**

- [writing-tutorials.md](writing-tutorials.md) — frontmatter field reference for `primary_tag` and `tags`

---

### Task: Force-rebuild content

- **Interval:** On demand (after catalog changes, emergency refreshes, single-tutorial fixes)
- **Status:** Active
- **Purpose and Objective:** Trigger the CI pipeline to re-fetch tutorial Markdown from GitHub, rebuild Hugo, and publish updated HTML BLOBs to HANA. Use a full rebuild for catalog changes; use a single-slug rebuild for isolated tutorial fixes.

**Prerequisites:**
- Write access to the `tutorials-ims` GitHub repository
- CI secrets already configured (`CONTENT_API_KEY`, `TUTORIALS_APP_ID` / `TUTORIALS_APP_PRIVATE_KEY` or `TUTORIALS_GITHUB_TOKEN`)

**Steps — full rebuild:**

1. GitHub → `tutorials-ims` → **Actions** → **Rebuild Content** → **Run workflow**.
2. Choose **environment** (`dev`, `qa`, or `prod`).
3. Leave **slug** blank.
4. Press **Run workflow**.

The pipeline: fetches all tutorials from GitHub → generates Hugo pages → builds Hugo → publishes all changed HTML BLOBs to HANA via `POST /content/publish --force`.

**Steps — single-tutorial refresh:**

1. Same as above, but fill in the **slug** field (e.g., `abap-cloud-ui-from-interface`).
2. The fetch step busts only that slug's markdown cache and regenerates from cache for the rest.

> **Important:** Single-slug runs skip the HANA `RepoCatalog` upload (the discovery baseline is a production artifact). Do **not** use a single-slug run when group or mission metadata has also changed — use a full rebuild in that case.

**Related:**
- [build.md](../developers/architecture/build.md)

---

### Task: Content rollback

- **Interval:** On demand (after a bad publish; before a corrective PR is merged)
- **Status:** Active
- **Purpose and Objective:** Revert the active content manifest to the previous version. This does not undo the source Markdown — it only moves the manifest pointer so `/tutorials/*` serves the prior HANA BLOB set. A corrective PR to the source repo should follow.

**Prerequisites:**
- `CONTENT_API_KEY` value
- `curl` or equivalent HTTP client
- Deployed CAP srv URL

**Steps:**

1. Confirm the manifest is in a bad state:

   ```bash
   # Check active manifest status
   curl -s "$CAP_BASE_URL/content/hashes" | python3 -c \
     "import sys,json; d=json.load(sys.stdin); print(f'{len(d)} slugs in active manifest')"
   ```

2. Trigger rollback:

   ```bash
   curl -s -X POST "$CAP_BASE_URL/content/rollback" \
     -H "Authorization: Bearer $CONTENT_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{}'
   ```

   Expected response: `{ "rolledBackTo": <version>, "status": "ACTIVE" }`.

   If the response is `404 No rollback target found`, there is no prior `ACTIVE` or `SUPERSEDED` manifest to revert to — escalate to a full rebuild.

3. Verify: `/tutorials/<affected-slug>` now serves the previous version.
4. Open a corrective PR in the relevant `sap-tutorials` repo to fix the source Markdown. After it merges, the `repository_dispatch` trigger fires `rebuild-content.yml` automatically.

> **What rollback does not do:** It does not touch source Markdown. It moves the manifest pointer in HANA — the next full rebuild overwrites it again. If the bad content is in the source, fix the source first.

**Related:**
- [build.md](../developers/architecture/build.md)
- [testing-endpoints.md](../developers/operations/testing-endpoints.md)

---

## Pipeline & operations

### Task: Migrate a topic repo to single-repo authoring (#1729)

- **Interval:** Once per topic repo
- **Status:** Active (rollout in progress; see #1729 for status and the full step-by-step playbook)
- **Purpose and Objective:** Replace a `<repo>` + `<repo>-Contribution` pair with one public repo where a PR is the QA preview and squash-merge is production. Author-facing behaviour is in [single-repo-workflow.md](single-repo-workflow.md).
- **Prerequisites:** Org admin rights on the `sap-tutorials` organization (the history-compaction step needs a temporary bypass of the `Protect default branch (org-wide)` ruleset), `CONTENT_API_KEY` and `CAP_BASE_URL` for the target environment, a local clone of `tutorials-ims`.

**Outline (the issue comment is authoritative; the order matters):**

1. Pre-flight: record contributor hashes through `/content/contributor-hashes` so credits can be verified after history compaction.
2. Set the `CAP_BASE_URL` and `CONTENT_API_KEY` repo secrets (supply values from a secure store; never echo them to a terminal or commit them).
3. Sanitize `rules.vr` and push answers to the platform first: `npx tsx scripts/migrate-single-repo-rules-vr.ts --repo=<repo> [--branch=] [--slug=] [--dry-run] [--push-hana] [--write-dir=<clone>]`. Answers are pushed to HANA before sanitized files are written. Open a PR with the sanitized files and recompressed images.
4. Install the PR workflow and enforce merge settings: `npx tsx scripts/install-notify-workflows.ts --only pr --repo=<repo> --enforce-squash --execute` (dry run by default; installs `tutorial-pr.yml` and sets squash-only merging with automatic head-branch deletion). See [notify-workflow-install.md](../developers/operations/notify-workflow-install.md).
5. Sync the author skills and the single-repo `AGENTS.md` with `scripts/sync-author-skills-to-repos.sh --repo <repo> --pr`.
6. Enable the repo on the platform: add it to `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` in `scripts/parsers/github.ts` **and** to `SINGLE_REPO_DEFAULTS` in `srv/lib/tutorial-links.js` through a normal DEV to `main` PR (`rebuild-content.yml` reads `scripts/parsers/github.ts` from `main` at run time). Alternatively set the `SINGLE_REPO_RULES_VR_REPOS` environment variable (`*` or a comma-separated list) for a temporary override.
7. Prune stale branches, archive `<repo>-Contribution`, and compact the repo history (needs the temporary Org Admin bypass). Tell authors to do a one-time fresh clone. For `Tutorials`, the default branch is also renamed from `master` to `main` at the very end.

Verify afterwards: the tutorial's Lifecycle tab shows no **Contributions Repo** link, a test PR gets the sticky QA preview comment, and a quiz renders and grades on `/tutorials/<slug>`.

---

### Task: Monitor the publish pipeline

- **Interval:** Daily / after deploys
- **Status:** Active
- **Purpose and Objective:** Catch failed publishes, stalled jobs, and HANA errors before they affect readers.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- CF Space Developer in prod space (for Cloud Logging)

**Steps:**

1. **Admin UI pipeline logs:** Navigate to `/admin-ui/` → **Operations** tile → **Pipeline Logs** tab. Each workflow run has a row. The `cfLogsUrl` virtual field in each log row opens SAP Cloud Logging pre-filtered to a ±30-second window around the run — click it for detailed server-side traces.

2. **GitHub Actions:** GitHub → `tutorials-ims` → **Actions** → filter by **Rebuild Content** or **Deploy**. Red runs need investigation.

3. **Smoke tests:** After any deploy, the CI pipeline automatically runs smoke tests. Check the Actions run summary for smoke-test results. Key smoke targets include:
   - `GET /health` and `GET /health/db` — liveness and HANA connectivity.
   - `GET /build/catalog` — catalog availability.
   - `GET /content/hashes` — active manifest present.
   - `GET /tutorials/<canonical-slug>` — BLOB serving.

4. **Content GC:** A daily cron job at 03:00 prunes `SUPERSEDED` and `ROLLED_BACK` content manifest versions older than 7 days (keeping the three most recent for rollback). No action needed unless the job shows errors in the Pipeline Logs.

**Related:**
- [testing-endpoints.md](../developers/operations/testing-endpoints.md)

---

### Task: Pipeline incident playbook

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Reference table for diagnosing common failure modes quickly.

**Prerequisites:**
- CF Space Developer in prod
- Access to GitHub Actions on `tutorials-ims`
- `CONTENT_API_KEY` for rollback operations

| Symptom | Likely cause | First check | Fix |
|---|---|---|---|
| Author's PR merged but content not live after 15 min | `repository_dispatch` from the source repo did not reach `tutorials-ims` | Source repo Actions tab — check whether the dispatch step ran and what HTTP status it received | Verify `TUTORIALS_DISPATCH_TOKEN` secret on the source repo (e.g., `sap-tutorials/abap-core-development`) is still valid; rotate if expired |
| All publishes failing with HANA LOB errors | A recent code change is SELECTing a BLOB column alongside metadata in a single CDS QL query, triggering locator expiry | `cfLogsUrl` on the failing Pipeline Log row — look for `LOB locator expired` or `invalid locator handle` | In `srv/lib/content-store.js` (or whichever handler regressed), split the query: use `db.run()` raw SQL for BLOB retrieval, and a separate CDS QL query for metadata — never mix them in a single `SELECT` on HANA |
| Manifest stuck in `PUBLISHING` status | Publish job crashed mid-run (network timeout, OOM, pod restart) leaving the manifest in a non-`ACTIVE` state | `GET /content/hashes` returns an error or empty; Pipeline Log shows status `PUBLISHING` with no `ACTIVE` follow-up | Run `POST /content/rollback` (see [Task: Content rollback](#task-content-rollback)) to revert to the previous manifest; then trigger a full rebuild |
| GitHub rate-limit errors during fetch | Too many cold builds without a valid GitHub token | Actions log — look for `403 rate limit exceeded` from GitHub API calls | Ensure `TUTORIALS_APP_ID` + `TUTORIALS_APP_PRIVATE_KEY` secrets are set on `tutorials-ims` (preferred — generates short-lived app tokens); fallback is `TUTORIALS_GITHUB_TOKEN` PAT |
| `/tutorials/<slug>` returns 404 after rebuild | Slug not in the active manifest (BLOB never published for it) | `GET /content/hashes` — check whether the slug appears | Run a single-slug rebuild with that slug; if the tutorial source was deleted, the 404 is expected — set up a redirect via the Operations admin app |
| Smoke tests failing on `/build/catalog` | CAP srv is down or HANA binding is broken | `GET /health/db` — check HANA status | Check CF app status (`cf app tutorials-srv`); restart if crashed; check HANA Cloud instance status in BTP cockpit |
| Admin UI shows no data / OData 401 | XSUAA token expired or role-collection missing | `/auth/user` endpoint — check `scopes` array | Assign the correct role collection in BTP cockpit; wait for token expiry (or log out and back in) |

**Related:**

- [Monitor the publish pipeline](#task-monitor-the-publish-pipeline) — daily health checks and Pipeline Log access
- [build.md](../developers/architecture/build.md) — deep-dive on the fetch → Hugo → publish pipeline

---

### Task: Backup and recovery

- **Interval:** Quarterly (restore-test); automated (backup)
- **Status:** Active
- **Purpose and Objective:** HANA Cloud provides automated point-in-time recovery within its retention window. The `ExportsService` provides logical exports of tutorials, users, and progress for off-system archiving.

**Prerequisites:**
- BTP subaccount admin (to access HANA Cloud backup controls in BTP cockpit)
- `Tutorials Admin` role collection (for `ExportsService` logical exports)

**Automated HANA Cloud backups:**

SAP HANA Cloud performs continuous incremental backups automatically. Point-in-time recovery is available from:

```
https://cockpit.btp.cloud.sap → your subaccount → SAP HANA Cloud → <instance> → Manage HANA Cloud
```

The retention window and recovery options depend on your HANA Cloud service plan. Recovery restores the entire instance — coordinate with the team before initiating.

**Logical exports via ExportsService:**

The `ExportsService` at `/admin/exports` exposes a streaming download action:

```bash
# Export as CSV (requires Admin scope — use a BTP-authenticated session or cf ssh + curl with XSUAA token)
GET /admin/exports/exportLegacyData?format=csv
GET /admin/exports/exportLegacyData?format=xlsx
```

This covers tutorial progress records and user data. Use for off-system archiving or pre-migration snapshots. The export is streamed and may be large for the full production dataset.

**Restore-test cadence:**

Quarterly, perform a restore-test into a dev or sandbox HANA Cloud instance. Verify that:
1. The instance restores to a consistent state.
2. `GET /health/db` returns OK after binding the restored instance.
3. `GET /build/catalog` returns the expected missions and groups.
4. A smoke test run passes against the restored environment.

Document the result (date, duration, success/fail) in the team's incident log.

**Related:**

- [mta-deployment.md](../developers/operations/mta-deployment.md) — MTA build and CF deploy reference, including HANA binding setup
- [analytics-admin.md](analytics-admin.md) — Export data action for logical off-system archiving

---

## Access & identity

### Task: Add a user to the system

- **Interval:** On demand
- **Status:** Active
- **Purpose and Objective:** Grant a new user the correct role collection for their persona. All access is via XSUAA role collections assigned in BTP cockpit — there are no local user stores.

**Prerequisites:**
- BTP subaccount admin rights on the community-tools subaccount

**Role collections and their purpose (from `xs-security.json`):**

| Role collection | Included scopes | Typical assignee |
|---|---|---|
| `Tutorials Admin` | `Admin`, `DisplayApp`, `DeveloperApp`, `Everyone` | Center Admin team members |
| `Tutorials SuperAdmin` | `SuperAdmin`, `Admin`, `DisplayApp`, `DeveloperApp`, `Everyone` | Elevated operators (publish/unpublish, rollback) |
| `Tutorials Developer` | `DeveloperApp`, `Everyone` | Internal developer tooling / service accounts |
| `Tutorials Display` | `DisplayApp`, `Everyone` | Event-monitor screens (read-only) |
| `Tutorials Author` | `Tutorial.Author`, `Everyone` | Tutorial authors who need access to the QA preview channel (`/tutorials-qa/*`), the author-scoped SAGE and MCP tools, and the quiz-answer sync/hydrate endpoints used by single-repo authoring |

**Steps:**

1. Go to `https://cockpit.btp.cloud.sap` → your subaccount.
2. In the left menu, navigate to **Security** → **Users**.
3. Search for the user by email address or SAP ID. If the user does not exist yet, press **Create** and enter their email.
4. Click the **>** arrow at the right of the user's row to open the user detail.
5. Click on **Role Collections** → **Assign Role Collection**.
6. Select the appropriate role collection from the table above and confirm.

> **Note:** Users assigned `Tutorials Author` gain access to the QA preview channel at `/tutorials-qa/*` and the author-scoped APIs (`/author/*`). They cannot create or modify catalog records. In a [single-repo](single-repo-workflow.md) topic, authors still need this role to open the QA preview link that the PR workflow posts, because the PR build is served on `/tutorials-qa/*`. For repo group owner registration, see [repo-group-owners.md](repo-group-owners.md). After assigning the role, the user must log out and back in.

**Related:**
- [authentication.md](../developers/architecture/authentication.md)
- [repo-group-owners.md](repo-group-owners.md)

---

### Task: Anonymize a user (GDPR / DSR)

- **Interval:** On demand (Data Subject Requests)
- **Status:** Active
- **Purpose and Objective:** Fulfill a GDPR right-to-erasure request by anonymizing all personally identifiable information for a user while preserving anonymized completion records for analytics integrity.

**Prerequisites:**
- `Tutorials Admin` role collection (scope: `Admin`)
- Access to `/admin-ui/` — **Accounts** tile
- The user's SAP ID or DSR request number

**What gets anonymized:**
- Name, email address, account number (replaced with an opaque token).

**What is preserved:**
- Anonymized completion records (task records remain linked to an anonymous identity — no PII, but aggregate analytics remain accurate).

**What is emitted:**
- A `SecurityEvent` audit log entry (via `@cap-js/audit-logging`) is written for every anonymization action. This is required for GDPR compliance and is visible in the SAP Audit Log Service connected to the subaccount.

**Steps:**

1. Navigate to `/admin-ui/` → **Accounts** tile.
2. Search for the user by SAP ID or email.
3. Open the user detail and locate the **Privacy** section.
4. Press **Anonymize User**. Confirm the dialog.
   - Alternatively, for a formal DSR request with a request number: use the **Anonymize by DSR Request** action and supply the DSR request number. This links the anonymization event to the request for audit trail purposes.
5. Verify: the user's record now shows anonymized fields. The `SecurityEvent` entry appears in the audit log within seconds.

> **Do not delete the record.** Deletion removes the completion history. Anonymization is the correct GDPR response — PII is removed but the record structure is preserved for analytics.

**Privacy page, GDPR export, and BTP DPI (#977).** `/admin-ui/#privacy` is a wizard for data-subject requests: enter the SAP ID or user UUID (and optional DSR request number), review the user's history, then act. Use **Download Full GDPR Export (JSON)** to export a data subject's personal data before or alongside an erasure (served by `DataPrivacyService`, `exportDataSubject`; the download is a JSON envelope with the personal-data sections found for that user, and the action is recorded in the privacy audit). The same page holds the **BTP Data Privacy Integration (DPI)** settings: the DPI Launchpad URL (`ImsConfig: dpi.launchpad.url`) and **Verify** buttons for the two endpoints the central BTP Manage Personal Data and Retention apps call: `/dpp/information` (`sap.dpp.InformationService`) and `/dpp/retention` (`sap.ilm.RetentionService`). Provisioning notes for the retention service are in [data-privacy-retention-provisioning.md](../developers/operations/data-privacy-retention-provisioning.md).

**Related:**

- [authentication.md](../developers/architecture/authentication.md) — XSUAA, BTP identity, and audit-logging setup
- [Add a user to the system](#task-add-a-user-to-the-system) — role collection assignment reference (Task 11)

---

## Author support & coordination

### Task: Review and reply to learner feedback (#3149)

- **Interval:** As needed
- **Status:** Active
- **Purpose and Objective:** Read the feedback learners leave on tutorials and, where the learner opted in, send a reply without learning who they are.
- **Prerequisites:** `Tutorials Admin` role collection (scope: `Admin`); authors with `Tutorial.Author` can reply to feedback on tutorials they own.

**Steps:**

1. Open `/admin-ui/` and use the **Feedback** list (`#feedback/list`) or the **Feedback dashboard** (`#feedback/dashboard`) for aggregates.
2. Open a feedback row. Rows whose learner was signed in and ticked the reply opt-in show **replyEligible**; the learner's identity is never shown.
3. Run **replyToFeedback** and enter the reply text (up to 2000 characters). The platform looks up the learner's email internally, sends the reply by email through its mail relay, and records the reply, time, and sender on the feedback row. An audit event is written (fail-open).
4. Use **markFeedbackIrrelevant** (with a reason) to hide feedback that should not count in aggregates; **unmarkFeedbackIrrelevant** reverses it.

**Related:** [testing-endpoints.md](../developers/operations/testing-endpoints.md)

---

### Task: Refresh the SAP Naming Center catalog (#3384)

- **Interval:** When Naming Center publishes a new export
- **Status:** Active
- **Purpose and Objective:** Keep the platform's searchable copy of SAP product and service names current. It powers the naming lookup for authors and SAGE, the public `lookup_sap_term` MCP tool, the glossary feed, and Joule search.
- **Prerequisites:** `Tutorials Admin` role collection (scope: `Admin`); a Naming Center `.xlsx` export.

**Steps:**

1. Call the `importNamingWorkbook` action on `AdminService` with the workbook (base64) and `dryRun: true` to preview inserted, updated, and unchanged counts. Re-run with `dryRun: false` to apply. `force: true` re-updates unchanged rows.
2. Optionally run `linkNamingToConcepts` (dry run first) to link catalog entries to platform concepts and seed missing concept descriptions and aliases.
3. From a workstation the equivalent is `npm run seed-naming` (dry run by default, `-- --commit` to apply, `-- --file <export.xlsx>` to read a workbook instead of the committed snapshot).

Imports are keyed on the Naming Center request ID and keep curated overlay fields. Import history is in the `NamingImportRuns` entity. See [product-and-service-name-changes.md](product-and-service-name-changes.md) for the author-facing side.
### Task: Handle author support requests

- **Interval:** As needed
- **Status:** Stub
- **Purpose and Objective:** Provide guidance to tutorial authors on taxonomy, access, preview deploys, and authoring best practices. The Center Admin is the first escalation point for authors who cannot resolve an issue with the standard [writing-tutorials.md](writing-tutorials.md) guide or their repo group owner.

> **Note (Stub):** The intake channel for author support is currently internal Slack and GitHub Issues on `tutorials-ims`. This task will be updated once a formal support channel and SLA are established.

**Prerequisites:**
- Familiarity with [writing-tutorials.md](writing-tutorials.md) and [repo-group-owners.md](repo-group-owners.md)
- `Tutorials Admin` role collection (for access/tag operations on behalf of authors)

**Common request types and responses:**

| Request | Response |
|---|---|
| "My tag isn't recognized by the validator" | Import the tag: [Task: Import a new tag from the SAP taxonomy](#task-import-a-new-tag-from-the-sap-taxonomy) |
| "I can't see my tutorial after merge" | Check the rebuild pipeline — did `rebuild-content.yml` fire? Check the source repo's `dispatch` step in Actions. |
| "I can't see my QA preview" | **Single-repo repo:** check the PR's `Tutorial PR (QA Preview & Quiz Answer Sync)` run — it does not run for fork PRs, for PRs that touch no `tutorials/**` file, or when more than 20 tutorials changed; also confirm the author holds `Tutorials Author`. **Legacy repo:** check the `-Contribution` repo's `notify-qa` workflow run. See [qa-channel-bootstrap.md](../developers/operations/qa-channel-bootstrap.md). |
| "My quiz answers disappeared / show as unchecked in git" | Expected in a single-repo repo: answers are stored in the platform (`@stored-in-ims`), not in git. See [single-repo-workflow.md](single-repo-workflow.md). |
| "I need access to the QA preview channel" | Assign `Tutorials Author` role collection in BTP cockpit: [Task: Add a user to the system](#task-add-a-user-to-the-system) |
| "I need to move a tutorial to a different repo" | Direct to repo group owners: [repo-group-owners.md#task-migrate-a-tutorial-to-another-repository](repo-group-owners.md#task-migrate-a-tutorial-to-another-repository) |
| "My tutorial has a broken image after merge" | Confirm image path convention in [writing-tutorials.md](writing-tutorials.md) §3.4; if path is correct, trigger a single-slug rebuild |

**Escalation paths:**
- Technical platform issues → open a GitHub Issue on `tutorials-ims` with the `platform` label.
- Product taxonomy questions → route to the product owner or SAP taxonomy team.
- GitHub org access → route to SAP OSPO.

**Related:**

- [writing-tutorials.md](writing-tutorials.md) — the primary authoring reference authors should consult first
- [repo-group-owners.md](repo-group-owners.md) — repo group owner responsibilities and escalation paths

---

### Task: Maintain the repo group owner list

- **Interval:** On demand (when an owner changes)
- **Status:** Active
- **Purpose and Objective:** Keep two records in sync: the JSON file in `tutorial-checker` (used by the CI lint tool) and the Accounts records in the admin UI (used for in-app contact lookups and author support routing).

**Prerequisites:**
- Write access to `sap-tutorials/tutorial-checker`
- `Tutorials Admin` role collection (for admin UI Accounts edits)

**Two sources of truth:**

1. **`sap-tutorials/tutorial-checker/data/repository.owner.json`** — the canonical list. Each top-level key is a repository group name; the value object has `name` (GitHub username) and `email` (SAP email). This file drives CI checks and contact lookups.

2. **Admin UI Accounts app** — `/admin-ui/` → **Accounts** tile — holds the platform-side owner record linked to a user's SAP ID and role collection.

**Steps:**

1. When an owner changes, update `repository.owner.json` in a PR to `sap-tutorials/tutorial-checker`.
2. Also update the corresponding record in the admin UI Accounts app to reflect the new owner's SAP ID.
3. If the outgoing owner held the `Tutorial.Author` QA scope, remove the `Tutorials Author` role collection from their BTP user. Assign it to the incoming owner.
4. Notify the new owner of their responsibilities: link to [repo-group-owners.md](repo-group-owners.md).

**Related:**
- [repo-group-owners.md#task-designate-or-change-a-repository-group-owner](repo-group-owners.md#task-designate-or-change-a-repository-group-owner)

---

### Task: Conduct author office hours

- **Interval:** Monthly (suggested)
- **Status:** Stub
- **Purpose and Objective:** A recurring touchpoint where tutorial authors can ask questions, get live help with authoring issues, and stay current on platform changes. Helps surface recurring pain points before they become support tickets.

> **Note (Stub):** The cadence and format below are recommended starting points. Adjust based on team availability and author community size.

**Prerequisites:**
- Meeting facilitation access (calendar invite, video call link)
- Prepared agenda template (see below)

**Suggested cadence:** Monthly, 60 minutes. Schedule in the first or second week of the month to give time to action items before month-end.

**Agenda template:**

```
Author Office Hours — <Month YYYY>

1. Catalog status (5 min)
   - New groups / missions added this month
   - Upcoming taxonomy changes

2. Platform updates (10 min)
   - Relevant changes to writing-tutorials.md since last session
   - Any tooling or pipeline changes authors should know about

3. Author Q&A (30 min)
   - Open floor for authoring questions
   - Live demos of new features if applicable

4. Action items review (10 min)
   - Review open items from previous session
   - Assign new action items

5. AOB / Next session date (5 min)
```

**Tips:**
- Record the session if authors in other time zones cannot attend.
- Post a written summary as a GitHub Discussion or internal Slack message after each session.
- Track recurring questions — if the same question comes up twice, update [writing-tutorials.md](writing-tutorials.md).

**Related:**

- [Handle author support requests](#task-handle-author-support-requests) — common request types and escalation paths (Task 13)
- [repo-group-owners.md#task-office-hours-and-author-support-intake](repo-group-owners.md#task-office-hours-and-author-support-intake) — repo group owner perspective on office hours

---

## See also

- [decommissioned-tasks.md](../historic/decommissioned-tasks.md) — tasks from the old run-book that have been replaced or removed
- [analytics-admin.md](analytics-admin.md) — analytics platform operations (tutorial engagement, query explorer)
- [build.md](../developers/architecture/build.md) — deep-dive on the fetch → Hugo → publish pipeline
- [mta-deployment.md](../developers/operations/mta-deployment.md) — MTA build and CF deploy reference
- [authentication.md](../developers/architecture/authentication.md) — XSUAA, BTP identity, AppRouter auth flows
- [testing-endpoints.md](../developers/operations/testing-endpoints.md) — canonical endpoint reference with auth/scope mapping
