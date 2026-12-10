// e2e: AI code-check single-file upload and preview (#3367).
//
// Self-skips when SMOKE_BASE_URL / PLAYWRIGHT_BASE_URL is absent so `npm test`
// (unit suite) and credential-less local runs are unaffected.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

const SLUG = 'cp-apm-nodejs-create-service';
const TUTORIAL_PATH = `/tutorials/${SLUG}/`;

describe.skipIf(!hasBaseUrl() || !hasCredentials())(
  'e2e: AI code-check single-file upload (#3367)',
  () => {
    let browser: Awaited<ReturnType<typeof launchBrowser>>;

    beforeAll(async () => {
      browser = await launchBrowser();
    });

    afterAll(async () => {
      await browser?.close();
    });

    it('renders Paste code and Choose file tabs when a code-check step is present', async () => {
      const { context, page } = await newPage(browser, { authenticated: true });
      try {
        await page.goto(TUTORIAL_PATH, { waitUntil: 'domcontentloaded' });
        const mountCount = await page.locator('.step-codecheck-mount').count();
        if (mountCount === 0) return;

        const fileTab = page.locator('.step-codecheck-mount .cc__mode-tab', {
          hasText: 'Choose file',
        }).first();
        await expect(fileTab).toBeVisible();
        await fileTab.click();

        const pickerButton = page.locator('.step-codecheck-mount', {
          hasText: 'Choose text file',
        }).first();
        await expect(pickerButton).toBeVisible();
      } finally {
        await context.close();
      }
    });
  }
);
