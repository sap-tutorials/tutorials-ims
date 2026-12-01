import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: BTP service-key jobs', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });
  it('requests and monitors a metadata-only job without any real mutation', async () => {
    const { context, page } = await newPage(browser), targetId = '11111111-1111-4111-8111-111111111111', ID = '22222222-2222-4222-8222-222222222222';
    let requested = false;
    try {
      await page.route('**/admin/**', async route => {
        const request = route.request(), url = new URL(request.url());
        if (request.method() !== 'GET') {
          if (url.pathname === '/admin/requestServiceKeyRotation') {
            expect(request.postDataJSON()).toEqual({ targetId }); requested = true;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ID, status: 'QUEUED' }) });
          }
          return route.fulfill({ status: 403, body: 'Live mutations disabled in this test' });
        }
        if (url.pathname === '/admin/ServiceKeyRotationTargets') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ value: [{ ID: targetId, environment: 'dev', serviceName: 'fixture-aicore', keyName: 'fixture-original' }] }) });
        if (url.pathname === `/admin/ServiceKeyRotationJobs(${ID})`) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ID, status: 'CUTOVER_VERIFIED' }) });
        if (url.pathname === '/admin/ServiceKeyRotationJobs') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ value: [], '@odata.count': 0 }) });
        if (url.pathname === '/admin/') return route.fulfill({ contentType: 'application/json', headers: { 'x-csrf-token': 'fixture-token' }, body: '{}' });
        return route.fallback();
      });
      await page.goto('/admin-ui/#serviceKeyRotation&/op/ServiceKeyRotationJobs', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Start service-key rotation', exact: true }).click();
      await page.getByRole('button', { name: 'Request job', exact: true }).click();
      await page.getByText(/Cutover verified\. Original key retained/).waitFor(); expect(requested).toBe(true);
    } finally { await context.close(); }
  });
});
