// srv/lib/prompt-optimizer/verifier-scorer.js
// Stage 5: Deterministic Post-LLM Verifier & 0-100 Prompt Quality Scorer (#3477).
//
// Invariants enforced on EVERY response (Blueprint & AI Synthesis):
//   1. Re-audits synthesized Markdown, XML, and Joule Bundle fields against SAP
//      Naming Center + Tranches 1 & 2 registry; auto-replaces any leaked deprecated term
//      while preserving explanatory "(replaces deprecated `...`)" annotations.
//   2. Strictly intersects `groundedFrom[]` slugs AND scrubs any invented
//      developers.sap.com tutorial/mission/concept URLs inside generated text against
//      the Stage 3 DB allowlist (`allowedSlugs`) — ZERO hallucinated URLs.
//   3. Strips any EXCLUDED_NAMING_COLUMNS defensively from all naming diagnostics
//      and marks each diagnostic with `applied: boolean`.
//   4. Preserves `hasNegativeIntents` when linting Joule Studio routing descriptions.
//   5. Computes deterministic 0–100 `qualityScore` across 4 transparent sub-scores (0–25 each).

import {
  auditPromptNaming,
  applyNamingFixes,
  projectPublicNamingDiagnostic,
} from './naming-grounder.js';
import { renderPromptFormats } from './blueprint-compiler.js';
import { TARGET_RUNTIMES } from './constants.js';
import { lintJouleRoutingDescription } from './joule-studio-templates.js';

// Explanatory pattern emitted when documenting which deprecated term was replaced.
// Both inline code (`...`) and quoted ("...") forms are protected from self-rewriting.
const EXPLANATORY_DEPRECATED_RE = /\(replaces deprecated\s+(?:`[^`]+`|"[^"]+"|'[^']+')\)/gi;

function findExplanatoryRanges(text) {
  const ranges = [];
  if (!text) return ranges;
  EXPLANATORY_DEPRECATED_RE.lastIndex = 0;
  for (const m of text.matchAll(EXPLANATORY_DEPRECATED_RE)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

function overlapsRange(start, end, ranges) {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true;
  }
  return false;
}

/**
 * Re-audit and auto-fix any surviving deprecated SAP product names in a text block,
 * ignoring protected code ranges and explanatory `(replaces deprecated ...)` clauses.
 */
async function sanitizeOutputText(text) {
  if (!text || typeof text !== 'string') return { text: String(text || ''), leakedFixes: [] };
  const diags = await auditPromptNaming(text);
  const explanatoryRanges = findExplanatoryRanges(text);
  const highDiags = diags.filter(
    (d) =>
      d.confidence === 'HIGH' &&
      d.kind !== 'APPROVED_ABBR' &&
      !overlapsRange(d.startOffset, d.endOffset, explanatoryRanges),
  );
  if (highDiags.length === 0) return { text, leakedFixes: [] };
  const { text: fixed, appliedFixes } = applyNamingFixes(text, highDiags, { includeAbbreviations: false });
  return { text: fixed, leakedFixes: appliedFixes };
}

/**
 * Scan generated text for any developers.sap.com tutorial/mission/concept URLs
 * (both Markdown links `[Label](url)` and bare URLs / inline-code URLs) whose slug
 * is NOT in the Stage 3 DB `allowedSlugs` allowlist, and strip invented links so
 * zero hallucinated developers.sap.com URLs ever reach the caller.
 */
export function scrubHallucinatedPortalUrls(text, allowedSlugs) {
  if (!text || typeof text !== 'string') return { text: String(text || ''), strippedSlugs: [] };
  const allow = allowedSlugs instanceof Set ? allowedSlugs : new Set();
  const stripped = [];

  const extractPortalSlug = (url) => {
    const clean = String(url || '').trim().replace(/[),.;:`'"]+$/, '');
    const mTut = clean.match(/(?:https?:\/\/developers\.sap\.com)?\/(tutorials|concepts)\/([a-z0-9][a-z0-9-]{1,120})\/?(?:[#?].*)?$/i);
    if (mTut) return mTut[2].toLowerCase();
    const mMission = clean.match(/(?:https?:\/\/developers\.sap\.com)?\/mission\.([a-z0-9][a-z0-9-]{1,120})\.html(?:[#?].*)?$/i);
    if (mMission) return mMission[1].toLowerCase();
    return null;
  };

  // 1) Markdown links: [Label](url)
  let out = text.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/developers\.sap\.com)?\/(?:tutorials\/[a-z0-9-]+|concepts\/[a-z0-9-]+\/?|mission\.[a-z0-9-]+\.html)[^)]*)\)/gi,
    (full, label, url) => {
      const slug = extractPortalSlug(url);
      if (slug && !allow.has(slug)) {
        stripped.push(slug);
        return label;
      }
      return full;
    },
  );

  // 2) Bare or backticked developers.sap.com URLs
  out = out.replace(
    /`?https?:\/\/developers\.sap\.com\/(?:tutorials\/[a-z0-9-]+|concepts\/[a-z0-9-]+\/?|mission\.[a-z0-9-]+\.html)[^\s)`"']*`?/gi,
    (full) => {
      const slug = extractPortalSlug(full);
      if (slug && !allow.has(slug)) {
        stripped.push(slug);
        return '[unverified reference removed]';
      }
      return full;
    },
  );

  return { text: out, strippedSlugs: [...new Set(stripped)] };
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
  const terminologyHygiene = Math.max(0, 25 - survivingHighDiagnostics * 8);

  // 2) Knowledge Grounding (0–25)
  let knowledgeGrounding = 6;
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
  actionabilityAndVariables += filledSections * 3;
  actionabilityAndVariables += Math.min(6, variables.length * 2);
  if (/\n\s*1\.\s+/.test(String(sections.deliverables || '')) || /^1\.\s+/.test(String(sections.deliverables || ''))) {
    actionabilityAndVariables += 4;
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
  stage2AppliedSet = new Set(),
  grounding = { concepts: [], prerequisites: [], groundedFrom: [], allowedSlugs: new Set() },
  facets = {},
  targetRuntime = 'coding-agent',
  jouleWizard = null,
} = {}) {
  const runtimeMeta = TARGET_RUNTIMES.find((r) => r.id === targetRuntime) || TARGET_RUNTIMES[0];

  const allowedSlugs = grounding.allowedSlugs instanceof Set
    ? grounding.allowedSlugs
    : new Set((grounding.groundedFrom || []).map((g) => String(g.slug || '').toLowerCase()));

  const strippedHallucinatedSet = new Set();

  // 1) Re-audit each canonical section: auto-fix leaked deprecated terms AND scrub invented portal URLs
  const sections = { ...(compiled.sections || {}) };
  const postLlmFixes = [];
  for (const key of [
    'contextAndArchitecture',
    'sapNamingAndGrounding',
    'technicalConstraints',
    'deliverables',
    'verificationAndEdgeCases',
  ]) {
    const namingRes = await sanitizeOutputText(sections[key]);
    const urlRes = scrubHallucinatedPortalUrls(namingRes.text, allowedSlugs);
    sections[key] = urlRes.text;
    for (const f of namingRes.leakedFixes) postLlmFixes.push(f);
    for (const s of urlRes.strippedSlugs) strippedHallucinatedSet.add(s);
  }

  // Re-render Markdown + XML from verified sections so both formats stay 100% consistent
  const formatted = renderPromptFormats(sections, {
    title: targetRuntime === 'joule-studio'
      ? (compiled.synthesisMode === 'ai' ? 'SAP Joule Studio Optimized Prompt' : 'SAP Joule Studio Prompt Blueprint')
      : (compiled.synthesisMode === 'ai' ? 'SAP-Grounded Optimized Prompt' : 'SAP-Grounded Prompt'),
    runtimeLabel: runtimeMeta.label,
  });

  // Also sanitize Joule Studio bundle fields (naming + URLs) and preserve hasNegativeIntents
  const hasNegativeIntents =
    (Array.isArray(jouleWizard?.negativeIntents) && jouleWizard.negativeIntents.length > 0) ||
    Boolean(compiled.jouleBundle?.runtimeConfigPack?.additionalContext?.includes('Negative Examples:'));

  let jouleBundle = compiled.jouleBundle ? structuredClone(compiled.jouleBundle) : null;
  if (jouleBundle) {
    const bpNaming = await sanitizeOutputText(jouleBundle.intentBuildPrompt);
    const bpUrl = scrubHallucinatedPortalUrls(bpNaming.text, allowedSlugs);
    jouleBundle.intentBuildPrompt = bpUrl.text;
    for (const f of bpNaming.leakedFixes) postLlmFixes.push(f);
    for (const s of bpUrl.strippedSlugs) strippedHallucinatedSet.add(s);

    if (jouleBundle.runtimeConfigPack) {
      for (const field of ['name', 'description', 'expertise', 'instructions', 'additionalContext', 'skillHookMcpSpec']) {
        const frNaming = await sanitizeOutputText(jouleBundle.runtimeConfigPack[field]);
        const frUrl = scrubHallucinatedPortalUrls(frNaming.text, allowedSlugs);
        jouleBundle.runtimeConfigPack[field] = frUrl.text;
        for (const f of frNaming.leakedFixes) postLlmFixes.push(f);
        for (const s of frUrl.strippedSlugs) strippedHallucinatedSet.add(s);
      }
      jouleBundle.runtimeConfigPack.routingLintWarnings = lintJouleRoutingDescription(
        jouleBundle.runtimeConfigPack.description,
        { hasNegativeIntents },
      );
    }
  }

  // Verify zero surviving HIGH deprecated terms outside protected/explanatory ranges
  const remainingDiags = await auditPromptNaming(formatted.optimizedPromptMarkdown);
  const remainingExplanatory = findExplanatoryRanges(formatted.optimizedPromptMarkdown);
  const survivingHighDiagnostics = remainingDiags.filter(
    (d) =>
      d.confidence === 'HIGH' &&
      d.kind !== 'APPROVED_ABBR' &&
      !overlapsRange(d.startOffset, d.endOffset, remainingExplanatory),
  ).length;

  // Merge Stage 2 + post-LLM naming fixes, strictly projected to public-safe fields + applied flag
  const seenFixKey = new Set();
  const allNamingFixes = [];
  const postAppliedKeys = new Set(
    postLlmFixes.map((f) => `${String(f.matchedText || '').toLowerCase()}->${String(f.replacementText || '').toLowerCase()}`),
  );
  for (const rawFix of [...stage2NamingFixes, ...postLlmFixes]) {
    const pub = projectPublicNamingDiagnostic(rawFix);
    if (!pub) continue;
    const dedupKey = `${pub.matchedText.toLowerCase()}->${pub.replacementText.toLowerCase()}`;
    if (seenFixKey.has(dedupKey)) continue;
    seenFixKey.add(dedupKey);
    allNamingFixes.push({
      ...pub,
      applied: stage2AppliedSet.has(dedupKey) || postAppliedKeys.has(dedupKey),
    });
  }

  // Add rationales for any genuinely leaked post-LLM auto-fixes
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
  const groundedBySlug = new Map(
    (grounding.groundedFrom || []).map((g) => [String(g.slug || '').toLowerCase(), g]),
  );

  let verifiedGroundedFrom;
  if (Array.isArray(compiled.citedSlugs) && compiled.citedSlugs.length > 0) {
    const kept = [];
    const keptSet = new Set();
    for (const rawSlug of compiled.citedSlugs) {
      const lc = String(rawSlug || '').trim().toLowerCase();
      if (!lc) continue;
      if (!allowedSlugs.has(lc)) {
        strippedHallucinatedSet.add(lc);
        continue;
      }
      if (!keptSet.has(lc) && groundedBySlug.has(lc)) {
        keptSet.add(lc);
        kept.push(groundedBySlug.get(lc));
      }
    }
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
      strippedHallucinatedSlugs: [...strippedHallucinatedSet],
      survivingHighDiagnostics,
      retrievalMode: grounding.retrievalMode ?? 'sqlite-lexical-kg',
    },
  };
}
