// test/e2e/homepage-editor.spec.ts
//
// Post-deploy Playwright E2E smoke for /homepage-editor/ (#3474).
// Self-skips when SMOKE_BASE_URL / PLAYWRIGHT_BASE_URL or tech-user credentials
// are absent (repo e2e convention, #1338). `npm test` (unit suite) is unaffected.
//
// Run post-deploy only:
//   npx vitest run --project e2e test/e2e/homepage-editor.spec.ts

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCreds } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCreds())(
  'e2e: /homepage-editor/ (Visual Homepage & Content Shelves Studio)',
  () => {
    let browser: Awaited<ReturnType<typeof launchBrowser>>;

    beforeAll(async () => {
      browser = await launchBrowser();
    });

    afterAll(async () => {
      await browser?.close();
    });

    it('loads the authenticated three-pane workbench and same-origin preview iframe', async () => {
      const { context, page } = await newPage(browser, { authenticated: true });
      try {
        const response = await page.goto('/homepage-editor/', {
          waitUntil: 'domcontentloaded',
        });
        expect(response, 'no response received').not.toBeNull();
        expect(response!.status(), 'unexpected status for /homepage-editor/').toBe(200);

        await page
          .locator('[data-testid="homepage-editor-shell"]')
          .waitFor({ state: 'visible', timeout: 25_000 });
        await expect(page.locator('[data-testid="pane-outline"]')).toBeVisible();
        await expect(page.locator('[data-testid="pane-canvas"]')).toBeVisible();
        await expect(page.locator('[data-testid="pane-inspector"]')).toBeVisible();
        await expect(page.locator('[data-testid="canvas-iframe"]')).toBeVisible();
      } finally {
        await context.close();
      }
    });

    it('switches responsive viewports and opens governance dialogs', async () => {
      const { context, page } = await newPage(browser, { authenticated: true });
      try {
        await page.goto('/homepage-editor/', { waitUntil: 'domcontentloaded' });
        await page
          .locator('[data-testid="homepage-editor-shell"]')
          .waitFor({ state: 'visible', timeout: 25_000 });

        await page.locator('[data-testid="viewport-mobile"]').click();
        const frame = page.locator('[data-testid="canvas-viewport-frame"]');
        await expect(frame).toHaveAttribute('data-viewport', 'mobile');

        await page.locator('[data-testid="btn-version-history"]').click();
        await page
          .locator('[data-testid="revision-history-dialog"]')
          .waitFor({ state: 'visible', timeout: 10_000 });
      } finally {
        await context.close();
      }
    });

    it('returns 404 with noindex + no-store headers for unknown preview tokens', async () => {
      const { context, page } = await newPage(browser, { authenticated: false });
      try {
        const res = await page.goto('/preview/pages/nonexistent-token-0000000000', {
          waitUntil: 'domcontentloaded',
        });
        expect(res).not.toBeNull();
        expect(res!.status()).toBe(404);
        const headers = res!.headers();
        expect(headers['x-robots-tag']).toContain('noindex');
        expect(headers['cache-control']).toContain('no-store');
      } finally {
        await context.close();
      }
    });
  },
);
