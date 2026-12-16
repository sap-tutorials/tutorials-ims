// srv/lib/prompt-optimizer/pipeline.js
// Unified 5-stage SAP Prompt Optimizer orchestrator (#3477).
// Consumed by:
//   - PromptOptimizerService (/prompt-optimizer-api/analyze & /optimize)
//   - SearchService (anonymous MCP /mcp/search → analyze_and_ground_sap_prompt)
//   - DeveloperService (authenticated MCP /mcp-pat/api & /mcp-auth/api → optimize_sap_prompt)

import {
  VALID_RUNTIME_IDS,
  SAP_DOMAINS,
  TECH_PILLARS,
  GOVERNANCE_GUARDRAILS,
  detectFacetsFromPrompt,
} from './constants.js';
import { guardPromptInput } from './input-guard.js';
import { auditPromptNaming, applyNamingFixes } from './naming-grounder.js';
import { retrieveKnowledgeGrounding } from './kg-retriever.js';
import { compileDeterministicBlueprint } from './blueprint-compiler.js';
import { synthesizeOptimizedPrompt } from './llm-synthesizer.js';
import { verifyAndScoreOptimizedPrompt } from './verifier-scorer.js';
import { normalizeJouleWizardSpec } from './joule-studio-templates.js';

const VALID_DOMAIN_IDS = new Set(SAP_DOMAINS.map((d) => d.id));
const VALID_PILLAR_IDS = new Set(TECH_PILLARS.map((p) => p.id));
const VALID_GUARDRAIL_IDS = new Set(GOVERNANCE_GUARDRAILS.map((g) => g.id));

function normalizeFacets(input, detected) {
  const userDomains = Array.isArray(input.domains)
    ? input.domains.map((x) => String(x || '').trim()).filter((id) => VALID_DOMAIN_IDS.has(id))
    : [];
  const userPillars = Array.isArray(input.pillars)
    ? input.pillars.map((x) => String(x || '').trim()).filter((id) => VALID_PILLAR_IDS.has(id))
    : [];
  const userGuardrails = Array.isArray(input.guardrails)
    ? input.guardrails.map((x) => String(x || '').trim()).filter((id) => VALID_GUARDRAIL_IDS.has(id))
    : [];

  return {
    domains: userDomains.length > 0 ? [...new Set(userDomains)] : detected.domains,
    pillars: userPillars.length > 0 ? [...new Set(userPillars)] : detected.pillars,
    guardrails: userGuardrails.length > 0 ? [...new Set(userGuardrails)] : detected.recommendedGuardrails,
  };
}

/**
 * Shared Stages 1–3 + Stage 4 Blueprint + Stage 5 Verifier (0 LLM tokens).
 */
export async function runAnalyzePipeline(input = {}, ctx = {}) {
  // Stage 1: Input Guard & Secret Redactor
  const guarded = guardPromptInput(input.prompt);
  if (!guarded.ok) {
    const err = new Error(guarded.error);
    err.status = 400;
    throw err;
  }

  const targetRuntime = VALID_RUNTIME_IDS.has(input.targetRuntime)
    ? input.targetRuntime
    : 'coding-agent';

  const detectedFacets = detectFacetsFromPrompt(guarded.sanitizedPrompt);
  const facets = normalizeFacets(input, detectedFacets);

  // If caller passed jouleSolutionType or jouleWizardJson, normalize the wizard spec
  let jouleWizard = null;
  if (targetRuntime === 'joule-studio') {
    const rawWizard = input.jouleWizard ?? input.jouleWizardJson ?? (input.jouleSolutionType ? { solutionType: input.jouleSolutionType } : null);
    jouleWizard = normalizeJouleWizardSpec(rawWizard, guarded.sanitizedPrompt);
  }

  // Stage 2: Public-Safe SAP Naming Center + Registry Linter
  const stage2Diagnostics = await auditPromptNaming(guarded.sanitizedPrompt);
  const { text: correctedPrompt, appliedFixes: stage2Fixes } = applyNamingFixes(
    guarded.sanitizedPrompt,
    stage2Diagnostics,
    { includeAbbreviations: false },
  );

  // Stage 3: HANA DB-Native TUTORIALS_AICORE Vector + KG + Tutorial Retrieval
  const grounding = await retrieveKnowledgeGrounding({
    prompt: correctedPrompt,
    facets,
    dbUserId: ctx.dbUserId ?? null,
    includeDeveloperMemory: Boolean(input.includeDeveloperMemory && ctx.dbUserId),
  });

  // Stage 4 (Blueprint Mode — 0 LLM)
  const blueprint = compileDeterministicBlueprint({
    correctedPrompt,
    rawPrompt: guarded.sanitizedPrompt,
    targetRuntime,
    facets,
    namingFixes: stage2Diagnostics,
    grounding,
    jouleWizard,
  });

  // Stage 5: Deterministic Post-Verifier & 0–100 Scorer
  const verified = await verifyAndScoreOptimizedPrompt({
    compiled: blueprint,
    stage2NamingFixes: stage2Diagnostics,
    grounding,
    facets,
    targetRuntime,
  });

  return {
    ...verified,
    targetRuntime,
    sanitizedPrompt: guarded.sanitizedPrompt,
    correctedPrompt,
    redactions: guarded.redactions,
    detectedFacets,
    appliedFacets: facets,
    appliedNamingFixCount: stage2Fixes.length,
    developerMemoriesApplied: (grounding.developerMemories || []).length,
  };
}

/**
 * Full Authenticated Pipeline: Stages 1–3 + Stage 4 AI Synthesis + Stage 5 Post-Verifier.
 */
export async function runOptimizePipeline(input = {}, ctx = {}) {
  // Stage 1
  const guarded = guardPromptInput(input.prompt);
  if (!guarded.ok) {
    const err = new Error(guarded.error);
    err.status = 400;
    throw err;
  }

  const targetRuntime = VALID_RUNTIME_IDS.has(input.targetRuntime)
    ? input.targetRuntime
    : 'coding-agent';

  const detectedFacets = detectFacetsFromPrompt(guarded.sanitizedPrompt);
  const facets = normalizeFacets(input, detectedFacets);

  let jouleWizard = null;
  if (targetRuntime === 'joule-studio') {
    const rawWizard = input.jouleWizard ?? input.jouleWizardJson ?? (input.jouleSolutionType ? { solutionType: input.jouleSolutionType } : null);
    jouleWizard = normalizeJouleWizardSpec(rawWizard, guarded.sanitizedPrompt);
  }

  // Stage 2
  const stage2Diagnostics = await auditPromptNaming(guarded.sanitizedPrompt);
  const { text: correctedPrompt } = applyNamingFixes(guarded.sanitizedPrompt, stage2Diagnostics, {
    includeAbbreviations: false,
  });

  // Stage 3
  const grounding = await retrieveKnowledgeGrounding({
    prompt: correctedPrompt,
    facets,
    dbUserId: ctx.dbUserId ?? null,
    includeDeveloperMemory: Boolean(input.includeDeveloperMemory && ctx.dbUserId),
  });

  // Build deterministic blueprint first as structural anchor & fail-open fallback
  const blueprint = compileDeterministicBlueprint({
    correctedPrompt,
    rawPrompt: guarded.sanitizedPrompt,
    targetRuntime,
    facets,
    namingFixes: stage2Diagnostics,
    grounding,
    jouleWizard,
  });

  // Stage 4: AI Synthesis Mode (forced tool-call JSON)
  const synthesized = await synthesizeOptimizedPrompt({
    correctedPrompt,
    rawPrompt: guarded.sanitizedPrompt,
    targetRuntime,
    facets,
    namingFixes: stage2Diagnostics,
    grounding,
    blueprint,
    jouleWizard,
  });

  // Stage 5: Post-LLM Verifier & Scorer
  const verified = await verifyAndScoreOptimizedPrompt({
    compiled: synthesized,
    stage2NamingFixes: stage2Diagnostics,
    grounding,
    facets,
    targetRuntime,
  });

  return {
    ...verified,
    targetRuntime,
    sanitizedPrompt: guarded.sanitizedPrompt,
    correctedPrompt,
    redactions: guarded.redactions,
    detectedFacets,
    appliedFacets: facets,
    developerMemoriesApplied: (grounding.developerMemories || []).length,
  };
}
