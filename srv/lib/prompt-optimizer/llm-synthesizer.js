// srv/lib/prompt-optimizer/llm-synthesizer.js
// Stage 4 (AI Synthesis Mode — Authenticated Web & MCP):
// Uses @sap-ai-sdk/orchestration with forced tool-call JSON schema
// (`submitOptimizedPrompt`), reusing the proven pattern from
// srv/lib/code-check-llm.js + resolveChatLlmSettings({ useCase: 'reasoning' }).
// Zero net-new SDK dependencies. Exposes `_setTestPromptOptimizerModel` test seam.

import cds from '@sap/cds';
import { OrchestrationClient } from '@sap-ai-sdk/orchestration';
import { resolveChatLlmSettings, modelSupportsTemperature } from '../chat-settings-resolver.js';
import { renderPromptFormats, extractVariables } from './blueprint-compiler.js';
import { TARGET_RUNTIMES } from './constants.js';
import { lintJouleRoutingDescription, toJouleIdentifier } from './joule-studio-templates.js';

const LOG = cds.log('prompt-optimizer-llm');
const TOOL_NAME = 'submitOptimizedPrompt';
const MAX_TOKENS = 3500;
const TEMPERATURE = 0.2;
const LLM_TIMEOUT_MS = 25_000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Prompt Optimizer LLM timed out after ${ms}ms`)), ms);
    timer?.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Shared state on globalThis so Windows Vitest module-instance splits between
// cds.serve() and direct test imports see the same injected test model.
const _llmState = (globalThis[Symbol.for('ims.promptOptimizer.llmState')] ??= {
  testModelFn: null,
});

/** Test-only seam: inject a fake LLM synthesis function. Pass null to restore. */
export function _setTestPromptOptimizerModel(fn) {
  _llmState.testModelFn = typeof fn === 'function' ? fn : null;
}

export const OPTIMIZED_PROMPT_TOOL_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: [
    'contextAndArchitecture',
    'sapNamingAndGrounding',
    'technicalConstraints',
    'deliverables',
    'verificationAndEdgeCases',
    'rationales',
    'citedSlugs',
  ],
  properties: {
    contextAndArchitecture: { type: 'string', description: 'Section 1: Clear role, objective, SAP domain, stack, and architectural context.' },
    sapNamingAndGrounding: { type: 'string', description: 'Section 2: Canonical SAP Naming Center terms, grounded KG concepts, and prerequisite services.' },
    technicalConstraints: { type: 'string', description: 'Section 3: Clean Core Tier-1 rules, BTP Destination/Principal Propagation, CAP security, and runtime constraints.' },
    deliverables: { type: 'string', description: 'Section 4: Numbered, implementation-ready deliverables adapted for the target runtime.' },
    verificationAndEdgeCases: { type: 'string', description: 'Section 5: Concrete verification criteria, auth tests, and failure/edge cases.' },
    rationales: {
      type: 'array',
      description: 'Pedagogical "Why This Was Added" cards explaining the SAP-specific improvements.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'title', 'detail'],
        properties: {
          category: {
            type: 'string',
            enum: ['NAMING_FIX', 'KG_PREREQUISITE', 'CLEAN_CORE_GUARDRAIL', 'RUNTIME_CONVENTION', 'JOULE_ROUTING'],
          },
          title: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
    citedSlugs: {
      type: 'array',
      description: 'Subset of retrieved tutorial/mission/concept slugs actually used to ground this prompt. MUST only contain slugs from the provided Grounding Allowlist.',
      items: { type: 'string' },
    },
    jouleIntentBuildPrompt: {
      type: 'string',
      description: 'When targetRuntime is joule-studio: complete Intent Statement ready for Next-Gen Joule Work / <> Develop.',
    },
    jouleRuntimePack: {
      type: 'object',
      description: 'When targetRuntime is joule-studio: copy-ready fields for Joule Studio editor.',
      properties: {
        name: { type: 'string' },
        identifier: { type: 'string' },
        description: { type: 'string' },
        expertise: { type: 'string' },
        instructions: { type: 'string' },
        additionalContext: { type: 'string' },
        skillHookMcpSpec: { type: 'string' },
      },
    },
  },
});

function buildSynthesisMessages({
  correctedPrompt,
  targetRuntime,
  facets,
  namingFixes,
  grounding,
  blueprint,
  jouleWizard,
}) {
  const runtimeMeta = TARGET_RUNTIMES.find((r) => r.id === targetRuntime) || TARGET_RUNTIMES[0];
  const system = [
    'You are the developers.sap.com Prompt Optimizer — a Senior Staff SAP Developer Experience Architect.',
    'Transform the developer draft into an authoritative, SAP-grounded, Clean-Core-compliant structured prompt.',
    'RULES:',
    '1. NEVER reintroduce deprecated SAP product names (e.g., never write SAP Cloud Platform, SAP Web IDE, SAP CPI, Open SQL). Always use the canonical SAP Naming Center terms provided.',
    '2. NEVER invent tutorial/mission/concept slugs or developers.sap.com URLs. Only cite slugs present in the Grounding Allowlist.',
    '3. Extract tenant/project unknowns as {{UPPER_SNAKE_CASE}} placeholders (e.g., {{ODATA_SERVICE_NAME}}, {{BTP_DESTINATION_NAME}}, {{BTP_SUBACCOUNT_REGION}}).',
    '4. Enforce every selected governance guardrail explicitly (Clean Core Tier-1, BTP Destination + Principal Propagation, CAP cds.ql + @requires/@restrict, Multi-Tenancy MTX).',
    '5. When targetRuntime is joule-studio, populate BOTH jouleIntentBuildPrompt AND jouleRuntimePack with a verb-first routing description (40–300 chars) and explicit out-of-scope disambiguation.',
    '6. Submit your response exclusively via the submitOptimizedPrompt tool call.',
  ].join('\n');

  const allowlist = (grounding.groundedFrom || []).map((g) => ({
    slug: g.slug,
    title: g.title,
    contentType: g.contentType,
    url: g.url,
  }));

  const user = JSON.stringify(
    {
      targetRuntime: runtimeMeta.id,
      targetRuntimeLabel: runtimeMeta.label,
      developerDraft: correctedPrompt,
      facets,
      namingFixesApplied: namingFixes.map((f) => ({
        deprecated: f.matchedText,
        canonical: f.replacementText,
        kind: f.kind,
      })),
      knowledgeGraphConcepts: (grounding.concepts || []).slice(0, 8).map((c) => ({
        slug: c.slug,
        name: c.name,
        description: c.description?.slice(0, 180) ?? null,
      })),
      knowledgeGraphPrerequisites: (grounding.prerequisites || []).slice(0, 6).map((p) => ({
        slug: p.slug,
        name: p.name,
      })),
      groundingAllowlist: allowlist,
      developerMemories: grounding.developerMemories || [],
      jouleWizardSpec: targetRuntime === 'joule-studio' ? jouleWizard : null,
      deterministicBlueprintDraft: blueprint.sections,
    },
    null,
    2,
  );

  return { system, user };
}

async function callOrchestrationModel({ system, user }) {
  if (_llmState.testModelFn) {
    return _llmState.testModelFn({ system, user, schema: OPTIMIZED_PROMPT_TOOL_SCHEMA });
  }

  const { modelName, deploymentId } = await resolveChatLlmSettings({ useCase: 'reasoning' });
  const tool = {
    type: 'function',
    function: {
      name: TOOL_NAME,
      description: 'Submit the structured SAP-grounded prompt optimization bundle.',
      parameters: OPTIMIZED_PROMPT_TOOL_SCHEMA,
    },
  };

  const supportsTemp = modelSupportsTemperature(modelName);
  const client = new OrchestrationClient(
    {
      promptTemplating: {
        model: {
          name: modelName,
          params: {
            max_tokens: MAX_TOKENS,
            ...(supportsTemp ? { temperature: TEMPERATURE } : {}),
            tool_choice: {
              type: 'function',
              function: { name: TOOL_NAME },
            },
          },
        },
        prompt: {
          template: [{ role: 'system', content: system }],
          tools: [tool],
        },
      },
    },
    { deploymentId },
  );

  const response = await withTimeout(
    client.chatCompletion({
      messagesHistory: [{ role: 'user', content: user }],
    }),
    LLM_TIMEOUT_MS,
  );

  const toolCalls = response.getToolCalls?.();
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    throw new Error('Model did not return submitOptimizedPrompt tool call');
  }

  const rawArgs = toolCalls[0].function?.arguments;
  const payload = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
  const usage = response.getTokenUsage?.() || {};

  return {
    payload,
    modelName,
    promptTokens: usage.prompt_tokens ?? null,
    completionTokens: usage.completion_tokens ?? null,
  };
}

/**
 * Synthesize an AI-optimized prompt bundle (Stage 4 AI Synthesis Mode).
 * Falls back cleanly to the deterministic blueprint if upstream AI Core fails.
 */
export async function synthesizeOptimizedPrompt({
  correctedPrompt,
  rawPrompt,
  targetRuntime = 'coding-agent',
  facets = { domains: [], pillars: [], guardrails: [] },
  namingFixes = [],
  grounding = { concepts: [], prerequisites: [], groundedFrom: [], developerMemories: [] },
  blueprint,
  jouleWizard = null,
} = {}) {
  const runtimeMeta = TARGET_RUNTIMES.find((r) => r.id === targetRuntime) || TARGET_RUNTIMES[0];
  const { system, user } = buildSynthesisMessages({
    correctedPrompt,
    targetRuntime,
    facets,
    namingFixes,
    grounding,
    blueprint,
    jouleWizard,
  });

  try {
    const res = await callOrchestrationModel({ system, user });
    const p = res?.payload;
    if (!p || typeof p !== 'object' || !p.contextAndArchitecture || !p.deliverables) {
      throw new Error('Invalid synthesis payload returned by model');
    }

    const sections = {
      contextAndArchitecture: String(p.contextAndArchitecture).trim(),
      sapNamingAndGrounding: String(p.sapNamingAndGrounding || blueprint.sections.sapNamingAndGrounding).trim(),
      technicalConstraints: String(p.technicalConstraints || blueprint.sections.technicalConstraints).trim(),
      deliverables: String(p.deliverables).trim(),
      verificationAndEdgeCases: String(p.verificationAndEdgeCases || blueprint.sections.verificationAndEdgeCases).trim(),
    };

    const formatted = renderPromptFormats(sections, {
      title: targetRuntime === 'joule-studio' ? 'SAP Joule Studio Optimized Prompt' : 'SAP-Grounded Optimized Prompt',
      runtimeLabel: runtimeMeta.label,
    });

    let jouleBundle = blueprint.jouleBundle;
    if (targetRuntime === 'joule-studio' && (p.jouleIntentBuildPrompt || p.jouleRuntimePack)) {
      const basePack = blueprint.jouleBundle?.runtimeConfigPack || {};
      const pack = p.jouleRuntimePack || {};
      const name = String(pack.name || basePack.name || 'SAP Joule Solution').trim();
      const description = String(pack.description || basePack.description || '').trim();
      jouleBundle = {
        solutionType: blueprint.jouleBundle?.solutionType || jouleWizard?.solutionType || 'ai-agent',
        solutionTypeLabel: blueprint.jouleBundle?.solutionTypeLabel || 'AI Agent',
        intentBuildPrompt: String(p.jouleIntentBuildPrompt || blueprint.jouleBundle?.intentBuildPrompt || '').trim(),
        runtimeConfigPack: {
          name,
          identifier: toJouleIdentifier(pack.identifier || basePack.identifier || name),
          description,
          expertise: String(pack.expertise || basePack.expertise || '').trim(),
          instructions: String(pack.instructions || basePack.instructions || '').trim(),
          additionalContext: String(pack.additionalContext || basePack.additionalContext || '').trim(),
          skillHookMcpSpec: String(pack.skillHookMcpSpec || basePack.skillHookMcpSpec || '').trim(),
          routingLintWarnings: lintJouleRoutingDescription(description, {
            hasNegativeIntents: Array.isArray(jouleWizard?.negativeIntents) && jouleWizard.negativeIntents.length > 0,
          }),
        },
      };
    }

    const rationales = Array.isArray(p.rationales) && p.rationales.length > 0
      ? p.rationales
          .filter((r) => r && r.title && r.detail)
          .map((r) => ({
            category: ['NAMING_FIX', 'KG_PREREQUISITE', 'CLEAN_CORE_GUARDRAIL', 'RUNTIME_CONVENTION', 'JOULE_ROUTING'].includes(r.category)
              ? r.category
              : 'RUNTIME_CONVENTION',
            title: String(r.title).slice(0, 140),
            detail: String(r.detail).slice(0, 400),
          }))
      : blueprint.rationales;

    const combinedText = [
      formatted.optimizedPromptMarkdown,
      jouleBundle?.intentBuildPrompt || '',
      jouleBundle?.runtimeConfigPack?.instructions || '',
    ].join('\n');

    const variables = extractVariables(combinedText, { facets, targetRuntime, jouleWizard });

    return {
      synthesisMode: 'ai',
      modelName: res.modelName ?? null,
      promptTokens: res.promptTokens ?? null,
      completionTokens: res.completionTokens ?? null,
      sections,
      optimizedPromptMarkdown: formatted.optimizedPromptMarkdown,
      optimizedPromptXml: formatted.optimizedPromptXml,
      jouleBundle,
      variables,
      rationales,
      citedSlugs: Array.isArray(p.citedSlugs) ? p.citedSlugs.map((s) => String(s).toLowerCase()) : null,
      rawPrompt,
      warning: null,
    };
  } catch (err) {
    LOG.warn('AI synthesis failed, degrading gracefully to deterministic blueprint:', err?.message || err);
    return {
      ...blueprint,
      synthesisMode: 'blueprint-fallback',
      modelName: null,
      promptTokens: null,
      completionTokens: null,
      citedSlugs: null,
      warning: 'SAP AI Core synthesis is temporarily unavailable; returned a deterministic KG-grounded blueprint instead.',
    };
  }
}
