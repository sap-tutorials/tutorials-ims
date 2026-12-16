// srv/lib/prompt-optimizer/constants.js
// Canonical taxonomy, facet definitions, guardrails, target runtimes,
// Joule Studio solution types, and public naming visibility boundaries (#3477).

export const MAX_PROMPT_LENGTH = 8000;
export const ANALYZE_RATE_LIMIT_PER_MIN = 30;
export const OPTIMIZE_RATE_LIMIT_PER_HOUR = 30;

export const TARGET_RUNTIMES = Object.freeze([
  {
    id: 'coding-agent',
    label: 'AI Coding Agent',
    shortLabel: 'Coding Agent',
    description: 'Implementation-ready prompts for Claude Code, Cline, GitHub Copilot, and SAP Business Application Studio / Joule for Developers.',
  },
  {
    id: 'joule-studio',
    label: 'Joule Studio',
    shortLabel: 'Joule Studio',
    description: 'Dedicated 4-step intent-based guided workflow producing both a Joule Work / <> Develop Build Prompt and a Copy-Ready Runtime Agent & Skill Configuration Pack.',
  },
  {
    id: 'architecture-qa',
    label: 'SAP Architecture Q&A',
    shortLabel: 'Architecture Q&A',
    description: 'Constraint-bound technical design, Clean Core review, and SAP architecture decision prompts.',
  },
]);

export const VALID_RUNTIME_IDS = new Set(TARGET_RUNTIMES.map((r) => r.id));

export const SAP_DOMAINS = Object.freeze([
  { id: 'finance', label: 'Finance (SAP S/4HANA FI/CO)', keywords: ['finance', 'fi/co', 'invoice', 'ap ', 'ar ', 'general ledger', 'journal entry', 'cost center', 'payment', 'accounting', 'collection', 'treasury'] },
  { id: 'procurement', label: 'Procurement & Spend (SAP Ariba)', keywords: ['procurement', 'ariba', 'purchase order', 'requisition', 'supplier', 'vendor', 'sourcing', 'spend', 'contract'] },
  { id: 'supply-chain', label: 'Supply Chain & Manufacturing (EAM)', keywords: ['supply chain', 'manufacturing', 'inventory', 'warehouse', 'ewm', 'plant maintenance', 'eam', 'logistics', 'shortage', 'delivery', 'material', 'mrp', 'production'] },
  { id: 'hcm', label: 'HCM (SAP SuccessFactors)', keywords: ['hcm', 'successfactors', 'employee', 'payroll', 'onboarding', 'recruiting', 'leave request', 'hr ', 'workforce', 'talent'] },
  { id: 'cx', label: 'Sales & Customer Experience (CX)', keywords: ['sales order', 'business partner', 'crm', 'customer experience', 'cx', 'quote', 'opportunity', 'service cloud', 'commerce', 'lead'] },
  { id: 'core-btp', label: 'Cross-Industry / Core SAP BTP', keywords: ['btp', 'cloud foundry', 'kyma', 'subaccount', 'destination', 'xsuaa', 'ias', 'identity', 'event mesh', 'mta', 'cross-industry'] },
]);

export const TECH_PILLARS = Object.freeze([
  { id: 'cap-node', label: 'SAP CAP (Node.js)', canonicalName: 'SAP Cloud Application Programming Model (CAP) — Node.js', keywords: ['cap', 'cds', '@sap/cds', 'cds.ql', 'node.js', 'nodejs', 'service.cds', 'schema.cds', 'cds watch', 'cds build'] },
  { id: 'cap-java', label: 'SAP CAP (Java)', canonicalName: 'SAP Cloud Application Programming Model (CAP) — Java', keywords: ['cap java', 'cds4j', 'spring boot', 'com.sap.cds', 'maven', 'java cap'] },
  { id: 'abap-rap', label: 'ABAP Cloud & RAP', canonicalName: 'ABAP Cloud & ABAP RESTful Application Programming Model (RAP)', keywords: ['abap', 'rap', 'behavior definition', 'bdef', 'cds view', 'abap sql', 'open sql', 'bapi', 'clean core', 'tier 1', 'tier-1', 'steampunk', 's/4hana cloud'] },
  { id: 'ui5-fe', label: 'SAPUI5 & Fiori Elements', canonicalName: 'SAPUI5 & SAP Fiori Elements', keywords: ['fiori', 'sapui5', 'ui5', 'list report', 'object page', 'odata v4', 'manifest.json', 'annotations', 'fiori elements'] },
  { id: 'ui5-wc-react', label: 'UI5 Web Components for React', canonicalName: 'UI5 Web Components for React', keywords: ['ui5 web components', '@ui5/webcomponents', 'webcomponents-react', 'react', 'horizon'] },
  { id: 'hana-kg', label: 'SAP HANA Cloud, Vector & KG', canonicalName: 'SAP HANA Cloud Vector Engine & Knowledge Graph Engine', keywords: ['hana', 'vector', 'knowledge graph', 'sparql', 'real_vector', 'cosine_similarity', 'hdi', 'hdbmigrationtable', 'ontology', 'rdf', 'turtle'] },
  { id: 'integration-suite', label: 'SAP Integration Suite', canonicalName: 'SAP Integration Suite', keywords: ['integration suite', 'iflow', 'cpi', 'api management', 'event mesh', 'cloud integration', 'process orchestration', 'xi/pi'] },
  { id: 'sbpa', label: 'SAP Build Process Automation', canonicalName: 'SAP Build Process Automation', keywords: ['build process automation', 'sbpa', 'workflow', 'task center', 'approval process', 'build action', 'build lobby'] },
  { id: 'ai-core', label: 'SAP AI Core & GenAI Hub', canonicalName: 'SAP AI Core & Generative AI Hub', keywords: ['ai core', 'generative ai hub', 'genai hub', 'orchestrationclient', '@sap-ai-sdk', 'llm', 'embedding', 'rag', 'document grounding'] },
  { id: 'joule-studio', label: 'SAP Joule Studio', canonicalName: 'SAP Joule Studio', keywords: ['joule', 'joule studio', 'joule skill', 'ai agent', 'agent extension', 'n8n', 'joule work', 'intent statement', 'mcp server'] },
]);

export const GOVERNANCE_GUARDRAILS = Object.freeze([
  {
    id: 'clean-core-tier1',
    label: 'Clean Core: Tier-1 Released APIs & CDS Views',
    shortLabel: 'Clean Core Tier-1',
    rule: 'Use only Tier-1 released SAP APIs, released CDS views, and public SDKs; forbid direct standard table selects, classic user-exits/modifications, and unpublished @sap/* internals.',
    autoTriggers: ['abap-rap', 'finance', 'procurement', 'supply-chain', 'cx'],
  },
  {
    id: 'btp-destination-pp',
    label: 'SAP BTP Destination & Principal Propagation',
    shortLabel: 'Destination + Principal Prop',
    rule: 'Never hardcode SAP system URLs, API keys, or credentials; route all backend connectivity through SAP BTP Destination Service with OAuth2/SAML Principal Propagation where user context applies.',
    autoTriggers: ['cap-node', 'cap-java', 'integration-suite', 'joule-studio', 'sbpa', 'core-btp'],
  },
  {
    id: 'cap-security',
    label: 'CAP Security (cds.ql, @requires/@restrict, XSUAA/IAS)',
    shortLabel: 'CAP Security',
    rule: 'Use parameterized cds.ql / CQL exclusively (no string-interpolated raw SQL); declare explicit @requires and @restrict annotations on every CAP service/entity; never read req.user without service-level authentication.',
    autoTriggers: ['cap-node', 'cap-java'],
  },
  {
    id: 'multitenancy-mtx',
    label: 'SaaS Multi-Tenancy (@sap/cds-mtxs)',
    shortLabel: 'Multi-Tenancy (MTX)',
    rule: 'Support SaaS multi-tenancy with @sap/cds-mtxs, tenant-isolated SAP HANA Cloud HDI containers, subscription callbacks, and tenant-scoped caches without cross-tenant state leaks.',
    autoTriggers: [],
  },
]);

export const JOULE_SOLUTION_TYPES = Object.freeze([
  {
    id: 'joule-skill',
    label: 'Joule Skill (Deterministic Task)',
    description: 'Deterministic, predefined workflow: known Input Parameters → SAP Build Action / OData / REST call → formatted Output Parameters & response message.',
    whenToUse: 'The task has predictable inputs, a single known API or action sequence, and requires deterministic execution.',
  },
  {
    id: 'ai-agent',
    label: 'AI Agent (Autonomous Multi-Step Reasoning)',
    description: 'Autonomous planning, multi-skill orchestration, shortage/exception analysis, and pre-/post-processing execution steps in Joule Work → Agent.',
    whenToUse: 'The task requires dynamic planning across multiple tools, ambiguity resolution, or exception reasoning.',
  },
  {
    id: 'agent-extension',
    label: 'Agent Extension (Extend SAP-Delivered Agent)',
    description: 'Extend standard SAP-delivered agents (e.g., AP Invoice Agent, FI Collection, Sales, Supply Chain) via custom Instructions, MCP Servers, and Pre-/Post-Hooks.',
    whenToUse: 'An SAP-delivered standard agent already handles the core domain and you need company-specific policies, hooks, or tools.',
  },
  {
    id: 'n8n-workflow',
    label: 'n8n / SAP Build Workflow Integration',
    description: 'Event/webhook-triggered multi-source JSON triage with deterministic routing nodes, SAP Task Center Node (HITL), and SAP Agent Node (Develop+ → N8N Workflow).',
    whenToUse: 'The flow starts from a webhook, schedule, or multi-system event and mixes deterministic routing with an AI agent node and human approval.',
  },
]);

export const VALID_JOULE_SOLUTION_TYPES = new Set(JOULE_SOLUTION_TYPES.map((s) => s.id));

/**
 * Strict visibility invariant (#3384 / #3480): these author/admin/internal columns
 * from NamingEntries MUST NEVER appear in any public Web UI or MCP response.
 */
export const EXCLUDED_NAMING_COLUMNS = Object.freeze([
  'brandUrl',
  'ppmsNumber',
  'usageGuidance',
  'usageNotes',
  'namingHistory',
  'incorrectTermsRaw',
  'translatable',
  'translationNote',
  'onPriceList',
  'embedding',
  'embeddingVec',
  'contentHash',
  'ingestBatch',
]);

export const EXCLUDED_NAMING_COLUMN_SET = new Set(EXCLUDED_NAMING_COLUMNS);

/**
 * Instant deterministic facet detection shared by server & mirrored by client.
 */
export function detectFacetsFromPrompt(promptText) {
  const lower = String(promptText || '').toLowerCase();
  const domains = [];
  const pillars = [];
  const guardrails = [];

  for (const d of SAP_DOMAINS) {
    if (d.keywords.some((kw) => lower.includes(kw))) {
      domains.push(d.id);
    }
  }
  for (const p of TECH_PILLARS) {
    if (p.keywords.some((kw) => lower.includes(kw))) {
      pillars.push(p.id);
    }
  }

  // If "s/4" or "s/4hana" or "business partner" mentioned with no domain, default cx/core-btp appropriately
  if (lower.includes('s/4') && domains.length === 0) {
    domains.push('core-btp');
  }

  // Infer guardrails from detected pillars/domains and explicit keywords
  const detectedSet = new Set([...domains, ...pillars]);
  for (const g of GOVERNANCE_GUARDRAILS) {
    if (g.autoTriggers.some((t) => detectedSet.has(t))) {
      guardrails.push(g.id);
    }
  }
  if (lower.includes('multi-tenant') || lower.includes('multitenant') || lower.includes('mtx') || lower.includes('saas')) {
    if (!guardrails.includes('multitenancy-mtx')) guardrails.push('multitenancy-mtx');
  }
  if (lower.includes('clean core') || lower.includes('tier 1') || lower.includes('tier-1') || lower.includes('s/4hana')) {
    if (!guardrails.includes('clean-core-tier1')) guardrails.push('clean-core-tier1');
  }

  return {
    domains: [...new Set(domains)],
    pillars: [...new Set(pillars)],
    recommendedGuardrails: [...new Set(guardrails)],
  };
}
