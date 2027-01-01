# Authors and Operators

This folder is the operational manual for everyone working with the SAP Developers tutorial system. It replaces the historical `meta-tutorials` run-book.

For upcoming terminology changes, see [Product and service name changes: Tranches 1 and 2](product-and-service-name-changes.md). Both tranches are approved, **but do not take the new names live until the end of February 2027**; the guide covers all 27 entries and their usage rules.

## Which authoring model is my repo on?

Topic repos in the [`sap-tutorials`](https://github.com/sap-tutorials) organization are moving, one at a time, from the **legacy dual-repo model** to the **single-repo model** ([#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729)). The two models work differently, so check yours before you follow any procedure:

| | Single-repo (migrated) | Legacy dual-repo (not yet migrated) |
| --- | --- | --- |
| Source repos | One public repo per topic; the tutorial and its `rules.vr` sit side by side | Public repo (production) plus private `<topic>-Contribution` (QA, and the only home of `rules.vr`) |
| QA preview | Open a PR; the PR branch is built at `/tutorials-qa/<slug>` | Merge to the `-Contribution` repo |
| Production | Squash and merge that PR | Promote to the public repo with a second PR |
| Quiz answers | Stored in the platform, not in git on `main` | In `rules.vr` in the `-Contribution` repo |

You are on the single-repo model if any of these is true: the repo contains `.github/workflows/tutorial-pr.yml`, the `<repo>-Contribution` repo is archived, or the Tutorial's **Lifecycle** tab in the admin UI shows no `-Contribution` link. For the current rollout status see [#1729](https://github.com/sap-tutorials/tutorials-ims/issues/1729); for the migrated workflow see [Single-repo authoring](single-repo-workflow.md). Everything else in this folder that mentions `*-Contribution` describes the legacy model and applies only to repos that have not migrated yet.

## Pick your persona

If you have never published through this platform, start with **New tutorial author** — it comes first because you complete it first. Once you are set up and writing markdown day-to-day, **Tutorial author** is your reference.

| If you are a... | Read | What you do |
| --- | --- | --- |
| **New tutorial author** learning the ropes | [meta-tutorials.md](meta-tutorials.md) | First time here: follow the platform's own "how to write a tutorial" tutorials to get set up end-to-end |
| **Tutorial author** writing markdown | [writing-tutorials.md](writing-tutorials.md) | Already onboarded: write, preview, and publish tutorials as part of your ongoing work |
| **Author in a migrated (single-repo) topic repo** | [single-repo-workflow.md](single-repo-workflow.md) | One PR gives the QA preview, squash-merge publishes; quiz answers are synced to the platform automatically |
| **Any author** checking product naming | [product-and-service-name-changes.md](product-and-service-name-changes.md) | Approved product and service name changes (Tranches 1 and 2) and usage rules |
| **Any author** getting a change merged | [branch-protection-and-pull-requests.md](branch-protection-and-pull-requests.md) | Branches, forks, and PRs under the OSPO branch-protection rules (no more direct pushes to `main`) |
| **Repo group owner** in `sap-tutorials` | [repo-group-owners.md](repo-group-owners.md) | Review PRs, plan tutorials, manage your repos |
| **Center admin** running the platform | [center-admin.md](center-admin.md) | Catalog, taxonomy, pipeline, access, privacy requests, support |
| **Curator** doing bulk catalog or homepage changes | [Curator & site operations](#curator-site-operations) | Preview and commit batch changes to shelves, For-You candidates, missions, groups, and concepts |
| **Analytics admin** exploring usage | [analytics-admin.md](analytics-admin.md) | Run queries, monitor events, export data |
| **Author or admin** using Joule | [joule-commands.md](joule-commands.md) | Prompt catalog for admin docs search, analytics queries, and learner-facing Joule capabilities |

## Requesting QA channel access

Previewing your tutorials on the [QA channel](#tools-that-complement-these-docs) (`/tutorials-qa/*`) requires the **`Tutorial.Author`** BTP scope, granted through the **`Tutorials Author`** role collection. New authors do not have it by default — you request it once.

**To request access, do either of the following:**

- Post a request in the **Tutorial Authors** channel in Microsoft Teams, **or**
- Email **[thomas.jung@sap.com](mailto:thomas.jung@sap.com)**.

Include the **SAP e-mail address** (SAP IDP identity) that you log in to the platform with — that is the identity the role collection is assigned to.

After your access is granted you must **log out and log back in** to the platform so your new scope appears in your session; until then `/tutorials-qa/*` returns a 403 even once the grant is in place.

The scope is needed in both authoring models: in a migrated [single-repo](single-repo-workflow.md) topic it is what lets you open the `/tutorials-qa/<slug>` link that the PR workflow posts on your pull request.

> **For operators:** the mechanics of assigning the `Tutorials Author` role collection (BTP Cockpit and `btp` CLI) are documented in [XSUAA Role Collection Assignment](../developers/operations/xsuaa-role-collection-assignment.md).

## Authoring reference (Markdown directives)

- [Authoring aids](./authoring-aids.md) — author notes (`%% … %%`), QA-only blocks (`:::qa-only`), and CLI freshness lint
- [Content reuse and references](./content-reuse-and-references.md) — `::include` snippets, smart links (`:tutorial`, `:mission`, `:group`, `:note`, `:help`, `:api`, `:since`), `testedWith`, and `::requires` cards
- [Interactive playgrounds](./interactive-playgrounds.md) — `:::playground` client-side WebAssembly sandboxes for ABAP Cloud & CDS (`abap`) and SAP Business AI Platform (`cap`, `python`, `platform`, `mesh`), including Jupyter Notebooks, Interactive CLI Terminal, CAP REPL, and Full Web IDEs
- [Rich media and tables](./rich-media-and-tables.md) — `:::figure`, `:image`, `::compare` sliders, hotspot images, `::cast` terminal recordings, `::diagram` SVGs, and interactive tables
- [UI instruction directives](./ui-instruction-directives.md) — `:menu`, `:kbd` (OS-aware), `:icon`, `:ui`, and `:ask` (Ask Joule)

## Branching paths (issue #172)

- [Authoring branched missions](./branched-missions.md) — pick-one alternatives within a mission
- [Authoring branched tutorials](./branched-tutorials.md) — alternative step-runs and skip-runs within a single tutorial
- [Branching cookbook](./branching-cookbook.md) — copy-paste examples for cloud/on-prem, IDE pick, and skip-ahead
- [Reading branch telemetry](./reading-branch-telemetry.md) — how to interpret the Branch Performance section in the Missions admin app, and when the staleness lint suggests collapsing a branch
- [Pilot runbook](./pilot-runbook.md) — four-phase rollout guide for mission curators piloting branching

## Curator & site operations

- [For-You row curator runbook](./homepage-for-you-runbook.md) — curating personalized homepage candidates in `/admin-ui/#for-you`
- [Homepage personalization manual tests](./homepage-personalization-manual-tests.md) — manual verification plan for persona-driven homepage ordering and filtering
- [Scheduling site-wide alerts](./operations/scheduling-alerts.md) — managing header notification-bell alerts in `/admin-ui/#alerts`
- **Batch curation (preview, then commit)** — shelves, For-You candidates, missions/groups, and concepts can be changed in bulk through the `AdminService` curation actions (`curate_homepage_shelves`, `curate_for_you_candidates`, `curate_missions_and_groups`, `curate_concepts`). Run `npm run admin:curate -- --env <dev|prod> --file changes.json` for a field-level diff (dry run is the default), then add `--commit` to apply. The same actions are exposed to AI agents through the `/mcp-admin` and `/mcp-pat/admin` MCP surfaces; see [Homepage architecture](../developers/architecture/homepage.md) and [MCP server](../developers/architecture/mcp-server.md). Do not curate ongoing content by editing the seed files.

## System landmarks

- **Source repos** — [`sap-tutorials`](https://github.com/sap-tutorials) GitHub organization (one repo per topical group; migrated repos are single public repos, the rest still have a private `<topic>-Contribution` QA companion — see [Which authoring model is my repo on?](#which-authoring-model-is-my-repo-on))
- **Platform repo** — [`sap-tutorials/tutorials-ims`](https://github.com/sap-tutorials/tutorials-ims) (this repo)
- **Admin UI** — `/admin-ui/` on the deployed app (XSUAA-gated, `Admin` scope)
- **Analytics UI** — `/analytics-ui/` on the deployed app (`Admin` scope)
- **Public site** — `https://developers.sap.com/tutorials/<slug>`
- **QA preview** — `https://developers.sap.com/tutorials-qa/<slug>` (`Tutorial.Author` scope)
- **SAGE extension download** — `/api-docs/sage/` on the deployed app (installation guide and release download; the download requires sign-in with the `Tutorial.Author` scope)
- **HANA Cloud** — managed instance bound to the CAP `srv` app; backups via BTP cockpit
- **Cloud Foundry** — `dev` and `prod` spaces in the `tutorial-system` subaccount

## Adding a task that isn't here yet

If you find yourself doing something operationally important that isn't documented:

1. Decide which persona file it belongs in (or whether it's a historic mapping for `../historic/`).
2. Use the standard task template — heading with verb-led title, **Interval**, **Status**, **Purpose and Objective**, **Prerequisites**, numbered steps, **Related** links.
3. Open a PR against this folder.

## Tools that complement these docs

- [Sage VS Code extension](../developers/reference/sage-extension-migration.md) — author-time linting and preview. Download and install guide: `/api-docs/sage/` on the deployed app.
- [QA channel](../developers/operations/qa-channel-bootstrap.md) — author preview at `/tutorials-qa/*` (`Tutorial.Author` scope required). In a migrated single-repo topic the QA build comes from your PR branch; for repos not yet migrated it comes from the private `*-Contribution` repo.

## Deeper technical references

- [build.md](../developers/architecture/build.md) — fetch → parse → Hugo → HANA in detail
- [mta-deployment.md](../developers/operations/mta-deployment.md) — how the MTA is structured and deployed
- [authentication.md](../developers/architecture/authentication.md) — XSUAA, role collections, IAS
- [testing-endpoints.md](../developers/operations/testing-endpoints.md) — canonical endpoint reference for smoke testing

## Historic context

- [historic/decommissioned-tasks.md](../historic/decommissioned-tasks.md) — historic task mapping

## Updating the docs site sidebar

When you add a new page under `docs/end-users/`, `docs/authors/`, `docs/developers/`, or `docs/historic/`, you must register it in the sidebar at [`docs/.vitepress/config.ts`](../.vitepress/config.ts) under the matching persona block. The build runs `scripts/check-docs-sidebar.cjs` as `predocs:build` — it fails with a clear diff if a page is unregistered or a link is dead.

Run locally to verify:

```bash
npm run docs:build
```
