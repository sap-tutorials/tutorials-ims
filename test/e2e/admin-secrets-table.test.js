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

  it('explains and saves a manual store-only value without issuing any real mutation', async () => {
    const { context, page } = await newPage(browser);
    const ID = '11111111-1111-4111-8111-111111111111'; let saved = false;
    try {
      await page.route('**/admin/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        if (request.method() !== 'GET') {
          if (path === `/admin/Secrets(${ID})/AdminService.setSecretValue` && request.method() === 'POST') {
            expect(request.postDataJSON()).toEqual({ value: 'fixture-only-manual-value' }); saved = true;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ written: true, lastRotatedAt: null }) });
          }
          return route.fulfill({ status: 403, body: 'Live mutations disabled in this test' });
        }
        if (path === '/admin/Secrets') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ value: [
          { ID, key: 'CONTENT_API_KEY', description: 'Fixture only', kind: 'content-api-key', hasValue: true, lastRotatedAt: '2026-11-01T00:00:00.000Z' }
        ] }) });
        if (path === '/admin/') return route.fulfill({ contentType: 'application/json', headers: { 'x-csrf-token': 'fixture-only-token' }, body: '{}' });
        if (path.includes('revealSecretValue')) return route.fulfill({ status: 403, body: 'Live reveals disabled in this test' });
        return route.fallback();
      });
      await page.goto('/admin-ui/#secrets', { waitUntil: 'domcontentloaded' });
      const table = page.locator('[id$="--secretsTable"]');
      await table.getByText('CONTENT_API_KEY', { exact: true }).waitFor();
      await table.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.getByRole('button', { name: 'Set Value', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Set Secret Value', exact: true });
      await dialog.getByText(/This updates Credential Store only/).waitFor();
      const input = dialog.getByPlaceholder('New secret value'); expect(await input.getAttribute('type')).toBe('password');
      await input.fill('fixture-only-manual-value'); await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByText('Value saved to Credential Store.', { exact: true }).waitFor(); expect(saved).toBe(true);
      expect(await page.getByText('Rotation complete.', { exact: true }).count()).toBe(0);
    } finally { await context.close(); }
  });
});
