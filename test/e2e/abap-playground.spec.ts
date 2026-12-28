// test/e2e/abap-playground.spec.ts
//
// Post-deploy Playwright E2E smoke for /abap-playground/ (#3640).
// Self-skips when PLAYWRIGHT_BASE_URL / SMOKE_BASE_URL is absent
// (repo e2e convention, #1338). `npm test` (unit suite) is unaffected.
//
// Run post-deploy only:
//   npx vitest run --project e2e test/e2e/abap-playground.spec.ts

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: /abap-playground/ (SAP ABAP Cloud & CDS Playground)', () => {
  let browser: Awaited<ReturnType<typeof launchBrowser>>;

  beforeAll(async () => {
    browser = await launchBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('loads anonymously without XSUAA redirect, executes starter RAP workspace in WASM, and previews /DMO/FLIGHT', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/abap-playground/', { waitUntil: 'domcontentloaded' });
      expect(response, 'no response received').not.toBeNull();
      expect(response!.status(), 'unexpected status for /abap-playground/').toBe(200);
      expect(page.url()).toContain('/abap-playground');

      await page.locator('[data-testid="fiori-shellbar"]').waitFor({ state: 'visible', timeout: 25_000 });
      await page.locator('[data-testid="project-explorer"]').waitFor({ state: 'visible', timeout: 15_000 });
      await page.locator('[data-testid="output-body"]').waitFor({ state: 'visible', timeout: 20_000 });

      // Click /DMO/FLIGHT in Dictionary tree -> triggers F8 Data Preview in WASM
      const dmoFlight = page.locator('[data-testid="tree-dmo-/DMO/FLIGHT"]');
      await dmoFlight.waitFor({ state: 'visible', timeout: 10_000 });
      await dmoFlight.click();

      await page.waitForFunction(
        () => (document.querySelector('[data-testid="output-body"]')?.textContent ?? '').includes('A350-900'),
        { timeout: 15_000 },
      );

      // Click Share button -> verify compressed `#ws=` permalink hash
      await page.locator('[data-testid="btn-share"]').click();
      await page.waitForFunction(() => window.location.hash.startsWith('#ws='), { timeout: 10_000 });
      expect(page.url()).toContain('#ws=');
    } finally {
      await context.close();
    }
  });
});
