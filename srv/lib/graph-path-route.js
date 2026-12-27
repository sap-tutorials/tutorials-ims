// srv/lib/graph-path-route.js
//
// Express handler for GET /graph/path?from=<slug|short:slug>&to=<slug|short:slug>.
// Returns connected learning/knowledge paths between two nodes in the graph (#446, #3497).
//
// Resolution order:
//   1. When both endpoints are tutorials (bare slug or `t:<slug>`), call
//      findPathV2OrV1() (HANA Property Graph SHORTEST_PATH v2 when enabled,
//      falling back to v1 SPARQL PATH_BETWEEN).
//   2. When v2 returns connected vertices, enrich vertex labels & connecting
//      predicates from the cached explore payload and return alongside
//      backward-compatible `steps`.
//   3. For multi-type node pairs OR when v1/v2 has no connected walk, run a
//      bounded undirected BFS (max depth 6) over a WeakMap-cached adjacency
//      index of the explore payload (avoiding generic tag/category transit hubs).

import { createRequire } from 'node:module';
import cds from '@sap/cds';
import { findPathV2OrV1 } from './kg-path.js';
import { parseEntityIri } from './kg-explore-data.js';
import { getExplorePayloadCached } from './build-explore-data.js';
import { parseExploreNodeId } from './kg-explore-registry.js';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
    || process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
  );
}

function getNativeBfs() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.findExploreBfsPath === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeBfsLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeBfsActiveForTest() {
  return getNativeBfs() !== null;
}

const log = cds.log('graph-path-route');

const SLUG_RE = /^[a-z0-9-]{1,120}$/;
const MAX_BFS_DEPTH = 6;
// Generic classification hubs excluded as intermediate transit hops so BFS
// produces meaningful learning paths through concepts/tutorials/missions.
const TRANSIT_HUB_LIST = Object.freeze(['tag', 'category']);
const TRANSIT_HUB_TYPES = new Set(TRANSIT_HUB_LIST);

// Cache per-payload node/adjacency indices so repeated /graph/path requests
// don't rebuild O(|V|+|E|) maps on every call.
const graphIndexCache = new WeakMap();

function getGraphIndex(payload) {
  let idx = graphIndexCache.get(payload);
  if (idx) return idx;
  const nodeById = new Map();
  const nodeByLowerId = new Map();
  for (const n of payload.nodes || []) {
    nodeById.set(n.id, n);
    nodeByLowerId.set(String(n.id).toLowerCase(), n);
  }
  const adj = new Map();
  const edgeBetween = new Map(); // `${a}|${b}` -> edge
  for (const e of payload.edges || []) {
    if (!adj.has(e.s)) adj.set(e.s, []);
    if (!adj.has(e.o)) adj.set(e.o, []);
    adj.get(e.s).push({ neighbor: e.o, edge: e });
    adj.get(e.o).push({ neighbor: e.s, edge: e });
    if (!edgeBetween.has(`${e.s}|${e.o}`)) edgeBetween.set(`${e.s}|${e.o}`, e);
    if (!edgeBetween.has(`${e.o}|${e.s}`)) edgeBetween.set(`${e.o}|${e.s}`, e);
  }
  idx = { nodeById, nodeByLowerId, adj, edgeBetween };
  graphIndexCache.set(payload, idx);
  return idx;
}

function parseEndpoint(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const parsed = parseExploreNodeId(trimmed);
    if (!parsed) return null;
    // Canonicalize non-percent characters to lowercase for consistent lookup
    const canonicalSlug = parsed.slug.replace(/(%[0-9a-f]{2})|([^%]+)/gi, (_m, pct, lit) =>
      pct ? pct.toUpperCase() : lit.toLowerCase(),
    );
    return {
      raw: trimmed,
      type: parsed.type,
      short: parsed.short,
      slug: canonicalSlug,
      id: `${parsed.short}:${canonicalSlug}`,
      isBareTutorial: false,
    };
  }
  if (!SLUG_RE.test(trimmed)) return null;
  return {
    raw: trimmed,
    type: 'tutorial',
    short: 't',
    slug: trimmed,
    id: `t:${trimmed}`,
    isBareTutorial: true,
  };
}

/**
 * Bounded undirected BFS shortest-path over an explore payload `{ nodes, edges }`.
 * Uses WeakMap-cached adjacency, O(1) index-pointer queue, and avoids routing
 * through generic `tag`/`category` transit hubs unless explicitly an endpoint.
 */
export function findBfsPath(payload, fromId, toId, maxDepth = MAX_BFS_DEPTH) {
  if (!payload || !Array.isArray(payload.edges) || !fromId || !toId) return null;

  // Off-heap Rust bounded BFS avoids allocating a V8 WeakMap + 145k-entry
  // string-keyed adjacency index on every 5-minute explore-data refresh.
  const nativeMod = getNativeBfs();
  if (nativeMod && Array.isArray(payload.nodes)) {
    const res = nativeMod.findExploreBfsPath(
      payload.nodes,
      payload.edges,
      fromId,
      toId,
      maxDepth,
      TRANSIT_HUB_LIST,
    );
    return res ?? null;
  }

  const { nodeById, nodeByLowerId, adj } = getGraphIndex(payload);

  const startNode = nodeById.get(fromId) || nodeByLowerId.get(fromId.toLowerCase());
  const endNode = nodeById.get(toId) || nodeByLowerId.get(toId.toLowerCase());
  if (!startNode || !endNode) return null;
  const startId = startNode.id;
  const endId = endNode.id;
  if (startId === endId) return null;

  const visited = new Set([startId]);
  const parent = new Map(); // nodeId -> { prevId, edge }
  const queue = [{ id: startId, depth: 0 }];
  let head = 0;

  while (head < queue.length) {
    const { id, depth } = queue[head++];
    if (depth >= maxDepth) continue;
    const neighbors = adj.get(id);
    if (!neighbors) continue;
    for (const { neighbor, edge } of neighbors) {
      if (visited.has(neighbor)) continue;
      const nbNode = nodeById.get(neighbor);
      // Skip generic tag/category hubs as intermediate transit nodes
      if (neighbor !== endId && nbNode && TRANSIT_HUB_TYPES.has(nbNode.type)) continue;

      visited.add(neighbor);
      parent.set(neighbor, { prevId: id, edge });
      if (neighbor === endId) {
        const vertexIds = [endId];
        const pathEdges = [];
        let cur = endId;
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

function enrichVerticesAndEdges(vertices, payload) {
  if (!payload || !vertices.length) return { vertices, edges: [] };
  const { nodeById, nodeByLowerId, edgeBetween } = getGraphIndex(payload);
  const enriched = vertices.map((v) => {
    const n = nodeById.get(v.id) || nodeByLowerId.get(v.id.toLowerCase());
    return n ? { ...v, id: n.id, label: n.label || v.slug } : v;
  });
  const edges = [];
  for (let i = 0; i < enriched.length - 1; i++) {
    const e = edgeBetween.get(`${enriched[i].id}|${enriched[i + 1].id}`);
    if (e) edges.push(e);
  }
  return { vertices: enriched, edges };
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
    if (fromEp.id.toLowerCase() === toEp.id.toLowerCase()) {
      return res.status(400).json({ error: 'from and to must differ' });
    }

    const db = await cds.connect.to('db');
    let engine = 'bfs';
    let vertices = [];
    let edges = [];
    let steps = [];
    let cachedPayload = null;

    const loadPayloadOnce = async () => {
      if (cachedPayload !== null) return cachedPayload;
      try {
        cachedPayload = await getExplorePayloadCached(db);
      } catch (err) {
        log.warn('graph-path explore cache unavailable', err?.message || err);
        cachedPayload = false;
      }
      return cachedPayload;
    };

    // 1. Tutorial-to-tutorial: prefer HANA Property Graph SHORTEST_PATH (v2) / v1
    if (fromEp.type === 'tutorial' && toEp.type === 'tutorial') {
      const result = await findPathV2OrV1({ db, fromSlug: fromEp.slug, toSlug: toEp.slug });
      if (result.engine === 'v2' && Array.isArray(result.vertices) && result.vertices.length > 0) {
        engine = 'v2';
        const rawVerts = result.vertices
          .map((iri) => parseEntityIri(iri))
          .filter(Boolean)
          .map((p) => ({ id: p.id, type: p.type, slug: p.slug, label: p.slug }));
        const payload = await loadPayloadOnce();
        const enriched = payload ? enrichVerticesAndEdges(rawVerts, payload) : { vertices: rawVerts, edges: [] };
        vertices = enriched.vertices;
        edges = enriched.edges;
        steps = verticesToCompatSteps(vertices);
      } else if (result.engine === 'v1' && Array.isArray(result.candidates) && result.candidates.length > 0) {
        engine = 'v1';
        steps = result.candidates;
      }
    }

    // 2. Multi-type or v1-enrichment BFS over cached explore graph for connected walks
    if (vertices.length === 0) {
      const payload = await loadPayloadOnce();
      if (payload) {
        const bfs = findBfsPath(payload, fromEp.id, toEp.id);
        if (bfs && bfs.vertices.length > 0) {
          vertices = bfs.vertices;
          edges = bfs.edges;
          if (steps.length === 0) {
            engine = 'bfs';
            steps = verticesToCompatSteps(vertices);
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
