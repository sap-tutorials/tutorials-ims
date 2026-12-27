// srv/lib/prompt-optimizer/kg-retriever.js
// Stage 3: SAP Developer Knowledge Graph, Tutorials/Missions, and optional
// Developer Memory (#3476) retrieval (#3477).
//
// Follows #2810 forward rule:
//   - On HANA: DB-native VECTOR_EMBEDDING(..., 'QUERY', 'text-embedding-3-small.1', TUTORIALS_AICORE)
//     + COSINE_SIMILARITY via raw parameterized db.run() (never mixing BLOBs in CDS QL),
//     plus published Missions retrieval in parallel.
//   - On SQLite / fail-open fallback: computeKgSignal() (real topConcepts/slugScores
//     shape; zero-cost Naming/Alias mode unless embedClient is provided) + SQL-filtered
//     lexical queries over published Concepts, Tutorials, and Missions.
//
// Strict visibility invariants:
//   - Concepts:  status = 'ACTIVE' AND publishedAt IS NOT NULL (no VETOED/RETIRED/MERGED).
//   - Tutorials: status = 'ACTIVE' (or null legacy) AND visibility NOT IN ('UNLISTED', 'ROLE_GATED').
//   - Missions:  status = 'ACTIVE' AND published = true (rejects null/false/INACTIVE).

import cds from '@sap/cds';
import { computeKgSignal } from '../search-kg-signal.js';
import { listActiveMemories } from '../memory/memory-store.js';
import { SAP_DOMAINS, TECH_PILLARS } from './constants.js';
import { reserveAnonymousEmbedding } from '../anonymous-embedding-budget.js';

const { SELECT } = cds.ql;
const LOG = cds.log('prompt-optimizer');

const HANA_CONCEPTS_TABLE = 'COM_SAP_DEVELOPERS_IMS_CONCEPTS';
const HANA_TUTORIAL_EMB_TABLE = 'COM_SAP_DEVELOPERS_IMS_TUTORIALEMBEDDING';
const HANA_TUTORIALS_TABLE = 'COM_SAP_DEVELOPERS_IMS_TUTORIALS';
const HANA_AICORE_REMOTE_SOURCE = 'TUTORIALS_AICORE';
const HANA_EMBEDDING_MODEL = 'text-embedding-3-small.1';

const EXCLUDED_TUTORIAL_STATUSES = new Set(['INACTIVE', 'DELETED', 'ARCHIVED']);
const EXCLUDED_TUTORIAL_VISIBILITIES = new Set(['UNLISTED', 'ROLE_GATED']);
const MIN_VECTOR_SCORE = 0.25;

// Zero-cost embedClient returning null so computeKgSignal runs its deterministic
// Naming/Alias concept-seed path without making an external Node AI Core
// embedding call (and without emitting embed-failure warning noise).
const NO_EXTERNAL_EMBED_CLIENT = Object.freeze({
  async embed() {
    return null;
  },
});

export function isHanaDb(db) {
  return (
    db?.kind === 'hana' ||
    db?.options?.kind === 'hana' ||
    db?.constructor?.name === 'HANAService'
  );
}

function isPublicTutorial(row) {
  if (!row) return false;
  const status = String(row.status ?? row.STATUS ?? '').toUpperCase();
  const visibility = String(row.visibility ?? row.VISIBILITY ?? '').toUpperCase();
  if (EXCLUDED_TUTORIAL_STATUSES.has(status)) return false;
  if (EXCLUDED_TUTORIAL_VISIBILITIES.has(visibility)) return false;
  return Boolean(row.slug ?? row.SLUG);
}

function isPublishedConcept(row) {
  if (!row) return false;
  const status = String(row.status ?? row.STATUS ?? '').toUpperCase();
  const publishedAt = row.publishedAt ?? row.PUBLISHEDAT;
  return status === 'ACTIVE' && Boolean(publishedAt);
}

function isPublicMission(row) {
  if (!row) return false;
  const status = String(row.status ?? row.STATUS ?? '').toUpperCase();
  const pub = row.published ?? row.PUBLISHED;
  const isPublished = pub === true || pub === 1 || pub === 'true';
  return status === 'ACTIVE' && isPublished && Boolean(row.slug ?? row.SLUG);
}

function extractQueryTokens(queryText, facets = {}) {
  const parts = [String(queryText || '')];
  for (const dId of facets.domains || []) {
    const d = SAP_DOMAINS.find((x) => x.id === dId);
    if (d) parts.push(d.label);
  }
  for (const pId of facets.pillars || []) {
    const p = TECH_PILLARS.find((x) => x.id === pId);
    if (p) parts.push(p.canonicalName || p.label);
  }
  const combined = parts.join(' ').toLowerCase();
  const stopwords = new Set([
    'build', 'create', 'make', 'with', 'from', 'that', 'this', 'into', 'using',
    'application', 'service', 'prompt', 'please', 'want', 'need', 'should', 'have',
    'the', 'and', 'for', 'are', 'you', 'our', 'can', 'will',
  ]);
  const tokens = combined
    .replace(/[^a-z0-9/+-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stopwords.has(t));
  return [...new Set(tokens)].slice(0, 10);
}

function buildSearchPhrase(promptText, facets = {}) {
  const extra = [];
  for (const pId of facets.pillars || []) {
    const p = TECH_PILLARS.find((x) => x.id === pId);
    if (p) extra.push(p.label);
  }
  for (const dId of facets.domains || []) {
    const d = SAP_DOMAINS.find((x) => x.id === dId);
    if (d) extra.push(d.label);
  }
  const base = String(promptText || '').trim().slice(0, 1500);
  return extra.length > 0 ? `${base} ${extra.join(' ')}`.slice(0, 2000) : base;
}

/**
 * Build a CQN OR-chain of `contains(LOWER(col), token)` predicates so visibility
 * and lexical filtering execute inside SQL rather than scanning arbitrary rows in JS.
 */
function buildTokenOrWhere(columns, tokens) {
  const expr = [];
  for (const token of tokens) {
    for (const col of columns) {
      if (expr.length > 0) expr.push('or');
      expr.push({
        func: 'contains',
        args: [{ func: 'LOWER', args: [{ ref: [col] }] }, { val: token }],
      });
    }
  }
  return expr;
}

/**
 * HANA DB-native two-query vector retrieval via TUTORIALS_AICORE (#2810).
 * Never selects BLOBs via CDS QL; uses parameterized raw db.run().
 * Exported for unit testing of SQL query shape and merge/fallback logic.
 */
export function retrieveViaHanaNativeVector(db, phrase, options = {}) {
  return retrieveNativeVector(db, phrase, options, true);
}

async function retrieveNativeVector(db, phrase, { conceptLimit = 8, tutorialLimit = 8 } = {}, publicBudget) {
  const conceptSql = `
    SELECT TOP ${conceptLimit}
      "ID", "SLUG", "NAME", "DESCRIPTION",
      COSINE_SIMILARITY(
        "EMBEDDINGVEC",
        VECTOR_EMBEDDING(CAST(? AS NVARCHAR(5000)), 'QUERY', '${HANA_EMBEDDING_MODEL}', ${HANA_AICORE_REMOTE_SOURCE})
      ) AS "SEM_SCORE"
    FROM "${HANA_CONCEPTS_TABLE}"
    WHERE "STATUS" = 'ACTIVE'
      AND "PUBLISHEDAT" IS NOT NULL
      AND "EMBEDDINGVEC" IS NOT NULL
    ORDER BY "SEM_SCORE" DESC`;

  const tutorialSql = `
    SELECT TOP ${tutorialLimit * 2}
      t."ID", t."SLUG", t."TITLE", TO_NVARCHAR(SUBSTRING(t."DESCRIPTION", 1, 500)) AS "DESCRIPTION",
      t."PRIMARYTAG", t."AVERAGETIMETOCOMPLETE",
      MAX(COSINE_SIMILARITY(
        e."EMBEDDING",
        VECTOR_EMBEDDING(CAST(? AS NVARCHAR(5000)), 'QUERY', '${HANA_EMBEDDING_MODEL}', ${HANA_AICORE_REMOTE_SOURCE})
      )) AS "SEM_SCORE"
    FROM "${HANA_TUTORIAL_EMB_TABLE}" e
    INNER JOIN "${HANA_TUTORIALS_TABLE}" t ON t."ID" = e."TUTORIAL_ID"
    WHERE e."EMBEDDING" IS NOT NULL
      AND (t."STATUS" IS NULL OR UPPER(t."STATUS") NOT IN ('INACTIVE', 'DELETED', 'ARCHIVED'))
      AND (t."VISIBILITY" IS NULL OR UPPER(t."VISIBILITY") NOT IN ('UNLISTED', 'ROLE_GATED'))
    GROUP BY t."ID", t."SLUG", t."TITLE", TO_NVARCHAR(SUBSTRING(t."DESCRIPTION", 1, 500)), t."PRIMARYTAG", t."AVERAGETIMETOCOMPLETE"
    ORDER BY "SEM_SCORE" DESC`;

  if (publicBudget) {
    // Reserve both expensive operations before launching either query. No await
    // between reservations and launch: exhaustion cannot start a partial pair.
    // This is a conservative operation budget, NOT a provider billing count;
    // HANA's constant VECTOR_EMBEDDING evaluation strategy is not verified.
    reserveAnonymousEmbedding();
    reserveAnonymousEmbedding();
  }
  const [conceptRows, tutorialRows] = await Promise.all([
    db.run(conceptSql, [phrase]),
    db.run(tutorialSql, [phrase]),
  ]);

  const concepts = (conceptRows || [])
    .filter((r) => Number(r.SEM_SCORE ?? r.sem_score ?? 0) >= MIN_VECTOR_SCORE)
    .map((r) => ({
      ID: r.ID ?? r.id,
      slug: String(r.SLUG ?? r.slug ?? '').toLowerCase(),
      name: r.NAME ?? r.name ?? '',
      category: null,
      description: r.DESCRIPTION ?? r.description ?? null,
      score: Number(Number(r.SEM_SCORE ?? r.sem_score ?? 0).toFixed(3)),
      url: `/concepts/${String(r.SLUG ?? r.slug ?? '').toLowerCase()}/`,
    }))
    .filter((c) => c.slug);

  const tutorials = (tutorialRows || [])
    .filter((r) => Number(r.SEM_SCORE ?? r.sem_score ?? 0) >= MIN_VECTOR_SCORE)
    .slice(0, tutorialLimit)
    .map((r) => ({
      ID: r.ID ?? r.id,
      slug: String(r.SLUG ?? r.slug ?? '').toLowerCase(),
      title: r.TITLE ?? r.title ?? '',
      description: r.DESCRIPTION ?? r.description ?? null,
      primaryTag: r.PRIMARYTAG ?? r.primaryTag ?? null,
      time: Number(r.AVERAGETIMETOCOMPLETE ?? r.averageTimeToComplete ?? 0) || null,
      score: Number(Number(r.SEM_SCORE ?? r.sem_score ?? 0).toFixed(3)),
      contentType: 'tutorial',
      url: `/tutorials/${String(r.SLUG ?? r.slug ?? '').toLowerCase()}`,
    }))
    .filter((t) => t.slug);

  return { concepts, tutorials };
}

/**
 * Retrieve public published ACTIVE Missions matching query tokens.
 * Runs on BOTH HANA and SQLite so missions are never dropped when HANA vector hits >= 3.
 * Enforces strict visibility: status = 'ACTIVE' AND published = true (rejects null/false/INACTIVE).
 */
async function retrievePublicMissions(tokens, limit = 3) {
  const { Missions } = cds.entities('com.sap.developers.ims') || {};
  if (!Missions || tokens.length === 0) return [];

  try {
    const tokenFilter = buildTokenOrWhere(['title', 'slug', 'description'], tokens.slice(0, 6));
    const whereClause = [
      { ref: ['status'] }, '=', { val: 'ACTIVE' },
      'and',
      { ref: ['published'] }, '=', { val: true },
      'and',
      { xpr: tokenFilter },
    ];
    const mRows = await SELECT.from(Missions)
      .columns('ID', 'slug', 'title', 'description', 'status', 'published')
      .where(whereClause)
      .orderBy('slug asc')
      .limit(50);

    const missions = [];
    for (const r of mRows || []) {
      if (!isPublicMission(r)) continue;
      const slug = String(r.slug).toLowerCase();
      const hay = `${r.title || ''} ${slug} ${r.description || ''}`.toLowerCase();
      let hits = 0;
      for (const t of tokens) {
        if (hay.includes(t)) hits += 1;
      }
      if (hits > 0) {
        missions.push({
          ID: r.ID,
          slug,
          title: r.title,
          description: r.description ?? null,
          score: Number(Math.min(0.9, 0.32 + hits * 0.14).toFixed(3)),
          contentType: 'mission',
          url: `/mission.${slug}.html`,
        });
      }
    }
    missions.sort((a, b) => b.score - a.score);
    return missions.slice(0, limit);
  } catch (err) {
    LOG.warn('retrievePublicMissions error:', err?.message || err);
    return [];
  }
}

/**
 * Lexical + computeKgSignal() retrieval (primary on SQLite, fail-open supplement on HANA).
 * Uses the real KgSignal shape (`topConcepts`, `slugScores` keyed by lowercase slug)
 * and SQL-filtered visibility + token predicates instead of arbitrary unscoped samples.
 */
async function retrieveViaLexicalAndKg(
  db,
  phrase,
  tokens,
  { conceptLimit = 8, tutorialLimit = 8, embedClient = NO_EXTERNAL_EMBED_CLIENT } = {},
) {
  const entities = cds.entities('com.sap.developers.ims') || {};
  const { Concepts, Tutorials, TutorialConceptLinks } = entities;

  const conceptBySlug = new Map();
  const tutorialBySlug = new Map();

  // 1) computeKgSignal — uses real `topConcepts` & `slugScores` (Map<slug, score>).
  //    By default passes NO_EXTERNAL_EMBED_CLIENT so anonymous 0-LLM analyze runs
  //    deterministic Naming/Alias KG seeds without burning AI Core Node embed tokens.
  try {
    if (phrase && db) {
      const sig = await computeKgSignal({
        phrase: phrase.slice(0, 250),
        db,
        embedClient,
        enabled: true,
        timeoutMs: 2500,
      });

      if (Array.isArray(sig?.topConcepts) && sig.topConcepts.length > 0 && Concepts) {
        const slugs = [...new Set(sig.topConcepts.map((c) => String(c.slug || '').toLowerCase()).filter(Boolean))];
        const scoreBySlug = new Map(sig.topConcepts.map((c) => [String(c.slug || '').toLowerCase(), Number(c.score || 0.75)]));
        if (slugs.length > 0) {
          const rows = await SELECT.from(Concepts)
            .columns('ID', 'slug', 'name', 'description', 'status', 'publishedAt')
            .where({ slug: { in: slugs }, status: 'ACTIVE' })
            .and('publishedAt is not null');
          for (const r of rows || []) {
            if (!isPublishedConcept(r)) continue;
            const slug = String(r.slug).toLowerCase();
            const raw = scoreBySlug.get(slug) ?? 0.75;
            conceptBySlug.set(slug, {
              ID: r.ID,
              slug,
              name: r.name,
              category: null,
              description: r.description ?? null,
              score: Number(Math.min(0.99, Math.max(0.35, raw)).toFixed(3)),
              url: `/concepts/${slug}/`,
            });
          }
        }
      }

      if (sig?.slugScores instanceof Map && sig.slugScores.size > 0 && Tutorials) {
        const tSlugs = [...sig.slugScores.keys()]
          .map((s) => String(s || '').toLowerCase())
          .filter(Boolean)
          .slice(0, tutorialLimit * 2);
        if (tSlugs.length > 0) {
          const tRows = await SELECT.from(Tutorials)
            .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'averageTimeToComplete', 'status', 'visibility')
            .where({ slug: { in: tSlugs } });
          for (const r of tRows || []) {
            if (!isPublicTutorial(r)) continue;
            const slug = String(r.slug).toLowerCase();
            const rawScore = Number(sig.slugScores.get(slug) ?? sig.slugScores.get(r.slug) ?? 0.5);
            tutorialBySlug.set(slug, {
              ID: r.ID,
              slug,
              title: r.title,
              description: r.description ?? null,
              primaryTag: r.primaryTag ?? null,
              time: r.averageTimeToComplete ?? null,
              score: Number(Math.min(0.99, Math.max(0.35, rawScore)).toFixed(3)),
              contentType: 'tutorial',
              url: `/tutorials/${slug}`,
            });
          }
        }
      }
    }
  } catch (err) {
    LOG.debug('computeKgSignal fallback skipped:', err?.message || err);
  }

  // 2) SQL-filtered lexical match over published ACTIVE Concepts
  if (Concepts && tokens.length > 0 && conceptBySlug.size < conceptLimit) {
    try {
      const tokenFilter = buildTokenOrWhere(['name', 'slug', 'description'], tokens.slice(0, 6));
      const whereClause = [
        { ref: ['status'] }, '=', { val: 'ACTIVE' },
        'and',
        { ref: ['publishedAt'] }, 'is not', { val: null },
        'and',
        { xpr: tokenFilter },
      ];
      const conceptRows = await SELECT.from(Concepts)
        .columns('ID', 'slug', 'name', 'description', 'status', 'publishedAt')
        .where(whereClause)
        .orderBy('extractionCount desc', 'slug asc')
        .limit(80);
      for (const r of conceptRows || []) {
        if (!isPublishedConcept(r)) continue;
        const slug = String(r.slug || '').toLowerCase();
        if (!slug || conceptBySlug.has(slug)) continue;
        const hay = `${r.name || ''} ${slug} ${r.description || ''}`.toLowerCase();
        let hits = 0;
        for (const t of tokens) {
          if (hay.includes(t)) hits += 1;
        }
        if (hits > 0) {
          const score = Number(Math.min(0.95, 0.35 + hits * 0.15).toFixed(3));
          conceptBySlug.set(slug, {
            ID: r.ID,
            slug,
            name: r.name,
            category: null,
            description: r.description ?? null,
            score,
            url: `/concepts/${slug}/`,
          });
        }
      }
    } catch (err) {
      LOG.warn('lexical concept retrieval error:', err?.message || err);
    }
  }

  // 3) Linked tutorials via TutorialConceptLinks for matched concepts
  const matchedConceptIds = [...conceptBySlug.values()].map((c) => c.ID).filter(Boolean);
  if (TutorialConceptLinks && Tutorials && matchedConceptIds.length > 0 && tutorialBySlug.size < tutorialLimit) {
    try {
      const links = await SELECT.from(TutorialConceptLinks)
        .columns('tutorial_ID', 'concept_ID', 'predicate', 'confidence')
        .where({ concept_ID: { in: matchedConceptIds } })
        .orderBy('confidence desc')
        .limit(80);
      const tIds = [...new Set((links || []).map((l) => l.tutorial_ID).filter(Boolean))];
      if (tIds.length > 0) {
        const tRows = await SELECT.from(Tutorials)
          .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'averageTimeToComplete', 'status', 'visibility')
          .where({ ID: { in: tIds } });
        for (const r of tRows || []) {
          if (!isPublicTutorial(r)) continue;
          const slug = String(r.slug).toLowerCase();
          if (tutorialBySlug.has(slug)) continue;
          tutorialBySlug.set(slug, {
            ID: r.ID,
            slug,
            title: r.title,
            description: r.description ?? null,
            primaryTag: r.primaryTag ?? null,
            time: r.averageTimeToComplete ?? null,
            score: 0.72,
            contentType: 'tutorial',
            url: `/tutorials/${slug}`,
          });
        }
      }
    } catch (err) {
      LOG.warn('linked tutorial retrieval error:', err?.message || err);
    }
  }

  // 4) SQL-filtered lexical match over public Tutorials (visibility + token WHERE in SQL)
  if (Tutorials && tokens.length > 0 && tutorialBySlug.size < tutorialLimit) {
    try {
      const tokenFilter = buildTokenOrWhere(['title', 'slug', 'description', 'primaryTag'], tokens.slice(0, 6));
      const whereClause = [
        { xpr: [{ ref: ['status'] }, 'is', { val: null }, 'or', { ref: ['status'] }, '=', { val: 'ACTIVE' }] },
        'and',
        { xpr: [{ ref: ['visibility'] }, 'is', { val: null }, 'or', { ref: ['visibility'] }, '=', { val: 'LISTED' }] },
        'and',
        { xpr: tokenFilter },
      ];
      const tRows = await SELECT.from(Tutorials)
        .columns('ID', 'slug', 'title', 'description', 'primaryTag', 'averageTimeToComplete', 'status', 'visibility')
        .where(whereClause)
        .orderBy('slug asc')
        .limit(80);
      for (const r of tRows || []) {
        if (!isPublicTutorial(r)) continue;
        const slug = String(r.slug).toLowerCase();
        if (tutorialBySlug.has(slug)) continue;
        const hay = `${r.title || ''} ${slug} ${r.description || ''} ${r.primaryTag || ''}`.toLowerCase();
        let hits = 0;
        for (const t of tokens) {
          if (hay.includes(t)) hits += 1;
        }
        if (hits > 0) {
          const score = Number(Math.min(0.92, 0.3 + hits * 0.14).toFixed(3));
          tutorialBySlug.set(slug, {
            ID: r.ID,
            slug,
            title: r.title,
            description: r.description ?? null,
            primaryTag: r.primaryTag ?? null,
            time: r.averageTimeToComplete ?? null,
            score,
            contentType: 'tutorial',
            url: `/tutorials/${slug}`,
          });
        }
      }
    } catch (err) {
      LOG.warn('lexical tutorial retrieval error:', err?.message || err);
    }
  }

  const concepts = [...conceptBySlug.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, conceptLimit);

  const tutorials = [...tutorialBySlug.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, tutorialLimit);

  return { concepts, tutorials };
}

/**
 * Fetch KG prerequisite & related edges (`ConceptEdges`) for matched concepts,
 * strictly keeping only ACTIVE edges pointing to published ACTIVE concepts.
 */
async function loadConceptPrerequisites(concepts) {
  if (!Array.isArray(concepts) || concepts.length === 0) return [];
  const { ConceptEdges, Concepts } = cds.entities('com.sap.developers.ims') || {};
  if (!ConceptEdges || !Concepts) return [];

  const conceptIds = [...new Set(concepts.map((c) => c.ID).filter(Boolean))];
  if (conceptIds.length === 0) return [];

  try {
    const edges = await SELECT.from(ConceptEdges)
      .columns('source_ID', 'target_ID', 'predicate', 'confidence', 'status')
      .where({ source_ID: { in: conceptIds } })
      .limit(40);

    const targetIds = [
      ...new Set(
        (edges || [])
          .filter((e) => {
            if (String(e.status || 'ACTIVE').toUpperCase() === 'VETOED') return false;
            const pred = String(e.predicate || '').trim();
            if (!e.target_ID || e.target_ID === e.source_ID) return false;
            if (pred === 'requires' || pred === 'prerequisite' || pred === 'partOfPortfolio') {
              return true;
            }
            if (pred === 'relatedTo') {
              return !conceptIds.includes(e.target_ID);
            }
            return false;
          })
          .map((e) => e.target_ID),
      ),
    ];
    if (targetIds.length === 0) return [];

    const rows = await SELECT.from(Concepts)
      .columns('ID', 'slug', 'name', 'description', 'status', 'publishedAt')
      .where({ ID: { in: targetIds } });

    return (rows || [])
      .filter(isPublishedConcept)
      .map((r) => {
        const slug = String(r.slug).toLowerCase();
        return {
          slug,
          name: r.name,
          category: null,
          description: r.description ?? null,
          url: `/concepts/${slug}/`,
        };
      })
      .slice(0, 6);
  } catch (err) {
    LOG.warn('loadConceptPrerequisites failed:', err?.message || err);
    return [];
  }
}

/**
 * Optional Stage 3 enrichment: load signed-in developer's active Joule Memory (#3476)
 * stack preferences when opted in and platform memoryEnabled is ON.
 */
async function loadDeveloperMemories(dbUserId, includeDeveloperMemory) {
  if (!includeDeveloperMemory || !dbUserId) return [];
  try {
    const { ChatSettings, DeveloperMemorySettings } = cds.entities('com.sap.developers.ims') || {};
    if (ChatSettings) {
      const cfg = await SELECT.one.from(ChatSettings).columns('memoryEnabled');
      if (!cfg?.memoryEnabled) return [];
    }
    if (DeveloperMemorySettings) {
      const userCfg = await SELECT.one
        .from(DeveloperMemorySettings)
        .columns('memoryEnabled')
        .where({ user_ID: dbUserId });
      if (userCfg && userCfg.memoryEnabled === false) return [];
    }
    const items = await listActiveMemories(dbUserId);
    return (items || []).slice(0, 10).map((m) => ({
      category: m.category,
      content: m.content,
      conceptSlug: m.conceptSlug ?? null,
      conceptName: m.conceptName ?? null,
    }));
  } catch {
    return [];
  }
}

/**
 * Full Stage 3 retrieval entry point.
 */
export function retrieveKnowledgeGrounding(options = {}) {
  return retrieveGrounding(options, true);
}

// Internal authenticated Optimize entry point. Only the server's authenticated
// pipeline selects it; request payload/context audience flags never select it.
export function retrieveAuthenticatedKnowledgeGrounding(options = {}) {
  return retrieveGrounding(options, false);
}

async function retrieveGrounding({
  prompt,
  facets = {},
  dbUserId = null,
  includeDeveloperMemory = false,
  db: dbOverride = null,
  embedClient = NO_EXTERNAL_EMBED_CLIENT,
} = {}, publicBudget) {
  const db = dbOverride || cds.db;
  if (publicBudget && embedClient !== NO_EXTERNAL_EMBED_CLIENT) {
    const originalEmbedClient = embedClient;
    embedClient = {
      async embed(...args) {
        reserveAnonymousEmbedding();
        return originalEmbedClient.embed(...args);
      },
    };
  }
  const phrase = buildSearchPhrase(prompt, facets);
  const tokens = extractQueryTokens(prompt, facets);

  let retrievalMode = 'sqlite-lexical-kg';
  let concepts = [];
  let tutorials = [];

  // Missions always run in parallel on both HANA and SQLite so well-matched HANA
  // vector results never starve mission grounding.
  const missionsPromise = retrievePublicMissions(tokens, 3);

  if (db && isHanaDb(db)) {
    try {
      const hanaRes = await retrieveNativeVector(db, phrase, {}, publicBudget);
      concepts = hanaRes.concepts;
      tutorials = hanaRes.tutorials;
      retrievalMode = 'hana-native-vector';
      if (concepts.length < 3 || tutorials.length < 3) {
        const lex = await retrieveViaLexicalAndKg(db, phrase, tokens, { embedClient });
        const cSeen = new Set(concepts.map((c) => c.slug));
        for (const c of lex.concepts) {
          if (!cSeen.has(c.slug)) {
            cSeen.add(c.slug);
            concepts.push(c);
          }
        }
        const tSeen = new Set(tutorials.map((t) => t.slug));
        for (const t of lex.tutorials) {
          if (!tSeen.has(t.slug)) {
            tSeen.add(t.slug);
            tutorials.push(t);
          }
        }
      }
    } catch (err) {
      LOG.warn('HANA DB-native TUTORIALS_AICORE retrieval failed, falling back to lexical KG:', err?.message || err);
      retrievalMode = 'lexical-fallback';
      const lex = await retrieveViaLexicalAndKg(db, phrase, tokens, { embedClient });
      concepts = lex.concepts;
      tutorials = lex.tutorials;
    }
  } else {
    const lex = await retrieveViaLexicalAndKg(db, phrase, tokens, { embedClient });
    concepts = lex.concepts;
    tutorials = lex.tutorials;
  }

  const [missions, prerequisites, developerMemories] = await Promise.all([
    missionsPromise,
    loadConceptPrerequisites(concepts),
    loadDeveloperMemories(dbUserId, includeDeveloperMemory),
  ]);

  const groundedFrom = [
    ...tutorials.slice(0, 5).map((t) => ({
      slug: t.slug,
      title: t.title,
      contentType: 'tutorial',
      url: t.url,
      score: t.score,
      summary: t.description ? String(t.description).slice(0, 200) : null,
    })),
    ...missions.slice(0, 2).map((m) => ({
      slug: m.slug,
      title: m.title,
      contentType: 'mission',
      url: m.url,
      score: m.score,
      summary: m.description ? String(m.description).slice(0, 200) : null,
    })),
    ...concepts.slice(0, 3).map((c) => ({
      slug: c.slug,
      title: c.name,
      contentType: 'concept',
      url: c.url,
      score: c.score,
      summary: c.description ? String(c.description).slice(0, 200) : null,
    })),
  ];

  // Strict DB allowlist for Stage 5 anti-hallucination citation + URL verifier
  const allowedSlugs = new Set([
    ...groundedFrom.map((g) => g.slug.toLowerCase()),
    ...concepts.map((c) => c.slug.toLowerCase()),
    ...prerequisites.map((p) => p.slug.toLowerCase()),
  ]);

  return {
    retrievalMode,
    concepts: concepts.slice(0, 8).map(({ ID: _id, ...pub }) => pub),
    prerequisites,
    groundedFrom,
    allowedSlugs,
    developerMemories,
  };
}
