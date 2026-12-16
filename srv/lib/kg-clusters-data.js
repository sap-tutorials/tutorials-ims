// srv/lib/kg-clusters-data.js
//
// Pure builder for the /graph/clusters-data endpoint.
// Reuses buildTopicsGalleryPayload (Task 5) — no new DB reads of its own.
//
// buildClustersDataPayload(db) -> { nodes, edges, generatedAt }
//   nodes: one super-node per ACTIVE non-hidden cluster:
//     { id:'c:<slug>', type:'cluster', slug, label, size, rationale, tutorialCount, topConcepts, concepts, peers }
//   edges: inter-cluster edges (DEDUPED):
//     { s:'c:<slugA>', o:'c:<slugB>', weight }
//
// Wire contract guard (#3497): keep id:'c:<slug>', type:'cluster', slug, label,
// size untouched so existing unit & hybrid tests stay green. The /explore/ client
// store remaps cluster IDs to 'cl:<slug>' internally so they never collide with
// concept IDs ('c:<slug>').
//
// Issue: topics-discovery SDD Task 8 + #3497 Phase 1

import { buildTopicsGalleryPayload } from './build-topics-gallery.js';

const MAX_SPINE_CONCEPTS = 12;

export async function buildClustersDataPayload(db) {
  const { gallery, clusters } = await buildTopicsGalleryPayload(db);

  // One super-node per meaningful ACTIVE non-hidden cluster.
  // Exclude stale/empty singleton TopicClusters rows (size < 2 && tutorialCount < 1)
  // that carry no multi-node membership or tutorials (#3497 live-DEV fix).
  const rawNodes = [];
  const keptSlugs = new Set();
  for (const c of gallery) {
    const detail = clusters?.[c.slug];
    const liveConceptCount = Array.isArray(detail?.concepts) ? detail.concepts.length : 0;
    const tutorialCount = Number(c.tutorialCount ?? detail?.tutorialCount ?? 0) || 0;
    const size = Math.max(Number(c.memberCount) || 0, liveConceptCount);
    if (size < 2 && tutorialCount < 1) continue;
    keptSlugs.add(c.slug);
    rawNodes.push({
      id: `c:${c.slug}`,
      type: 'cluster',
      slug: c.slug,
      label: c.label,
      size,
      rationale: c.rationale || detail?.rationale || '',
      tutorialCount,
      topConcepts: Array.isArray(c.topConcepts) ? c.topConcepts : [],
      concepts: Array.isArray(detail?.concepts)
        ? detail.concepts.slice(0, MAX_SPINE_CONCEPTS)
        : [],
      peers: Array.isArray(detail?.peers) ? detail.peers : [],
    });
  }

  // Prune peer references to filtered-out singleton clusters
  const nodes = rawNodes.map((n) => ({
    ...n,
    peers: n.peers.filter((p) => keptSlugs.has(p.slug)),
  }));

  // Inter-cluster edges — deduplicated so each pair appears once, only between kept nodes
  const seen = new Set();
  const edges = [];
  for (const c of gallery) {
    if (!keptSlugs.has(c.slug)) continue;
    const detail = clusters?.[c.slug];
    for (const p of detail?.peers || []) {
      if (!keptSlugs.has(p.slug)) continue;
      const key = c.slug < p.slug ? `${c.slug}|${p.slug}` : `${p.slug}|${c.slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ s: `c:${c.slug}`, o: `c:${p.slug}`, weight: p.weight });
    }
  }

  return { nodes, edges, generatedAt: new Date().toISOString() };
}

export async function buildClusterSubgraph(db, slug) {
  const { clusters } = await buildTopicsGalleryPayload(db);
  const detail = clusters?.[slug];
  if (!detail) return { nodes: [], edges: [] };

  // Top concepts as concept nodes (up to 30 — consistent with island expand-in-place budget)
  const nodes = detail.concepts.slice(0, 30).map((c) => ({
    id: `t:${c.slug}`,
    type: 'concept',
    slug: c.slug,
    label: c.name,
  }));

  return { nodes, edges: [] };
}

export default { buildClustersDataPayload, buildClusterSubgraph };
