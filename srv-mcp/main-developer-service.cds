// srv-mcp/main-developer-service.cds
//
// Remote API spec for the main tutorials-srv DeveloperService.
// Defines ONLY the two *For actions that srv-mcp uses for its write-forward
// path. Named MainDeveloperService (not DeveloperService) to avoid the
// "Duplicate definition of DeveloperService" build error when both
// srv-mcp/developer-service.cds and this file are in the build tree.
//
// (#1105 C1 — internal service-to-service write path)

service MainDeveloperService @(path: '/api') {

  // #1105 C1 — internal write action for step completion.
  // Called by srv-mcp with a client_credentials token from tutorials-xsuaa
  // and actingSapId = the developer's JWT user_uuid (resolved from the MCP token).
  @(requires: 'InternalWrite')
  action completeStepFor(actingSapId : String, slug : String, stepNumber : Integer) returns {
    completedSteps : array of Integer;
    points         : Integer;
  };

  // #1105 C1 — internal write action for progress reset.
  @(requires: 'InternalWrite')
  action resetTutorialProgressFor(actingSapId : String, slug : String) returns {
    newAttemptNumber           : Integer;
    previousAttemptCompletedAt : DateTime;
    supersededRecordCount      : Integer;
  };

  // #3476 / #1105 C1 — internal write action for Joule Memory mutations.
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

  // #3477 Step 5 — internal service-to-service forward action for Prompt Optimizer AI synthesis.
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
}
