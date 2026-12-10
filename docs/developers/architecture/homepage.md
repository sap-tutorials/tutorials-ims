---
title: Developer Portal Homepage Architecture
description: Architecture of the new developer-portal homepage — data model, services, data flows, URL contract, and failure modes.
---

# Developer Portal Homepage Architecture

The homepage redesign (issue #639) replaces `developers.sap.com/` with a new top-level developer gateway. This document covers the platform engineering view: data model, services, build-time data feeds, runtime endpoints, and operational handles.

**Spec:** [docs/superpowers/specs/2026-06-27-639-developer-homepage-design.md](../../superpowers/specs/2026-06-27-639-developer-homepage-design.md)
**Plan:** [docs/superpowers/plans/2026-06-27-639-developer-homepage.md](../../superpowers/plans/2026-06-27-639-developer-homepage.md)

---

## Components

| Layer | Component | Source |
|-------|-----------|--------|
| **Data model** | `HomepageShelves` entity + admin Fiori app | `db/homepage.cds`, `app/admin-annotations.cds` |
| **Data model** | `LegacyRedirects` entity + admin Fiori app | `db/homepage.cds`, `app/admin-annotations.cds` |
| **Data model** | `HomepageConfig` singleton + admin Fiori app | `db/homepage.cds`, `app/admin-annotations.cds` |
| **Service** | `HomepageService` (`@path: /api/homepage`) | `srv/homepage-service.cds`, `srv/homepage-service.js` |
| **Build feed** | `HomepageShelvesEndpoint` (`GET /build/homepage-shelves`) | `srv/developer-service.js` |
| **Fetcher** | YouTube fetcher (`srv/lib/youtube-fetcher.js`) | Calls YouTube Data API v3 |
| **Fetcher** | RSS fetcher (`srv/lib/homepage-rss-fetcher.js`) | SAP Community blogs + SAP News RSS |
| **Merger** | Events merger (`srv/lib/homepage-events-merger.js`) | Merges DB events + events calendar |
| **Resolver** | Legacy-redirects resolver (`srv/lib/legacy-redirects-resolver.js`) | Loads `LegacyRedirects` from DB, refreshes hourly |
| **Approuter** | Loader + hit counter (`approuter/lib/`) | Loads `redirectsActive` at startup, records `POST /api/homepage/recordRedirectHits` |
| **Cron** | Link-health job (`srv/jobs/homepage-link-health.js`) | Nightly 04:00; updates `HomepageShelves.linkStatus` |
| **Cron** | Reshuffle video rotation (`srv/jobs/reshuffle-video-rotation.js`) | Every 4h @ :19; ranks `ext.Videos` by view velocity into `HomepageVideoRotation` |

---

## Page Anatomy

Seven rows top-to-bottom on the homepage. Each verb also has a dedicated sub-page at `/<verb>/`:

```
┌──────────────────────────────────────────────────────────────────────┐
│ Row 1 · Hero                                                         │
│   One short sentence. No CTAs, no search bar, no campaign slogan.   │
├──────────────────────────────────────────────────────────────────────┤
│ Row 2 · Verb spine                                                   │
│   Six tiles: Learn · Build · Integrate · Operate · AI · Connect.    │
│   Each tile previews the Start Here shelf + links to /<verb>/.       │
├──────────────────────────────────────────────────────────────────────┤
│ Row 3 · Events band                                                  │
│   6 upcoming events, auto-pulled from CommunityEvents, region-      │
│   filtered per user preference. Runtime: /homepage/events (60s      │
│   per-key cache; flag: HomepageConfig.eventsBandAutoPullEnabled).   │
├──────────────────────────────────────────────────────────────────────┤
│ Row 4 · SAPDevs video band                                           │
│   LEFT — Weekly Developer News. RIGHT — up to 6 tiles: 3 newest      │
│   (anchors) + 3 popular (rotation, every 4h). #1031                  │
│   Runtime: /api/homepage/videos (15-min cache; YouTube Data API v3). │
├──────────────────────────────────────────────────────────────────────┤
│ Row 5 · Featured missions carousel (topic-based, 8 slides × 4 missions)    │
│   KG-driven topic slides with editorial override. SSR baseline:     │
│   hugo/data/featured_topics.json. Runtime: /homepage/featuredTopics.│
├──────────────────────────────────────────────────────────────────────┤
│ Row 6 · Community lane                                               │
│   Columns: Developer Advocates · Community blogs · SAP News.         │
│   Runtime: /api/advocates + /api/homepage/communityBlogs +          │
│            /api/homepage/news (30-min cache for feeds).              │
├──────────────────────────────────────────────────────────────────────┤
│ Row 7 · Comprehensive directory footer                               │
│   6 columns (one per verb). All 50+ destinations grouped by verb.   │
│   Build-time: hugo/data/homepage_shelves.json.                       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Verb Sub-Page Contract

Each verb sub-page at `/<verb>/` renders all `HomepageShelves` entries for that verb, organized into four named shelves:

| Shelf key | Purpose |
|-----------|---------|
| `START_HERE` | 1-3 marquee entry points; admin-curated |
| `REFERENCE` | Canonical docs and APIs; admin-curated |
| `TOOLS` | IDEs, SDKs, GitHub org links; admin-curated |
| `KEEP_CURRENT` | Videos, community, news for this verb; mixed curated + live |

Three verb sub-pages carry an extra section beyond the four shelves:

| Sub-page | Extra section |
|----------|---------------|
| `/learn/` | Curated learning paths (missions / learning journeys) |
| `/operate/` | BTP service catalog teaser (Discovery Center feed) |
| `/connect/` | Events calendar (full upcoming event list) |

---

## Data Flow

| Row | Data source | Freshness mechanism |
|-----|-------------|---------------------|
| Row 1 hero | Static (Hugo front matter) | Rebuild only |
| Row 2 verb spine | `hugo/data/homepage_shelves.json` (baked from `GET /build/homepage-shelves`) | Rebuild on admin `HomepageShelves` save (debounced 60s dispatch) |
| Row 3 events | `GET /homepage/events?region=<X>&includeVirtual=<b>` — 60s per-key cache; sourced from `CommunityEvents` when `HomepageConfig.eventsBandAutoPullEnabled=true` else legacy `Events` entity | 60s per-key server-side cache |
| Row 4 videos | `GET /api/homepage/videos` | 15-min server-side cache; depends on `YOUTUBE_API_KEY` |
| Row 5 featured carousel | `hugo/data/featured_topics.json` (baked by `scripts/fetch-featured-topics.ts`) + runtime `/homepage/featuredTopics` | Nightly job at 04:13 UTC (`kg-featured-topics-job`) + editorial-save debounced rebuild (60s) |
| Row 6 community | `/api/advocates` + `GET /api/homepage/communityBlogs` + `GET /api/homepage/news` | Advocates: 60s + SWR; RSS feeds: 30-min cache |
| Row 7 directory footer | `hugo/data/homepage_shelves.json` | Same as Row 2 |

`homepage_shelves.json` is generated during `build:all` by fetching `GET /build/homepage-shelves` from the CAP backend (same pattern as `/build/catalog` for missions). This bakes shelf content into the Hugo build so the directory footer and verb-spine previews work without a runtime API call.

---

## URL Contract

### New URLs (spec §9.1)

| URL | Serves |
|-----|--------|
| `/` | New developer-portal homepage |
| `/learn/` | Learn verb sub-page |
| `/build/` | Build verb sub-page |
| `/integrate/` | Integrate verb sub-page |
| `/operate/` | Operate verb sub-page |
| `/ai/` | Extend-with-AI verb sub-page |
| `/connect/` | Connect verb sub-page |
| `/tutorial-navigator/` | Relocated tutorial navigator (was `/`) |

### Legacy Redirects (spec §9.3)

Managed via the `LegacyRedirects` CDS entity. The approuter middleware (`approuter/server.js`) loads the redirect map at startup from `GET /api/homepage/redirectsActive` and refreshes hourly. Redirect hits are written back via `POST /api/homepage/recordRedirectHits` (idempotent batch, approuter-internal).

| Legacy URL | Target | Type |
|-----------|--------|------|
| `/tutorial-navigator.html` | `/tutorial-navigator/` | 301 named |
| `/index.html` | `/` | 301 named |
| `/topics/<tag>.html` | `/tags/<tag>/` | 301 pattern |
| `/mission.html?id=<id>` | `/missions/<slug>/` | 301 pattern |
| `/group.html?id=<id>` | `/groups/<slug>/` | 301 pattern |
| `/<any>.html` | `/<any>/` (if exists) | 301 catch-all |

---

## Admin Operations

**Add shelf entry:** Open `/admin-ui/#homepage`, Shelves tab, press Create. Set `verb`, `shelf`, `title`, `url`, and optionally `description`, `badge`, `sortOrder`. Save triggers a rebuild dispatch (60s debounce) so the change appears in `hugo/data/homepage_shelves.json` within ~2 minutes.

**Add legacy redirect:** Open `/admin-ui/#homepage`, Redirects tab, press Create. Set `fromPath`, `toPath`, `statusCode` (301 default), and optionally `isPattern`. The approuter middleware picks up changes on its next hourly refresh — no redeploy needed.

**Update YouTube playlist ID:** Open `/admin-ui/#homepage`, Config tab, edit `developerNewsPlaylistId` (the YouTube playlist ID for the featured Developer News series). The 15-minute video cache expires automatically; no restart needed.

**Nightly link-health:** The `homepage-link-health` cron job (04:00 daily) sends HEAD requests to every active `HomepageShelves.url` and writes `linkStatus` (`OK` | `SLOW` | `BROKEN`) + `lastChecked` back to the entity. Broken links surface as a red dot on the Shelves tab in the admin UI. Threshold for SLOW is 1500ms (default); timeout is 5000ms per URL; concurrency is 4 with 200ms between requests.

## HomepageShelves seeding (baseline is boot-seeded, not CSV)

`HomepageShelves` is **admin-managed on HANA** — its production HDI artifacts are structure-only (`.hdbtable` + unique index + change-tracking triggers), with **no `.hdbtabledata`**, so a deploy can never full-replace the table.

The canonical baseline (SAP-owned entries + curated third-party links such as Prior Labs / Dremio / Reltio / n8n) lives inline in **`srv/lib/homepage/homepage-shelves-defaults.js`** and is seeded idempotently at boot by **`srv/lib/homepage/seed-homepage-shelves.js`** (called from `cds.on('served')` in `srv/server.js`). The seed is **insert-if-missing on `(verb,url)`**: it adds only rows that aren't already present, so admin edits are never overwritten, deleted baseline rows self-heal on the next restart, and it runs safely (non-fatal) in every profile — `cds watch`, unit tests, hybrid, and production.

This replaced two fragile predecessors (both retired):

- the `test/data/com.sap.developers.ims-HomepageShelves.csv` seed CSV, which — while it lived in `db/data` — compiled to an `.hdbtabledata` with `include_filter: []` and **full-replaced the table on every deploy whose CSV hash changed**, wiping curated/third-party rows and admin edits (the root cause of the recurring "shelf links disappeared" incidents); and
- the manual `npm run seed:thirdparty` promotion step (DEV/PROD-ambiguous — it followed the CDS binding, so it could silently target the wrong environment).

To add or curate a baseline link: use `/admin-ui/#homepage` at runtime (see **Add shelf entry** above), or for AI/batch changes use the `AdminService` batch curation tools (`/mcp-admin`, `/mcp-pat/admin`, or `npm run admin:curate`).

### Cold-bootstrap seed files vs. ongoing `AdminService` mass-curation (#3393)

`srv/lib/homepage/homepage-shelves-defaults.js`, `scripts/seed-for-you-candidates.cjs`, and `scripts/seed-sapphire-2026-concepts.js` are **cold-start bootstrap fixtures only** (populating an empty SQLite test DB or a brand-new BTP space). Because boot seeds intentionally skip existing `(verb, url)` / `targetSlug` / `slug` rows so they never overwrite `/admin-ui/` curation, editing seed files does **not** update existing rows in DEV or PROD HANA.

All ongoing AI-driven or batch curation of shelves, the "For you" candidate pool, missions, groups, and concepts MUST go through the `AdminService` batch curation actions (`srv/admin-service-mcp.cds` + `srv/lib/admin-curation-tools.js`):

- `curate_homepage_shelves(ops, dryRun, allowOverwriteReviewed)`
- `curate_for_you_candidates(ops, dryRun)`
- `curate_missions_and_groups(ops, dryRun)`
- `curate_concepts(ops, dryRun, allowOverwriteReviewed)`
- Read-only inspection: `list_homepage_shelves`, `list_for_you_candidates`, `get_mission_or_group_detail`

All four curation actions default to `dryRun: true` (returning structured `before` → `after` diffs and `humanEditedWarning` flags), enforce draft locks (`409 Conflict` when an active `/admin-ui/` draft exists) and persona-cohort minimums (`min: 3` on `HomepageForYouCandidates`), record `BtpAuditLog` attribution (`mcp:<user>` or `cli:<user>`), and trigger a 60s-debounced `scheduleRebuild(..., { mode: 'catalog-only' })` on commit.

Invoke remotely over MCP (`/mcp-admin` or `/mcp-pat/admin`) or locally via CLI:

```bash
# 1. Preview field-level diff (dryRun: true by default)
npm run admin:curate -- --env prod --file changes.json

# 2. Commit after reviewing diff
npm run admin:curate -- --env prod --file changes.json --commit
```

---


## Explainer popovers

Issue #759 adds progressive-disclosure explainers to the homepage verb spine, the directory footer, and the verb sub-page link cards. The data model (`VerbDefinitions`, `ShelfDefinitions`, plus three new fields on `HomepageShelves`), build feeds, AI-generation actions, Vue islands, and admin workflow are documented separately to keep this file focused.

See **[Homepage explainer popovers](homepage-explainers.md)** for:

- Data model (3 entities + the `AuthoringStatus` lifecycle)
- New build feeds (`/build/verb-definitions`, `/build/shelf-definitions`)
- AI-generation actions on `AdminService` and the `AICORE_EXPLAINER_GENERATOR_DISABLED` kill switch
- Vue islands (`verb-flip-tile`, `link-explainer-popover`) and their Hugo attach points
- Admin UI surfaces under `/admin-ui/#verb-definitions`, `/admin-ui/#shelf-definitions`, and the Explainer facet on the Homepage Shelves Object Page
- Authoring workflow for new BTP environments

---

## Featured missions carousel (#1032)

Row 5 of the homepage was previously a static tutorials-catalog teaser. Issue #1032 replaces it with a KG-driven topic carousel: up to 8 slides, each showing up to 4 mission cards for a concept ranked by the nightly PageRank job.

**Data flow:** The nightly `kg-featured-topics-job` (04:13 UTC) calls `recomputeSnapshot`, which joins `ConceptRank` × `HomepageFeaturedTopics` editorial rows × `KgCommunity` diversity filter, then materialises the result into `FeaturedTopicsSnapshot`. `scripts/fetch-featured-topics.ts` reads the snapshot via `GET /build/featured-topics` and writes `hugo/data/featured_topics.json` for SSR. At runtime, the Vue island (`hugo-apps/src/featured-topics-carousel/`) re-hydrates via `GET /homepage/featuredTopics()` with weak ETag / 304 caching.

**Admin surface:** `/admin-ui/#featured-topics` — `FeaturedTopics` CRUD + manual `recomputeFeaturedTopics` action (SuperAdmin-gated).

**Kill switch:** revert the Row 5 Hugo partial include (`hugo/layouts/partials/homepage/featured-topics-carousel.html`) to restore the previous teaser — no DB migration needed.

**Freshness floor (#1783):** `loadInputs` (in `srv/lib/featured-topics-snapshot.js`) drops genuinely ancient tutorials from the eligibility set before selection, so they can't be PageRank-ranked onto the carousel. The age signal is `TutorialMeta.reviewedDate` (git last-commit date, monotonic-guarded) — **not** `Tutorials.modifiedAt`, which churns catalog-wide on every `--force` rebuild. NULL `reviewedDate` (or a missing meta row) **keeps** the tutorial (fail-open); missions carry no `reviewedDate` and are always kept. The cutoff is admin-configurable via the `ImsConfig` key **`featured.freshness.maxAgeDays`** (String value = number of days). Missing/blank/non-numeric → generous default **730** (~24 months, chosen so the 344-day-old #1771 tutorial would NOT be dropped); explicit **`0`** (or negative) **disables** the floor. Any read/query fault fails open (no filtering). Tune without a redeploy via `/admin-ui/#config` (edit the `ImsConfig` row); takes effect on the next nightly recompute or a manual `recomputeFeaturedTopics`.

**Spec:** `docs/superpowers/specs/2026-07-06-1032-featured-missions-carousel-design.md`
**Plan:** `docs/superpowers/plans/2026-07-06-1032-featured-missions-carousel.md`

---

## SAP News (developer-relevance filter — #1034)

The homepage `/homepage/news` handler serves items from the `NewsItems`
HANA table when the two-layer kill switch is on. `srv/jobs/fetch-news-job.js`
runs hourly (:37) against `news.sap.com/feed/`; each item is classified by
`srv/lib/relevance-classifier.js` (embedding-first via `RelevanceSeedExemplars`,
LLM fallback for the mid-band, keyword rules on any error).

Admins triage at `/admin-ui/#content-moderation` — approve, reject, clear
override, or reclassify a single item. Admin verdicts win over AI at read
time. Homepage items are capped at 2, aged out after 14 days, English-only.

Kill switches (either off → legacy RSS pass-through):
- Env `HOMEPAGE_NEWS_RELEVANCE_ENABLED` (default: unset; only the literal string `false` disables — any other value, or absence, treats as enabled).
- `HomepageConfig.newsRelevanceEnabled` (default `false`).

Community Blog Posts (#1033) mirrors this pattern using the same
`ContentModerationService` + `RelevanceSeedExemplars` shared seed set.

---

## Personalization for signed-in users

Issue #763 adds per-user reordering + filtering + a "For you" row.
See **[homepage-personalization.md](homepage-personalization.md)** for:

- Endpoint contract + ETag/304 + `X-Personalization: 1` marker
- Persona-tag admin workflow
- BroadcastChannel live re-render + `?default=1` bypass
- Kill switch (`HomepageConfig.personalizationEnabled`)

---

## Failure Modes

| Failure | Behaviour |
|---------|-----------|
| YouTube API 403 or timeout | Video band renders a static link card to `@sapdevs` YouTube channel. No crash. |
| Community blogs / SAP News RSS 4xx or network error | Empty column with a direct link to `community.sap.com` / `news.sap.com`. No crash. |
| Events DB unavailable | Events band renders empty. No crash. |
| `HomepageShelves` link-health `BROKEN` | Red indicator on admin Shelves tab only. No user-facing impact (links still render; admins decide whether to disable). |
| Approuter → srv unavailable at startup | Legacy-redirects resolver skips load and logs a warning; middleware retries on the next request. No boot crash. |
| `HomepageConfig` missing | Admin auto-init handler creates the singleton on first READ with safe defaults (`videoBandEnabled: true`, `eventsBandEnabled: true`, `communityLaneEnabled: true`). Consistent with the pattern used by `ChatSettings`, `DisplaySettings`, etc. |
| `YOUTUBE_API_KEY` not set | `youtube-fetcher.js` returns an empty array; video band degrades gracefully to the static link card. |
| Reshuffle cron throws | `HomepageVideoRotation` untouched (single-tx ROLLBACK). Stale rotation continues to serve. |
| `HomepageVideoRotation` empty (fresh deploy) | Response returns anchors only; client renders 3 tiles until first cron pass. |
| Statistics fetch fails in `fetch-videos-job` | Snippet upsert already succeeded; view/like counts stay stale. Rotation deprioritises null-viewCount rows to bottom. |

---

## Site Integration

The new pages live inside the same Hugo site shell as the rest of `developers.sap.com`. Header (`<ui5-shellbar>`), footer, Joule panel, alerts popover, command palette, cookies banner, and theme switcher all render unchanged via `hugo/layouts/_default/baseof.html`.

**Page-kind dispatch** drives per-page Joule starters + behaviour. `baseof.html` writes `data-page-kind="..."` on `<html>`:

| Page                          | `data-page-kind`        |
|-------------------------------|-------------------------|
| `/`                           | `homepage`              |
| `/learn/`                     | `verb-learn`            |
| `/build/`                     | `verb-build`            |
| `/integrate/`                 | `verb-integrate`        |
| `/operate/`                   | `verb-operate`          |
| `/ai/`                        | `verb-ai`               |
| `/connect/`                   | `verb-connect`          |
| `/tutorial-navigator/`        | `tutorial-navigator`    |
| `/tutorials/<slug>/`          | `tutorial` (unchanged)  |

**Joule starters per page-kind** live in `hugo/layouts/partials/joule-starters.html`. The new homepage's set is *concierge-shaped* — "where can I find …?" prompts that nudge users toward the right destination in the SAP developer landscape. Per-verb sets nudge deeper into each lane.

**Navigate popover** (`hugo/layouts/partials/header.html`) was reorganised on the cutover to surface the new lanes: Home → 6 verb pages → Tutorial navigator → existing sub-pages (App Space, Event Display, Devtoberfest, Developer Advocates) → conditional Me / Admin UI.

### Deferred enhancement — Joule chat handler routes to catalog

The current implementation provides **discovery-shaped starter prompts** but the underlying Joule chat handler (`srv/chat-service.js` + `srv/lib/chat-orchestrator.js`) is the same tutorial-RAG handler used elsewhere on the site. It can answer "where can I find SAP BTP AI best practices?" reasonably because BTP-AI Best Practices is in the tutorial corpus, but it has no first-class knowledge of the `HomepageShelves` catalog.

A future enhancement would teach the chat orchestrator to call `/api/homepage/shelves?verb=<v>` and `/api/homepage/redirectsActive`, treating the catalog rows as first-class retrieval sources alongside tutorial content. On a `homepage` or `verb-<key>` page-kind, the handler would prioritise catalog-shelf citations over tutorial-step citations and link out to the appropriate destination URL.

That work is out of scope for issue #639 and lives as a future follow-up. The infrastructure (catalog data + endpoint + admin-curated content) is already in place.

---

## CodeJams auto-pull (#1030)

Issue #1030 rewrites Row 3 (events band) to pull from `CommunityEvents` automatically and adds per-user region preference.

**Spec:** [docs/superpowers/specs/2026-07-07-1030-homepage-codejams-autopull-design.md](../../superpowers/specs/2026-07-07-1030-homepage-codejams-autopull-design.md)
**Plan:** [docs/superpowers/plans/2026-07-07-1030-homepage-codejams-autopull.md](../../superpowers/plans/2026-07-07-1030-homepage-codejams-autopull.md)

---

## Video band rotation (#1031)

Row 4's right stack expands from 3 to 6 tiles (configurable via `HomepageConfig.videoBandAnchorCount` + `videoBandRotationCount`). Anchors always show the most recently published videos; the rotation slot set is materialised into `HomepageVideoRotation` every 4h by `srv/jobs/reshuffle-video-rotation.js`, ranked by view velocity (views per day since publishedAt) over the trailing `videoBandRotationWindowDays` (default 90).

**Admin surfaces:**
- `/admin-ui/#videos` — toggle `excludeFromHomepage` per video; manual `recomputeHomepageVideoRotation` action (SuperAdmin-gated).
- `/admin-ui/#video-rotation` — read-only view of the current rotation.
- `/admin-ui/#homepageConfig` — tuning knobs.

**Kill switches:**
1. `videoBandRotationCount = 0` → anchor-only (existing 3-tile behaviour). Zero deploy.
2. `videoBandEnabled = false` → whole band disabled (unchanged from before).
