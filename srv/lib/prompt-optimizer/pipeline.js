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
import { guardPromptInput, guardJouleWizardInput, mergeRedactions } from './input-guard.js';
import { auditPromptNaming, applyNamingFixes } from './naming-grounder.js';
import { retrieveKnowledgeGrounding, retrieveAuthenticatedKnowledgeGrounding } from './kg-retriever.js';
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
 * Shared Stages 1–3 + Deterministic Blueprint preparation used by BOTH
 * runAnalyzePipeline (0 LLM) and runOptimizePipeline (AI Synthesis).
 */
async function prepareGroundedContext(input = {}, ctx = {}, retrieveGrounding = retrieveKnowledgeGrounding) {
  // Stage 1a: Prompt Input Guard & Secret Redactor
  const guarded = guardPromptInput(input.prompt);
  if (!guarded.ok) {
    const err = new Error(guarded.error);
    err.status = 400;
    throw err;
  }

  const targetRuntime = VALID_RUNTIME_IDS.has(input.targetRuntime)
    ? input.targetRuntime
    : 'coding-agent';

  // Stage 1b: Guard & redact optional Joule Studio Wizard input (bounds + secret redaction)
  let redactions = [...guarded.redactions];
  let jouleWizard = null;
  if (targetRuntime === 'joule-studio') {
    const rawWizard =
      input.jouleWizard ??
      input.jouleWizardJson ??
      (input.jouleSolutionType ? { solutionType: input.jouleSolutionType } : null);
    const guardedWizard = guardJouleWizardInput(rawWizard);
    if (!guardedWizard.ok) {
      const err = new Error(guardedWizard.error);
      err.status = 400;
      throw err;
    }
    redactions = mergeRedactions(redactions, guardedWizard.redactions);
    jouleWizard = normalizeJouleWizardSpec(guardedWizard.sanitizedWizard, guarded.sanitizedPrompt);
  }

  const detectedFacets = detectFacetsFromPrompt(guarded.sanitizedPrompt);
  const facets = normalizeFacets(input, detectedFacets);

  // Stage 2: Public-Safe SAP Naming Center + Registry Linter
  const stage2Diagnostics = await auditPromptNaming(guarded.sanitizedPrompt);
  const { text: correctedPrompt, appliedFixes: stage2AppliedFixes } = applyNamingFixes(
    guarded.sanitizedPrompt,
    stage2Diagnostics,
    { includeAbbreviations: false },
  );
  const stage2AppliedSet = new Set(
    stage2AppliedFixes.map(
      (f) => `${String(f.matchedText || '').toLowerCase()}->${String(f.replacementText || '').toLowerCase()}`,
    ),
  );

  // Stage 3: HANA DB-Native TUTORIALS_AICORE Vector + KG + Tutorial/Mission Retrieval
  const grounding = await retrieveGrounding({
    prompt: correctedPrompt,
    facets,
    dbUserId: ctx.dbUserId ?? null,
    includeDeveloperMemory: Boolean(input.includeDeveloperMemory && ctx.dbUserId),
    db: ctx.db ?? null,
    ...(ctx.embedClient ? { embedClient: ctx.embedClient } : {}),
  });

  // Stage 4a: Deterministic 5-section Blueprint (used directly in analyze, and as anchor/fallback in optimize)
  const blueprint = compileDeterministicBlueprint({
    correctedPrompt,
    rawPrompt: guarded.sanitizedPrompt,
    targetRuntime,
    facets,
    namingFixes: stage2Diagnostics,
    grounding,
    jouleWizard,
  });

  return {
    targetRuntime,
    sanitizedPrompt: guarded.sanitizedPrompt,
    correctedPrompt,
    redactions,
    detectedFacets,
    facets,
    jouleWizard,
    stage2Diagnostics,
    stage2AppliedFixes,
    stage2AppliedSet,
    grounding,
    blueprint,
  };
}

/**
 * Anonymous Tier: Stages 1–3 + Deterministic Stage 4 Blueprint + Stage 5 Verifier (0 LLM tokens).
 */
export async function runAnalyzePipeline(input = {}, ctx = {}) {
  // Public even when input/ctx includes an audience flag or an authenticated ID.
  const prep = await prepareGroundedContext(input, ctx);

  const verified = await verifyAndScoreOptimizedPrompt({
    compiled: prep.blueprint,
    stage2NamingFixes: prep.stage2Diagnostics,
    stage2AppliedSet: prep.stage2AppliedSet,
    grounding: prep.grounding,
    facets: prep.facets,
    targetRuntime: prep.targetRuntime,
    jouleWizard: prep.jouleWizard,
  });

  return {
    ...verified,
    targetRuntime: prep.targetRuntime,
    sanitizedPrompt: prep.sanitizedPrompt,
    correctedPrompt: prep.correctedPrompt,
    redactions: prep.redactions,
    detectedFacets: prep.detectedFacets,
    appliedFacets: prep.facets,
    appliedNamingFixCount: prep.stage2AppliedFixes.length,
    developerMemoriesApplied: (prep.grounding.developerMemories || []).length,
  };
}

/**
 * Authenticated Tier: Stages 1–3 + Stage 4 AI Synthesis + Stage 5 Post-Verifier.
 */
export async function runOptimizePipeline(input = {}, ctx = {}) {
  const prep = await prepareGroundedContext(input, ctx, retrieveAuthenticatedKnowledgeGrounding);

  const synthesized = await synthesizeOptimizedPrompt({
    correctedPrompt: prep.correctedPrompt,
    rawPrompt: prep.sanitizedPrompt,
    targetRuntime: prep.targetRuntime,
    facets: prep.facets,
    namingFixes: prep.stage2Diagnostics,
    grounding: prep.grounding,
    blueprint: prep.blueprint,
    jouleWizard: prep.jouleWizard,
  });

  const verified = await verifyAndScoreOptimizedPrompt({
    compiled: synthesized,
    stage2NamingFixes: prep.stage2Diagnostics,
    stage2AppliedSet: prep.stage2AppliedSet,
    grounding: prep.grounding,
    facets: prep.facets,
    targetRuntime: prep.targetRuntime,
    jouleWizard: prep.jouleWizard,
  });

  return {
    ...verified,
    targetRuntime: prep.targetRuntime,
    sanitizedPrompt: prep.sanitizedPrompt,
    correctedPrompt: prep.correctedPrompt,
    redactions: prep.redactions,
    detectedFacets: prep.detectedFacets,
    appliedFacets: prep.facets,
    developerMemoriesApplied: (prep.grounding.developerMemories || []).length,
  };
}
