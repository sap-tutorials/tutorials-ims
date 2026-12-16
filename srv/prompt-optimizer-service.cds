// srv/prompt-optimizer-service.cds
// SAP Developers Prompt Optimizer CAP Service (#3477).
// Dual-tier access:
//   - Anonymous (0 LLM tokens, IP-rate-limited): session(), catalog(), analyze()
//   - Authenticated (XSUAA, 30/hr/user):         optimize()
//
// Service-level `@requires: 'any'` is required because `.cdsrc.json` sets
// `restrict_all_services: false` on xsuaa profiles; `optimize()` enforces the
// stricter `@(requires: 'authenticated-user')` gate on its own declaration.

@requires: 'any'
@path    : '/prompt-optimizer-api'
@protocol: ['odata']
service PromptOptimizerService {

  type NamingDiagnostic {
    kind             : String;
    confidence       : String;
    matchedText      : String;
    replacementText  : String;
    firstMentionText : String;
    canonicalName    : String;
    requestId        : String;
    line             : Integer;
    column           : Integer;
    endLine          : Integer;
    endColumn        : Integer;
    startOffset      : Integer;
    endOffset        : Integer;
    source           : String;
    applied          : Boolean;
  }

  type GroundedConcept {
    slug        : String;
    name        : String;
    category    : String;
    description : LargeString;
    score       : Decimal;
    url         : String;
  }

  type PrerequisiteConcept {
    slug        : String;
    name        : String;
    category    : String;
    description : LargeString;
    url         : String;
  }

  type GroundedCitation {
    slug        : String;
    title       : String;
    contentType : String;
    url         : String;
    score       : Decimal;
    summary     : LargeString;
  }

  type PromptVariable {
    name         : String;
    label        : String;
    defaultValue : String;
    description  : String;
  }

  type PromptRationale {
    category : String;
    title    : String;
    detail   : LargeString;
  }

  type RedactionNotice {
    id    : String;
    label : String;
    count : Integer;
  }

  type PromptSections {
    contextAndArchitecture   : LargeString;
    sapNamingAndGrounding    : LargeString;
    technicalConstraints     : LargeString;
    deliverables             : LargeString;
    verificationAndEdgeCases : LargeString;
  }

  type JouleRuntimeConfigPack {
    name                : String;
    identifier          : String;
    description         : LargeString;
    expertise           : LargeString;
    instructions        : LargeString;
    additionalContext   : LargeString;
    skillHookMcpSpec    : LargeString;
    routingLintWarnings : array of String;
  }

  type JouleOutputBundle {
    solutionType      : String;
    solutionTypeLabel : String;
    intentBuildPrompt : LargeString;
    runtimeConfigPack : JouleRuntimeConfigPack;
  }

  type QualityScoreBreakdown {
    total                     : Integer;
    grade                     : String;
    summary                   : String;
    terminologyHygiene        : Integer;
    knowledgeGrounding        : Integer;
    architecturalConstraints  : Integer;
    actionabilityAndVariables : Integer;
  }

  type DetectedFacetSet {
    domains               : array of String;
    pillars               : array of String;
    recommendedGuardrails : array of String;
  }

  type AppliedFacetSet {
    domains    : array of String;
    pillars    : array of String;
    guardrails : array of String;
  }

  type VerificationReport {
    postLlmNamingAutoFixes    : Integer;
    strippedHallucinatedSlugs : array of String;
    survivingHighDiagnostics  : Integer;
    retrievalMode             : String;
  }

  type PromptOptimizationResult {
    synthesisMode            : String;
    modelName                : String;
    warning                  : String;
    targetRuntime            : String;
    sanitizedPrompt          : LargeString;
    correctedPrompt          : LargeString;
    optimizedPromptMarkdown  : LargeString;
    optimizedPromptXml       : LargeString;
    sections                 : PromptSections;
    jouleBundle              : JouleOutputBundle;
    variables                : array of PromptVariable;
    rationales               : array of PromptRationale;
    namingFixes              : array of NamingDiagnostic;
    concepts                 : array of GroundedConcept;
    prerequisites            : array of PrerequisiteConcept;
    groundedFrom             : array of GroundedCitation;
    redactions               : array of RedactionNotice;
    detectedFacets           : DetectedFacetSet;
    appliedFacets            : AppliedFacetSet;
    qualityScore             : QualityScoreBreakdown;
    verification             : VerificationReport;
    developerMemoriesApplied : Integer;
  }

  type SessionInfo {
    featureEnabled        : Boolean;
    authenticated         : Boolean;
    aiSynthesisAvailable  : Boolean;
    memoryAvailable       : Boolean;
    memoryPlatformEnabled : Boolean;
    userId                : String;
    analyzeLimitPerMin    : Integer;
    optimizeLimitPerHour  : Integer;
  }

  type FacetOption {
    id          : String;
    label       : String;
    shortLabel  : String;
    description : String;
  }

  type StarterLiveRef {
    slug        : String;
    title       : String;
    url         : String;
    contentType : String;
  }

  type StarterTemplate {
    id             : String;
    title          : String;
    category       : String;
    targetRuntime  : String;
    domains        : array of String;
    pillars        : array of String;
    guardrails     : array of String;
    prompt         : LargeString;
    jouleWizardJson: LargeString;
    liveReferences : array of StarterLiveRef;
  }

  type CatalogResponse {
    runtimes           : array of FacetOption;
    domains            : array of FacetOption;
    pillars            : array of FacetOption;
    guardrails         : array of FacetOption;
    jouleSolutionTypes : array of FacetOption;
    starters           : array of StarterTemplate;
  }

  /** Silent session probe — anonymous-safe, never triggers XSUAA login interstitial. */
  @(requires: 'any')
  function session() returns SessionInfo;

  /** Public taxonomy facets & live-hydrated Starter Prompt Gallery. */
  @(requires: 'any')
  function catalog() returns CatalogResponse;

  /** Anonymous Stage 1-3 + Deterministic Blueprint + Stage 5 Scorer (0 LLM tokens). */
  @(requires: 'any')
  action analyze(
    prompt            : LargeString,
    targetRuntime     : String,
    domains           : array of String,
    pillars           : array of String,
    guardrails        : array of String,
    jouleSolutionType : String,
    jouleWizardJson   : LargeString
  ) returns PromptOptimizationResult;

  /** Authenticated AI Synthesis Tier (XSUAA, 30 req/hr/user, forced tool-call + post-verifier). */
  @(requires: 'authenticated-user')
  action optimize(
    prompt                 : LargeString,
    targetRuntime          : String,
    domains                : array of String,
    pillars                : array of String,
    guardrails             : array of String,
    includeDeveloperMemory : Boolean,
    jouleSolutionType      : String,
    jouleWizardJson        : LargeString
  ) returns PromptOptimizationResult;
}
