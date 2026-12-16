using { com.sap.developers.ims as ims } from '../db/schema';
using from './developer-service';

// Phase 2 (#1105) — authenticated MCP curated tools. Doc-comments become MCP
// tool descriptions; every function is @requires:'authenticated-user' so CAP
// enforces before the @cap-js/mcp adapter dispatches (works identically for
// JWT and PAT auth because req.user is populated identically upstream).
extend service DeveloperService {

  /** List the signed-in user's tutorials. Filter by status: 'in_progress',
      'completed', or 'all' (default). Limit clamped to 50.
      @param status  One of 'in_progress' | 'completed' | 'all'.
      @param limit   Max results, [1, 50]. Default 20. */
  @(requires: 'authenticated-user')
  function get_my_tutorials(status: String, limit: Integer) returns array of {
    slug           : String;
    title          : String;
    status         : String;
    completedSteps : array of Integer;
    totalSteps     : Integer;
    lastActivityAt : Timestamp;
    attemptNumber  : Integer;
  };

  /** List the signed-in user's missions with progress rollup. Filter by
      status: 'in_progress', 'completed', 'not_started', 'all' (default).
      @param status  One of 'in_progress' | 'completed' | 'not_started' | 'all'.
      @param limit   Max results, [1, 50]. Default 10. */
  @(requires: 'authenticated-user')
  function get_my_missions(status: String, limit: Integer) returns array of {
    slug             : String;
    title            : String;
    status           : String;
    completedCount   : Integer;
    totalCount       : Integer;
    nextTutorialSlug : String;
  };

  /** List the signed-in user's events. 'upcoming' shows future events,
      'past' shows completed events, 'registered' shows events the user is
      registered for.
      @param when   One of 'upcoming' | 'past' | 'registered'.
      @param limit  Max results, [1, 50]. Default 20. */
  @(requires: 'authenticated-user')
  function get_my_events(when: String, limit: Integer) returns array of {
    slug       : String;
    name       : String;
    eventType  : String;
    startDate  : Timestamp;
    endDate    : Timestamp;
    registered : Boolean;
  };

  /** Return the set of step numbers the signed-in user has completed on the
      given tutorial, plus attempt number and last activity timestamp.
      Empty array + attemptNumber=1 for tutorials the user has never started.
      @param slug  Lowercase canonical tutorial slug. */
  @(requires: 'authenticated-user')
  function get_my_completed_steps(slug: String) returns {
    slug           : String;
    completedSteps : array of Integer;
    attemptNumber  : Integer;
    lastActivityAt : Timestamp;
  };

  /** Return a single tutorial step in the requested `format`. Enables LLMs to
      fetch the exact step the user is asking about instead of the whole
      tutorial body. Exactly one body is returned in `content`; `contentFormat`
      echoes which representation it is.
      @param slug        Lowercase canonical tutorial slug.
      @param stepNumber  1-indexed step number.
      @param format      'markdown' (default, token-efficient source markdown
                         matching /tutorials/<slug>.md) or 'html' (sliced HTML).
      @param variants    Optional JSON-encoded variant preference map, e.g.
                         `{"runtime":"java"}`. When the step contains OPTION
                         blocks tagged with a matching sync= key, only the
                         preferred variant's content is returned. Only applies
                         to format='markdown'. Unrecognised keys are ignored. */
  @(requires: 'authenticated-user')
  function get_tutorial_step(slug: String, stepNumber: Integer, format: String, variants: String) returns {
    slug          : String;
    stepNumber    : Integer;
    stepTitle     : String;
    content       : String;
    contentFormat : String;
    textLength    : Integer;
    totalSteps    : Integer;
    // [tutorial-step-pacing] Present only when the step's heading declared
    // `{time=… optional}` and format='markdown'. Absent (not 0/false) on
    // plain steps and on format='html' (not yet threaded through the HTML
    // slicer — see packages/mcp/tutorial-step-slicer.js).
    timeMinutes   : Integer;
    optional      : Boolean;
  };

  /** Mark a step of a tutorial as completed for the signed-in user.
      Idempotent: re-completing an already-completed step is a no-op.
      PAT callers must carry write scope; JWT/OAuth (browser) callers are
      always allowed.
      @param slug        Lowercase canonical tutorial slug.
      @param stepNumber  1-indexed step number. */
  @(requires: 'authenticated-user')
  action complete_step(slug: String, stepNumber: Integer) returns {
    completedSteps : array of Integer;
    points         : Integer;
  };

  /** Reset the signed-in user's progress on a tutorial. Supersedes the
      current attempt and starts a fresh one; emits a TutorialProgressReset
      audit event with the old attempt's metadata and a nullable tokenSource
      field ('pat' | null) so admins can distinguish MCP-driven from
      browser-driven resets.
      PAT callers must carry write scope; JWT/OAuth (browser) callers are
      always allowed.
      @param slug  Lowercase canonical tutorial slug. */
  @(requires: 'authenticated-user')
  action reset_tutorial_progress(slug: String) returns {
    newAttemptNumber           : Integer;
    previousAttemptCompletedAt : DateTime;
    supersededRecordCount      : Integer;
  };

  // Phase 4 (#3373) — Author-scoped MCP tools on DeveloperService (/mcp-auth/api & /mcp-pat/api)

  /** List the tutorials authored or owned by the signed-in user, including
      review-freshness metadata (`daysSinceReview`, `needsReview` when >= 120
      days or never reviewed) and source repository name.
      @param filter  One of 'all' (default) | 'needs_review'.
      @param limit   Max results, [1, 100]. Default 50. */
  @(requires: 'authenticated-user')
  function get_my_owned_tutorials(filter: String, limit: Integer) returns array of {
    ID              : UUID;
    slug            : String;
    title           : String;
    status          : String;
    primaryTag      : String;
    repositoryName  : String;
    reviewedDate    : Timestamp;
    daysSinceReview : Integer;
    needsReview     : Boolean;
  };

  /** Return learner feedback ratings and comments for a tutorial owned by the
      signed-in author. Rejects with 403 if the caller does not own the tutorial.
      @param slug   Lowercase canonical tutorial slug.
      @param limit  Max feedback items, [1, 50]. Default 20. */
  @(requires: 'authenticated-user')
  function get_my_tutorial_feedback(slug: String, limit: Integer) returns array of {
    ID                : UUID;
    tutorialSlug      : String;
    submittedAt       : Timestamp;
    npsScore          : Integer;
    ratingUseCase     : Integer;
    ratingRelevance   : Integer;
    ratingDuration    : Integer;
    ratingStructure   : Integer;
    ratingInteresting : Integer;
    ratingVisuals     : Integer;
    comment           : String;
    isIrrelevant      : Boolean;
    irrelevantReason  : String;
  };

  /** Check whether a tutorial slug is available (not already in use) before
      creating a new tutorial.
      @param slug  Candidate tutorial slug (case-insensitive). */
  @(requires: 'authenticated-user')
  function check_slug_available(slug: String) returns {
    slug      : String;
    available : Boolean;
  };

  /** Search the canonical SAP Tutorials tag taxonomy for valid `primary_tag`
      and `tags` frontmatter values.
      @param query  Free-text substring to match against tag name, label, titlePath, or mdFormat.
      @param limit  Max results, [1, 50]. Default 20. */
  @(requires: 'authenticated-user')
  function search_taxonomy_tags(query: String, limit: Integer) returns array of {
    name      : String;
    label     : String;
    titlePath : String;
    mdFormat  : String;
  };

  // #3476 — Joule Memory (Individual Developer Profile Memory) curated MCP tools

  /** Return the signed-in developer's Joule Memory profile, including settings
      (memoryEnabled, autoCaptureEnabled), capacity (count, maxMemories), and
      active atomic memory items. Optionally filter by category.
      @param category  Optional filter: 'tech_stack' | 'environment_tooling' | 'response_preferences' | 'learning_goals'. */
  @(requires: 'authenticated-user')
  function get_my_memories(category: String) returns {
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

  /** Create, update, delete, or clear the signed-in developer's Joule Memory items.
      All writes run through enterprise secret/PII/prompt-injection guardrails and
      conflict deduplication. PAT callers must carry write scope; JWT/OAuth callers
      are always allowed. Returns 503 when Joule Memory is disabled platform-wide.
      @param action    One of 'create' | 'update' | 'delete' | 'clear_all'.
      @param category  One of 'tech_stack' | 'environment_tooling' | 'response_preferences' | 'learning_goals' (required for create; optional for update).
      @param content   Concise 3rd-person plain-text fact (3-240 chars, no secrets/PII/URLs). Required for create; optional for update.
      @param memoryId  UUID of an existing memory (required for update and delete). */
  @(requires: 'authenticated-user')
  action manage_my_memories(action: String, category: String, content: String, memoryId: UUID) returns {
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

  // #3477 Step 5 — Authenticated Full AI Prompt Optimizer MCP tool (/mcp-pat/api & /mcp-auth/api).
  // Performs ZERO database mutations, so both `read` and `write` PAT scopes (as well as
  // JWT/IAS OAuth tokens) are allowed, bounded by the 30 req/hr/user rate limit.

  /** Synthesize an authoritative, SAP-grounded, Clean-Core-compliant prompt using
      SAP Naming Center, SAP Developer Knowledge Graph, verified developers.sap.com
      tutorials/missions, optional saved Developer Memory (#3476), forced tool-call
      AI synthesis, and deterministic post-verification (zero hallucinated URLs,
      auto-fixed deprecated terms, 0-100 quality score). Both `read` and `write`
      PAT scopes are accepted because zero DB rows are mutated.
      @param prompt                 Rough developer prompt (1-8,000 chars; secrets redacted).
      @param targetRuntime          'coding-agent' (default) | 'joule-studio' | 'architecture-qa'.
      @param domains                Optional SAP domain IDs (e.g. ['finance','cx']).
      @param pillars                Optional SAP tech pillar IDs (e.g. ['cap-node','ui5-fe']).
      @param guardrails             Optional guardrails (['clean-core-tier1','btp-destination-pp','cap-security','multitenancy-mtx']).
      @param includeDeveloperMemory When true and Joule Memory is enabled, inject saved stack preferences.
      @param jouleWizardJson        Optional JSON string of 4-step Joule Studio Wizard specification. */
  @(requires: 'authenticated-user')
  action optimize_sap_prompt(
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
}
