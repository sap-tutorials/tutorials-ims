// srv/lib/graph-node-detail-route.js
//
// Express handler for GET /graph/node-detail?id=<short>:<slug> (#3497 Phase 1).
// Returns rich, on-demand metadata for the /explore/ Fiori Node Inspector so
// /graph/explore-data stays lean and fast.
//
// Security & visibility guardrails (#3384, #3480):
//   - Concept: ONLY status === 'ACTIVE' concepts are returned (404 otherwise).
//   - Tutorial: ONLY visibility IS NULL OR visibility === 'LISTED' (UNLISTED
//     and ROLE_GATED tutorials return 404).
//   - NamingEntries: STRICTLY public-safe allowlist columns only (never any
//     column in EXCLUDED_NAMING_COLUMNS such as usageGuidance, brandUrl,
//     incorrectTermsRaw, ppmsNumber, namingHistory, embedding).
//   - LOB-safe: never selects LargeString/NCLOB columns alongside scalar rows
//     in one CDS QL query on HANA; uses TO_NVARCHAR(SUBSTRING(...)) on HANA.

import cds from '@sap/cds';
import {
  EXPLORE_ENTITY_META,
  buildEntityUrl,
  buildOntologyLinks,
  parseExploreNodeId,
  safeDecodeSlug,
} from './kg-explore-registry.js';

const log = cds.log('graph-node-detail');
const CORE_NS = 'com.sap.developers.ims';
const EXT_NS = 'com.sap.developers.ims.external';

function isHana(db) {
  return db?.kind === 'hana'
    || db?.options?.kind === 'hana'
    || db?.constructor?.name === 'HANAService';
}

function parseJsonStringArray(raw) {
  if (Array.isArray(raw)) return raw.filter((v) => typeof v === 'string' && v.trim());
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v) => typeof v === 'string' && v.trim())
      : [];
  } catch {
    return [];
  }
}

function truncateText(val, maxLen = 420) {
  if (typeof val !== 'string') return '';
  const clean = val.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

async function readSafeSnippet(db, entity, hanaTable, hanaCol, id) {
  if (!db || !id) return '';
  try {
    if (isHana(db)) {
      const rows = await db.run(
        `SELECT TO_NVARCHAR(SUBSTRING("${hanaCol}", 1, 600)) AS "snippet" FROM "${hanaTable}" WHERE "ID" = ?`,
        [id],
      );
      return truncateText(rows?.[0]?.snippet || '');
    }
    const row = await db.run(SELECT.one.from(entity).columns(hanaCol.toLowerCase()).where({ ID: id }));
    return truncateText(row?.[hanaCol.toLowerCase()] || '');
  } catch {
    return '';
  }
}

/**
 * Pure builder for GET /graph/node-detail?id=<short>:<slug>.
 * Exported for direct unit testing without Express boilerplate.
 *
 * @param {object} db - CDS db service
 * @param {string} rawId - typed node id (<short>:<slug>)
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function buildNodeDetailPayload(db, rawId) {
  const parsed = parseExploreNodeId(rawId);
  if (!parsed) {
    return { status: 400, body: { error: 'Invalid or missing id parameter (expected <short>:<slug>)' } };
  }

  const { type, slug, id } = parsed;
  const metaCfg = EXPLORE_ENTITY_META[type];
  const ontology = buildOntologyLinks(type, slug);
  const core = cds.entities(CORE_NS) || {};
  const ext = cds.entities(EXT_NS) || {};

  // ── Concept (ACTIVE only + public aliases + public Naming Center) ────────
  if (type === 'concept') {
    const { Concepts, ConceptAliases, NamingEntries, KgCommunity, TopicClusters } = core;
    if (!Concepts) return { status: 404, body: { error: 'Node not found', id } };

    const row = await db.run(
      SELECT.one.from(Concepts).columns('ID', 'slug', 'name', 'status').where({ slug: slug.toLowerCase() }),
    );
    if (!row || row.status !== 'ACTIVE') {
      return { status: 404, body: { error: 'Node not found', id } };
    }

    const summary = await readSafeSnippet(
      db, Concepts, 'COM_SAP_DEVELOPERS_IMS_CONCEPTS', 'DESCRIPTION', row.ID,
    );

    const aliasSet = new Set();
    if (ConceptAliases) {
      try {
        const aRows = (await db.run(
          SELECT.from(ConceptAliases).columns('alias').where({ concept_ID: row.ID }),
        )) || [];
        for (const a of aRows) {
          if (a.alias && String(a.alias).trim()) aliasSet.add(String(a.alias).trim());
        }
      } catch { /* fail-open */ }
    }

    let naming = null;
    if (NamingEntries) {
      try {
        let nRow = null;
        if (isHana(db)) {
          const rows = await db.run(
            `SELECT "REQUESTID" AS "requestId", "SLUG" AS "slug",
                    "CANONICALNAME" AS "canonicalName", "NAMETYPE" AS "nameType",
                    "PRODUCTCATEGORY" AS "productCategory",
                    "APPROVEDABBREVIATION" AS "approvedAbbreviation",
                    TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 2000)) AS "formerlyKnownAs"
             FROM "COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES"
             WHERE "CONCEPT_ID" = ? AND ("STATUS" IS NULL OR "STATUS" = 'Approved')`,
            [row.ID],
          );
          nRow = rows?.[0] || null;
        } else {
          nRow = await db.run(
            SELECT.one.from(NamingEntries)
              .columns(
                'requestId', 'slug', 'canonicalName', 'nameType',
                'productCategory', 'approvedAbbreviation', 'formerlyKnownAs',
              )
              .where`concept_ID = ${row.ID} and (status is null or status = 'Approved')`,
          );
        }
        if (nRow) {
          const formerlyKnownAs = parseJsonStringArray(nRow.formerlyKnownAs);
          if (nRow.approvedAbbreviation) aliasSet.add(nRow.approvedAbbreviation);
          for (const prev of formerlyKnownAs) aliasSet.add(prev);
          naming = {
            canonicalName: nRow.canonicalName || null,
            approvedAbbreviation: nRow.approvedAbbreviation || null,
            nameType: nRow.nameType || null,
            productCategory: nRow.productCategory || null,
            formerlyKnownAs,
          };
        }
      } catch { /* fail-open */ }
    }

    let cluster = null;
    if (KgCommunity && TopicClusters) {
      try {
        const mem = await db.run(
          SELECT.one.from(KgCommunity)
            .columns('communityFingerprint')
            .where({ vertexType: 'concept', slug: slug.toLowerCase() }),
        );
        if (mem?.communityFingerprint) {
          const cl = await db.run(
            SELECT.one.from(TopicClusters)
              .columns('slug', 'label', 'curatedLabel')
              .where({ fingerprint: mem.communityFingerprint, status: 'ACTIVE', hidden: false }),
          );
          if (cl) {
            cluster = { slug: cl.slug, label: cl.curatedLabel || cl.label };
          }
        }
      } catch { /* fail-open */ }
    }

    const label = row.name || row.slug;
    const aliases = [...aliasSet].filter((a) => a.toLowerCase() !== label.toLowerCase()).slice(0, 15);
    const url = buildEntityUrl('concept', slug);
    return {
      status: 200,
      body: {
        id,
        type,
        typeLabel: metaCfg.label,
        slug,
        label,
        summary,
        url,
        isExternalUrl: false,
        aliases,
        cluster,
        naming,
        meta: {},
        ontology,
      },
    };
  }

  // ── Tutorial (ACTIVE + LISTED/null visibility only; exclude INACTIVE/UNLISTED/ROLE_GATED) ──
  if (type === 'tutorial') {
    const { Tutorials } = core;
    if (!Tutorials) return { status: 404, body: { error: 'Node not found', id } };

    const row = await db.run(
      SELECT.one.from(Tutorials)
        .columns('ID', 'slug', 'title', 'status', 'experienceTag', 'averageTimeToComplete', 'stepCount', 'primaryTag', 'visibility')
        .where({ slug: slug.toLowerCase() }),
    );
    if (
      !row
      || (row.status && row.status !== 'ACTIVE')
      || (row.visibility && row.visibility !== 'LISTED')
    ) {
      return { status: 404, body: { error: 'Node not found', id } };
    }
    const summary = await readSafeSnippet(
      db, Tutorials, 'COM_SAP_DEVELOPERS_IMS_TUTORIALS', 'DESCRIPTION', row.ID,
    );
    const url = buildEntityUrl('tutorial', slug);
    return {
      status: 200,
      body: {
        id,
        type,
        typeLabel: metaCfg.label,
        slug,
        label: row.title || slug,
        summary,
        url,
        isExternalUrl: false,
        aliases: [],
        cluster: null,
        naming: null,
        meta: {
          experience: row.experienceTag || null,
          durationMinutes: row.averageTimeToComplete ?? null,
          stepCount: row.stepCount ?? null,
          primaryTag: row.primaryTag || null,
        },
        ontology,
      },
    };
  }

  // ── Mission / Group (published === true and ACTIVE only) ─────────────────
  if (type === 'mission' || type === 'group') {
    const entity = type === 'mission' ? core.Missions : core.Groups;
    const hanaTable = type === 'mission'
      ? 'COM_SAP_DEVELOPERS_IMS_MISSIONS'
      : 'COM_SAP_DEVELOPERS_IMS_GROUPS';
    if (!entity) return { status: 404, body: { error: 'Node not found', id } };

    const row = await db.run(
      SELECT.one.from(entity)
        .columns('ID', 'slug', 'title', 'status', 'published', 'experienceTag', 'averageTimeToComplete', 'primaryTag')
        .where({ slug: slug.toLowerCase() }),
    );
    if (!row || row.published !== true || (row.status && row.status !== 'ACTIVE')) {
      return { status: 404, body: { error: 'Node not found', id } };
    }

    const summary = await readSafeSnippet(db, entity, hanaTable, 'DESCRIPTION', row.ID);
    const url = buildEntityUrl(type, slug);
    return {
      status: 200,
      body: {
        id,
        type,
        typeLabel: metaCfg.label,
        slug,
        label: row.title || slug,
        summary,
        url,
        isExternalUrl: false,
        aliases: [],
        cluster: null,
        naming: null,
        meta: {
          experience: row.experienceTag || null,
          durationMinutes: row.averageTimeToComplete ?? null,
          primaryTag: row.primaryTag || null,
        },
        ontology,
      },
    };
  }

  // ── Tag / Category / Product (decode percent-encoded IRI segments like `topic%3Eml`) ──
  if (type === 'tag' || type === 'category' || type === 'product') {
    const decodedName = safeDecodeSlug(slug);
    let label = decodedName;
    if (type === 'tag' && core.Tags) {
      const row = await db.run(SELECT.one.from(core.Tags).columns('name', 'label').where({ name: decodedName }));
      if (row) label = row.label || row.name;
    } else if (type === 'category' && core.Categories) {
      const row = await db.run(SELECT.one.from(core.Categories).columns('slug', 'label').where({ slug: decodedName.toLowerCase() }));
      if (row) label = row.label || row.slug;
    } else if (type === 'product' && core.Tags) {
      const candidates = decodedName.startsWith('software-product>')
        ? [decodedName]
        : [`software-product>${decodedName}`, decodedName];
      const rows = (await db.run(
        SELECT.from(core.Tags).columns('name', 'label').where({ name: { in: candidates } }),
      )) || [];
      const row = rows.find((r) => r.name === candidates[0]) || rows[0];
      if (row) label = row.label || row.name;
    }
    const url = buildEntityUrl(type, decodedName);
    return {
      status: 200,
      body: {
        id,
        type,
        typeLabel: metaCfg.label,
        slug,
        label,
        summary: '',
        url,
        isExternalUrl: false,
        aliases: [],
        cluster: null,
        naming: null,
        meta: {},
        ontology,
      },
    };
  }

  // ── External & Event Entities ────────────────────────────────────────────
  const extTableConfig = {
    'learning-journey': {
      entity: ext.LearningJourneys,
      cols: ['ID', 'slug', 'title', 'url'],
      labelCol: 'title',
    },
    'blog-post': {
      entity: ext.BlogPosts,
      cols: ['ID', 'slug', 'title', 'url', 'authorName', 'postedAt'],
      labelCol: 'title',
    },
    'discovery-mission': {
      entity: ext.DiscoveryMissions,
      cols: ['ID', 'slug', 'title', 'url', 'effortLevel', 'categorySlug'],
      labelCol: 'title',
    },
    video: {
      entity: ext.Videos,
      cols: ['ID', 'slug', 'title', 'url', 'channelTitle', 'publishedAt'],
      labelCol: 'title',
    },
    'api-doc': {
      entity: ext.ApiDocs,
      cols: ['ID', 'slug', 'title', 'url', 'category', 'apiType'],
      labelCol: 'title',
    },
    sample: {
      entity: ext.Samples,
      cols: ['ID', 'slug', 'title', 'url', 'language', 'stars'],
      labelCol: 'title',
    },
    'help-doc': {
      entity: ext.HelpDocs,
      cols: ['ID', 'slug', 'title', 'url', 'source', 'product', 'section'],
      labelCol: 'title',
    },
    'community-event': {
      entity: ext.CommunityEvents,
      cols: ['ID', 'slug', 'title', 'url', 'eventType', 'location', 'startDate'],
      labelCol: 'title',
    },
    'devtoberfest-session': {
      entity: ext.DevtoberfestSessions,
      cols: ['ID', 'slug', 'title', 'url', 'youtubeUrl', 'sessionCode', 'speakerNames', 'scheduledStart'],
      labelCol: 'title',
    },
    'teched-session': {
      entity: ext.TechEdSessions,
      cols: ['ID', 'slug', 'title', 'url', 'youtubeUrl', 'sessionCode', 'venue', 'room', 'scheduledStart'],
      labelCol: 'title',
    },
    'teched-speaker': {
      entity: ext.TechEdSpeakers,
      cols: ['ID', 'slug', 'name', 'title', 'company'],
      labelCol: 'name',
    },
    'teched-track': {
      entity: ext.TechEdTracks,
      cols: ['ID', 'slug', 'name', 'venue'],
      labelCol: 'name',
    },
  };

  const cfg = extTableConfig[type];
  if (cfg?.entity) {
    try {
      const row = await db.run(
        SELECT.one.from(cfg.entity).columns(...cfg.cols).where({ slug: slug.toLowerCase() }),
      );
      if (!row) {
        return { status: 404, body: { error: 'Node not found', id } };
      }
      const externalUrl = row.url || row.youtubeUrl || null;
      const url = buildEntityUrl(type, slug, externalUrl);
      const isExternalUrl = Boolean(url && /^https?:\/\//i.test(url));
      const meta = {};
      for (const col of cfg.cols) {
        if (col === 'ID' || col === 'slug' || col === cfg.labelCol || col === 'url') continue;
        if (row[col] != null && row[col] !== '') meta[col] = row[col];
      }
      return {
        status: 200,
        body: {
          id,
          type,
          typeLabel: metaCfg.label,
          slug,
          label: row[cfg.labelCol] || slug,
          summary: '',
          url,
          isExternalUrl,
          aliases: [],
          cluster: null,
          naming: null,
          meta,
          ontology,
        },
      };
    } catch (err) {
      log.warn(`node-detail lookup failed for ${id}: ${err?.message || err}`);
      return { status: 404, body: { error: 'Node not found', id } };
    }
  }

  return { status: 404, body: { error: 'Node not found', id } };
}

export async function graphNodeDetailHandler(req, res) {
  try {
    const rawId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    const db = await cds.connect.to('db');
    const result = await buildNodeDetailPayload(db, rawId);
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=120');
    }
    return res.status(result.status).json(result.body);
  } catch (err) {
    log.error('failed to load /graph/node-detail', err);
    return res.status(500).json({ error: 'Node detail query failed' });
  }
}

export default { buildNodeDetailPayload, graphNodeDetailHandler };
