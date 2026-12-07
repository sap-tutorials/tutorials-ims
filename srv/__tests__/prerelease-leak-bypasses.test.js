import cds from '@sap/cds';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { Writable } from 'node:stream';
import { markdownServeHandler, serveHandler } from '../lib/content-store.js';
import { createSkillBundleHandler } from '../lib/skill-bundle.js';
import { modelJsonHandler } from '../lib/model-json-handler.js';
import { loadProvenanceInputs } from '../lib/provenance-data.js';
import { readTutorialResource, readMissionResource, registerResources } from '../lib/mcp-resources.js';

const NS = 'com.sap.developers.ims';

cds.test('serve', '--project', '.', '--in-memory');

function mockReq(url, params = {}, headers = {}) {
  return {
    url,
    originalUrl: url,
    params,
    headers,
    get(k) { return this.headers[k.toLowerCase()]; },
  };
}

function mockRes() {
  const chunks = [];
  const res = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
  res._status = 200;
  res.statusCode = 200;
  res.headers = {};
  res.body = null;
  res.status = (code) => { res._status = code; res.statusCode = code; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; res.headers[k.toLowerCase()] = v; };
  res.getHeader = (k) => res.headers[k] ?? res.headers[k.toLowerCase()];
  res.json = (b) => { res.body = b; res.end(); return res; };
  res.send = (b) => { res.body = b; res.end(); return res; };
  res.buffer = () => Buffer.concat(chunks);
  return res;
}

describe('#3168 Phase 1: ROLE_GATED content & API bypasses', () => {
  let devSrv, searchSrv;
  let Tutorials, Steps, ContentFiles, ContentCurrent, ContentManifest, Missions, CompletionPaths, CompletionPathItems, Users, TaskRecords;

  const GATED_ID = '11111111-1111-1111-1111-111111111111';
  const LISTED_ID = '22222222-2222-2222-2222-222222222222';
  const UNLISTED_ID = '33333333-3333-3333-3333-333333333333';
  const USER_ID = '44444444-4444-4444-4444-444444444444';

  const apiOnlyUser = new cds.User({
    id: 'I123456',
    roles: { 'authenticated-user': true, 'Tutorial.API': true },
    authInfo: { token: { userId: 'I123456' } },
  });

  const preReleaseUser = new cds.User({
    id: 'I123456',
    roles: { 'authenticated-user': true, 'Tutorial.API': true, 'Tutorial.PreRelease': true },
    authInfo: { token: { userId: 'I123456' } },
  });

  beforeAll(async () => {
    await cds.connect.to('db');
    devSrv = await cds.connect.to('DeveloperService');
    searchSrv = await cds.connect.to('SearchService');
    ({
      Tutorials, Steps, ContentFiles, ContentCurrent, ContentManifest,
      Missions, CompletionPaths, CompletionPathItems, Users, TaskRecords,
    } = cds.entities(NS));
  });

  beforeEach(async () => {
    await DELETE.from(CompletionPathItems);
    await DELETE.from(CompletionPaths);
    await DELETE.from(Missions);
    await DELETE.from(Steps);
    await DELETE.from(TaskRecords);
    await DELETE.from(Tutorials);
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentCurrent);
    await DELETE.from(ContentManifest);
    await DELETE.from(Users);

    await INSERT.into(ContentManifest).entries({
      version: 1, status: 'ACTIVE', activatedAt: new Date().toISOString(),
    });

    await INSERT.into(Users).entries({
      ID: USER_ID, uuid: USER_ID, sapId: 'I123456', email: 'dev@sap.com', displayName: 'Dev',
    });

    for (const [id, slug, vis, legId] of [
      [GATED_ID, 'secret-prerelease', 'ROLE_GATED', 5001],
      [LISTED_ID, 'public-listed', 'LISTED', 5002],
      [UNLISTED_ID, 'event-unlisted', 'UNLISTED', 5003],
    ]) {
      const html = `<html><body><section class="step" data-step-number="1"><h2 class="step-title">Step 1</h2><p>Body for ${slug}</p></section></body></html>`;
      const md = `---\ntitle: Title ${slug}\ndescription: Desc ${slug}\n---\n\n### Step 1\nMarkdown body for ${slug}\n`;
      await INSERT.into(Tutorials).entries({
        ID: id, slug, title: `Title ${slug}`, description: `Desc ${slug}`,
        status: 'ACTIVE', visibility: vis, legacyId: legId,
      });
      await INSERT.into(Steps).entries({
        ID: cds.utils.uuid(), tutorial_ID: id, stepOrder: 1, title: 'Step 1', status: 'ACTIVE', legacyId: legId * 10 + 1,
      });
      await INSERT.into(ContentFiles).entries({
        slug, version: 1,
        content: gzipSync(Buffer.from(html)),
        sourceContent: gzipSync(Buffer.from(md)),
        contentHash: `h-${slug}`, sourceHash: `s-${slug}`,
        mimeType: 'text/html', sizeBytes: html.length,
      });
      await INSERT.into(ContentCurrent).entries({
        slug,
        content: gzipSync(Buffer.from(html)),
        sourceContent: gzipSync(Buffer.from(md)),
        contentHash: `h-${slug}`, sourceHash: `s-${slug}`,
        mimeType: 'text/html', sizeBytes: html.length,
        sourceCommit: 'a'.repeat(40),
      });
    }
  });

  describe('1.1: .md, /skill, .model.json, and provenance gates', () => {
    it('markdownServeHandler 404s ROLE_GATED on public mount and 200s on gated mount with no-store', async () => {
      const pubRes = mockRes();
      await markdownServeHandler(mockReq('/content/tutorials/secret-prerelease.md', { slug: 'secret-prerelease' }), pubRes);
      expect(pubRes._status).toBe(404);

      const gatedRes = mockRes();
      await markdownServeHandler(
        mockReq('/content/tutorials-prerelease/secret-prerelease.md', { slug: 'secret-prerelease' }),
        gatedRes,
        { gated: true },
      );
      expect(gatedRes._status).toBe(200);
      expect(gatedRes.headers['Cache-Control']).toBe('private, no-store');
      expect(String(gatedRes.body)).toContain('Markdown body for secret-prerelease');

      // UNLISTED remains servable on public mount
      const unlistedRes = mockRes();
      await markdownServeHandler(mockReq('/content/tutorials/event-unlisted.md', { slug: 'event-unlisted' }), unlistedRes);
      expect(unlistedRes._status).toBe(200);
    });

    it('serveHandler with Accept: text/markdown 404s ROLE_GATED on public mount and serves on gated mount', async () => {
      const pubRes = mockRes();
      await serveHandler(
        mockReq('/content/tutorials/secret-prerelease', { slug: ['secret-prerelease'] }, { accept: 'text/markdown' }),
        pubRes,
      );
      expect(pubRes._status).toBe(404);

      const gatedRes = mockRes();
      await serveHandler(
        mockReq('/content/tutorials-prerelease/secret-prerelease', { slug: ['secret-prerelease'] }, { accept: 'text/markdown' }),
        gatedRes,
        { gated: true },
      );
      expect(gatedRes._status).toBe(200);
      expect(gatedRes.headers['Cache-Control']).toBe('private, no-store');
    });

    it('skillBundleHandler 404s ROLE_GATED on public mount', async () => {
      const handler = createSkillBundleHandler({
        isFlagEnabled: () => true,
      });
      const pubRes = mockRes();
      await handler(mockReq('/content/tutorials/secret-prerelease/skill', { slug: 'secret-prerelease' }), pubRes);
      expect(pubRes._status).toBe(404);

      const listedRes = mockRes();
      await handler(mockReq('/content/tutorials/public-listed/skill', { slug: 'public-listed' }), listedRes);
      await new Promise((r) => listedRes.on('finish', r));
      expect(listedRes._status).toBe(200);
    });

    it('modelJsonHandler 404s ROLE_GATED and 200s LISTED/UNLISTED', async () => {
      const gatedRes = mockRes();
      await modelJsonHandler(mockReq('/content/tutorial-model/secret-prerelease', { slug: 'secret-prerelease' }), gatedRes);
      expect(gatedRes._status).toBe(404);

      const unlistedRes = mockRes();
      await modelJsonHandler(mockReq('/content/tutorial-model/event-unlisted', { slug: 'event-unlisted' }), unlistedRes);
      expect(unlistedRes._status).toBe(200);
    });

    it('loadProvenanceInputs returns null for ROLE_GATED on public path', async () => {
      const pubInputs = await loadProvenanceInputs('secret-prerelease');
      expect(pubInputs).toBeNull();

      const listedInputs = await loadProvenanceInputs('public-listed');
      expect(listedInputs).not.toBeNull();
    });
  });

  describe('1.2: MCP tools & resources gate ROLE_GATED', () => {
    it('SearchService.get_tutorial_step 404s ROLE_GATED for anonymous caller', async () => {
      await expect(
        searchSrv.send('get_tutorial_step', { slug: 'secret-prerelease', stepNumber: 1, format: 'markdown' })
      ).rejects.toMatchObject({ code: 404 });

      const pubStep = await searchSrv.send('get_tutorial_step', { slug: 'public-listed', stepNumber: 1, format: 'markdown' });
      expect(pubStep.slug).toBe('public-listed');
    });

    it('DeveloperService.get_tutorial_step 404s ROLE_GATED without Tutorial.PreRelease, 200s with it', async () => {
      await expect(
        devSrv.tx({ user: apiOnlyUser }, (tx) =>
          tx.send({ event: 'get_tutorial_step', data: { slug: 'secret-prerelease', stepNumber: 1, format: 'markdown' } })
        )
      ).rejects.toMatchObject({ code: 404 });

      const step = await devSrv.tx({ user: preReleaseUser }, (tx) =>
        tx.send({ event: 'get_tutorial_step', data: { slug: 'secret-prerelease', stepNumber: 1, format: 'markdown' } })
      );
      expect(step.slug).toBe('secret-prerelease');
      expect(step.content).toContain('Markdown body for secret-prerelease');
    });

    it('SearchService.get_tutorial returns null for ROLE_GATED without Tutorial.PreRelease', async () => {
      const anonRes = await searchSrv.send('get_tutorial', { slug: 'secret-prerelease' });
      expect(anonRes).toBeNull();

      const listedRes = await searchSrv.send('get_tutorial', { slug: 'public-listed' });
      expect(listedRes?.slug).toBe('public-listed');
    });

    it('SearchService.get_mission omits ROLE_GATED tutorials for anonymous callers', async () => {
      const mId = cds.utils.uuid();
      const pId = cds.utils.uuid();
      await INSERT.into(Missions).entries({ ID: mId, slug: 'test-mission', title: 'Test Mission', published: true, status: 'ACTIVE' });
      await INSERT.into(CompletionPaths).entries({ ID: pId, mission_ID: mId, slug: 'path-1', name: 'Path 1' });
      await INSERT.into(CompletionPathItems).entries([
        { ID: cds.utils.uuid(), path_ID: pId, taskType: 'TUTORIAL', tutorial_ID: LISTED_ID, itemOrder: 1 },
        { ID: cds.utils.uuid(), path_ID: pId, taskType: 'TUTORIAL', tutorial_ID: GATED_ID, itemOrder: 2 },
      ]);

      const mission = await searchSrv.send('get_mission', { slug: 'test-mission' });
      expect(mission.tutorials.map((t) => t.slug)).toEqual(['public-listed']);
    });

    it('MCP tutorial:// and mission:// resources exclude ROLE_GATED for non-PreRelease callers', async () => {
      const mId = cds.utils.uuid();
      const pId = cds.utils.uuid();
      await INSERT.into(Missions).entries({ ID: mId, slug: 'mcp-mission', title: 'MCP Mission', published: true, status: 'ACTIVE' });
      await INSERT.into(CompletionPaths).entries({ ID: pId, mission_ID: mId, slug: 'path-1', name: 'Path 1' });
      await INSERT.into(CompletionPathItems).entries([
        { ID: cds.utils.uuid(), path_ID: pId, taskType: 'TUTORIAL', tutorial_ID: LISTED_ID, itemOrder: 1 },
        { ID: cds.utils.uuid(), path_ID: pId, taskType: 'TUTORIAL', tutorial_ID: GATED_ID, itemOrder: 2 },
      ]);

      const slicer = { sliceAllSteps: vi.fn(async () => [{ stepNumber: 1, title: 'Step 1' }]) };
      const tutRes = await readTutorialResource('secret-prerelease', { db: cds.db, slicer });
      const tutMeta = JSON.parse(tutRes.contents[0].text);
      expect(tutMeta.totalSteps).toBe(0);
      expect(slicer.sliceAllSteps).not.toHaveBeenCalled();

      const misRes = await readMissionResource('mcp-mission', { db: cds.db });
      const misMeta = JSON.parse(misRes.contents[0].text);
      expect(misMeta.tutorials.map((t) => t.slug)).toEqual(['public-listed']);

      // tutorial:// list excludes ROLE_GATED
      let tutorialTemplate;
      const fakeServer = {
        registerResource: (name, tmpl) => {
          if (name === 'tutorial') tutorialTemplate = tmpl;
        },
      };
      registerResources(fakeServer, { db: cds.db, slicer });
      const listed = await tutorialTemplate._callbacks.list();
      const uris = listed.resources.map((r) => r.uri);
      expect(uris).toContain('tutorial://public-listed');
      expect(uris).not.toContain('tutorial://secret-prerelease');
    });
  });

  describe('1.3: DeveloperService OData/GraphQL Tutorials & progress actions', () => {
    it('DeveloperService.Tutorials hides ROLE_GATED from Tutorial.API user without Tutorial.PreRelease', async () => {
      const rowsApiOnly = await devSrv.tx({ user: apiOnlyUser }, (tx) =>
        tx.run(SELECT.from(devSrv.entities.Tutorials).columns('slug', 'visibility'))
      );
      const slugsApi = rowsApiOnly.map((r) => r.slug);
      expect(slugsApi).toContain('public-listed');
      expect(slugsApi).toContain('event-unlisted');
      expect(slugsApi).not.toContain('secret-prerelease');

      const rowsPreRelease = await devSrv.tx({ user: preReleaseUser }, (tx) =>
        tx.run(SELECT.from(devSrv.entities.Tutorials).columns('slug', 'visibility'))
      );
      expect(rowsPreRelease.map((r) => r.slug)).toContain('secret-prerelease');
    });

    it('completeStep, getProgress, resetTutorialProgress, and get_my_completed_steps 404 ROLE_GATED without Tutorial.PreRelease', async () => {
      await expect(
        devSrv.tx({ user: apiOnlyUser }, (tx) =>
          tx.send({ event: 'completeStep', data: { slug: 'secret-prerelease', stepNumber: 1 } })
        )
      ).rejects.toMatchObject({ code: 404 });

      await expect(
        devSrv.tx({ user: apiOnlyUser }, (tx) =>
          tx.send({ event: 'getProgress', data: { slug: 'secret-prerelease' } })
        )
      ).rejects.toMatchObject({ code: 404 });

      await expect(
        devSrv.tx({ user: apiOnlyUser }, (tx) =>
          tx.send({ event: 'resetTutorialProgress', data: { slug: 'secret-prerelease' } })
        )
      ).rejects.toMatchObject({ code: 404 });

      await expect(
        devSrv.tx({ user: apiOnlyUser }, (tx) =>
          tx.send({ event: 'get_my_completed_steps', data: { slug: 'secret-prerelease' } })
        )
      ).rejects.toMatchObject({ code: 404 });

      // PreRelease holder succeeds
      const prog = await devSrv.tx({ user: preReleaseUser }, (tx) =>
        tx.send({ event: 'completeStep', data: { slug: 'secret-prerelease', stepNumber: 1 } })
      );
      expect(prog.completedSteps).toEqual([1]);

      const readProg = await devSrv.tx({ user: preReleaseUser }, (tx) =>
        tx.send({ event: 'getProgress', data: { slug: 'secret-prerelease' } })
      );
      expect(readProg.completedSteps).toEqual([1]);

      // get_my_tutorials hides ROLE_GATED if user lacks PreRelease role, shows if user has it
      const myTutsNoRole = await devSrv.tx({ user: apiOnlyUser }, (tx) =>
        tx.send({ event: 'get_my_tutorials', data: { status: 'all', limit: 20 } })
      );
      expect(myTutsNoRole.map((t) => t.slug)).not.toContain('secret-prerelease');

      const myTutsWithRole = await devSrv.tx({ user: preReleaseUser }, (tx) =>
        tx.send({ event: 'get_my_tutorials', data: { status: 'all', limit: 20 } })
      );
      expect(myTutsWithRole.map((t) => t.slug)).toContain('secret-prerelease');
    });
  });
});
