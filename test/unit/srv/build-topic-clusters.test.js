// test/unit/srv/build-topic-clusters.test.js
import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';
import { AsyncResource } from 'node:async_hooks';

const project = cds.test('serve', '--project', '.', '--in-memory');
const NS = 'com.sap.developers.ims';
const EXT = 'com.sap.developers.ims.external';

// Seed a controlled fixture graph: 8 labeled communities of varying sizes,
// one unlabeled community, one mixed-case member slug, one INACTIVE tutorial,
// one member whose slug does not resolve to any Tutorials row.
beforeAll(async () => {
  await project; // ensure server up
  const db = await cds.connect.to('db');
  const { KgCommunity, KgCommunityLabel, Tutorials, Concepts, Missions, ConceptRank, TutorialRank } = cds.entities(NS);
  const { BlogPosts, BlogPostConceptLinks } = cds.entities(EXT);

  // Helper: create a community fingerprint with `n` tutorial members
  // slugged clu<c>-t<i>, plus matching ACTIVE Tutorials rows.
  const communities = [];
  const tutorials = [];
  const labels = [];
  // 7 labeled communities sized 6,5,5,4,4,3,3  → all qualify (>=3)
  const sizes = [6, 5, 5, 4, 4, 3, 3];
  sizes.forEach((n, c) => {
    const fp = `fp-${c}`.padEnd(8, '0');
    labels.push({ communityFingerprint: fp, label: `Cluster ${c}`, rationale: `why ${c}`, memberSlugsHash: `h${c}`, labeledAt: new Date().toISOString(), model: 'test' });
    for (let i = 0; i < n; i++) {
      const slug = `clu${c}-t${i}`;
      communities.push({ communityId: c, vertexKey: `t:${slug}`, vertexType: 'tutorial', slug, communityFingerprint: fp, detectedAt: new Date().toISOString() });
      tutorials.push({ ID: cds.utils.uuid(), slug, title: `Z Cluster ${c} Tut ${i}`, status: 'ACTIVE' });
    }
  });

  // Labeled community that only has 2 resolvable tutorials → must be dropped by the >=3 gate.
  const fpThin = 'fp-thin0';
  labels.push({ communityFingerprint: fpThin, label: 'Thin Cluster', rationale: 'thin', memberSlugsHash: 'ht', labeledAt: new Date().toISOString(), model: 'test' });
  ['thin-a', 'thin-b'].forEach((slug) => {
    communities.push({ communityId: 90, vertexKey: `t:${slug}`, vertexType: 'tutorial', slug, communityFingerprint: fpThin, detectedAt: new Date().toISOString() });
    tutorials.push({ ID: cds.utils.uuid(), slug, title: `Thin ${slug}`, status: 'ACTIVE' });
  });

  // Unlabeled community (3 tutorials) → must NOT appear (no label row).
  const fpUnlabeled = 'fp-unl00';
  for (let i = 0; i < 3; i++) {
    const slug = `unl-t${i}`;
    communities.push({ communityId: 91, vertexKey: `t:${slug}`, vertexType: 'tutorial', slug, communityFingerprint: fpUnlabeled, detectedAt: new Date().toISOString() });
    tutorials.push({ ID: cds.utils.uuid(), slug, title: `Unlabeled ${i}`, status: 'ACTIVE' });
  }

  // Community with a mixed-case member slug + an INACTIVE tutorial + an
  // unresolvable member. Labeled, has 3 ACTIVE resolvable → qualifies at exactly 3.
  const fpEdge = 'fp-edge0';
  labels.push({ communityFingerprint: fpEdge, label: 'Edge Cluster', rationale: 'edge', memberSlugsHash: 'he', labeledAt: new Date().toISOString(), model: 'test' });
  // mixed-case member; Tutorials row is stored lowercase
  communities.push({ communityId: 92, vertexKey: 't:Edge-Mixed', vertexType: 'tutorial', slug: 'Edge-Mixed', communityFingerprint: fpEdge, detectedAt: new Date().toISOString() });
  tutorials.push({ ID: cds.utils.uuid(), slug: 'edge-mixed', title: 'A Edge Mixed', status: 'ACTIVE' });
  communities.push({ communityId: 92, vertexKey: 't:edge-active2', vertexType: 'tutorial', slug: 'edge-active2', communityFingerprint: fpEdge, detectedAt: new Date().toISOString() });
  tutorials.push({ ID: cds.utils.uuid(), slug: 'edge-active2', title: 'B Edge Active', status: 'ACTIVE' });
  communities.push({ communityId: 92, vertexKey: 't:edge-null', vertexType: 'tutorial', slug: 'edge-null', communityFingerprint: fpEdge, detectedAt: new Date().toISOString() });
  tutorials.push({ ID: cds.utils.uuid(), slug: 'edge-null', title: 'C Edge Null Status', status: null });
  communities.push({ communityId: 92, vertexKey: 't:edge-inactive', vertexType: 'tutorial', slug: 'edge-inactive', communityFingerprint: fpEdge, detectedAt: new Date().toISOString() });
  tutorials.push({ ID: cds.utils.uuid(), slug: 'edge-inactive', title: 'D Edge Inactive', status: 'INACTIVE' });
  communities.push({ communityId: 92, vertexKey: 't:edge-ghost', vertexType: 'tutorial', slug: 'edge-ghost', communityFingerprint: fpEdge, detectedAt: new Date().toISOString() });
  // no Tutorials row for edge-ghost

  // Mixed-source enrichment on cluster 0 (fp-00000): a concept member + a blog post
  // (volatile, exercises concept-hop path) + a mission member (stable, proves multi-source).
  const cId = cds.utils.uuid();
  const pId = cds.utils.uuid();
  communities.push({ communityId: 0, vertexKey: 'concept:c0', vertexType: 'concept', slug: 'c0', communityFingerprint: 'fp-00000', detectedAt: new Date().toISOString() });
  communities.push({ communityId: 0, vertexKey: 'mission:mis-tc0', vertexType: 'mission', slug: 'mis-tc0', communityFingerprint: 'fp-00000', detectedAt: new Date().toISOString() });

  await db.run(INSERT.into(Tutorials).entries(tutorials));
  await db.run(INSERT.into(KgCommunity).entries(communities));
  await db.run(INSERT.into(KgCommunityLabel).entries(labels));

  // Extra seed: Concepts + BlogPosts + link (volatile, exercises concept-hop path) + Missions (stable).
  await db.run(INSERT.into(Concepts).entries([{ ID: cId, slug: 'c0', name: 'C0', status: 'ACTIVE' }]));
  await db.run(INSERT.into(BlogPosts).entries([{ ID: pId, slug: 'bp0', title: 'BP0', url: 'https://x/bp0', postedAt: new Date().toISOString() }]));
  await db.run(INSERT.into(BlogPostConceptLinks).entries([{ ID: cds.utils.uuid(), post_ID: pId, concept_ID: cId, confidence: 0.9 }]));
  await db.run(INSERT.into(Missions).entries([{ ID: cds.utils.uuid(), slug: 'mis-tc0', title: 'TC0 Mission', published: true }]));
  await db.run(INSERT.into(ConceptRank).entries({ slug: 'c0', score: 0.6 }));
  await db.run(INSERT.into(TutorialRank).entries({ slug: 'clu0-t0', score: 0.7 }));
});

describe('build-topic-clusters read model (#1170)', () => {
  it('loads ranks inside a transaction while another caller waits for its connection', async () => {
    const { loadRankMaps, _resetRankMapsCacheForTest } = await import('../../../srv/knowledge-graph-service.js');
    _resetRankMapsCacheForTest();
    const db = await cds.connect.to('db');
    const externalCaller = new AsyncResource('rank-map-caller');
    let pending;
    await db.tx(async tx => {
      await tx.run('SELECT 1');
      // This caller cannot read until the current transaction releases
      // SQLite's connection. The transaction must not join its promise.
      pending = externalCaller.runInAsyncScope(loadRankMaps);
      const ranks = await loadRankMaps();
      expect(ranks.conceptRank.get('c0')).toBe(0.6);
      expect(ranks.tutorialRank.get('clu0-t0')).toBe(0.7);
    });
    await pending;
    externalCaller.emitDestroy();
  }, 5_000);

  it('shares concurrent rank reads within the same transaction', async () => {
    const { loadRankMaps, _resetRankMapsCacheForTest } = await import('../../../srv/knowledge-graph-service.js');
    _resetRankMapsCacheForTest();
    const db = await cds.connect.to('db');
    await db.tx(async tx => {
      await tx.run('SELECT 1');
      const [first, second] = await Promise.all([loadRankMaps(), loadRankMaps()]);
      expect(first).toBe(second);
      expect(first.tutorialRank.get('clu0-t0')).toBe(0.7);
    });
  });

  it('returns top-6 qualifying labeled clusters, ranked by tutorialCount desc', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    expect(clusters.length).toBe(6);
    const counts = clusters.map(c => c.tutorialCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a)); // descending
    expect(counts[0]).toBe(6);
  });

  it('excludes unlabeled communities', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    const titles = clusters.flatMap(c => c.tutorials.map(t => t.title));
    expect(titles.some(t => t.startsWith('Unlabeled'))).toBe(false);
  });

  it('drops labeled clusters with fewer than 3 resolvable live tutorials', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    expect(clusters.find(c => c.label === 'Thin Cluster')).toBeUndefined();
  });

  it('caps member tutorials at 4 per card, sorted title ASC, with correct url', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    const biggest = clusters[0]; // tutorialCount 6
    expect(biggest.tutorials.length).toBe(4);
    const titles = biggest.tutorials.map(t => t.title);
    expect(titles).toEqual([...titles].sort());
    expect(biggest.tutorials[0].url).toBe(`/tutorials/${biggest.tutorials[0].slug}`);
  });

  it('joins slugs case-insensitively and excludes INACTIVE / unresolvable, keeps status NULL', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    const edge = clusters.find(c => c.label === 'Edge Cluster');
    expect(edge).toBeDefined();
    const slugs = edge.tutorials.map(t => t.slug).sort();
    // mixed-case 'Edge-Mixed' resolves to lowercased 'edge-mixed';
    // edge-active2 + edge-null (NULL status) included; edge-inactive + edge-ghost excluded.
    expect(slugs).toEqual(['edge-active2', 'edge-mixed', 'edge-null']);
  });

  it('handler responds 200 with clusters + Cache-Control', async () => {
    const res = await project.get('/build/topic-clusters');
    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('clusters');
    expect(res.data).toHaveProperty('buildAt');
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('error branch returns a static token, never err.message (info-disclosure, #1189)', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const secret = 'INTERNAL SQL: SELECT * FROM SECRET_TABLE at /var/secret/path';
    // A db whose first query throws forces the catch branch.
    const throwingDb = { run: async () => { throw new Error(secret); } };
    const payload = await buildTopicClustersPayload(throwingDb);
    expect(payload.clusters).toEqual([]);
    expect(payload.error).toBe('topic_clusters_build_failed');
    expect(payload.error).not.toContain(secret);
    expect(payload).toHaveProperty('buildAt');
  });
});

describe('build-topic-clusters items[] (#1170 multi-source)', () => {
  it('emits a mixed-source items[] array alongside tutorials[] (back-compat)', async () => {
    const { buildTopicClustersPayload } = await import('../../../srv/lib/build-topic-clusters.js');
    const db = await cds.connect.to('db');
    const { clusters } = await buildTopicClustersPayload(db);
    const c = clusters.find(x => x.communityFingerprint.startsWith('fp-0'));
    expect(Array.isArray(c.items)).toBe(true);
    expect(Array.isArray(c.tutorials)).toBe(true);           // back-compat kept
    expect(c.items.every(i => i.kind && i.href && ('isNew' in i))).toBe(true);
    expect(c.items.some(i => i.kind === 'tutorial')).toBe(true);
    expect(c.items.some(i => i.kind === 'mission')).toBe(true);
    const missionItem = c.items.find(i => i.kind === 'mission' && i.slug === 'mis-tc0');
    expect(missionItem.href).toBe('/tutorials/mission-mis-tc0');
    // no rank on the wire
    expect(c.items.every(i => !('rank' in i))).toBe(true);
  });
});
