// srv/admin-service-mcp.cds
// Phase 3 (#1106) — admin curation MCP tools (WS2). AdminService carries
// @requires:'Admin' at service level; each action below adds its own, more
// specific @requires so CAP enforces before the @cap-js/mcp adapter dispatches.
// Auth: AdminService is @requires:'Admin' service-level; each action ANDs its own scope (KnowledgeGraph.Admin/SuperAdmin/Tutorial.Author). Callers need Admin PLUS the action scope — intended for the admin-curation tier.
// Doc-comments (first sentence ≥40 chars) become the MCP tool descriptions.
//
// @protocol is widened to expose MCP and HCQL alongside OData. Object-form is REQUIRED
// so OData still mounts at /admin (see [[cap-graphql-shortcut-replaces-odata]]):
// an array form with a bare 'mcp'/'hcql'/'graphql' string collapses every adapter onto
// one path and OData 404s. Task 13 adds the /mcp-admin route rewrite.
// HCQL mounts on its own /hcql/admin path (#2247 re-land; guards the #1004 regression
// where HCQL co-mounted on OData paths and parsed OData bodies as CQN).
using from './admin-service';
using from './knowledge-graph-service';

annotate AdminService with @protocol: [{ kind: 'odata' }, { kind: 'mcp', path: '/mcp/admin' }, { kind: 'hcql', path: '/hcql/admin' }];

extend service AdminService {

  /** Merge a duplicate ("loser") knowledge-graph concept into a canonical one.
      All links repoint to the canonical concept and the loser is retired.
      Delegates to KnowledgeGraphService.mergeConcepts. Requires KnowledgeGraph.Admin.
      @param loser      UUID of the concept to retire.
      @param canonical  UUID of the surviving concept. */
  @(requires: 'KnowledgeGraph.Admin')
  action merge_concepts(loser: UUID, canonical: UUID) returns { merged: Boolean };

  /** Draft a mission from a Louvain-detected knowledge-graph community. The
      community's tutorials become the mission's completion path (ordered A→Z by
      title); a curator finishes and publishes the draft. Requires SuperAdmin.
      DEV-only until the #917 promotion flow reaches production.
      @param communityId  Louvain community id (integer).
      @param missionSlug   Slug for the new mission (lowercased).
      @param title         Human-readable mission title. */
  @(requires: 'SuperAdmin')
  action promote_community_to_mission(communityId: Integer, missionSlug: String, title: String) returns {
    ID    : String;
    slug  : String;
    title : String;
  };

  /** Trigger a content rebuild via the CI-validated rebuild-content.yml workflow
      (the PREFERRED content-publish path). Side-effecting: dispatches a GitHub
      workflow. With a slug, rebuilds just that tutorial (~2 min); without, a full
      rebuild (~10 min). Mode is auto-inferred from slug. Requires Tutorial.Author.
      @param slug  Optional lowercase tutorial slug for a targeted rebuild.
      @param mode  Optional 'full' | 'slug-targeted' | 'catalog-only'. */
  @(requires: 'Tutorial.Author')
  action trigger_rebuild(slug: String, mode: String) returns {
    scheduled : Boolean;
    mode      : String;
    slug      : String;
  };

  /** EMERGENCY: publish pre-rendered tutorial HTML directly to the content store,
      bypassing CI. Side-effecting and destructive — prefer trigger_rebuild, which
      is CI-validated. The html payload must be gzip-compressed + base64-encoded
      (as publish-content.ts sends). Requires SuperAdmin. Auth: CDS @requires
      enforces SuperAdmin; CONTENT_API_KEY must be configured or the call is
      rejected 503 at the app layer (no Bearer header is forwarded).
      @param slug  Lowercase tutorial slug.
      @param html  gzip+base64-encoded rendered tutorial HTML to publish. */
  @(requires: 'SuperAdmin')
  action publish_content(slug: String, html: String) returns {
    published : Boolean;
    slug      : String;
  };

  // ── Issue #3393: Batch Curation Actions & Inspection Tools on AdminService ──

  type CurationHierarchyItemInput {
    slug         : String;
    legacyId     : Integer;
    taskLegacyId : Integer;
    taskType     : String;
  }

  type CurationHierarchyItemSnapshot {
    slug         : String;
    taskType     : String;
    taskLegacyId : Integer;
    itemOrder    : Integer;
  }

  type CurationEntitySnapshot {
    ID                 : String;
    kind               : String;
    legacyId           : Integer;
    slug               : String;
    targetSlug         : String;
    verb               : String;
    shelf              : String;
    sortOrder          : Integer;
    title              : String;
    name               : String;
    url                : String;
    imageUrl           : String;
    description        : LargeString;
    descriptionStatus  : String;
    badge              : String;
    isExternal         : Boolean;
    isActive           : Boolean;
    active             : Boolean;
    requiresLogin      : Boolean;
    linkStatusOverride : String;
    tagline            : String;
    whyItMatters       : LargeString;
    authoringStatus    : String;
    personaTags        : array of String;
    personaWeight      : Integer;
    personaHidden      : array of String;
    primaryTag         : String;
    primaryTagRef_ID   : String;
    experienceTag      : String;
    missionType        : String;
    published          : Boolean;
    publishedAt        : Timestamp;
    publishedBy        : String;
    status             : String;
    items              : array of CurationHierarchyItemSnapshot;
  }

  type CurationDiffEntry {
    id                 : String;
    ![key]             : String;
    op                 : String;
    changedFields      : array of String;
    before             : CurationEntitySnapshot;
    after              : CurationEntitySnapshot;
    humanEditedWarning : Boolean;
    warningReason      : String;
  }

  type CurationBatchSummary {
    total       : Integer;
    inserted    : Integer;
    updated     : Integer;
    deactivated : Integer;
    unchanged   : Integer;
    warnings    : Integer;
  }

  type CurationBatchResult {
    dryRun  : Boolean;
    summary : CurationBatchSummary;
    diffs   : array of CurationDiffEntry;
  }

  type HomepageShelfCurationOp {
    op                 : String;
    ID                 : String;
    verb               : String;
    shelf              : String;
    sortOrder          : Integer;
    title              : String;
    url                : String;
    description        : String;
    badge              : String;
    isExternal         : Boolean;
    isActive           : Boolean;
    requiresLogin      : Boolean;
    linkStatusOverride : String;
    tagline            : String;
    whyItMatters       : String;
    authoringStatus    : String;
    personaTags        : array of String;
    personaWeight      : Integer;
    personaHidden      : array of String;
  }

  type ForYouCandidateCurationOp {
    op                 : String;
    ID                 : String;
    kind               : String;
    targetSlug         : String;
    title              : String;
    description        : String;
    imageUrl           : String;
    personaTags        : array of String;
    personaWeight      : Integer;
    personaHidden      : array of String;
    sortOrder          : Integer;
    active             : Boolean;
    linkStatusOverride : String;
  }

  type MissionOrGroupCurationOp {
    op               : String;
    kind             : String;
    ID               : String;
    slug             : String;
    legacyId         : Integer;
    title            : String;
    description      : LargeString;
    primaryTag       : String;
    primaryTagRef_ID : String;
    experience       : String;
    experienceTag    : String;
    missionType      : String;
    published        : Boolean;
    status           : String;
    items            : array of CurationHierarchyItemInput;
    itemSlugs        : array of String;
  }

  type ConceptCurationOp {
    op                : String;
    ID                : String;
    slug              : String;
    name              : String;
    description       : String;
    descriptionStatus : String;
    status            : String;
    publish           : Boolean;
  }

  /** Batch-curate HomepageShelves entries (verb-page shelves and directory footer).
      Defaults to dryRun=true so callers preview field-level diffs before committing.
      Validates personaTags/personaHidden and column lengths, protects REVIEWED rows
      unless allowOverwriteReviewed=true, logs BtpAuditLog, and triggers a catalog-only
      rebuild on commit. Requires Admin.
      @param ops                     Array of shelf operations ('upsert' | 'patch' | 'deactivate').
      @param dryRun                  When true (default), computes diffs without writing to DB.
      @param allowOverwriteReviewed  When true, allows overwriting tagline/whyItMatters/url on REVIEWED rows. */
  @(requires: 'Admin')
  action curate_homepage_shelves(
    ops: array of HomepageShelfCurationOp,
    dryRun: Boolean,
    allowOverwriteReviewed: Boolean
  ) returns CurationBatchResult;

  /** Batch-curate HomepageForYouCandidates entries (the personalized "For you" pool).
      Defaults to dryRun=true so callers preview field-level diffs before committing.
      Validates personaTags against PROFILE_VOCAB and rejects any batch that drops a
      required persona cohort below the min=3 active-candidate threshold. Requires Admin.
      @param ops     Array of candidate operations ('upsert' | 'patch' | 'deactivate').
      @param dryRun  When true (default), computes diffs without writing to DB. */
  @(requires: 'Admin')
  action curate_for_you_candidates(
    ops: array of ForYouCandidateCurationOp,
    dryRun: Boolean
  ) returns CurationBatchResult;

  /** Batch-curate Missions and Groups metadata and TaskHierarchy / CompletionPathItems /
      GroupPathItems composition children. Defaults to dryRun=true. Enforces active-draft
      lock checks (409 Conflict if a draft exists in /admin-ui/), resolves child slugs or
      legacyIds, validates primaryTagRef, and triggers a catalog-only rebuild on commit.
      Requires Admin or Tutorial.Author.
      @param ops     Array of mission/group operations ('create' | 'patchMetadata' | 'setHierarchy' | 'addItems' | 'removeItems').
      @param dryRun  When true (default), computes diffs without writing to DB. */
  @(requires: ['Admin', 'Tutorial.Author'])
  action curate_missions_and_groups(
    ops: array of MissionOrGroupCurationOp,
    dryRun: Boolean
  ) returns CurationBatchResult;

  /** Batch-curate Knowledge Graph Concepts (upsert, patch, publish, unpublish, retire).
      Defaults to dryRun=true. Enforces kebab-case slug (<=80 chars), name (<=120 chars),
      and description (20..500 chars), preserves APPROVED/REVIEWED descriptions unless
      allowOverwriteReviewed=true, and triggers a catalog-only rebuild on commit.
      Requires Admin or KnowledgeGraph.Admin.
      @param ops                     Array of concept operations ('upsert' | 'patch' | 'publish' | 'unpublish' | 'retire').
      @param dryRun                  When true (default), computes diffs without writing to DB.
      @param allowOverwriteReviewed  When true, allows overwriting APPROVED/REVIEWED concept descriptions. */
  @(requires: ['Admin', 'KnowledgeGraph.Admin'])
  action curate_concepts(
    ops: array of ConceptCurationOp,
    dryRun: Boolean,
    allowOverwriteReviewed: Boolean
  ) returns CurationBatchResult;

  /** List HomepageShelves rows for inspection prior to batch curation.
      Optionally filter by verb and shelf key; defaults to active rows only.
      @param verb             Optional HomepageVerb filter ('LEARN' | 'BUILD' | 'INTEGRATE' | 'MODEL' | 'OPERATE' | 'AI' | 'CONNECT').
      @param shelf            Optional HomepageShelf filter ('START_HERE' | 'REFERENCE' | 'TOOLS' | 'KEEP_CURRENT').
      @param includeInactive  When true, includes deactivated (isActive=false) rows. */
  @(requires: 'Admin')
  function list_homepage_shelves(
    verb: String,
    shelf: String,
    includeInactive: Boolean
  ) returns array of CurationEntitySnapshot;

  /** List HomepageForYouCandidates rows for inspection prior to batch curation.
      Optionally filter by kind; defaults to active rows only.
      @param kind             Optional ForYouKind filter ('tutorial' | 'mission' | 'video' | 'blog' | 'shelf').
      @param includeInactive  When true, includes deactivated (active=false) rows. */
  @(requires: 'Admin')
  function list_for_you_candidates(
    kind: String,
    includeInactive: Boolean
  ) returns array of CurationEntitySnapshot;

  /** Inspect a single Mission or Group by slug, UUID, or legacyId, including its
      ordered child hierarchy items and whether an active Fiori Elements draft exists.
      @param kind      Optional 'MISSION' | 'GROUP' disambiguator.
      @param slugOrId  Mission/Group slug, UUID, or integer legacyId. */
  @(requires: ['Admin', 'Tutorial.Author'])
  function get_mission_or_group_detail(
    kind: String,
    slugOrId: String
  ) returns {
    ID               : String;
    kind             : String;
    legacyId         : Integer;
    slug             : String;
    title            : String;
    description      : LargeString;
    primaryTag       : String;
    primaryTagRef_ID : String;
    experienceTag    : String;
    missionType      : String;
    published        : Boolean;
    status           : String;
    hasActiveDraft   : Boolean;
    items            : array of CurationHierarchyItemSnapshot;
  };
}
