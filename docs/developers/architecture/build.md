---
title: Build Architecture and Content Pipeline
description: How tutorial markdown becomes Hugo HTML and lands in HANA — fetch, parse, build, publish.
---

# Build Architecture and Content Pipeline

> Source: extracted from project README and merged with the former docs/content-pipeline.md, 2026-05-25.

## Build Architecture

How tutorial markdown becomes deployed HTML, and how code becomes deployed apps. Three independent trigger paths share the parser pipeline but write to different targets.

```mermaid
flowchart TB
    subgraph sources[Source repositories]
        ProdRepos["sap-tutorials/*<br/>(public tutorial repos)"]
        ContribRepos["sap-tutorials/*-Contribution<br/>(legacy dual-repo QA source)<br/>+ PR branches of single-repo topics"]
        ThisRepo["this repo<br/>(db/, srv/, srv-qa/, app/,<br/>hugo/, hugo-apps/, scripts/)"]
    end

    subgraph triggers[Build triggers]
        DeployCI["deploy.yml<br/>(push to main / manual)"]
        RebuildCI["rebuild-content.yml<br/>(schedule / manual / TUTORIAL_SLUG)"]
        QaCI["rebuild-content-qa.yml<br/>(repository_dispatch from a<br/>-Contribution repo or a<br/>single-repo tutorial-pr.yml)"]
        Local["local dev<br/>(npm run dev / cds watch)"]
    end

    subgraph fetch[Fetch + parse]
        FetchProd["scripts/fetch-tutorials.ts<br/>--target hugo<br/>cache: .tutorial-cache/"]
        FetchQa["scripts/fetch-tutorials.ts<br/>--target hugo --channel qa<br/>cache: .tutorial-cache-qa/"]
        Parsers["scripts/parsers/<br/>(v1 ACCORDION, v2 H3,<br/>images, options, rules,<br/>sanitize-html)"]
    end

    subgraph hugoBuild[Hugo render]
        HugoProd["hugo --minify<br/>→ hugo/public/"]
        HugoQa["hugo --config hugo.qa.toml<br/>→ hugo/public-qa/"]
    end

    subgraph apps[App bundles]
        AdminShell["app/admin-shell<br/>(UI5 + 50+ Fiori Elements)"]
        Analytics["app/analytics-explorer<br/>(Vue 3 + Vite + Monaco)"]
        Scanner["app/scanner<br/>(UI5)"]
        Display["app/display-app<br/>(Vue 3 + Vite)"]
        Drawings["app/display-app-drawings<br/>(Vue 3 + Vite)"]
        HugoApps["hugo-apps/<br/>(~50 Vue 3 islands)"]
    end

    subgraph mta[MTA assembly]
        CdsBuild["cds build --production<br/>→ gen/srv, gen/srv-qa,<br/>gen/db, gen/db-qa"]
        ApprouterBuild["approuter build<br/>(copies hugo/public + qa<br/>+ admin-ui + analytics-ui<br/>+ scanner-ui into static/)"]
        Mbt["mbt build<br/>→ mta_archives/<br/>tutorials-ims_*.mtar"]
    end

    subgraph publish[Content publish]
        PublishProd["publish-content.ts<br/>delta-aware, gzip,<br/>sha256 hash compare"]
        PublishQa["publish-content.ts<br/>--channel qa<br/>(delta; slug-scoped via PUBLISH_SLUG,<br/>--force for full re-seed)"]
    end

    subgraph deployed[Deployed targets]
        SrvDeployed["tutorials-srv +<br/>tutorials-approuter"]
        SrvQaDeployed["tutorials-srv-qa"]
        HanaProd[("tutorials-hana<br/>(ContentFiles +<br/>ContentManifest BLOBs)")]
        HanaQa[("tutorials-hana-qa")]
        LocalSqlite[("local SQLite<br/>or hybrid HANA<br/>via cds bind")]
    end

    ProdRepos --> FetchProd
    ContribRepos --> FetchProd
    ContribRepos --> FetchQa

    Local --> FetchProd
    DeployCI --> FetchProd
    RebuildCI --> FetchProd
    QaCI --> FetchQa

    FetchProd --> Parsers
    FetchQa --> Parsers
    Parsers --> HugoProd
    Parsers --> HugoQa

    Local --> HugoProd
    Local -.->|cds watch| LocalSqlite

    ThisRepo --> CdsBuild
    ThisRepo --> AdminShell
    ThisRepo --> Analytics
    ThisRepo --> Scanner
    ThisRepo --> Display
    ThisRepo --> HugoApps
    HugoApps --> HugoProd

    DeployCI --> CdsBuild
    DeployCI --> AdminShell
    DeployCI --> Analytics
    DeployCI --> Scanner
    DeployCI --> Display

    CdsBuild --> Mbt
    AdminShell --> ApprouterBuild
    Analytics --> ApprouterBuild
    Scanner --> ApprouterBuild
    HugoProd --> ApprouterBuild
    HugoQa --> ApprouterBuild
    ApprouterBuild --> Mbt
    Display --> Mbt

    Mbt -->|cf deploy| SrvDeployed
    Mbt -->|cf deploy| SrvQaDeployed
    Mbt -->|hdb deployer| HanaProd
    Mbt -->|hdb deployer| HanaQa

    HugoProd --> PublishProd
    HugoQa --> PublishQa
    RebuildCI --> PublishProd
    QaCI --> PublishQa
    PublishProd -->|"POST /content/publish<br/>(bearer)"| SrvDeployed
    PublishQa -->|"POST /content/publish<br/>(bearer)"| SrvQaDeployed
    SrvDeployed -.->|gzip BLOBs| HanaProd
    SrvQaDeployed -.->|gzip BLOBs| HanaQa

    classDef trigger fill:#fef3e7,stroke:#d97706,color:#92400e
    class DeployCI,RebuildCI,QaCI,Local trigger
    classDef target fill:#e7f4ee,stroke:#15803d,color:#14532d
    class SrvDeployed,SrvQaDeployed,HanaProd,HanaQa,LocalSqlite target
```

**Notes:**

- **Local dev** uses in-memory SQLite by default (`cds watch`); use `npm run dev:hybrid` for the full stack against real HANA via `cds bind`.
- **`deploy.yml` does NOT publish content** — it deploys the apps and HDI schemas. The post-deploy step triggers `rebuild-content.yml` to populate HANA. This separation lets content rebuilds run independently of code deploys (a single tutorial fix doesn't require redeploying the srv).
- **`rebuild-content.yml` runs in one of three scopes** — `catalog-only` (~1 min, admin Mission/Group/etc. saves), `slug-targeted` (~2 min, one-tutorial fix), `full` (~10 min, everything). Manual `gh workflow run ... -f slug=<slug>` auto-infers `slug-targeted`. Admin writes auto-classify per entity via [srv/lib/_classify-rebuild-mode.js](../../../srv/lib/_classify-rebuild-mode.js). Full runbook: [rebuild-content-workflow.md](../operations/rebuild-content-workflow.md).
- **QA channel** is end-to-end isolated: separate fetch cache (`.tutorial-cache-qa/`), separate Hugo config (`hugo.qa.toml`), separate srv (`tutorials-srv-qa`), separate HDI (`tutorials-hana-qa`), separate API key (`CONTENT_API_KEY_QA`). It never touches prod tables.
- **QA source depends on the repo's authoring model.** Legacy dual-repo topics: QA is built from `<topic>-Contribution` (`notify-qa.yml` dispatches `tutorial-qa-updated`). Single-repo topics (#1729, see [ADR 0007](../../decisions/0007-single-repo-authoring.md)): the PR workflow `tutorial-pr.yml` dispatches the same event with `source_repo` + `source_ref` (the PR head SHA), and `/tutorials-qa/<slug>` is built from the PR branch. See [QA vs prod discovery](#qa-vs-prod-discovery-and-single-repo-source-override).
- **VSCode extension preview is in-process** — Hugo binary bundled into `tutorials-srv-qa`'s deploy artifact, shells out per request to render markdown into HTML using `preview-site/` layouts. No content is persisted; tmpdir is cleaned per call.

## Build Pipeline

Two parallel content pipelines feed two HDI containers. Both end at `POST /content/publish` on a CAP srv app — there is no static-file fallback for tutorial HTML.

### Prod pipeline → `tutorials-hana`

```
sap-tutorials GitHub repos (live discovery via discoverAllTutorials)
  ↓
scripts/fetch-tutorials.ts --target hugo            (cached in .tutorial-cache/)
  ├─ scripts/parsers/*                              parse frontmatter, steps, images, options
  ├─ fetchRulesVr() → .tutorial-cache/*.rules.vr    quiz data (public repo first for single-repo topics, else *-Contribution)
  ├─ sidecars (*.validation-rules.json, *.validate-answer.json, *.contributors.json, ...)
  │                                                 reference answers go to HANA, never into public HTML
  └─ writes hugo/content/tutorials/*.md             (gitignored; correctAnswer(s) stripped on channel=prod)

CAP_BASE_URL/build/catalog (unauth)
  ↓
hugo/content/missions/*.md, groups/*.md             mission + completion-path pages

build:css   → PostCSS Fundamental Styles → hugo/assets/css/sap-fundamental.css
build:apps  → Vite bundles hugo-apps/ Vue 3 islands → hugo/static/js/*.js
              (navigator, app-space, event-display, nav-dropdown, scanner-vue,
               tutorial-feedback, tutorial-rating, cmd-palette, me)
build:highlight → syntax-highlights .cds samples

build:hugo  → hugo --minify → hugo/public/                       (full site, incl. tutorials/)
  ↓
scripts/publish-content.ts                          SHA-256 diff vs GET /content/hashes
  ↓                                                 gzip → base64 → POST /content/publish
                                                    (CONTENT_API_KEY bearer; --force to bypass delta)
CAP srv (tutorials-srv) /content/publish
  ↓
ContentFiles + ContentManifest BLOBs in tutorials-hana
  ↓
GET /tutorials/{slug}  →  approuter rewrites → /content/tutorials/{slug}
                          → decompress, ETag, bounded LRU cache (50MB)
```

> Tutorials are **explicitly removed** from `approuter/static/` during build (`rm -rf approuter/static/tutorials`). Hugo `public/tutorials/*` exists only as the source for `publish-content.ts`.

### QA channel pipeline → `tutorials-hana-qa`

Parallel author-preview track. Discovery enumerates only `*-Contribution` repos (legacy dual-repo model); single-repo topics are built from the PR branch via the source override (see below). Gated by XSUAA scope `Tutorial.Author`, never touches prod tables.

```
*-Contribution GitHub repos (ONLY_CONTRIBUTION_REPOS=true)
  + for single-repo PRs: TUTORIAL_SOURCE_REPO / TUTORIAL_SOURCE_REF override (slug-targeted)
  ↓
fetch-tutorials:qa  → .tutorial-cache-qa/  (.channel marker prevents cross-contamination)
  ↓
build:qa  → hugo --config ../hugo.qa.toml → hugo/public-qa/
              (strips Joule FAB, rating, completion buttons, progress UI)
  ├─ verify-qa-build.ts  fails the build if QA-only stripping didn't apply
  ↓
publish-content:qa  (delta by default; PUBLISH_SLUG scopes to the changed slug; --force = full re-seed; CONTENT_API_KEY_QA)
  ↓
tutorials-srv-qa /content/publish
  ↓
ContentFiles + ContentManifest in tutorials-hana-qa
  ↓
GET /tutorials-qa/{slug}  (XSUAA + Tutorial.Author at approuter)
```

QA srv re-renders tutorials at runtime using `srv-qa/lib/parsers.bundle.mjs`, produced by `prebuild:parsers-bundle` (esbuild ESM bundle of `scripts/parsers/`). This lets the QA srv accept author-pushed markdown without rebuilding Hugo per author.

#### QA vs prod discovery and single-repo source override

Discovery (`discoverFromGitHub()` / `discoverFromRest()` in `scripts/parsers/github.ts`) is driven by two env flags: `ONLY_CONTRIBUTION_REPOS=true` (QA channel) keeps **only** `*-Contribution` repos; the prod default excludes them (unless `INCLUDE_CONTRIBUTION_REPOS=true`). Archived repos are always skipped, so an archived `-Contribution` repo of a migrated topic drops out of QA discovery automatically.

That means QA discovery alone can never see a single-repo topic's pull request. `applySourceOverride()` in `scripts/fetch-tutorials.ts` closes the gap: when `TUTORIAL_SOURCE_REPO` and/or `TUTORIAL_SOURCE_REF` are set, the channel is **not** `prod`, and the run has a slug filter (`TUTORIAL_SLUG`/`TUTORIAL_SLUGS`), each filtered slug is re-pointed at that repo and ref (existing discovery entry is overwritten; unknown slugs are appended with branch `main` if no ref is given). Inputs are validated (`[A-Za-z0-9._-]` repo, `[A-Za-z0-9._/-]` ref); invalid values or an empty slug filter are a no-op. `rebuild-content-qa.yml` sets these from the dispatch payload (`client_payload.source_repo`/`source_ref`, falling back to `repo`/`sha`), which `tutorial-pr.yml` fills with the repo and the PR head SHA. Full-QA rebuilds without a slug filter ignore the override.

#### Single-repo `rules.vr` handling (#1729)

A repo is "single-repo" when `isSingleRepoRulesVrEnabled(repo)` is true: it is in `SINGLE_REPO_RULES_VR_DEFAULT_REPOS` (`scripts/parsers/github.ts`, currently `developer-advocates`) or named in env `SINGLE_REPO_RULES_VR_REPOS` (comma-separated, or `*` for all). The `-Contribution` suffix is ignored when matching. The same set is mirrored in `SINGLE_REPO_DEFAULTS` in `srv/lib/tutorial-links.js` (so the Admin Tutorials Lifecycle tab omits the `-Contribution` link); **both lists must be updated together**. `rebuild-content.yml` reads `scripts/parsers/github.ts` from `main` at run time.

- **`fetchRulesVr(slug, repo, branch)`** tries candidates in order: for an enabled repo, the public `<repo>` first, then `<repo>-Contribution` (on 404); for any other repo, `-Contribution` only. The ETag sidecar is stored as `<sourceRepo>|<etag>` for the public repo (bare `<etag>` for `-Contribution`) so switching source never sends a mismatched `If-None-Match`. No token means cached copy or `null`; a 404 at every candidate returns `null` (stale validation is dropped).
- **Sentinel parsing.** `rules.ts` exports `STORED_IN_IMS_SENTINEL` (`@stored-in-ims`). A question with no `[x]` and the sentinel is recorded as "answer stored server-side".
- **Sidecars to HANA.** For each tutorial the fetch step writes, next to the cached markdown, `<slug>.validation-rules.json` (all rules incl. answers, from `collectAllRules`), `<slug>.validate-answer.json` (AI-judged specs), `<slug>.codecheck.json` (CodeCheck specs), `<slug>.challenge-answers.json` and `<slug>.contributors.json`. `publish-content.ts` posts them (hash-diffed against `/content/validation-rule-hashes` and `/content/contributor-hashes`) to `/content/publish-validation-rules-bulk`, `/content/validate-answer-specs`, `/content/code-check-specs`, `/content/challenge-answers`, and `/content/publish-contributors-bulk` (prod channel only; skipped on `--channel qa`). Publish handlers preserve the stored `correctAnswer` / `referenceSolution` when the incoming rule/spec carries `@stored-in-ims`, verifying normalized `(ruleType, questionText, options)` fingerprints on `[VALIDATE_N]` questions (#3422) and promoting any pre-staged `StagedRulesVrAnswers` rows for brand-new tutorials (#3420, #3421).
- **`stripPublicValidationAnswers()`** (`scripts/parsers/rules.ts`, called after the sidecars are snapshotted) deletes `correctAnswer`/`correctAnswers` from every question before frontmatter emission. It runs on `channel=prod` for **every** repo, migrated or not. On the QA channel client answers are kept (author preview grades locally) unless the source already carries the sentinel; AI-authored text questions never keep `correctAnswer`.
- **`POST /content/validate-rule`** (`srv/lib/check-validation-rule-handler.js`, mounted in `srv/server.js`) is the anonymous grader for stripped deterministic types (`single-choice`, `multiple-choice`, `exact-match`, `alpha-only`). Body `{ tutorialSlug, stepNumber, answers }`, response `{ correct, perQuestion: [{ id, correct }] }`; max 25 questions per call, 5000 chars per answer, 64 KB body; per-IP limit 60 requests/minute (429). No LLM calls. It reads `TutorialValidationRules` and is deliberately **not** on `srv-qa` (see `scripts/check-srv-qa-route-drift.ts`). Details: [validation-widget.md](validation-widget.md).
- **Contributor preservation.** `buildContributorsSidecar(..., { preserveExisting: isSingleRepoRulesVrEnabled(repo) })` makes the contributors publish a union with existing `TutorialContributors` rows, so contributors pinned in HANA survive the post-migration git history compaction (`TutorialMeta` likewise keeps historic `createdAt`).

Operator runbook: [single-repo-migration-runbook.md](../operations/single-repo-migration-runbook.md). Decision record: [ADR 0007](../../decisions/0007-single-repo-authoring.md).

### Standalone app builds

Each lives in its own subtree and copies a `dist/` (or `webapp/`) into the AppRouter's `static/<route>/` during MTA build:

| Source | Built by | Approuter path |
| --- | --- | --- |
| `app/admin-shell/` | `build:admin` | `static/admin-ui/` |
| `app/analytics-explorer/` | `build:analytics-explorer` | `static/analytics-ui/` |
| `app/display-app/` | `build:display` | `static/display-app/` |
| `app/scanner/webapp/` | (UI5 — copied directly) | `static/scanner-ui/` |
| `hugo-apps/scanner-vue` (island) | `build:apps` | `hugo/static/js/scanner-vue.js` (loaded as `<script>` from Hugo) |

### Build orchestration

`build:all` chains the pieces in order:

```
prebuild (parsers bundle)
  → fetch-tutorials --regenerate
  → build:css → build:apps → build:analytics-explorer
  → copy-joule-vendor → build:hugo → build:highlight → build:display
```

During `build:all`, the fetch step calls `GET /build/homepage-shelves` from the CAP backend and bakes the result into `hugo/data/homepage_shelves.json`. This JSON drives the verb-spine previews, the comprehensive directory footer, and the per-verb sub-page shelf listings — the same pattern used by `/build/catalog` for missions and groups.

Admin shell (`build:admin`) and QA pipeline (`fetch-tutorials:qa` → `build:qa` → `publish-content:qa`) are not in `build:all` — they're run independently or via `qa:full` for the QA loop. Tutorials must be fetched at least once before `dev` or `build:hugo` (otherwise `hugo/content/tutorials/` is empty).

### Asset-hash retention (#1604 follow-up)

After `build:hugo` (and before `mbt build`), `scripts/retain-asset-bundles.cjs` unions the current build's content-hashed JS and CSS files in `hugo/public/js/` and `hugo/public/css/` with bundles carried forward from the live approuter. The result is written to `hugo/public/_retained-assets.json` — a served manifest of all retained bundles; the approuter builder copies `hugo/public/` into `approuter/static/`, so the manifest ends up exposed at `/_retained-assets.json` for the next build's retention step to read. Each entry is `{ file, firstSeenMs }`.

Key properties:

- **48-hour window** — any prior bundle whose `firstSeenMs` is within 48 hours of the current build timestamp is carried forward (downloaded from the live approuter and placed into the appropriate `hugo/public/js/` or `hugo/public/css/` directory). Bundles older than 48 h are pruned from the manifest.
- **Fail-open** — if the live approuter is unreachable or the prior manifest fetch fails, the step completes using only current files and exits 0; no build is blocked.
- **Safe to union** — content-hashed filenames are immutable (the hash is derived from file content), so adding prior bundles alongside current ones can never overwrite live files. The union prevents `<script src>` references baked into cached HTML from new deploy rotates the hashes.
- **Local deploy requires `APPROUTER_URL`** — Carry-forward depends on fetching the prior manifest from a deployed approuter; CI sets this per environment, but a local `build:all`/`mbt build` deploy must `export APPROUTER_URL=<deployed-approuter-url>` beforehand, or retention will carry only the current build's bundles (fail-open, no error).

### Parsers (scripts/parsers/)

The fetch step (`scripts/fetch-tutorials.ts`) hands raw markdown + repo metadata to `composeTutorial()` (`compose.ts`), which orchestrates format detection, content transforms, and Hugo frontmatter emission. The same module set is bundled into `srv-qa/lib/parsers.bundle.mjs` (via `prebuild:parsers-bundle`) and re-used at runtime by the QA srv to render author-pushed drafts without re-running Hugo.

#### Format detection

| Parser | Detection | Delimiter |
| --- | --- | --- |
| `v2.ts` (current) | `parser: v2` in frontmatter | `###` (H3) headings = step titles |
| `v1.ts` (legacy) | Default | `[ACCORDION-BEGIN]` / `[ACCORDION-END]` markers |

Both produce the same in-memory `Tutorial` shape (`types.ts`) so downstream consumers don't branch on format.

#### Module map

| File | Role |
| --- | --- |
| `compose.ts` | Orchestrator — selects v1/v2, runs transforms, returns the rendered tutorial |
| `v1.ts` / `v2.ts` | Format-specific step splitters |
| `frontmatter.ts` | gray-matter wrapper, typed against `TutorialFrontmatter` |
| `frontmatter-utils.ts` | Tag humanization (preserves SAP/HANA/CAP/BTP/etc. acronyms), prerequisite list splitting |
| `render-frontmatter.ts` | Emits the YAML frontmatter Hugo consumes (escapes Hugo delimiters, formats tags) |
| `hugo-delimiters.ts` | Escapes `{{` / `}}` in tutorial source so Hugo doesn't interpret them as templates |
| `images.ts` | Rewrites relative image paths to `raw.githubusercontent.com` CDN URLs |
| `image-dimensions.ts` | Extracts width/height (cached on disk) so Hugo can emit `<img>` size attrs and avoid layout shift |
| `options.ts` | Converts `[OPTION BEGIN]` / `[OPTION END]` blocks into Vue/Hugo shortcodes |
| `sanitize-html.ts` | Strips unsafe HTML embedded in tutorial source |
| `rules.ts` | Parses `rules.vr` quiz files (fetched from the public repo for single-repo topics, else `*-Contribution`; answers may be the `@stored-in-ims` sentinel) into `ValidationQuestion` objects |
| `cap.ts` | Fetches mission/group catalog from `CAP_BASE_URL/build/catalog` for mission/group page generation |
| `github.ts` | `discoverAllTutorials()` + commit metadata; honors `EXCLUDED_REPOS` and `TUTORIAL_SLUG` for single-slug rebuilds |
| `recommendations.ts` | Computes related-tutorial suggestions from the catalog graph |
| `types.ts` | Shared TS types (`Tutorial`, `TutorialFrontmatter`, `Step`, `ValidationQuestion`, `TutorialNavEntry`) |
| `index.ts` | Re-exports for the QA-srv runtime bundle |
| `discovery-baseline.json` | Snapshot of `discoverAllTutorials()` output — third-tier discovery fallback when GitHub is unreachable |

#### Shared transforms (in compose order)

1. `frontmatter.ts` extracts YAML
2. v1/v2 splits the body into ordered steps
3. `images.ts` + `image-dimensions.ts` rewrite + size image references
4. `options.ts` converts option blocks
5. `sanitize-html.ts` strips unsafe HTML
6. `hugo-delimiters.ts` escapes `{{` / `}}`
7. `rules.ts` injects `ValidationQuestion[]` into the matching steps
8. `render-frontmatter.ts` emits the Hugo `.md` file

For OS-conditional content (Windows / macOS / Linux / BAS variants), the parser consults
`scripts/parsers/os-classifier.ts`, a fuzzy-match dictionary that canonicalizes the messy
real-world OS labels in OPTION blocks. OS-flavored groups emit a new `{{< os-options >}}`
shortcode (one panel per canonical OS, with combined labels like "Mac and Linux" duplicating
their body across multiple panels). The page-level `hasOsOptions: true` frontmatter flag is
auto-injected when any group on the page is classified OS — the OP layout uses it to
conditionally render the global OS picker. Author override via the `osOverrides:` frontmatter
key when the heuristic misclassifies. See the spec at
[docs/superpowers/specs/2026-06-09-173-os-conditional-content-design.md](../../superpowers/specs/2026-06-09-173-os-conditional-content-design.md).

### Navigator Catalog (`GET /build/navigator`)

The navigator endpoint exposes tutorial reachability via three independent data paths, allowing front-ends to surface tutorials through missions, groups, or as standalone learnings.

| Data Path | Source | Mapping |
| --- | --- | --- |
| **Mission tutorials** | `NavigatorCatalog` SQL view + Mission `CompletionPathItems` where `taskType='TUTORIAL'` | Direct tutorial references inside mission completion paths |
| **Nested group tutorials** | Mission `CompletionPathItems` where `taskType='GROUP'` (JS-side expansion) | Handler expands nested Groups, pairs each tutorial with its parent mission + group |
| **Standalone groups** | `Groups.published=true` with no Mission link + `GroupPathItems` (JS-side scan) | Tutorials reachable through published Groups without a mission parent; emitted as `(group, tutorial)` pairs with `missionId=null` |

Response shape (top-level fields):

- **`missions[]`** — mission summary refs (existing)
- **`groups[]`** — Group refs including standalone published Groups
- **`tutorialMappings[]`** — array of `{ slug, missionId, missionTitle, missionSlug, groupId, groupTitle, groupSlug, prev, next }` tuples (mission fields are null for standalone-Group tutorials; `prev`/`next` are slug strings or null for end-of-path)
- **`checkpointMappings[]`** — NEW — array of `{ title, missionId, missionTitle, missionSlug, pathId, pathSlug, itemOrder }` milestone markers from `CompletionPathItems` where `taskType='CHECKPOINT'` (currently consumer-side TODO for rendering)

Handler: [srv/lib/navigator-catalog.js](../../../srv/lib/navigator-catalog.js) — in-memory cache (5-minute TTL, auto-invalidated on AdminService writes to Missions, Groups, or CompletionPath* entities).

### Cache

Two parallel cache directories — one per channel — back the fetch step. Both are gitignored.

| Path | Channel | Source repos |
| --- | --- | --- |
| `.tutorial-cache/` | prod | All `sap-tutorials` repos minus `EXCLUDED_REPOS` |
| `.tutorial-cache-qa/` | QA | `*-Contribution` repos only (`ONLY_CONTRIBUTION_REPOS=true`); single-repo PRs via `TUTORIAL_SOURCE_REPO`/`REF` override |

`.tutorial-cache-qa/` carries a `.channel` marker file. `npm run dev` warns if the cache content channel doesn't match the build target — switching channels without clearing the cache silently mixes prod and draft content.

#### Cache contents

| Artifact | Purpose | Invalidation |
| --- | --- | --- |
| `<slug>.md` | Raw tutorial markdown from GitHub | SHA mismatch via `<slug>.sha` |
| `<slug>.sha` | SHA-256 of the upstream `.md` for change detection | Replaced on each fetch |
| `<slug>.rules.vr` | Quiz validation rules (from the public repo for single-repo topics, else `*-Contribution`, via `fetchRulesVr()`; ETag-revalidated, see #1940) | SHA mismatch |
| `_discovery.json` | Output of `discoverAllTutorials()` — slug → repo + path map | Per-fetch refresh; falls back to `scripts/parsers/discovery-baseline.json` if GitHub unreachable |
| `cap-catalog.json` | `CAP_BASE_URL/build/catalog` snapshot (missions, completion paths) | 24h TTL (`CACHE_TTL_MS` in `parsers/cap.ts`) |
| `github-meta.json` / `github-meta.v2.json` | Commit author + timestamp metadata per slug | Per-fetch (rate-limited; honor `GITHUB_TOKEN`) |
| `image-dimensions.json` | Width/height for every referenced image (avoids layout shift) | Manual delete only — extraction is expensive |
| `errors.json` | Fetch error log (per slug, last attempt) | Overwritten per run |
| `_prod-tut.html` | Captured production HTML used for parser-output comparison | Manual |
| `quarantine/` | Tutorials that failed validation (`scripts/validate-tutorials.ts`) | Created on demand |

#### Invalidation

- Whole-cache reset: `rm -rf .tutorial-cache/` (or `.tutorial-cache-qa/`) — forces a full re-fetch from GitHub.
- Single slug: delete `<slug>.md` and `<slug>.sha`. The `rebuild-content.yml` workflow does this when an author dispatches the workflow with the optional `slug` input — it busts that one slug, regenerates the rest from cache, and skips the `RepoCatalog` baseline upload so the partial run doesn't overwrite it.
- Catalog only: delete `cap-catalog.json` to force a fresh CAP fetch before the 24h TTL expires.
- Images: delete `image-dimensions.json` only when image references change shape (rare).

## Detailed Content Pipeline


Complete flow of tutorial content from GitHub source to end-user delivery, including exception handling, versioning, and tracking.

### Pipeline Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                        CONTENT PIPELINE                                  │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  ┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────────────┐  │
│  │  FETCH   │───▶│  PARSE   │───▶│  BUILD   │───▶│     PUBLISH      │  │
│  │ (GitHub) │    │ (MD→AST) │    │  (Hugo)  │    │ (Delta → HANA)   │  │
│  └──────────┘    └──────────┘    └──────────┘    └──────────────────┘  │
│       │                                                    │             │
│       ▼                                                    ▼             │
│  .tutorial-cache/                               ContentFiles (BLOB)      │
│  errors.json                                    ContentManifest          │
│                                                                          │
│                        ┌──────────────────┐                              │
│                        │      SERVE       │◀── LRU Cache (50MB)          │
│                        │ (Decompress+ETag)│                              │
│                        └──────────────────┘                              │
│                                 ▲                                        │
│                                 │                                        │
│                        AppRouter /tutorials/*                             │
└─────────────────────────────────────────────────────────────────────────┘
```

---

### Phase 1: Fetch (`scripts/fetch-tutorials.ts`)

Downloads tutorial markdown from the `sap-tutorials` GitHub organization.

### Steps

| Step | Action | Concurrency | Output |
|------|--------|-------------|--------|
| 1.1 | GraphQL discovery of repos | Sequential (paginated, 100/page) | `.tutorial-cache/_discovery.json` |
| 1.2 | Batch metadata prefetch | 3 repos × 20 tutorials/batch | `.tutorial-cache/github-meta.v2.json` |
| 1.3 | Download markdown | 5 concurrent tutorials | `.tutorial-cache/{slug}.md` + `.sha` |
| 1.4 | Parse & transform | Inline (per tutorial) | `hugo/content/tutorials/{slug}.md` |
| 1.5 | Fetch CAP catalog | Single request | `.tutorial-cache/cap-catalog.json` |
| 1.6 | Generate navigation | Inline | `hugo/content/tutorials/_nav.json` |

### Cache Strategy (SHA-based)

```text
For each tutorial slug:
  local_sha  = read .tutorial-cache/{slug}.sha
  remote_sha = latest commit SHA from GitHub

  if local_sha == remote_sha → use cached .md (status: "cached")
  if local_sha != remote_sha → re-fetch .md (status: "refreshed")
  if no local file           → fetch new   (status: "fetched")
```

Cache stored in `.tutorial-cache/` (gitignored). Delete directory to force full re-fetch.

### Exception Handling

| Failure | Scope | Behavior | Recovery |
|---------|-------|----------|----------|
| Markdown 404 | Single tutorial | Error thrown, caught | Logged to `errors.json`; pipeline continues |
| GitHub rate limit | Batch | Batch metadata fails | Fallback metadata applied (`{lastCommitSha: '', ...}`) |
| GraphQL errors | Discovery | Warnings logged | Continues with discovered repos |
| rules.vr fetch fail | Single tutorial | Returns cached copy on transient error, else null | Tutorial proceeds without quiz data (a 404 at every candidate repo drops stale validation) |
| CAP catalog fail | All missions | Warning logged | Proceeds without mission/group assignments |
| Network timeout | Per request | Standard fetch rejection | Caught per-tutorial; logged |

### Error Tracking

Failed tutorials are written to `.tutorial-cache/errors.json`:

```json
[
  {
    "slug": "tutorial-slug",
    "repo": "sap-tutorials/repo-name",
    "error": "HTTP 404: Not Found",
    "timestamp": "2026-05-05T10:30:00.000Z"
  }
]
```

---

### Phase 2: Parse (`scripts/parsers/`)

Transforms raw markdown into Hugo-compatible content pages.

### Parser Selection

Determined by frontmatter field `parser: v2`:
- **V2** (current): H3 headings (`###`) delimit steps
- **V1** (legacy): `[ACCORDION-BEGIN]` / `[ACCORDION-END]` markers

### Transformations Applied

| Parser | File | Transformation |
|--------|------|----------------|
| Frontmatter | `parsers/frontmatter.ts` | Extract YAML metadata (title, level, tags, time) |
| Steps | `parsers/steps.ts` | Split into numbered steps with titles |
| Images | `parsers/images.ts` | Resolve relative paths → `raw.githubusercontent.com` CDN URLs |
| Options | `parsers/options.ts` | `[OPTION BEGIN]`/`[OPTION END]` → Hugo shortcodes |
| Rules | `parsers/rules.ts` | Parse `.rules.vr` quiz validation files |
| CAP | `parsers/cap.ts` | Inject mission/group metadata from build catalog |
| HTML | Inline | Escape dangerous HTML; preserve allowed tags |

### Safety: HTML Escaping

- HTML outside code fences is escaped (prevents XSS in rendered tutorials)
- Allowed tags preserved: `TutorialStep`, `OptionTabs`, `template`
- Component tag balancing: missing closing tags auto-added

---

### Phase 3: Build (Hugo)

Standard Hugo static site generation.

```bash
npm run build:hugo  # → hugo/public/tutorials/*/index.html
```

Output: One `index.html` per tutorial slug in `hugo/public/tutorials/`.

---

### Phase 4: Publish (`scripts/publish-content.ts`)

Delta-aware upload of changed tutorial HTML to SAP HANA Cloud.

### Delta Detection Algorithm

```text
1. Scan hugo/public/tutorials/ for index.html files
2. Compute SHA-256 hash of each local file
3. GET /content/hashes → { slug: remoteHash }
4. Compare:
   - slug in local but not remote     → NEW (publish)
   - local hash != remote hash        → MODIFIED (publish)
   - local hash == remote hash        → UNCHANGED (skip)
5. If /content/hashes unreachable     → publish ALL (fail-open)
```

### Payload Construction

For each changed slug:
1. Read HTML file
2. Gzip compress
3. Base64 encode
4. Include `__nav__` special entry (navigation metadata)

```text
POST /content/publish
Authorization: Bearer <CONTENT_API_KEY>
Content-Type: application/json

{
  "trigger": "ci@<commit-sha>",
  "hugoVersion": "0.139.0",
  "files": {
    "tutorial-slug-1": "<base64-gzipped-html>",
    "tutorial-slug-2": "<base64-gzipped-html>",
    "__nav__": "<base64-gzipped-json>"
  }
}
```

### CLI Flags

| Flag | Effect |
|------|--------|
| `--dry-run` | Show what would change without uploading |
| `--force` | Skip `/content/hashes` round-trip and upload all local files (note: default delta mode is already correctness-equivalent to `--force` because the server carries forward unchanged slugs on commit) |
| `--verify-only` | Verify live `/content/hashes` against local build without publishing (exits 2 on mismatch) |
| `--heal` | Re-upload only slugs that failed hash verification |
| `--purge-orphans` | Soft-delete tutorials whose source markdown is no longer in upstream discovery (full mode only, capped) |
| `--verbose` | Extra logging of hash comparisons |

> **Chunked publish & post-publish verification:** `publish-content.ts` uses the chunked session protocol (`POST /content/publish/begin` → `/content/publish/append` batches → `/content/publish/commit`) so large payloads never fail on a single HTTP request, and automatically verifies `/content/hashes` after commit (**exits 2 on hash mismatch**). Every publish records `ContentManifest.initiator` (`ci/<run_id>` or `<user>@<hostname>`).
>
> **Content Pages from HANA (`page-<name>`):** In addition to `/tutorials/:slug`, non-homepage content pages (`/browse/`, `/topics/`, `/channels/`, `/teched/`, verb pages, sitemaps, etc.) are published as gzip BLOBs under the `page-<name>` key namespace and served by CAP at `/content/pages/*`.
>
> **Mutable `ContentCurrent` (Option B, #2017):** Content serving supports the mutable `ContentCurrent` table alongside `ContentHistory` / `ContentFiles` (gated by 3 env flags, emitting `X-Content-Source: db-current` vs `db`), with rollback replaying `ContentHistory`. See [tutorials-ims-gotchas.md](../reference/tutorials-ims-gotchas.md).

### Exception Handling

| Failure | Behavior |
|---------|----------|
| `/content/hashes` returns 503 | Treat all files as changed (publish all) |
| Network error on POST | Script exits with non-zero code |
| 401 Unauthorized | Missing/wrong `CONTENT_API_KEY` |
| 409 Conflict | Another publish in progress (retry later) |

### Slug canonicalization

Tutorial slugs are case-sensitive identifiers in the database (`Tutorials.slug`,
`ContentFiles.slug`, etc.) and the canonical form is **lowercase**. This is
enforced at:

- **Read path:** `serveHandler` in [srv/lib/content-store.js](../../../srv/lib/content-store.js)
  301-redirects any inbound mixed-case slug to its lowercase form before lookup.
- **Write path:** `upsertTutorialMetadata` in
  [srv/lib/content-publish-session.js](../../../srv/lib/content-publish-session.js)
  (and the legacy duplicate in [srv/lib/content-store.js](../../../srv/lib/content-store.js))
  lowercases every publish-payload key before `SELECT/INSERT/UPDATE`. The
  case-insensitive lookup uses raw SQL `LOWER("SLUG") = ?` via the
  [srv/lib/_tutorials-table.js](../../../srv/lib/_tutorials-table.js) helper so it
  matches legacy mixed-case rows that were seeded before the canonical
  rule was adopted.

Source markdown filenames in the `sap-tutorials` GitHub org are not policed
for case (some ship with uppercase, e.g. `abap-environment-sbpa-workflow-extend-RAP-App`).
Both surfaces must therefore canonicalize independently.

If you ever see a tutorial display "0 steps" on the group/mission catalog page
while the tutorial itself renders correctly, suspect a case mismatch between
`Tutorials.slug` (catalog FK target) and the slug the publisher wrote
metadata under. The one-shot repair is
[scripts/repair-mixed-case-tutorial-duplicates.cjs](../../../scripts/repair-mixed-case-tutorial-duplicates.cjs)
(dry-run by default; pass `--apply` to mutate).

The same case-insensitive pattern is applied to `serveHandler`'s
soft-delete status check around the `SELECT.from(Tutorials).where({ slug })`
lookup (the lookup that detects whether a Tutorials row has been soft-deleted
via `status='INACTIVE'`). Without the case-insensitive lookup, an admin
soft-delete via AdminService would silently fail to 404 the URL when the
canonical slug shipped mixed-case — the exact-match `where({ slug })`
would miss the row. A defensive multi-row preference picks the ACTIVE
row when both an INACTIVE legacy row and an ACTIVE legacy row coexist
for the same lowercased slug.

The repair script `scripts/repair-mixed-case-tutorial-duplicates.cjs`
hard-deletes orphan rows that have zero FK references and INACTIVE-flags
only when references survive (Steps, GroupPathItems, CompletionPathItems,
NgdsResults, TaskRecords). This avoids leaving INACTIVE landmines that
exact-match `where({ slug })` lookups might find as the soft-delete row
instead of the canonical ACTIVE row.

---

### Phase 5: Content Store (`srv/lib/content-store.js`)

Server-side persistence, versioning, and serving layer.

### Database Schema

```text
┌─────────────────────────────────┐    ┌───────────────────────────────────┐
│       ContentManifest            │    │          ContentFiles              │
├─────────────────────────────────┤    ├───────────────────────────────────┤
│ PK version: Integer              │    │ PK slug: String(255)              │
│    status: Enum                  │◀──▶│ PK version: Integer               │
│    trigger: String(500)          │    │    content: LargeBinary (gzip)    │
│    fileCount: Integer            │    │    contentHash: String(64)        │
│    totalSizeBytes: Int64         │    │    sizeBytes: Integer             │
│    changedSlugs: LargeString     │    │    compressedBytes: Integer       │
│    hugoVersion: String(20)       │    │    mimeType: String(100)          │
│    publishDurationMs: Integer    │    │    created_at: Timestamp          │
│    created_at: Timestamp         │    └───────────────────────────────────┘
│    updated_at: Timestamp         │
└─────────────────────────────────┘

ContentManifest.status:
  PUBLISHING  → in-progress write (transient)
  ACTIVE      → currently served to users
  SUPERSEDED  → replaced by newer version
  ROLLED_BACK → explicitly reverted
```

### Publish Handler (`POST /content/publish`)

```text
┌─ Acquire distributed lock (content-publish, 120s TTL) ─────────────────┐
│                                                                          │
│  1. Create manifest (status: PUBLISHING, version: max+1)                │
│  2. For each file in payload:                                            │
│     - Decode base64 → gzipped buffer                                    │
│     - Decompress → compute SHA-256                                       │
│     - Record: slug, version, content, hash, sizes                       │
│  3. Batch INSERT ContentFiles (groups of 50)                             │
│  4. Mark previous ACTIVE manifest → SUPERSEDED                          │
│  5. Update current manifest → ACTIVE + stats                            │
│  6. Invalidate LRU cache                                                 │
│  7. Log to PipelineLog                                                   │
│                                                                          │
└─ Release lock ──────────────────────────────────────────────────────────┘

Response 201:
{
  "version": 42,
  "filesWritten": 5,
  "totalSizeBytes": 1234567,
  "durationMs": 3200
}
```

### Concurrency Control

- **Distributed lock** via `JobLocks` table (expiry-based claiming)
- Lock key: `content-publish`
- TTL: 120 seconds (auto-expires if process crashes)
- Conflict response: `409 Conflict` with retry guidance

### Serve Handler (`GET /content/tutorials/:slug`)

```text
Request: GET /content/tutorials/abap-dev-create-table
         If-None-Match: "abc123..."

┌──────────────────────────────────────────────────────────┐
│ 1. Resolve active version from ContentManifest            │
│ 2. Check LRU cache (key: slug@version)                    │
│    ├─ HIT + ETag match → 304 Not Modified                │
│    ├─ HIT             → 200 (X-Content-Source: cache)    │
│    └─ MISS            → continue to DB                    │
│ 3. Query ContentFiles (slug + active version)             │
│    ├─ HANA: raw SQL (avoids LOB locator expiry bug)      │
│    └─ SQLite: CDS QL (unit tests)                        │
│ 4. Decompress gzip → HTML                                │
│ 5. Store in LRU cache                                     │
│ 6. Return 200 (X-Content-Source: db)                     │
│                                                           │
│ Headers:                                                  │
│   ETag: <contentHash>                                     │
│   Cache-Control: public, max-age=300                      │
│   Content-Type: text/html; charset=utf-8                  │
└──────────────────────────────────────────────────────────┘
```

### LRU Cache Details

| Parameter | Value |
|-----------|-------|
| Max size | 50 MB |
| Eviction | Least-recently-used |
| Invalidation | Full flush on publish or rollback |
| Per-entry TTL | 5 min (env `CONTENT_CACHE_TTL_MS`, `0` disables) |
| Key format | `{slug}@{version}` |

**TTL backstop (#2232).** Cross-instance coherence (#1621) drops cache entries on
publish/rollback by bumping a shared generation token that peer instances poll
(`content-cache-coherence.js`, `CONTENT_CACHE_CHECK_TTL_MS`=5s). If an instance
*misses* that bump (shared-store read miss, blue-green color split, fail-open
swallow), the entry previously had no time-based backstop and served stale HTML
until LRU eviction or `cf restart` — the 2026-09-10 #2228 incident (4 prod
`tutorials-srv` instances, `x-content-source: cache`, unchanged ETag, 100% of
requests, 10+ min). The per-entry TTL expires an entry **on read** after
`CONTENT_CACHE_TTL_MS` (default 5 min), so a missed bump self-heals within a
bounded window with zero manual intervention. A republish `set()` resets the
entry clock, so actively-updated content never expires mid-serve. The default is
baked in code (not a required env var) so a dropped `cf set-env` during
blue-green still self-heals. Expiries emit the `cache.ttl_expire` metric.

### HANA LOB Workaround

HANA BLOB columns return `Readable` streams with locators that expire before consumption when selected alongside non-BLOB columns in CDS QL. The content store uses **raw SQL** (`cds.run(sql)`) for BLOB retrieval on HANA, bypassing the CDS QL layer. SQLite (used in unit tests) uses standard CDS QL since it doesn't have this limitation.

---

### Phase 5.5: Embedding Hook (post-publish)

After the manifest goes `ACTIVE`, per-step embeddings are generated for RAG (Retrieval-Augmented Generation) in the Joule chat.

### Pipeline

```text
Hugo build → publish-content → /content/publish → manifest ACTIVE
                                                         ↓ setImmediate
                                                    embedSlugs(changed)
```

### Flow

1. **Immediate embed (non-blocking)** — After `POST /content/publish` completes and the manifest is marked `ACTIVE`, `srv/lib/content-store.js` schedules `embedSlugs(changedSlugs)` via `setImmediate`. The publish HTTP response returns immediately (201) without waiting for embeddings to complete.

2. **Hourly reconciliation** — A cron job at minute `:17` of every hour (`srv/jobs/embedding-reconciliation.js`, orchestrated in `srv/jobs/scheduler.js`) runs `runReconciliationJob`. It:
   - Re-embeds any step whose `contentHash` no longer matches the embedding row's stored `contentHash` (drift detection).
   - Embeds any rows in the active manifest that have no embedding yet.
   - Uses distributed locking via `runWithLock` (key: `embedding-reconciliation`, 30-minute timeout) for multi-instance safety.

3. **Daily orphan cleanup** — At 03:30 UTC, `srv/jobs/embedding-reconciliation.js` prunes embeddings for tutorials no longer in the active `ContentManifest`. This keeps the table bounded after content rollbacks or deletions.

All embeddings use the model specified in `ChatSettings.embeddingModel` (default: `text-embedding-3-small` via the `tutorials-aicore` AI Core destination).

---

### Phase 6: Rollback (`POST /content/rollback`)

Reverts to a previous content version without re-publishing.

```text
POST /content/rollback
Authorization: Bearer <CONTENT_API_KEY>
Body: { "targetVersion": 41 }  (optional — defaults to most recent SUPERSEDED)

Steps:
  1. Find target version (must be SUPERSEDED status)
  2. Current ACTIVE → ROLLED_BACK
  3. Target → ACTIVE
  4. Flush LRU cache
  5. Return new active version info
```

Rollback is instantaneous since all version data persists in `ContentFiles`.

---

### Phase 7: Garbage Collection (`srv/jobs/cleanup.js`)

Scheduled daily at 03:00 UTC by the job scheduler.

### Content Version Pruning

| Parameter | Default | Purpose |
|-----------|---------|---------|
| `keepCount` | 3 | Minimum superseded versions retained for rollback |
| `olderThanDays` | 7 | Only prune versions older than this |

```text
Candidates = ContentManifest WHERE
  status IN ('SUPERSEDED', 'ROLLED_BACK')
  AND created_at < (now - 7 days)

Candidates sorted by version DESC → skip first 3 (keepCount)
For remaining: DELETE ContentFiles + DELETE ContentManifest
```

**Safety**: Never touches `ACTIVE` or `PUBLISHING` manifests.

### Other Cleanup Tasks

| Task | Retention | Schedule |
|------|-----------|----------|
| Content version pruning | 3 versions / 7 days | Daily 03:00 |
| PipelineLog entries | 30 days | Daily 03:00 |
| StepFailures records | 90 days | Daily 03:00 |
| Unused tags | Immediate | Daily 03:00 |

---

### Tracking & Observability

### ContentManifest (Version History)

Each publish creates a manifest row tracking:
- Version number (monotonically increasing)
- Status lifecycle: `PUBLISHING → ACTIVE → SUPERSEDED`
- Trigger source (e.g., `ci@abc123`, `manual`)
- File count and total size
- List of all changed slugs (JSON array in `changedSlugs`)
- Hugo version used
- Server-side publish duration

### PipelineLog

Records all pipeline events (publishes, rollbacks) with timestamps, initiator, and outcome. Retained for 30 days.

### Response Headers (Serve)

| Header | Purpose |
|--------|---------|
| `X-Content-Source` | `cache` or `db` — indicates whether LRU cache was hit |
| `X-Content-Version` | Active manifest version number |
| `ETag` | SHA-256 hash of content (enables 304 responses) |
| `Cache-Control` | `public, max-age=300` (5-minute browser cache) |

### Error Surfaces

| Endpoint | Error | HTTP Code | Meaning |
|----------|-------|-----------|---------|
| `/content/publish` | Lock held | 409 | Another publish in progress |
| `/content/publish` | Bad token | 401 | Missing/invalid `CONTENT_API_KEY` |
| `/content/tutorials/:slug` | No active version | 503 | No content published yet |
| `/content/tutorials/:slug` | Slug not found | 404 | Tutorial not in active manifest |
| `/content/rollback` | No target | 404 | No SUPERSEDED version available |
| `/content/hashes` | No active version | 503 | No content published yet |

---

### End-to-End Flow (CI/CD)

```text
┌─ CI Pipeline ───────────────────────────────────────────────────────────┐
│                                                                          │
│  1. npm install                                                          │
│  2. npm run fetch-tutorials          ← GitHub → .tutorial-cache/        │
│  3. npm run build:all                ← Hugo → hugo/public/              │
│  4. npm run publish-content          ← Delta → HANA (ContentFiles)      │
│     └─ CONTENT_API_KEY required                                          │
│     └─ CAP_BASE_URL points to deployed srv                               │
│  5. npm run test:smoke               ← Verify /tutorials/* responds     │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### Environment Variables

| Variable | Required By | Purpose |
|----------|-------------|---------|
| `GITHUB_TOKEN` | fetch | Avoid GitHub API rate limits |
| `CONTENT_API_KEY` | publish, rollback | Bearer token for write operations |
| `CAP_BASE_URL` | fetch (catalog), publish | Target CAP server URL |
| `SMOKE_BASE_URL` | smoke tests | AppRouter URL for integration tests |

---

### Performance Metrics

Based on recent runs (May 2026) against the full tutorial corpus of **1,378 tutorials** across **1,387 repos** in the `sap-tutorials` GitHub organization.

### Dataset Profile

| Metric | Value |
|--------|-------|
| Total tutorials discovered | 1,387 |
| Successfully processed | 1,378 |
| Parse errors (malformed frontmatter) | 8 |
| Raw markdown cache size | 14.2 MB |
| Avg markdown file size | 10.5 KB |
| Built HTML files | 2,509 (includes step sub-pages) |
| Total HTML output | 60.6 MB |
| Avg HTML file size | 24.7 KB |
| Largest HTML file | 298 KB |
| Median HTML file | 19.6 KB |
| Gzip compression ratio | ~78% |
| Estimated HANA storage (compressed) | ~22.6 MB |

### Phase 1: Fetch Timing

#### Cached Run (regenerate from local `.tutorial-cache/`)

| Phase | Duration | Notes |
|-------|----------|-------|
| Discovery (GraphQL) | 0 ms | Skipped in `--regenerate` mode |
| Metadata prefetch | 0 ms | Skipped in `--regenerate` mode |
| Tutorial processing | 3.1 s | Parse + Hugo page generation |
| CAP missions/groups | 123 ms | Catalog fetch (0 missions if CAP not running) |
| **Total** | **3.2 s** | |

#### Per-Tutorial Stats (cached)

| Metric | Value |
|--------|-------|
| Average | 7 ms/tutorial |
| Slowest | 18 ms |
| Fastest | 3 ms |
| Throughput | 426.6 tutorials/sec |

#### Cold Run (fresh fetch from GitHub)

Estimated from concurrency settings and network characteristics:

| Phase | Estimated Duration | Notes |
|-------|-------------------|-------|
| Discovery (GraphQL) | 3–5 s | Paginated, ~14 pages × 100 repos |
| Metadata prefetch | 15–30 s | 3 concurrent repos × 20 tutorials/batch |
| Tutorial download | 60–90 s | 5 concurrent, ~1,378 fetches from `raw.githubusercontent.com` |
| Tutorial processing | 3–5 s | CPU-bound parsing (same as cached) |
| CAP missions/groups | 0.5–2 s | Single HTTP request to catalog endpoint |
| **Total (cold)** | **~90–130 s** | Dominated by GitHub API/network time |

GitHub rate limit: 5,000 requests/hour with `GITHUB_TOKEN`; unauthenticated: 60/hour (will fail for full corpus).

### Phase 3: Hugo Build

| Metric | Value |
|--------|-------|
| Input pages | ~2,500+ (tutorials + missions + groups + static) |
| Output size | 70 MB (full `hugo/public/`) |
| Typical build time | 5–10 s |
| Build command | `hugo --minify` |

### Phase 4: Publish Timing

#### Delta Publish (typical CI — 1–10 changed files)

| Step | Duration | Notes |
|------|----------|-------|
| Local hash computation | < 500 ms | SHA-256 of 2,509 files |
| Remote hash fetch (`GET /content/hashes`) | 200–500 ms | Network to BTP + HANA query |
| Delta calculation | < 10 ms | In-memory comparison |
| Gzip + base64 encoding | < 100 ms | For changed files only |
| Network upload | 200–1,000 ms | Payload typically < 1 MB |
| Server-side persist | 500–2,000 ms | Decompress, hash, batch INSERT, manifest update |
| **Total (delta)** | **~2–4 s** | |

#### Full Publish (all 2,509 files, `--force`)

| Step | Duration | Notes |
|------|----------|-------|
| Gzip + base64 encoding | 2–3 s | All 2,509 files |
| Payload size | ~25 MB | Compressed + base64 overhead |
| Network upload | 5–15 s | Depends on bandwidth to BTP region |
| Server-side persist | 10–30 s | 50 files/batch × ~50 batches, plus SHA-256 per file |
| **Total (full)** | **~20–50 s** | |

Server-side `publishDurationMs` (recorded in `ContentManifest`) excludes network transfer — measures only DB writes and hash computation.

### Phase 5: Content Serving

| Scenario | Response Time | Notes |
|----------|---------------|-------|
| LRU cache hit + ETag match | < 1 ms | Returns 304 immediately |
| LRU cache hit (no ETag) | 1–2 ms | Returns decompressed buffer |
| Cache miss (HANA query) | 20–80 ms | Raw SQL BLOB fetch + gunzip |
| Cold start (first request) | 50–150 ms | No cache populated yet |

#### Cache Warm-Up Behavior

After a CAP srv restart, the LRU cache is empty. First ~50 unique tutorial requests populate the cache. At steady state with the 50 MB limit:

| Metric | Value |
|--------|-------|
| Cache capacity | ~2,000 tutorials (at 24.7 KB avg) |
| Coverage | ~80% of corpus fits in cache |
| Eviction | LRU — rarely-accessed tutorials evicted first |
| Hit rate (steady state) | 90–95% (typical usage patterns favor popular tutorials) |

### Garbage Collection

| Operation | Duration | Frequency |
|-----------|----------|-----------|
| Content version pruning | 1–5 s | Daily 03:00 |
| PipelineLog cleanup | < 1 s | Daily 03:00 |
| StepFailures cleanup | < 1 s | Daily 03:00 |
| Unused tags cleanup | < 1 s | Daily 03:00 |

### End-to-End Pipeline (CI)

| Stage | Cached | Cold |
|-------|--------|------|
| `npm install` | 10–20 s | 30–60 s |
| `npm run fetch-tutorials` | **3 s** | **90–130 s** |
| `npm run build:all` | 15–25 s | 15–25 s |
| `npm run publish-content` | **2–4 s** | (first deploy: 20–50 s) |
| `npm run test:smoke` | 5–10 s | 5–10 s |
| **Total CI (cached)** | **~40–60 s** | |
| **Total CI (cold)** | | **~3–5 min** |

### Bottlenecks & Scaling Notes

| Concern | Current State | Mitigation |
|---------|---------------|------------|
| GitHub API rate limit | 1,378 fetches fit in 5,000/hr budget | SHA-based cache prevents re-fetch |
| Payload size (full publish) | ~25 MB JSON | Delta detection reduces to < 1 MB typical |
| HANA BLOB insert | 50 files/batch to avoid tx size limits | Parallel batches not used (sequential) |
| LRU cache cold start | ~50 requests to warm popular content | Pre-warm could be added but not needed |
| Hugo build time | Linear with page count | Already fast (< 10 s for 2,500 pages) |

---

### Request Routing (Production)

```text
Browser → AppRouter (xs-app.json)
  /tutorials/(.*)  →  rewrite to /content/tutorials/$1  →  CAP srv
                                                              │
                                                              ▼
                                                    content-store.js
                                                              │
                                                    ┌─────────┴─────────┐
                                                    │   LRU Cache Hit?   │
                                                    └─────────┬─────────┘
                                                         yes / no
                                                        /       \
                                                   200          HANA query
                                                              (raw SQL)
                                                                │
                                                            decompress
                                                                │
                                                            200 + cache
```

Tutorial HTML is served exclusively from HANA BLOBs. There is no static file fallback — if no content has been published, `/tutorials/*` returns 404.

---

### Resilience: AppRouter Restage / Filesystem Loss

Cloud Foundry containers are ephemeral — a restage, restart, or crash recovery destroys the local filesystem. This section documents the impact on content serving.

### What the AppRouter filesystem contains

The AppRouter's `approuter/static/` directory holds:
- Hugo-built static assets (CSS, JS, images, landing pages)
- **NOT tutorials** — explicitly removed during build (`rm -rf approuter/static/tutorials`)

### What happens on restage

```text
┌─ AppRouter restaged ────────────────────────────────────────────────────┐
│                                                                          │
│  Lost:                                                                   │
│    • Static assets (CSS, JS, images)                                    │
│    • Landing pages, mission pages, group pages                          │
│                                                                          │
│  NOT lost (never on filesystem):                                         │
│    • Tutorial HTML content (lives in HANA)                              │
│    • Content manifests and version history (HANA)                       │
│    • Navigation metadata (HANA)                                          │
│                                                                          │
│  Temporarily lost (rebuilt on first request):                            │
│    • CAP srv in-memory LRU cache (50MB) — cold start, repopulates      │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### Impact by component

| Component | Storage | Restage Impact | Recovery |
|-----------|---------|----------------|----------|
| Tutorial HTML | HANA BLOBs | **None** — never on AppRouter filesystem | Immediate |
| Content versions | HANA (ContentManifest) | **None** | Immediate |
| LRU cache (CAP srv) | In-memory (srv process) | Lost if srv also restaged | Auto-rebuilds on requests |
| Static assets (CSS/JS) | AppRouter filesystem | **Lost** — must redeploy | MTA deploy restores from build artifact |
| Hugo landing pages | AppRouter filesystem | **Lost** — must redeploy | MTA deploy restores from build artifact |

### Why tutorials survive

The architectural decision to store tutorials in HANA rather than as static files was made specifically for this reason:

1. **Decoupled lifecycle** — Content publishes independently of app deploys. A new tutorial can go live without redeploying the AppRouter.
2. **Restage-proof** — CF container recreation doesn't affect content availability. The AppRouter is a stateless proxy for `/tutorials/*`.
3. **Rollback without redeploy** — `POST /content/rollback` reverts content instantly without touching CF at all.

### The request path after restage

```text
Browser: GET /tutorials/abap-dev-create-table

AppRouter (freshly restaged, empty filesystem):
  1. xs-app.json route: /tutorials/(.*) → destination "srv-api", path /content/tutorials/$1
  2. AppRouter does NOT look for /tutorials/ on its own filesystem
  3. Proxies to CAP srv

CAP srv:
  4. content-store.js resolves active ContentManifest version
  5. LRU cache miss (cold start) → query HANA
  6. Decompress BLOB → return HTML
  7. Populate LRU cache for subsequent requests

Result: 200 OK — user sees tutorial content as normal
```

### Recovery scenarios

| Scenario | Tutorial Content | Static Assets | Action Required |
|----------|-----------------|---------------|-----------------|
| AppRouter restage only | Unaffected | Lost | Redeploy MTA (or just approuter module) |
| CAP srv restage only | Unaffected (HANA) | Unaffected | None — LRU cache rebuilds automatically |
| Both restaged | Unaffected (HANA) | Lost | Redeploy MTA |
| HANA Cloud restart | Temporarily unavailable | Unaffected | Wait for HANA recovery; content intact |
| Full MTA redeploy | Unaffected (HANA) | Restored from build | None |

### Edge case: First deploy (no content in HANA)

If the AppRouter is deployed before any content has been published to HANA, `/tutorials/*` returns 404. This is the expected "empty state." Run `npm run publish-content` against the deployed CAP srv to populate content.

## Content Pages from HANA (Phase 1–2, issue #1659)

Selected Hugo-generated pages are stored in and served from the same `ContentFiles`/`ContentManifest` tables as tutorials, eliminating the approuter static-filesystem dependency for high-traffic landing pages.

**Phase 2 route flips (merged):** The following routes now use AppRouter rewrites to `srv-api` `/content/pages/*`:
- `/browse/`, `/topics/` (root only), `/tutorial-navigator/`, `/developer-advocates/`, `/devtoberfest/` (root only)
- The 7 verb hubs: `/ai/`, `/build/`, `/connect/`, `/integrate/`, `/learn/`, `/model/`, `/operate/`
- Sitemaps: `/sitemap.xml`, `/index.xml`, `/llms-full.txt`

**Homepage `/` flip deferred:** The homepage (root, highest-traffic) will be flipped in a separate follow-up PR **after DEV cache/fail-open verification**. Flipped last, with the most-watched smoke gates and asset-coupling guards.

**Long-tail pages remain static:** Legal pages (`/privacy/`, `/cookies/`, `/ai-notice/`), island shells (`/me/`, `/explore/`, `/app-space/`, `/event-display/`), `/api-docs/`, topic articles (`/topics/<x>/`), puzzles/petoberfest, and error pages intentionally stay on the catch-all static route and `errorPage` mechanism. Phase 3 (future) will retire the runtime `/admin/rebuild` push but keeps the catch-all + errorPage for these low-churn pages.

### Key namespace

Pages use a `page-<name>` key (e.g. `page-index`, `page-browse`, `page-sitemap.xml`) in `ContentFiles`. This prefix coexists safely with tutorial bare slugs and `concept-<slug>` keys. The fixed allow-list in `srv/lib/page-key-map.js` is the single source of truth — it defines the bijection between incoming route paths and storage keys. The allow-list IS the validator: an incoming path that does not match a table entry is rejected without a DB lookup.

| Route | Key | MIME | Phase |
| --- | --- | --- | --- |
| `/` | `page-index` | `text/html` | Phase 2 (follow-up) |
| `/browse/` | `page-browse` | `text/html` | Phase 2 |
| `/topics/` | `page-topics` | `text/html` | Phase 2 |
| `/tutorial-navigator/` | `page-tutorial-navigator` | `text/html` | Phase 2 |
| `/developer-advocates/` | `page-developer-advocates` | `text/html` | Phase 2 |
| `/devtoberfest/` | `page-devtoberfest` | `text/html` | Phase 2 |
| `/ai/`, `/build/`, `/connect/`, `/integrate/`, `/learn/`, `/model/`, `/operate/` | `page-<verb>` | `text/html` | Phase 2 |
| `/sitemap.xml` | `page-sitemap.xml` | `application/xml` | Phase 2 |
| `/index.xml` | `page-index.xml` | `application/xml` | Phase 2 |
| `/llms-full.txt` | `page-llms-full.txt` | `text/plain` | Phase 2 |

To add a new in-scope page, add one row to `IN_SCOPE_PAGES` in `srv/lib/page-key-map.js`. The snapshot is picked up on the next `build:all` automatically.

### Serve handler (`GET /content/pages/*`)

`pageServeHandler` (exported from `srv/lib/content-store.js`) is registered:
- **`srv/server.js`** — public, no auth required (mirrors `serveHandler` for tutorials).
- **`srv-qa/server.js`** — requires the `Tutorial.Author` XSUAA scope (mirrors the QA tutorial handler).

### Fail-open ladder

For in-scope keys, the handler tries three layers before giving up:

1. **LRU cache hit** — the shared 50 MB in-memory cache (same as tutorials). Serves immediately with ETag support.
2. **HANA `ContentFiles` lookup** — active-version BLOB, decompressed and sent. Cache-populated on the way out.
3. **Baked deploy snapshot** — `srv/page-fallback/<key>.<ext>`, written at build time by `scripts/build-page-fallback.cjs` (an explicit `build:all` step, after `build:hugo`). Serves on a HANA miss (cold cache or unpublished page), with `X-Content-Source: fallback` and a short 60-second cache TTL. This bridges the window before the first content-rebuild publish lands in HANA, enabling flipped routes to never 404.
4. **503** — if no layer has a response. A naked 500 is never returned for in-scope pages.

Out-of-scope paths get a short-TTL 404 immediately (never touch the DB or fallback).

### Publish pipeline

Pages ride the same delta publish pipeline as tutorials. `discoverPageFiles(hugoDir)` in `srv/lib/page-key-map.js` maps each in-scope file found under `hugo/public/` to its page key. In `scripts/publish-content.ts`, the returned map is merged into the tutorial map before hashing, so the whole begin/append/commit and carry-forward path handles pages transparently. Pages are skipped on single-slug hotfixes (`--slug`), matching the behaviour of concept pages.

### Edge-Cache-Tag scheme

Every served page response carries three tags: `content` (full-corpus purge), `page` (all-pages purge), and `page-<name>` (single-page purge). This mirrors the `group`/`mission`/`concept` per-kind tags used for tutorial catalog and concept pages.

### Phase 3 forward pointers

- **Phase 3** — retire `/admin/rebuild` + `deploy-self-heal` + the `rebuild-content.yml` tarball/asset-build removal steps; purge-by-tag on publish (gates on Akamai credentials). Long-tail pages remain on catch-all static + errorPage. See `docs/superpowers/specs/2026-08-11-workstream-b-pages-from-hana-design.md`.

---

## Branching paths (issue #172)

Mission curators can declare **alt-groups** on `CompletionPathItems` / `GroupPathItems`. At build time, `scripts/parsers/cap.ts` and `srv/lib/build-catalog.js` emit an optional `altGroups` array on mission frontmatter alongside `groups`. At runtime, the auth-aware endpoint `GET /build/mission/:slug`:

1. groups items by `(altGroupKey, itemOrder)` within each path
2. for each alt-group, calls `srv/lib/branch/engine.js#pickBranch` with the user's frozen `userState`
3. caches the response per `(slug, userId, fingerprint)` for 5 min (honours `?nocache=1`)
4. writes one `BranchDecisions` row per recommendation (telemetry; surface=`missionAltGroup`, source=`pageLoad`)

The whole runtime is gated by `ChatSettings.branchingEnabled` — when false, the endpoint returns the catalog without the `recommendation` field. PR 1 (`srv/lib/branch/{condition,engine,ranker,user-state}.js`, `BranchDecisions`, `branchingEnabled`) provides the engine; PR 2 wires the endpoint, the AdminService validator, and the side-nav rendering. PR 3 ships the hydration island + tutorial-level branches.

See the design doc at `docs/superpowers/specs/2026-06-09-172-branching-paths-design.md` §5.2.1, §5.6.

### Step-level branches and skip-runs (PR 3)

Authors mark alternative step-runs with `[BRANCH_BEGIN ...]…[BRANCH_END]` and skippable steps with `skipIf:` step frontmatter. Build pipeline:

1. `scripts/parsers/branches.ts` runs BEFORE `scripts/parsers/v2.ts` (`compose.ts` orchestrates). It rewrites the markdown to a linear stream and stashes branchGroups on parent step entries.
2. `scripts/publish-content.ts#extractAllBranchSpecs` walks parsed YAML frontmatter and POSTs `branchSpecs` alongside `bodyTexts` to `/content/publish`.
3. CAP persists into `BranchSpecs` (sidecar; one row per slug; mirrors `TutorialBodyText`).
4. At runtime, `GET /api/branches/decide?slug=X` reads `BranchSpecs`, builds `userState`, calls `pickBranch` per branchPoint and `evaluateSkip` per skipPoint, returns recommendations + skip decisions. Cached per `(slug, userId, fingerprint)` for 5 min; honours `?nocache=1`.
5. The `tutorial-branches` Vue island mounts on `tutorial-branch-mount` / `tutorial-skip-mount` markers + the mission-side-nav `data-altgroup-needs-hydration="true"` wrapper, and hydrates with the API response.

Gated by `ChatSettings.branchingEnabled`. When false: the endpoint returns 404 and the island degrades to "render all branches statically, no recommendation."
