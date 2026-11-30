import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: Secrets table', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });

  it('searches metadata and retains the search after refresh', async () => {
    const { context, page } = await newPage(browser);
    try {
      await page.route('**/admin/Secrets', route => route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ value: [
          { ID: 'fixture-z', key: 'ZETA_FIXTURE', description: 'Build token', kind: 'github-pat', hasValue: false, rotationOwner: 'Alice' },
          { ID: 'fixture-a', key: 'ALPHA_FIXTURE', description: 'API token', kind: 'other', hasValue: true, rotationOwner: 'Bob' }
        ] })
      }));
      await page.goto('/admin-ui/#secrets', { waitUntil: 'domcontentloaded' });
      const table = page.locator('[id$="--secretsTable"]');
      await table.getByText('ALPHA_FIXTURE', { exact: true }).waitFor();
      const keys = () => table.locator('.sapMObjectIdentifierTitle').allTextContents();
      expect(await keys()).toEqual(['ALPHA_FIXTURE', 'ZETA_FIXTURE']);
      await page.getByRole('button', { name: 'Descending', exact: true }).click();
      expect(await keys()).toEqual(['ZETA_FIXTURE', 'ALPHA_FIXTURE']);
      const search = page.getByPlaceholder('Search key, description, or rotation owner');
      await search.fill('alice');
      await table.getByText('ALPHA_FIXTURE', { exact: true }).waitFor({ state: 'hidden' });
      expect(await table.getByText('ZETA_FIXTURE', { exact: true }).isVisible()).toBe(true);
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      expect(await search.inputValue()).toBe('alice');
      await search.fill('no-match');
      await table.getByText('No secrets match the current filters.', { exact: true }).waitFor();
      await search.fill('');
      await table.getByText('ALPHA_FIXTURE', { exact: true }).waitFor();
    } finally { await context.close(); }
  });
});
