import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import cds from '@sap/cds';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createContentHandlers } from '../../srv/lib/content-store.js';
import { createSessionHelpers } from '../../srv/lib/content-publish-session.js';
import * as catalogRenderer from '@tutorials/content/catalog-renderer.js';
import {
  refreshContentDeltaFlags, bustContentDeltaFlagsCache, DELTA_WRITE_KEY,
} from '../../srv/lib/content-delta-flags.js';
import {
  acquireServeSlot,
  _inFlightForTest,
  _resetForTest as _resetLoadShed,
} from '../../srv/lib/load-shed.js';
import {
  _primeForTest as _primeLoadShedCfg,
  _resetForTest as _resetLoadShedCfg,
} from '../../srv/lib/runtime-config/load-shed-settings.js';
import { __setFlagForTest, __resetFlagsForTest } from '../../srv/lib/feature-flags/db-flags.js';

const project = cds.test('serve', '--project', '.', '--in-memory');

function makePayload(files) {
  const result = {};
  for (const [slug, html] of Object.entries(files)) {
    const compressed = gzipSync(Buffer.from(html, 'utf-8'));
    result[slug] = compressed.toString('base64');
  }
  return result;
}

function hashOf(html) {
  return createHash('sha256').update(Buffer.from(html, 'utf-8')).digest('hex');
}

describe('content-store', () => {
  let ContentFiles, ContentManifest, Tutorials;
  const API_KEY = 'test-content-key-12345';

  beforeAll(() => {
    process.env.CONTENT_API_KEY = API_KEY;
    ({ ContentFiles, ContentManifest, Tutorials } = cds.entities('com.sap.developers.ims'));
  });

  beforeEach(async () => {
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentManifest);
    await DELETE.from(Tutorials);
    const { JobLocks } = cds.entities('com.sap.developers.ims');
    await DELETE.from(JobLocks);
  });

  describe('POST /content/publish', () => {
    it('creates manifest and files for a valid payload', async () => {
      const html = '<h1>Hello Tutorial</h1>';
      const res = await project.axios.post('/content/publish', {
        trigger: 'test@abc123',
        hugoVersion: '0.147.0',
        files: makePayload({ 'my-tutorial': html })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      expect(res.status).toBe(201);
      expect(res.data.version).toBe(1);
      expect(res.data.filesWritten).toBe(1);
      expect(res.data.totalSizeBytes).toBe(Buffer.byteLength(html));

      const [manifest] = await SELECT.from(ContentManifest).where({ version: 1 });
      expect(manifest.status).toBe('ACTIVE');
      expect(manifest.fileCount).toBe(1);

      const [file] = await SELECT.from(ContentFiles).where({ slug: 'my-tutorial', version: 1 });
      expect(file.contentHash).toBe(hashOf(html));
      expect(file.sizeBytes).toBe(Buffer.byteLength(html));
    });

    it('publishes multiple files in one batch', async () => {
      const files = {
        'tutorial-a': '<p>A</p>',
        'tutorial-b': '<p>B</p>',
        'tutorial-c': '<p>C</p>'
      };
      const res = await project.axios.post('/content/publish', {
        trigger: 'batch-test',
        files: makePayload(files)
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      expect(res.status).toBe(201);
      expect(res.data.filesWritten).toBe(3);

      const rows = await SELECT.from(ContentFiles).where({ version: 1 });
      expect(rows.length).toBe(3);
    });

    it('supersedes previous active version on new publish', async () => {
      await project.axios.post('/content/publish', {
        trigger: 'v1',
        files: makePayload({ 'tut': '<p>v1</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      await project.axios.post('/content/publish', {
        trigger: 'v2',
        files: makePayload({ 'tut': '<p>v2</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const manifests = await SELECT.from(ContentManifest).orderBy('version asc');
      expect(manifests[0].status).toBe('SUPERSEDED');
      expect(manifests[1].status).toBe('ACTIVE');
    });

    it('rejects empty files object', async () => {
      const res = await project.axios.post('/content/publish', {
        trigger: 'empty',
        files: {}
      }, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        validateStatus: () => true
      });

      expect(res.status).toBe(400);
    });

    it('rejects missing authorization', async () => {
      const res = await project.axios.post('/content/publish', {
        files: makePayload({ 'x': '<p>x</p>' })
      }, { validateStatus: () => true });

      expect(res.status).toBe(401);
    });

    it('rejects wrong token', async () => {
      const res = await project.axios.post('/content/publish', {
        files: makePayload({ 'x': '<p>x</p>' })
      }, {
        headers: { Authorization: 'Bearer wrong-token' },
        validateStatus: () => true
      });

      expect(res.status).toBe(403);
    });

    it('persists sourceCommit onto ContentCurrent when supplied', async () => {
      const { ContentCurrent, ContentFiles, ContentManifest, ImsConfig, JobLocks } = cds.entities('com.sap.developers.ims');
      const NS = 'com.sap.developers.ims';
      const slug = 'commit-tutorial';
      const sha = 'a'.repeat(40);
      const helpers = createSessionHelpers({ namespace: NS });
      // Clean up any pre-existing state for this slug.
      await DELETE.from(ContentCurrent).where({ slug });
      // Enable the delta write flag and warm the cache so the synchronous
      // isDeltaWrite() getter sees the new value before commitSession runs.
      await DELETE.from(ImsConfig).where({ key: DELTA_WRITE_KEY });
      await INSERT.into(ImsConfig).entries({ key: DELTA_WRITE_KEY, value: 'true' });
      await refreshContentDeltaFlags();
      try {
        const { sessionId } = await helpers.beginPublishSession({
          trigger: 'test', expectedSlugCount: 1, initiator: 'test'
        });
        // append — passes sourceCommits so the per-slug commit SHA is persisted
        const html = '<h1>x</h1>';
        await helpers.appendToSession({
          sessionId,
          files: { [slug]: gzipSync(Buffer.from(html, 'utf-8')).toString('base64') },
          sourceCommits: { [slug]: sha },
        });
        await helpers.commitSession({ sessionId });
        // ContentCurrent must carry the sourceCommit through the promotion path
        const row = await SELECT.one.from(ContentCurrent).where({ slug });
        expect(row.sourceCommit).toBe(sha);
      } finally {
        await DELETE.from(ContentCurrent).where({ slug });
        await DELETE.from(ImsConfig).where({ key: DELTA_WRITE_KEY });
        bustContentDeltaFlagsCache();
      }
    });
  });

  describe('GET /content/tutorials/:slug', () => {
    const html = '<h1>Served Tutorial</h1>';

    beforeEach(async () => {
      await project.axios.post('/content/publish', {
        trigger: 'seed',
        files: makePayload({ 'served-tut': html })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    });

    it('serves decompressed HTML for a published tutorial', async () => {
      const res = await project.axios.get('/content/tutorials/served-tut');

      expect(res.status).toBe(200);
      expect(res.data).toBe(html);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['etag']).toBe(`"${hashOf(html)}"`);
      // CDN origin support: split browser/edge TTL + SWR + Vary + Edge-Cache-Tag
      // (srv/lib/edge-cache-headers.js). See test/unit/edge-cache-headers.test.js.
      expect(res.headers['cache-control']).toBe(
        'public, max-age=60, s-maxage=600, stale-while-revalidate=600'
      );
      expect(res.headers['vary']).toContain('Accept-Encoding');
      expect(res.headers['edge-cache-tag']).toContain('content');
      expect(res.headers['edge-cache-tag']).toContain('item-served-tut');
    });

    it('returns 304 on ETag match', async () => {
      const etag = `"${hashOf(html)}"`;
      const res = await project.axios.get('/content/tutorials/served-tut', {
        headers: { 'If-None-Match': etag },
        validateStatus: () => true
      });

      expect(res.status).toBe(304);
    });

    it('returns 404 for non-existent slug', async () => {
      const res = await project.axios.get('/content/tutorials/does-not-exist', {
        validateStatus: () => true
      });

      expect(res.status).toBe(404);
    });

    it('returns 503 when no active version exists', async () => {
      await DELETE.from(ContentManifest);
      const res = await project.axios.get('/content/tutorials/served-tut', {
        validateStatus: () => true
      });

      expect(res.status).toBe(503);
    });

    it('serves from cache on second request', async () => {
      await project.axios.get('/content/tutorials/served-tut');
      const res = await project.axios.get('/content/tutorials/served-tut');

      expect(res.status).toBe(200);
      expect(res.headers['x-content-source']).toBe('cache');
    });

    // Resilience: metadata row present but the BLOB column is empty/missing —
    // the "metadata hit, BLOB read came back empty" race against a concurrent
    // publish/delta-write to ContentCurrent. Must degrade to the styled 404,
    // NOT bubble a TypeError into a raw 500 "Internal Server Error". See #3103.
    it('returns the styled 404 (not a raw 500) when the BLOB is missing but metadata exists', async () => {
      // Null out the content BLOB while leaving contentHash/version intact,
      // reproducing the inconsistent-read window.
      await UPDATE(ContentFiles).set({ content: null }).where({ slug: 'served-tut' });
      // Flush the LRU so the read hits the DB, not the warm cache.
      const { invalidateContentCache } = await import('../../srv/lib/content-store.js');
      invalidateContentCache();

      const res = await project.axios.get('/content/tutorials/served-tut', {
        validateStatus: () => true
      });

      expect(res.status).not.toBe(500);
      expect(res.status).toBe(404);
    });

    it('redirects /tutorials/<slug>.html to canonical /tutorials/<slug> with 301', async () => {
      const res = await project.axios.get('/content/tutorials/served-tut.html', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/served-tut');
      expect(res.headers['cache-control']).toContain('max-age=3600');
    });

    it('preserves query string when redirecting from .html', async () => {
      const res = await project.axios.get('/content/tutorials/served-tut.html?step=2&utm=legacy', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/served-tut?step=2&utm=legacy');
    });

    it('redirects .html for unpublished slugs too (redirect is content-agnostic)', async () => {
      const res = await project.axios.get('/content/tutorials/never-published.html', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/never-published');
    });

    it('serves the styled 404 for a malformed slug rather than raw JSON', async () => {
      // #2587: underscores are now VALID (source tutorial slugs carry them), so a
      // genuinely malformed slug must use a char still outside VALID_SLUG — here a
      // space. (This path reaches the 404 directly; it isn't a redirect candidate.)
      const res = await project.axios.get('/content/tutorials/bad%20slug', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(404);
    });

    it('redirects mixed-case slug to canonical lowercase with 301', async () => {
      const res = await project.axios.get('/content/tutorials/Served-Tut', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/served-tut');
      expect(res.headers['cache-control']).toContain('max-age=3600');
    });

    it('preserves query string when redirecting mixed-case slug', async () => {
      const res = await project.axios.get('/content/tutorials/Served-TUT?step=3', {
        maxRedirects: 0,
        validateStatus: () => true
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/served-tut?step=3');
    });

    it('serves latest version of a slug across publishes', async () => {
      const htmlV2 = '<h1>Updated Tutorial</h1>';
      await project.axios.post('/content/publish', {
        trigger: 'update',
        files: makePayload({ 'served-tut': htmlV2 })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/tutorials/served-tut');
      expect(res.data).toBe(htmlV2);
    });

    // #2587 (3a): source-repo tutorial folder names legitimately contain
    // underscores (e.g. btp-integration-suite-creating_data_type-message_type).
    // The write path stores them verbatim, so the read path must accept them too.
    // Before the VALID_SLUG fix these 404'd at the serveHandler validation gate
    // BEFORE any ContentFiles lookup, despite being present in the ACTIVE snapshot.
    describe('underscore slugs (#2587 3a)', () => {
      const uHtml = '<h1>Underscore Tutorial</h1>';
      const uMarkdown = '# Underscore Tutorial\n\nStep one.\n';
      const uSlug = 'btp-integration-suite-creating_data_type-message_type';

      beforeEach(async () => {
        await project.axios.post('/content/publish', {
          trigger: 'seed-underscore',
          files: makePayload({ [uSlug]: uHtml }),
          // Supply the markdown source so the /tutorials/<slug>.md alternate has
          // sourceContent to serve — exercises the VALID_SLUG gate on the md path.
          sources: makePayload({ [uSlug]: uMarkdown })
        }, { headers: { Authorization: `Bearer ${API_KEY}` } });
      });

      it('serves HTML for a slug containing underscores', async () => {
        const res = await project.axios.get(`/content/tutorials/${uSlug}`, {
          validateStatus: () => true
        });
        expect(res.status).toBe(200);
        expect(res.data).toBe(uHtml);
        expect(res.headers['content-type']).toContain('text/html');
      });

      it('serves the markdown alternate for an underscore slug', async () => {
        const res = await project.axios.get(`/content/tutorials/${uSlug}.md`, {
          validateStatus: () => true
        });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/markdown');
      });

      it('301-redirects a mixed-case underscore slug to lowercase', async () => {
        const res = await project.axios.get(
          '/content/tutorials/BTP-Integration-Suite-Creating_Data_Type-Message_Type',
          { maxRedirects: 0, validateStatus: () => true }
        );
        expect(res.status).toBe(301);
        expect(res.headers['location']).toBe(`/tutorials/${uSlug}`);
      });
    });
  });

  describe('GET /content/hashes', () => {
    it('returns slug-to-hash map', async () => {
      const files = { 'hash-a': '<p>A</p>', 'hash-b': '<p>B</p>' };
      await project.axios.post('/content/publish', {
        trigger: 'hashes',
        files: makePayload(files)
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/hashes');

      expect(res.status).toBe(200);
      expect(res.data['hash-a']).toBe(hashOf('<p>A</p>'));
      expect(res.data['hash-b']).toBe(hashOf('<p>B</p>'));
    });

    it('returns empty object when no active version', async () => {
      const res = await project.axios.get('/content/hashes');
      expect(res.status).toBe(200);
      expect(res.data).toEqual({});
    });

    it('returns latest hash per slug across versions', async () => {
      await project.axios.post('/content/publish', {
        trigger: 'v1',
        files: makePayload({ 'evolve': '<p>v1</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      await project.axios.post('/content/publish', {
        trigger: 'v2',
        files: makePayload({ 'evolve': '<p>v2</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/hashes');
      expect(res.data['evolve']).toBe(hashOf('<p>v2</p>'));
    });
  });

  describe('GET /content/nav', () => {
    it('returns tutorial catalog with version and count', async () => {
      // Public navigation requires catalog metadata, not just published HTML.
      await INSERT.into(Tutorials).entries(['nav-a', 'nav-b'].map(slug => ({
        ID: cds.utils.uuid(), slug, title: slug, status: 'ACTIVE', visibility: 'LISTED'
      })));

      await project.axios.post('/content/publish', {
        trigger: 'nav-test',
        files: makePayload({ 'nav-a': '<p>A</p>', 'nav-b': '<p>B</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/nav');

      expect(res.status).toBe(200);
      expect(res.data.version).toBe(1);
      expect(res.data.count).toBe(2);
      expect(res.data.tutorials).toHaveLength(2);
      const slugs = res.data.tutorials.map(t => t.slug).sort();
      expect(slugs).toEqual(['nav-a', 'nav-b']);
    });

    it('serves stored nav metadata when __nav__ entry exists', async () => {
      const navData = JSON.stringify({ tutorials: [
        { slug: 'tut-x', title: 'Tutorial X', description: 'Desc X', time: 20, level: 'Advanced', stepCount: 5, primaryTag: 'HANA', displayTags: ['HANA', 'CAP'] },
        { slug: 'tut-y', title: 'Tutorial Y', description: 'Desc Y', time: 10, level: 'Beginner', stepCount: 3, primaryTag: 'BTP', displayTags: ['BTP'] },
      ]});
      const files = {
        'tut-x': '<p>X</p>',
        'tut-y': '<p>Y</p>',
      };
      const payload = makePayload(files);
      payload['__nav__'] = gzipSync(Buffer.from(navData)).toString('base64');

      await project.axios.post('/content/publish', {
        trigger: 'nav-stored',
        files: payload,
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/nav');

      expect(res.status).toBe(200);
      expect(res.data.version).toBe(1);
      expect(res.data.count).toBe(2);
      expect(res.data.tutorials).toHaveLength(2);

      const tutX = res.data.tutorials.find(t => t.slug === 'tut-x');
      expect(tutX.title).toBe('Tutorial X');
      expect(tutX.description).toBe('Desc X');
      expect(tutX.time).toBe(20);
      expect(tutX.level).toBe('Advanced');
      expect(tutX.primaryTag).toBe('HANA');
      expect(tutX.displayTags).toEqual(['HANA', 'CAP']);
    });

    it('excludes __nav__ from hashes endpoint', async () => {
      const navData = JSON.stringify({ tutorials: [{ slug: 'h-tut', title: 'H' }] });
      const payload = makePayload({ 'h-tut': '<p>H</p>' });
      payload['__nav__'] = gzipSync(Buffer.from(navData)).toString('base64');

      await project.axios.post('/content/publish', {
        trigger: 'hash-nav',
        files: payload,
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/hashes');
      expect(res.data['h-tut']).toBeDefined();
      expect(res.data['__nav__']).toBeUndefined();
    });

    it('rejects serving __nav__ as a tutorial', async () => {
      const navData = JSON.stringify({ tutorials: [] });
      const payload = makePayload({ 'real-tut': '<p>Real</p>' });
      payload['__nav__'] = gzipSync(Buffer.from(navData)).toString('base64');

      await project.axios.post('/content/publish', {
        trigger: 'guard-test',
        files: payload,
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/tutorials/__nav__', {
        validateStatus: () => true
      });
      expect(res.status).toBe(404);
    });

    it('returns empty when no active version', async () => {
      const res = await project.axios.get('/content/nav');
      expect(res.data).toEqual({ version: null, tutorials: [] });
    });

    it('emits displayTagSlugs alongside displayTags resolved via Tags.label (fallback path)', async () => {
      // Publish without a __nav__ entry so navHandlerFallback runs (builds from DB)
      await project.axios.post('/content/publish', {
        trigger: 'tag-slugs-test',
        files: makePayload({ 'tag-tut': '<p>Tutorial</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Seed Tags: one with a label, one without (forces humanizeFallback)
      const { Tags, TutorialTags } = cds.entities('com.sap.developers.ims');
      const T_ID = '00000000-0000-0000-0000-000000000b01';
      const T_ID2 = '00000000-0000-0000-0000-000000000b02';
      await DELETE.from(TutorialTags);
      await DELETE.from(Tags);
      await INSERT.into(Tags).entries([
        { ID: T_ID,  legacyId: 801, titlePath: 'software-product>sap-s-4hana', label: 'SAP S/4HANA', name: 'sap s 4hana' },
        { ID: T_ID2, legacyId: 802, titlePath: 'tutorial>beginner',            label: null,           name: 'beginner' },
      ]);

      // Seed Tutorial row so navHandlerFallback finds it
      const TUT_ID = '00000000-0000-0000-0000-000000000c01';
      await INSERT.into(Tutorials).entries({
        ID: TUT_ID, legacyId: 999, slug: 'tag-tut', title: 'Tag Tutorial',
        status: 'ACTIVE', experienceTag: 'Beginner', averageTimeToComplete: 15,
      });

      // Associate both tags to the tutorial via TutorialTags
      await INSERT.into(TutorialTags).entries([
        { tutorial_ID: TUT_ID, tag_ID: T_ID },
        { tutorial_ID: TUT_ID, tag_ID: T_ID2 },
      ]);

      const res = await project.axios.get('/content/nav');
      expect(res.status).toBe(200);

      const tut = res.data.tutorials.find(t => t.slug === 'tag-tut');
      expect(tut).toBeDefined();

      // displayTagSlugs should list titlePath values for both tags
      expect(tut.displayTagSlugs).toEqual(
        expect.arrayContaining(['software-product>sap-s-4hana', 'tutorial>beginner'])
      );

      // displayTags: label for first tag, humanizeFallback for second (null label)
      expect(tut.displayTags).toEqual(expect.arrayContaining(['SAP S/4HANA']));
      expect(tut.displayTags).toEqual(expect.arrayContaining(['Beginner']));
    });
  });

  describe('POST /content/rollback', () => {
    beforeEach(async () => {
      await project.axios.post('/content/publish', {
        trigger: 'v1',
        files: makePayload({ 'rb-tut': '<p>v1</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      await project.axios.post('/content/publish', {
        trigger: 'v2',
        files: makePayload({ 'rb-tut': '<p>v2</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    });

    it('rolls back to most recent superseded version by default', async () => {
      const res = await project.axios.post('/content/rollback', {}, {
        headers: { Authorization: `Bearer ${API_KEY}` }
      });

      expect(res.status).toBe(200);
      expect(res.data.rolledBackTo).toBe(1);

      const manifests = await SELECT.from(ContentManifest).orderBy('version asc');
      expect(manifests[0].status).toBe('ACTIVE');
      expect(manifests[1].status).toBe('ROLLED_BACK');
    });

    it('rolls back to a specific target version', async () => {
      const res = await project.axios.post('/content/rollback', {
        targetVersion: 1
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      expect(res.status).toBe(200);
      expect(res.data.rolledBackTo).toBe(1);
    });

    it('serves correct content after rollback', async () => {
      await project.axios.post('/content/rollback', {}, {
        headers: { Authorization: `Bearer ${API_KEY}` }
      });

      const res = await project.axios.get('/content/tutorials/rb-tut');
      expect(res.data).toBe('<p>v1</p>');
    });

    it('returns 404 when no rollback target exists', async () => {
      await DELETE.from(ContentManifest);
      const res = await project.axios.post('/content/rollback', {}, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        validateStatus: () => true
      });

      expect(res.status).toBe(404);
    });

    it('requires authentication', async () => {
      const res = await project.axios.post('/content/rollback', {}, {
        validateStatus: () => true
      });

      expect(res.status).toBe(401);
    });
  });

  describe('Lifecycle sequences', () => {
    it('create → update → verify: full publish-serve-hash cycle', async () => {
      const slug = 'lifecycle-tutorial';
      const v1 = '<h1>Version 1</h1>';
      const v2 = '<h1>Version 2</h1><p>New step added</p>';

      // Create
      await project.axios.post('/content/publish', {
        trigger: 'lifecycle-create',
        files: makePayload({ [slug]: v1 })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Verify serve
      const r1 = await project.axios.get(`/content/tutorials/${slug}`);
      expect(r1.data).toBe(v1);
      expect(r1.headers['etag']).toBe(`"${hashOf(v1)}"`);

      // Verify hashes
      const h1 = await project.axios.get('/content/hashes');
      expect(h1.data[slug]).toBe(hashOf(v1));

      // Update
      await project.axios.post('/content/publish', {
        trigger: 'lifecycle-update',
        files: makePayload({ [slug]: v2 })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Verify serve returns v2
      const r2 = await project.axios.get(`/content/tutorials/${slug}`);
      expect(r2.data).toBe(v2);
      expect(r2.headers['etag']).toBe(`"${hashOf(v2)}"`);

      // Verify hashes updated
      const h2 = await project.axios.get('/content/hashes');
      expect(h2.data[slug]).toBe(hashOf(v2));
    });

    it('create → partial re-publish → verify: omitted slugs are preserved (server-side merge)', async () => {
      const kept = 'kept-slug';
      const untouched = 'untouched-slug';

      // Create both
      await project.axios.post('/content/publish', {
        trigger: 'both',
        files: makePayload({ [kept]: '<p>K</p>', [untouched]: '<p>U-v1</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Re-publish only `kept` with new content. `untouched` is omitted.
      // With the server-side merge, `untouched` must carry forward into v2.
      const res = await project.axios.post('/content/publish', {
        trigger: 'partial',
        files: makePayload({ [kept]: '<p>K-v2</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });
      expect(res.status).toBe(201);
      expect(res.data.filesWritten).toBe(1);
      expect(res.data.filesCarriedForward).toBe(1);
      expect(res.data.fileCount).toBe(2);

      // Hashes reflect both slugs — kept has its new hash, untouched preserves its original.
      // (Asserts merge correctness at the DB layer; the Hugo publish pipeline relies on
      // /content/hashes to detect deltas, so this is the contract that prevents prod 404s.)
      const h = await project.axios.get('/content/hashes');
      expect(h.data[kept]).toBe(hashOf('<p>K-v2</p>'));
      expect(h.data[untouched]).toBe(hashOf('<p>U-v1</p>'));
    });

    it('partial publish carries forward BLOBs server-side (no Node-side BLOB transit)', async () => {
      // Seed v1 with three tutorials
      await project.axios.post('/content/publish', {
        trigger: 'seed',
        files: makePayload({
          'a': '<p>A-v1</p>',
          'b': '<p>B-v1</p>',
          'c': '<p>C-v1</p>'
        })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Re-publish just 'b' as a delta
      const res = await project.axios.post('/content/publish', {
        trigger: 'delta',
        files: makePayload({ 'b': '<p>B-v2</p>' })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });
      expect(res.status).toBe(201);

      // v2 manifest should be ACTIVE with all 3 slugs
      const [v2] = await SELECT.from(ContentManifest).where({ version: 2 });
      expect(v2.status).toBe('ACTIVE');
      expect(v2.fileCount).toBe(3);

      // ContentFiles for v2 contains all three slugs (one uploaded, two carried)
      const v2Rows = await SELECT.from(ContentFiles).where({ version: 2 }).columns('slug', 'contentHash');
      const slugs = v2Rows.map(r => r.slug).sort();
      expect(slugs).toEqual(['a', 'b', 'c']);

      // Carried-forward content hashes should match v1 for the unchanged slugs
      const aHash = v2Rows.find(r => r.slug === 'a').contentHash;
      const cHash = v2Rows.find(r => r.slug === 'c').contentHash;
      expect(aHash).toBe(hashOf('<p>A-v1</p>'));
      expect(cHash).toBe(hashOf('<p>C-v1</p>'));

      // Updated slug got the new hash
      const bHash = v2Rows.find(r => r.slug === 'b').contentHash;
      expect(bHash).toBe(hashOf('<p>B-v2</p>'));
    });

    it('create → update → rollback → verify: full rollback cycle', async () => {
      const slug = 'rollback-lifecycle';
      const v1 = '<p>original</p>';
      const v2 = '<p>updated</p>';

      await project.axios.post('/content/publish', {
        trigger: 'v1',
        files: makePayload({ [slug]: v1 })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      await project.axios.post('/content/publish', {
        trigger: 'v2',
        files: makePayload({ [slug]: v2 })
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      // Confirm v2 active
      expect((await project.axios.get(`/content/tutorials/${slug}`)).data).toBe(v2);

      // Rollback
      await project.axios.post('/content/rollback', {}, {
        headers: { Authorization: `Bearer ${API_KEY}` }
      });

      // Confirm v1 restored
      const res = await project.axios.get(`/content/tutorials/${slug}`);
      expect(res.data).toBe(v1);
      expect(res.headers['etag']).toBe(`"${hashOf(v1)}"`);

      // Hashes reflect v1
      const h = await project.axios.get('/content/hashes');
      expect(h.data[slug]).toBe(hashOf(v1));
    });
  });

  describe('Soft-delete, redirect, and 404 page', () => {
    const notFoundHtml = '<!doctype html><html><body><h1>Tutorial not found</h1></body></html>';

    async function publishWith404(extraFiles = {}) {
      const payload = makePayload(extraFiles);
      payload['__404__'] = gzipSync(Buffer.from(notFoundHtml, 'utf-8')).toString('base64');
      await project.axios.post('/content/publish', {
        trigger: 'with-404',
        files: payload,
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    }

    it('excludes __404__ from /content/hashes', async () => {
      await publishWith404({ 'real-tut': '<p>Real</p>' });

      const res = await project.axios.get('/content/hashes');
      expect(res.data['real-tut']).toBeDefined();
      expect(res.data['__404__']).toBeUndefined();
    });

    it('excludes __404__ from /content/nav (fallback path)', async () => {
      await INSERT.into(Tutorials).entries({
        ID: cds.utils.uuid(), slug: 'visible-tut', title: 'Visible', status: 'ACTIVE', visibility: 'LISTED'
      });

      // No __nav__ entry, so navHandlerFallback runs
      await publishWith404({ 'visible-tut': '<p>V</p>' });

      const res = await project.axios.get('/content/nav');
      expect(res.status).toBe(200);
      const slugs = res.data.tutorials.map(t => t.slug);
      expect(slugs).toContain('visible-tut');
      expect(slugs).not.toContain('__404__');
    });

    it('rejects serving __404__ as a tutorial slug', async () => {
      await publishWith404({ 'something': '<p>x</p>' });

      const res = await project.axios.get('/content/tutorials/__404__', {
        validateStatus: () => true,
      });
      expect(res.status).toBe(404);
    });

    it('serves __404__ HTML body when a slug is not in ContentFiles', async () => {
      await publishWith404({ 'exists': '<p>here</p>' });

      const res = await project.axios.get('/content/tutorials/totally-missing', {
        validateStatus: () => true,
      });

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.data).toContain('Tutorial not found');
      expect(res.headers['cache-control']).toContain('max-age=60');
    });

    it('falls back to JSON 404 when __404__ has not been published', async () => {
      await project.axios.post('/content/publish', {
        trigger: 'no-404',
        files: makePayload({ 'only-tut': '<p>only</p>' }),
      }, { headers: { Authorization: `Bearer ${API_KEY}` } });

      const res = await project.axios.get('/content/tutorials/missing', {
        validateStatus: () => true,
      });

      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.data.error).toContain('missing');
    });

    it('returns __404__ HTML for an INACTIVE tutorial without a redirect target', async () => {
      await publishWith404({ 'sunset-tut': '<p>old content</p>' });

      // Soft-delete the tutorial (admin DELETE handler does the same UPDATE)
      const tutId = cds.utils.uuid();
      await INSERT.into(Tutorials).entries({
        ID: tutId,
        slug: 'sunset-tut',
        title: 'Sunset',
        status: 'INACTIVE',
      });

      const res = await project.axios.get('/content/tutorials/sunset-tut', {
        validateStatus: () => true,
      });

      expect(res.status).toBe(404);
      expect(res.data).toContain('Tutorial not found');
    });

    it('301-redirects an INACTIVE tutorial with a valid redirectTo target', async () => {
      await publishWith404({
        'old-slug': '<p>old</p>',
        'new-slug': '<p>new</p>',
      });

      const newId = cds.utils.uuid();
      const oldId = cds.utils.uuid();
      await INSERT.into(Tutorials).entries({
        ID: newId,
        slug: 'new-slug',
        title: 'New',
        status: 'ACTIVE',
      });
      await INSERT.into(Tutorials).entries({
        ID: oldId,
        slug: 'old-slug',
        title: 'Old',
        status: 'INACTIVE',
        redirectTo_ID: newId,
      });

      const res = await project.axios.get('/content/tutorials/old-slug', {
        maxRedirects: 0,
        validateStatus: () => true,
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/new-slug');
      expect(res.headers['cache-control']).toContain('max-age=300');
    });

    it('301-redirects an INACTIVE tutorial with an external redirectUrl', async () => {
      await publishWith404({ 'ext-slug': '<p>ext</p>' });

      const extId = cds.utils.uuid();
      await INSERT.into(Tutorials).entries({
        ID: extId,
        slug: 'ext-slug',
        title: 'Ext',
        status: 'INACTIVE',
        redirectUrl: 'https://community.sap.com/landing',
      });

      const res = await project.axios.get('/content/tutorials/ext-slug?step=2', {
        maxRedirects: 0,
        validateStatus: () => true,
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('https://community.sap.com/landing?step=2');
      expect(res.headers['cache-control']).toContain('max-age=300');
    });

    it('preserves query string on soft-delete redirect', async () => {
      await publishWith404({ 'old-slug': '<p>o</p>', 'new-slug': '<p>n</p>' });

      const newId = cds.utils.uuid();
      const oldId = cds.utils.uuid();
      await INSERT.into(Tutorials).entries({ ID: newId, slug: 'new-slug', title: 'N', status: 'ACTIVE' });
      await INSERT.into(Tutorials).entries({ ID: oldId, slug: 'old-slug', title: 'O', status: 'INACTIVE', redirectTo_ID: newId });

      const res = await project.axios.get('/content/tutorials/old-slug?step=2', {
        maxRedirects: 0,
        validateStatus: () => true,
      });

      expect(res.status).toBe(301);
      expect(res.headers['location']).toBe('/tutorials/new-slug?step=2');
    });

    it('falls through to 404 when redirect target itself is INACTIVE', async () => {
      await publishWith404({ 'old-slug': '<p>o</p>', 'gone-slug': '<p>g</p>' });

      const goneId = cds.utils.uuid();
      const oldId = cds.utils.uuid();
      await INSERT.into(Tutorials).entries({ ID: goneId, slug: 'gone-slug', title: 'Gone', status: 'INACTIVE' });
      await INSERT.into(Tutorials).entries({ ID: oldId, slug: 'old-slug', title: 'Old', status: 'INACTIVE', redirectTo_ID: goneId });

      const res = await project.axios.get('/content/tutorials/old-slug', {
        validateStatus: () => true,
      });

      expect(res.status).toBe(404);
      expect(res.data).toContain('Tutorial not found');
    });

    it('excludes INACTIVE tutorials from /content/nav even when ContentFiles still has them', async () => {
      await INSERT.into(Tutorials).entries({
        ID: cds.utils.uuid(), slug: 'kept-tut', title: 'Kept', status: 'ACTIVE', visibility: 'LISTED'
      });

      await publishWith404({
        'kept-tut': '<p>kept</p>',
        'gone-tut': '<p>gone</p>',
      });

      // Mark gone-tut as INACTIVE in admin
      await INSERT.into(Tutorials).entries({
        ID: cds.utils.uuid(),
        slug: 'gone-tut',
        title: 'Gone',
        status: 'INACTIVE',
      });

      const res = await project.axios.get('/content/nav');
      const slugs = res.data.tutorials.map(t => t.slug);

      expect(slugs).toContain('kept-tut');
      expect(slugs).not.toContain('gone-tut');
    });

    it('still serves an ACTIVE tutorial normally even when its row exists in Tutorials', async () => {
      await publishWith404({ 'active-tut': '<p>active</p>' });

      await INSERT.into(Tutorials).entries({
        ID: cds.utils.uuid(),
        slug: 'active-tut',
        title: 'Active',
        status: 'ACTIVE',
      });

      const res = await project.axios.get('/content/tutorials/active-tut');
      expect(res.status).toBe(200);
      expect(res.data).toBe('<p>active</p>');
    });
  });
});

// #1938: A genuine catalog render failure (loader/render throw) must be caught
// by the nice published __404__ error page instead of the raw JSON 500.
describe('content-store catalog render failure → nice error page (#1938)', () => {
  const API_KEY = 'test-content-key-12345';
  const notFoundHtml = '<!doctype html><html><body><h1>Tutorial not found</h1></body></html>';

  beforeAll(() => {
    process.env.CONTENT_API_KEY = API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeServeRes() {
    return {
      _status: null,
      _headers: {},
      _body: null,
      status(code) { this._status = code; return this; },
      setHeader(k, v) { this._headers[k] = v; },
      json(b) { this._body = b; return this; },
      send(b) { this._body = b; return this; },
      end() { return this; },
    };
  }

  it('serves the styled __404__ page (status 500) when the catalog render throws', async () => {
    // Publish a __404__ page so the nice-error handler has content to serve.
    const payload = makePayload({ 'some-tut': '<p>x</p>' });
    payload['__404__'] = gzipSync(Buffer.from(notFoundHtml, 'utf-8')).toString('base64');
    await project.axios.post('/content/publish', {
      trigger: 'render-fail-404',
      files: payload,
    }, { headers: { Authorization: `Bearer ${API_KEY}` } });

    // Force the catalog render to throw (mimics QA-namespace-style loader crash
    // or any genuine render fault on a channel that DOES have catalog entities).
    vi.spyOn(catalogRenderer, 'renderCatalogPage').mockRejectedValue(new Error('boom'));

    const { serveHandler } = createContentHandlers(); // default prod namespace (has Groups)
    const res = makeServeRes();
    await serveHandler(
      { params: { slug: 'group-anything' }, url: '/content/tutorials/group-anything', headers: {} },
      res,
    );

    expect(res._status).toBe(500);
    expect(res._headers['X-Content-Source']).toBe('db');
    expect(Buffer.isBuffer(res._body)).toBe(true);
    expect(res._body.toString('utf-8')).toContain('Tutorial not found');
  });
});

describe('content-store load-shedding guard on the serve path (#2271)', () => {
  const API_KEY = 'test-content-key-12345';
  const html = '<h1>Shed Tutorial</h1>';

  beforeAll(() => {
    process.env.CONTENT_API_KEY = API_KEY;
  });

  beforeEach(async () => {
    // Fresh publish → the slug is a cache MISS, so the serve reaches the guard
    // (the guard sits after the cache-miss counter, so warm hits never count).
    await project.axios.post('/content/publish', {
      trigger: 'loadshed-seed',
      files: makePayload({ 'shed-tut': html }),
    }, { headers: { Authorization: `Bearer ${API_KEY}` } });
    _resetLoadShed();
    _resetLoadShedCfg();
    __resetFlagsForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetLoadShed();
    _resetLoadShedCfg();
    __resetFlagsForTest();
  });

  function makeServeRes() {
    return {
      _status: null,
      _headers: {},
      _body: null,
      status(code) { this._status = code; return this; },
      setHeader(k, v) { this._headers[k] = v; },
      json(b) { this._body = b; return this; },
      send(b) { this._body = b; return this; },
      end() { return this; },
    };
  }

  it('sheds with 503 + Retry-After once the in-flight ceiling is reached', async () => {
    __setFlagForTest('LOADSHED_ENABLED', true);
    _primeLoadShedCfg({ maxConcurrent: 1, retryAfterSeconds: 3 });

    // Occupy the single slot so the incoming request must be shed. State is
    // globalThis-pinned, so this held slot is visible to the served handler.
    const held = await acquireServeSlot();
    expect(held.admitted).toBe(true);

    const { serveHandler } = createContentHandlers();
    const res = makeServeRes();
    await serveHandler(
      { params: { slug: 'shed-tut' }, url: '/content/tutorials/shed-tut', headers: {} },
      res,
    );

    expect(res._status).toBe(503);
    expect(String(res._headers['Retry-After'])).toBe('3');
    expect(res._headers['Cache-Control']).toBe('no-store');
    expect(res._body).toEqual({ error: 'Service temporarily unavailable' });

    held.release();
  });

  it('admits and serves normally below the ceiling, releasing the slot afterward', async () => {
    __setFlagForTest('LOADSHED_ENABLED', true);
    _primeLoadShedCfg({ maxConcurrent: 4, retryAfterSeconds: 3 });

    const { serveHandler } = createContentHandlers();
    const res = makeServeRes();
    await serveHandler(
      { params: { slug: 'shed-tut' }, url: '/content/tutorials/shed-tut', headers: {} },
      res,
    );

    expect(res._body.toString('utf-8')).toBe(html);
    expect(res._headers['X-Content-Source']).toBe('db');
    expect(res._status).not.toBe(503);
    // finally{} must release the slot on the success path.
    expect(_inFlightForTest()).toBe(0);
  });
});
