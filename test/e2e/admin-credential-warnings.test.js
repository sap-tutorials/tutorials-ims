// Read-only browser regression: synthetic warning responses, no value writes or rotation.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: credential policy notifications', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });
  it('renders history/age/unavailable warnings without null-day expiry messages', async () => {
    const { context, page } = await newPage(browser);
    try {
      await page.route(url => url.pathname === '/admin/secretWarnings()', route => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify({ value: [
          { key: 'E2E_HISTORY', severity: 'WARNING', reason: 'missing-history', daysRemaining: null },
          { key: 'E2E_AGE', severity: 'CRITICAL', reason: 'rotation-age', daysRemaining: -1 },
          { key: 'E2E_UNAVAILABLE', severity: 'CRITICAL', reason: 'missing-value', daysRemaining: null },
        ] }),
      }));
      await page.goto('/admin-ui/#secrets', { waitUntil: 'domcontentloaded' });
      await page.locator('[id$="notificationsBtn"]').click();
      await page.getByText('Rotation history missing or invalid', { exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
      expect(await page.getByText('30-day rotation deadline', { exact: false }).count()).toBeGreaterThan(0);
      expect(await page.getByText('Credential value missing or unavailable', { exact: true }).count()).toBeGreaterThan(0);
      expect(await page.getByText('Expires in null day(s)', { exact: true }).count()).toBe(0);
    } finally { await context.close(); }
  });
});
