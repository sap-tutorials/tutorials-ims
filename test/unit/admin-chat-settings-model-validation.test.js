import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import cds from '@sap/cds';
import { tokensToCents } from '../../srv/lib/_token-cost.js';

const schemaPath = path.join(process.cwd(), 'srv', 'admin-service.cds');
const CHAT_ID = '00000000-0000-0000-0000-00000000c8a7';

async function seedChatSettings(fields = {}) {
  const { ChatSettings } = cds.entities('com.sap.developers.ims');
  await DELETE.from(ChatSettings);
  await INSERT.into(ChatSettings).entries({ ID: CHAT_ID, ...fields });
}

describe('AdminService ChatSettings model catalog & validation (#3349)', () => {
  let srv;

  beforeEach(async () => {
    await cds.deploy(schemaPath).to('sqlite::memory:');
    srv = await cds.serve('AdminService').from('./srv/admin-service');
    await seedChatSettings();
  });

  afterEach(() => {
    delete globalThis.__TEST_listAiCoreModels;
  });

  it('availableModels() returns defaultModel=gpt-6.1-terra plus curated chat and embedding models', async () => {
    const user = new cds.User.Privileged();
    const res = await srv.tx({ user }, tx => tx.send({ event: 'availableModels', entity: 'ChatSettings' }));
    expect(res.defaultModel).toBe('gpt-6.1-terra');
    expect(res.defaultEmbeddingModel).toBe('text-embedding-3-small');

    const chatIds = res.chatModels.map(m => m.id);
    expect(chatIds).toContain('gpt-6.1-terra');
    expect(chatIds).toContain('gpt-6.1-sol');
    expect(chatIds).toContain('gemini-4-hydrogen');
    expect(chatIds).toContain('gemini-4-neon');
    expect(chatIds).toContain('gemini-4-carbon');
    expect(chatIds).toContain('gemini-4-argon');
    expect(chatIds).toContain('anthropic--claude-4.6-sonnet');

    const embedIds = res.embeddingModels.map(m => m.id);
    expect(embedIds).toContain('text-embedding-3-small');
    expect(embedIds).toContain('gemini-embedding');
  });

  it('merges dynamically discovered SAP AI Core models from listModels()', async () => {
    globalThis.__TEST_listAiCoreModels = async () => [
      {
        model: 'gemini-4.5-experimental',
        provider: 'Google',
        displayName: 'Gemini 4.5 Experimental',
        versions: [{ isLatest: true, streamingSupported: true, capabilities: ['text-generation', 'reasoning'] }],
      },
      {
        model: 'custom-embed-v1',
        provider: 'SAP',
        displayName: 'Custom Embed V1',
        versions: [{ isLatest: true, streamingSupported: false, capabilities: ['embedding'] }],
      },
    ];

    const user = new cds.User.Privileged();
    const res = await srv.tx({ user }, tx => tx.send({ event: 'availableModels', entity: 'ChatSettings' }));
    expect(res.chatModels.map(m => m.id)).toContain('gemini-4.5-experimental');
    expect(res.embeddingModels.map(m => m.id)).toContain('custom-embed-v1');

    // Newly discovered model is also accepted on PATCH
    await srv.tx({ user }, tx =>
      tx.run(UPDATE('AdminService.ChatSettings').set({ modelName: 'gemini-4.5-experimental' }).where({ ID: CHAT_ID }))
    );
    const updated = await srv.tx({ user }, tx => tx.run(SELECT.one.from('AdminService.ChatSettings').where({ ID: CHAT_ID })));
    expect(updated.modelName).toBe('gemini-4.5-experimental');
  });

  it('accepts valid modelName, reasoningModelName, batchModelName, and embeddingModel on UPDATE and normalizes blank to null', async () => {
    const user = new cds.User.Privileged();
    await srv.tx({ user }, tx =>
      tx.run(
        UPDATE('AdminService.ChatSettings')
          .set({
            modelName: 'gpt-6.1-terra',
            reasoningModelName: 'gpt-6.1-sol',
            batchModelName: 'gemini-4-hydrogen',
            embeddingModel: 'text-embedding-3-large',
          })
          .where({ ID: CHAT_ID })
      )
    );

    let row = await srv.tx({ user }, tx => tx.run(SELECT.one.from('AdminService.ChatSettings').where({ ID: CHAT_ID })));
    expect(row.modelName).toBe('gpt-6.1-terra');
    expect(row.reasoningModelName).toBe('gpt-6.1-sol');
    expect(row.batchModelName).toBe('gemini-4-hydrogen');
    expect(row.embeddingModel).toBe('text-embedding-3-large');

    // Blank strings normalize to null (meaning "use server default / inherit primary")
    await srv.tx({ user }, tx =>
      tx.run(
        UPDATE('AdminService.ChatSettings')
          .set({
            modelName: '   ',
            reasoningModelName: '',
            batchModelName: '',
          })
          .where({ ID: CHAT_ID })
      )
    );
    row = await srv.tx({ user }, tx => tx.run(SELECT.one.from('AdminService.ChatSettings').where({ ID: CHAT_ID })));
    expect(row.modelName).toBeNull();
    expect(row.reasoningModelName).toBeNull();
    expect(row.batchModelName).toBeNull();
  });

  it('rejects invalid modelName, reasoningModelName, batchModelName, and embeddingModel with 400', async () => {
    const user = new cds.User.Privileged();

    await expect(
      srv.tx({ user }, tx =>
        tx.run(UPDATE('AdminService.ChatSettings').set({ modelName: 'typo-not-a-valid-model' }).where({ ID: CHAT_ID }))
      )
    ).rejects.toThrow(/Invalid modelName 'typo-not-a-valid-model'/);

    await expect(
      srv.tx({ user }, tx =>
        tx.run(UPDATE('AdminService.ChatSettings').set({ reasoningModelName: 'invalid-reasoning-model' }).where({ ID: CHAT_ID }))
      )
    ).rejects.toThrow(/Invalid reasoningModelName 'invalid-reasoning-model'/);

    await expect(
      srv.tx({ user }, tx =>
        tx.run(UPDATE('AdminService.ChatSettings').set({ batchModelName: 'invalid-batch-model' }).where({ ID: CHAT_ID }))
      )
    ).rejects.toThrow(/Invalid batchModelName 'invalid-batch-model'/);

    await expect(
      srv.tx({ user }, tx =>
        tx.run(UPDATE('AdminService.ChatSettings').set({ embeddingModel: 'invalid-embed-model' }).where({ ID: CHAT_ID }))
      )
    ).rejects.toThrow(/Invalid embeddingModel 'invalid-embed-model'/);
  });

  it('tokensToCents covers all new Gemini 4.x and OpenAI 6.1 models without throwing', () => {
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gpt-6.1-terra' })).toBe(600);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gpt-6.1-sol' })).toBe(1200);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gemini-4-hydrogen' })).toBe(900);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gemini-4-neon' })).toBe(1800);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gemini-4-carbon' })).toBe(2400);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'gemini-4-argon' })).toBe(1800);
    expect(tokensToCents({ promptTokens: 1_000_000, completionTokens: 1_000_000, modelName: 'anthropic--claude-4.6-sonnet' })).toBe(1800);
  });
});
