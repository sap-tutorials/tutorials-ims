// test/unit/mcp-prompt-optimizer.test.js
// Scoped unit tests for Step 5: Hosted MCP Server integration across both MTAs
// (tutorials-ims /mcp/search + /mcp-pat/api AND tutorials-mcp /mcp-auth/api).

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import path from 'node:path';
import cds from '@sap/cds';
import { __setFlagForTest, __resetFlagsForTest } from '../../srv/lib/feature-flags/db-flags.js';
import { _resetFallbackForTest } from '../../srv/lib/rate-limit/shared-limiter.js';
import { _setTestPromptOptimizerModel } from '../../srv/lib/prompt-optimizer/llm-synthesizer.js';
import { EXCLUDED_NAMING_COLUMNS } from '../../srv/lib/prompt-optimizer/constants.js';
import { loadPrompts, listPrompts, getPrompt } from '../../srv/lib/mcp-prompt-loader.js';

const project = cds.test('serve', '--project', '.', '--in-memory');

describe('Hosted MCP Server — Prompt Optimizer (#3477 Step 5)', () => {
  let searchSrv;
  let devSrv;

  const ALICE_SAPID = 'I940001';

  const asUser = (sapId, roles = ['authenticated-user'], extra = {}) =>
    new cds.User({
      id: sapId,
      roles,
      attr: { email: `${sapId.toLowerCase()}@example.test`, sapId },
      ...extra,
    });

  const sendAs = (srv, user, event, data) => srv.tx({ user }, (tx) => tx.send(event, data));

  beforeAll(async () => {
    await project;
    searchSrv = await cds.connect.to('SearchService');
    devSrv = await cds.connect.to('DeveloperService');
  });

  beforeEach(async () => {
    _resetFallbackForTest();
    try {
      const c = await cds.connect.to('caching');
      await c.clear?.();
    } catch { /* ignore */ }
    _setTestPromptOptimizerModel(null);
    __setFlagForTest('PROMPT_OPTIMIZER_ENABLED', true);

    const { Concepts, Tutorials, Users } = cds.entities('com.sap.developers.ims');
    await DELETE.from(Tutorials);
    await DELETE.from(Concepts);
    await DELETE.from(Users);

    await INSERT.into(Users).entries({
      ID: 'mcp-opt-alice',
      uuid: cds.utils.uuid(),
      sapId: ALICE_SAPID,
      email: 'i940001@example.test',
      firstName: 'Alice',
    });

    await INSERT.into(Concepts).entries({
      ID: cds.utils.uuid(),
      slug: 'sap-joule-studio',
      name: 'SAP Joule Studio',
      description: 'Low-code and intent-based agent and skill builder in SAP Build.',
      status: 'ACTIVE',
      publishedAt: '2026-02-01T00:00:00Z',
    });

    await INSERT.into(Tutorials).entries({
      ID: cds.utils.uuid(),
      legacyId: 92001,
      slug: 'joule-studio-cx-agent-create',
      title: 'Create an Autonomous CX Agent in SAP Joule Studio',
      description: 'Build an autonomous Joule Studio AI Agent for customer service order exceptions.',
      primaryTag: 'software-product>sap-joule',
      averageTimeToComplete: 30,
      status: 'ACTIVE',
      visibility: 'LISTED',
    });
  });

  afterAll(() => {
    _setTestPromptOptimizerModel(null);
    __resetFlagsForTest();
  });

  describe('Anonymous /mcp/search → analyze_and_ground_sap_prompt', () => {
    it('grounds prompt anonymously (0 LLM tokens), fixes deprecated terms, strips excluded columns, and returns Joule Studio bundle', async () => {
      const res = await searchSrv.send('analyze_and_ground_sap_prompt', {
        prompt: 'Build a Joule Studio AI agent on SAP Cloud Platform for order exceptions',
        targetRuntime: 'joule-studio',
        jouleSolutionType: 'ai-agent',
      });

      expect(res.synthesisMode).toBe('blueprint');
      expect(res.targetRuntime).toBe('joule-studio');
      expect(res.structuredBlueprintMarkdown).toContain('SAP Business Technology Platform (SAP BTP)');
      // Section 1 replaced deprecated term; Section 2 preserves backticked explanatory note
      const section1 = res.structuredBlueprintMarkdown.split('## 2. SAP Naming')[0];
      expect(section1).not.toContain('SAP Cloud Platform');
      expect(res.structuredBlueprintMarkdown).toContain('(replaces deprecated `SAP Cloud Platform`)');
      expect(res.structuredBlueprintXml).toContain('<sap_prompt>');
      expect(res.jouleBundle).toBeTruthy();
      expect(res.jouleBundle.intentBuildPrompt).toContain('# Intent Statement');
      expect(res.jouleBundle.runtimeConfigPack.description.length).toBeGreaterThanOrEqual(40);
      expect(res.groundedFrom.map((g) => g.slug)).toContain('joule-studio-cx-agent-create');

      const json = JSON.stringify(res);
      for (const col of EXCLUDED_NAMING_COLUMNS) {
        expect(json).not.toContain(`"${col}"`);
      }
    });

    it('invokes analyze_and_ground_sap_prompt via MCP JSON-RPC tools/call on /mcp/search', async () => {
      const rpcRes = await project.post(
        '/mcp/search',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'analyze_and_ground_sap_prompt',
            arguments: {
              prompt: 'Create a CAP service in SAP Web IDE',
              targetRuntime: 'coding-agent',
            },
          },
        },
        {
          headers: {
            Accept: 'application/json, text/event-stream',
            'Content-Type': 'application/json',
          },
          responseType: 'text',
        },
      );

      expect(rpcRes.status).toBe(200);
      const rawBody = typeof rpcRes.data === 'string' ? rpcRes.data : JSON.stringify(rpcRes.data);
      expect(rawBody).toContain('SAP Business Application Studio');
      expect(rawBody).not.toContain('brandUrl');
    });
  });

  describe('Authenticated /mcp-pat/api → optimize_sap_prompt (read & write PAT scopes)', () => {
    it('allows BOTH read-scoped PAT and write-scoped PAT since zero DB rows are mutated', async () => {
      _setTestPromptOptimizerModel(async () => ({
        modelName: 'test-model',
        payload: {
          contextAndArchitecture: 'Build a clean Joule Studio AI Agent for {{BUSINESS_OBJECT_ID}}.',
          sapNamingAndGrounding: 'Use SAP Joule Studio and SAP Business Technology Platform (SAP BTP).',
          technicalConstraints: 'Use SAP BTP Destination {{BTP_DESTINATION_NAME}} with Principal Propagation.',
          deliverables: '1. Intent Statement\n2. Runtime Configuration Pack',
          verificationAndEdgeCases: 'Verify positive triggers and negative intent boundaries.',
          rationales: [
            { category: 'JOULE_ROUTING', title: 'Disambiguated routing', detail: 'Verb-first description with negative intents.' },
          ],
          citedSlugs: ['joule-studio-cx-agent-create', 'invented-slug-should-drop'],
        },
      }));

      // Read-only PAT user (only pat-read, NO pat-write)
      const readPatUser = asUser(ALICE_SAPID, ['authenticated-user', 'pat-read']);
      readPatUser.tokenSource = 'pat';

      const readRes = await sendAs(devSrv, readPatUser, 'optimize_sap_prompt', {
        prompt: 'Build a Joule Studio AI Agent for customer order exceptions',
        targetRuntime: 'joule-studio',
      });
      expect(readRes.synthesisMode).toBe('ai');
      expect(readRes.groundedFrom.map((g) => g.slug)).toContain('joule-studio-cx-agent-create');
      expect(readRes.groundedFrom.map((g) => g.slug)).not.toContain('invented-slug-should-drop');

      // Write-scoped PAT user
      const writePatUser = asUser(ALICE_SAPID, ['authenticated-user', 'pat-read', 'pat-write']);
      writePatUser.tokenSource = 'pat';

      const writeRes = await sendAs(devSrv, writePatUser, 'optimize_sap_prompt', {
        prompt: 'Build a Joule Studio AI Agent for customer order exceptions',
        targetRuntime: 'coding-agent',
      });
      expect(writeRes.synthesisMode).toBe('ai');
    });

    it('rejects unauthenticated HTTP calls to /api/optimize_sap_prompt with 401', async () => {
      await expect(
        project.post('/api/optimize_sap_prompt', {
          prompt: 'Build a CAP service',
          targetRuntime: 'coding-agent',
        }),
      ).rejects.toMatchObject({ response: { status: 401 } });
    });
  });

  describe('InternalWrite forward contract (optimizeSapPromptFor & srv-mcp)', () => {
    it('blocks non-InternalWrite callers with 403 and executes for InternalWrite CC callers', async () => {
      const regularUser = asUser(ALICE_SAPID, ['authenticated-user']);
      await expect(
        sendAs(devSrv, regularUser, 'optimizeSapPromptFor', {
          actingSapId: ALICE_SAPID,
          prompt: 'Build a CAP app',
        }),
      ).rejects.toMatchObject({ code: 403 });

      _setTestPromptOptimizerModel(async () => ({
        modelName: 'test-model',
        payload: {
          contextAndArchitecture: 'Forwarded CAP app on SAP BTP.',
          sapNamingAndGrounding: 'SAP Cloud Application Programming Model.',
          technicalConstraints: 'Clean Core Tier-1 APIs and cds.ql.',
          deliverables: '1. db/schema.cds',
          verificationAndEdgeCases: 'Verify 401/403.',
          rationales: [{ category: 'RUNTIME_CONVENTION', title: 'CAP', detail: 'Structured.' }],
          citedSlugs: ['joule-studio-cx-agent-create'],
        },
      }));

      const ccCaller = new cds.User({ id: 'srv-mcp-cc', roles: ['InternalWrite'] });
      const res = await sendAs(devSrv, ccCaller, 'optimizeSapPromptFor', {
        actingSapId: ALICE_SAPID,
        prompt: 'Build a Joule Studio agent',
        targetRuntime: 'coding-agent',
      });
      expect(res.synthesisMode).toBe('ai');
      expect(res.optimizedPromptMarkdown).toContain('Forwarded CAP app on SAP BTP.');
    });

    it('srv-mcp optimize_sap_prompt forwards to MainDeveloperService.optimizeSapPromptFor and degrades to 503 when unreachable', async () => {
      const { default: McpDeveloperService } = await import('../../srv-mcp/developer-service.js');
      const handlers = new Map();
      const fakeInstance = Object.create(McpDeveloperService.prototype);
      fakeInstance.before = vi.fn();
      fakeInstance.on = vi.fn((event, fn) => handlers.set(event, fn));
      // Stub super.init() on cds.ApplicationService prototype for isolated registration
      const origInit = cds.ApplicationService.prototype.init;
      cds.ApplicationService.prototype.init = vi.fn(async () => {});
      try {
        await fakeInstance.init();
      } finally {
        cds.ApplicationService.prototype.init = origInit;
      }

      const handler = handlers.get('optimize_sap_prompt');
      expect(typeof handler).toBe('function');

      const mockSend = vi.fn().mockResolvedValue({ synthesisMode: 'ai', optimizedPromptMarkdown: '# OK' });
      const connectSpy = vi.spyOn(cds, 'connect', 'get').mockReturnValue({
        ...cds.connect,
        to: vi.fn(async (name) => {
          if (name === 'MainDeveloperService') return { send: mockSend };
          throw new Error(`unexpected connect ${name}`);
        }),
      });

      try {
        const reqOk = {
          data: { prompt: 'Build a CAP service', targetRuntime: 'coding-agent' },
          user: asUser(ALICE_SAPID),
          reject: vi.fn(),
        };
        const out = await handler(reqOk);
        expect(out.synthesisMode).toBe('ai');
        expect(mockSend).toHaveBeenCalledWith(
          'optimizeSapPromptFor',
          expect.objectContaining({
            actingSapId: ALICE_SAPID,
            prompt: 'Build a CAP service',
            targetRuntime: 'coding-agent',
          }),
        );
      } finally {
        connectSpy.mockRestore();
      }

      // Now simulate unreachable MainDeveloperService → graceful 503
      const failSpy = vi.spyOn(cds, 'connect', 'get').mockReturnValue({
        ...cds.connect,
        to: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      });
      try {
        const reqFail = {
          data: { prompt: 'Build a CAP service', targetRuntime: 'coding-agent' },
          user: asUser(ALICE_SAPID),
          reject: vi.fn((code, msg) => ({ code, msg })),
        };
        await handler(reqFail);
        expect(reqFail.reject).toHaveBeenCalledWith(503, 'prompt-optimizer service temporarily unavailable');
      } finally {
        failSpy.mockRestore();
      }

      // PROVIDER_PRINCIPAL_MODE='strict': missing actorToken -> 403; present -> forwards actingOwnerId + actorToken
      const prevMode = process.env.PROVIDER_PRINCIPAL_MODE;
      process.env.PROVIDER_PRINCIPAL_MODE = 'strict';
      try {
        const reqNoToken = {
          data: { prompt: 'Build a CAP service', targetRuntime: 'coding-agent' },
          user: asUser(ALICE_SAPID),
          reject: vi.fn((code, msg) => ({ code, msg })),
        };
        await handler(reqNoToken);
        expect(reqNoToken.reject).toHaveBeenCalledWith(403, 'Verified actor required.');

        const strictSend = vi.fn().mockResolvedValue({ synthesisMode: 'ai' });
        const strictSpy = vi.spyOn(cds, 'connect', 'get').mockReturnValue({
          ...cds.connect,
          to: vi.fn(async () => ({ send: strictSend })),
        });
        try {
          const strictUser = asUser(ALICE_SAPID, ['authenticated-user'], {
            authInfo: { token: { jwt: 'eyJhbGciOiJSUzI1NiJ9.payload.sig' } },
          });
          strictUser.attr.dbUserId = '11111111-1111-1111-1111-111111111111';
          const reqStrictOk = {
            data: { prompt: 'Build a CAP service', targetRuntime: 'coding-agent' },
            user: strictUser,
            reject: vi.fn(),
          };
          const strictOut = await handler(reqStrictOk);
          expect(strictOut.synthesisMode).toBe('ai');
          expect(strictSend).toHaveBeenCalledWith(
            'optimizeSapPromptFor',
            expect.objectContaining({
              actingOwnerId: '11111111-1111-1111-1111-111111111111',
              actorToken: 'eyJhbGciOiJSUzI1NiJ9.payload.sig',
              prompt: 'Build a CAP service',
            }),
          );
        } finally {
          strictSpy.mockRestore();
        }
      } finally {
        if (prevMode === undefined) delete process.env.PROVIDER_PRINCIPAL_MODE;
        else process.env.PROVIDER_PRINCIPAL_MODE = prevMode;
      }
    });

    it('enforces 429 rate limits on analyze_and_ground_sap_prompt and optimize_sap_prompt', async () => {
      for (let i = 0; i < 30; i++) {
        await searchSrv.send('analyze_and_ground_sap_prompt', {
          prompt: 'Build CAP app',
          targetRuntime: 'coding-agent',
        });
      }
      await expect(
        searchSrv.send('analyze_and_ground_sap_prompt', {
          prompt: 'Build CAP app',
          targetRuntime: 'coding-agent',
        }),
      ).rejects.toMatchObject({ code: 429 });

      _setTestPromptOptimizerModel(async () => ({
        modelName: 'test-model',
        payload: {
          contextAndArchitecture: 'CAP',
          sapNamingAndGrounding: 'SAP BTP',
          technicalConstraints: 'Clean Core',
          deliverables: '1. schema',
          verificationAndEdgeCases: '401',
          rationales: [{ category: 'RUNTIME_CONVENTION', title: 't', detail: 'd' }],
          citedSlugs: [],
        },
      }));
      const rlUser = asUser('I949999', ['authenticated-user', 'pat-read']);
      for (let i = 0; i < 30; i++) {
        await sendAs(devSrv, rlUser, 'optimize_sap_prompt', { prompt: 'Build CAP app' });
      }
      await expect(
        sendAs(devSrv, rlUser, 'optimize_sap_prompt', { prompt: 'Build CAP app' }),
      ).rejects.toMatchObject({ code: 429 });
    });
  });

  describe('Curated MCP Prompt Template — optimize_sap_prompt', () => {
    it('loads via mcp-prompt-loader and interpolates prompt, target_runtime, and clean_core arguments', () => {
      const promptDir = path.resolve(__dirname, '../../srv/mcp/prompts');
      const map = loadPrompts(promptDir);
      const listed = listPrompts(map);
      expect(listed.some((p) => p.name === 'optimize_sap_prompt')).toBe(true);

      const rendered = getPrompt(map, 'optimize_sap_prompt', {
        prompt: 'Build a RAP service for invoices',
        target_runtime: 'coding-agent',
        clean_core: 'true',
      });
      const text = rendered.messages?.[0]?.content?.text || '';
      expect(text).toContain('Build a RAP service for invoices');
      expect(text).toContain('analyze_and_ground_sap_prompt');
      expect(text).toContain('lookup_sap_term');
      expect(text).toContain('kg_prerequisites');
    });
  });
});
