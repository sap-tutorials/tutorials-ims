# SAP HANA Knowledge Graph Ontology Studio

**Ontology Studio** (`/ontology/`, static bundle at `/ontology-ui/*`) is a visual + code **OWL 2 / SHACL Ontology Viewer & Editor** built specifically for the `developers.sap.com` **SAP HANA Cloud Knowledge Graph Engine (KGE)** (issue [#3473](https://github.com/sap-tutorials/tutorials-ims/issues/3473)).

It synthesizes proven patterns from **TopBraid EDG** (collapsible UML/SHACL class cards, `Show Inherited`, live sample instances), **Stardog Studio** (split-pane visual + Monaco Turtle/SPARQL editing with bi-directional sync), **WebVOWL** (pre-attentive SVG visual grammar), and **metaphactory** (relational-to-KG table lineage).

---

## 1. Dual-Mode Access Posture

Ontology Studio serves anonymous community visitors and authenticated Knowledge Graph curators from the same `/ontology/` URL with zero login wall:

| Mode | Trigger | Capabilities | Persistence |
| :--- | :--- | :--- | :--- |
| **Public Viewer** | Anonymous visitor (default) | Browse published `core` ontology & 5 curated Diagram Lenses, toggle `Show Inherited`, preview live ABox sample instances, inspect public-safe HANA CDS mappings, run AST-guarded read-only SPARQL (`SELECT` / `ASK` / `CONSTRUCT`), export `.ttl`/`.owl`/`.jsonld`/`.nt`/`.svg`/`.png`. | Read-only (zero server writes) |
| **Local Sandbox** | Anonymous visitor clicks **Fork to Sandbox** (or imports an RDF file / edits prefixes) | Full visual canvas editing (double-click to create `owl:Class`, handle-drag to create edges, inline Inspector & SHACL editing, live Monaco Turtle editing, layout saving). | Browser `IndexedDB` (`app/ontology-studio/src/lib/sandbox-db.ts`) — zero server writes; warns if published revision advances |
| **Admin Live Editor** | Authenticated with `KnowledgeGraph.Admin` or `Admin` XSUAA scope | All editing capabilities plus live TBox persistence (`saveOntologyRevision` with optimistic concurrency), `OntologyRevisions` diff & 1-click rollback, multi-workspace CRUD (`<https://developers.sap.com/kg/ontology/<slug>>`), HANA schema introspection, mapping CRUD, Naming Center governance badges, and full `SPARQL 1.1 UPDATE`. | SAP HANA Cloud KGE `<tboxGraphIri>` + CDS `OntologyWorkspaces` / `OntologyRevisions` / `OntologyDiagrams` / `OntologyTableMappings` |

Session detection (`fetchOntologySession`) probes `/auth/user` first so anonymous visitors never hit an AppRouter XSUAA login interstitial.

---

## 2. TBox vs ABox Named Graph Separation

The portal's nightly ABox rebuild (`packages/kg/kg-graph-rebuild.js`) executes `CLEAR GRAPH <https://developers.sap.com/kg/tutorials-v3>` before reloading instance triples. Ontology Studio **never** writes TBox/SHACL axioms into the ABox graph:

- **ABox (Instance Data):** `<https://developers.sap.com/kg/tutorials-v3>` (read-only from Ontology Studio for `previewClassInstances` and SPARQL queries).
- **Canonical TBox (Schema + SHACL):** `<https://developers.sap.com/kg/ontology/core>`.
- **Staging Workspaces:** `<https://developers.sap.com/kg/ontology/<slug>>` (admin-only private drafts or published domain extensions).
- **CDS Source-of-Truth Mirror (`db/knowledge-graph-ontology.cds`):**
  - `OntologyWorkspaces`: bounded metadata columns (no LOBs on list queries), `isSystemSeeded` guard blocking deletion of `core`, optimistic concurrency via `currentRevision`.
  - `OntologyRevisions`: append-only canonical deterministic Turtle snapshots with SHA-256 `contentHash`, `commitMessage`, and `tripleCount`.
  - `OntologyDiagrams`: 5 seeded Diagram Lenses + custom saved positions (`positionsJson`) and viewport/filter (`viewportJson`).
  - `OntologyTableMappings`: public-safe relational-to-KG lineage (`PRIMARY_TABLE`, `LEFT_JOIN_ENRICHMENT`, `JOIN_EDGE`) linking ontology classes/predicates to HANA CDS entities and `packages/kg/kg-projection.js` sections.

Because HANA Cloud KGE rejects `CREATE GRAPH` / `DROP GRAPH` DDL and fails `CLEAR GRAPH` on never-written graphs, `srv/lib/ontology/kge-sync.js` follows the proven `BOOTSTRAP_TRIPLE` → `CLEAR GRAPH` → skolemized batched `INSERT DATA` pattern (with automatic single retry on transient HANA lock failures).

### Cold-Start Seeding

`srv/lib/ontology/seed-portal-ontology.js` seeds `slug = 'core'` idempotently at boot **only when `OntologyWorkspaces` has no `core` row** (cold-start fixture rule — never overwrites admin revisions).

---

## 3. `KG_ONTOLOGY_SPARQL` DEFINER Procedure

HANA Cloud KGE enforces exact-user per-graph ACLs (see [HANA KG Engine access](./hana-kge-access.md)). All Ontology Studio SPARQL calls route through a dedicated `SQL SECURITY DEFINER` procedure:

- **Procedure:** `db/src/procedures/KG_ONTOLOGY_SPARQL.hdbprocedure` (matching `db-qa` stub in `db-qa/src/procedures/KG_ONTOLOGY_SPARQL.hdbprocedure` raising `KG_NOT_AVAILABLE_ON_QA`, granted in both `_grants.hdbgrants`).
- **Signature:** `KG_ONTOLOGY_SPARQL(IN sparql NCLOB, IN accept_mime NVARCHAR(120), IN is_update NVARCHAR(1), OUT response NCLOB, OUT headers NVARCHAR(5000))`
- **Why a new procedure:** `KG_ADMIN_RUNSPARQL` hardcodes `Accept: application/sparql-results+json`, which breaks `CONSTRUCT` and `DESCRIBE`. `KG_ONTOLOGY_SPARQL` validates `accept_mime` against an explicit allowlist (`application/sparql-results+json`, `text/turtle`, `application/n-triples`, `application/rdf+xml`, `application/ld+json`) before calling `SYS_SPARQL_EXECUTE`.

---

## 4. #3480 SAP Naming Center Alignment & Visibility Boundary

The seeded `core` ontology directly models the SAP Naming Center KG enrichment from issue #3480 (`packages/kg/kg-projection.js` Section 17):

- **5 public-safe datatype properties on `kg:Concept`:**
  - `kg:altLabel` (`rdfs:subPropertyOf skos:altLabel`, `xsd:string [0..*]`) — aliases, approved abbreviations, and historical names
  - `kg:namingRequestId` (`xsd:string [0..1]`, `sh:pattern "^[0-9]+(#[0-9]+)?$"`)
  - `kg:nameType` (`xsd:string [0..1]`)
  - `kg:productCategory` (`xsd:string [0..1]`)
  - `kg:approvedAbbreviation` (`xsd:string [0..*]`)
- **2 object properties:**
  - `kg:partOfPortfolio` (`kg:Concept → kg:Concept`) — filtered portfolio hierarchy excluding umbrella denylist entries
  - `kg:canonicalConcept` (`kg:Product → kg:Concept`) — bridges `software-product><slug>` taxonomy nodes to canonical `ACTIVE` concepts
- **Visibility Boundary (#3384 / #3480):**
  - `EXCLUDED_NAMING_COLUMNS` (`brandUrl`, `ppmsNumber`, `usageGuidance`, `usageNotes`, `namingHistory`, `incorrectTermsRaw`, `translatable`, `translationNote`, `onPriceList`, `embedding`, `embeddingVec`, `contentHash`, `ingestBatch`) are stripped from `introspectHanaMappingTargets` and never exposed on public endpoints.
  - `previewClassInstances` only returns the admin `governanceBadge` JSON for authenticated `KnowledgeGraph.Admin` callers, and excludes `VETOED` concepts as well as `UNLISTED`/`ROLE_GATED` tutorials.

---

## 5. Five Curated Diagram Lenses

`OntologyDiagrams` seeds 5 domain lenses over the portal KG:

1. **`full`** — Full `developers.sap.com` Knowledge Graph *(default overview)*
2. **`core-learning`** — Core Tutorials, Missions & Concepts (`kg:Tutorial`, `kg:Mission`, `kg:Group`, `kg:Concept`, taxonomy terms)
3. **`external-corpora`** — External Learning Corpora (`kg:LearningJourney`, `kg:DiscoveryMission`, `kg:HelpDoc`, `kg:ApiDoc`, `kg:Sample`, `kg:BlogPost`, `kg:Video`)
4. **`events`** — Events, Devtoberfest & SAP TechEd (`kg:CommunityEvent`, `kg:DevtoberfestSession`, `kg:TechEdSession`, `kg:TechEdSpeaker`, `kg:TechEdTrack`)
5. **`naming-portfolio`** — Terminology & SAP Portfolio Hierarchy (#3480) — paired with pre-built SPARQL Scratchpad presets for `kg:altLabel`, `kg:partOfPortfolio+`, and `kg:canonicalConcept`

Progressive disclosure controls (`+N Neighbors`, `+N Subclasses`, `⌘K` Search-to-Focus with auto-reveal, `Reset Lens`) let users explore outward from any lens without cluttering the full canvas.

---

## 6. Loop-Free `Canvas ↔ Monaco` Bi-Directional Sync

Both the visual `@xyflow/react` canvas and the Monaco Turtle 1.1 editor project from a single canonical Zustand store (`app/ontology-studio/src/store/useOntologyStore.ts`) holding `{ quadStore, prefixes, headerComments, layoutMap, rev, lastOrigin, parseError }`:

1. **Deterministic Serializer (`packages/ontology/turtle-serializer.js`):** Preserves leading `#` header comments and ordered `@prefix` blocks, emits deterministic sections (`owl:Ontology` → `owl:Class` + inline SHACL property shapes → `owl:ObjectProperty` → `owl:DatatypeProperty`), and guarantees `serialize(parse(serialize(store))) === serialize(store)`.
2. **UI → Code (`lastOrigin: 'ui'`):** Visual commands mutate a cloned `N3.Store` via `applySemanticCommand`, serialize canonical Turtle, set `isApplyingExternalEditRef = true`, compute a minimal line-range diff (`computeMinimalLineEdit`), and apply via `editor.executeEdits('ontology-ui', ...)` — preserving cursor position and Monaco's undo stack.
3. **Code → UI (`lastOrigin: 'code'`, 250ms debounce):** Ignores events while `isApplyingExternalEditRef` is true and validates in a dedicated Web Worker (`ontology-validator.worker.ts`). On syntax error, Monaco displays markers while the React Flow graph stays frozen at the last valid `quadStore`. On valid parse, `layoutMap` coordinates for all existing classes are preserved verbatim and only newly created classes are placed near connected neighbors.
4. **Decoupled Layout:** Dragging nodes mutates `layoutMap` only — never touches `quadStore` or triggers Turtle re-serialization.

---

## 7. SPARQL 1.1 Scratchpad & Public AST Guard

The collapsible bottom SPARQL 1.1 Scratchpad (`Alt+Shift+Q`, or 1-click **Query in SPARQL** on any Class Card or Inspector panel) reuses the lazy-loaded Monaco core with a custom SPARQL 1.1 Monarch grammar and live prefix/class/property autocomplete.

- **Public Endpoint (`POST /graph/runPublicOntologySparql`):**
  - Every query passes through `packages/ontology/sparql-guard.js` (`sparqljs` AST parser + full recursive AST walker).
  - Permits **only** `SELECT`, `ASK`, and `CONSTRUCT` (blocks `UPDATE`, `DESCRIBE`, `LOAD`, `CLEAR`, `DROP`, `SERVICE` federation, `GRAPH ?var` wildcards, and out-of-scope `FROM`/`GRAPH` IRIs).
  - Rewrites the AST to inject explicit `FROM <tboxGraphIri>` and `FROM <aboxGraphIri>`, caps `LIMIT <= 100` on root and nested subqueries, enforces `OFFSET <= 10,000`, 5s timeout, and a 30 req/min per-IP rate limit.
  - The UI exposes an expandable **Rewritten Query** pill showing the exact guarded query sent to HANA KGE.
- **Admin Mode (`POST /graph/runAdminOntologySparql`):**
  - Supports full SPARQL 1.1 (`SELECT`, `CONSTRUCT`, `DESCRIBE`, `ASK`, `UPDATE`) via `csrfFetch` with an explicit confirmation banner before running `UPDATE` statements.
  - When an Admin `UPDATE` modifies `<tboxGraphIri>` (detected via AST-exact `inspectAdminSparql`), the server runs a `CONSTRUCT` snapshot back into a new `OntologyRevisions` row so CDS and HANA KGE never drift.
- **Result Renderers:**
  - `SELECT`: scrollable table with clickable ontology IRI cells (focuses the class/property on the canvas) + JSON copy / CSV download.
  - `ASK`: semantic `TRUE` / `FALSE` badge.
  - `CONSTRUCT` / `DESCRIBE`: dual-tab **Turtle Output** + deterministic SVG **Mini-Graph Preview** (`ConstructMiniGraph.tsx`, capped at 50 triples).

---

## 8. Admin Revision History, Concurrency & Rollback

- **Optimistic Concurrency:** `saveOntologyRevision` accepts `expectedRevision` and performs an atomic `UPDATE OntologyWorkspaces ... WHERE ID = ? AND currentRevision = ?`, returning `409 Conflict` if another curator saved concurrently.
- **Diff & 1-Click Rollback:** The Admin **History** drawer lists `OntologyRevisions` via `listOntologyRevisions`, fetches historical `turtleSource` via `getOntologyRevision`, computes a unified LCS line diff (`revision-diff.ts`) against the current buffer, and restores any historical snapshot as a new forward revision (`rollbackOntologyRevision`) while re-syncing `<tboxGraphIri>`.

---

## 9. Build, Bundle Invariants & Deployment Wiring

- **Isomorphic Semantic Core (`packages/ontology/`):** Shared between browser (`app/ontology-studio/` via Vite alias `@tutorials/ontology`) and CAP backend (`srv/lib/_shared/ontology.bundle.mjs` via `scripts/bundle-shared.cjs`, re-exported by `srv/lib/ontology/core.js`).
- **Standalone Vite SPA (`app/ontology-studio/`):**
  - `base: '/ontology-ui/'`, `outDir: 'dist'`, `assetsInlineLimit: 0` (ensures Monaco `codicon.ttf` stays a static asset compliant with AppRouter CSP `font-src 'self'`).
  - `manualChunks` pins `@ui5/webcomponents*` into a single `ui5` chunk (one `sap-ui-webcomponents-theme` singleton), deduplicates `n3` into a single `rdf` chunk, isolates `monaco-editor/esm/vs/editor/edcore.main.js` in the lazy `monaco` chunk, and isolates `elkjs` inside `layout.worker`.
- **MTA & AppRouter:**
  - `package.json`: `build:ontology-studio` wired into `setup` and `build:all`.
  - `mta.yaml` & `.deploy/mta.yaml`: copies `app/ontology-studio/dist/.` into `approuter/static/ontology-ui/`.
  - `approuter/xs-app.json`: serves `/ontology/` and `/ontology-ui/*` anonymously (`authenticationType: "none"`), allowlists public read endpoints under `/graph/`, routes `/graph/ontologySession` and admin `/graph/*` endpoints through XSUAA.
- **Portal Links:** Linked from `/admin-ui/` (`System → Ontology Studio` in `app/admin-shell/webapp/model/navigation.json`), `/explore/` (**View Ontology** in `app/explore/src/components/ExploreHeader.vue`), and `/explore/about/` (Ontology & Ontology Studio section and CTA strip in `hugo/layouts/explore/about.html`).
