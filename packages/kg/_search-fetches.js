// srv/lib/kg/_search-fetches.js
//
// Shared DB fetch helpers for KG-based search / concept expansion.
//
// Extracted from srv/lib/kg/joule-tool-expand-concepts.js so both that tool
// AND srv/lib/search-kg-signal.js (issue #945) go through one place. The
// underscore-prefix naming matches existing internal-helper conventions in
// the repo (see srv/lib/_classify-rebuild-mode.js, srv/lib/_tutorials-table.js).
//
// HANA vs SQLite branching lives here — callers pass a CDS db handle and
// don't have to think about dialects. Both variants use raw `db.run()` with
// positional placeholders (no `cds.ql` builder mixing).
//
// #1113: HANA folds UNQUOTED aliases to uppercase — all HANA-branch aliases
// MUST be double-quoted (e.g. `ID as "id"`) so raw db.run() rows come back
// with the lowercase keys consumers read. Verified by live probe. SQLite
// branches use physical lowercase column names and stay unquoted (SQLite is
// case-insensitive and does not uppercase unquoted aliases).
//
// See also: srv/lib/kg/concept-embedding-query.js — the cosine layer over
// Concepts.embedding (BLOB, Float32 LE, 1536 dims) — for the LOB-locator
// avoidance pattern this file mirrors.

import { SEARCH_EXPANSION_STOPWORDS } from '@tutorials/core/naming-queries.js'

export function isHana(db) {
  return db?.kind === 'hana' || db?.options?.kind === 'hana'
}

/**
 * Fetch ConceptEdges outgoing from the given source concept IDs.
 * Only predicates `requires` and `relatedTo` are walked (the two supported
 * concept-to-concept relations in v1). Returns an array of
 *   { source_id, target_id, predicate, confidence }
 * with lowercased keys regardless of dialect.
 */
export async function fetchEdges(db, sourceIds) {
  if (!Array.isArray(sourceIds) || sourceIds.length === 0) return []
  const placeholders = sourceIds.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT SOURCE_ID as "source_id", TARGET_ID as "target_id", PREDICATE as "predicate", CONFIDENCE as "confidence"
       FROM COM_SAP_DEVELOPERS_IMS_CONCEPTEDGES
       WHERE PREDICATE IN ('requires','relatedTo') AND SOURCE_ID IN (${placeholders})`,
      sourceIds,
    ) || []
  }
  return await db.run(
    `SELECT source_ID as source_id, target_ID as target_id, predicate, confidence
     FROM com_sap_developers_ims_ConceptEdges
     WHERE predicate IN ('requires','relatedTo') AND source_ID IN (${placeholders})`,
    sourceIds,
  ) || []
}

/**
 * Hydrate Concept metadata (id, slug, name) for a set of concept IDs,
 * respecting the publish gate: status='ACTIVE' AND publishedAt IS NOT NULL
 * AND mergedInto IS NULL. NEVER selects the embedding BLOB alongside the
 * metadata (LOB locator would expire before consumption on HANA).
 */
export async function fetchConceptsByIds(db, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT ID as "id", SLUG as "slug", NAME as "name"
       FROM COM_SAP_DEVELOPERS_IMS_CONCEPTS
       WHERE ID IN (${placeholders})
         AND STATUS = 'ACTIVE' AND PUBLISHEDAT IS NOT NULL AND MERGEDINTO_ID IS NULL`,
      ids,
    ) || []
  }
  return await db.run(
    `SELECT ID as id, slug, name FROM com_sap_developers_ims_Concepts
     WHERE ID IN (${placeholders})
       AND status = 'ACTIVE' AND publishedAt IS NOT NULL AND mergedInto_ID IS NULL`,
    ids,
  ) || []
}

/**
 * Fetch TutorialConceptLinks (predicate='teaches') for the given concept IDs,
 * joined to Tutorials for slug + title. Returns
 *   { concept_id, tutorial_id, confidence, tutorial_slug, title }
 * with lowercased keys regardless of dialect.
 */
export async function fetchLinks(db, conceptIds) {
  if (!Array.isArray(conceptIds) || conceptIds.length === 0) return []
  const placeholders = conceptIds.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT l.CONCEPT_ID as "concept_id", l.TUTORIAL_ID as "tutorial_id", l.CONFIDENCE as "confidence",
              t.SLUG as "tutorial_slug", t.TITLE as "title"
       FROM COM_SAP_DEVELOPERS_IMS_TUTORIALCONCEPTLINKS l
       JOIN COM_SAP_DEVELOPERS_IMS_TUTORIALS t ON t.ID = l.TUTORIAL_ID
       WHERE l.PREDICATE = 'teaches' AND l.CONCEPT_ID IN (${placeholders})
         AND (t.STATUS IS NULL OR t.STATUS = 'ACTIVE')
         AND (t.VISIBILITY IS NULL OR t.VISIBILITY = 'LISTED')`,
      conceptIds,
    ) || []
  }
  return await db.run(
    `SELECT l.concept_ID as concept_id, l.tutorial_ID as tutorial_id, l.confidence,
            t.slug as tutorial_slug, t.title
     FROM com_sap_developers_ims_TutorialConceptLinks l
     JOIN com_sap_developers_ims_Tutorials t ON t.ID = l.tutorial_ID
     WHERE l.predicate = 'teaches' AND l.concept_ID IN (${placeholders})
       AND (t.status IS NULL OR t.status = 'ACTIVE')
       AND (t.visibility IS NULL OR t.visibility = 'LISTED')`,
    conceptIds,
  ) || []
}

/**
 * Hydrate Tutorial metadata (id, slug, title) for a set of tutorial IDs.
 * Sibling of `fetchConceptsByIds` — same two-phase "IDs first, then metadata"
 * pattern that avoids selecting BLOBs alongside metadata on HANA. Added by
 * #1113 as the metadata-hydration step for the rewritten on-demand cosine
 * rank (srv/lib/kg/on-demand-cosine-rank.js), which fetches tutorial IDs
 * from a HANA cosine query and hydrates slug/title in a second small query.
 *
 * Returns rows with lowercased keys regardless of dialect. Rows that don't
 * exist are silently dropped.
 */
export async function fetchTutorialsByIds(db, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT ID as "id", SLUG as "slug", TITLE as "title"
       FROM COM_SAP_DEVELOPERS_IMS_TUTORIALS
       WHERE ID IN (${placeholders})
         AND (VISIBILITY IS NULL OR VISIBILITY = 'LISTED')`,
      ids,
    ) || []
  }
  return await db.run(
    `SELECT ID as id, slug, title
     FROM com_sap_developers_ims_Tutorials
     WHERE ID IN (${placeholders})
       AND (visibility IS NULL OR visibility = 'LISTED')`,
    ids,
  ) || []
}

/**
 * Resolve anchor tutorial slugs → their KgCommunity fingerprints (#1171).
 * Only tutorial-typed vertices. Bounded `.in()` — callers pass a small anchor
 * set (<= COMMUNITY_TOP_K). Returns rows { slug, communityFingerprint } with
 * lowercased keys regardless of dialect.
 */
export async function fetchCommunityFingerprints(db, slugs) {
  if (!Array.isArray(slugs) || slugs.length === 0) return []
  const placeholders = slugs.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT SLUG as "slug", COMMUNITYFINGERPRINT as "communityFingerprint"
       FROM COM_SAP_DEVELOPERS_IMS_KGCOMMUNITY
       WHERE VERTEXTYPE = 'tutorial' AND SLUG IN (${placeholders})`,
      slugs,
    ) || []
  }
  return await db.run(
    `SELECT slug, communityFingerprint
     FROM com_sap_developers_ims_KgCommunity
     WHERE vertexType = 'tutorial' AND slug IN (${placeholders})`,
    slugs,
  ) || []
}

/**
 * Fetch tutorial-typed members of the given community fingerprints (#1171).
 * The fingerprint set is small (<= COMMUNITY_TOP_K distinct) so `.in()` is
 * packet-safe; the RETURNED member set is capped at `cap` rows defensively
 * (communities are small, but a pathological cluster shouldn't unbounded the
 * fragment). Node-side de-dup/exclusion happens in the caller. Returns rows
 * { slug, communityFingerprint } with lowercased keys regardless of dialect.
 */
export async function fetchCommunityMembers(db, fingerprints, cap) {
  if (!Array.isArray(fingerprints) || fingerprints.length === 0) return []
  const limit = Number.isInteger(cap) && cap > 0 ? cap : 200
  const placeholders = fingerprints.map(() => '?').join(',')
  if (isHana(db)) {
    return await db.run(
      `SELECT SLUG as "slug", COMMUNITYFINGERPRINT as "communityFingerprint"
       FROM COM_SAP_DEVELOPERS_IMS_KGCOMMUNITY
       WHERE VERTEXTYPE = 'tutorial' AND COMMUNITYFINGERPRINT IN (${placeholders})
       LIMIT ${limit}`,
      fingerprints,
    ) || []
  }
  return await db.run(
    `SELECT slug, communityFingerprint
     FROM com_sap_developers_ims_KgCommunity
     WHERE vertexType = 'tutorial' AND communityFingerprint IN (${placeholders})
     LIMIT ${limit}`,
    fingerprints,
  ) || []
}

/**
 * The 8 external-content UNION arms. Each maps a content-type key to its
 * table, link table, link->content FK, and (optionally) an endDate column.
 * `endCol` is null for every type except community-event (only entity with a
 * date-aware TTL). NCLOB `description` is intentionally never selected.
 *
 * #1125. Mirrors the HANA/SQLite dialect branching in fetchLinks.
 */
const EXTERNAL_ARMS = [
  { type: 'learning-journey',  base: 'LearningJourneys',   link: 'LearningJourneyConceptLinks',   fk: 'journey',  endCol: null },
  { type: 'blog-post',         base: 'BlogPosts',          link: 'BlogPostConceptLinks',          fk: 'post',     endCol: null },
  { type: 'discovery-mission', base: 'DiscoveryMissions',  link: 'DiscoveryMissionConceptLinks',  fk: 'mission',  endCol: null },
  { type: 'video',             base: 'Videos',             link: 'VideoConceptLinks',             fk: 'video',    endCol: null },
  { type: 'api-doc',           base: 'ApiDocs',            link: 'ApiDocConceptLinks',            fk: 'apiDoc',   endCol: null },
  { type: 'sample',            base: 'Samples',            link: 'SampleConceptLinks',            fk: 'sample',   endCol: null },
  { type: 'help-doc',          base: 'HelpDocs',           link: 'HelpDocConceptLinks',           fk: 'helpDoc',  endCol: null },
  { type: 'community-event',   base: 'CommunityEvents',    link: 'CommunityEventConceptLinks',    fk: 'event',    endCol: 'endDate' },
]

/**
 * Fetch external-content links for the given concept IDs, UNIONing all 8
 * external link tables back to their content rows. Returns rows shaped
 *   { content_type, concept_id, slug, title, url, confidence, last_seen_at, end_date }
 * with lowercased keys regardless of dialect. `end_date` is null except for
 * community-event rows.
 *
 * @param {object} db          CDS db handle (SQLite or HANA)
 * @param {string[]} conceptIds
 * @param {{types?: string[]}} [opts]  optional content-type allowlist
 * @returns {Promise<Array<object>>}
 */
export async function fetchExternalContentLinks(db, conceptIds, { types } = {}) {
  if (!Array.isArray(conceptIds) || conceptIds.length === 0) return []
  const allow = Array.isArray(types) && types.length ? new Set(types) : null
  const arms = EXTERNAL_ARMS.filter((a) => !allow || allow.has(a.type))
  if (arms.length === 0) return []

  const placeholders = conceptIds.map(() => '?').join(',')

  if (isHana(db)) {
    // HANA: physical table names are UPPERCASE with underscores; aliases
    // double-quoted lowercase so raw rows carry lowercase keys (#1113).
    const selects = arms.map((a) => {
      const baseTbl = `COM_SAP_DEVELOPERS_IMS_EXTERNAL_${a.base.toUpperCase()}`
      const linkTbl = `COM_SAP_DEVELOPERS_IMS_EXTERNAL_${a.link.toUpperCase()}`
      const fkCol = `${a.fk.toUpperCase()}_ID`
      const endExpr = a.endCol ? `b.${a.endCol.toUpperCase()}` : 'NULL'
      return `SELECT '${a.type}' as "content_type", l.CONCEPT_ID as "concept_id",
                     b.SLUG as "slug", b.TITLE as "title", b.URL as "url",
                     l.CONFIDENCE as "confidence", b.LASTSEENAT as "last_seen_at",
                     ${endExpr} as "end_date"
              FROM ${linkTbl} l JOIN ${baseTbl} b ON b.ID = l.${fkCol}
              WHERE l.CONCEPT_ID IN (${placeholders})`
    })
    const params = arms.flatMap(() => conceptIds)
    return await db.run(selects.join('\nUNION ALL\n'), params) || []
  }

  // SQLite: logical table names with dotted namespace; physical lowercase
  // columns. cds.deploy maps `com.sap.developers.ims.external.ApiDocs` to
  // table `com_sap_developers_ims_external_ApiDocs`.
  const selects = arms.map((a) => {
    const baseTbl = `com_sap_developers_ims_external_${a.base}`
    const linkTbl = `com_sap_developers_ims_external_${a.link}`
    const fkCol = `${a.fk}_ID`
    const endExpr = a.endCol ? `b.${a.endCol}` : 'NULL'
    return `SELECT '${a.type}' as content_type, l.concept_ID as concept_id,
                   b.slug as slug, b.title as title, b.url as url,
                   l.confidence as confidence, b.lastSeenAt as last_seen_at,
                   ${endExpr} as end_date
            FROM ${linkTbl} l JOIN ${baseTbl} b ON b.ID = l.${fkCol}
            WHERE l.concept_ID IN (${placeholders})`
  })
  const params = arms.flatMap(() => conceptIds)
  return await db.run(selects.join('\nUNION ALL\n'), params) || []
}

// ---------------------------------------------------------------------------
// Naming Center + ConceptAliases deterministic concept-seed resolution (#3480)
// ---------------------------------------------------------------------------

const NAMING_SEED_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'for', 'from',
  'get', 'how', 'in', 'is', 'it', 'my', 'new', 'of', 'on', 'or', 'sap', 'set',
  'the', 'to', 'up', 'use', 'using', 'what', 'with', 'your',
])

const MAX_NAMING_LOOKUP_KEYS = 30
const NAMING_EXACT_SEED_SCORE = 0.95
const NAMING_SUBPHRASE_BASE_SCORE = 0.85
const MAX_NAMING_ONLY_SLOTS_WITH_COSINE = 2

/**
 * Extract bounded lowercase lookup keys (full phrase, multi-word n-grams up to
 * 4 words, and meaningful single tokens >= 3 chars) for deterministic
 * ConceptAliases and NamingTermMappings resolution. Keeps 3-char SAP acronyms
 * (`cap`, `btp`, `cpi`, `sac`, `bas`, `rap`, `ui5`) while rejecting 2-char
 * ambiguous tokens (`ai`, `ui`, `ml`) as sub-phrase triggers and filtering
 * common English stopwords and bare `"sap"`.
 *
 * @param {string} phrase
 * @returns {{ qLower: string, keys: string[] }}
 */
export function extractNamingLookupKeys(phrase) {
  const qLower = String(phrase || '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!qLower) return { qLower: '', keys: [] }

  const keySet = new Set([qLower])
  const words = qLower.match(/[a-z0-9][a-z0-9.+#/-]*/g) || []

  // Longer contiguous n-grams first (4 → 2 words) so multi-word product names
  // like "sap cloud platform" or "sap cpi" aren't crowded out of the cap.
  for (let n = Math.min(4, words.length); n >= 2; n--) {
    for (let i = 0; i <= words.length - n; i++) {
      if (keySet.size >= MAX_NAMING_LOOKUP_KEYS) break
      const gram = words.slice(i, i + n).join(' ')
      if (gram.length >= 3) keySet.add(gram)
    }
    if (keySet.size >= MAX_NAMING_LOOKUP_KEYS) break
  }

  // Meaningful single tokens (>= 3 chars, non-stopword) for acronyms like CAP/BTP/CPI.
  for (const w of words) {
    if (keySet.size >= MAX_NAMING_LOOKUP_KEYS) break
    if (w.length >= 3 && !NAMING_SEED_STOPWORDS.has(w)) {
      keySet.add(w)
    }
  }

  return { qLower, keys: [...keySet] }
}

/**
 * Deterministically resolve published, ACTIVE Concepts matching a user query
 * via `ConceptAliases` and linked `NamingEntries` / `NamingTermMappings`
 * (including short approved abbreviations and deprecated/incorrect names).
 *
 * For `ConceptAliases`, LLM-generated aliases (`source = 'LLM'`) only trigger
 * on exact full-phrase matches; sub-phrase/token matches require authoritative
 * sources (`source != 'LLM'`, e.g. `NAMING_CENTER` / `MANUAL`) so generic LLM
 * aliases like "api" or "app" cannot pollute multi-word queries.
 *
 * Fail-open: returns `[]` if any table is absent or a query fails. Never
 * selects embedding/NCLOB columns so it is HANA LOB-safe.
 *
 * @param {object} db
 * @param {string} phrase
 * @param {number} [limit=5]
 * @returns {Promise<Array<{ id: string, slug: string, name: string, score: number }>>}
 */
export async function resolveNamingConceptSeeds(db, phrase, limit = 5) {
  const { qLower, keys } = extractNamingLookupKeys(phrase)
  if (keys.length === 0) return []

  const placeholders = keys.map(() => '?').join(',')
  const hana = isHana(db)

  // Single UNION ALL round-trip (avoids spawning extra pool connections on
  // in-memory SQLite test DBs and cuts HANA round-trips from 4 to 1).
  // #3517: Include CONTEXTUAL mappings for APPROVED_ABBR (always stored as
  // CONTEXTUAL by naming-workbook-parser.js) and distinctive single-word codenames
  // like "Steampunk" (INCORRECT_TERM + CONTEXTUAL). Plain-English stopwords and
  // ambiguous short abbreviations are guarded in JS below via SEARCH_EXPANSION_STOPWORDS
  // and distinct-concept-count checks.
  const sql = hana
    ? `SELECT c.ID as "id", c.SLUG as "slug", c.NAME as "name", a.ALIASLOWER as "matched_key", a.SOURCE as "alias_source"
         FROM COM_SAP_DEVELOPERS_IMS_CONCEPTALIASES a
         JOIN COM_SAP_DEVELOPERS_IMS_CONCEPTS c ON c.ID = a.CONCEPT_ID
         WHERE a.ALIASLOWER IN (${placeholders})
           AND c.STATUS = 'ACTIVE' AND c.PUBLISHEDAT IS NOT NULL AND c.MERGEDINTO_ID IS NULL
       UNION ALL
       SELECT c.ID as "id", c.SLUG as "slug", c.NAME as "name", m.TERMLOWER as "matched_key",
              CASE WHEN m.CONFIDENCE = 'HIGH' THEN 'NAMING_CENTER'
                   WHEN m.KIND = 'APPROVED_ABBR' THEN 'NAMING_ABBR_CONTEXTUAL'
                   ELSE 'NAMING_CONTEXTUAL' END as "alias_source"
         FROM COM_SAP_DEVELOPERS_IMS_NAMINGTERMMAPPINGS m
         JOIN COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES e ON e.ID = m.ENTRY_ID
         JOIN COM_SAP_DEVELOPERS_IMS_CONCEPTS c ON c.ID = e.CONCEPT_ID
         WHERE m.TERMLOWER IN (${placeholders})
           AND m.KIND IN ('DEPRECATED_NAME','TRANCHE_RENAME','INCORRECT_TERM','APPROVED_ABBR','CANONICAL_NAME')
           AND (m.CONFIDENCE = 'HIGH' OR m.CONFIDENCE = 'CONTEXTUAL')
           AND (e.STATUS IS NULL OR e.STATUS = 'Approved')
           AND c.STATUS = 'ACTIVE' AND c.PUBLISHEDAT IS NOT NULL AND c.MERGEDINTO_ID IS NULL
       UNION ALL
       SELECT c.ID as "id", c.SLUG as "slug", c.NAME as "name", LOWER(e.CANONICALNAME) as "matched_key", 'NAMING_CENTER' as "alias_source"
         FROM COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES e
         JOIN COM_SAP_DEVELOPERS_IMS_CONCEPTS c ON c.ID = e.CONCEPT_ID
         WHERE LOWER(e.CANONICALNAME) IN (${placeholders})
           AND (e.STATUS IS NULL OR e.STATUS = 'Approved')
           AND c.STATUS = 'ACTIVE' AND c.PUBLISHEDAT IS NOT NULL AND c.MERGEDINTO_ID IS NULL
       UNION ALL
       SELECT c.ID as "id", c.SLUG as "slug", c.NAME as "name", LOWER(e.APPROVEDABBREVIATION) as "matched_key", 'NAMING_ABBR_CONTEXTUAL' as "alias_source"
         FROM COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES e
         JOIN COM_SAP_DEVELOPERS_IMS_CONCEPTS c ON c.ID = e.CONCEPT_ID
         WHERE LOWER(e.APPROVEDABBREVIATION) IN (${placeholders})
           AND (e.STATUS IS NULL OR e.STATUS = 'Approved')
           AND c.STATUS = 'ACTIVE' AND c.PUBLISHEDAT IS NOT NULL AND c.MERGEDINTO_ID IS NULL`
    : `SELECT c.ID as id, c.slug as slug, c.name as name, a.aliasLower as matched_key, a.source as alias_source
         FROM com_sap_developers_ims_ConceptAliases a
         JOIN com_sap_developers_ims_Concepts c ON c.ID = a.concept_ID
         WHERE a.aliasLower IN (${placeholders})
           AND c.status = 'ACTIVE' AND c.publishedAt IS NOT NULL AND c.mergedInto_ID IS NULL
       UNION ALL
       SELECT c.ID as id, c.slug as slug, c.name as name, m.termLower as matched_key,
              CASE WHEN m.confidence = 'HIGH' THEN 'NAMING_CENTER'
                   WHEN m.kind = 'APPROVED_ABBR' THEN 'NAMING_ABBR_CONTEXTUAL'
                   ELSE 'NAMING_CONTEXTUAL' END as alias_source
         FROM com_sap_developers_ims_NamingTermMappings m
         JOIN com_sap_developers_ims_NamingEntries e ON e.ID = m.entry_ID
         JOIN com_sap_developers_ims_Concepts c ON c.ID = e.concept_ID
         WHERE m.termLower IN (${placeholders})
           AND m.kind IN ('DEPRECATED_NAME','TRANCHE_RENAME','INCORRECT_TERM','APPROVED_ABBR','CANONICAL_NAME')
           AND (m.confidence = 'HIGH' OR m.confidence = 'CONTEXTUAL')
           AND (e.status IS NULL OR e.status = 'Approved')
           AND c.status = 'ACTIVE' AND c.publishedAt IS NOT NULL AND c.mergedInto_ID IS NULL
       UNION ALL
       SELECT c.ID as id, c.slug as slug, c.name as name, LOWER(e.canonicalName) as matched_key, 'NAMING_CENTER' as alias_source
         FROM com_sap_developers_ims_NamingEntries e
         JOIN com_sap_developers_ims_Concepts c ON c.ID = e.concept_ID
         WHERE LOWER(e.canonicalName) IN (${placeholders})
           AND (e.status IS NULL OR e.status = 'Approved')
           AND c.status = 'ACTIVE' AND c.publishedAt IS NOT NULL AND c.mergedInto_ID IS NULL
       UNION ALL
       SELECT c.ID as id, c.slug as slug, c.name as name, LOWER(e.approvedAbbreviation) as matched_key, 'NAMING_ABBR_CONTEXTUAL' as alias_source
         FROM com_sap_developers_ims_NamingEntries e
         JOIN com_sap_developers_ims_Concepts c ON c.ID = e.concept_ID
         WHERE LOWER(e.approvedAbbreviation) IN (${placeholders})
           AND (e.status IS NULL OR e.status = 'Approved')
           AND c.status = 'ACTIVE' AND c.publishedAt IS NOT NULL AND c.mergedInto_ID IS NULL`

  let rows = []
  try {
    rows = (await db.run(sql, [...keys, ...keys, ...keys, ...keys])) || []
  } catch {
    return []
  }

  // Count distinct concepts per matched key for contextual abbreviations / short
  // contextual terms so ambiguous 3-4 char codes shared by >2 concepts are skipped.
  const conceptsPerContextualKey = new Map()
  for (const row of rows) {
    if (!row?.id || !row.matched_key) continue
    const src = String(row.alias_source || '').toUpperCase()
    if (src !== 'NAMING_CONTEXTUAL' && src !== 'NAMING_ABBR_CONTEXTUAL') continue
    const k = String(row.matched_key).toLowerCase()
    let set = conceptsPerContextualKey.get(k)
    if (!set) { set = new Set(); conceptsPerContextualKey.set(k, set) }
    set.add(row.id)
  }

  const byId = new Map()
  for (const row of rows) {
    if (!row?.id || !row.slug || !row.name || !row.matched_key) continue
    const keyLower = String(row.matched_key).toLowerCase()
    const isExact = keyLower === qLower
    const sourceUpper = String(row.alias_source || '').toUpperCase()
    // LLM-generated aliases only trigger on exact full-phrase match, never on
    // incidental sub-tokens, to prevent generic-word pollution.
    if (!isExact && sourceUpper === 'LLM') continue
    // CONTEXTUAL Naming Center rules & abbreviations share the same stopword
    // and ambiguity guardrails as expandQueryWithNaming().
    if (sourceUpper === 'NAMING_CONTEXTUAL' || sourceUpper === 'NAMING_ABBR_CONTEXTUAL') {
      if (SEARCH_EXPANSION_STOPWORDS.has(keyLower)) continue
      const conceptCount = conceptsPerContextualKey.get(keyLower)?.size ?? 0
      if (keyLower.length <= 4 && conceptCount > 2) continue
      if (!isExact && sourceUpper === 'NAMING_CONTEXTUAL' && keyLower.length < 4) continue
    }
    const score = isExact
      ? NAMING_EXACT_SEED_SCORE
      : Math.min(0.92, NAMING_SUBPHRASE_BASE_SCORE + keyLower.length * 0.002)
    const existing = byId.get(row.id)
    if (!existing || score > existing.score) {
      byId.set(row.id, { id: row.id, slug: row.slug, name: row.name, score })
    }
  }

  const cap = Number.isInteger(limit) && limit > 0 ? limit : 5
  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, cap)
}

/**
 * Merge cosine concept seeds with deterministic Naming/Alias seeds.
 * Takes `Math.max(cosineScore, aliasScore)` for overlapping concepts.
 * When positive-score cosine seeds are present, caps net-new naming-only
 * additions to `Math.min(2, limit)` so incidental alias hits never crowd out
 * semantic cosine seeds.
 */
export function mergeConceptSeeds(cosineSeeds, aliasSeeds, limit = 5) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 5
  const positiveCosine = (cosineSeeds || []).filter((s) => s?.id && (Number(s.score) || 0) > 0)
  const sortedAliases = [...(aliasSeeds || [])]
    .filter((a) => a?.id)
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))

  const merged = new Map()
  for (const s of cosineSeeds || []) {
    if (!s?.id) continue
    merged.set(s.id, { ...s })
  }

  const maxNewNaming = positiveCosine.length > 0
    ? Math.min(MAX_NAMING_ONLY_SLOTS_WITH_COSINE, cap)
    : cap
  let addedNamingOnly = 0

  for (const a of sortedAliases) {
    const prev = merged.get(a.id)
    if (prev && (Number(prev.score) || 0) > 0) {
      prev.score = Math.max(Number(prev.score) || 0, Number(a.score) || 0)
    } else if (addedNamingOnly < maxNewNaming) {
      merged.set(a.id, { ...a })
      addedNamingOnly++
    }
  }

  return [...merged.values()].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0)).slice(0, cap)
}
