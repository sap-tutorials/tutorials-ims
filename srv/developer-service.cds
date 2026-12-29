using { com.sap.developers.ims as ims } from '../db/schema';

@requires: 'any'
// #1105 fix: object-form @protocol so ONLY OData inherits `/api`. A top-level
// `@path: '/api'` + array `@protocol` collapsed all adapters onto `/api`,
// shadowing MCP (see SearchService note + protocols/index.js). OData stays at
// `/api` (preserving /api/completeStep etc.); mcp mounts at `/mcp/api`.
@protocol: [{ kind: 'odata', path: '/api' }, 'graphql', { kind: 'mcp', path: '/mcp/api' }]
service DeveloperService {
  @(requires: 'authenticated-user')
  action registerIdentity() returns { ownerId : UUID; principalId : UUID; };
  @(requires: 'authenticated-user')
  action registerFreshIdentity(acknowledgeNewAccount : Boolean) returns {
    ownerId : UUID;
  };

  // Exposed entities (restricted projections)
  //
  // Authorship surfacing (spec 2026-06-24-tutorial-authorship-fk):
  // Public-authenticated fields are author email + displayName +
  // firstName + lastName (already effectively public via tutorial
  // bylines and /api/advocates). authorSapId is the internal JWT
  // user_uuid claim and stays AdminService-only — the smoke test
  // in test/smoke/tutorial-author-fk.smoke.test.js asserts this.
  @(requires: 'authenticated-user')
  @(restrict: [{ grant: '*', to: 'Tutorial.API' }])
  @readonly entity Tutorials as projection on ims.Tutorials {
    *,
    author.email       as authorEmail       : String,
    author.displayName as authorDisplayName : String,
    author.firstName   as authorFirstName   : String,
    author.lastName    as authorLastName    : String
  } excluding { meta, contributors, repositories };

  @(requires: 'authenticated-user')
  @(restrict: [{ grant: '*', to: 'Tutorial.API' }])
  @readonly entity TaskRecords as projection on ims.TaskRecords;

  // Public Events surface (#646). No associations exposed — admins manage
  // mission/prize/registration linkage via AdminService; public callers only
  // need the slim metadata to filter by type, date range, name.
  @(requires: 'authenticated-user')
  @(restrict: [{ grant: '*', to: 'Tutorial.API' }])
  @readonly entity Events as projection on ims.Events {
    ID, legacyId, name, startDate, endDate, timeZone, eventType
  };

  // Singleton sentinel UUID; safe to expose — already in seed CSV, required because CDS projections need a key.
  // PR 6 — added branchingEnabled so /me/ can show the "branching is currently disabled"
  // info-strip when the master flag is off. ChatConfig keeps @requires: 'any' (anonymous-readable)
  // because Vue islands fetch it on mount before any auth handshake; branchingEnabled is a
  // non-sensitive platform flag.
  @odata.singleton
  @(requires: 'any')
  @readonly
  entity ChatConfig as projection on ims.ChatSettings { ID, enabled, bannerText, branchingEnabled, memoryEnabled };

  // Frontend endpoints (slug-based, used by tutorials-ims UI)
  @(requires: 'authenticated-user')
  action completeStep(slug : String, stepNumber : Integer) returns {
    completedSteps : array of Integer;
    points         : Integer;
  };

  @(requires: 'authenticated-user')
  action resetTutorialProgress(slug : String) returns {
    newAttemptNumber           : Integer;
    previousAttemptCompletedAt : DateTime;
    supersededRecordCount      : Integer;
  };

  // #1105 C1 — internal service-to-service write path for the dedicated MCP
  // module (srv-mcp). Gated by the InternalWrite scope, which only a
  // client_credentials token from tutorials-xsuaa carries — NEVER a browser
  // user. `actingSapId` is the developer's JWT user_uuid, resolved by srv-mcp
  // from the MCP token and forwarded as a TRUSTED param. Browser callers cannot
  // reach these (no InternalWrite scope) so there is no IDOR — contrast the
  // #1231 fix where user-scoping params on public actions were made non-trusted.
  @(requires: 'InternalWrite')
  action completeStepFor(actingSapId : String, actingOwnerId : UUID, actorToken : LargeString, slug : String, stepNumber : Integer) returns {
    completedSteps : array of Integer;
    points         : Integer;
  };

  @(requires: 'InternalWrite')
  action resetTutorialProgressFor(actingSapId : String, actingOwnerId : UUID, actorToken : LargeString, slug : String) returns {
    newAttemptNumber           : Integer;
    previousAttemptCompletedAt : DateTime;
    supersededRecordCount      : Integer;
  };

  // Task 17 (#600) — explicit declaration for the audit event emitted by
  // resetTutorialProgress. Makes the audit contract first-class (visible
  // in OData $metadata, typed for downstream consumers, discoverable via
  // ORD) instead of an ad-hoc `cds.emit` string. Payload shape MUST match
  // the emit call in srv/developer-service.js (handler emits user,
  // tutorialSlug, attemptNumber, supersededRecordCount,
  // previousAttemptCompletedAt). `user` is dbUser.ID, NOT the email.
  // Extended 2026-07-09 (#1105) with tokenSource (nullable) so admins can
  // distinguish browser-driven from MCP-driven resets.
  event TutorialProgressReset : {
    user                       : String;
    tutorialSlug               : String;
    attemptNumber              : Integer;
    supersededRecordCount      : Integer;
    previousAttemptCompletedAt : DateTime;
    tokenSource                : String; // null | 'jwt' | 'pat'
  };

  @(requires: 'authenticated-user')
  function getProgress(slug : String) returns {
    completedSteps : array of Integer;
    points         : Integer;
    badges         : many {
      name : String;
      icon : String;
    };
  };

  // Legacy IMS-compatible endpoints (legacyId-based)
  @(requires: 'authenticated-user')
  action createTaskRecord(
    taskLegacyId : Integer,
    taskType     : String,
    eventLegacyId : Integer
  ) returns TaskRecords;

  // #1231: these three are user-scoped by the JWT (user_uuid) INSIDE the
  // handler — the acting user is resolved via resolveUserSapId(req.user). The
  // `userLegacyId` parameter is retained for wire-compatibility with the legacy
  // IMS signature but is IGNORED for identity; a caller cannot read another
  // user's progress by passing a different id. (Was an IDOR — see
  // test/hybrid/developer-progress-idor.test.js.) This matches the 809
  // auth-parity design: "authenticated-user; user-scoped by JWT user_uuid via
  // handler." Any future cross-user/admin view must be a separate Admin-gated
  // function, not a trusted param here.
  @(requires: 'authenticated-user')
  function findTaskProgressByUserAndTasksIds(
    userLegacyId  : Integer,
    taskLegacyIds : array of Integer
  ) returns many TaskRecords;

  @(requires: 'authenticated-user')
  function countCompletedMissionsTotal(userLegacyId : Integer) returns Integer;

  @(requires: 'authenticated-user')
  function countCompletedMissionsPercent(userLegacyId : Integer) returns Decimal;

  // Slug mapping (used by frontend components and build pipeline)
  @(requires: 'authenticated-user')
  function getSlugMapping() returns {
    flat    : many { legacyId : Integer; slug : String; entityType : String; title : String };
    grouped : {
      tutorials : many { legacyId : Integer; slug : String; title : String };
      missions  : many { legacyId : Integer; slug : String; title : String };
      paths     : many { legacyId : Integer; slug : String; title : String };
    };
    keyed   : many { compositeKey : String; slug : String; title : String };
  };

  // Past completions for /me page (signed-in user only). Includes both
  // tutorials and puzzles; `kind` discriminates the source so the UI builds
  // the correct URL (/tutorials/<slug> vs /puzzles/<slug>).
  @(requires: 'authenticated-user')
  function getMyCompletions() returns many {
    kind                  : String;
    slug                  : String;
    title                 : String;
    primaryTag            : String;
    experienceTag         : String;
    averageTimeToComplete : Integer;
    completionDate        : DateTime;
    attemptNumber         : Integer;
  };

  // In-progress ("partial") tutorials for the /me Recent Activity timeline so a
  // user can resume where they left off (issue #2146). Same shape as
  // getMyCompletions but carries `progressPercent` (0-100) + `lastTouchedAt`
  // instead of a completionDate. TUTORIAL-only — the sole IN_PROGRESS state
  // tracked at task level.
  @(requires: 'authenticated-user')
  function getMyInProgress() returns many {
    kind                  : String;
    slug                  : String;
    title                 : String;
    primaryTag            : String;
    experienceTag         : String;
    averageTimeToComplete : Integer;
    progressPercent       : Integer;
    lastTouchedAt         : DateTime;
  };

  // #2393 — the caller's favorited sessions (both event families). Anonymous is
  // blocked by the guard (401); the island degrades that to an empty overlay.
  @(requires: 'authenticated-user')
  function getMyFavorites() returns array of {
    sourceType : String;
    sessionRef : String;
  };

  // #2393 — toggle a session favorite for the JWT user (never a param — IDOR).
  @(requires: 'authenticated-user')
  action toggleSessionFavorite(sourceType : String, sessionRef : String) returns {
    favorited : Boolean;
  };

  // App Space progress (replaces AEM /bin/sapdx/tutorials/v3/progress/series)
  @(requires: 'authenticated-user')
  function getEventProgress(missionLegacyId : Integer) returns {
    eventId   : Integer;
    eventType : String;
    type      : String;
    paths   : many {
      id          : Integer;
      title       : String;
      description : String;
      items       : many {
        imsId          : Integer;
        title          : String;
        type           : String;
        status         : String;
        progress       : Integer;
        experience     : String;
        timeToComplete : Integer;
        url            : String;
        description    : String;
        recordId       : Integer;
      };
    };
  };

  // App Space progress by event ID (frontend default: latest event).
  // #2314: anonymous-readable. The app-space page is a public kiosk/QR landing
  // — an anonymous visitor with an eventId in the URL must see the CORRECT
  // event's tracks, not a 401 that forces the client onto the default-event
  // static fallback. Progress fields come back empty for anonymous callers
  // (resolveUserSapId → null → no TaskRecords); `authenticated` tells the
  // client whether to enable the logged-in-only realtime/confetti path.
  @(requires: 'any')
  function getAppSpaceProgress(eventLegacyId : Integer) returns {
    eventId             : Integer;
    eventName           : String;
    eventDescription    : String;
    eventType           : String;
    hasLogo             : Boolean;
    authenticated       : Boolean;
    appSpaceGameEnabled : Boolean;
    type                : String;
    paths     : many {
      id          : Integer;
      title       : String;
      description : String;
      items       : many {
        imsId          : Integer;
        title          : String;
        type           : String;
        status         : String;
        progress       : Integer;
        experience     : String;
        timeToComplete : Integer;
        url            : String;
        description    : String;
        recordId       : Integer;
      };
    };
  };

  @requires: 'any'
  action submitTutorialFeedback(
    tutorialSlug      : String,
    ratingUseCase     : Integer,
    ratingRelevance   : Integer,
    ratingDuration    : Integer,
    ratingStructure   : Integer,
    ratingInteresting : Integer,
    ratingVisuals     : Integer,
    npsScore          : Integer,
    comment           : String,
    wasAuthenticated  : Boolean,
    allowAuthorReply  : Boolean,
    honeypot          : String
  ) returns { submissionId : UUID };

  // #3149 Phase 2 — Bind an authenticated learner's account to a recently
  // submitted feedback item so the tutorial author can send a blind email
  // reply without ever seeing the learner's name or email.
  @(requires: 'authenticated-user')
  action optInFeedbackReply(
    submissionId      : UUID
  ) returns { replyEligible : Boolean };

  // PR 6 — Pilot enablement. The before-READ row filter (in srv/developer-service.js)
  // scopes every authenticated GET to the caller's own row only.
  // Spec: §4.2
  @(requires: 'authenticated-user')
  @readonly entity LearningPreferences as projection on ims.UserLearningPreferences {
    user, deployment, role
  };

  // PR 6 — Self-service write surface. PUT-style: all fields are written every time;
  // values omitted by the caller are explicitly cleared to null.
  // Spec: §4.2, §7.2
  @(requires: 'authenticated-user')
  action setLearningPreferences(
    deployment : String,
    role       : String
  ) returns LearningPreferences;

  // #1030 — Homepage Row 3 events band region preference. Null = clear (fall
  // through to browser-TZ hint on next visit). VIRTUAL and ALL are UI filter
  // modes; AMERICAS/EMEA/APJ are physical regions.
  @(requires: 'authenticated-user')
  action setPreferredEventRegion(region : String) returns Boolean;

  // Issue #566 — SAP Community (Khoros) profile linkage. Display-only unlock
  // in v1; foundation for future Devtoberfest-style consumers.
  @(requires: 'authenticated-user')
  action setKhorosLink(input: String) returns {
    status     : String;
    khorosId   : String;
    khorosLogin: String;
    name       : String;
  };

  @(requires: 'authenticated-user')
  action clearKhorosLink() returns {
    status : String;
  };

  @(requires: 'authenticated-user')
  function getKhorosProfile() returns {
    linked     : Boolean;
    khorosId   : String;
    khorosLogin: String;
    name       : String;
    rank       : String;
    avatarUrl  : String;
    profileUrl : String;
  };

  // Developer Advocates — public read. The hasPhoto flag is INCLUDED so the
  // Vue island can pick `<img>` vs InitialsAvatar without a wasted 404.
  // Public clients construct photo URLs as /api/advocates/:slug/photo from
  // slug + photoUpdatedAt. Spec: docs/superpowers/specs/2026-06-17-developer-advocates-design.md
  @(requires: 'any')
  @cds.redirection.target: true
  @readonly entity Advocates as projection on ims.Advocates {
    *,
    topics, links
  };

  // DevAdvocates — same projection as `Advocates`, exposed under a second name
  // ONLY so there is a reachable OData collection that supports $filter/$select/
  // $expand. The OData adapter mounts under @path '/api', but a custom public
  // Express route owns `/api/advocates` (registered in server.js bootstrap,
  // before CAP serves; Express matches case-insensitively, so /api/Advocates,
  // /api/ADVOCATES all hit the custom JSON route and never reach OData —
  // silently ignoring $filter). `/api/DevAdvocates` is collision-free.
  // `Advocates` is kept for GraphQL continuity (it was in the last release
  // baseline and is a live GraphQL query field); do NOT remove it without a
  // deprecate-then-remove cycle (see scripts/check-graphql-breaking.ts).
  // Scalar-only on purpose: the topics/links associations stay on `Advocates`
  // (the @cds.redirection.target) to avoid a distant-backlink redirect; expand
  // consumers use `Advocates`, filter/select consumers use `DevAdvocates`.
  // See srv/routes/advocates-public.js.
  @(requires: 'any')
  @cds.redirection.target: false
  @readonly entity DevAdvocates as projection on ims.Advocates {
    *
  } excluding { topics, links, photo };

  // #2641 — account history merge: caller (A) requests merge of B's history into A.
  // A magic-link token is emailed to B; B confirms via confirmAccountMerge (Task 5).
  // Returns SENT (anti-enumeration), BLOCKED_SELF, or RATE_LIMITED.
  @(requires: 'authenticated-user')
  action requestAccountMerge(targetEmail : String) returns {
    status          : String;
    expiresInMinutes : Integer;
  };

  // #2641 — B opens the magic link while signed in as A, confirming ownership and
  // triggering the synchronous merge. Returns MERGED, INVALID, EXPIRED, WRONG_ACCOUNT,
  // ALREADY_MERGED, or FAILED.
  @(requires: 'authenticated-user')
  action confirmAccountMerge(token : String) returns {
    status     : String;
    movedCounts : String;
  };

  // #3476 — Joule Memory (Individual Developer Profile Memory).
  // Row-scoped via before('READ') using resolveDbUserScoped(req, ['ID']) —
  // fail-closed (`user_ID: null`) for unprovisioned users.
  @(requires: 'authenticated-user')
  @readonly entity DeveloperMemories as projection on ims.DeveloperMemories {
    ID, user, category, content, source, status, revision, lastConfirmedAt, createdAt, modifiedAt, concept
  };

  @(requires: 'authenticated-user')
  function getDeveloperMemoryProfile(category : String) returns {
    featureEnabled           : Boolean;
    implicitCaptureAvailable : Boolean;
    memoryEnabled            : Boolean;
    autoCaptureEnabled       : Boolean;
    maxMemories              : Integer;
    count                    : Integer;
    items                    : array of {
      ID              : UUID;
      category        : String;
      content         : String;
      source          : String;
      revision        : Integer;
      lastConfirmedAt : Timestamp;
      createdAt       : Timestamp;
      modifiedAt      : Timestamp;
      conceptSlug     : String;
      conceptName     : String;
    };
  };

  @(requires: 'authenticated-user')
  action addDeveloperMemory(category : String, content : String) returns {
    status      : String;
    action      : String;
    undoable    : Boolean;
    reasonCode  : String;
    userMessage : String;
    memory      : {
      ID              : UUID;
      category        : String;
      content         : String;
      source          : String;
      revision        : Integer;
      lastConfirmedAt : Timestamp;
      createdAt       : Timestamp;
      modifiedAt      : Timestamp;
      conceptSlug     : String;
      conceptName     : String;
    };
  };

  @(requires: 'authenticated-user')
  action updateDeveloperMemory(memoryId : UUID, category : String, content : String) returns {
    status      : String;
    action      : String;
    undoable    : Boolean;
    reasonCode  : String;
    userMessage : String;
    memory      : {
      ID              : UUID;
      category        : String;
      content         : String;
      source          : String;
      revision        : Integer;
      lastConfirmedAt : Timestamp;
      createdAt       : Timestamp;
      modifiedAt      : Timestamp;
      conceptSlug     : String;
      conceptName     : String;
    };
  };

  @(requires: 'authenticated-user')
  action deleteDeveloperMemory(memoryId : UUID, hard : Boolean) returns {
    status      : String;
    action      : String;
    undoable    : Boolean;
    reasonCode  : String;
    userMessage : String;
    memoryId    : UUID;
    revision    : Integer;
  };

  @(requires: 'authenticated-user')
  action undoDeveloperMemory(memoryId : UUID, expectedRevision : Integer) returns {
    undone         : Boolean;
    status         : String;
    revertedAction : String;
    reasonCode     : String;
    userMessage    : String;
    memoryId       : UUID;
  };

  @(requires: 'authenticated-user')
  action setDeveloperMemorySettings(memoryEnabled : Boolean, autoCaptureEnabled : Boolean) returns {
    memoryEnabled      : Boolean;
    autoCaptureEnabled : Boolean;
  };

  @(requires: 'authenticated-user')
  action clearAllDeveloperMemories() returns {
    deletedCount : Integer;
  };

  @(requires: 'authenticated-user')
  function exportDeveloperMemories(format : String) returns {
    filename : String;
    mimeType : String;
    content  : LargeString;
  };

  // #3476 — internal service-to-service write path for srv-mcp (/mcp-auth/api).
  // Mirrors completeStepFor / resetTutorialProgressFor (#1105 C1): gated by the
  // InternalWrite scope (CC-only, never a browser user).
  @(requires: 'InternalWrite')
  action manageDeveloperMemoryFor(
    actingSapId   : String,
    actingOwnerId : UUID,
    actorToken    : LargeString,
    action        : String,
    category      : String,
    content       : String,
    memoryId      : UUID
  ) returns {
    status       : String;
    action       : String;
    undoable     : Boolean;
    reasonCode   : String;
    userMessage  : String;
    deletedCount : Integer;
    memory       : {
      ID              : UUID;
      category        : String;
      content         : String;
      source          : String;
      revision        : Integer;
      lastConfirmedAt : Timestamp;
      createdAt       : Timestamp;
      modifiedAt      : Timestamp;
      conceptSlug     : String;
      conceptName     : String;
    };
  };

  // #3477 Step 5 — internal service-to-service forward target for srv-mcp (/mcp-auth/api),
  // because tutorials-srv-mcp intentionally does not bind tutorials-aicore.
  @(requires: 'InternalWrite')
  action optimizeSapPromptFor(
    actingSapId            : String,
    actingOwnerId          : UUID,
    actorToken             : LargeString,
    prompt                 : LargeString,
    targetRuntime          : String,
    domains                : array of String,
    pillars                : array of String,
    guardrails             : array of String,
    includeDeveloperMemory : Boolean,
    jouleWizardJson        : LargeString
  ) returns {
    synthesisMode            : String;
    modelName                : String;
    warning                  : String;
    targetRuntime            : String;
    optimizedPromptMarkdown  : LargeString;
    optimizedPromptXml       : LargeString;
    jouleBundle              : {
      solutionType      : String;
      solutionTypeLabel : String;
      intentBuildPrompt : LargeString;
      runtimeConfigPack : {
        name                : String;
        identifier          : String;
        description         : LargeString;
        expertise           : LargeString;
        instructions        : LargeString;
        additionalContext   : LargeString;
        skillHookMcpSpec    : LargeString;
        routingLintWarnings : array of String;
      };
    };
    variables                : array of {
      name         : String;
      label        : String;
      defaultValue : String;
      description  : String;
    };
    rationales               : array of {
      category : String;
      title    : String;
      detail   : LargeString;
    };
    namingFixes              : array of {
      kind             : String;
      confidence       : String;
      matchedText      : String;
      replacementText  : String;
      firstMentionText : String;
      canonicalName    : String;
      requestId        : String;
      line             : Integer;
      column           : Integer;
      source           : String;
      applied          : Boolean;
    };
    concepts                 : array of {
      slug        : String;
      name        : String;
      description : LargeString;
      score       : Decimal;
      url         : String;
    };
    prerequisites            : array of {
      slug        : String;
      name        : String;
      description : LargeString;
      url         : String;
    };
    groundedFrom             : array of {
      slug        : String;
      title       : String;
      contentType : String;
      url         : String;
      score       : Decimal;
      summary     : LargeString;
    };
    qualityScore             : {
      total                     : Integer;
      grade                     : String;
      summary                   : String;
      terminologyHygiene        : Integer;
      knowledgeGrounding        : Integer;
      architecturalConstraints  : Integer;
      actionabilityAndVariables : Integer;
    };
    developerMemoriesApplied : Integer;
  };

  // #3664 — Per-user persistent ABAP Cloud Playground workspaces (shared across
  // VS Code ADT and /abap-playground/). All handlers resolve canonical Users.ID
  // via resolve-db-user.js (never req.user.id).
  @(requires: 'authenticated-user')
  function getAbapWorkspaceIdentity() returns {
    dbUserId : String;
    enabled  : Boolean;
  };

  @(requires: 'authenticated-user')
  function getMyAbapWorkspaceStats() returns {
    enabled                 : Boolean;
    ![exists]               : Boolean;
    revision                : Integer;
    fileCount               : Integer;
    maxFiles                : Integer;
    rawBytes                : Integer;
    maxRawBytes             : Integer;
    compressedBytes         : Integer;
    isCustomized            : Boolean;
    lastClient              : String;
    lastAccessedAt          : Timestamp;
    expiresAt               : Timestamp;
    expiryWarningSentAt     : Timestamp;
    warningDaysBeforeDelete : Integer;
    ttlDays                 : Integer;
    inWarningWindow         : Boolean;
    objectsJson             : LargeString;
  };

  @(requires: 'authenticated-user')
  function getMyAbapWorkspace() returns {
    enabled      : Boolean;
    ![exists]    : Boolean;
    revision     : Integer;
    starterId    : String;
    activeFile   : String;
    isCustomized : Boolean;
    lastClient   : String;
    expiresAt    : Timestamp;
    fileCount    : Integer;
    maxFiles     : Integer;
    rawBytes     : Integer;
    maxRawBytes  : Integer;
    debounceMs   : Integer;
    filesJson    : LargeString;
  };

  @(requires: 'authenticated-user')
  action saveMyAbapWorkspace(
    filesJson        : LargeString,
    expectedRevision : Integer,
    starterId        : String,
    activeFile       : String
  ) returns {
    ok                : Boolean;
    revision          : Integer;
    fileCount         : Integer;
    rawBytes          : Integer;
    compressedBytes   : Integer;
    isCustomized      : Boolean;
    expiresAt         : Timestamp;
    conflict          : Boolean;
    currentRevision   : Integer;
    lastClient        : String;
    ephemeralFallback : Boolean;
    errorCode         : String;
    message           : String;
  };

  @(requires: 'authenticated-user')
  action keepAliveMyAbapWorkspace() returns {
    ok                  : Boolean;
    expiresAt           : Timestamp;
    expiryWarningSentAt : Timestamp;
  };

  @(requires: 'authenticated-user')
  action resetMyAbapWorkspace() returns {
    ok        : Boolean;
    revision  : Integer;
    fileCount : Integer;
    rawBytes  : Integer;
    expiresAt : Timestamp;
    filesJson : LargeString;
  };
}
