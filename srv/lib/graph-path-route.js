// srv/lib/graph-path-route.js
//
// Express handler for GET /graph/path?from=<slug|short:slug>&to=<slug|short:slug>.
// Returns connected learning/knowledge paths between two nodes in the graph (#446, #3497).
//
// Resolution order:
//   1. When both endpoints are tutorials (bare slug or `t:<slug>`), call
//      findPathV2OrV1() (HANA Property Graph SHORTEST_PATH v2 when enabled,
//      falling back to v1 SPARQL PATH_BETWEEN).
//   2. When v2 returns connected vertices, return those vertices (including
//      bridging Concepts) plus backward-compatible `steps`.
//   3. For multi-type node pairs (e.g. concept ↔ concept, concept ↔ tutorial,
//      product ↔ mission) OR when v1/v2 has no connected walk, run a bounded
//      undirected BFS (max depth 6) over the cached explore graph so users
//      get a genuine connected walk with predicates on every hop.

import cds from '@sap/cds';
import { findPathV2OrV1 } from './kg-path.js';
import { parseEntityIri } from './kg-explore-data.js';
import { getExplorePayloadCached } from './build-explore-data.js';
import { parseExploreNodeId } from './kg-explore-registry.js';

const log = cds.log('graph-path-route');

// Bare tutorial slug (backward-compatible contract with existing smoke & hybrid tests)
const SLUG_RE = /^[a-z0-9-]{1,80}$/;
const MAX_BFS_DEPTH = 6;

function parseEndpoint(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const parsed = parseExploreNodeId(trimmed);
    if (!parsed) return null;
    return { raw: trimmed, ...parsed, isBareTutorial: false };
  }
  if (!SLUG_RE.test(trimmed)) return null;
  return { raw: trimmed, type: 'tutorial', short: 't', slug: trimmed, id: `t:${trimmed}`, isBareTutorial: true };
}

/**
 * Bounded undirected BFS shortest-path over an explore payload `{ nodes, edges }`.
 * Returns `{ vertices: [{id, type, slug, label}], edges: [{s, p, o}] }` or null.
 */
export function findBfsPath(payload, fromId, toId, maxDepth = MAX_BFS_DEPTH) {
  if (!payload || !Array.isArray(payload.edges) || !fromId || !toId) return null;
  const nodeById = new Map((payload.nodes || []).map((n) => [n.id, n]));
  if (!nodeById.has(fromId) || !nodeById.has(toId)) return null;

  const adj = new Map();
  for (const e of payload.edges) {
    if (!adj.has(e.s)) adj.set(e.s, []);
    if (!adj.has(e.o)) adj.set(e.o, []);
    adj.get(e.s).push({ neighbor: e.o, edge: e });
    adj.get(e.o).push({ neighbor: e.s, edge: e });
  }

  const visited = new Set([fromId]);
  const parent = new Map(); // nodeId -> { prevId, edge }
  const queue = [{ id: fromId, depth: 0 }];

  while (queue.length > 0) {
    const { id, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    const neighbors = adj.get(id);
    if (!neighbors) continue;
    for (const { neighbor, edge } of neighbors) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      parent.set(neighbor, { prevId: id, edge });
      if (neighbor === toId) {
        // Reconstruct path
        const vertexIds = [toId];
        const pathEdges = [];
        let cur = toId;
        while (parent.has(cur)) {
          const step = parent.get(cur);
          pathEdges.unshift(step.edge);
          vertexIds.unshift(step.prevId);
          cur = step.prevId;
        }
        const vertices = vertexIds.map((vid) => {
          const n = nodeById.get(vid);
          return n
            ? { id: n.id, type: n.type, slug: n.slug, label: n.label || n.slug }
            : { id: vid, type: 'unknown', slug: vid, label: vid };
        });
        return { vertices, edges: pathEdges };
      }
      queue.push({ id: neighbor, depth: depth + 1 });
    }
  }
  return null;
}

function verticesToCompatSteps(vertices) {
  return vertices
    .filter((v) => v.type === 'tutorial')
    .map((v, idx) => ({
      slug: v.slug,
      pathType: 'SHORTEST_PATH',
      pathTypeRank: 1,
      hopCount: idx,
    }));
}

export async function graphPathHandler(req, res) {
  try {
    const fromRaw = typeof req.query?.from === 'string' ? req.query.from.trim() : '';
    const toRaw = typeof req.query?.to === 'string' ? req.query.to.trim() : '';

    if (!fromRaw || !toRaw) {
      return res.status(400).json({ error: 'from and to query params required' });
    }

    const fromEp = parseEndpoint(fromRaw);
    const toEp = parseEndpoint(toRaw);
    if (!fromEp || !toEp) {
      return res.status(400).json({ error: 'invalid slug format' });
    }
    if (fromEp.id === toEp.id) {
      return res.status(400).json({ error: 'from and to must differ' });
    }

    const db = await cds.connect.to('db');
    let engine = 'bfs';
    let vertices = [];
    let edges = [];
    let steps = [];

    // 1. Tutorial-to-tutorial: prefer HANA Property Graph SHORTEST_PATH (v2) / v1
    if (fromEp.type === 'tutorial' && toEp.type === 'tutorial') {
      const result = await findPathV2OrV1({ db, fromSlug: fromEp.slug, toSlug: toEp.slug });
      if (result.engine === 'v2' && Array.isArray(result.vertices) && result.vertices.length > 0) {
        engine = 'v2';
        vertices = result.vertices
          .map((iri) => parseEntityIri(iri))
          .filter(Boolean)
          .map((p) => ({ id: p.id, type: p.type, slug: p.slug, label: p.slug }));
        steps = verticesToCompatSteps(vertices);
      } else if (result.engine === 'v1' && Array.isArray(result.candidates) && result.candidates.length > 0) {
        engine = 'v1';
        steps = result.candidates;
      }
    }

    // 2. Multi-type or v1-enrichment BFS over cached explore graph for connected walks
    if (vertices.length === 0) {
      try {
        const payload = await getExplorePayloadCached(db);
        const bfs = findBfsPath(payload, fromEp.id, toEp.id);
        if (bfs && bfs.vertices.length > 0) {
          vertices = bfs.vertices;
          edges = bfs.edges;
          if (steps.length === 0) {
            engine = 'bfs';
            steps = verticesToCompatSteps(vertices);
            // If neither endpoint is a tutorial (e.g. concept -> concept), still emit non-empty steps
            if (steps.length === 0) {
              steps = vertices.map((v, idx) => ({
                slug: v.slug,
                id: v.id,
                type: v.type,
                pathType: 'SHORTEST_PATH',
                pathTypeRank: 1,
                hopCount: idx,
              }));
            }
          }
        }
      } catch (err) {
        log.warn('graph-path BFS fallback unavailable', err?.message || err);
      }
    }

    // If v1 returned candidate steps but BFS couldn't find a connected walk,
    // still expose vertices from the v1 steps for backward compatibility.
    if (vertices.length === 0 && steps.length > 0) {
      vertices = steps.map((s) => ({
        id: `t:${s.slug}`,
        type: 'tutorial',
        slug: s.slug,
        label: s.slug,
      }));
    }

    if (steps.length === 0 && vertices.length === 0) {
      return res.status(404).json({ error: 'No path found', from: fromRaw, to: toRaw });
    }

    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.json({
      from: fromRaw,
      to: toRaw,
      engine,
      vertices,
      edges,
      steps,
    });
  } catch (err) {
    log.error('failed to find path', err);
    return res.status(500).json({ error: 'Path query failed' });
  }
}
