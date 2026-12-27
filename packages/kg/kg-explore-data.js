// packages/kg/kg-explore-data.js
//
// Pure helper that builds the /graph/explore-data payload — the JSON shape
// consumed by the /explore/ Knowledge Graph Explorer (#446, #3497).
//
// Why a separate helper from build-explore-data.js:
// - kg-explore-data.js is the PURE function: input = a CDS db service,
//   output = { nodes, edges, generatedAt, droppedBindings }. No Express, no
//   cache, no HTTP side-effects. Trivially unit-testable by mocking kgQuery().
// - build-explore-data.js is the Express handler wrapper: TTL cache,
//   feature-flag injection, 500 response on error, response logging.

import { createRequire } from 'node:module';
import { kgQuery } from './kg-sparql-client.js';
import { KG_IRI_PREFIXES } from './kg-projection.js';
import { EXPLORE_SHORT_BY_TYPE } from './kg-explore-registry.js';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
    || process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
  );
}

function getNativeExploreParser() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.parseSparqlExploreGraph === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

/**
 * Test-only hook to inspect or override `@sap-tutorials/cap-native` resolution.
 * @param {(() => any) | null} [loader]
 */
export function _setNativeExploreParserLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeExploreParserActiveForTest() {
  return getNativeExploreParser() !== null;
}

const KG_PREFIX = 'https://developers.sap.com/kg/';

// Re-export canonical short node-id prefixes so existing callers and lockstep
// tests (kg-explore-data-iri-types.test.js) stay in sync with kg-explore-registry.
export const SHORT_BY_TYPE = EXPLORE_SHORT_BY_TYPE;

// IRI tail-segment → (entity type, short node-id prefix). Derived from
// KG_IRI_PREFIXES in kg-projection.js — single source of truth, no manual
// duplication.
const IRI_TYPE_MAP = Object.freeze(
  Object.fromEntries(
    Object.entries(KG_IRI_PREFIXES).map(([type, fullPrefix]) => {
      const segment = fullPrefix.slice(KG_PREFIX.length); // e.g. 'tutorial/'
      return [segment, { type, short: SHORT_BY_TYPE[type] }];
    }),
  ),
);

const IRI_SEGMENTS_LIST = Object.freeze(
  Object.entries(IRI_TYPE_MAP).map(([segment, info]) => Object.freeze({
    segment,
    type: info.type,
    short: info.short,
  })),
);

/**
 * Parse an entity IRI (e.g. https://developers.sap.com/kg/tutorial/cap-handlers)
 * into { type, slug, id } where id is the (short:slug) form used as the
 * graph-node identity. Returns null for IRIs that don't match the kg/ prefix
 * or any known entity segment.
 */
export function parseEntityIri(iri) {
  if (typeof iri !== 'string') return null;
  if (!iri.startsWith(KG_PREFIX)) return null;
  const tail = iri.slice(KG_PREFIX.length);
  for (const [segment, info] of Object.entries(IRI_TYPE_MAP)) {
    if (tail.startsWith(segment)) {
      const slug = tail.slice(segment.length);
      if (!slug) return null;
      return { type: info.type, slug, id: `${info.short}:${slug}` };
    }
  }
  return null;
}

/**
 * Strip the kg: predicate prefix to get the short edge label, e.g.
 * https://developers.sap.com/kg/teaches → "teaches".
 */
function shortPredicate(iri) {
  if (typeof iri !== 'string') return '';
  if (iri.startsWith(KG_PREFIX)) return iri.slice(KG_PREFIX.length);
  return iri;
}

/**
 * Extract a binding value, defaulting to '' when the var is unbound.
 */
function bindingValue(binding, name) {
  const v = binding && binding[name];
  if (!v || typeof v.value !== 'string') return '';
  return v.value;
}

const RDFS_LABEL_IRI = 'http://www.w3.org/2000/01/rdf-schema#label';
const KG_NAME_IRI = `${KG_PREFIX}name`;
const KG_TITLE_IRI = `${KG_PREFIX}title`;

function labelPredicatePriority(p) {
  if (p === KG_NAME_IRI) return 3;
  if (p === KG_TITLE_IRI) return 2;
  if (p === RDFS_LABEL_IRI) return 1;
  return 0;
}

/**
 * Pure-JS fallback for parsing the EXPLORE_GRAPH_BULK SPARQL JSON response
 * directly into deduplicated { nodesById, edges, droppedBindings } in a single
 * pass without allocating an intermediate mapped rows array.
 *
 * Supports both flat label triples (`?s kg:name|kg:title|rdfs:label ?o`) and
 * legacy inline label columns (`sName`/`sTitle`/`sLabel`/`oName`/`oTitle`/`oLabel`).
 *
 * Returns empty structures for any non-JSON response — including XML.
 */
function parseExploreBindingsJs(responseJson) {
  const nodesById = new Map();
  const edges = [];
  let droppedBindings = 0;

  if (typeof responseJson !== 'string' || responseJson.length === 0) {
    return { nodesById, edges, droppedBindings };
  }
  let parsed;
  try {
    parsed = JSON.parse(responseJson);
  } catch {
    return { nodesById, edges, droppedBindings };
  }
  const bindings = parsed && parsed.results && Array.isArray(parsed.results.bindings)
    ? parsed.results.bindings
    : [];

  const seenEdges = new Set();
  const flatLabelsById = new Map(); // nodeId -> { prio, label }
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    const s = bindingValue(b, 's');
    const p = bindingValue(b, 'p');
    const o = bindingValue(b, 'o');

    const labelPrio = labelPredicatePriority(p);
    if (labelPrio > 0) {
      if (o) {
        const sParsed = parseEntityIri(s);
        if (sParsed) {
          const prev = flatLabelsById.get(sParsed.id);
          if (!prev || labelPrio > prev.prio) {
            flatLabelsById.set(sParsed.id, { prio: labelPrio, label: o });
          }
        }
      }
      continue;
    }

    const sParsed = parseEntityIri(s);
    const oParsed = parseEntityIri(o);
    if (!sParsed || !oParsed) {
      if (s || o) droppedBindings++;
      continue;
    }

    const sName = bindingValue(b, 'sName') || bindingValue(b, 'sTitle') || bindingValue(b, 'sLabel');
    const oName = bindingValue(b, 'oName') || bindingValue(b, 'oTitle') || bindingValue(b, 'oLabel');

    const existingS = nodesById.get(sParsed.id);
    if (!existingS) {
      nodesById.set(sParsed.id, {
        id: sParsed.id,
        type: sParsed.type,
        slug: sParsed.slug,
        label: sName || sParsed.slug,
      });
    } else if (sName && existingS.label === existingS.slug) {
      existingS.label = sName;
    }

    const existingO = nodesById.get(oParsed.id);
    if (!existingO) {
      nodesById.set(oParsed.id, {
        id: oParsed.id,
        type: oParsed.type,
        slug: oParsed.slug,
        label: oName || oParsed.slug,
      });
    } else if (oName && existingO.label === existingO.slug) {
      existingO.label = oName;
    }

    const pred = shortPredicate(p);
    const edgeKey = `${sParsed.id}|${pred}|${oParsed.id}`;
    if (!seenEdges.has(edgeKey)) {
      seenEdges.add(edgeKey);
      edges.push({
        s: sParsed.id,
        p: pred,
        o: oParsed.id,
      });
    }
  }

  if (flatLabelsById.size > 0) {
    for (const node of nodesById.values()) {
      if (node.label === node.slug) {
        const entry = flatLabelsById.get(node.id);
        if (entry && entry.label) node.label = entry.label;
      }
    }
  }

  return { nodesById, edges, droppedBindings };
}

function parseJsonStringArraySafe(raw) {
  if (Array.isArray(raw)) return raw.filter((v) => typeof v === 'string' && v.trim());
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((v) => typeof v === 'string' && v.trim()) : [];
  } catch {
    return [];
  }
}

/**
 * Best-effort DB hydration for cluster memberships, public concept aliases
 * (ConceptAliases + approved NamingEntries abbreviations/formerlyKnownAs), and
 * fallback display labels when SPARQL rows lacked a label literal.
 * Strictly fail-open: unit tests passing `{}` or a mock DB without CDS entities
 * skip silently without altering core SPARQL output.
 */
async function hydrateFromDb(db, nodesById, edges) {
  if (!db || typeof db.run !== 'function') return;

  let cds;
  try {
    const mod = await import('@sap/cds');
    cds = mod.default || mod;
  } catch {
    return;
  }
  if (!cds || typeof cds.entities !== 'function') return;
  const SELECT = cds.ql?.SELECT || globalThis.SELECT;
  if (!SELECT) return;

  const coreEntities = cds.entities('com.sap.developers.ims') || {};
  const {
    TopicClusters, KgCommunity, Concepts, ConceptAliases, NamingEntries,
    Tutorials, Missions, Groups, Tags, Categories,
  } = coreEntities;
  if (
    !Concepts && !TopicClusters && !Tutorials && !Missions
    && !Groups && !Tags && !Categories
  ) {
    return;
  }

  // 1. Cluster memberships (ACTIVE, non-hidden TopicClusters only; concept/tutorial rows only)
  const directClusterById = new Map();
  if (TopicClusters && KgCommunity) {
    try {
      const [clusters, members] = await Promise.all([
        db.run(
          SELECT.from(TopicClusters)
            .columns('fingerprint', 'slug')
            .where({ status: 'ACTIVE', hidden: false }),
        ),
        db.run(
          SELECT.from(KgCommunity)
            .columns('communityFingerprint', 'slug', 'vertexType')
            .where({ vertexType: { in: ['concept', 'tutorial'] } }),
        ),
      ]);
      const slugByFp = new Map((clusters || []).map((c) => [c.fingerprint, c.slug]));
      for (const m of members || []) {
        const clusterSlug = slugByFp.get(m.communityFingerprint);
        if (!clusterSlug || !m.slug) continue;
        const mSlug = String(m.slug).toLowerCase();
        const nodeId = m.vertexType === 'concept' ? `c:${mSlug}`
          : m.vertexType === 'tutorial' ? `t:${mSlug}` : null;
        if (!nodeId) continue;
        const node = nodesById.get(nodeId);
        if (node) {
          node.cluster = clusterSlug;
          directClusterById.set(nodeId, clusterSlug);
        }
      }
    } catch {
      /* fail-open: clusters remain unset */
    }
  }

  // Deterministic, non-cascading cluster propagation for layout seeding:
  // Only propagate from nodes with a REAL KgCommunity membership (`directClusterById`)
  // onto unclustered non-hub nodes (never tags, products, categories, tracks, or speakers),
  // using a majority vote with lexicographical slug tie-break so edge order never matters.
  const HUB_TYPES = new Set(['tag', 'product', 'category', 'teched-track', 'teched-speaker']);
  if (directClusterById.size > 0) {
    const votesByNodeId = new Map(); // nodeId -> Map<clusterSlug, count>
    const castVote = (targetId, clusterSlug) => {
      const target = nodesById.get(targetId);
      if (!target || directClusterById.has(targetId) || HUB_TYPES.has(target.type)) return;
      let counts = votesByNodeId.get(targetId);
      if (!counts) {
        counts = new Map();
        votesByNodeId.set(targetId, counts);
      }
      counts.set(clusterSlug, (counts.get(clusterSlug) || 0) + 1);
    };

    for (const e of edges) {
      const sDirect = directClusterById.get(e.s);
      const oDirect = directClusterById.get(e.o);
      if (sDirect && !oDirect) castVote(e.o, sDirect);
      if (oDirect && !sDirect) castVote(e.s, oDirect);
    }

    for (const [nodeId, counts] of votesByNodeId.entries()) {
      let bestSlug = null;
      let bestCount = -1;
      for (const [clSlug, cnt] of counts.entries()) {
        if (cnt > bestCount || (cnt === bestCount && (bestSlug === null || clSlug < bestSlug))) {
          bestSlug = clSlug;
          bestCount = cnt;
        }
      }
      if (bestSlug) {
        const node = nodesById.get(nodeId);
        if (node) node.cluster = bestSlug;
      }
    }
  }

  // 2. Public Concept aliases (ACTIVE concepts only; strictly public-safe Naming Center columns)
  if (Concepts && (ConceptAliases || NamingEntries)) {
    try {
      const activeConcepts = (await db.run(
        SELECT.from(Concepts).columns('ID', 'slug', 'name').where({ status: 'ACTIVE' }),
      )) || [];
      const slugById = new Map();
      for (const c of activeConcepts) {
        if (!c.slug) continue;
        const lower = String(c.slug).toLowerCase();
        slugById.set(c.ID, lower);
        const node = nodesById.get(`c:${lower}`);
        if (node && c.name && node.label === node.slug) {
          node.label = c.name;
        }
      }

      const aliasMap = new Map(); // conceptSlug -> Set<string>
      const addAlias = (cSlug, val) => {
        if (!cSlug || typeof val !== 'string') return;
        const trimmed = val.trim();
        if (!trimmed) return;
        let set = aliasMap.get(cSlug);
        if (!set) {
          set = new Set();
          aliasMap.set(cSlug, set);
        }
        set.add(trimmed);
      };

      if (ConceptAliases) {
        const aliasRows = (await db.run(
          SELECT.from(ConceptAliases).columns('concept_ID', 'alias'),
        )) || [];
        for (const a of aliasRows) {
          const cSlug = slugById.get(a.concept_ID);
          if (cSlug) addAlias(cSlug, a.alias);
        }
      }

      if (NamingEntries) {
        const isHanaDb = db?.kind === 'hana'
          || db?.options?.kind === 'hana'
          || db?.constructor?.name === 'HANAService';
        let namingRows = [];
        if (isHanaDb) {
          namingRows = (await db.run(
            `SELECT "CONCEPT_ID" AS "concept_ID", "CANONICALNAME" AS "canonicalName",
                    "APPROVEDABBREVIATION" AS "approvedAbbreviation",
                    TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 4000)) AS "formerlyKnownAs"
             FROM "COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES"
             WHERE "CONCEPT_ID" IS NOT NULL AND ("STATUS" IS NULL OR "STATUS" = 'Approved')`,
          )) || [];
        } else {
          namingRows = (await db.run(
            SELECT.from(NamingEntries)
              .columns('concept_ID', 'canonicalName', 'approvedAbbreviation', 'formerlyKnownAs')
              .where`concept_ID is not null and (status is null or status = 'Approved')`,
          )) || [];
        }
        for (const n of namingRows) {
          const cSlug = slugById.get(n.concept_ID);
          if (!cSlug) continue;
          addAlias(cSlug, n.approvedAbbreviation);
          if (n.canonicalName) addAlias(cSlug, n.canonicalName);
          for (const prev of parseJsonStringArraySafe(n.formerlyKnownAs)) {
            addAlias(cSlug, prev);
          }
        }
      }

      for (const [cSlug, set] of aliasMap.entries()) {
        const node = nodesById.get(`c:${cSlug}`);
        if (!node) continue;
        // Drop exact duplicates of node.label to keep payload compact
        const list = [...set].filter((a) => a.toLowerCase() !== String(node.label).toLowerCase());
        if (list.length > 0) node.aliases = list.slice(0, 12);
      }
    } catch {
      /* fail-open: aliases remain unset */
    }
  }

  // 3. Public display labels for Tutorials, Missions, Groups, Tags, Products, and Categories
  //    when SPARQL triples carry no kg:name/kg:title/rdfs:label literal (#3497 live-DEV fix).
  //    Strictly fail-open: both synchronous and async DB errors are caught so /graph/explore-data
  //    never fails due to label hydration.
  try {
    const safeDecode = (s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    };

    let needsTutorial = false;
    let needsMission = false;
    let needsGroup = false;
    let needsTag = false;
    let needsCategory = false;
    for (const node of nodesById.values()) {
      if (node.label !== node.slug) continue;
      if (node.type === 'tutorial') needsTutorial = true;
      else if (node.type === 'mission') needsMission = true;
      else if (node.type === 'group') needsGroup = true;
      else if (node.type === 'tag' || node.type === 'product') needsTag = true;
      else if (node.type === 'category') needsCategory = true;
    }

    const labelTasks = [];
    let tutorialTitles = null;
    let missionTitles = null;
    let groupTitles = null;
    let tagLabels = null;
    let categoryLabels = null;

    if (needsTutorial && Tutorials) {
      labelTasks.push(
        (async () => {
          const rows = await db.run(
            SELECT.from(Tutorials).columns('slug', 'title', 'visibility').where({ status: 'ACTIVE' }),
          );
          tutorialTitles = new Map();
          for (const r of rows || []) {
            if (r.visibility && r.visibility !== 'LISTED') continue;
            if (r.slug && r.title) tutorialTitles.set(String(r.slug).toLowerCase(), r.title);
          }
        })().catch(() => {}),
      );
    }
    if (needsMission && Missions) {
      labelTasks.push(
        (async () => {
          const rows = await db.run(
            SELECT.from(Missions).columns('slug', 'title').where({ status: 'ACTIVE', published: true }),
          );
          missionTitles = new Map();
          for (const r of rows || []) {
            if (r.slug && r.title) missionTitles.set(String(r.slug).toLowerCase(), r.title);
          }
        })().catch(() => {}),
      );
    }
    if (needsGroup && Groups) {
      labelTasks.push(
        (async () => {
          const rows = await db.run(
            SELECT.from(Groups).columns('slug', 'title').where({ status: 'ACTIVE', published: true }),
          );
          groupTitles = new Map();
          for (const r of rows || []) {
            if (r.slug && r.title) groupTitles.set(String(r.slug).toLowerCase(), r.title);
          }
        })().catch(() => {}),
      );
    }
    if (needsTag && Tags) {
      labelTasks.push(
        (async () => {
          const rows = await db.run(SELECT.from(Tags).columns('name', 'label'));
          tagLabels = new Map();
          for (const r of rows || []) {
            if (r.name && r.label) tagLabels.set(String(r.name).toLowerCase(), r.label);
          }
        })().catch(() => {}),
      );
    }
    if (needsCategory && Categories) {
      labelTasks.push(
        (async () => {
          const rows = await db.run(SELECT.from(Categories).columns('slug', 'label'));
          categoryLabels = new Map();
          for (const r of rows || []) {
            if (r.slug && r.label) categoryLabels.set(String(r.slug).toLowerCase(), r.label);
          }
        })().catch(() => {}),
      );
    }

    if (labelTasks.length > 0) {
      await Promise.all(labelTasks);
    }

    for (const node of nodesById.values()) {
      if (node.label !== node.slug) continue;
      const lowerSlug = String(node.slug).toLowerCase();
      if (node.type === 'tutorial' && tutorialTitles?.has(lowerSlug)) {
        node.label = tutorialTitles.get(lowerSlug);
      } else if (node.type === 'mission' && missionTitles?.has(lowerSlug)) {
        node.label = missionTitles.get(lowerSlug);
      } else if (node.type === 'group' && groupTitles?.has(lowerSlug)) {
        node.label = groupTitles.get(lowerSlug);
      } else if (node.type === 'product') {
        // Projection derives product slugs by stripping `software-product>` from Tags.name
        const decoded = safeDecode(node.slug);
        const decodedLower = decoded.toLowerCase();
        const fromDb = tagLabels?.get(`software-product>${decodedLower}`)
          || tagLabels?.get(`software-product>${lowerSlug}`)
          || tagLabels?.get(decodedLower)
          || tagLabels?.get(lowerSlug);
        if (fromDb) node.label = fromDb;
        else if (decoded !== node.slug) node.label = decoded;
      } else if (node.type === 'tag') {
        const decoded = safeDecode(node.slug);
        const fromDb = tagLabels?.get(decoded.toLowerCase()) || tagLabels?.get(lowerSlug);
        if (fromDb) node.label = fromDb;
        else if (decoded !== node.slug) node.label = decoded;
      } else if (node.type === 'category') {
        const decoded = safeDecode(node.slug);
        const fromDb = categoryLabels?.get(decoded.toLowerCase()) || categoryLabels?.get(lowerSlug);
        if (fromDb) node.label = fromDb;
        else if (decoded !== node.slug) node.label = decoded;
      }
    }
  } catch {
    /* fail-open: keep SPARQL labels / slugs */
  }
}

/**
 * Build the /graph/explore-data payload. Dispatches to EXPLORE_GRAPH_BULK
 * via kgQuery() and assembles a deduped {nodes, edges, generatedAt, droppedBindings} shape.
 *
 * @param {object} db — CAP db service (from cds.connect.to('db')).
 * @param {object} [opts]
 * @param {string} [opts.overrideGraphIri] — when set, query against this
 *   graph instead of the production default. Used by hybrid tests.
 * @param {{ tutorialRank?: Map<string,number>, conceptRank?: Map<string,number> }} [opts.rankMaps]
 *   — optional per-slug PageRank maps (from ConceptRank/TutorialRank sidecars,
 *   injected by the Express wrapper).
 * @returns {Promise<{nodes: Array, edges: Array, generatedAt: string, droppedBindings: number}>}
 */
export async function buildExplorePayload(db, opts = {}) {
  const { overrideGraphIri } = opts;
  const { response } = await kgQuery({
    db,
    queryName: 'EXPLORE_GRAPH_BULK',
    params: {},
    overrideGraphIri,
  });

  // Off-heap streaming Rust SPARQL JSON parser (@sap-tutorials/cap-native) avoids
  // V8 JSON.parse() materializing a >1 GB intermediate bindings DOM on large graphs.
  let nodesById;
  let edges;
  let droppedBindings;
  const nativeMod = getNativeExploreParser();
  if (nativeMod && typeof response === 'string' && response.length > 0) {
    const nativeOut = nativeMod.parseSparqlExploreGraph(response, KG_PREFIX, IRI_SEGMENTS_LIST);
    nodesById = new Map();
    for (const node of nativeOut.nodes || []) {
      nodesById.set(node.id, node);
    }
    edges = nativeOut.edges || [];
    droppedBindings = nativeOut.droppedBindings || 0;
  } else {
    ({ nodesById, edges, droppedBindings } = parseExploreBindingsJs(response));
  }

  // Stamp optional per-node rank (PageRank, normalized 0–1) when the caller
  // supplies rank maps (#2517).
  const rankMaps = opts.rankMaps;
  if (rankMaps && (rankMaps.tutorialRank?.size || rankMaps.conceptRank?.size)) {
    const maxOf = (m) => { let mx = 0; for (const v of m.values()) if (v > mx) mx = v; return mx || 1; };
    const tMax = maxOf(rankMaps.tutorialRank ?? new Map());
    const cMax = maxOf(rankMaps.conceptRank ?? new Map());
    for (const node of nodesById.values()) {
      const src = node.type === 'tutorial' ? rankMaps.tutorialRank
        : node.type === 'concept' ? rankMaps.conceptRank : null;
      if (!src) continue;
      const raw = src.get(node.slug);
      if (raw == null) continue;
      node.rank = raw / (node.type === 'tutorial' ? tMax : cMax);
    }
  }

  // Hydrate additive cluster memberships + public concept aliases from DB (fail-open).
  await hydrateFromDb(db, nodesById, edges);

  return {
    nodes: Array.from(nodesById.values()),
    edges,
    generatedAt: new Date().toISOString(),
    droppedBindings,
  };
}
