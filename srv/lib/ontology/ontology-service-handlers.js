// srv/lib/ontology/ontology-service-handlers.js
// CAP service handler registration for the Ontology Viewer & Editor (#3473).
// Registered from srv/knowledge-graph-service.js to keep KnowledgeGraphService modular.

import { createHash } from 'node:crypto';
import cds from '@sap/cds';
import {
  NS,
  DEFAULT_PREFIXES,
  PORTAL_ABOX_GRAPH_IRI,
  IRI_RE,
  parseTurtleToModel,
  serializeTurtle,
  serializeNTriples,
  computeModelStats,
  validateOntology,
  guardPublicSparql,
  SparqlGuardError,
} from './core.js';
import { seedPortalOntology } from './seed-portal-ontology.js';
import {
  kgGraphClear,
  kgGraphInsert,
  kgOntologySparql,
  ALLOWED_ONTOLOGY_ACCEPT_MIMES,
} from '../kg-sparql-client.js';
import { BOOTSTRAP_TRIPLE } from '../kg-graph-rebuild.js';
import { createIpRateLimiter, IpRateLimitError } from '../ip-rate-limit.js';

const NAMESPACE = 'com.sap.developers.ims';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]?$/;
const NT_BATCH_SIZE = 2000;
const PUBLIC_SPARQL_TIMEOUT_MS = 5_000;
const ADMIN_SPARQL_TIMEOUT_MS = 30_000;
const BUNDLE_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Strictly non-PII domain entities allowed for HANA relational-to-KG mapping
 * introspection and SQLite local previewClassInstances fallback.
 * NEVER includes Users, TaskRecords, PersonalAccessTokens, UserIdentities, etc.
 */
export const ALLOWED_CDS_MAPPING_ENTITIES = Object.freeze(new Set([
  'com.sap.developers.ims.Tutorials',
  'com.sap.developers.ims.Concepts',
  'com.sap.developers.ims.ConceptAliases',
  'com.sap.developers.ims.ConceptEdges',
  'com.sap.developers.ims.TutorialConceptLinks',
  'com.sap.developers.ims.Missions',
  'com.sap.developers.ims.Groups',
  'com.sap.developers.ims.Tags',
  'com.sap.developers.ims.Categories',
  'com.sap.developers.ims.NamingEntries',
  'com.sap.developers.ims.external.LearningJourneys',
  'com.sap.developers.ims.external.LearningJourneyConceptLinks',
  'com.sap.developers.ims.external.LearningJourneyPrerequisites',
  'com.sap.developers.ims.external.BlogPosts',
  'com.sap.developers.ims.external.BlogPostConceptLinks',
  'com.sap.developers.ims.external.DiscoveryMissions',
  'com.sap.developers.ims.external.DiscoveryMissionConceptLinks',
  'com.sap.developers.ims.external.Videos',
  'com.sap.developers.ims.external.VideoConceptLinks',
  'com.sap.developers.ims.external.ApiDocs',
  'com.sap.developers.ims.external.ApiDocConceptLinks',
  'com.sap.developers.ims.external.Samples',
  'com.sap.developers.ims.external.SampleConceptLinks',
  'com.sap.developers.ims.external.HelpDocs',
  'com.sap.developers.ims.external.HelpDocConceptLinks',
  'com.sap.developers.ims.external.CommunityEvents',
  'com.sap.developers.ims.external.CommunityEventConceptLinks',
  'com.sap.developers.ims.external.DevtoberfestSessions',
  'com.sap.developers.ims.external.DevtoberfestSessionConceptLinks',
  'com.sap.developers.ims.external.TechEdSessions',
  'com.sap.developers.ims.external.TechEdSpeakers',
  'com.sap.developers.ims.external.TechEdTracks',
  'com.sap.developers.ims.external.TechEdSessionSpeakers',
  'com.sap.developers.ims.external.TechEdSessionConceptLinks',
]));

/**
 * Author/admin-only NamingEntries columns (#3384 / #3480 visibility boundary)
 * plus internal vector/LOB columns that must never be surfaced in public mapping
 * introspection or anonymous previews.
 */
export const EXCLUDED_NAMING_COLUMNS = Object.freeze(new Set([
  'brandUrl',
  'ppmsNumber',
  'usageGuidance',
  'usageNotes',
  'namingHistory',
  'incorrectTermsRaw',
  'translatable',
  'translationNote',
  'onPriceList',
  'embedding',
  'embeddingVec',
  'contentHash',
  'ingestBatch',
]));

const EXCLUDED_INTERNAL_COLUMNS = Object.freeze(new Set([
  'embedding',
  'embeddingVec',
]));

const SPARQL_UPDATE_RE = /^\s*(?:(?:BASE|PREFIX)\s+[^\n]*\n\s*)*(INSERT|DELETE|CLEAR|DROP|CREATE|LOAD|COPY|MOVE|ADD|WITH)\b/i;

function isHanaDb(db) {
  return Boolean(
    db && (
      db.kind === 'hana' ||
      db.options?.kind === 'hana' ||
      db.constructor?.name === 'HANAService'
    )
  );
}

function isOntologyAdmin(req) {
  return Boolean(
    req?.user?.is?.('KnowledgeGraph.Admin') ||
    req?.user?.is?.('Admin')
  );
}

function resolveClientIp(req) {
  const httpReq = req?._?.req;
  if (!httpReq) return req?.user?.id || 'local';
  const xff = String(httpReq.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return xff.length ? xff[0] : (httpReq.ip || 'unknown');
}

function parseSparqlJsonBindings(jsonStr) {
  const parsed = JSON.parse(jsonStr || '{}');
  if (typeof parsed.boolean === 'boolean') {
    return {
      columns: ['result'],
      rows: [JSON.stringify([String(parsed.boolean)])],
    };
  }
  const vars = Array.isArray(parsed?.head?.vars) ? parsed.head.vars : [];
  const bindings = Array.isArray(parsed?.results?.bindings) ? parsed.results.bindings : [];
  const rows = bindings.map((b) =>
    JSON.stringify(vars.map((v) => (b?.[v]?.value != null ? String(b[v].value) : '')))
  );
  return { columns: vars, rows };
}

/**
 * Sync canonical N-Triples to a HANA KGE TBox named graph using the proven
 * BOOTSTRAP_TRIPLE → CLEAR GRAPH → batched INSERT DATA pattern (never DDL).
 */
async function syncTboxToHanaKge({ db, graphIri, store, log }) {
  if (!isHanaDb(db)) {
    return { synced: false, reason: 'non-hana-db' };
  }
  const nt = serializeNTriples(store);
  const lines = nt ? nt.split('\n').filter(Boolean) : [];

  // 1) Bootstrap triple guarantees named graph exists before CLEAR GRAPH
  await kgGraphInsert({ db, graphIri, triples: BOOTSTRAP_TRIPLE });
  // 2) Clear prior TBox triples
  await kgGraphClear({ db, graphIri });
  // 3) Insert fresh N-Triples in bounded batches
  for (let i = 0; i < lines.length; i += NT_BATCH_SIZE) {
    const batch = lines.slice(i, i + NT_BATCH_SIZE).join('\n');
    await kgGraphInsert({ db, graphIri, triples: batch });
  }
  log?.info?.(`[ontology] synced ${lines.length} triples to HANA KGE <${graphIri}>`);
  return { synced: true, tripleCount: lines.length };
}

function validateJsonString(val, fieldName, fallback) {
  if (val == null || val === '') return fallback;
  if (typeof val !== 'string') throw new TypeError(`${fieldName} must be a JSON string`);
  JSON.parse(val);
  return val;
}

function toHanaTableName(cdsEntityName) {
  return String(cdsEntityName || '').replace(/\./g, '_').toUpperCase();
}

/**
 * Register all Ontology Studio functions and actions on KnowledgeGraphService.
 */
export function registerOntologyHandlers(srv, { db, log, audit }) {
  const publicSparqlLimiter = createIpRateLimiter({ windowMs: 60_000, max: 30 });

  // Local in-memory bundle cache (paired with cds-caching when available).
  const localBundleCache = new Map();
  let cdsCachePromise = null;
  async function getCdsCache() {
    if (!cdsCachePromise) {
      cdsCachePromise = cds.connect.to('caching').catch(() => null);
    }
    return cdsCachePromise;
  }

  async function getCachedBundle(slug) {
    const key = `ontology:bundle:${slug}`;
    const cache = await getCdsCache();
    if (cache && typeof cache.get === 'function') {
      try {
        const hit = await cache.get(key);
        if (hit) return hit;
      } catch {
        // fail-open to local cache
      }
    }
    const entry = localBundleCache.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry.value;
    return null;
  }

  async function setCachedBundle(slug, bundle) {
    const key = `ontology:bundle:${slug}`;
    localBundleCache.set(key, { value: bundle, expiresAt: Date.now() + BUNDLE_CACHE_TTL_MS });
    const cache = await getCdsCache();
    if (cache && typeof cache.set === 'function') {
      try {
        await cache.set(key, bundle, { ttl: BUNDLE_CACHE_TTL_MS });
      } catch {
        // fail-open
      }
    }
  }

  async function bustBundleCache(slug) {
    const key = `ontology:bundle:${slug}`;
    localBundleCache.delete(key);
    const cache = await getCdsCache();
    if (cache && typeof cache.delete === 'function') {
      try {
        await cache.delete(key);
      } catch {
        // fail-open
      }
    }
  }

  async function ensureSeeded() {
    try {
      await seedPortalOntology(db);
    } catch (err) {
      log.warn(`[ontology] lazy cold-start seed failed: ${err?.message || err}`);
    }
  }

  function entities() {
    return cds.entities(NAMESPACE);
  }

  async function findWorkspaceOrReject(req, slug, { requirePublicIfAnon = true } = {}) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!cleanSlug || !SLUG_RE.test(cleanSlug)) {
      return req.reject(400, `Invalid ontology workspace slug: ${String(slug || '')}`);
    }
    await ensureSeeded();
    const { OntologyWorkspaces } = entities();
    const ws = await db.run(
      SELECT.one.from(OntologyWorkspaces)
        .columns(
          'ID', 'slug', 'title', 'description', 'ontologyIri',
          'tboxGraphIri', 'aboxGraphIri', 'defaultPrefix', 'defaultNamespace',
          'prefixesJson', 'isSystemSeeded', 'isPublic', 'currentRevision',
          'classCount', 'propertyCount', 'tripleCount', 'validationErrors',
          'createdAt', 'modifiedAt',
        )
        .where({ slug: cleanSlug })
    );
    if (!ws) {
      return req.reject(404, `Ontology workspace '${cleanSlug}' not found`);
    }
    if (requirePublicIfAnon && !ws.isPublic && !isOntologyAdmin(req)) {
      return req.reject(404, `Ontology workspace '${cleanSlug}' not found`);
    }
    return ws;
  }

  // ─── 1. ontologySession (PUBLIC) ───────────────────────────────────────
  srv.on('ontologySession', async (req) => {
    const uid = req.user?.id;
    const isAnon = !uid || uid === 'anonymous';
    if (isAnon) {
      return {
        authenticated: false,
        canEditOntology: false,
        userId: null,
      };
    }
    return {
      authenticated: true,
      canEditOntology: isOntologyAdmin(req),
      userId: uid,
    };
  });

  // ─── 2. listOntologies (PUBLIC, private drafts only for admins) ────────
  srv.on('listOntologies', async (req) => {
    await ensureSeeded();
    const { OntologyWorkspaces } = entities();
    const admin = isOntologyAdmin(req);
    const q = SELECT.from(OntologyWorkspaces)
      .columns(
        'ID', 'slug', 'title', 'description', 'ontologyIri',
        'tboxGraphIri', 'aboxGraphIri', 'defaultPrefix', 'defaultNamespace',
        'isSystemSeeded', 'isPublic', 'currentRevision',
        'classCount', 'propertyCount', 'tripleCount', 'validationErrors',
        'modifiedAt',
      )
      .orderBy('isSystemSeeded desc', 'slug asc');
    if (!admin) {
      q.where({ isPublic: true });
    }
    return (await db.run(q)) || [];
  });

  // ─── 3. getOntologyBundle (PUBLIC for isPublic workspaces) ─────────────
  srv.on('getOntologyBundle', async (req) => {
    const slug = String(req.data?.slug || 'core').trim().toLowerCase();
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: true });
    if (!ws || !ws.ID) return;

    const cached = await getCachedBundle(ws.slug);
    if (cached && cached.workspace?.currentRevision === ws.currentRevision) {
      return cached;
    }

    const { OntologyRevisions, OntologyDiagrams, OntologyTableMappings } = entities();
    const latestRev = await db.run(
      SELECT.one.from(OntologyRevisions)
        .columns('ID', 'revisionNumber', 'turtleSource', 'commitMessage', 'contentHash', 'tripleCount', 'createdAt', 'createdBy')
        .where({ workspace_ID: ws.ID })
        .orderBy('revisionNumber desc')
    );

    const diagrams = (await db.run(
      SELECT.from(OntologyDiagrams)
        .columns('ID', 'lensKey', 'name', 'description', 'sortOrder', 'isDefault', 'layoutAlgorithm', 'positionsJson', 'viewportJson')
        .where({ workspace_ID: ws.ID })
        .orderBy('sortOrder asc', 'name asc')
    )) || [];

    const tableMappings = (await db.run(
      SELECT.from(OntologyTableMappings)
        .columns(
          'ID', 'subjectClassIri', 'predicateIri', 'mappingKind',
          'cdsEntityName', 'hanaTableName', 'keyColumn', 'valueColumn',
          'uriTemplate', 'projectionModule', 'notes',
        )
        .where({ workspace_ID: ws.ID })
        .orderBy('subjectClassIri asc', 'mappingKind asc')
    )) || [];

    const bundle = {
      workspace: ws,
      revisionNumber: latestRev?.revisionNumber ?? ws.currentRevision ?? 1,
      turtleSource: latestRev?.turtleSource ?? '',
      commitMessage: latestRev?.commitMessage ?? '',
      contentHash: latestRev?.contentHash ?? '',
      diagrams,
      tableMappings,
    };

    await setCachedBundle(ws.slug, bundle);
    return bundle;
  });

  // ─── 4. previewClassInstances (PUBLIC, capped <= 25, SQLite fallback) ──
  srv.on('previewClassInstances', async (req) => {
    const { slug = 'core', classIri, limit } = req.data || {};
    if (typeof classIri !== 'string' || !IRI_RE.test(classIri)) {
      return req.reject(400, 'Valid classIri is required');
    }
    const cap = Math.min(Math.max(1, Number.parseInt(limit, 10) || 15), 25);
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: true });
    if (!ws || !ws.ID) return;

    const aboxGraph = ws.aboxGraphIri || PORTAL_ABOX_GRAPH_IRI;
    const admin = isOntologyAdmin(req);

    // HANA KGE path
    if (isHanaDb(db) && IRI_RE.test(aboxGraph)) {
      try {
        const sparql = `SELECT DISTINCT ?instance ?label ?altLabel WHERE {
  GRAPH <${aboxGraph}> {
    ?instance a <${classIri}> .
    OPTIONAL { ?instance <http://www.w3.org/2000/01/rdf-schema#label> ?rdfsLabel }
    OPTIONAL { ?instance <https://developers.sap.com/kg/name> ?kgName }
    OPTIONAL { ?instance <https://developers.sap.com/kg/title> ?kgTitle }
    BIND(COALESCE(?rdfsLabel, ?kgName, ?kgTitle) AS ?label)
    OPTIONAL { ?instance <https://developers.sap.com/kg/altLabel> ?altLabel }
  }
} LIMIT ${cap * 3}`;
        const res = await kgOntologySparql({
          db,
          sparql,
          acceptMime: 'application/sparql-results+json',
          isUpdate: false,
          timeoutMs: PUBLIC_SPARQL_TIMEOUT_MS,
        });
        const parsed = JSON.parse(res.response || '{}');
        const bindings = Array.isArray(parsed?.results?.bindings) ? parsed.results.bindings : [];
        const byIri = new Map();
        for (const b of bindings) {
          const instIri = b?.instance?.value;
          if (!instIri) continue;
          if (!byIri.has(instIri)) {
            if (byIri.size >= cap) continue;
            const slugPart = instIri.slice(instIri.lastIndexOf('/') + 1);
            byIri.set(instIri, {
              iri: instIri,
              slug: decodeURIComponent(slugPart),
              label: b?.label?.value || decodeURIComponent(slugPart),
              altLabels: [],
              governanceBadge: null,
            });
          }
          const alt = b?.altLabel?.value;
          if (alt) {
            const entry = byIri.get(instIri);
            if (!entry.altLabels.includes(alt)) entry.altLabels.push(alt);
          }
        }
        const items = [...byIri.values()];
        if (items.length > 0) {
          if (classIri === `${NS.KG}Concept`) {
            await enrichConceptPreviewGovernance(db, items, { includeAdminFields: admin });
          }
          return {
            classIri,
            source: 'hana-kge',
            totalReturned: items.length,
            items,
          };
        }
      } catch (err) {
        log.warn(`[ontology] previewClassInstances KGE query failed, falling back to CDS: ${err?.message || err}`);
      }
    }

    // CDS QL fallback (used on SQLite local dev and as KGE fail-open)
    const { OntologyTableMappings } = entities();
    const mapping = await db.run(
      SELECT.one.from(OntologyTableMappings)
        .where({ workspace_ID: ws.ID, subjectClassIri: classIri, mappingKind: 'PRIMARY_TABLE' })
    );

    if (!mapping || !ALLOWED_CDS_MAPPING_ENTITIES.has(mapping.cdsEntityName)) {
      return {
        classIri,
        source: 'cds-fallback',
        totalReturned: 0,
        items: [],
      };
    }

    const targetEntity = cds.model?.definitions?.[mapping.cdsEntityName]
      ? mapping.cdsEntityName
      : null;
    if (!targetEntity) {
      return { classIri, source: 'cds-fallback', totalReturned: 0, items: [] };
    }

    const def = cds.model.definitions[targetEntity];
    const elements = def.elements || {};
    const slugField = elements.slug ? 'slug' : (elements.name ? 'name' : 'ID');
    const labelField = elements.title ? 'title' : (elements.name ? 'name' : (elements.label ? 'label' : slugField));
    const cols = [...new Set(['ID', slugField, labelField].filter((c) => Boolean(elements[c])))];

    const q = SELECT.from(targetEntity).columns(...cols).limit(cap);
    if (mapping.cdsEntityName === 'com.sap.developers.ims.Concepts' && elements.status) {
      q.where({ status: 'ACTIVE' });
    }
    const rows = (await db.run(q)) || [];

    const items = rows.map((r) => {
      const sVal = String(r[slugField] ?? r.ID ?? '');
      const iri = mapping.uriTemplate
        ? mapping.uriTemplate.replace(/\{[^}]+\}/, encodeURIComponent(sVal))
        : `${NS.KG}instance/${encodeURIComponent(sVal)}`;
      return {
        iri,
        slug: sVal,
        label: String(r[labelField] ?? sVal),
        altLabels: [],
        governanceBadge: null,
      };
    });

    if (classIri === `${NS.KG}Concept` && items.length > 0) {
      await enrichConceptPreviewGovernance(db, items, { includeAdminFields: admin });
    }

    return {
      classIri,
      source: 'cds-fallback',
      totalReturned: items.length,
      items,
    };
  });

  /**
   * Enrich kg:Concept sample instances with public-safe Naming Center metadata
   * (and admin-only status badge when authenticated as KnowledgeGraph.Admin).
   * Never exposes author-only columns (`usageGuidance`, `brandUrl`, `ppmsNumber`, etc.).
   */
  async function enrichConceptPreviewGovernance(dbConn, items, { includeAdminFields = false } = {}) {
    try {
      const { Concepts, ConceptAliases, NamingEntries } = entities();
      if (!Concepts) return;
      const slugs = items.map((i) => i.slug).filter(Boolean);
      if (slugs.length === 0) return;

      const conceptRows = (await dbConn.run(
        SELECT.from(Concepts).columns('ID', 'slug').where({ slug: { in: slugs } })
      )) || [];
      const idBySlug = new Map(conceptRows.map((c) => [c.slug, c.ID]));
      const slugById = new Map(conceptRows.map((c) => [c.ID, c.slug]));
      const ids = [...idBySlug.values()];
      if (ids.length === 0) return;

      if (ConceptAliases) {
        const aliasRows = (await dbConn.run(
          SELECT.from(ConceptAliases).columns('concept_ID', 'alias').where({ concept_ID: { in: ids } })
        )) || [];
        const aliasesBySlug = new Map();
        for (const a of aliasRows) {
          const s = slugById.get(a.concept_ID);
          if (!s || !a.alias) continue;
          if (!aliasesBySlug.has(s)) aliasesBySlug.set(s, []);
          aliasesBySlug.get(s).push(a.alias);
        }
        for (const it of items) {
          for (const al of aliasesBySlug.get(it.slug) || []) {
            if (!it.altLabels.includes(al)) it.altLabels.push(al);
          }
        }
      }

      if (NamingEntries && includeAdminFields) {
        const namingRows = (await dbConn.run(
          SELECT.from(NamingEntries)
            .columns('concept_ID', 'requestId', 'canonicalName', 'nameType', 'productCategory', 'approvedAbbreviation', 'status')
            .where({ concept_ID: { in: ids } })
        )) || [];
        const namingBySlug = new Map();
        for (const n of namingRows) {
          const s = slugById.get(n.concept_ID);
          if (s && !namingBySlug.has(s)) namingBySlug.set(s, n);
        }
        for (const it of items) {
          const n = namingBySlug.get(it.slug);
          if (n) {
            it.governanceBadge = JSON.stringify({
              requestId: n.requestId,
              canonicalName: n.canonicalName,
              nameType: n.nameType,
              productCategory: n.productCategory,
              approvedAbbreviation: n.approvedAbbreviation,
              status: n.status,
            });
          }
        }
      }
    } catch {
      // Fail-open enrichment
    }
  }

  // ─── 5. runPublicOntologySparql (PUBLIC, AST-guarded, rate-limited) ────
  srv.on('runPublicOntologySparql', async (req) => {
    try {
      publicSparqlLimiter.check(resolveClientIp(req));
    } catch (err) {
      if (err instanceof IpRateLimitError) {
        return req.reject(429, `Rate limit exceeded. Retry after ${err.retryAfterSec}s.`);
      }
      throw err;
    }

    const { slug = 'core', query } = req.data || {};
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: true });
    if (!ws || !ws.ID) return;

    let guarded;
    try {
      guarded = guardPublicSparql({
        query,
        tboxGraphIri: ws.tboxGraphIri,
        aboxGraphIri: ws.aboxGraphIri,
        maxLimit: 100,
      });
    } catch (err) {
      if (err instanceof SparqlGuardError) {
        return req.reject(400, err.message);
      }
      throw err;
    }

    const acceptMime = guarded.queryType === 'CONSTRUCT'
      ? 'text/turtle'
      : 'application/sparql-results+json';

    const t0 = Date.now();
    if (!isHanaDb(db)) {
      // Local SQLite dev fallback: return a clean structured response without 500ing
      return {
        queryType: guarded.queryType,
        acceptMime,
        columns: ['info'],
        rows: [
          JSON.stringify([
            'HANA Knowledge Graph Engine is not bound in local SQLite mode; query passed AST guard cleanly.',
          ]),
        ],
        rawResponse: guarded.queryType === 'CONSTRUCT' ? '# HANA KGE not bound in local SQLite mode\n' : null,
        latencyMs: Date.now() - t0,
        limitApplied: guarded.limitApplied,
        rewrittenQuery: guarded.safeQuery,
      };
    }

    try {
      const res = await kgOntologySparql({
        db,
        sparql: guarded.safeQuery,
        acceptMime,
        isUpdate: false,
        timeoutMs: PUBLIC_SPARQL_TIMEOUT_MS,
      });

      if (guarded.queryType === 'CONSTRUCT') {
        return {
          queryType: guarded.queryType,
          acceptMime,
          columns: [],
          rows: [],
          rawResponse: res.response || '',
          latencyMs: res.latencyMs,
          limitApplied: guarded.limitApplied,
          rewrittenQuery: guarded.safeQuery,
        };
      }

      const { columns, rows } = parseSparqlJsonBindings(res.response);
      return {
        queryType: guarded.queryType,
        acceptMime,
        columns,
        rows,
        rawResponse: null,
        latencyMs: res.latencyMs,
        limitApplied: guarded.limitApplied,
        rewrittenQuery: guarded.safeQuery,
      };
    } catch (err) {
      log.warn(`[ontology] runPublicOntologySparql failed: ${err?.message || err}`);
      return req.reject(502, `SPARQL execution failed: ${err?.message || 'unknown error'}`);
    }
  });

  // ─── Admin Helper Guard ────────────────────────────────────────────────
  function assertAdmin(req) {
    if (!isOntologyAdmin(req)) {
      return req.reject(403, 'KnowledgeGraph.Admin role required');
    }
    return null;
  }

  // ─── 6. listOntologyRevisions (ADMIN) ──────────────────────────────────
  srv.on('listOntologyRevisions', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;
    const { slug = 'core', limit } = req.data || {};
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;
    const cap = Math.min(Math.max(1, Number.parseInt(limit, 10) || 25), 100);
    const { OntologyRevisions } = entities();
    return (await db.run(
      SELECT.from(OntologyRevisions)
        .columns('ID', 'revisionNumber', 'commitMessage', 'contentHash', 'tripleCount', 'createdAt', 'createdBy')
        .where({ workspace_ID: ws.ID })
        .orderBy('revisionNumber desc')
        .limit(cap)
    )) || [];
  });

  // ─── 7. saveOntologyRevision (ADMIN) ───────────────────────────────────
  srv.on('saveOntologyRevision', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const { slug, turtleSource, commitMessage, prefixesJson } = req.data || {};
    if (typeof turtleSource !== 'string' || !turtleSource.trim()) {
      return req.reject(400, 'turtleSource is required');
    }
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    const parsed = parseTurtleToModel(turtleSource);
    if (parsed.parseError) {
      return req.reject(400, `Turtle syntax error on line ${parsed.parseError.line}: ${parsed.parseError.message}`);
    }

    let mergedPrefixes = parsed.prefixes || DEFAULT_PREFIXES;
    if (prefixesJson) {
      try {
        const extra = JSON.parse(prefixesJson);
        if (extra && typeof extra === 'object') {
          mergedPrefixes = { ...mergedPrefixes, ...extra };
        }
      } catch {
        return req.reject(400, 'prefixesJson must be valid JSON');
      }
    }

    const canonicalTurtle = serializeTurtle(parsed.store, {
      prefixes: mergedPrefixes,
      headerComments: parsed.headerComments,
    });
    const stats = computeModelStats(parsed.store);
    const validation = validateOntology({
      store: parsed.store,
      prefixes: mergedPrefixes,
      turtleSource: canonicalTurtle,
      defaultNamespace: ws.defaultNamespace || NS.KG,
    });
    const contentHash = createHash('sha256').update(canonicalTurtle, 'utf8').digest('hex');

    const syncResult = await syncTboxToHanaKge({
      db,
      graphIri: ws.tboxGraphIri,
      store: parsed.store,
      log,
    });

    const nextRevision = (ws.currentRevision || 0) + 1;
    const { OntologyWorkspaces, OntologyRevisions } = entities();

    await db.run(
      INSERT.into(OntologyRevisions).entries({
        ID: cds.utils.uuid(),
        workspace_ID: ws.ID,
        revisionNumber: nextRevision,
        turtleSource: canonicalTurtle,
        commitMessage: String(commitMessage || `Revision ${nextRevision}`).slice(0, 500),
        contentHash,
        tripleCount: stats.tripleCount,
      })
    );

    await db.run(
      UPDATE(OntologyWorkspaces)
        .set({
          currentRevision: nextRevision,
          prefixesJson: JSON.stringify(mergedPrefixes).slice(0, 4000),
          classCount: stats.classCount,
          propertyCount: stats.propertyCount,
          tripleCount: stats.tripleCount,
          validationErrors: validation.errors.length,
        })
        .where({ ID: ws.ID })
    );

    await bustBundleCache(ws.slug);
    await audit('OntologySaveRevision', {
      user: req.user?.id ?? 'unknown',
      slug: ws.slug,
      revisionNumber: nextRevision,
      tripleCount: stats.tripleCount,
      validationErrors: validation.errors.length,
      syncedToKge: syncResult.synced,
    });

    return {
      slug: ws.slug,
      revisionNumber: nextRevision,
      contentHash,
      turtleSource: canonicalTurtle,
      classCount: stats.classCount,
      propertyCount: stats.propertyCount,
      tripleCount: stats.tripleCount,
      validationErrors: validation.errors.length,
      syncedToKge: syncResult.synced,
    };
  });

  // ─── 8. rollbackOntologyRevision (ADMIN) ───────────────────────────────
  srv.on('rollbackOntologyRevision', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const { slug, revisionNumber } = req.data || {};
    const revNum = Number.parseInt(revisionNumber, 10);
    if (!Number.isFinite(revNum) || revNum < 1) {
      return req.reject(400, 'Valid positive revisionNumber is required');
    }

    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    const { OntologyWorkspaces, OntologyRevisions } = entities();
    const targetRev = await db.run(
      SELECT.one.from(OntologyRevisions)
        .columns('revisionNumber', 'turtleSource', 'contentHash')
        .where({ workspace_ID: ws.ID, revisionNumber: revNum })
    );
    if (!targetRev) {
      return req.reject(404, `Revision ${revNum} not found for workspace '${ws.slug}'`);
    }

    const parsed = parseTurtleToModel(targetRev.turtleSource);
    const stats = computeModelStats(parsed.store);
    const validation = validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource: targetRev.turtleSource,
      defaultNamespace: ws.defaultNamespace || NS.KG,
    });

    const syncResult = await syncTboxToHanaKge({
      db,
      graphIri: ws.tboxGraphIri,
      store: parsed.store,
      log,
    });

    const nextRevision = (ws.currentRevision || 0) + 1;
    await db.run(
      INSERT.into(OntologyRevisions).entries({
        ID: cds.utils.uuid(),
        workspace_ID: ws.ID,
        revisionNumber: nextRevision,
        turtleSource: targetRev.turtleSource,
        commitMessage: `Rollback to revision ${revNum}`,
        contentHash: targetRev.contentHash,
        tripleCount: stats.tripleCount,
      })
    );

    await db.run(
      UPDATE(OntologyWorkspaces)
        .set({
          currentRevision: nextRevision,
          classCount: stats.classCount,
          propertyCount: stats.propertyCount,
          tripleCount: stats.tripleCount,
          validationErrors: validation.errors.length,
        })
        .where({ ID: ws.ID })
    );

    await bustBundleCache(ws.slug);
    await audit('OntologyRollbackRevision', {
      user: req.user?.id ?? 'unknown',
      slug: ws.slug,
      rolledBackTo: revNum,
      newRevision: nextRevision,
      syncedToKge: syncResult.synced,
    });

    return {
      slug: ws.slug,
      revisionNumber: nextRevision,
      contentHash: targetRev.contentHash,
      turtleSource: targetRev.turtleSource,
      classCount: stats.classCount,
      propertyCount: stats.propertyCount,
      tripleCount: stats.tripleCount,
      validationErrors: validation.errors.length,
      syncedToKge: syncResult.synced,
    };
  });

  // ─── 9. runAdminOntologySparql (ADMIN, full SPARQL 1.1 + TBox sync) ───
  srv.on('runAdminOntologySparql', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const { slug = 'core', query, acceptMime = 'application/sparql-results+json' } = req.data || {};
    if (typeof query !== 'string' || !query.trim()) {
      return req.reject(400, 'query is required');
    }
    if (!ALLOWED_ONTOLOGY_ACCEPT_MIMES.has(acceptMime)) {
      return req.reject(400, `Unsupported acceptMime: ${acceptMime}`);
    }
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    const isUpdate = SPARQL_UPDATE_RE.test(query);
    await audit('OntologyAdminRunSparql', {
      user: req.user?.id ?? 'unknown',
      slug: ws.slug,
      isUpdate,
      acceptMime,
      queryPreview: query.slice(0, 200),
    });

    const t0 = Date.now();
    if (!isHanaDb(db)) {
      return {
        queryType: isUpdate ? 'UPDATE' : 'SELECT',
        acceptMime,
        columns: ['info'],
        rows: [JSON.stringify(['HANA KGE not bound in local SQLite mode'])],
        rawResponse: acceptMime === 'application/sparql-results+json' ? null : '# HANA KGE not bound in local SQLite mode\n',
        latencyMs: Date.now() - t0,
        limitApplied: null,
        rewrittenQuery: query,
      };
    }

    try {
      const res = await kgOntologySparql({
        db,
        sparql: query,
        acceptMime,
        isUpdate,
        timeoutMs: ADMIN_SPARQL_TIMEOUT_MS,
      });

      // Keep CDS OntologyRevisions synchronized when an Admin SPARQL UPDATE mutates the workspace TBox graph.
      if (isUpdate && query.includes(ws.tboxGraphIri)) {
        try {
          const snapshotRes = await kgOntologySparql({
            db,
            sparql: `CONSTRUCT { ?s ?p ?o } WHERE { GRAPH <${ws.tboxGraphIri}> { ?s ?p ?o } }`,
            acceptMime: 'text/turtle',
            isUpdate: false,
            timeoutMs: ADMIN_SPARQL_TIMEOUT_MS,
          });
          const parsedSnap = parseTurtleToModel(snapshotRes.response || '');
          if (!parsedSnap.parseError) {
            const canonical = serializeTurtle(parsedSnap.store, {
              prefixes: ws.prefixesJson ? JSON.parse(ws.prefixesJson) : DEFAULT_PREFIXES,
            });
            const stats = computeModelStats(parsedSnap.store);
            const validation = validateOntology({ store: parsedSnap.store, turtleSource: canonical });
            const nextRev = (ws.currentRevision || 0) + 1;
            const { OntologyWorkspaces, OntologyRevisions } = entities();
            await db.run(
              INSERT.into(OntologyRevisions).entries({
                ID: cds.utils.uuid(),
                workspace_ID: ws.ID,
                revisionNumber: nextRev,
                turtleSource: canonical,
                commitMessage: 'Synced after Admin SPARQL UPDATE',
                contentHash: createHash('sha256').update(canonical, 'utf8').digest('hex'),
                tripleCount: stats.tripleCount,
              })
            );
            await db.run(
              UPDATE(OntologyWorkspaces)
                .set({
                  currentRevision: nextRev,
                  classCount: stats.classCount,
                  propertyCount: stats.propertyCount,
                  tripleCount: stats.tripleCount,
                  validationErrors: validation.errors.length,
                })
                .where({ ID: ws.ID })
            );
            await bustBundleCache(ws.slug);
          }
        } catch (syncErr) {
          log.warn(`[ontology] post-UPDATE TBox snapshot sync failed: ${syncErr?.message || syncErr}`);
        }
      }

      if (acceptMime === 'application/sparql-results+json' && !isUpdate) {
        const { columns, rows } = parseSparqlJsonBindings(res.response);
        return {
          queryType: 'SELECT',
          acceptMime,
          columns,
          rows,
          rawResponse: null,
          latencyMs: res.latencyMs,
          limitApplied: null,
          rewrittenQuery: query,
        };
      }

      return {
        queryType: isUpdate ? 'UPDATE' : 'CONSTRUCT',
        acceptMime,
        columns: [],
        rows: [],
        rawResponse: res.response || '',
        latencyMs: res.latencyMs,
        limitApplied: null,
        rewrittenQuery: query,
      };
    } catch (err) {
      log.warn(`[ontology] runAdminOntologySparql failed: ${err?.message || err}`);
      return req.reject(502, `Admin SPARQL execution failed: ${err?.message || 'unknown error'}`);
    }
  });

  // ─── 10. createOntologyWorkspace (ADMIN) ───────────────────────────────
  srv.on('createOntologyWorkspace', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const { slug, title, description = '', isPublic = false, cloneFromSlug = null } = req.data || {};
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!cleanSlug || !SLUG_RE.test(cleanSlug)) {
      return req.reject(400, 'Workspace slug must be lowercase kebab-case (a-z, 0-9, -)');
    }
    if (!title || !String(title).trim()) {
      return req.reject(400, 'Workspace title is required');
    }

    await ensureSeeded();
    const { OntologyWorkspaces, OntologyRevisions, OntologyDiagrams } = entities();

    const dup = await db.run(
      SELECT.one.from(OntologyWorkspaces).columns('ID').where({ slug: cleanSlug })
    );
    if (dup) {
      return req.reject(409, `Ontology workspace '${cleanSlug}' already exists`);
    }

    const ontologyIri = `https://developers.sap.com/kg/ontology/${cleanSlug}`;
    let initialTurtle = `# ${String(title).trim()}\n\n@prefix kg:   <https://developers.sap.com/kg/> .\n@prefix owl:  <http://www.w3.org/2002/07/owl#> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .\n@prefix sh:   <http://www.w3.org/ns/shacl#> .\n\n<${ontologyIri}>\n  a owl:Ontology ;\n  rdfs:label "${String(title).trim().replace(/"/g, '\\"')}" .\n`;

    if (cloneFromSlug) {
      const srcWs = await findWorkspaceOrReject(req, cloneFromSlug, { requirePublicIfAnon: false });
      if (srcWs && srcWs.ID) {
        const srcRev = await db.run(
          SELECT.one.from(OntologyRevisions)
            .columns('turtleSource')
            .where({ workspace_ID: srcWs.ID })
            .orderBy('revisionNumber desc')
        );
        if (srcRev?.turtleSource) initialTurtle = srcRev.turtleSource;
      }
    }

    const parsed = parseTurtleToModel(initialTurtle);
    const canonical = serializeTurtle(parsed.store, {
      prefixes: parsed.prefixes,
      headerComments: parsed.headerComments,
    });
    const stats = computeModelStats(parsed.store);
    const validation = validateOntology({ store: parsed.store, turtleSource: canonical });
    const contentHash = createHash('sha256').update(canonical, 'utf8').digest('hex');

    const workspaceId = cds.utils.uuid();
    const entry = {
      ID: workspaceId,
      slug: cleanSlug,
      title: String(title).trim().slice(0, 160),
      description: String(description || '').slice(0, 1000),
      ontologyIri,
      tboxGraphIri: ontologyIri,
      aboxGraphIri: PORTAL_ABOX_GRAPH_IRI,
      defaultPrefix: 'kg',
      defaultNamespace: NS.KG,
      prefixesJson: JSON.stringify(parsed.prefixes || DEFAULT_PREFIXES),
      isSystemSeeded: false,
      isPublic: Boolean(isPublic),
      currentRevision: 1,
      classCount: stats.classCount,
      propertyCount: stats.propertyCount,
      tripleCount: stats.tripleCount,
      validationErrors: validation.errors.length,
    };

    await db.run(INSERT.into(OntologyWorkspaces).entries(entry));
    await db.run(
      INSERT.into(OntologyRevisions).entries({
        ID: cds.utils.uuid(),
        workspace_ID: workspaceId,
        revisionNumber: 1,
        turtleSource: canonical,
        commitMessage: cloneFromSlug ? `Cloned from '${cloneFromSlug}'` : 'Initial workspace creation',
        contentHash,
        tripleCount: stats.tripleCount,
      })
    );
    await db.run(
      INSERT.into(OntologyDiagrams).entries({
        ID: cds.utils.uuid(),
        workspace_ID: workspaceId,
        lensKey: 'full',
        name: 'Full Ontology',
        description: 'Default workspace overview diagram',
        sortOrder: 10,
        isDefault: true,
        layoutAlgorithm: 'elk-layered',
        positionsJson: '{}',
        viewportJson: JSON.stringify({ x: 0, y: 0, zoom: 0.85, visibleIris: [] }),
      })
    );

    await audit('OntologyCreateWorkspace', {
      user: req.user?.id ?? 'unknown',
      slug: cleanSlug,
      cloneFromSlug: cloneFromSlug || null,
    });

    return entry;
  });

  // ─── 11. deleteOntologyWorkspace (ADMIN, protects isSystemSeeded) ──────
  srv.on('deleteOntologyWorkspace', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const { slug } = req.data || {};
    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    if (ws.isSystemSeeded) {
      return req.reject(400, 'System ontology cannot be deleted');
    }

    if (isHanaDb(db)) {
      try {
        await kgGraphClear({ db, graphIri: ws.tboxGraphIri });
      } catch (err) {
        log.warn(`[ontology] best-effort CLEAR GRAPH on delete failed: ${err?.message || err}`);
      }
    }

    const { OntologyWorkspaces, OntologyRevisions, OntologyDiagrams, OntologyTableMappings } = entities();
    await db.run(DELETE.from(OntologyRevisions).where({ workspace_ID: ws.ID }));
    await db.run(DELETE.from(OntologyDiagrams).where({ workspace_ID: ws.ID }));
    await db.run(DELETE.from(OntologyTableMappings).where({ workspace_ID: ws.ID }));
    await db.run(DELETE.from(OntologyWorkspaces).where({ ID: ws.ID }));

    await bustBundleCache(ws.slug);
    await audit('OntologyDeleteWorkspace', {
      user: req.user?.id ?? 'unknown',
      slug: ws.slug,
    });

    return { deleted: true, slug: ws.slug };
  });

  // ─── 12. saveOntologyDiagram / deleteOntologyDiagram (ADMIN) ───────────
  srv.on('saveOntologyDiagram', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const {
      slug = 'core',
      diagramId,
      lensKey,
      name,
      description = '',
      sortOrder = 50,
      isDefault = false,
      layoutAlgorithm = 'elk-layered',
      positionsJson = '{}',
      viewportJson = '{}',
    } = req.data || {};

    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    let cleanPos;
    let cleanVp;
    try {
      cleanPos = validateJsonString(positionsJson, 'positionsJson', '{}');
      cleanVp = validateJsonString(viewportJson, 'viewportJson', '{}');
    } catch (err) {
      return req.reject(400, err.message);
    }

    const cleanKey = String(lensKey || '').trim().toLowerCase();
    if (!cleanKey || !SLUG_RE.test(cleanKey)) {
      return req.reject(400, 'Valid lensKey (lowercase kebab-case) is required');
    }
    if (!name || !String(name).trim()) {
      return req.reject(400, 'Diagram name is required');
    }

    const { OntologyDiagrams } = entities();
    let existing = null;
    if (diagramId) {
      existing = await db.run(
        SELECT.one.from(OntologyDiagrams).where({ ID: diagramId, workspace_ID: ws.ID })
      );
    }
    if (!existing) {
      existing = await db.run(
        SELECT.one.from(OntologyDiagrams).where({ workspace_ID: ws.ID, lensKey: cleanKey })
      );
    }

    const payload = {
      lensKey: cleanKey,
      name: String(name).trim().slice(0, 120),
      description: String(description || '').slice(0, 500),
      sortOrder: Number.isFinite(Number(sortOrder)) ? Number(sortOrder) : 50,
      isDefault: Boolean(isDefault),
      layoutAlgorithm: String(layoutAlgorithm || 'elk-layered').slice(0, 30),
      positionsJson: cleanPos,
      viewportJson: cleanVp.slice(0, 2000),
    };

    let savedId;
    if (existing) {
      savedId = existing.ID;
      await db.run(UPDATE(OntologyDiagrams).set(payload).where({ ID: savedId }));
    } else {
      savedId = cds.utils.uuid();
      await db.run(
        INSERT.into(OntologyDiagrams).entries({
          ID: savedId,
          workspace_ID: ws.ID,
          ...payload,
        })
      );
    }

    await bustBundleCache(ws.slug);
    return { ID: savedId, ...payload };
  });

  srv.on('deleteOntologyDiagram', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;
    const { diagramId } = req.data || {};
    if (!diagramId) return req.reject(400, 'diagramId is required');
    const { OntologyDiagrams, OntologyWorkspaces } = entities();
    const row = await db.run(SELECT.one.from(OntologyDiagrams).columns('ID', 'workspace_ID').where({ ID: diagramId }));
    if (!row) return req.reject(404, 'Diagram not found');
    await db.run(DELETE.from(OntologyDiagrams).where({ ID: diagramId }));
    const ws = await db.run(SELECT.one.from(OntologyWorkspaces).columns('slug').where({ ID: row.workspace_ID }));
    if (ws?.slug) await bustBundleCache(ws.slug);
    return { deleted: true };
  });

  // ─── 13. upsertTableMapping / deleteTableMapping (ADMIN) ───────────────
  srv.on('upsertTableMapping', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const {
      slug = 'core',
      mappingId,
      subjectClassIri,
      predicateIri = null,
      mappingKind = 'PRIMARY_TABLE',
      cdsEntityName,
      hanaTableName,
      keyColumn = 'SLUG',
      valueColumn = '',
      uriTemplate = '',
      projectionModule = '',
      notes = '',
    } = req.data || {};

    if (!subjectClassIri || !IRI_RE.test(subjectClassIri)) {
      return req.reject(400, 'Valid subjectClassIri is required');
    }
    if (predicateIri && !IRI_RE.test(predicateIri)) {
      return req.reject(400, 'predicateIri must be a valid IRI when provided');
    }
    if (!cdsEntityName || !ALLOWED_CDS_MAPPING_ENTITIES.has(cdsEntityName)) {
      return req.reject(400, `CDS entity '${String(cdsEntityName || '')}' is not in the non-PII mapping allowlist`);
    }
    if (!['PRIMARY_TABLE', 'LEFT_JOIN_ENRICHMENT', 'JOIN_EDGE'].includes(mappingKind)) {
      return req.reject(400, `Invalid mappingKind: ${String(mappingKind)}`);
    }

    const ws = await findWorkspaceOrReject(req, slug, { requirePublicIfAnon: false });
    if (!ws || !ws.ID) return;

    const { OntologyTableMappings } = entities();
    const payload = {
      subjectClassIri,
      predicateIri: predicateIri || null,
      mappingKind,
      cdsEntityName,
      hanaTableName: String(hanaTableName || toHanaTableName(cdsEntityName)).slice(0, 200),
      keyColumn: String(keyColumn || 'SLUG').slice(0, 120),
      valueColumn: String(valueColumn || '').slice(0, 200),
      uriTemplate: String(uriTemplate || '').slice(0, 500),
      projectionModule: String(projectionModule || '').slice(0, 200),
      notes: String(notes || '').slice(0, 500),
    };

    let savedId;
    if (mappingId) {
      const existing = await db.run(
        SELECT.one.from(OntologyTableMappings).columns('ID').where({ ID: mappingId, workspace_ID: ws.ID })
      );
      if (!existing) return req.reject(404, 'Table mapping not found');
      savedId = existing.ID;
      await db.run(UPDATE(OntologyTableMappings).set(payload).where({ ID: savedId }));
    } else {
      savedId = cds.utils.uuid();
      await db.run(
        INSERT.into(OntologyTableMappings).entries({
          ID: savedId,
          workspace_ID: ws.ID,
          ...payload,
        })
      );
    }

    await bustBundleCache(ws.slug);
    return { ID: savedId, ...payload };
  });

  srv.on('deleteTableMapping', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;
    const { mappingId } = req.data || {};
    if (!mappingId) return req.reject(400, 'mappingId is required');
    const { OntologyTableMappings, OntologyWorkspaces } = entities();
    const row = await db.run(
      SELECT.one.from(OntologyTableMappings).columns('ID', 'workspace_ID').where({ ID: mappingId })
    );
    if (!row) return req.reject(404, 'Table mapping not found');
    await db.run(DELETE.from(OntologyTableMappings).where({ ID: mappingId }));
    const ws = await db.run(SELECT.one.from(OntologyWorkspaces).columns('slug').where({ ID: row.workspace_ID }));
    if (ws?.slug) await bustBundleCache(ws.slug);
    return { deleted: true };
  });

  // ─── 14. introspectHanaMappingTargets (ADMIN, strictly non-PII) ────────
  srv.on('introspectHanaMappingTargets', async (req) => {
    const denied = assertAdmin(req);
    if (denied) return denied;

    const defs = cds.model?.definitions || {};
    const targets = [];

    for (const entityName of [...ALLOWED_CDS_MAPPING_ENTITIES].sort()) {
      const def = defs[entityName];
      if (!def || def.kind !== 'entity') continue;
      const isNaming = entityName === 'com.sap.developers.ims.NamingEntries';
      const columns = [];
      for (const [colName, el] of Object.entries(def.elements || {})) {
        // Skip compositions/associations (expose scalar/FK columns cleanly)
        if (el.type === 'cds.Composition') continue;
        if (EXCLUDED_INTERNAL_COLUMNS.has(colName)) continue;
        if (isNaming && EXCLUDED_NAMING_COLUMNS.has(colName)) continue;
        columns.push({
          name: colName,
          type: String(el.type || 'cds.String'),
          isKey: Boolean(el.key),
        });
      }
      targets.push({
        cdsEntityName: entityName,
        hanaTableName: toHanaTableName(entityName),
        columns,
      });
    }

    return targets;
  });
}
