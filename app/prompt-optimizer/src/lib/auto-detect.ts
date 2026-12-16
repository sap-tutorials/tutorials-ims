// Instant (<15ms) client-side SAP domain, technology pillar, guardrail, and
// deprecated-term auto-detection mirroring srv/lib/prompt-optimizer/constants.js.

import type { FacetOption, JouleSolutionType } from '../api/prompt-optimizer-api';

export const DEFAULT_DOMAINS: FacetOption[] = [
  { id: 'finance', label: 'Finance (SAP S/4HANA FI/CO)', shortLabel: 'Finance', description: '' },
  { id: 'procurement', label: 'Procurement & Spend (SAP Ariba)', shortLabel: 'Procurement', description: '' },
  { id: 'supply-chain', label: 'Supply Chain & Manufacturing (EAM)', shortLabel: 'Supply Chain', description: '' },
  { id: 'hcm', label: 'HCM (SAP SuccessFactors)', shortLabel: 'HCM', description: '' },
  { id: 'cx', label: 'Sales & Customer Experience (CX)', shortLabel: 'Sales & CX', description: '' },
  { id: 'core-btp', label: 'Cross-Industry / Core SAP BTP', shortLabel: 'Core SAP BTP', description: '' },
];

export const DEFAULT_PILLARS: FacetOption[] = [
  { id: 'cap-node', label: 'SAP CAP (Node.js)', shortLabel: 'CAP Node.js', description: 'SAP Cloud Application Programming Model — Node.js' },
  { id: 'cap-java', label: 'SAP CAP (Java)', shortLabel: 'CAP Java', description: 'SAP Cloud Application Programming Model — Java' },
  { id: 'abap-rap', label: 'ABAP Cloud & RAP', shortLabel: 'ABAP / RAP', description: 'ABAP Cloud & ABAP RESTful Application Programming Model' },
  { id: 'ui5-fe', label: 'SAPUI5 & Fiori Elements', shortLabel: 'SAPUI5 / FE', description: 'SAPUI5 & SAP Fiori Elements' },
  { id: 'ui5-wc-react', label: 'UI5 Web Components for React', shortLabel: 'UI5 WC React', description: 'UI5 Web Components for React' },
  { id: 'hana-kg', label: 'SAP HANA Cloud, Vector & KG', shortLabel: 'HANA / KG', description: 'SAP HANA Cloud Vector Engine & Knowledge Graph Engine' },
  { id: 'integration-suite', label: 'SAP Integration Suite', shortLabel: 'Integration Suite', description: 'SAP Integration Suite' },
  { id: 'sbpa', label: 'SAP Build Process Automation', shortLabel: 'Build Process Auto', description: 'SAP Build Process Automation' },
  { id: 'ai-core', label: 'SAP AI Core & GenAI Hub', shortLabel: 'AI Core', description: 'SAP AI Core & Generative AI Hub' },
  { id: 'joule-studio', label: 'SAP Joule Studio', shortLabel: 'Joule Studio', description: 'SAP Joule Studio' },
];

export const DEFAULT_GUARDRAILS: FacetOption[] = [
  {
    id: 'clean-core-tier1',
    label: 'Clean Core: Tier-1 Released APIs & CDS Views',
    shortLabel: 'Clean Core Tier-1',
    description: 'Use only Tier-1 released SAP APIs & CDS Views; no direct standard table selects or unreleased @sap/* internals.',
  },
  {
    id: 'btp-destination-pp',
    label: 'SAP BTP Destination & Principal Propagation',
    shortLabel: 'Destination + Principal Prop',
    description: 'Route all backend connectivity through SAP BTP Destination Service with Principal Propagation; zero hardcoded credentials.',
  },
  {
    id: 'cap-security',
    label: 'CAP Security (cds.ql, @requires/@restrict)',
    shortLabel: 'CAP Security',
    description: 'Parameterized cds.ql only, explicit @requires/@restrict annotations, and XSUAA/IAS authentication.',
  },
  {
    id: 'multitenancy-mtx',
    label: 'SaaS Multi-Tenancy (@sap/cds-mtxs)',
    shortLabel: 'Multi-Tenancy (MTX)',
    description: 'Support @sap/cds-mtxs tenant-isolated HDI containers and tenant-scoped caches.',
  },
];

const DOMAIN_KEYWORDS: Record<string, string[]> = {
  finance: ['finance', 'fi/co', 'invoice', 'general ledger', 'journal entry', 'cost center', 'payment', 'accounting', 'collection', 'treasury'],
  procurement: ['procurement', 'ariba', 'purchase order', 'requisition', 'supplier', 'vendor', 'sourcing', 'spend'],
  'supply-chain': ['supply chain', 'manufacturing', 'inventory', 'warehouse', 'ewm', 'plant maintenance', 'eam', 'logistics', 'shortage', 'delivery', 'material', 'mrp'],
  hcm: ['hcm', 'successfactors', 'employee', 'payroll', 'onboarding', 'recruiting', 'leave request', 'workforce'],
  cx: ['sales order', 'business partner', 'crm', 'customer experience', 'quote', 'opportunity', 'service cloud', 'commerce'],
  'core-btp': ['btp', 'cloud foundry', 'kyma', 'subaccount', 'destination', 'xsuaa', 'ias', 'event mesh', 'mta'],
};

const PILLAR_KEYWORDS: Record<string, string[]> = {
  'cap-node': ['cap', 'cds', '@sap/cds', 'cds.ql', 'node.js', 'nodejs', 'service.cds', 'schema.cds'],
  'cap-java': ['cap java', 'cds4j', 'spring boot', 'com.sap.cds', 'maven'],
  'abap-rap': ['abap', 'rap', 'behavior definition', 'bdef', 'cds view', 'abap sql', 'open sql', 'bapi', 'clean core', 'tier 1', 'tier-1'],
  'ui5-fe': ['fiori', 'sapui5', 'ui5', 'list report', 'object page', 'odata v4', 'fiori elements'],
  'ui5-wc-react': ['ui5 web components', '@ui5/webcomponents', 'webcomponents-react', 'react'],
  'hana-kg': ['hana', 'vector', 'knowledge graph', 'sparql', 'real_vector', 'cosine_similarity', 'hdi', 'ontology'],
  'integration-suite': ['integration suite', 'iflow', 'cpi', 'api management', 'event mesh', 'cloud integration'],
  sbpa: ['build process automation', 'sbpa', 'workflow', 'task center', 'approval process', 'build action'],
  'ai-core': ['ai core', 'generative ai hub', 'genai hub', 'orchestrationclient', '@sap-ai-sdk', 'embedding', 'rag', 'document grounding'],
  'joule-studio': ['joule', 'joule studio', 'joule skill', 'ai agent', 'agent extension', 'n8n', 'joule work', 'intent statement', 'mcp server'],
};

const CLIENT_DEPRECATED_TERMS: Array<{ term: string; canonical: string }> = [
  { term: 'SAP Cloud Platform', canonical: 'SAP Business Technology Platform (SAP BTP)' },
  { term: 'SAP Web IDE', canonical: 'SAP Business Application Studio' },
  { term: 'SAP CPI', canonical: 'SAP Integration Suite' },
  { term: 'Open SQL', canonical: 'ABAP SQL' },
  { term: 'SAP Leonardo', canonical: 'SAP Business AI / SAP AI Core' },
  { term: 'SAP Conversational AI', canonical: 'SAP Joule Studio' },
  { term: 'Redis on SAP BTP', canonical: 'Redis service on SAP platform' },
];

export interface AutoDetectResult {
  domains: string[];
  pillars: string[];
  guardrails: string[];
  deprecatedHints: Array<{ term: string; canonical: string }>;
}

export function autoDetectFromPrompt(text: string): AutoDetectResult {
  const lower = String(text || '').toLowerCase();
  const domains: string[] = [];
  const pillars: string[] = [];
  const guardrails: string[] = [];

  for (const [id, keywords] of Object.entries(DOMAIN_KEYWORDS)) {
    if (keywords.some((kw) => lower.includes(kw))) domains.push(id);
  }
  for (const [id, keywords] of Object.entries(PILLAR_KEYWORDS)) {
    if (keywords.some((kw) => lower.includes(kw))) pillars.push(id);
  }
  if (lower.includes('s/4') && domains.length === 0) domains.push('core-btp');

  const detected = new Set([...domains, ...pillars]);
  if (['abap-rap', 'finance', 'procurement', 'supply-chain', 'cx'].some((k) => detected.has(k)) || lower.includes('clean core') || lower.includes('s/4')) {
    guardrails.push('clean-core-tier1');
  }
  if (['cap-node', 'cap-java', 'integration-suite', 'joule-studio', 'sbpa', 'core-btp'].some((k) => detected.has(k))) {
    guardrails.push('btp-destination-pp');
  }
  if (detected.has('cap-node') || detected.has('cap-java')) {
    guardrails.push('cap-security');
  }
  if (lower.includes('multi-tenant') || lower.includes('multitenant') || lower.includes('mtx') || lower.includes('saas')) {
    guardrails.push('multitenancy-mtx');
  }

  const deprecatedHints = CLIENT_DEPRECATED_TERMS.filter((r) => lower.includes(r.term.toLowerCase()));

  return {
    domains: [...new Set(domains)],
    pillars: [...new Set(pillars)],
    guardrails: [...new Set(guardrails)],
    deprecatedHints,
  };
}

export function recommendJouleSolutionType(answers: {
  extendsStandardSapAgent: boolean;
  triggeredByWebhookOrEvent: boolean;
  requiresAutonomousPlanning: boolean;
}): { recommendedType: JouleSolutionType; reason: string } {
  if (answers.extendsStandardSapAgent) {
    return {
      recommendedType: 'agent-extension',
      reason: 'Extend the SAP-delivered agent cleanly with custom Instructions, MCP Servers, and Pre-/Post-Hooks.',
    };
  }
  if (answers.triggeredByWebhookOrEvent) {
    return {
      recommendedType: 'n8n-workflow',
      reason: 'Use Develop+ → N8N Workflow for event/webhook triage, SAP Agent Node reasoning, and SAP Task Center HITL.',
    };
  }
  if (answers.requiresAutonomousPlanning) {
    return {
      recommendedType: 'ai-agent',
      reason: 'Use an autonomous AI Agent (Joule Work → Agent) for open-ended multi-step planning and exception reasoning.',
    };
  }
  return {
    recommendedType: 'joule-skill',
    reason: 'Use a deterministic Joule Skill for predictable Input Parameters → SAP Build Action / OData → formatted output.',
  };
}
