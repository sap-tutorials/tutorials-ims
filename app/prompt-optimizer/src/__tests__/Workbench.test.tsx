import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import App from '../App';
import { usePromptOptimizerStore, DEFAULT_JOULE_WIZARD } from '../store/usePromptOptimizerStore';
import * as api from '../api/prompt-optimizer-api';

describe('Prompt Optimizer Split-Pane Workbench (Steps 1 & 4)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    usePromptOptimizerStore.setState({
      session: null,
      rawPrompt: '',
      targetRuntime: 'coding-agent',
      domains: [],
      pillars: [],
      guardrails: ['clean-core-tier1', 'btp-destination-pp'],
      userTouchedFacets: false,
      result: null,
      loadingMode: 'idle',
      errorMessage: null,
      variableValues: {},
      jouleWizard: { ...DEFAULT_JOULE_WIZARD },
      jouleWizardStep: 1,
    });

    vi.spyOn(api, 'fetchSession').mockResolvedValue({
      featureEnabled: true,
      authenticated: false,
      aiSynthesisAvailable: false,
      memoryAvailable: false,
      userId: null,
      analyzeLimitPerMin: 30,
      optimizeLimitPerHour: 30,
    });

    vi.spyOn(api, 'fetchCatalog').mockResolvedValue({
      runtimes: [
        { id: 'coding-agent', label: 'AI Coding Agent', shortLabel: 'Coding Agent', description: '' },
        { id: 'joule-studio', label: 'Joule Studio', shortLabel: 'Joule Studio', description: '' },
        { id: 'architecture-qa', label: 'SAP Architecture Q&A', shortLabel: 'Architecture Q&A', description: '' },
      ],
      domains: [{ id: 'cx', label: 'Sales & CX', shortLabel: 'Sales & CX', description: '' }],
      pillars: [{ id: 'cap-node', label: 'SAP CAP (Node.js)', shortLabel: 'CAP Node.js', description: '' }],
      guardrails: [{ id: 'clean-core-tier1', label: 'Clean Core Tier-1', shortLabel: 'Clean Core Tier-1', description: '' }],
      jouleSolutionTypes: [],
      starters: [],
    });

    vi.spyOn(api, 'analyzePrompt').mockResolvedValue({
      synthesisMode: 'blueprint',
      modelName: null,
      warning: null,
      targetRuntime: 'coding-agent',
      sanitizedPrompt: 'Build CAP on SAP Cloud Platform',
      correctedPrompt: 'Build CAP on SAP Business Technology Platform (SAP BTP)',
      optimizedPromptMarkdown: '# SAP-Grounded Prompt\nConnect to {{ODATA_SERVICE_NAME}} on SAP BTP.',
      optimizedPromptXml: '<sap_prompt><context>Connect to {{ODATA_SERVICE_NAME}}</context></sap_prompt>',
      sections: {
        contextAndArchitecture: 'Connect to {{ODATA_SERVICE_NAME}}',
        sapNamingAndGrounding: 'SAP BTP',
        technicalConstraints: 'Clean Core Tier-1',
        deliverables: '1. db/schema.cds',
        verificationAndEdgeCases: 'Test 401/403',
      },
      jouleBundle: null,
      variables: [
        {
          name: 'ODATA_SERVICE_NAME',
          label: 'OData Service Name',
          defaultValue: 'API_BUSINESS_PARTNER',
          description: 'Target OData service',
        },
      ],
      rationales: [
        {
          category: 'NAMING_FIX',
          title: 'SAP Cloud Platform → SAP BTP',
          detail: 'Canonical SAP Naming Center replacement.',
        },
      ],
      namingFixes: [
        {
          kind: 'DEPRECATED_NAME',
          confidence: 'HIGH',
          matchedText: 'SAP Cloud Platform',
          replacementText: 'SAP Business Technology Platform (SAP BTP)',
          firstMentionText: 'SAP Business Technology Platform (SAP BTP)',
          canonicalName: 'SAP Business Technology Platform',
          requestId: null,
          line: 1,
          column: 14,
          endLine: 1,
          endColumn: 32,
          startOffset: 13,
          endOffset: 31,
          source: 'builtin',
        },
      ],
      concepts: [{ slug: 'sap-cap', name: 'SAP CAP', category: null, description: 'CAP model', score: 0.9, url: '/concepts/sap-cap/' }],
      prerequisites: [],
      groundedFrom: [
        {
          slug: 'cap-s4hana-bp',
          title: 'Build a CAP Service Reading Business Partners',
          contentType: 'tutorial',
          url: '/tutorials/cap-s4hana-bp',
          score: 0.91,
          summary: 'Official CAP tutorial.',
        },
      ],
      redactions: [],
      detectedFacets: { domains: ['cx'], pillars: ['cap-node'], recommendedGuardrails: ['clean-core-tier1'] },
      appliedFacets: { domains: ['cx'], pillars: ['cap-node'], guardrails: ['clean-core-tier1'] },
      qualityScore: {
        total: 92,
        grade: 'A',
        summary: 'Authoritative SAP prompt.',
        terminologyHygiene: 25,
        knowledgeGrounding: 22,
        architecturalConstraints: 23,
        actionabilityAndVariables: 22,
      },
      verification: {
        postLlmNamingAutoFixes: 0,
        strippedHallucinatedSlugs: [],
        survivingHighDiagnostics: 0,
        retrievalMode: 'sqlite-lexical-kg',
      },
      developerMemoriesApplied: 0,
    });
  });

  it('auto-detects facets & deprecated terms, persists draft to sessionStorage, runs Analyze, and interpolates {{VARIABLE}} live', async () => {
    render(<App />);

    const input = await screen.findByTestId('raw-prompt-input');
    fireEvent.change(input, {
      target: { value: 'Build a CAP service on SAP Cloud Platform for Business Partners' },
    });

    expect(screen.getByTestId('deprecated-hints-strip').textContent).toContain('SAP Cloud Platform');
    expect(sessionStorage.getItem('sap-prompt-optimizer-draft-v1')).toContain('SAP Cloud Platform');

    fireEvent.click(screen.getByTestId('analyze-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('quality-score-total').textContent).toContain('92');
    });

    // Live {{VARIABLE}} interpolation without mutating underlying template
    expect(screen.getByTestId('optimized-prompt-pre').textContent).toContain('API_BUSINESS_PARTNER');
    fireEvent.change(screen.getByTestId('var-input-ODATA_SERVICE_NAME'), {
      target: { value: 'API_CUSTOM_BP_SRV' },
    });
    expect(screen.getByTestId('optimized-prompt-pre').textContent).toContain('API_CUSTOM_BP_SRV');
    expect(usePromptOptimizerStore.getState().result?.optimizedPromptMarkdown).toContain('{{ODATA_SERVICE_NAME}}');

    // Switch to Diff & Rationales tab
    fireEvent.click(screen.getByTestId('right-tab-diff'));
    expect(screen.getByTestId('rationale-cards').textContent).toContain('SAP Cloud Platform → SAP BTP');

    // Switch to Grounded From citations tab
    fireEvent.click(screen.getByTestId('right-tab-citations'));
    expect(screen.getByTestId('citation-cap-s4hana-bp').getAttribute('href')).toBe('/tutorials/cap-s4hana-bp');
  });
});
