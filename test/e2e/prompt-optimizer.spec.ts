// test/e2e/prompt-optimizer.spec.ts
//
// Post-deploy Playwright E2E smoke for /prompt-optimizer/ (#3477).
// Self-skips when PLAYWRIGHT_BASE_URL / SMOKE_BASE_URL is absent
// (repo e2e convention, #1338). `npm test` (unit suite) is unaffected.
//
// Note: this repo runs playwright-core inside Vitest (Chai expect), so use
// `locator.waitFor({ state: 'visible' })` rather than Playwright Test's
// `expect(locator).toBeVisible()`.
//
// Run post-deploy only:
//   npx vitest run --project e2e test/e2e/prompt-optimizer.spec.ts

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: /prompt-optimizer/ (SAP Prompt Optimizer)', () => {
  let browser: Awaited<ReturnType<typeof launchBrowser>>;

  beforeAll(async () => {
    browser = await launchBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('loads anonymously without XSUAA redirect and renders split-pane workbench', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/prompt-optimizer/', { waitUntil: 'domcontentloaded' });
      expect(response, 'no response received').not.toBeNull();
      expect(response!.status(), 'unexpected status for /prompt-optimizer/').toBe(200);
      expect(page.url()).toContain('/prompt-optimizer/');

      await page.locator('[data-testid="workbench-header"]').waitFor({ state: 'visible', timeout: 20_000 });
      await page.locator('[data-testid="raw-prompt-input"]').waitFor({ state: 'visible', timeout: 10_000 });
      await page.locator('[data-testid="context-facet-picker"]').waitFor({ state: 'visible', timeout: 10_000 });
    } finally {
      await context.close();
    }
  });

  it('runs anonymous Analyze & Ground without login redirect, renders quality score, live {{VARIABLE}} filler, Diff, and Grounded From tabs', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      await page.goto('/prompt-optimizer/', { waitUntil: 'domcontentloaded' });
      const input = page.locator('[data-testid="raw-prompt-input"]');
      await input.waitFor({ state: 'visible', timeout: 20_000 });

      // Skip interactive backend assertion gracefully if feature flag is OFF on the target space
      const disabledBanner = page.locator('[data-testid="feature-disabled-banner"]');
      if (await disabledBanner.isVisible().catch(() => false)) {
        return;
      }

      await input.fill(
        'Build a CAP Node.js service on SAP Cloud Platform in SAP Web IDE using Open SQL that reads S/4HANA Business Partners',
      );
      await page.locator('[data-testid="deprecated-hints-strip"]').waitFor({ state: 'visible', timeout: 10_000 });

      await page.locator('[data-testid="analyze-btn"]').click();
      await page.locator('[data-testid="quality-score-card"]').waitFor({ state: 'visible', timeout: 20_000 });

      // Must remain on /prompt-optimizer/ (no anonymous XSUAA redirect)
      expect(page.url()).toContain('/prompt-optimizer/');

      const preText = (await page.locator('[data-testid="optimized-prompt-pre"]').textContent()) ?? '';
      expect(preText).toContain('SAP Business Technology Platform (SAP BTP)');
      expect(preText).toContain('SAP Business Application Studio');
      expect(preText).toContain('ABAP SQL');
      // Explanatory naming note preserves the deprecated term inside inline backticks
      expect(preText).toContain('(replaces deprecated `SAP Cloud Platform`)');
      // Outside the protected explanatory annotations, zero raw deprecated terms remain
      const withoutExplanations = preText.replace(/\(replaces deprecated `[^`]+`\)/g, '');
      expect(withoutExplanations).not.toContain('SAP Cloud Platform');
      expect(withoutExplanations).not.toContain('SAP Web IDE');
      expect(withoutExplanations).not.toContain('Open SQL');

      // Verify Diff & Grounded From tabs render cleanly
      await page.locator('[data-testid="right-tab-diff"]').click();
      await page.locator('[data-testid="rationale-cards"]').waitFor({ state: 'visible', timeout: 10_000 });

      await page.locator('[data-testid="right-tab-citations"]').click();
      await page.locator('[data-testid="grounded-from-panel"]').waitFor({ state: 'visible', timeout: 10_000 });
    } finally {
      await context.close();
    }
  });
});
