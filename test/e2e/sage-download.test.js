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

  it('renders releaseNotes as formatted Markdown in /api-docs/sage/ (#3402)', async () => {
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      await page.route('**/auth/user', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ authenticated: true, isAuthor: true }),
        })
      );
      await page.route('**/api/sage/releases', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            releases: [
              {
                id: 'fixture-208',
                version: '2.0.8',
                title: 'SAGE 2.0.8: SAP-default author sign-in',
                releaseNotes: '**Highlights**\n- Added `OAuth` sign-in\n- Read [setup guide](https://developers.sap.com/tutorials/sage-getting-started)',
                releaseNotesHtml: '<p><strong>Highlights</strong></p>\n<ul>\n<li>Added <code>OAuth</code> sign-in</li>\n<li>Read <a href="https://developers.sap.com/tutorials/sage-getting-started">setup guide</a></li>\n</ul>',
                isLatest: true,
                publishedAt: '2026-12-07T17:07:17Z',
                filename: 'sage-tutorial-extension-2.0.8.vsix',
                byteSize: 5121587,
                downloadUrl: '/api/sage/releases/2.0.8/download',
              },
            ],
          }),
        })
      );
      await page.goto('/api-docs/sage/', { waitUntil: 'domcontentloaded' });
      const notes = page.locator('.sage-release-notes');
      await notes.waitFor({ state: 'visible', timeout: 15_000 });
      expect(await notes.locator('strong').textContent()).toBe('Highlights');
      expect(await notes.locator('code').textContent()).toBe('OAuth');
      expect(await notes.locator('li').count()).toBe(2);
      const link = notes.locator('a[href="https://developers.sap.com/tutorials/sage-getting-started"]');
      expect(await link.textContent()).toBe('setup guide');
      expect(await link.getAttribute('target')).toBe('_blank');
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
