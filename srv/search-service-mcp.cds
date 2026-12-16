using from './search-service';

// Phase 2 (#1105) — anonymous get_tutorial_step on SearchService.
// Published tutorial HTML is public content — no authentication required.
// Reuses the DeveloperService handler symbol (handleGetTutorialStep) so the
// fetch + slice logic lives in exactly one place.
extend service SearchService {

  /** Return a single published tutorial step in the requested `format`. No
      authentication required — published tutorial content is public. Shares
      the DeveloperService handler; the return shape is identical. Exactly one
      body is returned in `content`; `contentFormat` echoes which representation
      it is.
      @param slug        Lowercase canonical tutorial slug.
      @param stepNumber  1-indexed step number.
      @param format      'markdown' (default, token-efficient source markdown
                         matching /tutorials/<slug>.md) or 'html' (sliced HTML).
      @param variants    Optional JSON-encoded variant preference map, e.g.
                         `{"runtime":"java"}`. When the step contains OPTION
                         blocks tagged with a matching sync= key, only the
                         preferred variant's content is returned. Only applies
                         to format='markdown'. Unrecognised keys are ignored. */
  @(requires: 'any')
  function get_tutorial_step(slug: String, stepNumber: Integer, format: String, variants: String) returns {
    slug          : String;
    stepNumber    : Integer;
    stepTitle     : String;
    content       : String;
    contentFormat : String;
    textLength    : Integer;
    totalSteps    : Integer;
    // [tutorial-step-pacing] see srv/developer-service-mcp.cds.
    timeMinutes   : Integer;
    optional      : Boolean;
  };

  /** Search the public SAP community events catalog — CodeJams, Devtoberfest,
      TechEd, and user-group events. Anonymous: the same events shown on the
      homepage events band, but fully searchable and filterable. Returns events
      ordered by start date (soonest first).
      @param query        Free-text match on event title and description (case-insensitive).
      @param eventType    Optional filter: 'codejam' | 'teched' | 'devtoberfest' | 'usergroup'.
      @param region       Optional region: 'AMERICAS' | 'EMEA' | 'APJ' | 'VIRTUAL' | 'ALL' (default 'ALL').
      @param upcomingOnly When true (default), only events not yet ended. Set false to include past events.
      @param limit        Max results, [1, 50]. Default 20. */
  @(requires: 'any')
  function search_events(
    query        : String,
    eventType    : String,
    region       : String,
    upcomingOnly : Boolean,
    limit        : Integer
  ) returns array of {
    slug        : String;
    title       : String;
    eventType   : String;
    description : String;
    location    : String;
    region      : String;
    isVirtual   : Boolean;
    startDate   : Date;
    endDate     : Date;
    url         : String;
  };

  /** Search the public SAP TechEd 2026 session catalog. Anonymous: the same
      sessions shown on the /teched/ page, filterable by venue/track and
      free-text over title/abstract, ordered by scheduled start (soonest first).
      @param query  Free-text match on session title and abstract (case-insensitive).
      @param venue  Optional venue filter: 'BERLIN' | 'VIRTUAL'.
      @param track  Optional track filter (track slug, or a case-insensitive name substring).
      @param limit  Max results, [1, 50]. Default 20. */
  @(requires: 'any')
  function search_teched(
    query : String,
    venue : String,
    track : String,
    limit : Integer
  ) returns array of {
    slug           : String;
    title          : String;
    abstract       : String;
    venue          : String;
    track          : String;
    scheduledStart : Timestamp;
    room           : String;
    url            : String;
    speakers       : array of String;
  };

  /** Search the public external-channels catalog — SAP and community YouTube
      channels, blogs, podcasts, and feeds. Anonymous: the same published
      channels shown on the /channels directory, fully searchable and
      filterable. Only published channels with a working link are returned,
      ordered by category then name.
      @param query      Free-text match on channel name, purpose, and tags (case-insensitive).
      @param category   Optional exact-match filter on the channel category.
      @param platform   Optional exact-match filter on the channel platform (e.g. 'YouTube', 'Blog', 'Podcast').
      @param ownerScope Optional owner filter: 'sap' | 'community' | 'all' (default 'all').
      @param limit      Max results, [1, 50]. Default 20. */
  @(requires: 'any')
  function search_channels(
    query      : String,
    category   : String,
    platform   : String,
    ownerScope : String,
    limit      : Integer
  ) returns array of {
    name        : String;
    url         : String;
    purpose     : String;
    category    : String;
    subcategory : String;
    platform    : String;
    isSapOwned  : Boolean;
    ownerType   : String;
    ownerName   : String;
    status      : String;
    focusAreas  : array of String;
    tags        : array of String;
    slug        : String;
  };

  /** Public semantic/vector search over the SAP developer content corpus.
      Anonymous: the caller sends TEXT ONLY — the server embeds the query
      server-side and returns scored content references. It NEVER returns raw
      embedding vectors and NEVER accepts a caller-supplied vector. Off (503)
      unless ChatSettings.semanticSearchEnabled is set. Fails open ([]) on any
      retrieval error so a backfill gap never surfaces as an error to an agent.
      @param query    Free-text query. Empty → []. The server embeds this (with bidirectional old↔new SAP product name expansion).
      @param corpus   'tutorials' (default) | 'concepts' | 'external' | 'teched' | 'naming' | 'all'.
      @param topK     Max results, clamped [1, 50]. Default ChatSettings.embeddingTopK (5).
      @param minScore Cosine floor; rows below are dropped. Default ChatSettings.embeddingMinScore (0.25). */
  @(requires: 'any')
  function semantic_search(
    query    : String,
    corpus   : String,
    topK     : Integer,
    minScore : Decimal
  ) returns array of {
    slug        : String;
    title       : String;
    stepNumber  : Integer;
    snippet     : String;
    score       : Decimal;
    url         : String;
    contentType : String;
  };

  /** Look up official SAP product, service, technology, or AI agent terminology
      from the SAP Naming Center catalog. Resolves current canonical names,
      approved abbreviations, public definitions, and historical renames ("formerly
      known as") even when queried by an outdated or unapproved name (e.g. "SAP CPI",
      "SAP CAP", "SAP Joule"). Anonymous & public: returns ONLY public-safe
      terminology fields (never internal author-only brand guidance).
      @param query  Product name, abbreviation, or legacy term to look up.
      @param limit  Max results, [1, 50]. Default 10. */
  @(requires: 'any')
  function lookup_sap_term(
    query : String,
    limit : Integer
  ) returns array of {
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
    matchReason          : String;
    score                : Integer;
  };

  /** Analyze and ground a rough SAP developer prompt against the SAP Naming Center,
      Tranches 1 & 2 approved renames, SAP Developer Knowledge Graph concepts &
      prerequisites, and published developers.sap.com tutorials/missions (#3477).
      Anonymous & 0 LLM tokens: ideal for IDE coding agents (Claude Code, Cursor,
      Cline, Copilot, SAP BAS) that want authoritative SAP naming fixes, Clean Core
      constraints, verified tutorial citations, and a structured Markdown/XML or
      Joule Studio blueprint without login friction.
      @param prompt            Rough developer prompt (1-8,000 chars; secrets redacted).
      @param targetRuntime     Optional: 'coding-agent' (default) | 'joule-studio' | 'architecture-qa'.
      @param domains           Optional SAP domain IDs (e.g. ['finance','cx']). Auto-detected if omitted.
      @param pillars           Optional SAP tech pillar IDs (e.g. ['cap-node','ui5-fe']). Auto-detected if omitted.
      @param guardrails        Optional governance guardrails (e.g. ['clean-core-tier1','btp-destination-pp','cap-security']).
      @param jouleSolutionType Optional when targetRuntime='joule-studio': 'joule-skill' | 'ai-agent' | 'agent-extension' | 'n8n-workflow'. */
  @(requires: 'any')
  function analyze_and_ground_sap_prompt(
    prompt            : LargeString,
    targetRuntime     : String,
    domains           : array of String,
    pillars           : array of String,
    guardrails        : array of String,
    jouleSolutionType : String
  ) returns {
    targetRuntime             : String;
    synthesisMode             : String;
    namingFixes               : array of {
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
    detectedFacets            : {
      domains               : array of String;
      pillars               : array of String;
      recommendedGuardrails : array of String;
    };
    appliedFacets             : {
      domains    : array of String;
      pillars    : array of String;
      guardrails : array of String;
    };
    concepts                  : array of {
      slug        : String;
      name        : String;
      description : LargeString;
      score       : Decimal;
      url         : String;
    };
    prerequisites             : array of {
      slug        : String;
      name        : String;
      description : LargeString;
      url         : String;
    };
    groundedFrom              : array of {
      slug        : String;
      title       : String;
      contentType : String;
      url         : String;
      score       : Decimal;
      summary     : LargeString;
    };
    structuredBlueprintMarkdown : LargeString;
    structuredBlueprintXml      : LargeString;
    jouleBundle                 : {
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
    variables                 : array of {
      name         : String;
      label        : String;
      defaultValue : String;
      description  : String;
    };
    rationales                : array of {
      category : String;
      title    : String;
      detail   : LargeString;
    };
    qualityScore              : {
      total                     : Integer;
      grade                     : String;
      summary                   : String;
      terminologyHygiene        : Integer;
      knowledgeGrounding        : Integer;
      architecturalConstraints  : Integer;
      actionabilityAndVariables : Integer;
    };
  };
}
