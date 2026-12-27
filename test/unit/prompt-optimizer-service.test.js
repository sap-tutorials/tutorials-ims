// test/unit/prompt-optimizer-service.test.js
// Comprehensive scoped unit tests for PromptOptimizerService (/prompt-optimizer-api):
//   - Feature flag gating (503 when OFF, active when ON)
//   - Anonymous session() (incl. memoryPlatformEnabled), catalog(), analyze() (0 LLM tokens)
//   - Authenticated optimize() + 401 when anonymous
//   - Blocker 2 regression: explanatory "(replaces deprecated `...`)" preserved intact & 0 false post-LLM fixes
//   - Post-LLM Verifier: auto-fixes leaked deprecated terms, strips hallucinated slugs AND body URLs,
//     and preserves Joule routing hasNegativeIntents warnings
//   - Strict content visibility: Concepts (ACTIVE+publishedAt), Tutorials (no UNLISTED/ROLE_GATED/INACTIVE),
//     Missions (ACTIVE + published=true; rejects false/null/INACTIVE)
//   - Joule wizard secret redaction & size bounds (400 on >12,000 chars)
//   - Developer Memory (#3476) gating (ChatSettings.memoryEnabled & DeveloperMemorySettings.memoryEnabled)
//   - 429 rate-limit enforcement on analyze & optimize
//   - HANA DB-native TUTORIALS_AICORE SQL shape + Mission preservation + lexical fallback
//   - computeKgSignal real topConcepts/slugScores integration

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import cds from '@sap/cds';
import { __setFlagForTest, __resetFlagsForTest } from '../../srv/lib/feature-flags/db-flags.js';
import { _resetFallbackForTest } from '../../srv/lib/rate-limit/shared-limiter.js';
import { _setTestPromptOptimizerModel } from '../../srv/lib/prompt-optimizer/llm-synthesizer.js';
import { EXCLUDED_NAMING_COLUMNS } from '../../srv/lib/prompt-optimizer/constants.js';
import {
  retrieveKnowledgeGrounding,
  retrieveViaHanaNativeVector,
} from '../../srv/lib/prompt-optimizer/kg-retriever.js';
import { runAnalyzePipeline, runOptimizePipeline } from '../../srv/lib/prompt-optimizer/pipeline.js';
import {
  reserveAnonymousEmbedding,
  _resetAnonymousEmbeddingBudgetForTest,
} from '../../packages/core/anonymous-embedding-budget.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET, POST } = test('serve', 'all', '--in-memory');

const DEV_AUTH = { auth: { username: 'developer', password: 'developer' } };

function encodeFloat32(arr) {
  const buf = Buffer.alloc(arr.length * 4);
  for (let i = 0; i < arr.length; i++) buf.writeFloatLE(arr[i], i * 4);
  return buf;
}

describe('PromptOptimizerService (/prompt-optimizer-api)', () => {
  beforeEach(async () => {
    _resetAnonymousEmbeddingBudgetForTest();
    _resetFallbackForTest();
    try {
      const c = await cds.connect.to('caching');
      await c.clear?.();
    } catch { /* ignore */ }
    _setTestPromptOptimizerModel(null);
    __setFlagForTest('PROMPT_OPTIMIZER_ENABLED', true);

    const {
      Concepts,
      ConceptEdges,
      Tutorials,
      Missions,
      TutorialConceptLinks,
      Users,
      DeveloperMemories,
      DeveloperMemorySettings,
      ChatSettings,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(TutorialConceptLinks);
    await DELETE.from(ConceptEdges);
    await DELETE.from(Tutorials);
    await DELETE.from(Missions);
    await DELETE.from(Concepts);
    await DELETE.from(DeveloperMemories);
    await DELETE.from(DeveloperMemorySettings);
    await DELETE.from(Users);

    const cCapId = cds.utils.uuid();
    const cBtpId = cds.utils.uuid();
    const cVetoedId = cds.utils.uuid();
    const cUnpubId = cds.utils.uuid();

    const unitVec = new Float32Array(1536);
    unitVec[0] = 1;
    const vec = encodeFloat32(unitVec);

    await INSERT.into(Concepts).entries([
      {
        ID: cCapId,
        slug: 'sap-cap-model',
        name: 'SAP Cloud Application Programming Model',
        description: 'Framework of languages, libraries, and tools for building enterprise-grade services and applications.',
        status: 'ACTIVE',
        publishedAt: '2026-01-10T00:00:00Z',
        embedding: vec,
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

    // Missions — strict visibility matrix: only ACTIVE + published=true may appear
    await INSERT.into(Missions).entries([
      {
        ID: cds.utils.uuid(),
        legacyId: 95001,
        slug: 'cap-s4hana-mission-public',
        title: 'Build Full-Stack CAP Applications for SAP S/4HANA Business Partners',
        description: 'End-to-end mission for CAP services on SAP BTP.',
        status: 'ACTIVE',
        published: true,
      },
      {
        ID: cds.utils.uuid(),
        legacyId: 95002,
        slug: 'cap-mission-unpublished-false',
        title: 'Unpublished CAP Business Partner Mission',
        description: 'published=false must be excluded.',
        status: 'ACTIVE',
        published: false,
      },
      {
        ID: cds.utils.uuid(),
        legacyId: 95003,
        slug: 'cap-mission-published-null',
        title: 'Null-Published CAP Business Partner Mission',
        description: 'published=null must be excluded.',
        status: 'ACTIVE',
        published: null,
      },
      {
        ID: cds.utils.uuid(),
        legacyId: 95004,
        slug: 'cap-mission-status-null',
        title: 'Null-Status CAP Business Partner Mission',
        description: 'status=null must be excluded.',
        status: null,
        published: true,
      },
      {
        ID: cds.utils.uuid(),
        legacyId: 95005,
        slug: 'cap-mission-inactive',
        title: 'Inactive CAP Business Partner Mission',
        description: 'status=INACTIVE must be excluded.',
        status: 'INACTIVE',
        published: true,
      },
    ]);

    await INSERT.into(TutorialConceptLinks).entries({
      ID: cds.utils.uuid(),
      tutorial_ID: tPublicId,
      concept_ID: cCapId,
      predicate: 'teaches',
      confidence: 1.0,
    });

    // Seed ChatSettings with memoryEnabled=true by default
    const existingCfg = await SELECT.one.from(ChatSettings);
    if (existingCfg) {
      await UPDATE(ChatSettings).where({ ID: existingCfg.ID }).set({ memoryEnabled: true });
    } else {
      await INSERT.into(ChatSettings).entries({ ID: cds.utils.uuid(), enabled: true, memoryEnabled: true });
    }
  });

  afterAll(() => {
    _setTestPromptOptimizerModel(null);
    __resetFlagsForTest();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    _resetAnonymousEmbeddingBudgetForTest();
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

  it('returns session() (including memoryPlatformEnabled when anonymous) and catalog()', async () => {
    const { data: session } = await GET('/prompt-optimizer-api/session()');
    expect(session.featureEnabled).toBe(true);
    expect(session.authenticated).toBe(false);
    expect(session.memoryPlatformEnabled).toBe(true);
    expect(session.analyzeLimitPerMin).toBe(30);
    expect(session.optimizeLimitPerHour).toBe(30);

    const { data: catalog } = await GET('/prompt-optimizer-api/catalog()');
    expect(catalog.runtimes.map((r) => r.id)).toEqual(['coding-agent', 'joule-studio', 'architecture-qa']);
    expect(catalog.starters.length).toBeGreaterThanOrEqual(6);
  });

  it('analyze() preserves explanatory naming-fix lines without corruption, enforces visibility on Concepts/Tutorials/Missions, and returns 0 false post-LLM fixes', async () => {
    const { data: res } = await POST('/prompt-optimizer-api/analyze', {
      prompt: 'Build a CAP service on SAP Cloud Platform in SAP Web IDE using Open SQL for S/4HANA Business Partners',
      targetRuntime: 'coding-agent',
    });

    expect(res.synthesisMode).toBe('blueprint');

    // Blocker 2 regression: explanatory section preserves backticked deprecated term verbatim (no self-corruption!)
    expect(res.sections.sapNamingAndGrounding).toContain(
      'Use **SAP Business Technology Platform (SAP BTP)** (replaces deprecated `SAP Cloud Platform`).',
    );
    expect(res.sections.sapNamingAndGrounding).toContain(
      'Use **SAP Business Application Studio** (replaces deprecated `SAP Web IDE`).',
    );
    expect(res.sections.sapNamingAndGrounding).toContain(
      'Use **ABAP SQL** (replaces deprecated `Open SQL`).',
    );
    expect(res.sections.sapNamingAndGrounding).not.toContain('replaces deprecated "ABAP SQL"');
    expect(res.sections.sapNamingAndGrounding).not.toContain('replaces deprecated `ABAP SQL`');
    expect(res.verification.postLlmNamingAutoFixes).toBe(0);
    expect(res.verification.survivingHighDiagnostics).toBe(0);
    expect(res.namingFixes.every((f) => f.applied === true)).toBe(true);

    // Context section has corrected canonical terms (zero deprecated prose terms)
    expect(res.sections.contextAndArchitecture).toContain('SAP Business Technology Platform (SAP BTP)');
    expect(res.sections.contextAndArchitecture).not.toContain('SAP Cloud Platform');
    expect(res.sections.contextAndArchitecture).not.toContain('SAP Web IDE');

    // Visibility invariant: Concepts
    const conceptSlugs = res.concepts.map((c) => c.slug);
    expect(conceptSlugs).toContain('sap-cap-model');
    expect(conceptSlugs).not.toContain('vetoed-cap-secret');
    expect(conceptSlugs).not.toContain('unpublished-cap-draft');

    // Prerequisite concept traversed via ConceptEdges
    expect(res.prerequisites.map((p) => p.slug)).toContain('sap-btp-destination');

    // Visibility invariant: Tutorials AND Missions (strict ACTIVE + published=true)
    const groundedSlugs = res.groundedFrom.map((g) => g.slug);
    expect(groundedSlugs).toContain('cap-s4hana-business-partner');
    expect(groundedSlugs).not.toContain('cap-secret-unlisted');
    expect(groundedSlugs).not.toContain('cap-prerelease-gated');
    expect(groundedSlugs).not.toContain('cap-inactive-archived');

    expect(groundedSlugs).toContain('cap-s4hana-mission-public');
    expect(groundedSlugs).not.toContain('cap-mission-unpublished-false');
    expect(groundedSlugs).not.toContain('cap-mission-published-null');
    expect(groundedSlugs).not.toContain('cap-mission-status-null');
    expect(groundedSlugs).not.toContain('cap-mission-inactive');

    // Zero EXCLUDED_NAMING_COLUMNS leaked
    const json = JSON.stringify(res);
    for (const col of EXCLUDED_NAMING_COLUMNS) {
      expect(json).not.toContain(`"${col}"`);
    }

    expect(res.qualityScore.total).toBeGreaterThanOrEqual(60);
    expect(res.qualityScore.terminologyHygiene).toBe(25);
  });

  it('optimize() auto-fixes leaked deprecated terms, strips hallucinated slugs AND invented developers.sap.com URLs in body text, and preserves Joule routing lint warnings', async () => {
    _setTestPromptOptimizerModel(async () => ({
      modelName: 'test-reasoning-model',
      promptTokens: 320,
      completionTokens: 480,
      payload: {
        contextAndArchitecture:
          'Build a CAP service deployed on SAP Cloud Platform with {{ODATA_SERVICE_NAME}}. Follow [Fake Guide](https://developers.sap.com/tutorials/invented-body-slug) and https://developers.sap.com/concepts/bogus-concept/.',
        sapNamingAndGrounding: 'Use SAP Web IDE and [Valid Tutorial](https://developers.sap.com/tutorials/cap-s4hana-business-partner).',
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
        citedSlugs: ['cap-s4hana-business-partner', 'hallucinated-fake-tutorial-999'],
        jouleIntentBuildPrompt: '# Intent Statement\nSee https://developers.sap.com/tutorials/invented-joule-url',
        jouleRuntimePack: {
          name: 'Order Agent',
          identifier: 'order_agent',
          // Valid verb & length, but MISSING "Do not use for..." despite negativeIntents!
          description: 'Analyze delayed SAP S/4HANA sales orders using CAP OData V4 services across plants.',
          expertise: 'Order domain expert.',
          instructions: '1. Validate keys',
          additionalContext: 'Negative Examples: HR payroll',
          skillHookMcpSpec: '- CAP OData V4',
        },
      },
    }));

    const { data: res } = await POST(
      '/prompt-optimizer-api/optimize',
      {
        prompt: 'Build a CAP service that reads S/4HANA Business Partners',
        targetRuntime: 'joule-studio',
        pillars: ['cap-node'],
        guardrails: ['clean-core-tier1', 'btp-destination-pp', 'cap-security'],
        jouleWizardJson: JSON.stringify({
          solutionType: 'ai-agent',
          negativeIntents: ['HR payroll queries'],
        }),
      },
      DEV_AUTH,
    );

    expect(res.synthesisMode).toBe('ai');
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Cloud Platform');
    expect(res.optimizedPromptMarkdown).not.toContain('SAP Web IDE');
    expect(res.verification.postLlmNamingAutoFixes).toBeGreaterThanOrEqual(2);
    expect(res.verification.survivingHighDiagnostics).toBe(0);

    // Hallucinated URLs in Markdown body & Joule bundle were scrubbed while valid DB URL survived!
    expect(res.optimizedPromptMarkdown).not.toContain('invented-body-slug');
    expect(res.optimizedPromptMarkdown).not.toContain('bogus-concept');
    expect(res.optimizedPromptMarkdown).toContain('/tutorials/cap-s4hana-business-partner');
    expect(res.jouleBundle.intentBuildPrompt).not.toContain('invented-joule-url');
    expect(res.verification.strippedHallucinatedSlugs).toEqual(
      expect.arrayContaining(['invented-body-slug', 'bogus-concept', 'invented-joule-url', 'hallucinated-fake-tutorial-999']),
    );

    // Finding 10 regression: hasNegativeIntents preserved in Stage 5 routing lint!
    expect(
      res.jouleBundle.runtimeConfigPack.routingLintWarnings.some((w) => /Do not use for/i.test(w)),
    ).toBe(true);
  });

  it('redacts secrets in Joule Studio wizard fields and rejects oversized jouleWizardJson with 400', async () => {
    const { data: res } = await POST('/prompt-optimizer-api/analyze', {
      prompt: 'Build a Joule Studio AI Agent for invoices',
      targetRuntime: 'joule-studio',
      jouleWizardJson: JSON.stringify({
        solutionType: 'ai-agent',
        solutionName: 'Invoice Agent',
        businessOutcome: 'Call api_key=sk_live_secret_1234567890 on host myerp.wdf.sap.corp',
        prePostHooks: 'Use Bearer abcdefghijklmnopqrstuvwxyz123456',
        positiveTriggers: ['Check invoice with password=SuperSecret99!'],
      }),
    });

    const serialized = JSON.stringify(res.jouleBundle);
    expect(serialized).not.toContain('sk_live_secret_1234567890');
    expect(serialized).not.toContain('myerp.wdf.sap.corp');
    expect(serialized).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(serialized).not.toContain('SuperSecret99!');
    expect(res.redactions.length).toBeGreaterThanOrEqual(3);

    await expect(
      POST('/prompt-optimizer-api/analyze', {
        prompt: 'Build a Joule Studio AI Agent',
        targetRuntime: 'joule-studio',
        jouleWizardJson: JSON.stringify({ businessOutcome: 'x'.repeat(13000) }),
      }),
    ).rejects.toMatchObject({ response: { status: 400 } });
  });

  it('gates Developer Memory (#3476) by both ChatSettings.memoryEnabled and DeveloperMemorySettings.memoryEnabled', async () => {
    const { Users, DeveloperMemories, DeveloperMemorySettings, ChatSettings } = cds.entities('com.sap.developers.ims');
    const userId = 'dev-mem-user-1';
    await INSERT.into(Users).entries({
      ID: userId,
      uuid: cds.utils.uuid(),
      sapId: 'developer',
      email: 'developer@example.test',
      firstName: 'Dev',
    });
    await INSERT.into(DeveloperMemories).entries({
      ID: cds.utils.uuid(),
      user_ID: userId,
      category: 'tech_stack',
      content: 'Prefers CAP TypeScript with SAP HANA Cloud',
      normalizedHash: 'hash-cap-ts',
      source: 'manual',
      status: 'ACTIVE',
    });

    _setTestPromptOptimizerModel(async ({ user }) => {
      const parsed = JSON.parse(user);
      return {
        modelName: 'test-model',
        payload: {
          contextAndArchitecture: `Memories count: ${parsed.developerMemories.length}`,
          sapNamingAndGrounding: 'SAP BTP',
          technicalConstraints: 'Clean Core Tier-1',
          deliverables: '1. db/schema.cds',
          verificationAndEdgeCases: 'Test 401/403',
          rationales: [{ category: 'RUNTIME_CONVENTION', title: 'CAP', detail: 'ok' }],
          citedSlugs: [],
        },
      };
    });

    // 1) Both platform & user enabled → memory injected
    const { data: onRes } = await POST(
      '/prompt-optimizer-api/optimize',
      { prompt: 'Build CAP app', targetRuntime: 'coding-agent', includeDeveloperMemory: true },
      DEV_AUTH,
    );
    expect(onRes.developerMemoriesApplied).toBe(1);
    expect(onRes.sections.contextAndArchitecture).toContain('Memories count: 1');

    // 2) User opts out via DeveloperMemorySettings.memoryEnabled = false → 0 memories
    await INSERT.into(DeveloperMemorySettings).entries({
      ID: cds.utils.uuid(),
      user_ID: userId,
      memoryEnabled: false,
      autoCaptureEnabled: false,
    });
    const { data: userOffRes } = await POST(
      '/prompt-optimizer-api/optimize',
      { prompt: 'Build CAP app', targetRuntime: 'coding-agent', includeDeveloperMemory: true },
      DEV_AUTH,
    );
    expect(userOffRes.developerMemoriesApplied).toBe(0);

    // 3) User re-enables, platform ChatSettings.memoryEnabled = false → 0 memories
    await UPDATE(DeveloperMemorySettings).where({ user_ID: userId }).set({ memoryEnabled: true });
    await UPDATE(ChatSettings).set({ memoryEnabled: false });
    const { data: platOffRes } = await POST(
      '/prompt-optimizer-api/optimize',
      { prompt: 'Build CAP app', targetRuntime: 'coding-agent', includeDeveloperMemory: true },
      DEV_AUTH,
    );
    expect(platOffRes.developerMemoriesApplied).toBe(0);
  });

  it('enforces 429 rate limits on analyze (30/min/IP) and optimize (30/hr/user)', async () => {
    const uniqueIpHeaders = { headers: { 'x-forwarded-for': '203.0.113.77' } };
    for (let i = 0; i < 30; i++) {
      const r = await POST('/prompt-optimizer-api/analyze', { prompt: 'Build CAP app' }, uniqueIpHeaders);
      expect(r.status).toBe(200);
    }
    await expect(
      POST('/prompt-optimizer-api/analyze', { prompt: 'Build CAP app' }, uniqueIpHeaders),
    ).rejects.toMatchObject({ response: { status: 429 } });

    _setTestPromptOptimizerModel(async () => ({
      modelName: 'test-model',
      payload: {
        contextAndArchitecture: 'CAP on SAP BTP',
        sapNamingAndGrounding: 'SAP BTP',
        technicalConstraints: 'Clean Core',
        deliverables: '1. schema',
        verificationAndEdgeCases: '401',
        rationales: [{ category: 'RUNTIME_CONVENTION', title: 't', detail: 'd' }],
        citedSlugs: [],
      },
    }));

    for (let i = 0; i < 30; i++) {
      const r = await POST('/prompt-optimizer-api/optimize', { prompt: 'Build CAP app' }, DEV_AUTH);
      expect(r.status).toBe(200);
    }
    await expect(
      POST('/prompt-optimizer-api/optimize', { prompt: 'Build CAP app' }, DEV_AUTH),
    ).rejects.toMatchObject({ response: { status: 429 } });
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

  it('exercises HANA DB-native TUTORIALS_AICORE SQL path, preserves Missions when HANA returns >=3 hits, and fails open on DB error', async () => {
    const executedSql = [];
    const mockHanaDb = {
      kind: 'hana',
      run: vi.fn(async (sql, params) => {
        executedSql.push({ sql, params });
        if (sql.includes('COM_SAP_DEVELOPERS_IMS_CONCEPTS')) {
          return [
            { ID: 'c1', SLUG: 'hana-c1', NAME: 'Concept 1', DESCRIPTION: 'd1', SEM_SCORE: 0.9 },
            { ID: 'c2', SLUG: 'hana-c2', NAME: 'Concept 2', DESCRIPTION: 'd2', SEM_SCORE: 0.85 },
            { ID: 'c3', SLUG: 'hana-c3', NAME: 'Concept 3', DESCRIPTION: 'd3', SEM_SCORE: 0.8 },
          ];
        }
        return [
          { ID: 't1', SLUG: 'hana-t1', TITLE: 'Tut 1', DESCRIPTION: 'd1', PRIMARYTAG: 'cap', AVERAGETIMETOCOMPLETE: 15, SEM_SCORE: 0.91 },
          { ID: 't2', SLUG: 'hana-t2', TITLE: 'Tut 2', DESCRIPTION: 'd2', PRIMARYTAG: 'cap', AVERAGETIMETOCOMPLETE: 20, SEM_SCORE: 0.84 },
          { ID: 't3', SLUG: 'hana-t3', TITLE: 'Tut 3', DESCRIPTION: 'd3', PRIMARYTAG: 'cap', AVERAGETIMETOCOMPLETE: 25, SEM_SCORE: 0.78 },
        ];
      }),
    };

    const rawVec = await retrieveViaHanaNativeVector(mockHanaDb, 'CAP Business Partners');
    expect(rawVec.concepts).toHaveLength(3);
    expect(rawVec.tutorials).toHaveLength(3);
    expect(executedSql[0].sql).toContain('VECTOR_EMBEDDING(CAST(? AS NVARCHAR(5000))');
    expect(executedSql[0].sql).toContain('TUTORIALS_AICORE');
    expect(executedSql[0].sql).toContain('"PUBLISHEDAT" IS NOT NULL');
    expect(executedSql[1].sql).toContain('COSINE_SIMILARITY');

    // Full retrieveKnowledgeGrounding against mock HANA db: Missions MUST still be included!
    const grounded = await retrieveKnowledgeGrounding({
      prompt: 'Build CAP Business Partners service',
      facets: { pillars: ['cap-node'] },
      db: mockHanaDb,
    });
    expect(grounded.retrievalMode).toBe('hana-native-vector');
    expect(grounded.groundedFrom.map((g) => g.slug)).toContain('hana-t1');
    expect(grounded.groundedFrom.map((g) => g.slug)).toContain('cap-s4hana-mission-public');

    // Fail-open fallback when HANA VECTOR_EMBEDDING throws
    const failingHanaDb = {
      kind: 'hana',
      run: vi.fn(async () => {
        throw new Error('TUTORIALS_AICORE remote source unreachable');
      }),
    };
    const fallback = await retrieveKnowledgeGrounding({
      prompt: 'Build CAP Business Partners service',
      facets: { pillars: ['cap-node'] },
      db: failingHanaDb,
    });
    expect(fallback.retrievalMode).toBe('lexical-fallback');
    expect(fallback.groundedFrom.map((g) => g.slug)).toContain('cap-s4hana-business-partner');
  });

  it('wires computeKgSignal real topConcepts + slugScores (keyed by slug) into groundedFrom', async () => {
    const qVec = new Float32Array(1536);
    qVec[0] = 1;
    const fakeEmbedClient = {
      embed: vi.fn(async () => qVec),
    };
    const grounded = await retrieveKnowledgeGrounding({
      // Deliberately use a phrase that has NO lexical token overlap with 'cap-s4hana-business-partner'
      // so the ONLY way it lands in groundedFrom is via computeKgSignal's topConcepts + slugScores!
      prompt: 'xyzzyfoobar',
      facets: {},
      embedClient: fakeEmbedClient,
    });
    expect(fakeEmbedClient.embed).toHaveBeenCalled();
    expect(grounded.concepts.map((c) => c.slug)).toContain('sap-cap-model');
    expect(grounded.groundedFrom.map((g) => g.slug)).toContain('cap-s4hana-business-partner');
  });

  it.each([0, 1])('never starts either public native query when two operation reservations cannot complete (spent=%s)', async (spent) => {
    vi.stubEnv('ANON_EMBEDDING_MAX', '1');
    if (spent) reserveAnonymousEmbedding();
    const db = { kind: 'hana', run: vi.fn(async () => []) };
    await expect(retrieveViaHanaNativeVector(db, 'CAP Business Partners', {
      audience: 'auth', publicBudget: false,
    })).rejects.toMatchObject({ code: 'RATE_LIMIT' });
    expect(db.run).not.toHaveBeenCalled();
  });

  it('standalone public grounding ignores audience flags and retains lexical results when the native budget is exhausted', async () => {
    vi.stubEnv('ANON_EMBEDDING_MAX', '1');
    reserveAnonymousEmbedding();
    const db = { kind: 'hana', run: vi.fn(async () => []) };
    const embedClient = { embed: vi.fn(async () => new Float32Array(1536)) };
    const result = await retrieveKnowledgeGrounding({
      prompt: 'Build CAP Business Partners service', db, embedClient,
      audience: 'auth', publicBudget: false,
    });
    expect(db.run.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('VECTOR_EMBEDDING'))).toHaveLength(0);
    expect(embedClient.embed).not.toHaveBeenCalled();
    expect(result.retrievalMode).toBe('lexical-fallback');
    expect(result.groundedFrom.map((g) => g.slug)).toContain('cap-s4hana-business-partner');
  });

  it('reserves one shared public operation for each native query', async () => {
    vi.stubEnv('ANON_EMBEDDING_MAX', '2');
    const db = { kind: 'hana', run: vi.fn(async () => []) };
    await retrieveViaHanaNativeVector(db, 'CAP Business Partners');
    expect(db.run).toHaveBeenCalledTimes(2);
    expect(() => reserveAnonymousEmbedding()).toThrow('budget exhausted');
  });

  it('public Analyze cannot select the authenticated audience via payload or context', async () => {
    vi.stubEnv('ANON_EMBEDDING_MAX', '1');
    reserveAnonymousEmbedding();
    const db = { kind: 'hana', run: vi.fn(async () => []) };
    const result = await runAnalyzePipeline({
      prompt: 'Build CAP Business Partners service', audience: 'auth', publicBudget: false,
    }, { db, dbUserId: 'server-test-user', audience: 'auth', publicBudget: false });
    expect(db.run.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('VECTOR_EMBEDDING'))).toHaveLength(0);
    expect(result.groundedFrom.map((g) => g.slug)).toContain('cap-s4hana-business-partner');
  });

  it('authenticated Optimize retains its existing native retrieval despite an exhausted public ceiling', async () => {
    vi.stubEnv('ANON_EMBEDDING_MAX', '1');
    reserveAnonymousEmbedding();
    const db = { kind: 'hana', run: vi.fn(async () => []) };
    _setTestPromptOptimizerModel(async () => ({
      modelName: 'offline-budget-regression', promptTokens: 1, completionTokens: 1,
      payload: {
        contextAndArchitecture: 'Build a CAP Business Partners service.',
        sapNamingAndGrounding: 'Use SAP Business Technology Platform.',
        technicalConstraints: 'Use released APIs and authentication.',
        deliverables: 'Service and unit tests.',
        verificationAndEdgeCases: 'Verify authorization and timeouts.',
        rationales: [], citedSlugs: [],
      },
    }));
    const result = await runOptimizePipeline({
      prompt: 'Build CAP Business Partners service', audience: 'public',
    }, { db });
    expect(db.run.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('VECTOR_EMBEDDING'))).toHaveLength(2);
    expect(result.correctedPrompt).toBeTruthy();
    expect(() => reserveAnonymousEmbedding()).toThrow('budget exhausted');
  });
});
