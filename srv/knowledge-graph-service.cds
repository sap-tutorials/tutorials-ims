// srv/knowledge-graph-service.cds
// Knowledge-graph query + curation surface — PR 5 of issue #381.
//
// Auth posture (revised 2026-06-28, corrected 2026-07-01 in #853): the read
// surface is PUBLIC. Anonymous readers must reach `neighborhood` (powers the
// tutorial sidebar at /tutorials/*/) and the three projections
// (PublishedConcepts powers the /explore page's node list). Admin actions
// carry their own @requires : 'KnowledgeGraph.Admin'.
//
// IMPORTANT: `@requires : 'any'` is the CDS pseudo-role for "no auth needed"
// (see cap.cloud.sap/docs/guides/security/authorization#pseudo-roles).
// Without it, CAP's default posture with `auth.kind: xsuaa` is "authenticated
// required" — dropping a service-level annotation silently reverts to that
// default and yields 401 for anonymous callers. #726 removed the old
// `@requires : 'authenticated-user'` but didn't replace it with `'any'`,
// which is why the widget was requiring login (issue #853).
//
// What protects the writable projections now that the service is
// anonymous-readable (and mounted on OData, GraphQL, AND MCP):
//   1. Concepts CREATE/DELETE are blocked by
//      Capabilities.InsertRestrictions/DeleteRestrictions in
//      app/admin-annotations.cds. CAP returns 405 ENTITY_IS_NOT_CRUD — and,
//      verified for #1230, @cap-js/graphql honors these via
//      check_odata_constraints too (they are NOT OData-only). MCP inherits the
//      same check.
//   2. Concepts UPDATE and ALL ConceptAliases writes are policed
//      imperatively by service-layer before-handlers in
//      srv/knowledge-graph-service.js, which assert
//      req.user.is('KnowledgeGraph.Admin') and req.reject(403) otherwise.
//      Because these run at the SERVICE layer, they are protocol-independent
//      (OData / GraphQL / MCP all dispatch through them). #1230 added the
//      ConceptAliases guard and the Concepts CREATE/DELETE guard as
//      defense-in-depth behind the capability block; see
//      test/hybrid/kg-graphql-write-guard.test.js for the anonymous-mutation
//      regression coverage.
//
// Phase 1 ships `neighborhood`; `pathBetween` and `conceptsForUser` declare
// the Phase 2 contract so clients can compile against a stable surface, but
// the runtime returns empty results.

using { com.sap.developers.ims as ims } from '../db/knowledge-graph';
// #1531 — ConceptMergePreviewRuns lives in a split db file that nothing else
// pulls into the srv using-graph. Without this bare using, a srv-only model
// load (cds.load('srv/') in scripts/emit-graphql-sdl.ts → build:sdl) cannot
// resolve the projection at ConceptMergePreviewRuns below and the build fails.
// `cds build --production` loads the whole db/ root so it compiled regardless —
// which is why the PR's CI was green. Mirrors how admin-service.cds wires in
// knowledge-graph-communities / knowledge-graph-ondemand.
using from '../db/knowledge-graph-merge-preview';
using from '../db/knowledge-graph-ontology';

@requires : 'any'
// #1105 fix: object-form @protocol so ONLY OData inherits `/graph`. The inline
// `@(path:'/graph')` + array `@protocol` collapsed all adapters onto `/graph`
// and shadowed MCP (see SearchService note + protocols/index.js). OData stays
// at `/graph` (keeping /graph/Concepts, /graph/neighborhood); mcp mounts at
// `/mcp/graph`.
@protocol: [{ kind: 'odata', path: '/graph' }, 'graphql', { kind: 'mcp', path: '/mcp/graph' }]
service KnowledgeGraphService {

  // ─── Projections (curation introspection + admin tooling) ─────────────
  // `Concepts` is writable so admins can inline-edit `name` + `description`
  // from the Fiori Elements UI (PR 6 of #381). Field-level
  // @Common.FieldControl: #ReadOnly in app/admin-annotations.cds plus the
  // before('UPDATE') guard in srv/knowledge-graph-service.js restrict the
  // write surface to those two fields. ConceptEdges and TutorialConceptLinks
  // remain read-only — status flips on edges happen via the `vetoEdge` action.
  //
  // `embedding` (LargeBinary) is the per-concept centroid vector used for
  // similarity-merge during extraction. It is internal-only — written by
  // srv/jobs/extract-concepts-job.js via cds.entities() (db-level entity)
  // and read by srv/lib/kg-concept-loader.js via raw SQL. Exposing it
  // through OData breaks the FE V4 List Report at /admin-ui/#concepts:
  // V4AnalyticsPropertyHelper throws "Unsupported arguments" during
  // column-prep when it sees Edm.Binary properties on a writable entity,
  // killing the table bind before any GET Concepts?$top=... fires.
  // Excluding it here mirrors the established pattern for TutorialEmbedding
  // (never projected) and the project's "LargeBinary stays off OData unless
  // tagged @Core.MediaType" convention.
  @cds.redirection.target
  entity Concepts                       as projection on ims.Concepts excluding { embedding, embeddingVec };

  @readonly entity ConceptEdges         as projection on ims.ConceptEdges;

  @readonly entity TutorialConceptLinks as projection on ims.TutorialConceptLinks;

  // #1531 — polled by the Concepts admin UI to watch an async previewMerges
  // run to completion. Admin-gated; rides the service before('*') KG gate.
  @readonly
  @requires : 'KnowledgeGraph.Admin'
  entity ConceptMergePreviewRuns as projection on ims.ConceptMergePreviewRuns;

  // #1046 — writable projection so the Concept OP's inline sub-table can
  // CREATE/UPDATE/DELETE aliases. Auth inherited from the service
  // (@requires: 'any' at line 33), but writes are only reachable through
  // an authenticated admin session because the FE OP requires Author
  // scope — same posture as the writable `Concepts` projection above.
  entity ConceptAliases as projection on ims.ConceptAliases;

  /**
   * Publishable subset of Concepts — the projection the Hugo build script
   * (PR 2/3) reads via /build/concepts. Excludes never-published rows,
   * unpublished (publishedAt cleared by admin), VETOED, and MERGED.
   */
  @readonly
  @cds.query.limit: 200
  entity PublishedConcepts as projection on ims.Concepts {
    ID, slug, name, description, descriptionStatus, publishedAt, publishedBy, status
  } where publishedAt is not null and status = 'ACTIVE';

  /**
   * #1046 — PublishedConcepts + a searchable alias blob for the ⌘K
   * palette's CONCEPTS group. aliasSearchBlob is a comma-joined lowercase
   * alias string stored directly on Concepts and kept fresh by the
   * after-write hook in srv/knowledge-graph-service.js. HANA $search
   * evaluates it at storage-plane time so queries like "SLT" match
   * sap-landscape-transformation even before the after-READ hook fires.
   *
   * Inherits @requires: 'any' from the service — anonymous-safe.
   */
  @cache: { ttl: 300000, tags: [{ value: 'kg-published-concepts' }] }
  @readonly
  @cds.search: { name, description, aliasSearchBlob }
  entity PublishedConceptsWithAliases as projection on ims.Concepts {
    ID, slug, name, description, publishedAt, publishedBy, status,
    aliasSearchBlob
  } where publishedAt is not null and status = 'ACTIVE';

  // ─── Type definitions ──────────────────────────────────────────────────
  type ConceptRef {
    slug        : String;
    name        : String;
    description : String;
    published   : Boolean;  // Phase 3 publication gate; true when /concepts/<slug>/ exists.
  }
  type TutorialRef {
    slug   : String;
    title  : String;
    weight : Decimal(3, 2);
    reason : String;
  }
  type TutorialInfo {
    slug  : String;
    title : String;
  }
  // OtherResource — chassis-level wire shape for the "other resources"
  // sidebar rail (issue #447 Phase 4). PR-1 wires the empty contract; PR-2
  // (learning journeys) populates it; 4.3-4.6 widen `type` to news/videos/
  // samples/discovery/resources. The shape unions the columns each
  // sub-phase needs — fields not relevant to a given type are left null.
  type OtherResource {
    type          : String(20);   // 'learning-journey' | future sub-phase types
    slug          : String;
    title         : String;
    url           : String;
    level         : String;
    durationHours : Decimal(5, 2);
    authorName    : String;             // blog-post only (Phase 4.2)
    postedAt      : Timestamp;          // blog-post only (Phase 4.2)
    effortLevel   : Integer;            // discovery-mission only (Phase 4.3)
    categoryLabel : String;             // discovery-mission only (Phase 4.3)
    channelTitle  : String;             // video only (Phase 4.4)
    publishedAt   : Timestamp;          // video only (Phase 4.4) — DIFFERENT FROM blog's postedAt
    thumbnailUrl  : String;             // video only (Phase 4.4)
    // Phase 4.5 (#746): api-doc rows on the sidebar carry category + apiType
    // instead of channel/published/thumbnail (videos).
    category      : String;             // api-doc only (Phase 4.5)
    apiType       : String;             // api-doc only (Phase 4.5)
    // Phase 4.6 (#747): sample rows carry language + stars + lastCommitAt
    // instead of channel/published/thumbnail (videos) or category/apiType (api-docs).
    language      : String;             // sample only (Phase 4.6)
    stars         : Integer;            // sample only (Phase 4.6)
    lastCommitAt  : Timestamp;          // sample only (Phase 4.6)
    // Phase 4.7 (#748) + #860: help-doc rows carry source + product + anchor + snippet
    // + sourceLabel derived at payload time. anchor is optional (may be null).
    source        : String;             // help-doc only: 'help-sap-com' | 'cap-cloud-sap' | 'ui5-sap-com' | 'architecture-sap-com' | 'btp-ai-bp'
    sourceLabel   : String;             // help-doc only: 'SAP Help' | 'CAP' | 'UI5' | 'Architecture Center'
    product       : String;             // help-doc only (Phase 4.7)
    anchor        : String;             // help-doc only (Phase 4.7) — optional
    anchorLabel   : String;             // help-doc only (Phase 4.7) — derived (title-case of anchor)
    snippet       : String;             // help-doc only (Phase 4.7) — first ~120 chars of description
    // Phase 4.8 (#765): community-event rows carry eventType + location + scope +
    // virtualOrInPerson + startDate + endDate.
    eventType         : String(20);   // 'codejam' | 'teched' | 'devtoberfest' | 'usergroup'
    location          : String(500);
    scope             : String(20);
    virtualOrInPerson : String(20);
    startDate         : Date;
    endDate           : Date;
    // #2311: devtoberfest-session rows carry speaker + youtube + schedule +
    // the linked Planner Activity's task slug/type (tutorial/puzzle bridge).
    youtubeUrl        : String(500);
    speakerNames      : String(500);
    scheduledStart    : Timestamp;
    sessionCode       : String(20);
    activityTaskSlug  : String(255);
    activityTaskType  : String(20);
    overlapCount  : Integer;
    // Task 4 of #850 (KG-widget redesign): server-composed meta-text string
    // for the sidebar. Stamped by the neighborhood handler via
    // RESOURCE_TYPE_CONFIG's per-type `renderMeta`. Client renders as-is,
    // keeping the per-row template a pure function (no v-if r.type chain).
    metaText      : String(160);
  }
  // TypeConfigEntry — server-owned resource-type registry entry (Task 4 of
  // #850). Mirrors `RESOURCE_TYPE_CONFIG` in srv/lib/kg-resource-type-config.js
  // MINUS `renderMeta` (the meta-text function isn't wire-serialisable; the
  // server evaluates it per row and ships `metaText` instead).
  type TypeConfigEntry {
    type          : String(30);
    icon          : String(8);
    singular      : String(40);
    plural        : String(40);
    priority      : Integer;
    metaTemplate  : String(120);
  }
  type NeighborhoodResult {
    tutorial        : TutorialInfo;
    graphVersion    : String;
    teaches         : array of ConceptRef;
    prerequisitesOf : array of TutorialRef;
    sharedConcepts  : array of TutorialRef;
    whatToLearnNext : array of TutorialRef;
    otherResources  : array of OtherResource;  // Phase 4 chassis (#447); empty in PR-1, populated in PR-2.
    // Task 4 of #850: server-owned resource-type registry copy so the client
    // renderer stays type-agnostic. Sorted by `priority` ascending; excludes
    // the `renderMeta` function (see TypeConfigEntry).
    typeConfig      : array of TypeConfigEntry;
  }
  // Task 5 of #850 (KG-widget redesign): per-type bucket for the
  // ExpandedPanel dialog. Instead of the sidebar's merged flat top-5, the
  // full-panel handler returns each of the 6 external-resource corpora as
  // its own bucket with a larger per-type cap
  // (KG_NEIGHBORHOOD_FULL_PER_TYPE_LIMIT, default 15). Empty corpora are
  // omitted from the array — the client renders only sections with rows.
  type OtherResourcesByTypeEntry {
    type   : String(30);
    config : TypeConfigEntry;
    items  : array of OtherResource;
  }
  // Task 5 of #850: response envelope for /graph/neighborhoodFull. Same
  // gating and shared ranker as /graph/neighborhood; larger per-section
  // caps (up to 30 tutorial refs vs the sidebar's 10) and per-type
  // buckets for external resources rather than a merged top-5. Notably
  // does NOT carry `teaches` — the redesign moves the concept list into
  // the sidebar only; the expanded panel focuses on tutorial + external
  // resource neighbourhoods.
  type NeighborhoodFullResult {
    tutorial              : TutorialInfo;
    graphVersion          : String;
    prerequisitesOf       : array of TutorialRef;
    sharedConcepts        : array of TutorialRef;
    whatToLearnNext       : array of TutorialRef;
    otherResourcesByType  : array of OtherResourcesByTypeEntry;
    typeConfig            : array of TypeConfigEntry;
  }
  type ConceptCoverage {
    learned : array of ConceptRef;
    partial : array of ConceptRef;
  }
  type SparqlResult {
    columns : array of String;
    // Each element is a JSON-stringified array of column-value strings,
    // mirroring AnalyticsService.runSelectQuery's wire shape — CDS doesn't
    // support `array of array of String` in type definitions.
    rows    : array of String;
  }
  type RebuildResult {
    graphVersion    : String;
    tripleCount     : Integer;
    durationMs      : Integer;
    predicateCounts : array of {
      predicate : String;
      count     : Integer;
    };
  }
  type MergePreview {
    loserId       : UUID;
    loserSlug     : String;
    loserName     : String;
    canonicalId   : UUID;
    canonicalSlug : String;
    canonicalName : String;
    similarity    : Decimal(4, 3);  // 0.000–1.000
  }

  type LearningPathStep {
    order              : Integer;
    tutorialSlug       : String;
    teachesConcepts    : array of String;
    satisfiesPrereqFor : array of String;
    alreadyPartial     : Boolean;
  }

  type LearningPathResult {
    goalType     : String;
    goal         : String;
    totalSteps   : Integer;
    cyclesBroken : Integer;
    truncated    : Boolean;
    personalized : Boolean;
    steps        : array of LearningPathStep;
  }

  // ─── Phase 1 + Phase 2 typed query functions (open to authenticated) ──
  /** Ordered, personalized prerequisite chain toward a goal.
      goalType: 'tutorial' | 'mission' | 'group' | 'next-best'. */
  function learningPath(goal : String, goalType : String) returns LearningPathResult;

  function neighborhood(slug : String)                        returns NeighborhoodResult;
  // Task 5 of #850: expanded-panel data source. Per-type buckets with
  // larger caps for the /tutorials/*/ ExpandedPanel dialog.
  function neighborhoodFull(slug : String)                    returns NeighborhoodFullResult;
  function pathBetween(fromSlug : String, toSlug : String)    returns array of String;     // Phase 2 stub
  // #3330: authenticated-only; always resolves the CALLER's own user. `userId` is
  // accepted for wire compatibility but ignored (was an anonymous IDOR).
  @requires: 'authenticated-user'
  function conceptsForUser(userId : String)                   returns ConceptCoverage;

  // ─── MCP curated functions (Task 10 of #912) ──────────────────────────
  /**
   * Tutorials that teach concepts this tutorial depends on. Answers "what
   * should I learn first?". Backed by the same graph the sidebar uses.
   *
   * @param tutorial_slug Tutorial slug (lowercase).
   * @param depth         Max returned entries (default 10, hard max 50).
   * @returns             Prerequisite tutorials ordered by strength.
   */
  function kg_prerequisites(
    tutorial_slug : String,
    depth         : Integer
  ) returns array of TutorialRef;

  /**
   * Tutorials that build on what this one teaches. Answers "what should I
   * learn next?". PageRank-blended (#916) when enabled.
   *
   * @param tutorial_slug Tutorial slug (lowercase).
   * @param limit         Max returned entries (default 10, hard max 50).
   * @returns             Next-step tutorials ordered by strength.
   */
  function kg_what_to_learn_next(
    tutorial_slug : String,
    limit         : Integer
  ) returns array of TutorialRef;

  /**
   * Anonymous KG search for the ⌘K command palette (issue #1036).
   * Same seed/walk/hydrate/link-aggregate as expandSearchConcepts, MINUS
   * the on-demand-extraction enqueue. Fail-open — never returns a warning.
   */
  action searchKG(term : String, maxConcepts : Integer, maxTutorials : Integer)
    returns {
      concepts  : many {
        slug  : String;
        name  : String;
        score : Double;
      };
      tutorials : many {
        slug  : String;
        title : String;
        score : Double;
      };
    };

  // ─── Admin curation actions (require KnowledgeGraph.Admin scope) ──────
  @requires : 'KnowledgeGraph.Admin'
  action runSparql(query : String) returns SparqlResult;

  @requires : 'KnowledgeGraph.Admin'
  action mergeConcepts(loser : UUID, canonical : UUID);

  // previewMerges — dry-run wrapper around the consolidator's findNearDuplicates.
  // No writes; returns the candidate (loser, canonical, similarity) triples that
  // a forced consolidation pass would collapse. Used by the admin "Preview merges"
  // toolbar button before a curator decides whether to invoke mergeConcepts.
  // #1531 — previewMerges is now async. It inserts a RUNNING
  // ConceptMergePreviewRuns row and returns a ticket immediately; the O(n^2)
  // scan finishes in the background and writes resultJson onto the row, which
  // the admin UI polls. The MergePreview type below is retained as the element
  // shape encoded inside resultJson.
  @requires : 'KnowledgeGraph.Admin'
  action previewMerges() returns {
    runId     : UUID;
    status    : String;
    coalesced : Boolean;
  };

  @requires : 'KnowledgeGraph.Admin'
  action vetoConcept(conceptId : UUID);

  @requires : 'KnowledgeGraph.Admin'
  action vetoEdge(edgeId : UUID);

  @requires : 'KnowledgeGraph.Admin'
  action triggerGraphRebuild() returns RebuildResult;

  // #1080 — bulk publish. Sets publishedAt=$now and publishedBy=<user> on
  // every ACTIVE Concepts row where publishedAt IS NULL. Idempotent
  // (already-published rows are skipped by the WHERE clause). Returns the
  // number of rows affected. Single UPDATE statement — does NOT fan-out to
  // per-row publishConcept invocations, so downstream hooks (audit only,
  // for now — publishConcept doesn't rebuild the graph either) fire once
  // with an aggregate payload rather than N times.
  //
  // Rationale: the extraction pipeline can generate ~60 concepts/day on
  // DEV. Row-by-row curation via multi-select is unworkable at that scale;
  // admins need a "publish everything I've reviewed" escape hatch. Spot-
  // review before publishing via the isPublished=false filter.
  @requires : 'KnowledgeGraph.Admin'
  action publishAllConcepts() returns { publishedCount : Integer };

  // ─── Ontology Viewer & Editor Studio (#3473) ──────────────────────────
  type OntologySessionInfo {
    authenticated   : Boolean;
    canEditOntology : Boolean;
    userId          : String;
  }

  type OntologyWorkspaceSummary {
    ID               : UUID;
    slug             : String;
    title            : String;
    description      : String;
    ontologyIri      : String;
    tboxGraphIri     : String;
    aboxGraphIri     : String;
    defaultPrefix    : String;
    defaultNamespace : String;
    prefixesJson     : String;
    isSystemSeeded   : Boolean;
    isPublic         : Boolean;
    currentRevision  : Integer;
    classCount       : Integer;
    propertyCount    : Integer;
    tripleCount      : Integer;
    validationErrors : Integer;
    modifiedAt       : Timestamp;
  }

  type OntologyDiagramDto {
    ID              : UUID;
    lensKey         : String;
    name            : String;
    description     : String;
    sortOrder       : Integer;
    isDefault       : Boolean;
    layoutAlgorithm : String;
    positionsJson   : LargeString;
    viewportJson    : String;
  }

  type OntologyTableMappingDto {
    ID               : UUID;
    subjectClassIri  : String;
    predicateIri     : String;
    mappingKind      : String;
    cdsEntityName    : String;
    hanaTableName    : String;
    keyColumn        : String;
    valueColumn      : String;
    uriTemplate      : String;
    projectionModule : String;
    notes            : String;
  }

  type OntologyBundle {
    workspace      : OntologyWorkspaceSummary;
    revisionNumber : Integer;
    turtleSource   : LargeString;
    commitMessage  : String;
    contentHash    : String;
    diagrams       : array of OntologyDiagramDto;
    tableMappings  : array of OntologyTableMappingDto;
  }

  type ClassInstanceItem {
    iri             : String;
    slug            : String;
    label           : String;
    altLabels       : array of String;
    governanceBadge : String;
  }

  type ClassInstancePreview {
    classIri      : String;
    source        : String;
    totalReturned : Integer;
    items         : array of ClassInstanceItem;
  }

  type OntologySparqlResponse {
    queryType      : String;
    acceptMime     : String;
    columns        : array of String;
    rows           : array of String;
    rawResponse    : LargeString;
    latencyMs      : Integer;
    limitApplied   : Integer;
    rewrittenQuery : LargeString;
  }

  type OntologyRevisionSummary {
    ID             : UUID;
    revisionNumber : Integer;
    commitMessage  : String;
    contentHash    : String;
    tripleCount    : Integer;
    createdAt      : Timestamp;
    createdBy      : String;
  }

  type OntologyRevisionDetail {
    ID             : UUID;
    revisionNumber : Integer;
    turtleSource   : LargeString;
    commitMessage  : String;
    contentHash    : String;
    tripleCount    : Integer;
    createdAt      : Timestamp;
    createdBy      : String;
  }

  type OntologySaveResult {
    slug             : String;
    revisionNumber   : Integer;
    contentHash      : String;
    turtleSource     : LargeString;
    classCount       : Integer;
    propertyCount    : Integer;
    tripleCount      : Integer;
    validationErrors : Integer;
    syncedToKge      : Boolean;
  }

  type HanaColumnInfo {
    name  : String;
    type  : String;
    isKey : Boolean;
  }

  type HanaMappingTarget {
    cdsEntityName : String;
    hanaTableName : String;
    columns       : array of HanaColumnInfo;
  }

  // Public Ontology Viewer endpoints (inherit service @requires: 'any')
  function ontologySession() returns OntologySessionInfo;
  function listOntologies() returns array of OntologyWorkspaceSummary;
  function getOntologyBundle(slug : String) returns OntologyBundle;
  function previewClassInstances(slug : String, classIri : String, limit : Integer) returns ClassInstancePreview;
  action   runPublicOntologySparql(slug : String, query : String) returns OntologySparqlResponse;

  // Admin Ontology Studio endpoints (require KnowledgeGraph.Admin or Admin)
  @requires : ['KnowledgeGraph.Admin', 'Admin']
  function listOntologyRevisions(slug : String, limit : Integer) returns array of OntologyRevisionSummary;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  function getOntologyRevision(slug : String, revisionNumber : Integer) returns OntologyRevisionDetail;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action saveOntologyRevision(
    slug             : String,
    turtleSource     : LargeString,
    commitMessage    : String,
    prefixesJson     : String,
    expectedRevision : Integer
  ) returns OntologySaveResult;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action rollbackOntologyRevision(
    slug           : String,
    revisionNumber : Integer
  ) returns OntologySaveResult;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action runAdminOntologySparql(
    slug       : String,
    query      : LargeString,
    acceptMime : String
  ) returns OntologySparqlResponse;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action createOntologyWorkspace(
    slug          : String,
    title         : String,
    description   : String,
    isPublic      : Boolean,
    cloneFromSlug : String
  ) returns OntologyWorkspaceSummary;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action deleteOntologyWorkspace(slug : String) returns {
    deleted : Boolean;
    slug    : String;
  };

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action saveOntologyDiagram(
    slug            : String,
    diagramId       : UUID,
    lensKey         : String,
    name            : String,
    description     : String,
    sortOrder       : Integer,
    isDefault       : Boolean,
    layoutAlgorithm : String,
    positionsJson   : LargeString,
    viewportJson    : String
  ) returns OntologyDiagramDto;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action deleteOntologyDiagram(diagramId : UUID) returns { deleted : Boolean };

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action upsertTableMapping(
    slug             : String,
    mappingId        : UUID,
    subjectClassIri  : String,
    predicateIri     : String,
    mappingKind      : String,
    cdsEntityName    : String,
    hanaTableName    : String,
    keyColumn        : String,
    valueColumn      : String,
    uriTemplate      : String,
    projectionModule : String,
    notes            : String
  ) returns OntologyTableMappingDto;

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  action deleteTableMapping(mappingId : UUID) returns { deleted : Boolean };

  @requires : ['KnowledgeGraph.Admin', 'Admin']
  function introspectHanaMappingTargets() returns array of HanaMappingTarget;
}

// publishConcept / unpublishConcept are BOUND actions on Concepts so Fiori
// Elements V4 picks up the row context (clicked-row key) when an admin invokes
// them from the OP toolbar or LR row — no parameter dialog. Pattern mirrors
// AdminService.Tutorials.rebuildContent (srv/admin-service.cds:626-630) and
// AdminService.Users.clearKhorosLink (srv/admin-service.cds:22-25).
extend entity KnowledgeGraphService.Concepts with actions {
  @requires : 'KnowledgeGraph.Admin'
  action publishConcept();

  @requires : 'KnowledgeGraph.Admin'
  action unpublishConcept();

  // #2426: one-click review of an LLM-drafted definition. approve → the
  // description renders on-page (descriptionStatus='APPROVED' + audit stamp);
  // reject → back to 'DRAFT' (stays off-page). Mirrors publishConcept binding.
  @requires : 'KnowledgeGraph.Admin'
  action approveConceptDefinition();

  @requires : 'KnowledgeGraph.Admin'
  action rejectConceptDefinition();
};

// #918 — virtual `isolated` flag populated by the after('READ', 'Concepts')
// decorator in srv/knowledge-graph-service.js. True iff a KgIsolation row
// exists for this concept slug (WCC size <= KG_WCC_ISOLATION_THRESHOLD).
// Fail-quiet at read time: if the SELECT throws or the sidecar is missing,
// stays null (Fiori renders `null` boolean as no badge). Added via
// `extend ... with columns` so the base projection line stays a
// legal-syntax `projection on ... excluding { embedding }`.
//
// #1080 — virtual `isPublished` is a Boolean projection of `publishedAt IS
// NOT NULL`, stamped by the same after('READ') decorator. Filtering on the
// raw `publishedAt` column gives Fiori a date picker (bad UX for a yes/no
// curation question). The virtual field surfaces a proper Yes/No dropdown
// in the admin FilterBar; a before('READ') CQN rewrite translates
// `isPublished eq true|false` into `publishedAt IS (NOT) NULL` so the
// filter still pushes down to HANA.
extend KnowledgeGraphService.Concepts with columns {
  virtual isolated    : Boolean,
  virtual isPublished : Boolean
};
