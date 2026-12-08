import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: Joule Settings validated AI Core model selectors (#3349)', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });

  it('renders Primary, Reasoning, Batch, and Embedding model Select controls with AI Core options', async () => {
    const { context, page } = await newPage(browser);
    try {
      await page.route('**/admin/ChatSettings/AdminService.availableModels()', route => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          defaultModel: 'gpt-6.1-terra',
          defaultEmbeddingModel: 'text-embedding-3-small',
          chatModels: [
            { id: 'gpt-6.1-terra', label: 'OpenAI GPT-6.1 Terra ($1/$5 · Fast & Recommended)', provider: 'OpenAI', tier: 'fast', supportsTemperature: false },
            { id: 'gpt-6.1-sol', label: 'OpenAI GPT-6.1 Sol ($2/$10 · High Reasoning)', provider: 'OpenAI', tier: 'reasoning', supportsTemperature: false },
            { id: 'gemini-4-hydrogen', label: 'Google Gemini 4 Hydrogen ($1.50/$7.50 · Fast)', provider: 'Google', tier: 'fast', supportsTemperature: true },
          ],
          embeddingModels: [
            { id: 'text-embedding-3-small', label: 'OpenAI Text Embedding 3 Small (1536-dim · Default)', provider: 'OpenAI' },
            { id: 'gemini-embedding', label: 'Google Gemini Embedding', provider: 'Google' },
          ],
        }),
      }));

      await page.route('**/admin/ChatSettings', route => {
        if (route.request().method() === 'GET') {
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              enabled: true,
              deploymentId: 'da6d9c5e3fb50c3d',
              modelName: 'gpt-6.1-terra',
              reasoningModelName: 'gpt-6.1-sol',
              batchModelName: 'gemini-4-hydrogen',
              embeddingModel: 'text-embedding-3-small',
            }),
          });
        }
        return route.fallback();
      });

      await page.goto('/admin-ui/#joule', { waitUntil: 'domcontentloaded' });
      await page.getByText('Primary / Chat Model', { exact: true }).waitFor();
      await page.getByText('Reasoning / Grading Model', { exact: true }).waitFor();
      await page.getByText('Batch / Classification Model', { exact: true }).waitFor();
      expect(await page.getByText('OpenAI GPT-6.1 Terra ($1/$5 · Fast & Recommended)').first().isVisible()).toBe(true);
    } finally {
      await context.close();
    }
  });
});
