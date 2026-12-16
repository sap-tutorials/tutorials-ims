// srv/lib/prompt-optimizer/starter-gallery.js
// Curated real-world SAP developer starter templates hydrated with live
// Tutorials/Missions metadata from the DB (5-min TTL cache, fail-open).

import cds from '@sap/cds';

const { SELECT } = cds.ql;
const CACHE_TTL_MS = 5 * 60 * 1000;

const _state = (globalThis[Symbol.for('ims.promptOptimizer.starterGallery')] ??= {
  cached: null,
  cachedAt: 0,
});

export function _resetStarterGalleryCacheForTests() {
  _state.cached = null;
  _state.cachedAt = 0;
}

const RAW_STARTERS = Object.freeze([
  {
    id: 'cap-s4-business-partner',
    title: 'CAP Service + SAP S/4HANA Business Partner & Fiori Elements App',
    category: 'SAP CAP & Fiori',
    targetRuntime: 'coding-agent',
    domains: ['cx', 'core-btp'],
    pillars: ['cap-node', 'ui5-fe'],
    guardrails: ['clean-core-tier1', 'btp-destination-pp', 'cap-security'],
    referenceSlugs: ['cap-service-deploy', 'cap-fiori-elements', 'btp-app-cap-mta-deployment'],
    prompt: 'Build a CAP Node.js service that reads S/4HANA Business Partners via OData and exposes a Fiori Elements List Report & Object Page app on SAP Cloud Platform with XSUAA authentication.',
    jouleWizard: null,
  },
  {
    id: 'abap-cloud-rap-clean-core',
    title: 'ABAP Cloud RAP Transactional App (Clean Core Tier-1)',
    category: 'ABAP Cloud & RAP',
    targetRuntime: 'coding-agent',
    domains: ['finance', 'supply-chain'],
    pillars: ['abap-rap'],
    guardrails: ['clean-core-tier1'],
    referenceSlugs: ['abap-environment-rap100-generate-ui-service', 'abap-environment-business-object'],
    prompt: 'Create a managed RAP business object in ABAP Cloud using Open SQL and released CDS views to manage vendor invoice exceptions with draft handling and side effects.',
    jouleWizard: null,
  },
  {
    id: 'hana-vector-kg-rag',
    title: 'SAP HANA Cloud Vector Engine + Knowledge Graph RAG Service',
    category: 'HANA Cloud & AI',
    targetRuntime: 'coding-agent',
    domains: ['core-btp'],
    pillars: ['cap-node', 'hana-kg', 'ai-core'],
    guardrails: ['btp-destination-pp', 'cap-security'],
    referenceSlugs: ['hana-cloud-vector-engine-cap', 'btp-ai-core-orchestration'],
    prompt: 'Design a CAP service backed by SAP HANA Cloud Vector Engine and Knowledge Graph that embeds technical documentation using AI Core and answers developer questions with verified citations.',
    jouleWizard: null,
  },
  {
    id: 'integration-suite-event-driven',
    title: 'Event-Driven SAP Integration Suite & CAP Extension',
    category: 'Integration & Architecture',
    targetRuntime: 'architecture-qa',
    domains: ['procurement', 'core-btp'],
    pillars: ['integration-suite', 'cap-node'],
    guardrails: ['clean-core-tier1', 'btp-destination-pp'],
    referenceSlugs: ['cp-starter-integration-cpi-design-iflow'],
    prompt: 'Review an event-driven architecture connecting SAP S/4HANA Purchase Order events via SAP CPI and Event Mesh into a multi-tenant CAP extension with idempotent retries.',
    jouleWizard: null,
  },
  {
    id: 'joule-cx-autonomous-agent',
    title: 'Joule Studio: Autonomous Customer Order Exception Agent',
    category: 'Joule Studio',
    targetRuntime: 'joule-studio',
    domains: ['cx', 'supply-chain'],
    pillars: ['joule-studio', 'cap-node', 'ai-core'],
    guardrails: ['clean-core-tier1', 'btp-destination-pp'],
    referenceSlugs: ['joule-studio-cx-agent-create', 'joulestudio-agent-create'],
    prompt: 'Build an autonomous Joule Studio AI Agent for customer service specialists to investigate delayed sales orders, check inventory shortages, and propose fulfillment alternatives.',
    jouleWizard: {
      solutionType: 'ai-agent',
      solutionName: 'Order Exception Resolution Agent',
      identifier: 'order_exception_agent',
      businessOutcome: 'Investigate delayed sales orders, identify inventory shortages across plants, and propose or route fulfillment alternatives with policy-compliant customer options.',
      referenceDomain: 'Lead-to-Cash / Sales Order Management (SAP S/4HANA CX)',
      targetPersona: 'Customer Service Representative / Order Fulfillment Specialist',
      positiveTriggers: [
        'Investigate why sales order {{SALES_ORDER_ID}} is delayed',
        'Check stock shortage alternatives for customer {{CUSTOMER_ID}}',
        'Recommend split shipment options for order {{SALES_ORDER_ID}}',
      ],
      negativeIntents: [
        'Financial credit-limit override or manual GL posting',
        'HR employee master data changes',
      ],
      tools: ['CAP OData V4 Service', 'SAP Build Action Project', 'SAP Task Center'],
      groundingSource: 'sap-btp-document-grounding',
      authMode: 'principal-propagation',
      destinationVar: '{{S4HANA_SALES_DESTINATION}}',
      requireInputValidation: true,
      hitlEnabled: true,
      hitlThreshold: '{{APPROVAL_THRESHOLD_EUR}}',
      prePostHooks: 'Pre-step validates salesOrderId format; post-step checks expedited shipping cost against approval threshold.',
      outputFormat: 'Executive summary, impacted line items table, root-cause shortage assessment, and recommended fulfillment options.',
    },
  },
  {
    id: 'joule-agent-extension-ap',
    title: 'Joule Studio: Extend SAP AP Invoice Agent with MCP & Hooks',
    category: 'Joule Studio',
    targetRuntime: 'joule-studio',
    domains: ['finance', 'procurement'],
    pillars: ['joule-studio', 'cap-node'],
    guardrails: ['clean-core-tier1', 'btp-destination-pp'],
    referenceSlugs: ['joule-studio-agent-extension'],
    prompt: 'Extend the standard SAP AP Invoice Agent with company-specific 3-way match tolerance policies, a custom CAP MCP server for vendor compliance checks, and pre/post approval hooks.',
    jouleWizard: {
      solutionType: 'agent-extension',
      solutionName: 'AP Invoice Compliance Extension',
      identifier: 'ap_invoice_compliance_ext',
      standardAgentName: 'SAP AP Invoice Agent',
      businessOutcome: 'Enforce regional 3-way match tolerance rules and run real-time vendor compliance verification via a custom MCP server before invoice release.',
      referenceDomain: 'Source-to-Pay / Accounts Payable (SAP S/4HANA Finance)',
      targetPersona: 'Accounts Payable Specialist',
      positiveTriggers: [
        'Validate blocked supplier invoice {{INVOICE_ID}} against compliance rules',
        'Check 3-way match variance for PO {{PURCHASE_ORDER_ID}}',
        'Explain why invoice {{INVOICE_ID}} requires controller escalation',
      ],
      negativeIntents: [
        'Creating new vendor bank master data',
        'Sales customer billing disputes',
      ],
      tools: ['MCP Server (@cap-js/mcp)', 'SAP Task Center'],
      groundingSource: 'sap-btp-document-grounding',
      authMode: 'principal-propagation',
      destinationVar: '{{VENDOR_COMPLIANCE_DESTINATION}}',
      requireInputValidation: true,
      hitlEnabled: true,
      hitlThreshold: '{{APPROVAL_THRESHOLD_EUR}}',
      prePostHooks: 'Pre-hook verifies invoiceId & companyCode; post-hook escalates variance > {{VARIANCE_PERCENT}}% to SAP Task Center.',
      outputFormat: 'Compliance pass/fail verdict, variance breakdown, cited policy clause, and approval task link when escalated.',
    },
  },
  {
    id: 'joule-n8n-workflow-triage',
    title: 'Joule Studio: Develop+ n8n Workflow with SAP Task Center HITL',
    category: 'Joule Studio',
    targetRuntime: 'joule-studio',
    domains: ['procurement', 'supply-chain'],
    pillars: ['joule-studio', 'sbpa', 'integration-suite'],
    guardrails: ['btp-destination-pp'],
    referenceSlugs: ['joule-studio-n8n-workflow-create'],
    prompt: 'Create a Develop+ n8n workflow that receives supplier delay webhooks, triages severity with an SAP Agent Node, and escalates critical disruptions to SAP Task Center.',
    jouleWizard: {
      solutionType: 'n8n-workflow',
      solutionName: 'Supplier Disruption Triage Workflow',
      identifier: 'supplier_disruption_triage',
      businessOutcome: 'Ingest supplier shipment delay webhooks, classify downstream production impact with an SAP Agent Node, and route critical disruptions to SAP Task Center for buyer approval.',
      referenceDomain: 'Design-to-Operate / Supply Chain Resilience',
      targetPersona: 'Strategic Buyer / Supply Chain Planner',
      positiveTriggers: [
        'Webhook event: supplier shipment delayed beyond SLA',
        'Triage incoming logistics alert payload for plant {{PLANT_ID}}',
        'Escalate critical material shortage alert to procurement lead',
      ],
      negativeIntents: [
        'Interactive ad-hoc analytics Q&A without an event payload',
        'Manual supplier master data onboarding',
      ],
      tools: ['SAP Integration Suite iFlow', 'SAP Task Center', 'CAP OData V4 Service'],
      groundingSource: 'hana-kg-vector',
      authMode: 'technical-user',
      destinationVar: '{{SUPPLY_CHAIN_EVENT_DESTINATION}}',
      requireInputValidation: true,
      hitlEnabled: true,
      hitlThreshold: '{{APPROVAL_THRESHOLD_EUR}}',
      prePostHooks: 'Deterministic JSON schema validation before SAP Agent Node; idempotency check by eventId.',
      outputFormat: 'Structured triage JSON with severity tier, impacted production orders, recommended alternate supplier, and SAP Task Center task ID.',
    },
  },
  {
    id: 'joule-deterministic-skill',
    title: 'Joule Studio: Deterministic Joule Skill for Cost Center Lookup',
    category: 'Joule Studio',
    targetRuntime: 'joule-studio',
    domains: ['finance'],
    pillars: ['joule-studio', 'sbpa'],
    guardrails: ['clean-core-tier1', 'btp-destination-pp'],
    referenceSlugs: ['joulestudio-skill-create', 'joulestudio-document-grounding'],
    prompt: 'Create a deterministic Joule Skill that takes a cost center ID and fiscal period, calls an SAP Build Action against S/4HANA Finance, and returns budget vs. actual variance.',
    jouleWizard: {
      solutionType: 'joule-skill',
      solutionName: 'Cost Center Budget Variance Skill',
      identifier: 'cost_center_budget_skill',
      businessOutcome: 'Retrieve real-time budget vs. actual spend and remaining commitment for a specified cost center and fiscal period via a deterministic SAP Build Action.',
      referenceDomain: 'Record-to-Report / Management Accounting (SAP S/4HANA Finance)',
      targetPersona: 'Cost Center Manager / Financial Controller',
      positiveTriggers: [
        'Show remaining budget for cost center {{COST_CENTER_ID}} in period {{FISCAL_PERIOD}}',
        'Check budget variance for cost center {{COST_CENTER_ID}}',
        'How much spend is left on cost center {{COST_CENTER_ID}}?',
      ],
      negativeIntents: [
        'Posting journal entries or transferring budgets between cost centers',
        'Multi-year financial forecasting across business units',
      ],
      tools: ['SAP Build Action Project'],
      groundingSource: 'none',
      authMode: 'principal-propagation',
      destinationVar: '{{S4HANA_FINANCE_DESTINATION}}',
      requireInputValidation: true,
      hitlEnabled: false,
      hitlThreshold: 'N/A (read-only)',
      prePostHooks: 'Validate costCenterId and fiscalPeriod format before SAP Build Action call.',
      outputFormat: 'Concise KPI card showing Planned Budget, Actual Spend, Commitments, Remaining Balance, and Variance %.',
    },
  },
]);

/**
 * Return curated starter templates hydrated with live public Tutorials/Missions
 * metadata when available in the DB. Cached for 5 minutes; strictly fail-open.
 */
export async function getStarterGallery() {
  const now = Date.now();
  if (_state.cached && now - _state.cachedAt < CACHE_TTL_MS) {
    return _state.cached;
  }

  const allSlugs = [...new Set(RAW_STARTERS.flatMap((s) => s.referenceSlugs || []))];
  const liveBySlug = new Map();

  try {
    const { Tutorials, Missions } = cds.entities('com.sap.developers.ims') || {};
    if (Tutorials && allSlugs.length > 0) {
      const tRows = await SELECT.from(Tutorials)
        .columns('slug', 'title', 'averageTimeToComplete', 'status', 'visibility')
        .where({ slug: { in: allSlugs } });
      for (const r of tRows || []) {
        const st = String(r.status || '').toUpperCase();
        const vis = String(r.visibility || '').toUpperCase();
        if (['INACTIVE', 'DELETED', 'ARCHIVED'].includes(st)) continue;
        if (['UNLISTED', 'ROLE_GATED'].includes(vis)) continue;
        const slug = String(r.slug).toLowerCase();
        liveBySlug.set(slug, { slug, title: r.title, url: `/tutorials/${slug}`, contentType: 'tutorial' });
      }
    }
    if (Missions && allSlugs.length > 0) {
      const mRows = await SELECT.from(Missions)
        .columns('slug', 'title', 'status')
        .where({ slug: { in: allSlugs } });
      for (const r of mRows || []) {
        const st = String(r.status || '').toUpperCase();
        if (['INACTIVE', 'DELETED', 'ARCHIVED'].includes(st)) continue;
        const slug = String(r.slug).toLowerCase();
        if (!liveBySlug.has(slug)) {
          liveBySlug.set(slug, { slug, title: r.title, url: `/mission.${slug}.html`, contentType: 'mission' });
        }
      }
    }
  } catch {
    // fail-open: return starters without live hydration
  }

  const hydrated = RAW_STARTERS.map((s) => ({
    id: s.id,
    title: s.title,
    category: s.category,
    targetRuntime: s.targetRuntime,
    domains: [...s.domains],
    pillars: [...s.pillars],
    guardrails: [...s.guardrails],
    prompt: s.prompt,
    jouleWizard: s.jouleWizard ? { ...s.jouleWizard } : null,
    liveReferences: (s.referenceSlugs || [])
      .map((slug) => liveBySlug.get(slug.toLowerCase()))
      .filter(Boolean),
  }));

  _state.cached = hydrated;
  _state.cachedAt = now;
  return hydrated;
}
