// e2e: Joule Memory (#3476) — /me/#joule-memory Vue 3 island & /admin-ui/#joule settings.
//
// Self-skips cleanly when SMOKE_BASE_URL / PLAYWRIGHT_BASE_URL is absent so
// `npm test` (unit tier) and credential-less local runs stay green.
//
// Run against a deployed approuter:
//   SMOKE_BASE_URL=https://… SMOKE_TECH_USER=… SMOKE_TECH_PASSWORD=… \
//     npx vitest run --project e2e test/e2e/joule-memory.e2e.test.js
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: Joule Memory (/me/#joule-memory + /admin-ui/#joule) (#3476)', () => {
  let browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('/me/#joule-memory renders <main>, the #joule-memory panel, and #me-joule-memory mount', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/me/#joule-memory', { waitUntil: 'domcontentloaded' });
      expect(response, 'no response received').not.toBeNull();
      expect(response.status(), `unexpected status ${response.status()} for /me/#joule-memory`).toBe(200);

      await page.locator('main').first().waitFor({ state: 'visible', timeout: 15_000 });
      expect(
        await page.locator('#joule-memory').count(),
        '/me/ must render the #joule-memory ui5-panel'
      ).toBeGreaterThan(0);
      expect(
        await page.locator('#me-joule-memory').count(),
        '/me/ must render the #me-joule-memory Vue island mount'
      ).toBeGreaterThan(0);
      expect(
        await page.locator('#sb-user-popover a[href="/me/#joule-memory"]').count(),
        'header user popover must link to /me/#joule-memory'
      ).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });

  it('hydrates Joule Memory island on /me/#joule-memory when signed in', async () => {
    if (!hasCredentials()) return;

    const { context, page } = await newPage(browser, { authenticated: true });
    try {
      await page.goto('/me/#joule-memory', { waitUntil: 'domcontentloaded' });
      await page.locator('#me-joule-memory .joule-mem').waitFor({ state: 'visible', timeout: 15_000 });
      expect(
        await page.locator('#me-joule-memory [data-testid="memory-capacity"]').count()
      ).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });

  it('/admin-ui/#joule renders the four Joule Memory settings controls', async () => {
    if (!hasCredentials()) return;

    const { context, page } = await newPage(browser, { authenticated: true });
    try {
      await page.route('**/admin/ChatSettings/AdminService.availableModels()', (route) => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          defaultModel: 'gpt-6.1-terra',
          defaultEmbeddingModel: 'text-embedding-3-small',
          chatModels: [
            { id: 'gpt-6.1-terra', label: 'OpenAI GPT-6.1 Terra', provider: 'OpenAI', tier: 'fast', supportsTemperature: false },
          ],
          embeddingModels: [
            { id: 'text-embedding-3-small', label: 'OpenAI Text Embedding 3 Small', provider: 'OpenAI' },
          ],
        }),
      }));

      await page.route('**/admin/ChatSettings', (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              enabled: true,
              deploymentId: 'da6d9c5e3fb50c3d',
              modelName: 'gpt-6.1-terra',
              memoryEnabled: false,
              memoryImplicitCaptureEnabled: true,
              maxMemoriesPerUser: 100,
              memoryTokenBudget: 800,
            }),
          });
        }
        return route.fallback();
      });

      await page.goto('/admin-ui/#joule', { waitUntil: 'domcontentloaded' });
      await page.getByText('Enable Joule Memory', { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByText('Allow opt-in automatic capture from chat', { exact: true }).waitFor();
      await page.getByText('Max active memories per developer', { exact: true }).waitFor();
      await page.getByText('Per-turn prompt token budget', { exact: true }).waitFor();
    } finally {
      await context.close();
    }
  });
});
