import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
// A separate CAP process avoids the main test harness's co-mounted AuthorService.
const probe = String.raw`
  const cds = require('@sap/cds');
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const fs = require('node:fs');
  const os = require('node:os');
  process.env.PROVIDER_PRINCIPAL_MODE = process.argv[1];
  process.env.CDS_LOG_LEVEL = 'error';
  (async () => {
    await cds.plugins;
    cds.env.requires.db = { kind: 'sqlite', credentials: { url: ':memory:' } };
    cds.env.requires.auth = { kind: 'mocked', users: {
      author: { roles: ['authenticated-user', 'Tutorial.Author'] },
      viewer: { roles: ['authenticated-user'] },
    } };
    const model = await cds.load(['srv-sage', 'db', 'db/sqlite']);
    // Reproduce the packaged model pointing outside its handler directory.
    model.definitions.AuthorSageService['@source'] = 'missing-srv-sage/author-sage-service.cds';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-handler-loading-'));
    const modelFile = path.join(tempDir, 'model.csn');
    fs.writeFileSync(modelFile, JSON.stringify(model));
    // Deploy the complete fixture before startup plugins register SQL triggers.
    await cds.deploy(model).to('sqlite::memory:', { silent: true });
    const start = (await import(pathToFileURL(path.join(process.cwd(), 'srv-sage/server.js')))).default;
    const server = await start({ from: modelFile, port: 0, silent: true });
    try {
      const { Users, Tutorials, TutorialMeta, Tags, ContentPublishRuns, ContentPublishRunLogs } = cds.entities('com.sap.developers.ims');
      const alice = '10000000-0000-4000-8000-000000000001';
      const bob = '10000000-0000-4000-8000-000000000002';
      const own = '20000000-0000-4000-8000-000000000001';
      const other = '20000000-0000-4000-8000-000000000002';
      await cds.db.run(cds.ql.INSERT.into(Users).entries([
        { ID: alice, uuid: alice, sapId: 'author', email: 'alice@example.invalid' },
        { ID: bob, uuid: bob, sapId: 'other', email: 'bob@example.invalid' },
      ]));
      await cds.db.run(cds.ql.INSERT.into(Tutorials).entries([
        { ID: own, slug: 'sage-owned', title: 'Owned', status: 'ACTIVE', author_ID: alice },
        { ID: other, slug: 'sage-other', title: 'Other', status: 'ACTIVE', author_ID: bob },
      ]));
      await cds.db.run(cds.ql.INSERT.into(TutorialMeta).entries([
        { ID: '30000000-0000-4000-8000-000000000001', tutorial_ID: own, monitoredStatus: 'ACTIVE' },
        { ID: '30000000-0000-4000-8000-000000000002', tutorial_ID: other, monitoredStatus: 'ACTIVE' },
      ]));
      await cds.db.run(cds.ql.INSERT.into(Tags).entries({ ID: '40000000-0000-4000-8000-000000000001', name: 'sage-tag' }));
      const pmRunId = '50000000-0000-4000-8000-000000000001';
      await cds.db.run(cds.ql.INSERT.into(ContentPublishRuns).entries({
        ID: pmRunId,
        githubRunId: 'sage-pm-run-1',
        channel: 'qa',
        mode: 'slug-targeted',
        status: 'RUNNING',
        progressPct: 60,
        currentPhase: 'hugo_build',
        phaseLabel: 'Building QA Hugo site',
        slugs: JSON.stringify(['sage-owned']),
        slugCount: 1,
        previewUrls: JSON.stringify([{ slug: 'sage-owned', url: 'https://developers.sap.com/tutorials-qa/sage-owned', channel: 'qa' }]),
        startedAt: new Date().toISOString(),
        lastHeartbeatAt: new Date().toISOString(),
      }));
      await cds.db.run(cds.ql.INSERT.into(ContentPublishRunLogs).entries({
        ID: '60000000-0000-4000-8000-000000000001',
        run_ID: pmRunId,
        seq: 1,
        timestamp: new Date().toISOString(),
        phase: 'hugo_build',
        level: 'INFO',
        slug: 'sage-owned',
        message: 'Hugo build running',
      }));
      const base = 'http://127.0.0.1:' + server.address().port;
      async function request(endpoint, user, data) {
        const response = await fetch(base + endpoint, {
          method: data ? 'POST' : 'GET',
          headers: { ...(user ? { authorization: 'Basic ' + Buffer.from(user + ':').toString('base64') } : {}),
            ...(data ? { 'content-type': 'application/json' } : {}) },
          body: data ? JSON.stringify(data) : undefined,
        });
        let body; try { body = await response.json(); } catch {}
        return { status: response.status, body };
      }
      const operations = [
        ['/author/Tags?$select=ID'], ['/author/MyOwnedTutorials?$select=ID'],
        ['/author/isSlugAvailable', { slug: 'new-slug' }],
        ['/author/reviewTutorial', { tutorialId: other }],
        ['/author/snoozeTutorial', { tutorialId: other, days: 1 }],
        ["/author/getNamingBundle(etag='')"],
        ['/author/lookupNaming', { query: 'CAP', limit: 5 }],
        ['/author/auditMarkdownNaming', { markdown: 'Use SAP CAP here.' }],
        ['/author/hydrateRulesVr', { slug: 'sage-owned', rulesVrContent: '' }],
        ['/author/saveRulesVrAnswers', { slug: 'sage-owned', rulesVrContent: '[VALIDATE_1]\n###Rule\nsingle-choice\n###Question\nQ?\n###Match\n[x] A\n[ ] B\n[VALIDATE_1]\n' }],
        ["/author/getPublishMonitorRuns(scope='all',channel='all',status='all',search='',slug='',limit=10)"],
        ["/author/getPublishMonitorRunDetail(runId='sage-pm-run-1')"],
      ];
      const denied = [];
      for (const [endpoint,data] of operations) denied.push((await request(endpoint, 'viewer', data)).status);
      const tags = await request('/author/Tags?$select=ID', 'author');
      const owned = await request('/author/MyOwnedTutorials?$select=ID', 'author');
      const reviewOther = await request('/author/reviewTutorial', 'author', { tutorialId: other });
      const slug = await request('/author/isSlugAvailable', 'author', { slug: 'sage-owned' });
      const namingBundle = await request("/author/getNamingBundle(etag='')", 'author');
      const saveVr = await request('/author/saveRulesVrAnswers', 'author', {
        slug: 'sage-owned',
        rulesVrContent: '[VALIDATE_1]\n###Rule\nsingle-choice\n###Question\nPick A?\n###Match\n[x] A\n[ ] B\n[VALIDATE_1]\n',
      });
      const hydrateVr = await request('/author/hydrateRulesVr', 'author', {
        slug: 'sage-owned',
        rulesVrContent: saveVr.body?.sanitizedContent || '',
      });
      const saveVrOther = await request('/author/saveRulesVrAnswers', 'author', {
        slug: 'sage-other',
        rulesVrContent: '[VALIDATE_1]\n###Rule\nsingle-choice\n###Question\nPick A?\n###Match\n[x] A\n[ ] B\n[VALIDATE_1]\n',
      });
      const hydrateVrOther = await request('/author/hydrateRulesVr', 'author', {
        slug: 'sage-other',
        rulesVrContent: '',
      });
      const saveVrUnknown = await request('/author/saveRulesVrAnswers', 'author', {
        slug: 'sage-nonexistent',
        rulesVrContent: '',
      });
      const hydrateVrUnknown = await request('/author/hydrateRulesVr', 'author', {
        slug: 'sage-nonexistent',
        rulesVrContent: '',
      });
      const anonymous = await request('/author/Tags?$select=ID');
      const pmRuns = await request("/author/getPublishMonitorRuns(scope='mine',channel='qa',status='ACTIVE',search='',slug='',limit=10)", 'author');
      const pmDetail = await request("/author/getPublishMonitorRunDetail(runId='sage-pm-run-1')", 'author');
      const pmMissing = await request("/author/getPublishMonitorRunDetail(runId='does-not-exist')", 'author');
      const unrelated = await request('/admin/Users', 'author');
      process.stdout.write('SAGE_BOOT_RESULT=' + JSON.stringify({ denied,
        tagsStatus: tags.status, ownedStatus: owned.status, ownedIds: (owned.body?.value || []).map(row => row.ID), own,
        reviewOtherStatus: reviewOther.status, slugStatus: slug.status, slugAvailable: slug.body?.value,
        namingBundleStatus: namingBundle.status, namingBundleEtag: namingBundle.body?.etag,
        saveVrStatus: saveVr.status, saveVrSanitized: saveVr.body?.sanitizedContent,
        hydrateVrStatus: hydrateVr.status, hydrateVrContent: hydrateVr.body?.hydratedContent,
        saveVrOtherStatus: saveVrOther.status, hydrateVrOtherStatus: hydrateVrOther.status,
        saveVrUnknownStatus: saveVrUnknown.status, hydrateVrUnknownStatus: hydrateVrUnknown.status,
        pmRunsStatus: pmRuns.status, pmRunsCount: (pmRuns.body?.runs || []).length, pmRunIsMine: pmRuns.body?.runs?.[0]?.isMine,
        pmDetailStatus: pmDetail.status, pmDetailLogsCount: (pmDetail.body?.logs || []).length,
        pmMissingStatus: pmMissing.status,
        anonymousStatus: anonymous.status, unrelatedStatus: unrelated.status
      }) + '\n');
    } finally {
      await new Promise(resolve => server.close(resolve));
      await cds.disconnect();
      fs.unlinkSync(modelFile);
      fs.rmdirSync(tempDir);
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;

describe.each(['legacy', 'capture', 'strict'])('isolated SAGE explicit handler loading (%s)', mode => {
  let result;
  beforeAll(() => {
    const output = execFileSync(process.execPath, ['-e', probe, mode], {
      cwd: root, env: { ...process.env, NODE_ENV: 'test', CDS_ENV: 'development' },
      encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    result = JSON.parse(output.split('SAGE_BOOT_RESULT=')[1]?.trim());
  }, 60_000);

  it('denies non-author access on both reads and all actions/functions', () => {
    expect(result.denied).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403]);
    expect(result.anonymousStatus).toBe(401);
  });

  it('loads author reads with caller ownership filtering despite the missing sibling path', () => {
    expect(result.tagsStatus).toBe(200);
    expect(result.ownedStatus).toBe(200);
    expect(result.ownedIds).toEqual([result.own]);
    expect(result.pmRunsStatus).toBe(200);
    expect(result.pmRunsCount).toBe(1);
    expect(result.pmRunIsMine).toBe(true);
    expect(result.pmDetailStatus).toBe(200);
    expect(result.pmDetailLogsCount).toBe(1);
    expect(result.pmMissingStatus).toBe(404);
  });

  it('loads actions and rejects changes to another author’s tutorial', () => {
    expect(result.reviewOtherStatus).toBe(403);
    expect(result.slugStatus).toBe(200);
    expect(result.slugAvailable).toBe(false);
    expect(result.namingBundleStatus).toBe(200);
    expect(result.namingBundleEtag).toMatch(/^W\/"naming-/);
    expect(result.saveVrStatus).toBe(200);
    expect(result.saveVrSanitized).toContain('@stored-in-ims');
    expect(result.hydrateVrStatus).toBe(200);
    expect(result.hydrateVrContent).toContain('[x] A');
    expect(result.saveVrOtherStatus).toBe(403);
    expect(result.hydrateVrOtherStatus).toBe(403);
    expect(result.saveVrUnknownStatus).toBe(404);
    expect(result.hydrateVrUnknownStatus).toBe(404);
    expect(result.unrelatedStatus).toBe(404);
  });
});
