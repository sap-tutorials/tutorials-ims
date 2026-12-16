import { csrfFetch } from './csrf-fetch';

export type TargetRuntime = 'coding-agent' | 'joule-studio' | 'architecture-qa';
export type JouleSolutionType = 'joule-skill' | 'ai-agent' | 'agent-extension' | 'n8n-workflow';

export interface NamingDiagnostic {
  kind: string;
  confidence: string;
  matchedText: string;
  replacementText: string;
  firstMentionText: string;
  canonicalName: string;
  requestId: string | null;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  startOffset: number;
  endOffset: number;
  source: string;
  applied?: boolean;
}

export interface GroundedConcept {
  slug: string;
  name: string;
  category: string | null;
  description: string | null;
  score: number;
  url: string;
}

export interface PrerequisiteConcept {
  slug: string;
  name: string;
  category: string | null;
  description: string | null;
  url: string;
}

export interface GroundedCitation {
  slug: string;
  title: string;
  contentType: string;
  url: string;
  score: number;
  summary: string | null;
}

export interface PromptVariable {
  name: string;
  label: string;
  defaultValue: string;
  description: string;
}

export interface PromptRationale {
  category: 'NAMING_FIX' | 'KG_PREREQUISITE' | 'CLEAN_CORE_GUARDRAIL' | 'RUNTIME_CONVENTION' | 'JOULE_ROUTING' | string;
  title: string;
  detail: string;
}

export interface RedactionNotice {
  id: string;
  label: string;
  count: number;
}

export interface PromptSections {
  contextAndArchitecture: string;
  sapNamingAndGrounding: string;
  technicalConstraints: string;
  deliverables: string;
  verificationAndEdgeCases: string;
}

export interface JouleRuntimeConfigPack {
  name: string;
  identifier: string;
  description: string;
  expertise: string;
  instructions: string;
  additionalContext: string;
  skillHookMcpSpec: string;
  routingLintWarnings: string[];
}

export interface JouleOutputBundle {
  solutionType: JouleSolutionType;
  solutionTypeLabel: string;
  intentBuildPrompt: string;
  runtimeConfigPack: JouleRuntimeConfigPack;
}

export interface QualityScoreBreakdown {
  total: number;
  grade: 'A' | 'B' | 'C' | 'D' | string;
  summary: string;
  terminologyHygiene: number;
  knowledgeGrounding: number;
  architecturalConstraints: number;
  actionabilityAndVariables: number;
}

export interface PromptOptimizationResult {
  synthesisMode: 'blueprint' | 'ai' | 'blueprint-fallback' | string;
  modelName: string | null;
  warning: string | null;
  targetRuntime: TargetRuntime;
  sanitizedPrompt: string;
  correctedPrompt: string;
  optimizedPromptMarkdown: string;
  optimizedPromptXml: string;
  sections: PromptSections;
  jouleBundle: JouleOutputBundle | null;
  variables: PromptVariable[];
  rationales: PromptRationale[];
  namingFixes: NamingDiagnostic[];
  concepts: GroundedConcept[];
  prerequisites: PrerequisiteConcept[];
  groundedFrom: GroundedCitation[];
  redactions: RedactionNotice[];
  detectedFacets: {
    domains: string[];
    pillars: string[];
    recommendedGuardrails: string[];
  };
  appliedFacets: {
    domains: string[];
    pillars: string[];
    guardrails: string[];
  };
  qualityScore: QualityScoreBreakdown;
  verification: {
    postLlmNamingAutoFixes: number;
    strippedHallucinatedSlugs: string[];
    survivingHighDiagnostics: number;
    retrievalMode: string;
  };
  developerMemoriesApplied: number;
}

export interface SessionInfo {
  featureEnabled: boolean;
  authenticated: boolean;
  aiSynthesisAvailable: boolean;
  memoryAvailable: boolean;
  memoryPlatformEnabled?: boolean;
  userId: string | null;
  analyzeLimitPerMin: number;
  optimizeLimitPerHour: number;
}

export interface FacetOption {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
}

export interface StarterLiveRef {
  slug: string;
  title: string;
  url: string;
  contentType: string;
}

export interface StarterTemplate {
  id: string;
  title: string;
  category: string;
  targetRuntime: TargetRuntime;
  domains: string[];
  pillars: string[];
  guardrails: string[];
  prompt: string;
  jouleWizardJson: string | null;
  liveReferences: StarterLiveRef[];
}

export interface CatalogResponse {
  runtimes: FacetOption[];
  domains: FacetOption[];
  pillars: FacetOption[];
  guardrails: FacetOption[];
  jouleSolutionTypes: FacetOption[];
  starters: StarterTemplate[];
}

export interface JouleWizardSpec {
  solutionType: JouleSolutionType;
  solutionName: string;
  identifier: string;
  businessOutcome: string;
  referenceDomain: string;
  targetPersona: string;
  standardAgentName: string;
  positiveTriggers: string[];
  negativeIntents: string[];
  tools: string[];
  groundingSource: 'sap-btp-document-grounding' | 'hana-kg-vector' | 'none';
  authMode: 'principal-propagation' | 'technical-user';
  destinationVar: string;
  requireInputValidation: boolean;
  hitlEnabled: boolean;
  hitlThreshold: string;
  prePostHooks: string;
  outputFormat: string;
}

export interface AnalyzeRequestPayload {
  prompt: string;
  targetRuntime: TargetRuntime;
  domains: string[];
  pillars: string[];
  guardrails: string[];
  jouleSolutionType?: JouleSolutionType;
  jouleWizardJson?: string;
}

export interface OptimizeRequestPayload extends AnalyzeRequestPayload {
  includeDeveloperMemory?: boolean;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (ct.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: { message?: string } | string };
        if (typeof body?.error === 'string') msg = body.error;
        else if (body?.error?.message) msg = body.error.message;
      } catch {
        // fallback to status message
      }
    }
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  if (!ct.includes('application/json')) {
    throw new Error('Unexpected non-JSON response (sign-in may be required).');
  }
  return (await res.json()) as T;
}

/**
 * Probe /auth/user first (AppRouter-safe, never redirects) and combine with
 * /prompt-optimizer-api/session() so anonymous visitors never hit an XSUAA interstitial.
 */
export async function fetchSession(): Promise<SessionInfo> {
  let authUser: { authenticated?: boolean; id?: string; email?: string } | null = null;
  try {
    const authRes = await fetch('/auth/user', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (authRes.ok && (authRes.headers.get('content-type') || '').includes('application/json')) {
      authUser = (await authRes.json()) as { authenticated?: boolean; id?: string; email?: string };
    }
  } catch {
    authUser = null;
  }

  const sessRes = await fetch('/prompt-optimizer-api/session()', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const sess = await parseJsonOrThrow<SessionInfo>(sessRes);
  const authenticated = Boolean(sess.authenticated || authUser?.authenticated);

  return {
    ...sess,
    authenticated,
    aiSynthesisAvailable: Boolean(sess.featureEnabled && authenticated),
    memoryAvailable: Boolean(sess.featureEnabled && authenticated && (sess.memoryAvailable || sess.memoryPlatformEnabled)),
    userId: sess.userId ?? authUser?.email ?? authUser?.id ?? null,
  };
}

export async function fetchCatalog(): Promise<CatalogResponse> {
  const res = await fetch('/prompt-optimizer-api/catalog()', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  return parseJsonOrThrow<CatalogResponse>(res);
}

export async function analyzePrompt(payload: AnalyzeRequestPayload): Promise<PromptOptimizationResult> {
  // csrf-exempt-anon: /prompt-optimizer-api/analyze — authenticationType: "none" route (0 LLM tokens);
  // using csrfFetch here would hit GET /auth/user (401 for anon) and force an XSUAA login redirect.
  const res = await fetch('/prompt-optimizer-api/analyze', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<PromptOptimizationResult>(res);
}

export async function optimizePrompt(payload: OptimizeRequestPayload): Promise<PromptOptimizationResult> {
  const res = await csrfFetch('/prompt-optimizer-api/optimize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<PromptOptimizationResult>(res);
}
