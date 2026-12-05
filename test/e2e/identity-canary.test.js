// Opt-in, read-only browser check: separate canary target, no platform credentials.
import { describe, it, expect } from 'vitest';
import { chromium } from 'playwright-core';

const base = 'https://tutorials-dev-identity-canary.cfapps.eu10-005.hana.ondemand.com';
describe.skipIf(process.env.IDENTITY_CANARY_E2E !== 'true')('DEV identity canary public boundary', () => {
  it('renders provider links and does not serve the protected file anonymously', async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(base);
      expect(await page.getByRole('heading', { name: 'Tutorials DEV sign-in check' }).count()).toBe(1);
      expect(await page.getByRole('link', { name: 'Sign in with SAP' }).getAttribute('href')).toBe('/verified?sap_idp=sap.default');
      expect(await page.getByRole('link', { name: 'Sign in with GitHub' }).getAttribute('href')).toBe('/verified?sap_idp=sap.custom,GitHub');
      expect(await page.getByRole('link', { name: 'Check author access with SAP ID' }).getAttribute('href')).toBe('/author-check?sap_idp=sap.default');
      expect(await page.getByRole('link', { name: 'Check administrator access with SAP ID' }).getAttribute('href')).toBe('/admin-check?sap_idp=sap.default');
      for (const route of ['/verified.html', '/private/verified.html']) {
        const response = await page.goto(base + route);
        expect(response.status()).toBe(404);
        expect(await page.getByRole('heading', { name: 'DEV access verified' }).count()).toBe(0);
      }
    } finally { await context.close(); await browser.close(); }
  });
});
