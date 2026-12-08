// e2e: /api-docs/, /api-docs/sage/, and /admin-ui/#sage-releases (#3344).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl())('e2e: API docs & SAGE page (#3344)', () => {
  let browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('renders /api-docs/ with section cards and links to /api-docs/sage/', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/api-docs/', { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await page.locator('h1.api-docs-hero__title').first().waitFor({ state: 'visible', timeout: 15_000 });
      expect(await page.locator('.api-docs-section-card').count()).toBeGreaterThan(2);
      const sageLink = page.locator('a[href="/api-docs/sage/"]').first();
      expect(await sageLink.isVisible()).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('renders /api-docs/sage/ with sign-in gate for anonymous visitors and link to meta tutorial', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const response = await page.goto('/api-docs/sage/', { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await page.locator('#sage-download-heading').waitFor({ state: 'visible', timeout: 15_000 });
      const metaLink = page.locator('a[href="/tutorials/sage-getting-started"]').first();
      expect(await metaLink.isVisible()).toBe(true);

      // Verify blockquote callout remains readable in dark mode (html.dark)
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      const bqBg = await page.locator('.api-docs-content blockquote').first().evaluate(el => getComputedStyle(el).backgroundColor);
      expect(bqBg).not.toBe('rgb(254, 247, 230)');
    } finally {
      await context.close();
    }
  });
});

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: Admin SAGE Releases table (#3344)', () => {
  let browser;
  beforeAll(async () => {
    requireCredentials();
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('loads the SAGE Releases admin table and displays fixture rows', async () => {
    const { context, page } = await newPage(browser);
    try {
      await page.route('**/admin/SageReleases*', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            value: [
              {
                ID: 'fixture-208',
                version: '2.0.8',
                title: 'SAGE 2.0.8: SAP-default author sign-in',
                releaseNotes: 'Security updates',
                isLatest: true,
                hasAsset: true,
                filename: 'sage-tutorial-extension-2.0.8.vsix',
                byteSize: 5121587,
                publishedAt: '2026-12-07T17:07:17Z',
              },
            ],
          }),
        })
      );
      await page.goto('/admin-ui/#sage-releases', { waitUntil: 'domcontentloaded' });
      const table = page.locator('[id$="--sageReleasesTable"]');
      await table.getByText('v2.0.8', { exact: true }).waitFor();
      expect(await table.getByText('Latest', { exact: true }).isVisible()).toBe(true);
    } finally {
      await context.close();
    }
  });
});
