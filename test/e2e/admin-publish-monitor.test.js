// test/e2e/admin-publish-monitor.test.js
//
// Issue #3447: Post-deploy Playwright smoke spec for /admin-ui/#publishMonitor.
// Self-skips unless SMOKE_BASE_URL + credentials are configured.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hasBaseUrl, hasCredentials } from './e2e.config.js';
import { launchBrowser, newPage, requireCredentials } from './_browser.js';

describe.skipIf(!hasBaseUrl() || !hasCredentials())('e2e: Content Publish Monitor (#3447)', () => {
  let browser;
  beforeAll(async () => { requireCredentials(); browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });

  it('renders live progress, switches All/My Jobs, and opens run logs & error drawer', async () => {
    const { context, page } = await newPage(browser);
    try {
      const fixtureRuns = {
        runs: [
          {
            ID: 'run-qa-1',
            githubRunId: '888001',
            githubRunNumber: 101,
            githubRunUrl: 'https://github.com/sap-tutorials/tutorials-ims/actions/runs/888001',
            channel: 'qa',
            mode: 'slug-targeted',
            triggerSource: 'pr-#55',
            status: 'RUNNING',
            progressPct: 60,
            currentPhase: 'hugo_build',
            phaseLabel: 'Building QA Hugo site',
            slugs: ['cap-quickstart'],
            slugCount: 1,
            publishedCount: 0,
            errorCount: 0,
            sourceRepo: 'sap-tutorials/cap-nodejs',
            prNumber: 55,
            prUrl: 'https://github.com/sap-tutorials/cap-nodejs/pull/55',
            actor: 'author-test',
            previewUrls: [{ slug: 'cap-quickstart', url: 'https://developers.sap.com/tutorials-qa/cap-quickstart', channel: 'qa' }],
            startedAt: new Date().toISOString(),
            durationMs: 32000,
            isMine: true,
            isStale: false,
            readyToPreview: false,
            readinessMessage: 'In progress (60% — Building QA Hugo site). Wait for completion before checking QA preview.',
          },
          {
            ID: 'run-prod-2',
            githubRunId: '888002',
            githubRunNumber: 102,
            githubRunUrl: 'https://github.com/sap-tutorials/tutorials-ims/actions/runs/888002',
            channel: 'prod',
            mode: 'slug-targeted',
            triggerSource: 'repo-push',
            status: 'FAILED',
            progressPct: 40,
            currentPhase: 'validate',
            phaseLabel: 'Validating tutorials',
            slugs: ['broken-demo'],
            slugCount: 1,
            publishedCount: 0,
            errorCount: 1,
            sourceRepo: 'sap-tutorials/abap-cloud',
            actor: 'other-author',
            previewUrls: [{ slug: 'broken-demo', url: 'https://developers.sap.com/tutorials/broken-demo', channel: 'prod' }],
            errorSummary: 'Invalid primary_tag in frontmatter',
            startedAt: new Date().toISOString(),
            durationMs: 45000,
            isMine: false,
            isStale: false,
            readyToPreview: false,
            readinessMessage: 'Failed during Validating tutorials: Invalid primary_tag in frontmatter',
          },
        ],
        totalMatched: 2,
        activeCount: 1,
        myActiveCount: 1,
        succeeded24h: 4,
        failed24h: 1,
        pollIntervalMs: 3000,
        serverTime: new Date().toISOString(),
      };

      await page.route('**/getPublishMonitorRuns(*)', (route) => {
        const url = route.request().url();
        const isMineOnly = url.includes("scope='mine'");
        const payload = isMineOnly
          ? { ...fixtureRuns, runs: fixtureRuns.runs.filter((r) => r.isMine), totalMatched: 1 }
          : fixtureRuns;
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
      });

      await page.route('**/getPublishMonitorRunDetail(*)', (route) => {
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            ...fixtureRuns.runs[1],
            logs: [
              {
                ID: 'log-1',
                seq: 1,
                timestamp: new Date().toISOString(),
                phase: 'validate',
                level: 'ERROR',
                slug: 'broken-demo',
                message: 'Invalid primary_tag in frontmatter',
                details: 'tutorials/broken-demo/broken-demo.md',
              },
            ],
          }),
        });
      });

      await page.goto('/admin-ui/#publishMonitor', { waitUntil: 'domcontentloaded' });
      const table = page.locator('[id$="--publishRunsTable"]');
      await table.getByText('cap-quickstart').waitFor();
      await table.getByText('broken-demo').waitFor();
      await table.getByText('60%').waitFor();

      // Open failed run detail drawer
      await table.getByText('broken-demo').click();
      await page.getByText('Invalid primary_tag in frontmatter').first().waitFor();

      // Switch to My Jobs
      await page.getByText('My Jobs', { exact: true }).click();
      await table.getByText('broken-demo').waitFor({ state: 'hidden' });
      expect(await table.getByText('cap-quickstart').isVisible()).toBe(true);
    } finally {
      await context.close();
    }
  });
});
