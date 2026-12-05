import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('SAP account registration page', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });
  it('offers explicit registration without automatically granting access', async () => {
    const { context, page } = await newPage(browser);
    try {
      await page.goto('/account/identity-registration', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Register your SAP account' }).waitFor({ state: 'visible' });
      expect(await page.getByRole('button', { name: 'Register this SAP account' }).isEnabled()).toBe(true);
      expect(await page.getByRole('status').textContent()).toBe('');
      expect(await page.locator('main').textContent()).toContain('Registration does not grant new permissions');
    } finally { await context.close(); }
  });
});
