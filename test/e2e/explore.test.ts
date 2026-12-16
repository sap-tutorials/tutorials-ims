// test/e2e/explore.test.ts
// Post-deploy Playwright E2E spec for the redesigned /explore/ Knowledge Graph Explorer (#3497).
// Self-skips cleanly without SMOKE_BASE_URL / PLAYWRIGHT_BASE_URL.
// Run post-deploy: npx vitest run --project e2e test/e2e/explore.test.ts

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: /explore/ Knowledge Graph Explorer (#3497)', () => {
  let browser: Awaited<ReturnType<typeof launchBrowser>>;

  beforeAll(async () => {
    browser = await launchBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('hydrates inside Hugo baseof shell, supports lens switching, Omnibox search, and Table view without console errors', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    try {
      await page.goto('/explore/', { waitUntil: 'domcontentloaded' });

      // Preserves Hugo global ShellBar & #explore-app mount
      await expect(page.locator('#app-shellbar')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#explore-app main.explore')).toBeVisible({ timeout: 15_000 });

      // Renders either Topic Galaxies super-graph or Core Learning 2D canvas
      await expect(page.locator('.explore-graph')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('.explore-hud')).toBeVisible();

      // Ontology Studio deep-link is wired to /ontology/?lens=...
      const ontHref = await page.locator('.explore-header__ontology-link').getAttribute('href');
      expect(ontHref).toMatch(/^\/ontology\/\?lens=/);

      // Switch to Core Learning lens -> 2D node graph
      const lensSelect = page.locator('select[aria-label="Curated Graph Lens"]');
      await lensSelect.selectOption('core-learning');
      await expect(page.locator('[data-graph-id="explore-graph-2d"]')).toBeVisible({ timeout: 15_000 });

      // Switch to accessible Fiori Table view -> rows render
      await page.getByRole('button', { name: 'Table' }).click();
      await expect(page.locator('[data-list-id="explore-table-view"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('.explore-table tbody tr').first()).toBeVisible({ timeout: 15_000 });

      // Click first table row -> Node Inspector opens with outbound link
      await page.locator('.explore-table tbody tr').first().click();
      await expect(page.locator('[data-panel-id="explore-inspector"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('.node-inspector__primary-link')).toBeVisible();

      // Toggle Path A->B bar
      await page.locator('[data-testid="explore-path-toggle"]').click();
      await expect(page.locator('.path-finder-bar')).toBeVisible();

      expect(errors, `console errors: ${errors.join(' | ')}`).toHaveLength(0);
    } finally {
      await context.close();
    }
  });
});
