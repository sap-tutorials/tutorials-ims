// packages/core/naming-queries.js
//
// Shared SAP Naming Center runtime query, bundle builder, and markdown auditor
// (issue #3384, Phase 2).
//
// Lives in @tutorials/core so both the main CAP server (`AuthorService`,
// `SearchService`) and the isolated SAGE server (`AuthorSageService` in
// `srv-sage/`) share the exact same implementation via `@tutorials/core` /
// `core.bundle.mjs` without duplicating logic or importing across `srv/` and
// `srv-sage/`.
//
// Enforces the strict visibility boundary:
//   - PUBLIC projection (`projectPublicNamingEntry`): ONLY canonicalName, slug,
//     requestId, nameType, productCategory, approvedAbbreviation, descriptors,
//     trademark, definition (already sanitized at ingest), formerlyKnownAs,
//     shortTooltip, publicDocsUrl.
//   - AUTHOR / ADMIN / SAGE projection (`projectAuthorNamingEntry`): adds
//     brandUrl, ppmsNumber, usageGuidance, usageNotes, namingHistory,
//     incorrectTermsRaw, translatable, translationNote, onPriceList,
//     forbidSapPrefix, forbidAbbreviation, requiresLowercase.

import crypto from 'node:crypto';
import cds from '@sap/cds';
import { embed as defaultEmbed } from './embedding-client.js';
import { reserveAnonymousEmbedding } from './anonymous-embedding-budget.js';
import { resolveEmbeddingSettings } from './chat-settings-resolver.js';

const HANA_NAMING_TABLE = 'COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES';
const SQLITE_NAMING_TABLE = 'com_sap_developers_ims_NamingEntries';
const EXPANSION_CACHE_TTL_MS = 5 * 60 * 1000;
const EXPANSION_EMPTY_TTL_MS = 5 * 1000;
const VECTOR_FALLBACK_MIN_SCORE = 0.35;
const HANA_NCLOB_COLS = new Set(['formerlyKnownAs', 'relationships']);

// Shared state on globalThis so Windows Vitest module-instance splits between
// cds.serve() and direct test imports see the same caches and test seams.
const _namingState = (globalThis[Symbol.for('ims.namingQueries.state')] ??= {
  bundleCache: null,
  expansionCache: null,
  expansionCacheExpiresAt: 0,
  expansionPromise: null,
  embedFn: null,
});

/** Test-only seam: inject a fake embed() function returning Float32Array[]. */
export function _setTestNamingEmbedClient(fn) {
  _namingState.embedFn = fn;
}

function getEmbedFn() {
  return _namingState.embedFn || defaultEmbed;
}

function isHanaDb(db) {
  return db?.kind === 'hana' || db?.options?.kind === 'hana' || db?.constructor?.name === 'HANAService';
}

function hanaVecStr(vec) {
  return '[' + Array.from(vec, (x) => Number(x).toFixed(6)).join(',') + ']';
}

function decodeFloat32(buf) {
  if (!buf) return null;
  let bytes;
  if (Buffer.isBuffer(buf)) bytes = buf;
  else if (buf instanceof Uint8Array) bytes = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  else if (typeof buf === 'string') {
    if (buf.charCodeAt(0) === 0x7b /* '{' */) {
      try {
        const parsed = JSON.parse(buf);
        if (parsed && parsed.type === 'Buffer' && Array.isArray(parsed.data)) bytes = Buffer.from(parsed.data);
      } catch { /* fall through to base64 */ }
    }
    if (!bytes) bytes = Buffer.from(buf, 'base64');
  } else {
    return null;
  }
  if (bytes.length < 4 || bytes.length % 4 !== 0) return null;
  const out = new Float32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

function cosineSim(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

function normalizeRawNamingRow(raw, cols) {
  const out = {};
  for (const col of cols) {
    out[col] = raw[col] !== undefined ? raw[col] : raw[col.toUpperCase()];
  }
  return out;
}

const PUBLIC_ENTRY_COLUMNS = [
  'ID',
  'requestId',
  'slug',
  'canonicalName',
  'status',
  'nameType',
  'productCategory',
  'industryLob',
  'relationships',
  'descriptors',
  'approvedAbbreviation',
  'trademark',
  'definition',
  'formerlyKnownAs',
  'shortTooltip',
  'publicDocsUrl',
];

const AUTHOR_ONLY_COLUMNS = [
  'brandUrl',
  'ppmsNumber',
  'usageGuidance',
  'usageNotes',
  'namingHistory',
  'incorrectTermsRaw',
  'translatable',
  'translationNote',
  'onPriceList',
  'forbidSapPrefix',
  'forbidAbbreviation',
  'requiresLowercase',
  'isInLocalBundle',
  'isGlossaryTerm',
];

const ALL_AUTHOR_ENTRY_COLUMNS = [
  ...PUBLIC_ENTRY_COLUMNS,
  ...AUTHOR_ONLY_COLUMNS,
];

function parseArrayField(val) {
  if (Array.isArray(val)) return val;
  let str = val;
  if (Buffer.isBuffer(val)) {
    str = val.toString('utf8');
  } else if (val instanceof Uint8Array) {
    str = Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('utf8');
  }
  if (typeof str === 'string' && str.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Strip any author/admin-only fields and return the public-safe Naming Center view.
 */
export function projectPublicNamingEntry(row) {
  if (!row) return null;
  return {
    requestId: row.requestId ?? null,
    slug: row.slug ?? null,
    canonicalName: row.canonicalName ?? null,
    nameType: row.nameType ?? null,
    productCategory: row.productCategory ?? null,
    approvedAbbreviation: row.approvedAbbreviation ?? null,
    descriptors: row.descriptors ?? null,
    trademark: row.trademark ?? null,
    definition: row.definition ?? null,
    formerlyKnownAs: parseArrayField(row.formerlyKnownAs),
    shortTooltip: row.shortTooltip ?? null,
    publicDocsUrl: row.publicDocsUrl ?? null,
  };
}

/**
 * Full author/SAGE view including brand guidance, forbidden terms, and Naming Center link.
 */
export function projectAuthorNamingEntry(row, mappings = []) {
  if (!row) return null;
  return {
    ...projectPublicNamingEntry(row),
    brandUrl: row.brandUrl ?? null,
    ppmsNumber: row.ppmsNumber ?? null,
    usageGuidance: row.usageGuidance ?? null,
    usageNotes: row.usageNotes ?? null,
    namingHistory: row.namingHistory ?? null,
    incorrectTermsRaw: row.incorrectTermsRaw ?? null,
    translatable: Boolean(row.translatable),
    translationNote: row.translationNote ?? null,
    onPriceList: Boolean(row.onPriceList),
    forbidSapPrefix: Boolean(row.forbidSapPrefix),
    forbidAbbreviation: Boolean(row.forbidAbbreviation),
    requiresLowercase: Boolean(row.requiresLowercase),
    mappings: mappings.map((m) => ({
      term: m.term,
      kind: m.kind,
      replacementText: m.replacementText,
      firstMentionText: m.firstMentionText,
      confidence: m.confidence,
      caseSensitive: Boolean(m.caseSensitive),
      ruleSummary: m.ruleSummary,
    })),
  };
}

// In-memory ETag cache for the compact SAGE local bundle & bidirectional expansion index.
export function invalidateNamingBundleCache() {
  _namingState.bundleCache = null;
  _namingState.expansionCache = null;
  _namingState.expansionCacheExpiresAt = 0;
  _namingState.expansionPromise = null;
}

/**
 * Build the compact, ETag-versioned ruleset and developer product dictionary
 * for the SAGE extension's fast local engine.
 *
 * If `clientEtag` matches the current bundle ETag, returns `{ notModified: true, etag }`
 * with empty arrays so SAGE skips downloading the payload.
 */
export async function buildNamingBundle({ clientEtag = null } = {}) {
  const { SELECT } = cds.ql;
  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');

  if (!_namingState.bundleCache) {
    const entries = await SELECT.from(NamingEntries)
      .columns(
        'ID',
        'requestId',
        'slug',
        'canonicalName',
        'nameType',
        'productCategory',
        'approvedAbbreviation',
        'descriptors',
        'trademark',
        'shortTooltip',
        'usageGuidance',
        'incorrectTermsRaw',
        'brandUrl',
        'forbidSapPrefix',
        'forbidAbbreviation',
        'requiresLowercase',
      )
      .where({ isInLocalBundle: true });

    const highRules = await SELECT.from(NamingTermMappings)
      .columns(
        'entry_ID',
        'term',
        'termLower',
        'kind',
        'replacementText',
        'firstMentionText',
        'confidence',
        'caseSensitive',
        'ruleSummary',
      )
      .where({ confidence: 'HIGH' });

    const entryById = new Map(entries.map((e) => [e.ID, e]));
    // Fetch any parent entry referenced by a HIGH rule that wasn't already in `entries`
    const missingIds = [...new Set(highRules.map((r) => r.entry_ID).filter((id) => id && !entryById.has(id)))];
    if (missingIds.length > 0) {
      const extraEntries = await SELECT.from(NamingEntries)
        .columns(
          'ID',
          'requestId',
          'slug',
          'canonicalName',
          'nameType',
          'productCategory',
          'approvedAbbreviation',
          'descriptors',
          'trademark',
          'shortTooltip',
          'usageGuidance',
          'incorrectTermsRaw',
          'brandUrl',
          'forbidSapPrefix',
          'forbidAbbreviation',
          'requiresLowercase',
        )
        .where({ ID: { in: missingIds } });
      for (const e of extraEntries) entryById.set(e.ID, e);
    }

    const rules = highRules.map((r) => {
      const parent = entryById.get(r.entry_ID);
      return {
        requestId: parent?.requestId ?? null,
        canonicalName: parent?.canonicalName ?? r.replacementText,
        brandUrl: parent?.brandUrl ?? null,
        term: r.term,
        kind: r.kind,
        replacementText: r.replacementText,
        firstMentionText: r.firstMentionText,
        confidence: r.confidence,
        caseSensitive: Boolean(r.caseSensitive),
        ruleSummary: r.ruleSummary,
      };
    });

    const bundleEntries = [...entryById.values()].map((e) => ({
      requestId: e.requestId,
      slug: e.slug,
      canonicalName: e.canonicalName,
      nameType: e.nameType,
      productCategory: e.productCategory,
      approvedAbbreviation: e.approvedAbbreviation,
      descriptors: e.descriptors,
      trademark: e.trademark,
      shortTooltip: e.shortTooltip,
      usageGuidance: e.usageGuidance ? e.usageGuidance.slice(0, 1200) : null,
      incorrectTermsRaw: e.incorrectTermsRaw,
      brandUrl: e.brandUrl,
      forbidSapPrefix: Boolean(e.forbidSapPrefix),
      forbidAbbreviation: Boolean(e.forbidAbbreviation),
      requiresLowercase: Boolean(e.requiresLowercase),
    }));

    const hashInput = JSON.stringify({ rulesCount: rules.length, entriesCount: bundleEntries.length, rules, bundleEntries });
    const etag = `W/"naming-${crypto.createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}"`;

    _namingState.bundleCache = {
      etag,
      generatedAt: new Date().toISOString(),
      rulesCount: rules.length,
      entriesCount: bundleEntries.length,
      rules,
      entries: bundleEntries,
    };
  }

  if (clientEtag && clientEtag === _namingState.bundleCache.etag) {
    return {
      etag: _namingState.bundleCache.etag,
      notModified: true,
      generatedAt: _namingState.bundleCache.generatedAt,
      rulesCount: _namingState.bundleCache.rulesCount,
      entriesCount: _namingState.bundleCache.entriesCount,
      rules: [],
      entries: [],
    };
  }

  return {
    etag: _namingState.bundleCache.etag,
    notModified: false,
    generatedAt: _namingState.bundleCache.generatedAt,
    rulesCount: _namingState.bundleCache.rulesCount,
    entriesCount: _namingState.bundleCache.entriesCount,
    rules: _namingState.bundleCache.rules,
    entries: _namingState.bundleCache.entries,
  };
}

/**
 * Search across all 11,407 NamingEntries and 21,000+ NamingTermMappings.
 *
 * Resolution priority:
 *   1. Exact match on canonicalName, approvedAbbreviation, requestId, or slug
 *   2. Exact or substring match on NamingTermMappings.termLower (catches old names & incorrect terms)
 *   3. Case-insensitive substring match on canonicalName / definition / formerlyKnownAs
 *   4. Semantic vector fallback (issue #3446) via HANA COSINE_SIMILARITY / SQLite cosine
 *      when lexical results < limit (fail-open if vectors or AI Core are unavailable)
 *
 * @param {object} opts
 * @param {string} opts.query
 * @param {number} [opts.limit=15]
 * @param {'author'|'public'} [opts.audience='public']
 * @param {boolean} [opts.includeVectorFallback=false] Opt-in semantic fallback when lexical finds 0 matches.
 */
export async function lookupNamingTerms({
  query,
  limit = 15,
  audience = 'public',
  includeVectorFallback = false,
} = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const clampedLimit = Math.min(Math.max(Number(limit) || 15, 1), 50);
  const qLower = q.toLowerCase();

  const { SELECT } = cds.ql;
  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
  const cols = audience === 'author' ? ALL_AUTHOR_ENTRY_COLUMNS : PUBLIC_ENTRY_COLUMNS;

  const matchedById = new Map();
  const matchReasonById = new Map();

  function recordMatch(row, reason, score) {
    if (!row?.ID) return;
    const existing = matchedById.get(row.ID);
    if (!existing || score > existing.score) {
      matchedById.set(row.ID, { row, score });
      matchReasonById.set(row.ID, reason);
    }
  }

  // 1) Exact match on canonicalName, requestId, slug, or approvedAbbreviation
  const exactRows = await SELECT.from(NamingEntries)
    .columns(...cols)
    .where`LOWER(canonicalName) = ${qLower} or LOWER(approvedAbbreviation) = ${qLower} or requestId = ${q} or slug = ${qLower}`
    .limit(clampedLimit);
  for (const r of exactRows) {
    recordMatch(r, 'EXACT_CANONICAL', 100);
  }

  // 2) Exact or prefix match in NamingTermMappings (e.g., searching "SAP CPI", "SAP CAP", "SBAIP", or an old name)
  const termHits = await SELECT.from(NamingTermMappings)
    .columns('entry_ID', 'term', 'kind', 'replacementText', 'ruleSummary')
    .where`termLower = ${qLower} or contains(termLower, ${qLower})`
    .limit(clampedLimit * 2);

  if (termHits.length > 0) {
    const entryIds = [...new Set(termHits.map((t) => t.entry_ID).filter(Boolean))];
    if (entryIds.length > 0) {
      const mappedEntries = await SELECT.from(NamingEntries)
        .columns(...cols)
        .where({ ID: { in: entryIds } });
      const byId = new Map(mappedEntries.map((e) => [e.ID, e]));
      for (const hit of termHits) {
        const entry = byId.get(hit.entry_ID);
        if (!entry) continue;
        const isExactTerm = hit.term?.toLowerCase() === qLower;
        recordMatch(
          entry,
          `MAPPED_${hit.kind}:${hit.term}`,
          isExactTerm ? 95 : 80,
        );
      }
    }
  }

  // 3) Substring match on canonicalName / definition / formerlyKnownAs
  if (matchedById.size < clampedLimit) {
    const subRows = await SELECT.from(NamingEntries)
      .columns(...cols)
      .where`contains(LOWER(canonicalName), ${qLower}) or contains(LOWER(definition), ${qLower})`
      .limit(clampedLimit * 2);
    for (const r of subRows) {
      const nameStarts = String(r.canonicalName || '').toLowerCase().startsWith(qLower);
      const nameContains = String(r.canonicalName || '').toLowerCase().includes(qLower);
      recordMatch(r, nameContains ? 'NAME_SUBSTRING' : 'DEFINITION_MATCH', nameStarts ? 85 : nameContains ? 75 : 50);
    }

    // Also check formerlyKnownAs directly so partial old-name queries match even
    // if a former name was not materialized as a NamingTermMappings row.
    if (matchedById.size < clampedLimit && qLower.length >= 3) {
      try {
        const formerRows = await SELECT.from(NamingEntries)
          .columns(...cols)
          .where`contains(LOWER(formerlyKnownAs), ${qLower})`
          .limit(clampedLimit * 2);
        for (const r of formerRows) {
          recordMatch(r, 'FORMER_NAME_MATCH', 78);
        }
      } catch {
        // fail-open if dialect rejects LIKE/contains on array column
      }
    }
  }

  // 4) Semantic vector fallback (#3446): opt-in and runs ONLY when lexical lookup
  //    found zero matches, so exact/mapped/substring queries never burn an AI Core
  //    embed call. Callers on anonymous surfaces MUST gate this behind
  //    ChatSettings.semanticSearchEnabled + per-IP rate limiting. Strictly fail-open.
  if (includeVectorFallback && matchedById.size === 0 && q.length >= 3) {
    try {
      const db = cds.db;
      const { model } = await resolveEmbeddingSettings();
      if (audience === 'public') reserveAnonymousEmbedding();
      const [qVec] = (await getEmbedFn()([q], model)) || [];
      if (qVec && qVec.length > 0 && db) {
        const fetchLimit = Math.min(clampedLimit * 2, 50);
        if (isHanaDb(db)) {
          // Materialize NCLOB array columns as inline NVARCHAR(4000) so raw HANA
          // reads never hand back an expired LOB locator or unreadable stream.
          const selectCols = cols
            .map((c) => {
              const upper = c.toUpperCase();
              return HANA_NCLOB_COLS.has(c)
                ? `TO_NVARCHAR(SUBSTRING("${upper}", 1, 4000)) AS "${upper}"`
                : `"${upper}"`;
            })
            .join(', ');
          const sql = `
            SELECT TOP ${fetchLimit}
              ${selectCols},
              COSINE_SIMILARITY("EMBEDDINGVEC", TO_REAL_VECTOR(?)) AS "SEM_SCORE"
            FROM "${HANA_NAMING_TABLE}"
            WHERE "EMBEDDINGVEC" IS NOT NULL
              AND ("STATUS" IS NULL OR "STATUS" = 'Approved')
            ORDER BY "SEM_SCORE" DESC`;
          const vecRows = (await db.run(sql, [hanaVecStr(qVec)])) || [];
          for (const raw of vecRows) {
            const sim = Number(raw.SEM_SCORE ?? raw.sem_score ?? 0);
            if (sim < VECTOR_FALLBACK_MIN_SCORE) continue;
            const norm = normalizeRawNamingRow(raw, cols);
            const scaled = Math.max(10, Math.min(70, Math.round(sim * 70)));
            recordMatch(norm, 'SEMANTIC_MATCH', scaled);
          }
        } else {
          const selectCols = cols.join(', ');
          const vecRows =
            (await db.run(
              `SELECT ${selectCols}, embedding FROM ${SQLITE_NAMING_TABLE} WHERE embedding IS NOT NULL AND (status IS NULL OR status = 'Approved')`,
            )) || [];
          const scored = [];
          for (const raw of vecRows) {
            const v = decodeFloat32(raw.embedding);
            if (!v) continue;
            const sim = cosineSim(v, qVec);
            if (sim < VECTOR_FALLBACK_MIN_SCORE) continue;
            scored.push({ row: normalizeRawNamingRow(raw, cols), sim });
          }
          scored.sort((a, b) => b.sim - a.sim);
          for (const { row, sim } of scored.slice(0, fetchLimit)) {
            const scaled = Math.max(10, Math.min(70, Math.round(sim * 70)));
            recordMatch(row, 'SEMANTIC_MATCH', scaled);
          }
        }
      }
    } catch {
      // fail-open: return lexical hits as-is
    }
  }

  const sorted = [...matchedById.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, clampedLimit);

  if (sorted.length === 0) return [];

  // For author audience, attach child mappings; for public audience, strictly omit author-only fields & mappings
  let mappingsByEntryId = new Map();
  if (audience === 'author') {
    const ids = sorted.map((s) => s.row.ID);
    const allMappings = await SELECT.from(NamingTermMappings)
      .columns('entry_ID', 'term', 'kind', 'replacementText', 'firstMentionText', 'confidence', 'caseSensitive', 'ruleSummary')
      .where({ entry_ID: { in: ids } });
    for (const m of allMappings) {
      const list = mappingsByEntryId.get(m.entry_ID) || [];
      list.push(m);
      mappingsByEntryId.set(m.entry_ID, list);
    }
  }

  return sorted.map(({ row, score }) => {
    const matchReason = matchReasonById.get(row.ID) || 'MATCH';
    if (audience === 'author') {
      return {
        ...projectAuthorNamingEntry(row, mappingsByEntryId.get(row.ID) || []),
        matchReason,
        score,
      };
    }
    return {
      ...projectPublicNamingEntry(row),
      matchReason,
      score,
    };
  });
}

// #3517: Plain-English / generic tech tokens that must never trigger automatic
// search query expansion on their own when coming from CONTEXTUAL mappings or
// abbreviations. Exported so `@tutorials/kg/_search-fetches.js` shares the exact
// same stopword guard for deterministic KG concept seeding.
export const SEARCH_EXPANSION_STOPWORDS = new Set([
  'a', 'an', 'and', 'api', 'app', 'apps', 'agent', 'agents', 'author', 'build',
  'cloud', 'code', 'connect', 'core', 'data', 'database', 'deploy', 'developer',
  'developers', 'edition', 'environment', 'event', 'events', 'extension', 'feature',
  'flow', 'foundation', 'framework', 'gateway', 'graph', 'group', 'guide', 'health',
  'home', 'hub', 'identity', 'index', 'integration', 'intelligence', 'java', 'learn',
  'link', 'links', 'list', 'logic', 'mail', 'manage', 'manager', 'map', 'match',
  'media', 'mesh', 'message', 'mission', 'mobile', 'model', 'monitor', 'monitoring',
  'network', 'node', 'notes', 'object', 'objects', 'open', 'operate', 'order',
  'page', 'pages', 'partner', 'path', 'people', 'plan', 'platform', 'point',
  'portal', 'power', 'process', 'product', 'profile', 'project', 'protect', 'pulse',
  'python', 'query', 'queue', 'quote', 'reach', 'read', 'record', 'registry',
  'release', 'report', 'request', 'resource', 'review', 'risk', 'role', 'route',
  'rule', 'run', 'runtime', 'sales', 'sample', 'sap', 'scale', 'scan', 'schedule',
  'schema', 'scope', 'screen', 'script', 'search', 'secure', 'security', 'select',
  'sense', 'server', 'service', 'services', 'session', 'set', 'settings', 'share',
  'sheet', 'shell', 'shift', 'shop', 'show', 'sign', 'signal', 'site', 'skill',
  'smart', 'social', 'software', 'solution', 'source', 'space', 'spark', 'spend',
  'sphere', 'spot', 'stage', 'standard', 'start', 'state', 'status', 'step',
  'store', 'stream', 'studio', 'style', 'suite', 'supply', 'support', 'survey',
  'sync', 'system', 'table', 'tag', 'talent', 'target', 'task', 'tax', 'team',
  'tech', 'template', 'term', 'test', 'testing', 'text', 'theme', 'thread', 'time',
  'tool', 'topic', 'total', 'touch', 'trace', 'track', 'trade', 'train', 'training',
  'transfer', 'transform', 'transit', 'travel', 'trend', 'trust', 'tutorial',
  'type', 'unit', 'update', 'upgrade', 'upload', 'usage', 'user', 'utility',
  'value', 'vault', 'vector', 'vendor', 'verify', 'version', 'video', 'view',
  'virtual', 'vision', 'visit', 'voice', 'watch', 'wave', 'web', 'wire', 'work',
  'workflow', 'workplace', 'workspace', 'world', 'zone',
]);

function normalizeCommaSpacing(str) {
  return String(str || '').toLowerCase().replace(/,\s+/g, ' ');
}

// Bidirectional comma-tolerant phrase regex: matches whether the comma appears
// in the rule, in the user query, in both, or in neither.
function buildFlexiblePhraseRegex(phrase, { caseSensitive = false } = {}) {
  const parts = String(phrase || '').trim().split(/,?\s+/).filter(Boolean).map(escapeRegExp);
  const pattern = parts.length > 1 ? parts.join(',?\\s+') : escapeRegExp(String(phrase || ''));
  return new RegExp(`(?<![A-Za-z0-9_])(${pattern})(?![A-Za-z0-9_])`, caseSensitive ? '' : 'i');
}

function splitAbbreviations(raw) {
  if (!raw) return [];
  return String(raw)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function loadExpansionIndex() {
  const { SELECT } = cds.ql;
  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
  if (!NamingTermMappings || !NamingEntries) {
    return { forwardRules: [], reverseRules: [] };
  }

  // #3517: Search query expansion is decoupled from SAGE's strict `confidence = 'HIGH'`
  // 1-click prose-linter gate. Single-word codenames like "Steampunk" and approved
  // abbreviations ("CAP", "BTP", "SAC") are classified as CONTEXTUAL for the linter,
  // but are high-value search synonyms. HIGH rules keep their exact prior eligibility
  // (no stopword regression, case-sensitivity preserved); CONTEXTUAL rules and
  // abbreviations are filtered by SEARCH_EXPANSION_STOPWORDS + ambiguity checks.
  const [mappingRows, entryRows] = await Promise.all([
    SELECT.from(NamingTermMappings)
      .columns('entry_ID', 'term', 'termLower', 'kind', 'replacementText', 'confidence', 'caseSensitive')
      .where({ kind: { in: ['DEPRECATED_NAME', 'TRANCHE_RENAME', 'INCORRECT_TERM'] } }),
    SELECT.from(NamingEntries)
      .columns('ID', 'canonicalName', 'formerlyKnownAs', 'approvedAbbreviation')
      .where`(formerlyKnownAs is not null or (approvedAbbreviation is not null and approvedAbbreviation <> '')) and (status is null or status = 'Approved')`,
  ]);

  // Count distinct targets per short contextual acronym (3–4 chars) so ambiguous
  // acronyms shared across many unrelated products don't add search noise.
  const targetsByShortTerm = new Map();
  for (const m of mappingRows || []) {
    if (!m.termLower || !m.replacementText) continue;
    if (m.termLower.length >= 3 && m.termLower.length <= 4 && !m.termLower.includes(' ')) {
      let set = targetsByShortTerm.get(m.termLower);
      if (!set) { set = new Set(); targetsByShortTerm.set(m.termLower, set); }
      set.add(String(m.replacementText).trim().toLowerCase());
    }
  }

  // 1) Forward rules (old / unapproved name / unambiguous approved abbreviation → canonicalName)
  const forwardRules = [];
  const seenForwardKey = new Set();
  function addForwardRule(rule) {
    const tLower = String(rule.termLower || rule.term || '').trim().toLowerCase();
    const rep = String(rule.replacementText || '').trim();
    if (!tLower || !rep || tLower === rep.toLowerCase()) return;
    const dedup = `${tLower}=>${rep.toLowerCase()}`;
    if (seenForwardKey.has(dedup)) return;
    seenForwardKey.add(dedup);
    forwardRules.push({
      ...rule,
      term: String(rule.term).trim(),
      termLower: tLower,
      termNorm: normalizeCommaSpacing(tLower),
      replacementText: rep,
    });
  }

  for (const c of mappingRows || []) {
    if (!c.termLower || !c.replacementText) continue;
    const tLower = c.termLower.trim().toLowerCase();
    if (!tLower) continue;
    // Preserve all existing HIGH-confidence rules unchanged (never blocked by stopwords;
    // honors caseSensitive so all-caps HIGH acronyms like "FAST" don't hijack lowercase prose).
    if (c.confidence === 'HIGH') {
      if (tLower.length < 4) continue;
      addForwardRule(c);
      continue;
    }
    // CONTEXTUAL mapping (e.g. single-word codename "Steampunk" or 3-4 char acronym "CPI"):
    // guard against plain-English stopwords and match case-insensitively for search.
    if (SEARCH_EXPANSION_STOPWORDS.has(tLower)) continue;
    const isMultiWord = tLower.includes(' ');
    if (isMultiWord) {
      if (tLower.length >= 4) addForwardRule({ ...c, caseSensitive: false });
    } else if (tLower.length >= 5) {
      addForwardRule({ ...c, caseSensitive: false });
    } else if (tLower.length >= 3 && /^[A-Z0-9-]{3,4}$/.test(String(c.term || '').trim())) {
      const targets = targetsByShortTerm.get(tLower);
      if (targets && targets.size <= 2) {
        addForwardRule({ ...c, caseSensitive: false });
      }
    }
  }

  // Also index unambiguous NamingEntries.approvedAbbreviation → canonicalName
  // (e.g. "CAP" → "SAP Cloud Application Programming Model", "BTP" → "SAP Business Technology Platform")
  const abbrCanonicals = new Map();
  for (const e of entryRows || []) {
    if (!e.canonicalName || !e.approvedAbbreviation) continue;
    for (const abbr of splitAbbreviations(e.approvedAbbreviation)) {
      const aLower = abbr.toLowerCase();
      if (aLower.length < 3 || SEARCH_EXPANSION_STOPWORDS.has(aLower)) continue;
      if (aLower === e.canonicalName.toLowerCase()) continue;
      let bucket = abbrCanonicals.get(aLower);
      if (!bucket) { bucket = new Map(); abbrCanonicals.set(aLower, bucket); }
      bucket.set(e.canonicalName.toLowerCase(), { abbr, canonicalName: e.canonicalName });
    }
  }
  for (const [, targets] of abbrCanonicals) {
    if (targets.size !== 1) continue; // skip ambiguous abbreviations shared by multiple products
    const { abbr, canonicalName } = [...targets.values()][0];
    addForwardRule({
      term: abbr,
      termLower: abbr.toLowerCase(),
      kind: 'APPROVED_ABBR',
      replacementText: canonicalName,
      confidence: 'CONTEXTUAL',
      caseSensitive: false,
    });
  }

  forwardRules.sort((a, b) => {
    if (b.term.length !== a.term.length) return b.term.length - a.term.length;
    const aHigh = a.confidence === 'HIGH' ? 1 : 0;
    const bHigh = b.confidence === 'HIGH' ? 1 : 0;
    return bHigh - aHigh;
  });

  // 2) Reverse rules (canonicalName → former/deprecated names), longest canonicalName first
  const reverseByCanonical = new Map();
  function addReverse(canonicalName, formerName, kind) {
    const c = String(canonicalName || '').trim();
    const f = String(formerName || '').trim();
    if (!c || c.length < 4 || !f || f.length < 4) return;
    const cLower = c.toLowerCase();
    const fLower = f.toLowerCase();
    if (cLower === fLower) return;
    let bucket = reverseByCanonical.get(cLower);
    if (!bucket) {
      bucket = {
        canonicalName: c,
        canonicalLower: cLower,
        canonicalNorm: normalizeCommaSpacing(cLower),
        formers: [],
        seen: new Set(),
      };
      reverseByCanonical.set(cLower, bucket);
    }
    if (bucket.seen.has(fLower)) return;
    bucket.seen.add(fLower);
    bucket.formers.push({ formerName: f, formerLower: fLower, kind });
  }

  // Prefer explicit historical renames (DEPRECATED_NAME / TRANCHE_RENAME) first
  for (const m of mappingRows || []) {
    if (m.kind === 'DEPRECATED_NAME' || m.kind === 'TRANCHE_RENAME') {
      addReverse(m.replacementText, m.term, m.kind);
    }
  }
  // Also index NamingEntries.formerlyKnownAs directly
  for (const e of entryRows || []) {
    const formers = parseArrayField(e.formerlyKnownAs);
    for (const f of formers) {
      addReverse(e.canonicalName, f, 'DEPRECATED_NAME');
    }
  }

  const reverseRules = [...reverseByCanonical.values()]
    .map(({ canonicalName, canonicalLower, canonicalNorm, formers }) => ({
      canonicalName,
      canonicalLower,
      canonicalNorm,
      formers,
    }))
    .sort((a, b) => b.canonicalName.length - a.canonicalName.length);

  return { forwardRules, reverseRules };
}

async function getExpansionIndex() {
  const now = Date.now();
  if (_namingState.expansionCache && now < _namingState.expansionCacheExpiresAt) {
    return _namingState.expansionCache;
  }
  if (_namingState.expansionPromise) {
    return _namingState.expansionPromise;
  }

  const promise = loadExpansionIndex()
    .then((index) => {
      const hasRules = index.forwardRules.length > 0 || index.reverseRules.length > 0;
      _namingState.expansionCache = index;
      // Cache populated indexes for 5 min; cache empty indexes briefly (5s) to avoid
      // per-request DB scans on an unseeded environment while staying responsive after seed.
      _namingState.expansionCacheExpiresAt = Date.now() + (hasRules ? EXPANSION_CACHE_TTL_MS : EXPANSION_EMPTY_TTL_MS);
      return index;
    })
    .finally(() => {
      if (_namingState.expansionPromise === promise) {
        _namingState.expansionPromise = null;
      }
    });

  _namingState.expansionPromise = promise;
  return promise;
}

/**
 * Bidirectionally expand a user query or RAG question using SAP Naming Center
 * historical renames, unapproved term mappings, codenames, and unambiguous
 * approved abbreviations (#3384 Phase 4, #3446, #3517).
 *
 * - **Old / unapproved / codename / abbr → New canonical**: searching "Steampunk",
 *   "SAP CPI", or "SAP Cloud Platform Integration Suite" appends the canonical name
 *   so current tutorials/docs match.
 * - **New canonical → Former / legacy names**: searching "SAP Integration Suite"
 *   appends former names ("SAP Cloud Platform Integration Suite") so older tutorials
 *   still referencing the legacy name also match.
 *
 * Returns `queryVariants` (swapped-phrase alternatives for keyword/OR search) alongside
 * `expandedQuery` (for semantic/vector retrieval), `replacements`, `reverseAliases`,
 * and `namingNote`.
 *
 * Fail-open: returns `{ expandedQuery: query, queryVariants: [query], replacements: [],
 * reverseAliases: [], namingNote: null }` on any DB error or when no mappings match.
 */
export async function expandQueryWithNaming(query) {
  const raw = String(query || '').trim();
  if (!raw) {
    return { expandedQuery: '', queryVariants: [], replacements: [], reverseAliases: [], namingNote: null };
  }

  try {
    const { forwardRules, reverseRules } = await getExpansionIndex();
    if (forwardRules.length === 0 && reverseRules.length === 0) {
      return { expandedQuery: raw, queryVariants: [raw], replacements: [], reverseAliases: [], namingNote: null };
    }

    const qLower = raw.toLowerCase();
    const qNorm = normalizeCommaSpacing(qLower);
    const replacements = [];
    const reverseAliases = [];
    const queryVariants = [raw];
    const seenVariants = new Set([qLower]);
    const appendedTerms = [];
    const seenAppended = new Set();

    function addVariant(v) {
      const trimmed = String(v || '').trim();
      if (!trimmed) return;
      const lower = trimmed.toLowerCase();
      if (seenVariants.has(lower)) return;
      seenVariants.add(lower);
      queryVariants.push(trimmed);
    }

    // 1) Forward expansion: old / unapproved term / codename / abbr → canonical name
    //    Honors `rule.caseSensitive` on HIGH rules (e.g. all-caps acronyms) while
    //    CONTEXTUAL codenames and abbreviations match case-insensitively.
    const matchedForward = forwardRules.filter((c) => qNorm.includes(c.termNorm || c.termLower));
    const seenCanonical = new Set();
    for (const rule of matchedForward) {
      const rx = buildFlexiblePhraseRegex(rule.term, { caseSensitive: Boolean(rule.caseSensitive) });
      if (!rx.test(raw)) continue;
      const canonical = rule.replacementText;
      if (!canonical || canonical.toLowerCase() === rule.termLower) continue;
      if (qNorm.includes(normalizeCommaSpacing(canonical))) continue;
      if (seenCanonical.has(canonical.toLowerCase())) continue;
      seenCanonical.add(canonical.toLowerCase());
      replacements.push({
        matchedTerm: rule.term,
        canonicalName: canonical,
        kind: rule.kind,
      });
      if (!seenAppended.has(canonical.toLowerCase())) {
        seenAppended.add(canonical.toLowerCase());
        appendedTerms.push(canonical);
      }
      addVariant(raw.replace(rx, canonical));
      if (replacements.length >= 3) break;
    }

    // 2) Reverse expansion: canonical name → former / legacy names (so searching the
    //    new name also surfaces tutorials that still mention the old name)
    const matchedReverse = reverseRules.filter((r) => qNorm.includes(r.canonicalNorm || r.canonicalLower));
    const seenFormer = new Set();
    for (const rule of matchedReverse) {
      const rx = buildFlexiblePhraseRegex(rule.canonicalName);
      if (!rx.test(raw)) continue;
      for (const f of rule.formers) {
        if (qNorm.includes(normalizeCommaSpacing(f.formerName))) continue;
        if (seenFormer.has(f.formerLower)) continue;
        seenFormer.add(f.formerLower);
        reverseAliases.push({
          canonicalName: rule.canonicalName,
          formerName: f.formerName,
          kind: f.kind,
        });
        if (!seenAppended.has(f.formerLower)) {
          seenAppended.add(f.formerLower);
          appendedTerms.push(f.formerName);
        }
        addVariant(raw.replace(rx, f.formerName));
        if (reverseAliases.length >= 3) break;
      }
      if (reverseAliases.length >= 3) break;
    }

    if (replacements.length === 0 && reverseAliases.length === 0) {
      return { expandedQuery: raw, queryVariants: [raw], replacements: [], reverseAliases: [], namingNote: null };
    }

    const expandedQuery = `${raw} (${appendedTerms.join('; ')})`;
    const noteParts = [
      ...replacements.map((r) => `"${r.matchedTerm}" is now officially "${r.canonicalName}"`),
      ...reverseAliases.map((r) => `"${r.canonicalName}" was formerly "${r.formerName}"`),
    ];
    const namingNote = noteParts.join('; ');

    return { expandedQuery, queryVariants, replacements, reverseAliases, namingNote };
  } catch {
    return { expandedQuery: raw, queryVariants: [raw], replacements: [], reverseAliases: [], namingNote: null };
  }
}

/**
 * Compute protected character ranges in Tutorial Markdown that must NEVER be
 * flagged or auto-replaced by naming rules:
 *   - YAML frontmatter keys/IDs (except `title:` and `description:` values)
 *   - Fenced code blocks (``` ... ``` or ~~~ ... ~~~)
 *   - Inline code spans (` ... `)
 *   - URLs (https://...) and Markdown link destinations `](...)`
 *   - HTML tags `<...>`
 */
export function computeProtectedMarkdownRanges(markdown) {
  const ranges = [];
  if (typeof markdown !== 'string' || !markdown) return ranges;

  // 1) Frontmatter: protect everything in YAML frontmatter except title/description values
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const fmBlock = fmMatch[0];
    const lines = fmBlock.split(/\r?\n/);
    let offset = 0;
    for (const line of lines) {
      const editableMatch = line.match(/^(\s*(?:title|description)\s*:\s*)(.+)$/i);
      if (editableMatch) {
        // Protect the key prefix ("title: "), leave the value editable
        ranges.push([offset, offset + editableMatch[1].length]);
      } else {
        ranges.push([offset, offset + line.length]);
      }
      offset += line.length + 1;
    }
  }

  // 2) Code fences, inline code, HTML tags, URLs, and markdown link targets
  const patterns = [
    /```[\s\S]*?```|~~~[\s\S]*?~~~/g,
    /`[^`\n]+`/g,
    /<[^>]+>/g,
    /https?:\/\/[^\s<>"')]+/g,
    /\]\([^)]*\)/g,
  ];
  for (const re of patterns) {
    for (const m of markdown.matchAll(re)) {
      ranges.push([m.index, m.index + m[0].length]);
    }
  }

  return ranges;
}

function isRangeProtected(start, end, protectedRanges) {
  for (const [pStart, pEnd] of protectedRanges) {
    if (start < pEnd && end > pStart) return true;
  }
  return false;
}

function buildLineOffsetIndex(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  return function offsetToPosition(offset) {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return {
      line: lineIdx + 1,
      column: offset - lineStarts[lineIdx] + 1,
    };
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Audit a Tutorial Markdown document against the SAP Naming Center rules.
 *
 * Checks:
 *   1. High-confidence `TRANCHE_RENAME`, `DEPRECATED_NAME`, and `INCORRECT_TERM`
 *      matches outside protected ranges (longest match wins).
 *   2. First-mention abbreviation rule: if an `APPROVED_ABBR` (like `CAP`) is
 *      used in prose before its `canonicalName` (`SAP Cloud Application Programming Model`)
 *      has appeared in the document, emits a `FIRST_MENTION_ABBR` diagnostic
 *      offering 1-click expansion to `"SAP Cloud Application Programming Model (CAP)"`.
 */
export async function auditMarkdownNaming(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];

  const { SELECT } = cds.ql;
  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
  const protectedRanges = computeProtectedMarkdownRanges(markdown);
  const offsetToPos = buildLineOffsetIndex(markdown);

  // Load HIGH-confidence error mappings + APPROVED_ABBR mappings
  const mappings = await SELECT.from(NamingTermMappings)
    .columns(
      'entry_ID',
      'term',
      'termLower',
      'kind',
      'replacementText',
      'firstMentionText',
      'confidence',
      'caseSensitive',
      'ruleSummary',
    )
    .where`confidence = 'HIGH' or kind = 'APPROVED_ABBR'`;

  if (mappings.length === 0) return [];

  const entryIds = [...new Set(mappings.map((m) => m.entry_ID).filter(Boolean))];
  const entries = entryIds.length > 0
    ? await SELECT.from(NamingEntries)
      .columns('ID', 'requestId', 'canonicalName', 'brandUrl', 'approvedAbbreviation')
      .where({ ID: { in: entryIds } })
    : [];
  const entryById = new Map(entries.map((e) => [e.ID, e]));

  const textLower = markdown.toLowerCase();
  const diagnostics = [];
  const occupiedSpans = [];

  // Sort HIGH error rules longest-first so specific editions match before shorter substrings
  const errorRules = mappings
    .filter((m) => m.confidence === 'HIGH' && m.kind !== 'APPROVED_ABBR')
    .filter((m) => textLower.includes(m.termLower))
    .sort((a, b) => b.term.length - a.term.length);

  for (const rule of errorRules) {
    const parent = entryById.get(rule.entry_ID);
    const flags = rule.caseSensitive ? 'g' : 'gi';
    const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, flags);
    for (const match of markdown.matchAll(rx)) {
      const start = match.index;
      const end = start + match[0].length;
      if (isRangeProtected(start, end, protectedRanges)) continue;
      if (occupiedSpans.some(([s, e]) => start < e && end > s)) continue;

      // Skip if the matched span is already part of the canonical name at that position
      if (parent?.canonicalName) {
        const canonLen = parent.canonicalName.length;
        const surrounding = markdown.slice(Math.max(0, start - canonLen), Math.min(markdown.length, end + canonLen));
        if (surrounding.toLowerCase().includes(parent.canonicalName.toLowerCase()) && rule.term.length < canonLen) {
          continue;
        }
      }

      occupiedSpans.push([start, end]);
      const startPos = offsetToPos(start);
      const endPos = offsetToPos(end);
      diagnostics.push({
        kind: rule.kind,
        confidence: rule.confidence,
        matchedText: match[0],
        replacementText: rule.replacementText,
        firstMentionText: rule.firstMentionText,
        canonicalName: parent?.canonicalName ?? rule.replacementText,
        requestId: parent?.requestId ?? null,
        brandUrl: parent?.brandUrl ?? null,
        ruleSummary: rule.ruleSummary,
        line: startPos.line,
        column: startPos.column,
        endLine: endPos.line,
        endColumn: endPos.column,
        startOffset: start,
        endOffset: end,
      });
    }
  }

  // First-mention check for APPROVED_ABBR (e.g., using "CAP" before "SAP Cloud Application Programming Model")
  const abbrRules = mappings.filter((m) => m.kind === 'APPROVED_ABBR' && m.term.length >= 3);
  for (const rule of abbrRules) {
    const parent = entryById.get(rule.entry_ID);
    if (!parent?.canonicalName) continue;
    const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, 'g');
    let firstAbbrMatch = null;
    for (const m of markdown.matchAll(rx)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isRangeProtected(start, end, protectedRanges)) continue;
      if (occupiedSpans.some(([s, e]) => start < e && end > s)) continue;
      firstAbbrMatch = { start, end, text: m[0] };
      break;
    }
    if (!firstAbbrMatch) continue;

    // Check if the full canonical name appears anywhere up to (or immediately surrounding) firstAbbrMatch
    const prefixAndContext = markdown.slice(0, Math.min(markdown.length, firstAbbrMatch.end + parent.canonicalName.length + 5)).toLowerCase();
    if (!prefixAndContext.includes(parent.canonicalName.toLowerCase())) {
      const startPos = offsetToPos(firstAbbrMatch.start);
      const endPos = offsetToPos(firstAbbrMatch.end);
      diagnostics.push({
        kind: 'APPROVED_ABBR',
        confidence: 'CONTEXTUAL',
        matchedText: firstAbbrMatch.text,
        replacementText: `${parent.canonicalName} (${rule.term})`,
        firstMentionText: `${parent.canonicalName} (${rule.term})`,
        canonicalName: parent.canonicalName,
        requestId: parent.requestId,
        brandUrl: parent.brandUrl,
        ruleSummary: `Spell out "${parent.canonicalName} (${rule.term})" on first mention before using the abbreviation "${rule.term}".`,
        line: startPos.line,
        column: startPos.column,
        endLine: endPos.line,
        endColumn: endPos.column,
        startOffset: firstAbbrMatch.start,
        endOffset: firstAbbrMatch.end,
      });
    }
  }

  return diagnostics.sort((a, b) => a.startOffset - b.startOffset);
}
