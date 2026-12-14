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

    // 5. Stray RUNNING heartbeat after SUCCESS must NOT reopen the run or overwrite phase/logs
    const sStray = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900100',
        status: 'RUNNING',
        phase: 'verify',
        phaseLabel: 'Should be ignored',
        progressPct: 95,
        logMessage: 'Late stray log must not be appended',
      }),
    });
    const strayBody = await sStray.json();
    expect(strayBody.status).toBe('SUCCESS');
    expect(strayBody.currentPhase).toBe('complete');
    expect(strayBody.logsAppended).toBe(0);
    expect(strayBody.ignoredLateHeartbeat).toBe(true);

    // Read detail via AuthorService (including URL-encoded #123 PR search)
    const prSearchRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='all',status='all',search='${encodeURIComponent('#123')}',slug='',limit=50)`,
      { headers: authorAuth }
    );
    expect(prSearchRes.status).toBe(200);
    expect((await prSearchRes.json()).runs.map((r) => r.githubRunId)).toEqual(['900100']);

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
    expect(detail.logs.length).toBe(2);
    expect(detail.logs.some((l) => l.message.includes('Late stray log'))).toBe(false);
    expect(detail.logs[0].seq).toBe(1);
    expect(detail.manifestVersion).toBe(77);
  });

  it('deduplicates repeated error logs without doubling errorCount and preserves failure phase', async () => {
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

    // Finalizer posts the exact same error log again (e.g. re-reading errors.json)
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900200',
        status: 'FAILED',
        phase: 'failed',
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

    // Late heartbeat after FAILED must not alter failure phase or logs
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900200',
        status: 'RUNNING',
        phase: 'hugo_build',
        progressPct: 60,
        logMessage: 'Late build heartbeat',
      }),
    });

    const res = await fetch(
      `${project.url}/author/getPublishMonitorRunDetail(runId='900200')`,
      { headers: authorAuth }
    );
    expect(res.status).toBe(200);
    const detail = await res.json();
    expect(detail.status).toBe('FAILED');
    expect(detail.currentPhase).toBe('validate');
    expect(detail.progressPct).toBe(40);
    expect(detail.readyToPreview).toBe(false);
    expect(detail.errorCount).toBe(1);
    expect(detail.readinessMessage).toContain('Missing frontmatter primary_tag');
    expect(detail.logs).toHaveLength(1);
    expect(detail.logs[0].level).toBe('ERROR');
    expect(detail.logs[0].slug).toBe('broken-tutorial');
  });

  it('preserves DEV channel across secondary publish pings, builds DEV/PROD preview URLs, and rejects bad inputs/URLs', async () => {
    // Missing githubRunId → 400
    const missingId = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({ channel: 'dev', status: 'RUNNING' }),
    });
    expect(missingId.status).toBe(400);

    // Invalid timestamp → 400 (never 500)
    const badDate = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({ githubRunId: '900400', startedAt: 'not-a-date' }),
    });
    expect(badDate.status).toBe(400);

    const badLogDate = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900400',
        logs: [{ level: 'INFO', message: 'hi', timestamp: 'invalid-ts' }],
      }),
    });
    expect(badLogDate.status).toBe(400);

    // Create DEV run with unsafe javascript: URLs (must be stripped to null)
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900401',
        channel: 'dev',
        mode: 'slug-targeted',
        status: 'RUNNING',
        phase: 'setup',
        slugs: ['dev-tutorial'],
        prUrl: 'javascript:alert(1)',
        githubRunUrl: 'http://insecure.example.com/run',
      }),
    });

    // Secondary batch ping sending channel='prod' or omitting channel must NOT flip DEV → PROD
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900401',
        channel: 'prod',
        status: 'RUNNING',
        phase: 'publish',
        progressPct: 85,
      }),
    });

    const devDetail = await (await fetch(
      `${project.url}/author/getPublishMonitorRunDetail(runId='900401')`,
      { headers: authorAuth }
    )).json();
    expect(devDetail.channel).toBe('dev');
    expect(devDetail.previewUrls[0].channel).toBe('dev');
    expect(devDetail.previewUrls[0].url).toContain('/tutorials/dev-tutorial');
    expect(devDetail.prUrl).toBeNull();
    expect(devDetail.githubRunUrl).toBeNull();

    // PROD run preview URL check
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900402',
        channel: 'prod',
        mode: 'slug-targeted',
        status: 'SUCCESS',
        phase: 'complete',
        slugs: ['prod-tutorial'],
      }),
    });
    const prodDetail = await (await fetch(
      `${project.url}/author/getPublishMonitorRunDetail(runId='900402')`,
      { headers: authorAuth }
    )).json();
    expect(prodDetail.channel).toBe('prod');
    expect(prodDetail.previewUrls[0].url).toBe('https://developers.sap.com/tutorials/prod-tutorial');
    expect(prodDetail.readinessMessage).toContain('Published to Production');
  });

  it('flags stale runs (>45m old heartbeat) and avoids My Jobs substring false positives', async () => {
    const { ContentPublishRuns } = cds.entities('com.sap.developers.ims');
    const oldIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900501',
        channel: 'qa',
        status: 'RUNNING',
        phase: 'fetch',
        slugs: ['stale-slug'],
        // Contains "dev" substring, but NOT exact token "developer" — must NOT match My Jobs!
        triggerSource: 'custom-developer-ish-dispatch',
        actor: 'other-user',
      }),
    });
    await UPDATE(ContentPublishRuns).set({ lastHeartbeatAt: oldIso, startedAt: oldIso }).where({ githubRunId: '900501' });

    // Structured CAP triggerSource containing exact token "developer" MUST match My Jobs
    await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '900502',
        channel: 'prod',
        status: 'SUCCESS',
        phase: 'complete',
        slugs: ['rebuilt-slug'],
        triggerSource: 'author-ui:rebuild-button:developer',
        actor: 'ci-bot',
      }),
    });

    // Filtering by channel='qa' must still report global 24h KPIs (succeeded24h = 1 from prod run)
    const qaRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='qa',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    const qaBody = await qaRes.json();
    expect(qaBody.runs).toHaveLength(1);
    expect(qaBody.runs[0].isStale).toBe(true);
    expect(qaBody.runs[0].isMine).toBe(false);
    expect(qaBody.runs[0].readinessMessage).toContain('45 minutes');
    expect(qaBody.activeCount).toBe(0);
    expect(qaBody.succeeded24h).toBe(1);
    expect(qaBody.pollIntervalMs).toBe(30000);

    const mineRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='mine',channel='all',status='all',search='',slug='',limit=50)`,
      { headers: authorAuth }
    );
    const mineBody = await mineRes.json();
    expect(mineBody.runs.map((r) => r.githubRunId)).toEqual(['900502']);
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

  it('report-publish-monitor CLI handles run attempts, scopes errors.json to run slugs, and fails open without env', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-test-'));
    try {
      const errFile = join(dir, 'errors.json');
      writeFileSync(errFile, JSON.stringify([
        { slug: 'bad-slug', message: 'Markdown file not found', file: 'tutorials/bad-slug/bad-slug.md' },
        { slug: 'unrelated-stale-slug', message: 'Old error from another tutorial' },
      ]));

      const args = reporter.parseArgs([
        '--phase', 'validate',
        '--status', 'PARTIAL',
        '--progress', '100',
        '--errors-file', errFile,
      ]);
      const payload = reporter.buildPayload(args, {
        GITHUB_RUN_ID: '555666',
        GITHUB_RUN_ATTEMPT: '1',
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
      // Unrelated slug error was filtered out
      expect(payload.logs).toHaveLength(1);
      expect(payload.logs[0].slug).toBe('bad-slug');
      expect(payload.logs[0].level).toBe('ERROR');

      // Re-run attempt 2 produces a distinct githubRunId while keeping the Actions run URL
      const retryPayload = reporter.buildPayload(
        reporter.parseArgs(['--phase', 'setup', '--status', 'RUNNING', '--progress', '10']),
        {
          GITHUB_RUN_ID: '555666',
          GITHUB_RUN_ATTEMPT: '2',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_REPOSITORY: 'sap-tutorials/tutorials-ims',
          PM_CHANNEL: 'qa',
        }
      );
      expect(retryPayload.githubRunId).toBe('555666-attempt-2');
      expect(retryPayload.githubRunUrl).toBe('https://github.com/sap-tutorials/tutorials-ims/actions/runs/555666');

      // Posting attempt 2 after attempt 1 failed creates a fresh RUNNING row
      await fetch(`${project.url}/content/publish-monitor/event`, {
        method: 'POST',
        headers: contentKeyAuth,
        body: JSON.stringify({ githubRunId: '555666', channel: 'qa', status: 'FAILED', phase: 'validate', progressPct: 40 }),
      });
      const retryRes = await fetch(`${project.url}/content/publish-monitor/event`, {
        method: 'POST',
        headers: contentKeyAuth,
        body: JSON.stringify(retryPayload),
      });
      const retryBody = await retryRes.json();
      expect(retryBody.status).toBe('RUNNING');
      expect(retryBody.progressPct).toBe(10);

      // Fail-open when PUBLISH_MONITOR_URL is unset
      const skipped = await reporter.sendEvent(payload, {});
      expect(skipped.skipped).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('infers QA channel from env.CHANNEL / workflow name and corrects an initially defaulted prod row when explicit qa arrives', async () => {
    // 1. Reporter falls back to top-level workflow env.CHANNEL when PM_CHANNEL is unset
    const fromWorkflowEnv = reporter.buildPayload(
      reporter.parseArgs(['--phase', 'setup', '--status', 'RUNNING', '--progress', '10']),
      {
        GITHUB_RUN_ID: '777888',
        CHANNEL: 'qa',
      }
    );
    expect(fromWorkflowEnv.channel).toBe('qa');

    // 2. Reporter infers qa from rebuild-content-qa.yml / "Rebuild Content (QA)" when channel envs are absent
    const fromWorkflowName = reporter.buildPayload(
      reporter.parseArgs(['--phase', 'setup', '--status', 'RUNNING', '--progress', '10']),
      {
        GITHUB_RUN_ID: '777889',
        GITHUB_WORKFLOW: 'Rebuild Content (QA)',
      }
    );
    expect(fromWorkflowName.channel).toBe('qa');

    // 3. Server: initial setup ping without channel defaults to prod, then explicit qa corrects it and updates previewUrls
    const r1 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '777900',
        status: 'RUNNING',
        phase: 'setup',
        progressPct: 10,
      }),
    });
    expect(r1.status).toBe(200);
    expect((await r1.json()).channel).toBe('prod');

    const r2 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '777900',
        channel: 'qa',
        status: 'RUNNING',
        phase: 'fetch',
        progressPct: 25,
        slugs: 'teched2025-sapbpa-basic-trial',
      }),
    });
    expect(r2.status).toBe(200);
    expect((await r2.json()).channel).toBe('qa');

    // 4. Secondary reporter omitting channel (or sending prod) must NOT flip an established qa run back to prod
    const r3 = await fetch(`${project.url}/content/publish-monitor/event`, {
      method: 'POST',
      headers: contentKeyAuth,
      body: JSON.stringify({
        githubRunId: '777900',
        status: 'RUNNING',
        phase: 'publish',
        progressPct: 80,
      }),
    });
    expect(r3.status).toBe(200);
    expect((await r3.json()).channel).toBe('qa');

    const listRes = await fetch(
      `${project.url}/author/getPublishMonitorRuns(scope='all',channel='qa',status='all',search='',slug='teched2025-sapbpa-basic-trial',limit=10)`,
      { headers: authorAuth }
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.runs).toHaveLength(1);
    expect(listBody.runs[0].channel).toBe('qa');
    expect(listBody.runs[0].previewUrls[0].url).toContain('/tutorials-qa/teched2025-sapbpa-basic-trial');
  });
});
