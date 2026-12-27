// srv/lib/build-explore-data.js
//
// Express middleware backing GET /graph/explore-data.
// Pattern matches srv/lib/build-concepts.js. Unauthenticated by design;
// consumed by the /explore/ Hugo page for first-paint hydration and by
// the client-side Sigma.js graph when filters change.
//
// 5-min in-process LRU cache: the underlying SPARQL bulk fetch is ~hundreds
// of thousands of triples; cache amortises it across page loads. Hit/miss
// is reflected in the X-Cache response header for downstream debugging.
//
// k-anonymity is enforced at projection time (srv/lib/kg-projection.js
// buildCoCompletionTriples) — this handler does not re-check.
//
// Issue #446, Phase 3 Track 3-B PR 4/9.

import { gzipSync } from 'node:zlib';
import cds from '@sap/cds';
import { buildExplorePayload } from './kg-explore-data.js';
import { isFlagEnabled } from './feature-flags/db-flags.js';
import { loadRankMaps } from '../knowledge-graph-service.js';

const log = cds.log('build-explore-data');

const TTL_MS = 5 * 60 * 1000;

let cached = null;
let cachedAt = 0;
let inFlight = null;
// Pre-serialized + pre-gzipped response buffers keyed by boolean `threeD` so
// repeated GET /graph/explore-data cache hits do zero JSON.stringify and zero
// gzip work on the V8 main thread.
let serializedByThreeD = new Map();

function getSerializedBuffers(payload, threeD) {
  let entry = serializedByThreeD.get(threeD);
  if (entry) return entry;
  payload.features = { threeD };
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const gzBuf = gzipSync(jsonBuf);
  entry = { jsonBuf, gzBuf };
  serializedByThreeD.set(threeD, entry);
  return entry;
}

function acceptsGzip(req) {
  const raw = req?.headers?.['accept-encoding'];
  if (typeof raw !== 'string') return false;
  return /\bgzip\b/i.test(raw) && !/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?\b/i.test(raw);
}

function sendExplorePayload(req, res, payload, threeD) {
  payload.features = { threeD };
  if (typeof res.send !== 'function') {
    return res.json(payload);
  }
  const { jsonBuf, gzBuf } = getSerializedBuffers(payload, threeD);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');
  if (acceptsGzip(req)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(gzBuf.length));
    return res.send(gzBuf);
  }
  res.setHeader('Content-Length', String(jsonBuf.length));
  return res.send(jsonBuf);
}

async function loadFreshPayload(db) {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const targetDb = db || await cds.connect.to('db');
    let rankMaps;
    try {
      if (isFlagEnabled('KG_PAGERANK_ENABLED')) rankMaps = await loadRankMaps();
    } catch { /* fail-open: no rank */ }
    const payload = await buildExplorePayload(targetDb, { rankMaps });
    cached = payload;
    cachedAt = Date.now();
    serializedByThreeD = new Map();
    return payload;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export async function exploreDataHandler(req, res) {
  try {
    const now = Date.now();
    // 5-min Cache-Control matches the in-process TTL — lets browsers/CDNs
    // cache the response too, not just this Node process.
    res.setHeader('Cache-Control', 'public, max-age=300');

    // features.threeD is computed fresh on EVERY request so a flag flip
    // surfaces immediately (within seconds) without waiting for the 5-min
    // cache TTL on the payload data itself.
    let threeD = false;
    try { threeD = isFlagEnabled('KG_EXPLORE_3D_ENABLED'); } catch { threeD = false; }

    if (cached && now - cachedAt < TTL_MS) {
      res.setHeader('X-Cache', 'HIT');
      return sendExplorePayload(req, res, cached, threeD);
    }

    const payload = await loadFreshPayload();
    if (payload.droppedBindings > 0) {
      log.warn(
        `dropped ${payload.droppedBindings} unparseable SPARQL bindings — investigate schema drift`
      );
    }
    if (payload.nodes.length === 0 && payload.edges.length === 0) {
      log.warn(
        '/graph/explore-data returned 0 nodes and 0 edges — if the KG was just rebuilt, ' +
        'check KG_QUERY.hdbprocedure has \'Accept: application/sparql-results+json\' on ' +
        'its SYS_SPARQL_EXECUTE call.',
      );
    }
    res.setHeader('X-Cache', 'MISS');
    return sendExplorePayload(req, res, payload, threeD);
  } catch (err) {
    log.error('failed to build /graph/explore-data payload', err);
    return res.status(500).json({ error: 'Explore-data query failed' });
  }
}

export async function getExplorePayloadCached(db) {
  const now = Date.now();
  if (cached && now - cachedAt < TTL_MS) {
    return cached;
  }
  return loadFreshPayload(db);
}

/**
 * Test-only: clear the cache between requests in unit tests / between
 * runs in hybrid tests. Not part of the public API.
 */
export function _resetExploreDataCache() {
  cached = null;
  cachedAt = 0;
  inFlight = null;
  serializedByThreeD = new Map();
}
