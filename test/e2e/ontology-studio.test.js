// e2e: unauthenticated Ontology Studio public viewer smoke (#3473).
// Path: browser → approuter /ontology/ → static /ontology-ui/* + CAP /graph/getOntologyBundle → HANA.
// Self-skips cleanly when SMOKE_BASE_URL / PLAYWRIGHT_BASE_URL is unset.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: Ontology Studio public viewer (#3473)', () => {
  let browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('loads /ontology/ anonymously with Horizon ShellBar, Public Viewer badge, core KG classes, and SPARQL/Sandbox controls', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      const response = await page.goto('/ontology/', { waitUntil: 'domcontentloaded' });
      expect(response, 'no response received for /ontology/').not.toBeNull();
      expect(response.status(), `unexpected status ${response.status()} for /ontology/`).toBe(200);

      // Horizon ShellBar renders primary title "Ontology Studio"
      const shellBar = page.locator('ui5-shellbar[primary-title="Ontology Studio"]').first();
      await shellBar.waitFor({ state: 'visible', timeout: 20_000 });

      // Anonymous mode indicator shows Public Viewer
      const modeTag = page.locator('[data-testid="mode-indicator"]').first();
      await modeTag.waitFor({ state: 'visible', timeout: 20_000 });
      expect(await modeTag.textContent()).toContain('Public Viewer');

      // Canonical core KG ontology classes render on the visual canvas
      await page
        .locator('[data-testid="class-card-kg:Concept"]')
        .first()
        .waitFor({ state: 'visible', timeout: 25_000 });
      expect(await page.locator('[data-testid="class-card-kg:Concept"]').count()).toBeGreaterThan(0);
      expect(await page.locator('[data-testid="class-card-kg:Tutorial"]').count()).toBeGreaterThan(0);

      // Fork to Sandbox + SPARQL Scratchpad controls are available
      expect(
        await page.locator('ui5-button:has-text("Fork to Sandbox")').count(),
        'Fork to Sandbox button should be present in Public Viewer mode'
      ).toBeGreaterThan(0);
      expect(
        await page.locator('[data-testid="toolbar-sparql-toggle-btn"]').count(),
        'SPARQL Scratchpad toggle button should be present'
      ).toBeGreaterThan(0);

      expect(pageErrors, `uncaught page errors on /ontology/: ${pageErrors.join('; ')}`).toHaveLength(0);
    } finally {
      await context.close();
    }
  });
});
