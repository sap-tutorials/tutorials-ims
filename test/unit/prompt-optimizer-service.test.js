// test/unit/prompt-optimizer-service.test.js
// Scoped unit tests for PromptOptimizerService (/prompt-optimizer-api):
//   - Feature flag gating (503 when OFF, active when ON)
//   - Anonymous session(), catalog(), analyze() (0 LLM tokens)
//   - Authenticated optimize() + 401 when anonymous
//   - Post-LLM Verifier: auto-fixes leaked deprecated terms & strips hallucinated slugs
//   - Content visibility: excludes VETOED/unpublished concepts and UNLISTED/ROLE_GATED/INACTIVE tutorials

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { __setFlagForTest, __resetFlagsForTest } from '../../srv/lib/feature-flags/db-flags.js';
import { _resetFallbackForTest } from '../../srv/lib/rate-limit/shared-limiter.js';
import { _setTestPromptOptimizerModel } from '../../srv/lib/prompt-optimizer/llm-synthesizer.js';
import { EXCLUDED_NAMING_COLUMNS } from '../../srv/lib/prompt-optimizer/constants.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET, POST } = test('serve', 'all', '--in-memory');

const DEV_AUTH = { auth: { username: 'developer', password: 'developer' } };

describe('PromptOptimizerService (/prompt-optimizer-api)', () => {
  beforeEach(async () => {
    _resetFallbackForTest();
    _setTestPromptOptimizerModel(null);
    __setFlagForTest('PROMPT_OPTIMIZER_ENABLED', true);

    const { Concepts, ConceptEdges, Tutorials, TutorialConceptLinks } = cds.entities('com.sap.developers.ims');
    await DELETE.from(TutorialConceptLinks);
    await DELETE.from(ConceptEdges);
    await DELETE.from(Tutorials);
    await DELETE.from(Concepts);

    const cCapId = cds.utils.uuid();
    const cBtpId = cds.utils.uuid();
    const cVetoedId = cds.utils.uuid();
    const cUnpubId = cds.utils.uuid();

    await INSERT.into(Concepts).entries([
      {
        ID: cCapId,
        slug: 'sap-cap-model',
        name: 'SAP Cloud Application Programming Model',
        description: 'Framework of languages, libraries, and tools for building enterprise-grade services and applications.',
        status: 'ACTIVE',
        publishedAt: '2026-01-10T00:00:00Z',
      },
      {
        ID: cBtpId,
        slug: 'sap-btp-destination',
        name: 'SAP BTP Destination Service',
        description: 'Managed outbound connectivity service on SAP BTP.',
        status: 'ACTIVE',
        publishedAt: '2026-01-10T00:00:00Z',
      },
      {
        ID: cVetoedId,
        slug: 'vetoed-cap-secret',
        name: 'Vetoed CAP Internal Concept',
        description: 'Should never surface in public grounding.',
        status: 'VETOED',
        publishedAt: '2026-01-10T00:00:00Z',
      },
      {
        ID: cUnpubId,
        slug: 'unpublished-cap-draft',
        name: 'Unpublished CAP Draft Concept',
        description: 'No publishedAt timestamp.',
        status: 'ACTIVE',
        publishedAt: null,
      },
    ]);

    await INSERT.into(ConceptEdges).entries({
      ID: cds.utils.uuid(),
      source_ID: cCapId,
      target_ID: cBtpId,
      predicate: 'requires',
      confidence: 0.9,
      status: 'ACTIVE',
    });

    const tPublicId = cds.utils.uuid();
    const tUnlistedId = cds.utils.uuid();
    const tRoleGatedId = cds.utils.uuid();
    const tInactiveId = cds.utils.uuid();

    await INSERT.into(Tutorials).entries([
      {
        ID: tPublicId,
        legacyId: 91001,
        slug: 'cap-s4hana-business-partner',
        title: 'Build a CAP Service Reading SAP S/4HANA Business Partners',
        description: 'Consume S/4HANA Business Partner OData API from a CAP Node.js service.',
        primaryTag: 'programming-tool>cap',
        averageTimeToComplete: 25,
        status: 'ACTIVE',
        visibility: 'LISTED',
      },
      {
        ID: tUnlistedId,
        legacyId: 91002,
        slug: 'cap-secret-unlisted',
        title: 'Unlisted CAP Business Partner Tutorial',
        description: 'Unlisted CAP tutorial that must not be grounded.',
        status: 'ACTIVE',
        visibility: 'UNLISTED',
      },
      {
        ID: tRoleGatedId,
        legacyId: 91003,
        slug: 'cap-prerelease-gated',
        title: 'Pre-Release CAP Business Partner Tutorial',
        description: 'Role-gated tutorial that must not be grounded.',
        status: 'ACTIVE',
        visibility: 'ROLE_GATED',
      },
      {
        ID: tInactiveId,
        legacyId: 91004,
        slug: 'cap-inactive-archived',
        title: 'Inactive CAP Business Partner Tutorial',
        description: 'Inactive tutorial that must not be grounded.',
        status: 'INACTIVE',
        visibility: 'LISTED',
      },
    ]);

    await INSERT.into(TutorialConceptLinks).entries({
      ID: cds.utils.uuid(),
      tutorial_ID: tPublicId,
      concept_ID: cCapId,
      predicate: 'teaches',
      confidence: 1.0,
    });
  });

  afterAll(() => {
    _setTestPromptOptimizerModel(null);
    __resetFlagsForTest();
  });

  it('rejects catalog/analyze/optimize with 503 when PROMPT_OPTIMIZER_ENABLED is OFF', async () => {
    __setFlagForTest('PROMPT_OPTIMIZER_ENABLED', false);
    const { data: session } = await GET('/prompt-optimizer-api/session()');
    expect(session.featureEnabled).toBe(false);

    await expect(GET('/prompt-optimizer-api/catalog()')).rejects.toMatchObject({
      response: { status: 503 },
    });
    await expect(
      POST('/prompt-optimizer-api/analyze', { prompt: 'Build a CAP app' }),
    ).rejects.toMatchObject({
      response: { status: 503 },
    });
  });

  it('returns session() and catalog() anonymously without errors', async () => {
    const { data: session } = await GET('/prompt-optimizer-api/session()');
    expect(session.featureEnabled).toBe(true);
    expect(session.authenticated).toBe(false);
    expect(session.analyzeLimitPerMin).toBe(30);
    expect(session.optimizeLimitPerHour).toBe(30);

    const { data: catalog } = await GET('/prompt-optimizer-api/catalog()');
    expect(catalog.runtimes.map((r) => r.id)).toEqual(['coding-agent', 'joule-studio', 'architecture-qa']);
    expect(catalog.starters.length).toBeGreaterThanOrEqual(6);
  });

  it('analyze() enforces public visibility (no VETOED/unpublished concepts, no UNLISTED/ROLE_GATED/INACTIVE tutorials) and fixes deprecated SAP terms', async () => {
    const { data: res } = await POST('/prompt-optimizer-api/analyze', {
      prompt: 'Build a CAP service on SAP Cloud Platform in SAP Web IDE that reads S/4HANA Business Partners',
      targetRuntime: 'coding-agent',
    });

    expect(res.synthesisMode).toBe('blueprint');
    expect(res.optimizedPromptMarkdown).toContain('SAP Business Technology Platform (SAP BTP)');
    expect(res.optimizedPromptMarkdown).toContain('SAP Business Application Studio');
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Cloud Platform');
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Web IDE');
    expect(res.optimizedPromptXml).toContain('<sap_prompt>');
    expect(res.optimizedPromptXml).toContain('<constraints>');

    // Visibility invariant: only published ACTIVE concepts and public tutorials
    const conceptSlugs = res.concepts.map((c) => c.slug);
    expect(conceptSlugs).toContain('sap-cap-model');
    expect(conceptSlugs).not.toContain('vetoed-cap-secret');
    expect(conceptSlugs).not.toContain('unpublished-cap-draft');

    // Prerequisite concept traversed via ConceptEdges
    const prereqSlugs = res.prerequisites.map((p) => p.slug);
    expect(prereqSlugs).toContain('sap-btp-destination');

    const groundedSlugs = res.groundedFrom.map((g) => g.slug);
    expect(groundedSlugs).toContain('cap-s4hana-business-partner');
    expect(groundedSlugs).not.toContain('cap-secret-unlisted');
    expect(groundedSlugs).not.toContain('cap-prerelease-gated');
    expect(groundedSlugs).not.toContain('cap-inactive-archived');

    // Zero EXCLUDED_NAMING_COLUMNS leaked
    const json = JSON.stringify(res);
    for (const col of EXCLUDED_NAMING_COLUMNS) {
      expect(json).not.toContain(`"${col}"`);
    }

    // Quality score 0-100 deterministic breakdown
    expect(res.qualityScore.total).toBeGreaterThanOrEqual(60);
    expect(res.qualityScore.total).toBeLessThanOrEqual(100);
    expect(res.qualityScore.terminologyHygiene).toBe(25);
  });

  it('optimize() runs AI synthesis and Stage 5 verifier strips hallucinated slugs + auto-fixes leaked deprecated terms', async () => {
    _setTestPromptOptimizerModel(async () => ({
      modelName: 'test-reasoning-model',
      promptTokens: 320,
      completionTokens: 480,
      payload: {
        contextAndArchitecture: 'Build a CAP service deployed on SAP Cloud Platform with {{ODATA_SERVICE_NAME}}.',
        sapNamingAndGrounding: 'Use SAP Web IDE and SAP Cloud Application Programming Model.',
        technicalConstraints: 'Follow Clean Core Tier-1 APIs and SAP BTP Destination {{BTP_DESTINATION_NAME}} with cds.ql and @requires.',
        deliverables: '1. db/schema.cds\n2. srv/service.cds\n3. Unit tests',
        verificationAndEdgeCases: 'Test 401/403 auth rejection and destination timeout edge cases.',
        rationales: [
          {
            category: 'CLEAN_CORE_GUARDRAIL',
            title: 'Enforced Clean Core Tier-1',
            detail: 'Uses released OData APIs only.',
          },
        ],
        // Deliberately inject 1 valid DB slug + 2 hallucinated slugs!
        citedSlugs: ['cap-s4hana-business-partner', 'hallucinated-fake-tutorial-999', 'nonexistent-slug'],
      },
    }));

    const { data: res } = await POST(
      '/prompt-optimizer-api/optimize',
      {
        prompt: 'Build a CAP service that reads S/4HANA Business Partners',
        targetRuntime: 'coding-agent',
        pillars: ['cap-node'],
        guardrails: ['clean-core-tier1', 'btp-destination-pp', 'cap-security'],
      },
      DEV_AUTH,
    );

    expect(res.synthesisMode).toBe('ai');
    expect(res.modelName).toBe('test-reasoning-model');

    // Post-LLM verifier auto-fixed leaked "SAP Cloud Platform" and "SAP Web IDE"!
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Cloud Platform');
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Web IDE');
    expect(res.optimizedPromptMarkdown).toContain('SAP Business Technology Platform (SAP BTP)');
    expect(res.optimizedPromptMarkdown).toContain('SAP Business Application Studio');
    expect(res.verification.postLlmNamingAutoFixes).toBeGreaterThanOrEqual(2);
    expect(res.verification.survivingHighDiagnostics).toBe(0);

    // Post-LLM verifier stripped hallucinated slugs!
    const finalSlugs = res.groundedFrom.map((g) => g.slug);
    expect(finalSlugs).toContain('cap-s4hana-business-partner');
    expect(finalSlugs).not.toContain('hallucinated-fake-tutorial-999');
    expect(finalSlugs).not.toContain('nonexistent-slug');
    expect(res.verification.strippedHallucinatedSlugs).toEqual([
      'hallucinated-fake-tutorial-999',
      'nonexistent-slug',
    ]);
  });

  it('optimize() rejects anonymous callers with 401', async () => {
    await expect(
      POST('/prompt-optimizer-api/optimize', {
        prompt: 'Build a CAP service',
        targetRuntime: 'coding-agent',
      }),
    ).rejects.toMatchObject({
      response: { status: 401 },
    });
  });
});
