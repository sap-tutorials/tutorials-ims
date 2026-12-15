# Knowledge Graph Architecture

The knowledge graph (KG) is a graph of SAP developer learning objects — tutorials,
concepts, products, tags, missions, and groups — enriched with external resources
from curated corpora. Concept pages at `/concepts/<slug>/` surface related resources
from all corpora, ordered by phase-assigned priority.

## Graph structure

Nodes include: `tutorial`, `concept`, `mission`, `group`, `product`, `category`,
`tag`, and external-resource types (see corpora below).

Predicates include: `teaches`, `requires`, `relatedTo`, `taggedWith`, `aboutProduct`,
`inCategory`, `coCompletedWith`, `partOf`, `covers`.

## External resource corpora (Phase 4 series)

Each sub-phase adds one corpus with:
- A `fetch-*` cron job that fills rows in `CommunityEvents` (or `LearningJourneys`,
  etc.) and links rows to concepts via `*ConceptLinks` join tables.
- A `type` entry in `srv/lib/kg-resource-type-config.js` with icon, labels, priority,
  and `renderMeta`.
- A union extension in `hugo-apps/src/related-graph/types.ts` (`NodeType` +
  `OtherResource.type`).
- A `<section data-kg-section="…">` block in the concept detail template
  `srv/lib/templates/concept-detail.ejs`, rendered server-side by CAP
  (`srv/lib/concept-detail-render.js`) into the `concept-<slug>` BLOB. (The
  legacy Hugo concept path — `hugo/layouts/concepts/single.html` +
  `scripts/fetch-concepts.ts` — was retired in #1327.)

### Phase 4.1 — Learning journeys (#447)

SAP Learning Journeys from learning.sap.com. Weekly cron. Priority 10.

### Phase 4.2 — Blog posts (#447 §9)

SAP Community blog posts. Daily cron. Priority 20.

### Phase 4.3 — Discovery missions (#447 §8)

SAP Discovery Center missions. Weekly cron. Priority 30.

### Phase 4.4 — Videos (#447 §9)

SAP Developers YouTube videos. Daily cron. Priority 40.

### Phase 4.5 — API docs (#746)

api.sap.com authority documentation. Monthly cron. Priority 50.

### Phase 4.6 — Code samples (#747)

SAP-samples GitHub repositories. Weekly cron. Priority 60.

### Phase 4.7 — Help docs (#748, extended by #860)

Documentation from help.sap.com, cap.cloud.sap, ui5.sap.com, and
architecture.learning.sap.com (SAP Architecture Center). Weekly cron.
Priority 70.

### Phase 4.8 — SAP community events (#765)

SAP CodeJams, Devtoberfest, TechEd, and user-group events surfaced as
`community-event` graph nodes. Predicate: `covers`. TTL: date-aware via
`endDate + 30 days` (first live consumer of the reserved grace-period
branch introduced in Phase 4.3 for trials).

**Sources:** Khoros community-groups REST API (CodeJams) and RSS
(Devtoberfest). Native `fetch` — no MCP transport. Vendored JS ports live
under `srv/lib/events/`.

**Cron:** `fetch-community-events`, twice-weekly on Mon+Thu 04:31 UTC.

**Seed CLI:** `node scripts/seed-community-events.cjs --commit`
(also available as `AdminService.seedCommunityEvents(commit=true)` in the
admin UI).

**Fields:** `eventType`, `source`, `title`, `description` (synthesized
when upstream omits), `url`, `location`, `scope` (local/regional/virtual/
global), `virtualOrInPerson`, `startDate`, `endDate`.

**Explicit non-goals:** capacity/seat modelling (not in upstream payload),
geographic personalization (deferred to a future `Users.region` field).

**Spec:** `docs/superpowers/specs/2026-07-03-765-phase4.8-community-events.md`

### Devtoberfest sessions (#2311)

Rich Devtoberfest Planner **sessions** (distinct from the coarse RSS
`devtoberfest` rows in `community-event`) surfaced as `devtoberfest-session`
graph nodes. Predicate: `presents`. TTL: 730 days (recorded sessions stay
relevant like videos).

**Source:** the cross-container facade `external.devtoberfest.*`
(`Session` + `Sessionspeaker` → `Speaker` + `Activity`), read-only over the
`devtoberfest-planner-db` container's `DTF_*_V1` views. No cross-container FK,
so speaker names and the linked Activity's `TASKSLUG`/`TASKTYPE` are
denormalized onto each row (rule D6). Requires cross-container **Leg B**
(the `ACTIVITY_SESSION_V1` synonym + `activity_session_reader` grant) deployed
before the job produces anything — the fetch fails closed otherwise.

**Bridge edge:** when a session's Activity is a TUTORIAL, the projection emits
an extra `devtoberfest-session :aboutTutorial tutorial` edge (lowercased slug)
so sessions connect into the existing tutorial subgraph rather than sitting as
isolated nodes.

**Cron:** `fetch-devtoberfest-sessions`, twice-weekly on Mon+Thu 04:43 UTC.

**Feature flag:** `KG_DEVTOBERFEST_SESSIONS_ENABLED` (ImsConfig key
`flag.kg.devtoberfestSessions`, `kind:'db'`, default OFF, admin-editable via
`/admin-ui/#featureFlags`). Double-gated with the KG master switch.

**Fields:** `title`, `description` (session abstract, NCLOB), `url`,
`sessionCode`, `youtubeUrl`, `scheduledStart`, `speakerNames`,
`activityTaskSlug`, `activityTaskType`, plus `embedding`/`embeddingVec` for the
semantic-search `external` corpus (backfilled by `freshness-corpus-embedding`).

## SAP Naming Center (#3384)

The official SAP Naming Center catalog (approved product / service / technology
/ AI-agent names) is stored in HANA and used to keep concept names, search, the
glossary, Joule, MCP, and author tooling aligned with brand-approved terminology.
Schema: `db/naming.cds`.

| Entity | Purpose |
|--------|---------|
| `NamingEntries` | One row per Naming Center request (`requestId`, `canonicalName`, `approvedAbbreviation`, `definition`, `formerlyKnownAs`, author-only guidance fields, parsed rule flags, `embedding`/`embeddingVec`). Editorial overlay columns (`isGlossaryTerm`, `isInLocalBundle`, `shortTooltip`, `publicDocsUrl`, `concept`) survive re-imports; stale embeddings are cleared when `contentHash` changes so updated rows re-embed automatically (#3446). |
| `NamingTermMappings` | Flattened lookup of trigger terms (`DEPRECATED_NAME`, `TRANCHE_RENAME`, `INCORRECT_TERM`, `INCORRECT_PHRASE`, `APPROVED_ABBR`, `CANONICAL_NAME`) with `replacementText` and `confidence` (`HIGH` / `CONTEXTUAL`). |
| `NamingImportRuns` | Audit trail of imports (source file SHA-256, inserted / updated / unchanged counts). |

**Ingest.** Delta upsert keyed on `requestId` (`srv/lib/naming/naming-sync.js`),
skipping rows whose `contentHash` is unchanged. Three entry points:

- Admin UI / OData: `AdminService.importNamingWorkbook(fileBase64, filename, dryRun, force)` (upload the Naming Center `.xlsx` export; `@requires: 'Admin'`).
- CLI: `npm run seed-naming` (`scripts/seed-naming.cjs`; dry-run by default, `--commit` to write, `--file <export.xlsx>` to read a workbook, `--write-snapshot` to regenerate `data/naming/naming-center-snapshot.json.gz`). Without `--file` it loads the committed snapshot.
- Read-only admin entities `NamingEntries`, `NamingTermMappings`, `NamingImportRuns` on `AdminService`.

**Visibility boundary.** Public surfaces get only the public projection
(`projectPublicNamingEntry` in `packages/core/naming-queries.js`: canonical
name, slug, type, category, abbreviation, descriptors, trademark, sanitized
definition, former names, tooltip, docs URL). Author / Admin / SAGE surfaces
use `projectAuthorNamingEntry`, which adds usage guidance, incorrect terms,
naming history, `brandUrl`, and PPMS number.

**Embeddings & RAG (#3446).** `srv/jobs/naming-embedding-job.js` (nightly job
`naming-embedding-backfill` at `03:27 UTC`, plus `AdminService.seedNamingEmbeddings`)
populates `NamingEntries.embeddingVec` (`REAL_VECTOR(1536)`) from **public-safe
fields only** (`canonicalName`, `approvedAbbreviation`, `nameType`,
`productCategory`, `descriptors`, `formerlyKnownAs`, `definition`). Per the
`#2810` forward rule, HANA defaults to DB-native `VECTOR_EMBEDDING` over
`TUTORIALS_AICORE` (`text-embedding-3-small.1`), falling back cleanly to the
Node `embed()` client if needed.

**Consumers.**

| Surface | How |
|---------|-----|
| KG concepts & search (#3384, #3480) | `linkConceptsToNaming` (exposed via `AdminService.linkNamingToConcepts(dryRun)` and auto-invoked after `importNamingWorkbook` and inside weekly `consolidate-concepts-job.js`) matches active `Concepts` to entries by slug, canonical name, abbreviation, or term mapping; sets `NamingEntries.concept`, aligns `Concepts.name` to the canonical name, seeds a `DRAFT` description when blank, and inserts `ConceptAliases` (`source = 'NAMING_CENTER'`). **KG search** (`computeKgSignal`, `searchKgHandler`) deterministically seeds linked published `Concepts` via `ConceptAliases` and `HIGH`-confidence `NamingTermMappings` (including short acronyms like `CAP`/`BTP`/`CPI`) alongside cosine matching. **Merge-on-write** (`kg-merge-on-write.js`) canonicalizes extracted candidates against aliases/Naming Center before cosine dedup or minting. **RDF projection** (`kg-projection.js`, `buildConceptNamingTriples`) projects strictly public-safe Naming literals (`:altLabel`, `:namingRequestId`, `:nameType`, `:productCategory`, `:approvedAbbreviation`), filtered Concept↔Concept `:partOfPortfolio` edges (excluding generic mega-umbrella buckets via `PORTFOLIO_UMBRELLA_DENYLIST`), and `software-product>` `:canonicalConcept` bridges — scoped only to linked `ACTIVE` Concepts so `KG_PG_WORKSPACE` PageRank/Louvain/WCC are never polluted by unlinked entries. |
| Glossary | Anonymous `GET /build/glossary` merges `hugo/data/glossary.yaml` with public-safe entries flagged `isGlossaryTerm` (`buildGlossaryFeed`). |
| Public Search | `SearchService.SearchableItems` runs bidirectional `expandQueryWithNaming()` (old → new AND new → old) via OR-variant word-boundary predicates so searching either an old or new product name returns tutorials using both names (#3446). |
| MCP | Anonymous `SearchService` exposes `lookup_sap_term(query, limit)` (lexical + cosine vector fallback, public-safe fields only) and `semantic_search` with `corpus='naming'` (and included in `corpus='all'`), plus bidirectional query expansion before embedding (#3446). |
| Joule & A2A | Dedicated `lookupSapTerm` tool (and A2A `sap-terminology` skill) for direct authoritative terminology/rename answers, plus bidirectional `expandQueryWithNaming()` before `getRelevantSteps` and `searchTutorials`; see [Joule](./joule.md). |
| Freshness detector | `scanProductNaming()` adds `category: 'product-naming'` findings from HIGH-confidence rules (fail-open). |
| Authors / SAGE | `AuthorService` and `AuthorSageService` expose `getNamingBundle(etag)` (ETag-cached rule bundle for the fast local linter), `lookupNaming(query, limit)` (with semantic vector fallback), and `auditMarkdownNaming(markdown)`; scope `Tutorial.Author`. |

For the approved-name rename program itself, see
[Product naming update plan](../operations/product-naming-update-plan.md).

## Sidebar integration (Phase 5 / #850)

`SidebarPanel.vue` and `ExpandedPanel.vue` are data-driven since #850. Adding a
new corpus requires:
1. One `RESOURCE_TYPE_CONFIG` entry in `srv/lib/kg-resource-type-config.js`
2. TS union widening in `hugo-apps/src/related-graph/types.ts`

No per-type `v-if` / `v-else-if` branches are needed — the sidebar reads
`typeConfig` from the wire and renders all types generically.

## Concept-page layout sections

Sections in `srv/lib/templates/concept-detail.ejs` (server-rendered by CAP) append in priority order:

| # | Section | data-kg-section | Phase |
|---|---------|----------------|-------|
| 1 | Learning journeys | `learning-journeys` | 4.1 |
| 2 | Help docs | `help-docs` | 4.7 |
| 3 | Blog posts | `blog-posts` | 4.2 |
| 4 | Discovery missions | `discovery-missions` | 4.3 |
| 5 | Videos | `videos` | 4.4 |
| 6 | API docs | `api-docs` | 4.5 |
| 7 | Code samples | `samples` | 4.6 |
| 9 | Code samples (alias) | `samples` | 4.6 |
| 10 | Upcoming hands-on events | `community-events` | 4.8 |

## Resource type config reference

See `srv/lib/kg-resource-type-config.js` — single source of truth for icon, labels,
priority, and `renderMeta` per type. Tests: `test/unit/kg-resource-type-config.test.js`.
