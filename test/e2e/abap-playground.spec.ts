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

  it('publishes RAP100 OData V4 service and runs interactive Fiori Preview draft create, validation, save & feature control', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/abap-playground/', { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await page.locator('[data-testid="btn-starter-gallery"]').waitFor({ state: 'visible', timeout: 25_000 });

      // Open Examples gallery and load RAP100 Workshop starter
      await page.locator('[data-testid="btn-starter-gallery"]').click();
      const rap100Card = page.locator('[data-testid="starter-card-rap100-travel-app"]');
      await rap100Card.waitFor({ state: 'visible', timeout: 10_000 });
      await rap100Card.click();

      // Fiori Preview List Report auto-opens with 6 seeded Travels
      await page.locator('[data-testid="fiori-list-report"]').waitFor({ state: 'visible', timeout: 25_000 });
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="fiori-lr-table"]')?.textContent ?? '').includes('Sunshine Travel'),
        { timeout: 15_000 },
      );

      // Click Create -> opens new Draft on Object Page
      await page.locator('[data-testid="fiori-btn-create"]').click();
      await page.locator('[data-testid="fiori-object-page"]').waitFor({ state: 'visible', timeout: 15_000 });

      // Click Validate (Prepare) with empty CustomerID -> triggers /DMO/CM_FLIGHT_MESSAGES validation error
      await page.locator('[data-testid="fiori-op-btn-prepare"]').click();
      await page.locator('[data-testid="fiori-validation-messages"]').waitFor({ state: 'visible', timeout: 15_000 });

      // Fill valid fields & Save -> activates draft to Active instance
      const setUi5Input = async (testId: string, val: string) => {
        const el = page.locator(`[data-testid="${testId}"] input`);
        await el.fill(val);
      };
      await setUi5Input('fiori-field-agencyID', '070001');
      await setUi5Input('fiori-field-customerID', '000001');
      await setUi5Input('fiori-field-beginDate', '2027-09-01');
      await setUi5Input('fiori-field-endDate', '2027-09-10');
      await setUi5Input('fiori-field-bookingFee', '40');
      await setUi5Input('fiori-field-totalPrice', '1200');
      await setUi5Input('fiori-field-currencyCode', 'EUR');
      await setUi5Input('fiori-field-description', 'E2E RAP100 Draft Trip');

      await page.locator('[data-testid="fiori-op-btn-save"]').click();
      await page.locator('[data-testid="fiori-op-btn-edit"]').waitFor({ state: 'visible', timeout: 15_000 });

      // Execute Accept Travel -> flips status to Accepted and disables Edit via dynamic feature control
      await page.locator('[data-testid="fiori-op-action-acceptTravel"]').click();
      await page.waitForFunction(
        () => {
          const editBtn = document.querySelector('[data-testid="fiori-op-btn-edit"]');
          return editBtn?.hasAttribute('disabled') === true;
        },
        { timeout: 15_000 },
      );
    } finally {
      await context.close();
    }
  });
});
