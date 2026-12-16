// srv/lib/prompt-optimizer/verifier-scorer.js
// Stage 5: Deterministic Post-LLM Verifier & 0-100 Prompt Quality Scorer (#3477).
//
// Invariants enforced on EVERY response (Blueprint & AI Synthesis):
//   1. Re-audits synthesized Markdown, XML, and Joule Bundle fields against SAP
//      Naming Center + Tranches 1 & 2 registry; auto-replaces any leaked deprecated term.
//   2. Strictly intersects `groundedFrom[]` slugs against `allowedSlugs` from Stage 3
//      DB retrieval — ZERO hallucinated tutorial/mission/concept slugs or URLs.
//   3. Strips any EXCLUDED_NAMING_COLUMNS defensively from all naming diagnostics.
//   4. Computes deterministic 0–100 `qualityScore` across 4 transparent sub-scores (0–25 each):
//      terminologyHygiene + knowledgeGrounding + architecturalConstraints + actionabilityAndVariables.

import {
  auditPromptNaming,
  applyNamingFixes,
  projectPublicNamingDiagnostic,
} from './naming-grounder.js';
import { renderPromptFormats } from './blueprint-compiler.js';
import { TARGET_RUNTIMES } from './constants.js';
import { lintJouleRoutingDescription } from './joule-studio-templates.js';

/**
 * Re-audit and auto-fix any surviving deprecated SAP product names in a text block.
 */
async function sanitizeOutputText(text) {
  if (!text || typeof text !== 'string') return { text: String(text || ''), leakedFixes: [] };
  const diags = await auditPromptNaming(text);
  const highDiags = diags.filter((d) => d.confidence === 'HIGH' && d.kind !== 'APPROVED_ABBR');
  if (highDiags.length === 0) return { text, leakedFixes: [] };
  const { text: fixed, appliedFixes } = applyNamingFixes(text, highDiags, { includeAbbreviations: false });
  return { text: fixed, leakedFixes: appliedFixes };
}

/**
 * Compute deterministic 0–100 Prompt Quality & Grounding Score.
 */
export function computeQualityScore({
  optimizedPromptMarkdown = '',
  sections = {},
  namingFixes = [],
  survivingHighDiagnostics = 0,
  concepts = [],
  prerequisites = [],
  groundedFrom = [],
  facets = {},
  variables = [],
  targetRuntime = 'coding-agent',
  jouleBundle = null,
} = {}) {
  // 1) Terminology Hygiene (0–25)
  // Full 25 if zero surviving HIGH deprecated terms; deduct 8 per surviving issue.
  const terminologyHygiene = Math.max(0, 25 - survivingHighDiagnostics * 8);

  // 2) Knowledge Grounding (0–25)
  // Awarded for canonical KG concepts, prerequisites, verified tutorial/mission citations, and explicit SAP Naming grounding.
  let knowledgeGrounding = 6; // baseline for structured SAP grounding section
  knowledgeGrounding += Math.min(8, concepts.length * 3);
  knowledgeGrounding += Math.min(4, prerequisites.length * 2);
  knowledgeGrounding += Math.min(7, groundedFrom.length * 2);
  if (namingFixes.length > 0) knowledgeGrounding += 2;
  knowledgeGrounding = Math.min(25, knowledgeGrounding);

  // 3) Architectural Constraints & Clean Core (0–25)
  const constraintText = String(sections.technicalConstraints || optimizedPromptMarkdown).toLowerCase();
  let architecturalConstraints = 5;
  const guardrailCount = (facets.guardrails || []).length;
  architecturalConstraints += Math.min(10, guardrailCount * 4);
  if (/clean core|tier[- ]?1|released api|cds view/i.test(constraintText)) architecturalConstraints += 4;
  if (/destination|principal propagation|xsuaa|ias|@requires|@restrict|cds\.ql/i.test(constraintText)) architecturalConstraints += 4;
  if (targetRuntime === 'joule-studio' && jouleBundle) {
    const warnings = jouleBundle.runtimeConfigPack?.routingLintWarnings || [];
    if (warnings.length === 0) architecturalConstraints += 4;
  } else if (/verification|edge case|401|403|error/i.test(String(sections.verificationAndEdgeCases || ''))) {
    architecturalConstraints += 2;
  }
  architecturalConstraints = Math.min(25, architecturalConstraints);

  // 4) Actionability & Parameterization (0–25)
  let actionabilityAndVariables = 0;
  const requiredSections = [
    sections.contextAndArchitecture,
    sections.sapNamingAndGrounding,
    sections.technicalConstraints,
    sections.deliverables,
    sections.verificationAndEdgeCases,
  ];
  const filledSections = requiredSections.filter((s) => typeof s === 'string' && s.trim().length >= 30).length;
  actionabilityAndVariables += filledSections * 3; // up to 15
  actionabilityAndVariables += Math.min(6, variables.length * 2); // up to 6
  if (/\n\s*1\.\s+/.test(String(sections.deliverables || '')) || /^1\.\s+/.test(String(sections.deliverables || ''))) {
    actionabilityAndVariables += 4; // numbered deliverables
  }
  actionabilityAndVariables = Math.min(25, actionabilityAndVariables);

  const total = Math.min(
    100,
    terminologyHygiene + knowledgeGrounding + architecturalConstraints + actionabilityAndVariables,
  );
  const grade = total >= 85 ? 'A' : total >= 70 ? 'B' : total >= 55 ? 'C' : 'D';

  const summary =
    total >= 85
      ? 'Authoritative, Clean-Core-compliant, and strongly grounded in SAP Naming Center & Knowledge Graph.'
      : total >= 70
        ? 'Well-structured SAP prompt; add domain/guardrail facets or variables to reach top grounding.'
        : 'Baseline structured prompt; specify concrete SAP tech pillars, domain context, and Clean Core guardrails.';

  return {
    total,
    grade,
    summary,
    terminologyHygiene,
    knowledgeGrounding,
    architecturalConstraints,
    actionabilityAndVariables,
  };
}

/**
 * Run Stage 5 Deterministic Post-Verification & Scoring on a Stage 4 result.
 */
export async function verifyAndScoreOptimizedPrompt({
  compiled,
  stage2NamingFixes = [],
  grounding = { concepts: [], prerequisites: [], groundedFrom: [], allowedSlugs: new Set() },
  facets = {},
  targetRuntime = 'coding-agent',
} = {}) {
  const runtimeMeta = TARGET_RUNTIMES.find((r) => r.id === targetRuntime) || TARGET_RUNTIMES[0];

  // 1) Re-audit each canonical section and auto-replace any leaked deprecated terms
  const sections = { ...(compiled.sections || {}) };
  const postLlmFixes = [];
  for (const key of [
    'contextAndArchitecture',
    'sapNamingAndGrounding',
    'technicalConstraints',
    'deliverables',
    'verificationAndEdgeCases',
  ]) {
    const res = await sanitizeOutputText(sections[key]);
    sections[key] = res.text;
    for (const f of res.leakedFixes) postLlmFixes.push(f);
  }

  // Re-render Markdown + XML from verified sections so both formats stay 100% consistent
  const formatted = renderPromptFormats(sections, {
    title: targetRuntime === 'joule-studio'
      ? (compiled.synthesisMode === 'ai' ? 'SAP Joule Studio Optimized Prompt' : 'SAP Joule Studio Prompt Blueprint')
      : (compiled.synthesisMode === 'ai' ? 'SAP-Grounded Optimized Prompt' : 'SAP-Grounded Prompt'),
    runtimeLabel: runtimeMeta.label,
  });

  // Also sanitize Joule Studio bundle fields if present
  let jouleBundle = compiled.jouleBundle ? structuredClone(compiled.jouleBundle) : null;
  if (jouleBundle) {
    const bp = await sanitizeOutputText(jouleBundle.intentBuildPrompt);
    jouleBundle.intentBuildPrompt = bp.text;
    for (const f of bp.leakedFixes) postLlmFixes.push(f);

    if (jouleBundle.runtimeConfigPack) {
      for (const field of ['name', 'description', 'expertise', 'instructions', 'additionalContext', 'skillHookMcpSpec']) {
        const fr = await sanitizeOutputText(jouleBundle.runtimeConfigPack[field]);
        jouleBundle.runtimeConfigPack[field] = fr.text;
        for (const f of fr.leakedFixes) postLlmFixes.push(f);
      }
      jouleBundle.runtimeConfigPack.routingLintWarnings = lintJouleRoutingDescription(
        jouleBundle.runtimeConfigPack.description,
      );
    }
  }

  // Verify zero surviving HIGH deprecated terms in final markdown
  const remainingDiags = await auditPromptNaming(formatted.optimizedPromptMarkdown);
  const survivingHighDiagnostics = remainingDiags.filter(
    (d) => d.confidence === 'HIGH' && d.kind !== 'APPROVED_ABBR',
  ).length;

  // Merge Stage 2 + post-LLM naming fixes, strictly projected to public-safe fields
  const seenFixKey = new Set();
  const allNamingFixes = [];
  for (const rawFix of [...stage2NamingFixes, ...postLlmFixes]) {
    const pub = projectPublicNamingDiagnostic(rawFix);
    if (!pub) continue;
    const dedupKey = `${pub.matchedText.toLowerCase()}->${pub.replacementText.toLowerCase()}`;
    if (seenFixKey.has(dedupKey)) continue;
    seenFixKey.add(dedupKey);
    allNamingFixes.push(pub);
  }

  // Add rationales for any post-LLM auto-fixes
  const rationales = [...(compiled.rationales || [])];
  for (const pf of postLlmFixes) {
    const title = `Post-verifier auto-fixed leaked term: "${pf.matchedText}" → "${pf.replacementText}"`;
    if (!rationales.some((r) => r.title === title)) {
      rationales.unshift({
        category: 'NAMING_FIX',
        title,
        detail: 'Deterministic post-LLM verifier caught and replaced a deprecated SAP term before returning the prompt.',
      });
    }
  }

  // 2) Strict anti-hallucination citation allowlist intersection
  const allowedSlugs = grounding.allowedSlugs instanceof Set
    ? grounding.allowedSlugs
    : new Set((grounding.groundedFrom || []).map((g) => String(g.slug || '').toLowerCase()));

  const groundedBySlug = new Map(
    (grounding.groundedFrom || []).map((g) => [String(g.slug || '').toLowerCase(), g]),
  );

  let verifiedGroundedFrom;
  let strippedHallucinatedSlugs = [];

  if (Array.isArray(compiled.citedSlugs) && compiled.citedSlugs.length > 0) {
    const kept = [];
    const keptSet = new Set();
    for (const rawSlug of compiled.citedSlugs) {
      const lc = String(rawSlug || '').trim().toLowerCase();
      if (!lc) continue;
      if (!allowedSlugs.has(lc)) {
        strippedHallucinatedSlugs.push(lc);
        continue;
      }
      if (!keptSet.has(lc) && groundedBySlug.has(lc)) {
        keptSet.add(lc);
        kept.push(groundedBySlug.get(lc));
      }
    }
    // Always preserve top DB-grounded citations if LLM returned only invalid slugs or omitted valid ones
    for (const g of grounding.groundedFrom || []) {
      const lc = String(g.slug || '').toLowerCase();
      if (!keptSet.has(lc) && allowedSlugs.has(lc)) {
        keptSet.add(lc);
        kept.push(g);
      }
    }
    verifiedGroundedFrom = kept;
  } else {
    verifiedGroundedFrom = (grounding.groundedFrom || []).filter((g) =>
      allowedSlugs.has(String(g.slug || '').toLowerCase()),
    );
  }

  // 3) Compute deterministic 0–100 quality score
  const qualityScore = computeQualityScore({
    optimizedPromptMarkdown: formatted.optimizedPromptMarkdown,
    sections,
    namingFixes: allNamingFixes,
    survivingHighDiagnostics,
    concepts: grounding.concepts || [],
    prerequisites: grounding.prerequisites || [],
    groundedFrom: verifiedGroundedFrom,
    facets,
    variables: compiled.variables || [],
    targetRuntime,
    jouleBundle,
  });

  return {
    synthesisMode: compiled.synthesisMode,
    modelName: compiled.modelName ?? null,
    warning: compiled.warning ?? null,
    sections,
    optimizedPromptMarkdown: formatted.optimizedPromptMarkdown,
    optimizedPromptXml: formatted.optimizedPromptXml,
    jouleBundle,
    variables: compiled.variables || [],
    rationales,
    namingFixes: allNamingFixes,
    concepts: grounding.concepts || [],
    prerequisites: grounding.prerequisites || [],
    groundedFrom: verifiedGroundedFrom,
    qualityScore,
    verification: {
      postLlmNamingAutoFixes: postLlmFixes.length,
      strippedHallucinatedSlugs,
      survivingHighDiagnostics,
      retrievalMode: grounding.retrievalMode ?? 'sqlite-lexical-kg',
    },
  };
}
