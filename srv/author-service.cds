using { com.sap.developers.ims as ims } from '../db/schema';
using from '../db/views';
using { AdminService } from './admin-service';

@path: '/author'
@requires: 'Tutorial.Author'
service AuthorService {

  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity Tutorials as projection on ims.Tutorials {
    *,
    cast(legacyId as String) as legacyIdStr : String
  } excluding { author, contributors, repositories };

  @readonly entity TutorialFeedback as projection on ims.TutorialFeedback {
    *,
    relay.replyEligible as replyEligible : Boolean,
    relay.authorReply   as authorReply   : String(2000),
    relay.repliedAt     as repliedAt     : Timestamp,
    relay.repliedBy     as repliedBy     : String(255)
  } excluding { relay } actions {
    action replyToFeedback(replyText : String(2000)) returns {};
  };
  @readonly entity TutorialFeedbackAggregate as projection on ims.TutorialFeedbackAggregate;

  @readonly entity TutorialChanges as projection on ims.AuthorTutorialChanges;

  // Curated analytics surface for the author Analytics tile (#617). Mirrors
  // the corresponding AnalyticsService projections (srv/analytics-service.cds)
  // minus the SQL ad-hoc playground (runSelectQuery is admin-only). The
  // duplication is the unavoidable consequence of CAP's service-scoped
  // @requires — same underlying ims.* views, two projections.
  @readonly entity Tasks                  as projection on ims.Tasks;
  @readonly entity CompletionAnalytics    as projection on ims.CompletionAnalytics;
  @readonly entity ActiveLearnersDaily    as projection on ims.ActiveLearnersDaily;
  // #3330: raw TaskRecords span ALL learners; the learner reference and the
  // free-text progress note are not exposed. Authors get aggregates via
  // CompletionAnalytics / AuthorTutorial* views.
  @readonly entity TaskRecords            as projection on ims.TaskRecords excluding { user, progressNote };

  // Standard reports (#2138). Read-only views; no date slicer on engagement
  // (see spec §4.3). Parents/Distribution also projected on AnalyticsService
  // so the Vue survey page resolves them under both /author and /admin/analytics.
  @readonly entity AuthorTutorialEngagement  as projection on ims.AuthorTutorialEngagement;
  @readonly entity AuthorTutorialCompletions as projection on ims.AuthorTutorialCompletions;
  @readonly entity AuthorSurveyDistribution  as projection on ims.AuthorSurveyDistribution;
  @readonly entity AuthorTutorialParents     as projection on ims.AuthorTutorialParents;

  // #2138 — value-help collections for the engagement/completions report filter
  // bars. The FE reports' mainService is /author/, so the mission/group filter
  // @Common.ValueList (app/author-annotations.cds) must resolve its CollectionPath
  // here, not on AnalyticsService. Mirrors AnalyticsService.Missions/Groups.
  @readonly entity Missions as projection on ims.Missions;
  @readonly entity Groups   as projection on ims.Groups;

  @readonly entity CodeCheckSubmissions   as projection on ims.CodeCheckSubmissions {
    ID, tutorialSlug, stepNumber, language, verdict, modelName,
    promptTokens, completionTokens, latencyMs, errorReason,
    createdAt, modifiedAt
  };

  @readonly entity ValidateAnswerSubmissions as projection on ims.ValidateAnswerSubmissions {
    ID, tutorialSlug, stepNumber, questionId, verdict, modelName,
    promptVersion, promptTokens, completionTokens, latencyMs,
    errorReason, createdAt, modifiedAt
  };

  @readonly entity UIEvents as projection on ims.UIEvent;

  function listExposedEntities() returns array of {
    name    : String;
    sqlName : String;
    label   : String;
  };

  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity Tags as projection on ims.Tags {
    *,
    // #385 PR-3: HANA-native SUBSTR_AFTER returns the substring after the LAST
    // occurrence of the delimiter — exactly matches Riley's "leaf after last '>'"
    // contract. NOT portable to SQLite. Unit tests gate actualTag assertions
    // behind cds.env.requires.db.kind === 'hana'. Hybrid test
    // (test/hybrid/385-pr3-authorservice.test.js) is the canonical verification.
    // Trade-off pattern: see feedback_hana_boolean_case_when.
    SUBSTR_AFTER(name, '>') as actualTag : String
  };

  // MyTutorials + MyAuthoredTutorials projections expose the underlying
  // view's `tutorial_ID` key column ALSO as `ID` so plain-OData clients
  // (Sage's imsApiClient reads `row.ID`) can consume the row without
  // knowing the CDS view's naming quirk. Backward-compatible: tutorial_ID
  // still appears on the response for existing consumers. See #862 reopen.
  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity MyTutorials as
    projection on ims.MyTutorialsView { *, tutorial_ID as ID };

  // #862 — MyAuthoredTutorials is the narrow surface for "tutorials I am
  // currently responsible for maintaining". It projects MyTutorialsView
  // filtered to bestPriority = 1 (strict `Tutorials.author_ID` matches only,
  // per db/views.cds MyTutorialsRaw source 1).
  //
  // Rationale for a separate entity (rather than changing MyTutorials'
  // default): #777 landed MyTutorials as a deliberately broad four-source
  // UNION so the advocate roster and admin Tutorial Health surfaces get
  // contributor + legacy-owner matches too. Narrowing that default would
  // break those consumers. Sage's My Tutorials panel wants strict authorship
  // (issue #862); MyAuthoredTutorials gives it a purpose-built endpoint that
  // GET /author/MyAuthoredTutorials returns with zero client-side filtering.
  //
  // Callers wanting *contributor* rows can still hit
  //   GET /author/MyTutorials?$filter=bestPriority ne 1
  // — the underlying view exposes bestPriority as a column.
  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity MyAuthoredTutorials as
    projection on ims.MyTutorialsView { *, tutorial_ID as ID } where bestPriority = 1;

  // #862 reopen — MyOwnedTutorials is Sage's "My Tutorials" panel.
  // Sources from MyTutorialsView filtered to bestPriority IN (1, 3, 4):
  //   - Priority 1: strict author FK (Tutorials.author_ID = Users.ID)
  //   - Priority 3: TutorialMeta.ownerEmail = Users.email
  //   - Priority 4: TutorialMeta.owner (free-text) = Users.firstName || ' ' || lastName
  //
  // The 3/4 signals come from IMS_TUTORIAL_AUTHOR — one row's EMAIL and NAME
  // columns respectively. Legacy Java IMS's admin UI renders the NAME
  // ("Riley Rainey") on the tutorial's "Owner" column; when a user's
  // OWNER row uses a GitHub `<userid>+<login>@users.noreply.github.com`
  // placeholder as EMAIL, priority-3 misses but priority-4 fires via the
  // display-name join. The resync script (scripts/resync-tutorial-meta-
  // from-ims.cjs) preserves both signals so this join can hit.
  //
  // WHY priority 1 is INCLUDED (SAGE author-owner overlap fix):
  // bestPriority = MIN(priority) per (tutorial, user). A user who is the
  // declared author AND matches ownerEmail/owner collapses to bestPriority=1,
  // so the original `IN (3, 4)` filter SILENTLY HID every author who also
  // owns their own tutorial — the best-linked authors. Observed live:
  // Peter Persiel (sapId D062570) authored + owned 9 tutorials, all at
  // bestPriority=1, so his SAGE "My Tutorials" panel was empty while the
  // Admin UI (which reads the raw owner/ownerEmail strings, no priority
  // filter) correctly showed 9. A DEV probe found 229 (tutorial, user)
  // pairs across 13 users hidden this way. A "My Tutorials" panel means
  // "tutorials I authored OR own"; the only signal deliberately EXCLUDED
  // is priority 2 (pure contributor). MyAuthoredTutorials (bestPriority=1
  // only) remains the strict-authorship surface for advocate/admin.
  // See ADR 0006 §2026-08-19.
  //
  // #923 briefly re-pointed this at MyMonitoredTutorialsView (personal
  // watch list from IMS_DASHBOARD_MONITOR_RECORD); live-probing IMS
  // afterwards showed that's a filter checkbox behind a separate toggle,
  // not the default panel. The TutorialMonitors + toggleMonitor
  // machinery from #923 remains for the eye-icon watch feature; see
  // ADR 0006 §2026-07-02b for the full semantic map.
  @Capabilities.ChangeTracking : { Supported: true }
  @readonly entity MyOwnedTutorials as
    projection on ims.MyTutorialsView { *, tutorial_ID as ID } where bestPriority in (1, 3, 4);

  // #2199 — the read side of the eye-icon watch feature. Exposes the
  // caller's personal watch list (TutorialMonitors → MyMonitoredTutorialsView)
  // so the Tutorial Health dashboard can offer an "Owned / Watching / both"
  // scope selector. Orthogonal to MyOwnedTutorials (the 4-source ownership
  // UNION) — this is a user's explicit opt-in, not a derived ownership signal.
  // Row-scoped per caller in author-service.js (before READ), same as
  // MyOwnedTutorials. See ADR 0006 §2026-07-02b.
  @readonly entity MyMonitoredTutorials as
    projection on ims.MyMonitoredTutorialsView { *, tutorial_ID as ID };

  // #923 — Sage's "watch this tutorial" toggle. Mirrors Java IMS's
  // POST /tutorialMeta/setMonitoredStatus?status=<bool> with body [<id>].
  //   status=true  : upsert TutorialMonitors row for (caller, tutorial)
  //   status=false : delete the row (no-op if absent)
  // Returns true when the row is present after the call.
  //
  // Idempotent: calling toggleMonitor(t, true) twice is safe (unique
  // constraint on (user, tutorial) — second call resolves to already-
  // present). Same for two false calls (second is a no-op).
  action toggleMonitor(tutorialId : UUID, status : Boolean) returns Boolean;

  action reviewTutorial(tutorialId : UUID) returns {
    reviewedDate       : Timestamp;
    notificationNumber : Integer;
  };

  action snoozeTutorial(tutorialId : UUID, days : Integer) returns {
    notificationDate     : Timestamp;   // #385 PR-3 rename (was lastNotificationDate)
    notificationNumber   : Integer;
  };

  // Issue #173 — AI-assisted OS variant generation. VS Code authoring plugin posts here.
  type OsValue : String enum { Windows; macOS; Linux; BAS };

  type OsVariantContext : {
    tutorialSlug        : String;
    stepHeading         : String;
    surroundingMarkdown : String;
  };

  type OsVariant : {
    os       : OsValue;
    markdown : LargeString;
  };

  action generateOsVariants(
    sourceMarkdown : LargeString,
    sourceOS       : OsValue,
    targetOSes     : array of OsValue,
    context        : OsVariantContext
  ) returns {
    variants    : array of OsVariant;
    model       : String;
    tokensUsed  : Integer;
    requestId   : String;
  };

  // Issue #172 PR 5 — branch analytics views (Author path).
  // Service-level `@requires: 'Tutorial.Author'` is the only gate. Authors
  // see ONLY the aggregated views — raw BranchDecisions is never projected
  // on AuthorService. Used by the branch-staleness lint rule
  // (scripts/lint-rules/branch-staleness.ts).
  //
  // Same underlying view as AnalyticsService.AnalyticsBranchPerformance
  // (see srv/analytics-service.cds). Two surfaces, one shape.
  @readonly entity AnalyticsBranchPerformance as projection on ims.AnalyticsBranchPerformance;
  @readonly entity AnalyticsBranchTopPick     as projection on ims.AnalyticsBranchTopPick;

  // #385 PR-3 — server-side case-insensitive slug uniqueness check.
  // Sage calls this before creating a new tutorial to surface name conflicts
  // before submitting the write. The check is intentionally a UX hint, not a
  // lock: a benign TOCTOU window exists between the check and a subsequent
  // insert. The write-side @assert.unique.slug constraint catches any race.
  action isSlugAvailable(slug : String) returns Boolean;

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

  // ── Issue #2441: On-demand AI Challenge Widget preview for authors ──────
  type ChallengePreviewNode : {
    id          : String;
    type        : String;
    text        : String;
    prompt      : String;
    options     : array of String;
    answerIndex : Integer;
    aiGraded    : Boolean;
  };

  type ChallengePreviewReferenceAnswer : {
    nodeId    : String;
    reference : LargeString;
  };

  action generateChallengePreview(
    stepBody   : LargeString,
    stepNumber : Integer,
    slug       : String,
    mode       : String
  ) returns {
    nodes            : array of ChallengePreviewNode;
    referenceAnswers : array of ChallengePreviewReferenceAnswer;
    modelName        : String;
    promptTokens     : Integer;
    completionTokens : Integer;
    latencyMs        : Integer;
    promptVersion    : String;
    errorReason      : String;
  };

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
  @readonly entity ContentPublishRuns    as projection on ims.ContentPublishRuns;
  @readonly entity ContentPublishRunLogs as projection on ims.ContentPublishRunLogs;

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

extend entity AuthorService.Tutorials with actions {
  @Core.OperationAvailable: true
  @Common.IsActionCritical : true
  action rebuildContent() returns AdminService.RebuildContentResult;
};
