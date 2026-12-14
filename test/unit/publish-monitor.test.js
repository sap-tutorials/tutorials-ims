// test/unit/publish-monitor.test.js
//
// Issue #3447: Unit + integration tests for the real-time Content Publishing Monitor:
//   - POST /content/publish-monitor/event (bearer auth, upsert, monotonic progress, logs)
//   - AuthorService & AdminService getPublishMonitorRuns / getPublishMonitorRunDetail
//   - "All Rebuilds" default + "My Jobs" ownership/actor matching
//   - Adaptive pollIntervalMs (3000ms active vs 30000ms idle)
//   - scripts/report-publish-monitor.cjs payload & structured errors-file parsing

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import cds from '@sap/cds';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const reporter = require('../../scripts/report-publish-monitor.cjs');

const TEST_API_KEY = 'test-publish-monitor-secret-key';
process.env.CONTENT_API_KEY = TEST_API_KEY;

const project = cds.test('serve', '--project', '.', '--in-memory');

const adminAuth = { Authorization: 'Basic ' + Buffer.from('admin:admin').toString('base64') };
const authorAuth = { Authorization: 'Basic ' + Buffer.from('developer:developer').toString('base64') };
const nonAuthorAuth = { Authorization: 'Basic ' + Buffer.from('apiuser:apikey').toString('base64') };
const contentKeyAuth = { Authorization: `Bearer ${TEST_API_KEY}`, 'Content-Type': 'application/json' };

describe('Content Publishing Monitor (#3447)', () => {
  beforeAll(() => {
    process.env.CONTENT_API_KEY = TEST_API_KEY;
  });

  beforeEach(async () => {
    const { ContentPublishRuns, ContentPublishRunLogs } = cds.entities('com.sap.developers.ims');
    await DELETE.from(ContentPublishRunLogs);
    await DELETE.from(ContentPublishRuns);
  });

  it('rejects unauthenticated or wrong-key POST /content/publish-monitor/event', async () => {
    const r401 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ githubRunId: '10001', channel: 'qa' }),
    });
    expect(r401.status).toBe(401);

    const r403 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ githubRunId: '10001', channel: 'qa' }),
    });
    expect(r403.status).toBe(403);
  });

  it('tracks live phase progression, enforces monotonic progress, and protects terminal status', async () => {
    // 1. Setup (10%)
    const s1 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        githubRunNumber: 42,
        githubRunUrl: 'https://github.com/sap-tutorials/tutorials-ims/actions/runs/900100',
        workflowName: 'rebuild-content-qa.yml',
        channel: 'qa',
        mode: 'slug-targeted',
        triggerEvent: 'repository_dispatch',
        triggerSource: 'pr-#123',
        status: 'RUNNING',
        phase: 'setup',
        slugs: 'My-Cool-Tutorial',
        sourceRepo: 'sap-tutorials/cap-nodejs',
        sourceRef: 'abc1234',
        prNumber: 123,
        actor: 'alice-dev',
        logMessage: 'QA rebuild started',
      }),
    });
    expect(s1.status).toBe(200);
    const b1 = await s1.json();
    expect(b1.ok).toBe(true);
    expect(b1.progressPct).toBe(10);
    expect(b1.status).toBe('RUNNING');

    // 2. Publish batch (84%)
    const s2 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        status: 'RUNNING',
        phase: 'publish',
        progressPct: 84,
        publishedCount: 1,
        phaseLabel: 'Publishing content (1/2 batches)',
      }),
    });
    expect(s2.status).toBe(200);
    expect((await s2.json()).progressPct).toBe(84);

    // 3. Out-of-order late fetch heartbeat (25%) must NOT regress progress
    const sLate = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        status: 'RUNNING',
        phase: 'fetch',
        progressPct: 25,
      }),
    });
    expect(sLate.status).toBe(200);
    expect((await sLate.json()).progressPct).toBe(84);

    // 4. Complete (100% SUCCESS)
    const sDone = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        status: 'SUCCESS',
        phase: 'complete',
        manifestVersion: 77,
        summary: 'QA preview published and verified.',
        logMessage: 'QA rebuild completed successfully.',
      }),
    });
    expect(sDone.status).toBe(200);
    const bDone = await sDone.json();
    expect(bDone.status).toBe('SUCCESS');
    expect(bDone.progressPct).toBe(100);

    // 5. Stray RUNNING heartbeat after SUCCESS must NOT reopen the run
    const sStray = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        status: 'RUNNING',
        phase: 'verify',
        progressPct: 95,
      }),
    });
    expect((await sStray.json()).status).toBe('SUCCESS');

    // Read detail via AuthorService
    const detailRes = await fetch(
      `${project.url}/author/getPublishMonitorRunDetail(runId='900100')`,
      { headers: authorAuth }
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.slugs).toEqual(['my-cool-tutorial']);
    expect(detail.prNumber).toBe(123);
    expect(detail.prUrl).toBe('https://github.com/sap-tutorials/cap-nodejs/pull/123');
    expect(detail.readyToPreview).toBe(true);
    expect(detail.readinessMessage).toContain('safe to check QA preview');
    expect(detail.previewUrls).toEqual([
      { slug: 'my-cool-tutorial', url: 'https://developers.sap.com/tutorials-qa/my-cool-tutorial', channel: 'qa' },
    ]);
    expect(detail.logs.length).toBeGreaterThanOrEqual(2);
    expect(detail.logs[0].seq).toBe(1);
    expect(detail.manifestVersion).toBe(77);
  });

  it('preserves failure stage percentage and structured per-slug errors on FAILED runs', async () => {
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900200',
        channel: 'qa',
        mode: 'slug-targeted',
        status: 'RUNNING',
        phase: 'validate',
        progressPct: 40,
        slugs: ['broken-tutorial'],
      }),
    });

    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900200',
        status: 'FAILED',
        phase: 'validate',
        errorSummary: 'Missing frontmatter primary_tag',
        logs: [
          {
            phase: 'validate',
            level: 'ERROR',
            slug: 'broken-tutorial',
            message: 'Missing frontmatter primary_tag',
            details: 'tutorials/broken-tutorial/broken-tutorial.md:1',
          },
        ],
      }),
    });

    const res = await fetch(
      `${project.url}/author/getPublishMonitorRunDetail(runId='900200')`,
      { headers: authorAuth }
    );
    expect(res.status).toBe(200);
    const detail = await res.json();
    expect(detail.status).toBe('FAILED');
    expect(detail.progressPct).toBe(40);
    expect(detail.readyToPreview).toBe(false);
    expect(detail.errorCount).toBe(1);
    expect(detail.readinessMessage).toContain('Missing frontmatter primary_tag');
    expect(detail.logs).toHaveLength(1);
    expect(detail.logs[0].level).toBe('ERROR');
    expect(detail.logs[0].slug).toBe('broken-tutorial');
  });

  it('defaults to All Rebuilds, supports My Jobs + channel/status/search filters, and adapts pollIntervalMs', async () => {
    // Seed a QA active run by `developer` (matches authorAuth user.id) and a PROD completed run by someone else
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900301',
        channel: 'qa',
        mode: 'slug-targeted',
        status: 'RUNNING',
        phase: 'hugo_build',
        slugs: ['dev-owned-slug'],
        actor: 'developer',
        sourceRepo: 'sap-tutorials/abap-cloud',
      }),
    });
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900302',
        channel: 'prod',
        mode: 'full',
        status: 'SUCCESS',
        phase: 'complete',
        slugs: ['other-author-slug'],
        actor: 'someone-else',
        sourceRepo: 'sap-tutorials/btp-core',
      }),
    });

    // AuthorService: All Rebuilds (default) returns both runs and fast 3s polling because 1 run is active
    const allRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    expect(allRes.status).toBe(200);
    const allBody = await allRes.json();
    expect(allBody.runs).toHaveLength(2);
    expect(allBody.activeCount).toBe(1);
    expect(allBody.myActiveCount).toBe(1);
    expect(allBody.pollIntervalMs).toBe(3000);
    const mineFlags = Object.fromEntries(allBody.runs.map((r) => [r.githubRunId, r.isMine]));
    expect(mineFlags['900301']).toBe(true);
    expect(mineFlags['900302']).toBe(false);

    // AuthorService: My Jobs filter returns only the caller's run
    const mineRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='mine',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    const mineBody = await mineRes.json();
    expect(mineBody.runs).toHaveLength(1);
    expect(mineBody.runs[0].githubRunId).toBe('900301');

    // Channel + search filter
    const prodRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='prod',status='SUCCESS',search='btp-core',slug='',limit=50)`,
      { headers: authorAuth }
    );
    const prodBody = await prodRes.json();
    expect(prodBody.runs).toHaveLength(1);
    expect(prodBody.runs[0].githubRunId).toBe('900302');

    // AdminService also works for Admin role and rejects Author role
    const adminRes = await fetch(
      `${project.url}/admin/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: adminAuth }
    );
    expect(adminRes.status).toBe(200);
    expect((await adminRes.json()).runs).toHaveLength(2);

    const forbiddenAdmin = await fetch(
      `${project.url}/admin/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    expect(forbiddenAdmin.status).toBe(403);

    // Non-author rejected on AuthorService
    const forbiddenAuthor = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: nonAuthorAuth }
    );
    expect(forbiddenAuthor.status).toBe(403);

    // Mark active run complete → pollIntervalMs backs off to 30000ms
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({ githubRunId: '900301', status: 'SUCCESS', phase: 'complete' }),
    });
    const idleRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    const idleBody = await idleRes.json();
    expect(idleBody.activeCount).toBe(0);
    expect(idleBody.pollIntervalMs).toBe(30000);
  });

  it('report-publish-monitor CLI parses flags, structured errors JSON, and fails open without env', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-test-'));
    try {
      const errFile = join(dir, 'errors.json');
      writeFileSync(errFile, JSON.stringify([
        { slug: 'bad-slug', message: 'Markdown file not found', file: 'tutorials/bad-slug/bad-slug.md' },
      ]));

      const args = reporter.parseArgs([
        '--phase', 'validate',
        '--status', 'PARTIAL',
        '--progress', '100',
        '--errors-file', errFile,
      ]);
      const payload = reporter.buildPayload(args, {
        GITHUB_RUN_ID: '555666',
        GITHUB_RUN_NUMBER: '99',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'sap-tutorials/tutorials-ims',
        PM_CHANNEL: 'qa',
        PM_MODE: 'slug-targeted',
        PM_SLUGS: 'bad-slug,good-slug',
        PM_PR_NUMBER: '45',
        PM_ACTOR: 'author1',
      });

      expect(payload.githubRunId).toBe('555666');
      expect(payload.prNumber).toBe(45);
      expect(payload.logs).toHaveLength(1);
      expect(payload.logs[0].slug).toBe('bad-slug');
      expect(payload.logs[0].level).toBe('ERROR');

      // Fail-open when PUBLISH_MONITOR_URL is unset
      const skipped = await reporter.sendEvent(payload, {});
      expect(skipped.skipped).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
