// test/unit/prompt-optimizer-joule.test.js
// Unit tests for Step 3: 4-Step SAP Joule Studio Guided Flow, 3-question
// Solution Classifier, Routing Description Linter, and Dual Output Bundle.

import { describe, it, expect } from 'vitest';
import {
  classifyJouleSolutionType,
  lintJouleRoutingDescription,
  compileJouleStudioBundle,
  toJouleIdentifier,
} from '../../srv/lib/prompt-optimizer/joule-studio-templates.js';

describe('Prompt Optimizer — Joule Studio Guided Flow & Dual Output Bundle', () => {
  it('3-question classifier maps each combination to the right Joule Studio solution type', () => {
    expect(classifyJouleSolutionType({ extendsStandardSapAgent: true }).recommendedType).toBe('agent-extension');
    expect(classifyJouleSolutionType({ triggeredByWebhookOrEvent: true }).recommendedType).toBe('n8n-workflow');
    expect(classifyJouleSolutionType({ requiresAutonomousPlanning: true }).recommendedType).toBe('ai-agent');
    expect(classifyJouleSolutionType({}).recommendedType).toBe('joule-skill');
  });

  it('lints Joule routing descriptions for verb-first, length bounds, vague catch-alls, and negative-intent boundary', () => {
    const bad = lintJouleRoutingDescription('A general assistant that helps with everything', {
      hasNegativeIntents: true,
    });
    expect(bad.some((w) => /strong action verb/i.test(w))).toBe(true);
    expect(bad.some((w) => /vague catch-all/i.test(w))).toBe(true);
    expect(bad.some((w) => /Do not use for/i.test(w))).toBe(true);

    const good = lintJouleRoutingDescription(
      'Analyze delayed SAP S/4HANA sales orders and propose plant shortage alternatives via CAP OData V4. Do not use for finance postings.',
      { hasNegativeIntents: true },
    );
    expect(good).toEqual([]);
  });

  it('generates clean snake_case identifiers', () => {
    expect(toJouleIdentifier('AP Invoice Compliance Extension!')).toBe('ap_invoice_compliance_extension');
    expect(toJouleIdentifier('123 Bad Start')).toBe('sap_123_bad_start');
  });

  it('compiles dual output bundle (Intent-Based Build Prompt + Copy-Ready Runtime Pack) for all 4 solution types', () => {
    for (const solutionType of ['joule-skill', 'ai-agent', 'agent-extension', 'n8n-workflow']) {
      const bundle = compileJouleStudioBundle({
        wizardSpec: {
          solutionType,
          solutionName: `Test ${solutionType} Solution`,
          businessOutcome: 'Validate blocked supplier invoices and route high-value exceptions to SAP Task Center',
          referenceDomain: 'Source-to-Pay / Accounts Payable',
          targetPersona: 'Accounts Payable Specialist',
          standardAgentName: 'SAP AP Invoice Agent',
          positiveTriggers: ['Check blocked invoice {{INVOICE_ID}}', 'Explain variance for PO {{PO_ID}}'],
          negativeIntents: ['HR payroll queries'],
          tools: ['CAP OData V4 Service', 'MCP Server (@cap-js/mcp)', 'SAP Task Center'],
          groundingSource: 'sap-btp-document-grounding',
          authMode: 'principal-propagation',
          destinationVar: '{{S4HANA_AP_DEST}}',
          requireInputValidation: true,
          hitlEnabled: true,
          hitlThreshold: '{{APPROVAL_THRESHOLD_EUR}}',
        },
        sanitizedPrompt: 'Validate blocked supplier invoices',
      });

      expect(bundle.solutionType).toBe(solutionType);
      expect(bundle.intentBuildPrompt).toContain('# Intent Statement');
      expect(bundle.intentBuildPrompt).toContain('SAP Task Center');
      expect(bundle.intentBuildPrompt).toContain('{{S4HANA_AP_DEST}}');
      expect(bundle.runtimeConfigPack.name).toBe(`Test ${solutionType} Solution`);
      expect(bundle.runtimeConfigPack.identifier).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(bundle.runtimeConfigPack.description.length).toBeGreaterThanOrEqual(40);
      expect(bundle.runtimeConfigPack.description.length).toBeLessThanOrEqual(300);
      expect(bundle.runtimeConfigPack.routingLintWarnings).toEqual([]);
      expect(bundle.runtimeConfigPack.expertise).toContain('Accounts Payable');
      expect(bundle.runtimeConfigPack.instructions).toContain('Validate Inputs First');
      expect(bundle.runtimeConfigPack.additionalContext).toContain('{{S4HANA_AP_DEST}}');
      expect(bundle.runtimeConfigPack.skillHookMcpSpec.length).toBeGreaterThan(40);
    }
  });
});
