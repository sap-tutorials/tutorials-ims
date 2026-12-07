import cds from '@sap/cds';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { serveHandler, preReleaseNavHandler, navHandler } from '../lib/content-store.js';

const NS = 'com.sap.developers.ims';
const API_KEY = 'test-prerelease-publish-key-3168';

const project = cds.test('serve', '--project', '.', '--in-memory');

function makePayload(files) {
  const result = {};
  for (const [slug, html] of Object.entries(files)) {
    result[slug] = gzipSync(Buffer.from(html, 'utf-8')).toString('base64');
  }
  return result;
}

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
  const r = {
    _status: 200,
    headers: {},
    body: null,
    status(c) { r._status = c; return r; },
    setHeader(k, v) { r.headers[k] = v; r.headers[k.toLowerCase()] = v; },
    getHeader(k) { return r.headers[k] ?? r.headers[k.toLowerCase()]; },
    json(b) { r.body = b; return r; },
    send(b) { r.body = b; return r; },
    end(b) { if (b != null) r.body = b; return r; },
  };
  return r;
}

describe('#3168 Phase 3: Single-pass ROLE_GATED tutorial publish & serve lifecycle', () => {
  let ContentFiles, ContentCurrent, ContentManifest, Tutorials, Steps;

  beforeAll(() => {
    process.env.CONTENT_API_KEY = API_KEY;
    ({ ContentFiles, ContentCurrent, ContentManifest, Tutorials, Steps } = cds.entities(NS));
  });

  beforeEach(async () => {
    await DELETE.from(Steps);
    await DELETE.from(Tutorials);
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentCurrent);
    await DELETE.from(ContentManifest);
    const { JobLocks } = cds.entities(NS);
    await DELETE.from(JobLocks);
  });

  it('publishes ROLE_GATED tutorial HTML alongside LISTED in one session without overwriting visibility or leaking to public nav/serve', async () => {
    const listedSlug = 'phase3-listed-tut';
    const gatedSlug = 'phase3-gated-tut';
    const listedHtml = '<html><body><main><h1>Listed Tutorial</h1></main></body></html>';
    const gatedHtml = '<html><body><main><h1>Pre-release Tutorial</h1></main></body></html>';

    // Pre-seed Tutorials rows as Admin UI would have configured visibility='ROLE_GATED'
    await INSERT.into(Tutorials).entries([
      { ID: cds.utils.uuid(), slug: listedSlug, title: 'Listed Tutorial', status: 'ACTIVE', visibility: 'LISTED', legacyId: 91001 },
      { ID: cds.utils.uuid(), slug: gatedSlug, title: 'Pre-release Tutorial', status: 'ACTIVE', visibility: 'ROLE_GATED', legacyId: 91002 },
    ]);

    // 1. Begin chunked publish session (single-pass prod publish carrying both LISTED and ROLE_GATED HTML)
    const beginRes = await project.axios.post('/content/publish/begin', {
      trigger: 'ci@phase3-test',
      hugoVersion: '0.147.8',
      expectedSlugCount: 2,
    }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    expect(beginRes.status).toBe(201);
    const { sessionId } = beginRes.data;

    // 2. Append both tutorials with metadata (simulating publish-content.ts)
    const appendRes = await project.axios.post('/content/publish/append', {
      sessionId,
      files: makePayload({
        [listedSlug]: listedHtml,
        [gatedSlug]: gatedHtml,
      }),
      metadata: {
        [listedSlug]: { title: 'Listed Tutorial Updated', description: 'Public desc', time: 15, level: 'Beginner', primaryTag: 'cap', steps: ['Step 1'] },
        [gatedSlug]: { title: 'Pre-release Tutorial Updated', description: 'Gated desc', time: 20, level: 'Intermediate', primaryTag: 'cap', steps: ['Step 1', 'Step 2'] },
      },
    }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    expect(appendRes.status).toBe(202);
    expect(appendRes.data.slugsAccepted).toBe(2);

    // 3. Commit session
    const commitRes = await project.axios.post('/content/publish/commit', {
      sessionId,
    }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    expect(commitRes.status).toBe(200);

    // 4. Verify metadata upsert preserved visibility='ROLE_GATED' while updating title/stepCount
    const gatedTutRow = await SELECT.one.from(Tutorials).where({ slug: gatedSlug });
    expect(gatedTutRow.visibility).toBe('ROLE_GATED');
    expect(gatedTutRow.title).toBe('Pre-release Tutorial Updated');
    expect(gatedTutRow.stepCount).toBe(2);

    // 5. Verify public /content/tutorials/:slug 404s for ROLE_GATED and 200s for LISTED
    const pubListed = await project.axios.get(`/content/tutorials/${listedSlug}`);
    expect(pubListed.status).toBe(200);
    expect(pubListed.data).toBe(listedHtml);

    await expect(
      project.axios.get(`/content/tutorials/${gatedSlug}`)
    ).rejects.toMatchObject({ response: { status: 404 } });

    // 6. Verify gated serveHandler ({ gated: true }) serves the published ROLE_GATED HTML with private, no-store
    const gatedServeRes = mockRes();
    await serveHandler(
      mockReq(`/content/tutorials-prerelease/${gatedSlug}`, { slug: [gatedSlug] }),
      gatedServeRes,
      { gated: true },
    );
    expect(gatedServeRes._status).toBe(200);
    expect(Buffer.from(gatedServeRes.body).toString('utf-8')).toBe(gatedHtml);
    expect(gatedServeRes.headers['Cache-Control']).toBe('private, no-store');

    // 7. Verify gated nav feed lists ONLY the ROLE_GATED tutorial with updated metadata
    const gatedNavRes = mockRes();
    await preReleaseNavHandler(mockReq('/content/tutorials-prerelease/_nav'), gatedNavRes, { gated: true });
    expect(gatedNavRes._status).toBe(200);
    expect(gatedNavRes.body.tutorials.map(t => t.slug)).toEqual([gatedSlug]);
    expect(gatedNavRes.body.tutorials[0].title).toBe('Pre-release Tutorial Updated');
    expect(gatedNavRes.body.tutorials[0].stepCount).toBe(2);

    // 8. Verify public nav feed lists ONLY the LISTED tutorial
    const pubNavRes = mockRes();
    await navHandler(mockReq('/content/nav'), pubNavRes);
    expect(pubNavRes._status).toBe(200);
    expect(pubNavRes.body.tutorials.map(t => t.slug)).toEqual([listedSlug]);
  });
});
