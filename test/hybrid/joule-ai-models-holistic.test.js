// test/hybrid/joule-ai-models-holistic.test.js
//
// Holistic hybrid test for #3349:
//   1. Verifies HANA ChatSettings v21 schema (modelName, reasoningModelName, batchModelName).
//   2. Verifies AdminService.ChatSettings/availableModels() merges the curated catalog
//      with live @sap-ai-sdk/ai-api discovery and returns defaultModel='gpt-6.1-terra'.
//   3. Verifies AdminService.ChatSettings server-side validation + 3-tier model resolution
//      (chat, reasoning, batch) against real HANA (restoring the original row in finally).
//   4. When HYBRID_AI_TESTS=true, exercises all 3 tiers end-to-end against live SAP AI Core
//      Orchestration (streamChat SSE on gpt-6.1-terra, CodeCheck on gpt-6.1-sol, and
//      Category Classifier on gemini-4-hydrogen).

import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';
import { isSafeForWrites } from './_guard.js';
import { resolveChatLlmSettings } from '../../srv/lib/chat-settings-resolver.js';
import { tokensToCents } from '../../srv/lib/_token-cost.js';
import { defaultCallModel } from '../../srv/lib/code-check-llm.js';
import { streamChat, SEARCH_TUTORIALS_TOOL } from '../../srv/lib/chat-orchestrator.js';
import { classifyViaLlm } from '../../packages/content/category-classifier-llm.js';

cds.test('serve', '--project', '.', '--profile', 'hybrid');

const CHAT_ID = '00000000-0000-0000-0000-00000000c8a7';
const RUN_WRITES = isSafeForWrites();
const RUN_LIVE_AI = process.env.HYBRID_AI_TESTS === 'true' && RUN_WRITES;

describe('Joule AI Core models holistic hybrid (#3349)', () => {
  let db;
  let adminSrv;

  beforeAll(async () => {
    db = await cds.connect.to('db');
    adminSrv = await cds.connect.to('AdminService');
  });

  it('HANA ChatSettings singleton has v21 columns (modelName, reasoningModelName, batchModelName)', async () => {
    const row = await db.run(
      SELECT.one.from('com.sap.developers.ims.ChatSettings').where({ ID: CHAT_ID })
    );
    expect(row).toBeTruthy();
    expect(row).toHaveProperty('modelName');
    expect(row).toHaveProperty('reasoningModelName');
    expect(row).toHaveProperty('batchModelName');
    expect(row).toHaveProperty('embeddingModel');
  });

  it('AdminService.ChatSettings/availableModels() returns defaultModel=gpt-6.1-terra and AI Core catalog', async () => {
    const adminUser = new cds.User.Privileged();
    const res = await adminSrv.tx({ user: adminUser }, tx =>
      tx.send({ event: 'availableModels', entity: 'ChatSettings' })
    );
    expect(res.defaultModel).toBe('gpt-6.1-terra');
    expect(res.defaultEmbeddingModel).toBe('text-embedding-3-small');

    const chatIds = res.chatModels.map(m => m.id);
    for (const id of [
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-luna',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-4-argon',
      'anthropic--claude-4.6-sonnet',
    ]) {
      expect(chatIds).toContain(id);
    }
    expect(res.embeddingModels.map(m => m.id)).toContain('text-embedding-3-small');
  });

  it.runIf(RUN_WRITES)('validates ChatSettings model fields in HANA and resolves 3 tiers (chat, reasoning, batch)', async () => {
    const adminUser = new cds.User.Privileged();
    const originalRow = await db.run(
      SELECT.one.from('com.sap.developers.ims.ChatSettings').where({ ID: CHAT_ID })
    );

    try {
      await expect(
        adminSrv.tx({ user: adminUser }, tx =>
          tx.run(UPDATE('ChatSettings').set({ modelName: 'invalid-nonexistent-model' }).where({ ID: CHAT_ID }))
        )
      ).rejects.toThrow(/Invalid modelName/);

      await adminSrv.tx({ user: adminUser }, tx =>
        tx.run(
          UPDATE('ChatSettings')
            .set({
              modelName: 'gpt-6.1-terra',
              reasoningModelName: 'gpt-6.1-sol',
              batchModelName: 'gemini-4-hydrogen',
            })
            .where({ ID: CHAT_ID })
        )
      );

      expect((await resolveChatLlmSettings({ useCase: 'chat' })).modelName).toBe('gpt-6.1-terra');
      expect((await resolveChatLlmSettings({ useCase: 'reasoning' })).modelName).toBe('gpt-6.1-sol');
      expect((await resolveChatLlmSettings({ useCase: 'batch' })).modelName).toBe('gemini-4-hydrogen');
    } finally {
      await db.run(
        UPDATE('com.sap.developers.ims.ChatSettings')
          .set({
            modelName: originalRow.modelName ?? null,
            reasoningModelName: originalRow.reasoningModelName ?? null,
            batchModelName: originalRow.batchModelName ?? null,
            embeddingModel: originalRow.embeddingModel ?? 'text-embedding-3-small',
            enabled: originalRow.enabled,
          })
          .where({ ID: CHAT_ID })
      );
    }
  });

  it.runIf(RUN_LIVE_AI)('executes live AI Core calls across all 3 tiers (chat=gpt-6.1-terra, reasoning=gpt-6.1-sol, batch=gemini-4-hydrogen)', async () => {
    const adminUser = new cds.User.Privileged();
    const originalRow = await db.run(
      SELECT.one.from('com.sap.developers.ims.ChatSettings').where({ ID: CHAT_ID })
    );

    try {
      await adminSrv.tx({ user: adminUser }, tx =>
        tx.run(
          UPDATE('ChatSettings')
            .set({
              modelName: 'gpt-6.1-terra',
              reasoningModelName: 'gpt-6.1-sol',
              batchModelName: 'gemini-4-hydrogen',
            })
            .where({ ID: CHAT_ID })
        )
      );

      const chatResolved = await resolveChatLlmSettings({ useCase: 'chat' });

      // 1) Reasoning tier: CodeCheck on gpt-6.1-sol
      const ccRes = await defaultCallModel({
        system: 'You are a CAP Node.js code reviewer. Grade the submission and call submitVerdict.',
        user: 'Reference: srv.on("READ", "Books", () => [])\nSubmission: srv.on("READ", "Books", () => [])',
      });
      expect(ccRes.modelName).toBe('gpt-6.1-sol');
      expect(['pass', 'partial', 'fail']).toContain(ccRes.verdict?.verdict);
      expect(
        tokensToCents({
          promptTokens: ccRes.promptTokens || 100,
          completionTokens: ccRes.completionTokens || 50,
          modelName: ccRes.modelName,
        })
      ).toBeGreaterThan(0);

      // 2) Batch tier: Category Classifier on gemini-4-hydrogen
      const catRes = await classifyViaLlm({
        title: 'Build a CAP Application with SAP HANA Cloud',
        description: 'Create a Node.js CAP service and deploy to SAP BTP Cloud Foundry.',
        tagSlugs: ['software-product>sap-cap'],
        taxonomy: [
          { slug: 'app-dev-automation', label: 'Application Development & Automation' },
          { slug: 'data-analytics', label: 'Data & Analytics' },
        ],
      });
      expect(catRes.modelName).toBe('gemini-4-hydrogen');
      expect(catRes.assigned.length).toBeGreaterThanOrEqual(1);

      // 3) Chat tier: streamChat SSE on gpt-6.1-terra (with temperature=0.51 auto-omitted)
      const frames = [];
      const fakeRes = {
        write(chunk) {
          const str = String(chunk).trim();
          if (str.startsWith('data: ')) {
            try { frames.push(JSON.parse(str.slice(6))); } catch { /* ignore */ }
          }
        },
        end() { this.ended = true; },
      };
      await streamChat({
        res: fakeRes,
        system: 'You are Joule, the SAP Developers assistant. Reply concisely in one sentence.',
        messages: [{ role: 'user', content: 'Say hello and name SAP CAP in one short sentence.' }],
        deploymentId: chatResolved.deploymentId,
        modelName: chatResolved.modelName,
        temperature: 0.51,
        maxTokens: 200,
        tools: [SEARCH_TUTORIALS_TOOL],
      });
      expect(frames.find(f => f.type === 'error')).toBeUndefined();
      expect(frames.some(f => f.type === 'done')).toBe(true);
      expect(frames.filter(f => f.type === 'delta').map(f => f.content).join('').length).toBeGreaterThan(0);
    } finally {
      await db.run(
        UPDATE('com.sap.developers.ims.ChatSettings')
          .set({
            modelName: originalRow.modelName ?? null,
            reasoningModelName: originalRow.reasoningModelName ?? null,
            batchModelName: originalRow.batchModelName ?? null,
            embeddingModel: originalRow.embeddingModel ?? 'text-embedding-3-small',
            enabled: originalRow.enabled,
          })
          .where({ ID: CHAT_ID })
      );
    }
  }, 120_000);
});
