import cds from '@sap/cds';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { filterPublicNavEntries } from '../../scripts/fetch-tutorials.js';
import { hashesHandler, sourceHashesHandler } from '../lib/content-store.js';
import { navigatorCatalogHandler } from '../lib/navigator-catalog.js';
import { recommend, __resetRecommendCache } from '../lib/recommend.js';
import { buildLiveTitleMap } from '../knowledge-graph-service.js';
import { recomputeSnapshot, readSnapshotForFeed } from '../lib/top-tutorials-snapshot.js';
import { fetchLinks, fetchTutorialsByIds } from '@tutorials/kg/_search-fetches.js';
import { resolveCommunityMembers } from '@tutorials/kg/community-members.js';

const NS = 'com.sap.developers.ims';
const API_KEY = 'test-discovery-key-3168';

cds.test('serve', '--project', '.', '--in-memory');

function mockReq(headers = {}, query = {}) {
  return {
    headers,
    query,
    get(k) { return this.headers[k.toLowerCase()]; },
  };
}

function mockRes() {
  return {
    _status: 200,
    headers: {},
    body: null,
    status(c) { this._status = c; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    set(k, v) { this.headers[k] = v; },
    json(b) { this.body = b; return this; },
  };
}

describe('#3168 Phase 2: UNLISTED & ROLE_GATED public discovery suppression', () => {
  let Tutorials, Groups, GroupPathItems, ContentFiles, ContentCurrent, ContentManifest,
      TaskRecords, TopTutorialsSnapshot, Concepts, TutorialConceptLinks, KgCommunity, homepageSrv;

  const LISTED_ID = '10101010-1010-1010-1010-101010101010';
  const UNLISTED_ID = '20202020-2020-2020-2020-202020202020';
  const GATED_ID = '30303030-3030-3030-3030-303030303030';

  beforeAll(async () => {
    process.env.CONTENT_API_KEY = API_KEY;
    await cds.connect.to('db');
    homepageSrv = await cds.connect.to('HomepageService');
    ({
      Tutorials, Groups, GroupPathItems, ContentFiles, ContentCurrent, ContentManifest,
      TaskRecords, TopTutorialsSnapshot, Concepts, TutorialConceptLinks, KgCommunity,
    } = cds.entities(NS));
  });

  beforeEach(async () => {
    await DELETE.from(GroupPathItems);
    await DELETE.from(Groups);
    await DELETE.from(TutorialConceptLinks);
    await DELETE.from(Concepts);
    await DELETE.from(KgCommunity);
    await DELETE.from(TopTutorialsSnapshot);
    await DELETE.from(TaskRecords);
    await DELETE.from(Tutorials);
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentCurrent);
    await DELETE.from(ContentManifest);

    await INSERT.into(ContentManifest).entries({
      version: 1, status: 'ACTIVE', activatedAt: new Date().toISOString(),
    });

    for (const [id, slug, vis, legId, featOrder] of [
      [LISTED_ID, 'disc-listed', 'LISTED', 7001, 1],
      [UNLISTED_ID, 'disc-unlisted', 'UNLISTED', 7002, 2],
      [GATED_ID, 'disc-gated', 'ROLE_GATED', 7003, 3],
    ]) {
      const html = `<html><body>${slug}</body></html>`;
      const md = `---\ntitle: ${slug}\n---\n`;
      await INSERT.into(Tutorials).entries({
        ID: id, slug, title: `Title ${slug}`, description: `Desc ${slug}`,
        status: 'ACTIVE', visibility: vis, legacyId: legId, featuredOrder: featOrder,
      });
      await INSERT.into(ContentFiles).entries({
        slug, version: 1,
        content: gzipSync(Buffer.from(html)),
        sourceContent: gzipSync(Buffer.from(md)),
        contentHash: `ch-${slug}`, sourceHash: `sh-${slug}`,
        mimeType: 'text/html', sizeBytes: html.length,
      });
      await INSERT.into(ContentCurrent).entries({
        slug,
        content: gzipSync(Buffer.from(html)),
        sourceContent: gzipSync(Buffer.from(md)),
        contentHash: `ch-${slug}`, sourceHash: `sh-${slug}`,
        mimeType: 'text/html', sizeBytes: html.length,
      });
    }
  });

  it('2.1: filterPublicNavEntries excludes UNLISTED and ROLE_GATED on prod, keeps on qa/prerelease', () => {
    const entries = [
      { slug: 'disc-listed' },
      { slug: 'disc-unlisted' },
      { slug: 'disc-gated' },
      { slug: 'disc-default' },
    ];
    const visMap = new Map([
      ['disc-listed', 'LISTED'],
      ['disc-unlisted', 'UNLISTED'],
      ['disc-gated', 'ROLE_GATED'],
    ]);

    const prodFiltered = filterPublicNavEntries(entries, visMap, 'prod');
    expect(prodFiltered.map(e => e.slug)).toEqual(['disc-listed', 'disc-default']);

    const qaFiltered = filterPublicNavEntries(entries, visMap, 'qa');
    expect(qaFiltered).toHaveLength(4);
  });

  it('2.3a: /build/navigator standalone groups exclude UNLISTED and ROLE_GATED tutorials', async () => {
    const gId = cds.utils.uuid();
    await INSERT.into(Groups).entries({
      ID: gId, legacyId: 8001, slug: 'standalone-g', title: 'Standalone Group', published: true, status: 'ACTIVE',
    });
    await INSERT.into(GroupPathItems).entries([
      { ID: cds.utils.uuid(), group_ID: gId, tutorial_ID: LISTED_ID, itemOrder: 1 },
      { ID: cds.utils.uuid(), group_ID: gId, tutorial_ID: UNLISTED_ID, itemOrder: 2 },
      { ID: cds.utils.uuid(), group_ID: gId, tutorial_ID: GATED_ID, itemOrder: 3 },
    ]);

    const res = mockRes();
    await navigatorCatalogHandler(mockReq({}, { nocache: '1' }), res);
    expect(res._status).toBe(200);
    const mappedSlugs = res.body.tutorialMappings.map(m => m.slug);
    expect(mappedSlugs).toContain('disc-listed');
    expect(mappedSlugs).not.toContain('disc-unlisted');
    expect(mappedSlugs).not.toContain('disc-gated');
  });

  it('2.3b: recommend() excludes UNLISTED and ROLE_GATED candidates', async () => {
    __resetRecommendCache?.();
    const vec = new Float32Array(1536).fill(0.1);
    const deps = {
      loadAllTutorials: async () => [
        { ID: LISTED_ID, slug: 'disc-listed', title: 'Listed', primaryTag: 'cap', time: 10, published: true, visibility: 'LISTED' },
        { ID: UNLISTED_ID, slug: 'disc-unlisted', title: 'Unlisted', primaryTag: 'cap', time: 10, published: true, visibility: 'UNLISTED' },
        { ID: GATED_ID, slug: 'disc-gated', title: 'Gated', primaryTag: 'cap', time: 10, published: true, visibility: 'ROLE_GATED' },
        { ID: '40404040-4040-4040-4040-404040404040', slug: 'disc-listed-2', title: 'Listed 2', primaryTag: 'cap', time: 15, published: true, visibility: null },
      ],
      loadCentroid: async () => vec,
      loadCoCompletions: async () => ({}),
      loadUserProgress: async () => ({ completedSlugs: [] }),
    };

    const out = await recommend({ currentSlug: 'disc-listed', user: null, limit: 5 }, deps);
    const recSlugs = out.recommendations.map(r => r.slug);
    expect(recSlugs).toEqual(['disc-listed-2']);
  });

  it('2.3c: Knowledge Graph buildLiveTitleMap, fetchLinks, fetchTutorialsByIds, and resolveCommunityMembers exclude UNLISTED and ROLE_GATED', async () => {
    const titleMap = buildLiveTitleMap([
      { slug: 'disc-listed', title: 'Listed', status: 'ACTIVE', visibility: 'LISTED' },
      { slug: 'disc-null', title: 'NullVis', status: 'ACTIVE', visibility: null },
      { slug: 'disc-unlisted', title: 'Unlisted', status: 'ACTIVE', visibility: 'UNLISTED' },
      { slug: 'disc-gated', title: 'Gated', status: 'ACTIVE', visibility: 'ROLE_GATED' },
    ]);
    expect([...titleMap.keys()]).toEqual(['disc-listed', 'disc-null']);

    const cId = cds.utils.uuid();
    await INSERT.into(Concepts).entries({
      ID: cId, slug: 'cap-concept', name: 'CAP', status: 'ACTIVE', publishedAt: new Date().toISOString(),
    });
    await INSERT.into(TutorialConceptLinks).entries([
      { ID: cds.utils.uuid(), concept_ID: cId, tutorial_ID: LISTED_ID, predicate: 'teaches', confidence: 0.9 },
      { ID: cds.utils.uuid(), concept_ID: cId, tutorial_ID: UNLISTED_ID, predicate: 'teaches', confidence: 0.9 },
      { ID: cds.utils.uuid(), concept_ID: cId, tutorial_ID: GATED_ID, predicate: 'teaches', confidence: 0.9 },
    ]);

    const links = await fetchLinks(cds.db, [cId]);
    expect(links.map(l => l.tutorial_slug)).toEqual(['disc-listed']);

    const byIds = await fetchTutorialsByIds(cds.db, [LISTED_ID, UNLISTED_ID, GATED_ID]);
    expect(byIds.map(t => t.slug)).toEqual(['disc-listed']);

    await INSERT.into(KgCommunity).entries([
      { ID: cds.utils.uuid(), communityId: 1, communityFingerprint: 'fp-1', vertexType: 'tutorial', vertexKey: 'tutorial:disc-listed', slug: 'disc-listed' },
      { ID: cds.utils.uuid(), communityId: 1, communityFingerprint: 'fp-1', vertexType: 'tutorial', vertexKey: 'tutorial:disc-unlisted', slug: 'disc-unlisted' },
      { ID: cds.utils.uuid(), communityId: 1, communityFingerprint: 'fp-1', vertexType: 'tutorial', vertexKey: 'tutorial:disc-gated', slug: 'disc-gated' },
    ]);
    const members = await resolveCommunityMembers({ db: cds.db, fingerprint: 'fp-1', limit: 10 });
    expect(members.map(m => m.slug)).toEqual(['disc-listed']);
  });

  it('2.3d: TopTutorialsSnapshot and HomepageService.tutorialCards exclude UNLISTED and ROLE_GATED', async () => {
    const uId = cds.utils.uuid();
    await INSERT.into(TaskRecords).entries([
      { ID: cds.utils.uuid(), user_ID: uId, taskLegacyId: 7001, taskType: 'TUTORIAL', status: 'COMPLETED', completionDate: new Date().toISOString() },
      { ID: cds.utils.uuid(), user_ID: uId, taskLegacyId: 7002, taskType: 'TUTORIAL', status: 'COMPLETED', completionDate: new Date().toISOString() },
      { ID: cds.utils.uuid(), user_ID: uId, taskLegacyId: 7003, taskType: 'TUTORIAL', status: 'COMPLETED', completionDate: new Date().toISOString() },
    ]);

    await recomputeSnapshot(cds.db);
    const feed = await readSnapshotForFeed(cds.db);
    const topSlugs = feed.windows.flatMap(w => w.items.map(i => i.slug));
    expect(topSlugs).toContain('disc-listed');
    expect(topSlugs).not.toContain('disc-unlisted');
    expect(topSlugs).not.toContain('disc-gated');

    const cards = await homepageSrv.send('tutorialCards', {
      slugs: ['disc-listed', 'disc-unlisted', 'disc-gated'],
    });
    expect(cards.map(c => c.slug)).toEqual(['disc-listed']);
  });

  it('2.4: /content/hashes and /content/source-hashes omit ROLE_GATED for anonymous callers and include with api key', async () => {
    const anonHashes = mockRes();
    await hashesHandler(mockReq(), anonHashes);
    expect(anonHashes.body).toHaveProperty('disc-listed');
    expect(anonHashes.body).toHaveProperty('disc-unlisted');
    expect(anonHashes.body).not.toHaveProperty('disc-gated');

    const authedHashes = mockRes();
    await hashesHandler(mockReq({ authorization: `Bearer ${API_KEY}` }), authedHashes);
    expect(authedHashes.body).toHaveProperty('disc-gated');

    const anonSrc = mockRes();
    await sourceHashesHandler(mockReq(), anonSrc);
    expect(anonSrc.body).toHaveProperty('disc-listed');
    expect(anonSrc.body).toHaveProperty('disc-unlisted');
    expect(anonSrc.body).not.toHaveProperty('disc-gated');

    const authedSrc = mockRes();
    await sourceHashesHandler(mockReq({ 'x-api-key': API_KEY }), authedSrc);
    expect(authedSrc.body).toHaveProperty('disc-gated');
  });

  it('2.5: hugo/layouts/_default/rss.xml filters out .Params.private pages', () => {
    const rssTemplate = readFileSync(join(process.cwd(), 'hugo', 'layouts', '_default', 'rss.xml'), 'utf-8');
    expect(rssTemplate).toContain('where $pages "Params.private" "ne" true');
  });
});
