using { com.sap.developers.ims } from '../db/schema';
using from '../db/views';
using from '../db/tutorial-assets';

// AuthorSageService — isolated IAS-authenticated author surface for the SAGE
// VS Code extension. Exposes ONLY the 5 operations SAGE actually uses; no
// AdminService dependency (rebuildContent / AI features excluded by design).
//
// Auth: IAS tokens carry no XSUAA scopes — `authenticated-user` is the only
// viable gate here.
//
// ACTION PATH ANALYSIS (Task 5 — src/lib/ims/imsApiClient.ts in sage-tutorial-extension):
//   Reads:
//     GET /author/MyOwnedTutorials   (line 175 — imsApiClient.getMyTutorials)
//     GET /author/Tags               (line 155 — imsApiClient.searchTags)
//   Actions (all bare/unqualified — no "AuthorSageService." prefix):
//     POST /author/isSlugAvailable   (line 159 — imsApiClient.isSlugAvailable)
//     POST /author/reviewTutorial    (line 188 — imsApiClient.reviewTutorial)
//     POST /author/snoozeTutorial    (line 195 — imsApiClient.snoozeTutorial)
//
// WHY no @path alias on the actions:
//   CAP OData4 accepts BOTH the qualified form (AuthorSageService.isSlugAvailable)
//   AND the bare/unqualified form (isSlugAvailable) for unbound action imports.
//   The smoke test at test/smoke/author-service.test.js line 62 confirms this
//   pattern on the production AuthorService (POST /author/generateOsVariants, bare).
//   In srv-sage's isolated CF deployment only AuthorSageService is served at
//   /author/, so the bare paths are unambiguous. No @path alias needed.
//
// (#task-3 — srv-sage author service model; task-5 — action path confirmed)

@path: '/author'
@requires: 'authenticated-user'
service AuthorSageService {

  // MyOwnedTutorials — Sage's "My Tutorials" panel.
  // Priority filter: 1 (strict author FK), 3 (ownerEmail), 4 (owner name).
  // Excludes priority 2 (pure contributor). See ADR 0006 §2026-08-19.
  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity MyOwnedTutorials as
    projection on ims.MyTutorialsView { *, tutorial_ID as ID } where bestPriority in (1, 3, 4);

  // Tags — read-only tag catalogue for the tutorial editor.
  // Note: SUBSTR_AFTER(name, '>') actualTag is HANA-only; omitted here because
  // srv-sage runs against the same HANA container and may surface it via raw
  // column. Task 4 handler can re-add if needed.
  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity Tags as projection on ims.Tags;

  // isSlugAvailable — UX hint (not a lock) before creating a new tutorial.
  // Returns false if a matching slug already exists (case-insensitive).
  action isSlugAvailable(slug : String) returns Boolean;

  // reviewTutorial — marks tutorial as reviewed; returns review timestamp
  // and running notification count.
  action reviewTutorial(tutorialId : UUID) returns {
    reviewedDate       : Timestamp;
    notificationNumber : Integer;
  };

  // snoozeTutorial — snoozes review notifications; returns next notification
  // date and running notification count.
  action snoozeTutorial(tutorialId : UUID, days : Integer) returns {
    notificationDate   : Timestamp;
    notificationNumber : Integer;
  };

  // ── Issue #3384 Phase 2: SAP Naming Center author & SAGE operations ──────
  type NamingBundleRule : {
    requestId        : String;
    canonicalName    : String;
    brandUrl         : String;
    term             : String;
    kind             : String;
    replacementText  : String;
    firstMentionText : String;
    confidence       : String;
    caseSensitive    : Boolean;
    ruleSummary      : String;
  };

  type NamingBundleEntry : {
    requestId            : String;
    slug                 : String;
    canonicalName        : String;
    nameType             : String;
    productCategory      : String;
    approvedAbbreviation : String;
    descriptors          : String;
    trademark            : String;
    shortTooltip         : String;
    usageGuidance        : String;
    incorrectTermsRaw    : String;
    brandUrl             : String;
    forbidSapPrefix      : Boolean;
    forbidAbbreviation   : Boolean;
    requiresLowercase    : Boolean;
  };

  type NamingTermMappingItem : {
    term             : String;
    kind             : String;
    replacementText  : String;
    firstMentionText : String;
    confidence       : String;
    caseSensitive    : Boolean;
    ruleSummary      : String;
  };

  type NamingLookupItem : {
    requestId            : String;
    slug                 : String;
    canonicalName        : String;
    nameType             : String;
    productCategory      : String;
    approvedAbbreviation : String;
    descriptors          : String;
    trademark            : String;
    definition           : String;
    formerlyKnownAs      : array of String;
    shortTooltip         : String;
    publicDocsUrl        : String;
    brandUrl             : String;
    ppmsNumber           : String;
    usageGuidance        : String;
    usageNotes           : String;
    namingHistory        : String;
    incorrectTermsRaw    : String;
    translatable         : Boolean;
    translationNote      : String;
    onPriceList          : Boolean;
    forbidSapPrefix      : Boolean;
    forbidAbbreviation   : Boolean;
    requiresLowercase    : Boolean;
    matchReason          : String;
    score                : Integer;
    mappings             : array of NamingTermMappingItem;
  };

  type NamingDiagnosticItem : {
    kind             : String;
    confidence       : String;
    matchedText      : String;
    replacementText  : String;
    firstMentionText : String;
    canonicalName    : String;
    requestId        : String;
    brandUrl         : String;
    ruleSummary      : String;
    line             : Integer;
    column           : Integer;
    endLine          : Integer;
    endColumn        : Integer;
    startOffset      : Integer;
    endOffset        : Integer;
  };

  function getNamingBundle(etag : String) returns {
    etag         : String;
    notModified  : Boolean;
    generatedAt  : String;
    rulesCount   : Integer;
    entriesCount : Integer;
    rules        : array of NamingBundleRule;
    entries      : array of NamingBundleEntry;
  };

  action lookupNaming(query : String, limit : Integer) returns array of NamingLookupItem;

  action auditMarkdownNaming(markdown : LargeString) returns array of NamingDiagnosticItem;

  // ── Issue #1729: Single-repo rules.vr hydration & answer ingestion ─────────
  action hydrateRulesVr(
    slug           : String,
    rulesVrContent : LargeString
  ) returns {
    hydratedContent : LargeString;
    foundRules      : Integer;
  };

  action saveRulesVrAnswers(
    slug           : String,
    rulesVrContent : LargeString
  ) returns {
    sanitizedContent     : LargeString;
    savedValidationRules : Integer;
    savedAiSpecs         : Integer;
    hadCleartextAnswers  : Boolean;
  };

  // ── Issue #3447: Real-time Content Publishing Monitor & Log ──────────────
  type PublishMonitorPreviewUrl : {
    slug    : String;
    url     : String;
    channel : String;
  };

  type PublishMonitorLogItem : {
    ID        : String;
    seq       : Integer;
    timestamp : Timestamp;
    phase     : String;
    level     : String;
    slug      : String;
    message   : String;
    details   : LargeString;
  };

  type PublishMonitorRunItem : {
    ID               : String;
    githubRunId      : String;
    githubRunNumber  : Integer;
    githubRunUrl     : String;
    workflowName     : String;
    channel          : String;
    mode             : String;
    triggerEvent     : String;
    triggerSource    : String;
    status           : String;
    progressPct      : Integer;
    currentPhase     : String;
    phaseLabel       : String;
    slugs            : array of String;
    slugCount        : Integer;
    publishedCount   : Integer;
    errorCount       : Integer;
    sourceRepo       : String;
    sourceRef        : String;
    prNumber         : Integer;
    prUrl            : String;
    actor            : String;
    initiator        : String;
    manifestVersion  : Integer;
    previewUrls      : array of PublishMonitorPreviewUrl;
    summary          : String;
    errorSummary     : String;
    startedAt        : Timestamp;
    finishedAt       : Timestamp;
    durationMs       : Integer;
    lastHeartbeatAt  : Timestamp;
    isMine           : Boolean;
    isStale          : Boolean;
    readyToPreview   : Boolean;
    readinessMessage : String;
  };

  type PublishMonitorRunDetail : PublishMonitorRunItem {
    logs : array of PublishMonitorLogItem;
  };

  function getPublishMonitorRuns(
    scope   : String,
    channel : String,
    status  : String,
    search  : String,
    slug    : String,
    limit   : Integer
  ) returns {
    runs           : array of PublishMonitorRunItem;
    totalMatched   : Integer;
    activeCount    : Integer;
    myActiveCount  : Integer;
    succeeded24h   : Integer;
    failed24h      : Integer;
    pollIntervalMs : Integer;
    serverTime     : String;
  };

  function getPublishMonitorRunDetail(runId : String) returns PublishMonitorRunDetail;
}
