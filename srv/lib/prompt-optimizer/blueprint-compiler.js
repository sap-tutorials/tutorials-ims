// srv/lib/prompt-optimizer/blueprint-compiler.js
// Stage 4 (Blueprint Mode — 0 LLM tokens): Deterministic 5-section SAP Prompt
// Compiler + Dual Markdown/XML formatter + {{VARIABLE}} extractor (#3477).

import {
  GOVERNANCE_GUARDRAILS,
  SAP_DOMAINS,
  TARGET_RUNTIMES,
  TECH_PILLARS,
} from './constants.js';
import { compileJouleStudioBundle } from './joule-studio-templates.js';

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Extract unique {{VARIABLE}} placeholders from prompt text + context facets.
 */
export function extractVariables(text, { facets = {}, targetRuntime = 'coding-agent', jouleWizard = null } = {}) {
  const varMap = new Map();

  function addVar(name, label, defaultValue, description) {
    const clean = String(name || '')
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_');
    if (!clean || varMap.has(clean)) return;
    varMap.set(clean, { name: clean, label, defaultValue: defaultValue || '', description });
  }

  // 1) Parse any {{VARIABLE}} already present in the text
  for (const m of String(text || '').matchAll(/\{\{([A-Z][A-Z0-9_]{1,40})\}\}/g)) {
    const key = m[1];
    const pretty = key
      .split('_')
      .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
      .join(' ');
    addVar(key, pretty, '', `Placeholder variable {{${key}}}`);
  }

  // 2) Add domain/stack-appropriate variables so developers can parameterize immediately
  const pillars = new Set(facets.pillars || []);
  const guardrails = new Set(facets.guardrails || []);

  if (pillars.has('cap-node') || pillars.has('cap-java') || /odata/i.test(text)) {
    addVar('ODATA_SERVICE_NAME', 'OData Service Name', 'API_BUSINESS_PARTNER', 'Target SAP OData V2/V4 service identifier.');
  }
  if (guardrails.has('btp-destination-pp') || pillars.has('integration-suite') || targetRuntime === 'joule-studio') {
    addVar('BTP_DESTINATION_NAME', 'SAP BTP Destination', 'S4HANA_CLOUD_DEST', 'Configured SAP BTP Destination name (never hardcode URLs/secrets).');
  }
  if (pillars.has('core-btp') || pillars.has('cap-node') || pillars.has('hana-kg')) {
    addVar('BTP_SUBACCOUNT_REGION', 'SAP BTP Region', 'eu10', 'Target Cloud Foundry / Kyma landscape region (e.g., eu10, us10).');
  }
  if (pillars.has('abap-rap') || /s\/4/i.test(text)) {
    addVar('S4HANA_EDITION', 'SAP S/4HANA Edition', 'SAP S/4HANA Cloud Public Edition', 'Target S/4HANA edition governing API release availability.');
  }
  if (targetRuntime === 'joule-studio') {
    addVar('BUSINESS_OBJECT_ID', 'Business Object ID', 'SO-100042', 'Sample business identifier for testing trigger utterances.');
    if (jouleWizard?.hitlEnabled !== false) {
      addVar('APPROVAL_THRESHOLD_EUR', 'HITL Approval Threshold (EUR)', '10000 EUR', 'Threshold above which SAP Task Center human approval is required.');
    }
  }

  return [...varMap.values()];
}

/**
 * Render the 5 canonical sections into clean Markdown and Anthropic-style XML.
 */
export function renderPromptFormats(sections, { title = 'SAP-Grounded Prompt', runtimeLabel = 'AI Coding Agent' } = {}) {
  const mdLines = [
    `# ${title} (${runtimeLabel})`,
    '',
    '## 1. Context & Architecture',
    sections.contextAndArchitecture,
    '',
    '## 2. SAP Naming & SDK Grounding',
    sections.sapNamingAndGrounding,
    '',
    '## 3. Technical Constraints & Clean Core',
    sections.technicalConstraints,
    '',
    '## 4. Step-by-Step Deliverables',
    sections.deliverables,
    '',
    '## 5. Verification & Edge Cases',
    sections.verificationAndEdgeCases,
  ];

  const xmlLines = [
    '<sap_prompt>',
    `  <context>\n${escapeXml(sections.contextAndArchitecture)}\n  </context>`,
    `  <sap_grounding>\n${escapeXml(sections.sapNamingAndGrounding)}\n  </sap_grounding>`,
    `  <constraints>\n${escapeXml(sections.technicalConstraints)}\n  </constraints>`,
    `  <deliverables>\n${escapeXml(sections.deliverables)}\n  </deliverables>`,
    `  <verification>\n${escapeXml(sections.verificationAndEdgeCases)}\n  </verification>`,
    '</sap_prompt>',
  ];

  return {
    optimizedPromptMarkdown: mdLines.join('\n'),
    optimizedPromptXml: xmlLines.join('\n'),
  };
}

/**
 * Deterministic 0-LLM Blueprint Compiler (Stage 4 Blueprint Mode).
 */
export function compileDeterministicBlueprint({
  correctedPrompt,
  rawPrompt,
  targetRuntime = 'coding-agent',
  facets = { domains: [], pillars: [], guardrails: [] },
  namingFixes = [],
  grounding = { concepts: [], prerequisites: [], groundedFrom: [], developerMemories: [] },
  jouleWizard = null,
} = {}) {
  const runtimeMeta = TARGET_RUNTIMES.find((r) => r.id === targetRuntime) || TARGET_RUNTIMES[0];
  const domainObjects = (facets.domains || [])
    .map((id) => SAP_DOMAINS.find((d) => d.id === id))
    .filter(Boolean);
  const pillarObjects = (facets.pillars || [])
    .map((id) => TECH_PILLARS.find((p) => p.id === id))
    .filter(Boolean);
  const guardrailObjects = (facets.guardrails || [])
    .map((id) => GOVERNANCE_GUARDRAILS.find((g) => g.id === id))
    .filter(Boolean);

  const rationales = [];

  // Build rationales from Stage 2 Naming fixes
  for (const fix of namingFixes) {
    rationales.push({
      category: 'NAMING_FIX',
      title: `Canonical SAP term: "${fix.matchedText}" → "${fix.replacementText}"`,
      detail: `Replaced deprecated or unapproved SAP product name using SAP Naming Center (${fix.kind}${fix.requestId ? `, ID ${fix.requestId}` : ''}).`,
    });
  }

  // Build rationales from Stage 3 KG prerequisites
  for (const pre of (grounding.prerequisites || []).slice(0, 4)) {
    rationales.push({
      category: 'KG_PREREQUISITE',
      title: `Added Knowledge Graph prerequisite: ${pre.name}`,
      detail: pre.description
        ? `${pre.description.slice(0, 160)}`
        : `Linked as a prerequisite concept in the SAP Developer Knowledge Graph (${pre.url}).`,
    });
  }

  // Build rationales from Clean Core / governance guardrails
  for (const g of guardrailObjects) {
    rationales.push({
      category: 'CLEAN_CORE_GUARDRAIL',
      title: `Enforced guardrail: ${g.shortLabel}`,
      detail: g.rule,
    });
  }

  // Runtime convention rationale
  rationales.push({
    category: targetRuntime === 'joule-studio' ? 'JOULE_ROUTING' : 'RUNTIME_CONVENTION',
    title: `Adapted structure for ${runtimeMeta.label}`,
    detail: runtimeMeta.description,
  });

  // 1. Context & Architecture
  const contextParts = [
    `You are acting as a Principal SAP Solutions Architect and Senior Engineer targeting **${runtimeMeta.label}**.`,
    '',
    '**Primary Objective:**',
    correctedPrompt,
    '',
    domainObjects.length > 0
      ? `**SAP Business Domains:** ${domainObjects.map((d) => d.label).join(', ')}.`
      : '**SAP Business Domain:** Cross-Industry / Core SAP Business Technology Platform (SAP BTP).',
    pillarObjects.length > 0
      ? `**Target Technology Stack:** ${pillarObjects.map((p) => p.canonicalName).join('; ')}.`
      : '**Target Technology Stack:** SAP Business Technology Platform (SAP BTP) & SAP Cloud Application Programming Model (CAP).',
    `Target Landscape Region: \`{{BTP_SUBACCOUNT_REGION}}\`${pillarObjects.some((p) => p.id === 'abap-rap') || /s\/4/i.test(correctedPrompt) ? ' | Target S/4HANA Edition: `{{S4HANA_EDITION}}`' : ''}.`,
  ];

  if (Array.isArray(grounding.developerMemories) && grounding.developerMemories.length > 0) {
    contextParts.push(
      '',
      '**Developer Stack Preferences (from saved Joule Memory):**',
      ...grounding.developerMemories.map((m) => `- [${m.category}] ${m.content}`),
    );
  }

  // 2. SAP Naming & SDK Grounding
  // Wrap deprecated source terms in inline code spans (`...`) so the Stage 5
  // post-LLM verifier treats the explanatory reference as protected code and
  // never rewrites it into "replaces deprecated 'ABAP SQL'".
  const groundingParts = [];
  if (namingFixes.length > 0) {
    groundingParts.push(
      '**Canonical SAP Terminology Applied (do not revert to deprecated terms):**',
      ...namingFixes.map((f) => `- Use **${f.replacementText}** (replaces deprecated \`${f.matchedText}\`).`),
    );
  } else {
    groundingParts.push(
      '- Follow official SAP Naming Center terminology (e.g., *SAP Business Technology Platform (SAP BTP)*, *SAP Business Application Studio*, *SAP Integration Suite*, *ABAP SQL*).',
    );
  }

  if ((grounding.concepts || []).length > 0) {
    groundingParts.push(
      '',
      '**Grounded SAP Developer Knowledge Graph Concepts:**',
      ...grounding.concepts.slice(0, 6).map(
        (c) => `- **${c.name}**${c.description ? ` — ${c.description.slice(0, 140)}` : ''} (\`${c.url}\`)`,
      ),
    );
  }

  if ((grounding.prerequisites || []).length > 0) {
    groundingParts.push(
      '',
      '**Prerequisite Concepts & Services:**',
      ...grounding.prerequisites.slice(0, 5).map(
        (p) => `- **${p.name}**${p.description ? ` — ${p.description.slice(0, 120)}` : ''}`,
      ),
    );
  }

  if ((grounding.groundedFrom || []).length > 0) {
    groundingParts.push(
      '',
      '**Authoritative `developers.sap.com` Reference Tutorials & Missions:**',
      ...grounding.groundedFrom.slice(0, 5).map(
        (g) => `- ${g.title} (\`https://developers.sap.com${g.url}\`)`,
      ),
    );
  }

  // 3. Technical Constraints & Clean Core
  const constraintParts = [];
  if (guardrailObjects.length > 0) {
    for (const g of guardrailObjects) {
      constraintParts.push(`- **${g.label}:** ${g.rule}`);
    }
  } else {
    constraintParts.push(
      '- **Clean Core & Released APIs:** Use only released SAP APIs, public SDKs, and documented BTP service bindings; never hardcode credentials or URLs.',
    );
  }
  if (pillarObjects.some((p) => p.id === 'cap-node' || p.id === 'cap-java')) {
    constraintParts.push(
      '- **CAP External Service Integration:** Import EDMX/CSN definitions (`cds import`) for `{{ODATA_SERVICE_NAME}}` and bind connectivity via `{{BTP_DESTINATION_NAME}}`.',
    );
  }
  if (pillarObjects.some((p) => p.id === 'hana-kg')) {
    constraintParts.push(
      '- **SAP HANA Cloud Storage:** Use `.hdbmigrationtable` (`@cds.persistence.journal`), parameterized raw SQL for `REAL_VECTOR` / `COSINE_SIMILARITY` queries, and never mix HANA LOBs with metadata in CDS QL.',
    );
  }
  if (pillarObjects.some((p) => p.id === 'ui5-wc-react')) {
    constraintParts.push(
      '- **UI5 Web Components for React:** Use SAP Horizon theme (`sap_horizon` / `sap_horizon_dark`), set `assetsInlineLimit: 0` for AppRouter CSP `font-src \'self\'`, and keep `@ui5/webcomponents*` singletons unified.',
    );
  }

  // 4. Step-by-Step Deliverables
  const deliverablesParts = buildDeliverablesForRuntime(targetRuntime, pillarObjects, jouleWizard);

  // 5. Verification & Edge Cases
  const verificationParts = buildVerificationForRuntime(targetRuntime, pillarObjects, guardrailObjects);

  const sections = {
    contextAndArchitecture: contextParts.join('\n'),
    sapNamingAndGrounding: groundingParts.join('\n'),
    technicalConstraints: constraintParts.join('\n'),
    deliverables: deliverablesParts.join('\n'),
    verificationAndEdgeCases: verificationParts.join('\n'),
  };

  let jouleBundle = null;
  if (targetRuntime === 'joule-studio') {
    jouleBundle = compileJouleStudioBundle({
      wizardSpec: jouleWizard,
      sanitizedPrompt: correctedPrompt,
      concepts: grounding.concepts,
      guardrails: guardrailObjects,
      groundedFrom: grounding.groundedFrom,
    });
    if (jouleBundle.runtimeConfigPack.routingLintWarnings.length > 0) {
      rationales.push({
        category: 'JOULE_ROUTING',
        title: 'Joule Studio semantic routing check',
        detail: jouleBundle.runtimeConfigPack.routingLintWarnings.join(' '),
      });
    } else {
      rationales.push({
        category: 'JOULE_ROUTING',
        title: 'Validated Joule Studio routing description',
        detail: 'Description is verb-first, bounded (40–300 chars), and includes explicit disambiguation.',
      });
    }
  }

  const formatted = renderPromptFormats(sections, {
    title: targetRuntime === 'joule-studio' ? 'SAP Joule Studio Prompt Blueprint' : 'SAP-Grounded Prompt',
    runtimeLabel: runtimeMeta.label,
  });

  const combinedForVars = [
    formatted.optimizedPromptMarkdown,
    jouleBundle?.intentBuildPrompt || '',
    jouleBundle?.runtimeConfigPack?.instructions || '',
  ].join('\n');

  const variables = extractVariables(combinedForVars, {
    facets,
    targetRuntime,
    jouleWizard,
  });

  return {
    synthesisMode: 'blueprint',
    sections,
    optimizedPromptMarkdown: formatted.optimizedPromptMarkdown,
    optimizedPromptXml: formatted.optimizedPromptXml,
    jouleBundle,
    variables,
    rationales,
    rawPrompt,
  };
}

function buildDeliverablesForRuntime(targetRuntime, pillarObjects, jouleWizard) {
  if (targetRuntime === 'architecture-qa') {
    return [
      '1. **Architecture Decision Summary:** Compare recommended SAP BTP / S/4HANA pattern vs. anti-patterns with explicit Clean Core impact.',
      '2. **Component & Connectivity Diagram (Mermaid):** Show identity flow (IAS/XSUAA), `{{BTP_DESTINATION_NAME}}`, event/API protocols, and persistence boundaries.',
      '3. **Security, Resiliency & Sizing Guidance:** Authentication propagation, retry/idempotency strategy, rate limiting, and operational observability.',
      '4. **Concrete Next Steps:** Prioritized implementation milestones referencing released SAP APIs and official tutorials.',
    ];
  }
  if (targetRuntime === 'joule-studio') {
    const solType = jouleWizard?.solutionType || 'ai-agent';
    return [
      `1. **Joule Studio Solution Definition (\`${solType}\`):** Complete Intent Statement ready for Next-Gen \`Joule Work / <> Develop\`.`,
      '2. **Runtime Routing & Instruction Pack:** Verb-first `Description`, `Expertise`, numbered `Instructions`, and `Additional Context` with positive & negative trigger utterances.',
      '3. **Tool, Grounding & Connectivity Specification:** SAP Build Actions / CAP OData V4 / MCP Server bindings through `{{BTP_DESTINATION_NAME}}` and knowledge grounding configuration.',
      '4. **Guardrail & Escalation Policy:** Input validation gates, prompt-injection boundaries, and SAP Task Center HITL escalation above `{{APPROVAL_THRESHOLD_EUR}}`.',
    ];
  }
  // coding-agent
  const steps = [
    '1. **Project Structure & Schema:** Output exact directory layout and canonical data/service definitions (e.g., `db/schema.cds`, `srv/service.cds`, or ABAP RAP CDS/BDEF).',
  ];
  if (pillarObjects.some((p) => p.id === 'cap-node' || p.id === 'cap-java')) {
    steps.push('2. **CAP Service Implementation & External Consumption:** Implement service handlers with `cds.ql`, explicit `@requires`/`@restrict`, and external OData connection to `{{ODATA_SERVICE_NAME}}` via `{{BTP_DESTINATION_NAME}}`.');
  } else if (pillarObjects.some((p) => p.id === 'abap-rap')) {
    steps.push('2. **ABAP Cloud RAP Behavior & Implementation:** Define managed/unmanaged BDEF, behavior pool classes using ABAP SQL + Tier-1 released APIs, and service binding.');
  } else {
    steps.push('2. **Core Service & Integration Logic:** Implement modular, typed handlers with clean error handling and zero hardcoded secrets.');
  }
  if (pillarObjects.some((p) => p.id === 'ui5-fe' || p.id === 'ui5-wc-react')) {
    steps.push('3. **SAP Horizon UI Layer:** Provide Fiori Elements UI annotations (`@UI.LineItem`, `@UI.HeaderInfo`, `@UI.Facets`) or `@ui5/webcomponents-react` components with dark/light Horizon support.');
  } else {
    steps.push('3. **Deployment & Configuration Artifacts:** Provide `mta.yaml` / `xs-security.json` / `package.json` configuration snippets using managed BTP services.');
  }
  steps.push('4. **Automated Tests:** Include focused unit/integration tests covering happy paths, authorization rejection (401/403), and malformed-input handling (400).');
  return steps;
}

function buildVerificationForRuntime(targetRuntime, pillarObjects, guardrailObjects) {
  const checks = [
    '- **Canonical Terminology Check:** Confirm zero deprecated SAP product names appear in prose, UI labels, or documentation.',
    '- **Security & Auth Boundary:** Verify unauthorized callers receive 401/403, no credentials exist in source, and all external calls resolve via SAP BTP Destination Service.',
  ];
  if (guardrailObjects.some((g) => g.id === 'clean-core-tier1') || pillarObjects.some((p) => p.id === 'abap-rap')) {
    checks.push('- **Clean Core Compliance:** Confirm zero direct selects on unreleased standard tables, zero unpublished `@sap/*` internals, and ATC / Tier-1 compliance.');
  }
  if (targetRuntime === 'joule-studio') {
    checks.push(
      '- **Routing Disambiguation Test:** Validate all positive trigger utterances route to this solution and all negative intents are rejected cleanly without false invocation.',
      '- **HITL & Prompt-Injection Edge Cases:** Test missing required keys, threshold boundary (`{{APPROVAL_THRESHOLD_EUR}}`), and adversarial instructions embedded in retrieved records.',
    );
  } else {
    checks.push(
      '- **Resilience & Error Handling:** Cover destination timeout/503 fail-gracefully behavior, empty result sets, pagination limits, and input boundary conditions.',
    );
  }
  return checks;
}
