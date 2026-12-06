import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { BASE_URL, hasBaseUrl } from './e2e.config.js';
import { launchBrowser, newPage } from './_browser.js';

// Explicitly opt into an authorized PROD broker window. This only issues and
// consumes a synthetic consent transaction; it never signs in or grants access.
describe.skipIf(!hasBaseUrl() || process.env.SAP_DEFAULT_CONSENT_BROWSER_CHECK !== 'true')('SAP-default browser consent', () => {
  let browser;
  beforeAll(async () => { browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });
  it('submits the real form with exact Origin, browser binding and no URL query in Referer', async () => {
    const base = new URL(BASE_URL).origin;
    expect(new URL(base).hostname).toBe('tutorial-system-prod-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com');
    const { context, page } = await newPage(browser, { authenticated: false });
    try {
      const verifier = randomBytes(32).toString('base64url');
      const params = new URLSearchParams({ client_id: 'tutorials-sage-prod',
        redirect_uri: 'vscode://sap-tutorials.sage-tutorial-extension/oauth/callback',
        response_type: 'code', scope: 'openid tutorials-prod!t676072.Tutorial.Author',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256', state: 'synthetic-browser-consent',
        resource: 'https://tutorial-system-prod-tutorials-srv-sage.cfapps.eu10-005.hana.ondemand.com/author' });
      let observed;
      await page.route('**/sap-oauth/consent', async route => {
        const headers = await route.request().allHeaders();
        const response = await route.fetch({ maxRedirects: 0 });
        observed = { origin: headers.origin, referer: headers.referer,
          hasBinding: (headers.cookie || '').includes('__Host-sap-oauth-binding='),
          status: response.status(), location: response.headers().location };
        // Stop before actual SAP sign-in. Do not persist the transaction.
        await route.fulfill({ status: 200, contentType: 'text/plain', body: 'Consent check complete' });
      });
      await page.goto(base + '/sap-oauth/authorize?' + params);
      await page.getByRole('button', { name: 'Continue with SAP account' }).click();
      await page.getByText('Consent check complete', { exact: true }).waitFor();
      expect(observed.origin).toBe(base);
      expect(observed.referer).toBe(base + '/');
      expect(observed.hasBinding).toBe(true);
      expect(observed.status).toBe(302);
      const login = new URL(observed.location, base);
      expect(login.origin).toBe(base);
      expect(login.pathname).toBe('/login');
      expect(login.searchParams.get('sap_idp')).toBe('sap.default');
    } finally { await context.close(); }
  });
});
