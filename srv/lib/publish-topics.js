// srv/lib/publish-topics.js
//
// Task 6 of the tag-tree-topics plan. A session-scoped publish phase that
// renders every live topic tag and appends `topic-<slug>` BLOBs to an open
// publish session. Each BLOB is a FULL HTML document: the topic BODY
// (renderTopicDetail) composed into the __shell__ chrome via composeShell,
// mirroring the same pattern used by publish-concepts.js for concept pages.
//
// Dark launch: no publish-content.ts caller yet (Task 7 wires it).

import cds from '@sap/cds';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { loadLiveTags, buildTopicDetailPayload, loadTopicCorpus } from './topics-query.js';
import { renderTopicDetail } from './topic-detail-render.js';
import { composeShell, createShellLoader } from './chrome-shell.js';
import { createSessionHelpers } from './content-publish-session.js';
import { isDeltaRead } from './content-delta-flags.js';
import * as metrics from './metrics.js';

const DEFAULT_NAMESPACE = 'com.sap.developers.ims';
const BATCH_SIZE = 20;
const MAX_ERROR_RATE = 0.05; // >5% of topics erroring aborts the phase

const META_DESC_MAX = 160; // Google truncates around 155–160 chars.

export function topicMetaDescription(topic) {
  const n = topic.tutorials?.length ?? 0;
  const c = topic.concepts?.length ?? 0;
  return `${topic.label}: ${n} tutorial${n === 1 ? '' : 's'} and ${c} concept${c === 1 ? '' : 's'} on developers.sap.com.`.slice(0, META_DESC_MAX);
}

/**
 * Render every live topic into an open publish session.
 *
 * @param {object} args
 * @param {object} args.db           CDS db service (passed to loadLiveTags / buildTopicDetailPayload).
 * @param {string} args.sessionId    Open publish session id.
 * @param {object} args.helpers      { appendToSession } (from createSessionHelpers).
 * @param {object} args.priorHashes  Map of `topic-<slug>` → prior stored
 *                                    contentHash (full-doc sha256) for delta skip.
 * @param {{before:string,after:string}} args.shell  Parsed __shell__ halves.
 * @param {object} [args.deps]       { loadLiveTags, buildTopicDetailPayload, loadTopicCorpus } — defaults to real.
 * @returns {Promise<{topicsSeen,topicsChanged,topicsSkipped,topicsErrored,durationMs}>}
 */
export async function renderTopicsIntoSession({ db, sessionId, helpers, priorHashes = {}, shell, deps = {} }) {
  const started = Date.now();
  if (!shell || typeof shell.before !== 'string' || typeof shell.after !== 'string') {
    throw new Error('render-topics: shell unavailable — __shell__ sidecar not yet published');
  }
  const _loadLiveTags = deps.loadLiveTags || loadLiveTags;
  const _buildTopicDetailPayload = deps.buildTopicDetailPayload || buildTopicDetailPayload;
  const _loadTopicCorpus = deps.loadTopicCorpus || loadTopicCorpus;

  // Load the full corpus ONCE before the loop — avoids O(topics × full-corpus)
  // redundant DB reads. The serve path (srv/server.js) calls buildTopicDetailPayload
  // with only 2 args, so the corpus-free path remains intact for single-slug lookups.
  const corpus = await _loadTopicCorpus(db);
  const live = corpus.live;
  const topicsSeen = live.length;

  // Render + delta-filter into a flat file map first, so we can enforce the
  // error threshold before writing anything.
  const changedFiles = {}; // key → base64(gzip(full doc))
  let topicsSkipped = 0;
  let topicsErrored = 0;

  for (const tag of live) {
    const key = `topic-${tag.slug}`;
    try {
      const topic = await _buildTopicDetailPayload(db, tag.slug, corpus);
      if (topic.notFound || topic.error) {
        topicsErrored++;
        metrics.counter('topic_render_error');
        console.error(`[render-topics] topic "${tag.slug}" payload returned error/notFound`);
        continue;
      }
      const { body } = renderTopicDetail(topic);
      const meta = {
        kind: 'topic',
        slug: topic.slug,
        title: topic.label,
        description: topicMetaDescription(topic),
        smTechIds: topic.smTechIds ?? [],
      };
      const fullDoc = composeShell(shell, body, meta);
      const contentHash = createHash('sha256').update(fullDoc, 'utf-8').digest('hex');
      if (priorHashes[key] === contentHash) {
        topicsSkipped++;
        continue;
      }
      changedFiles[key] = gzipSync(Buffer.from(fullDoc, 'utf-8')).toString('base64');
    } catch (err) {
      topicsErrored++;
      metrics.counter('topic_render_error');
      console.error(`[render-topics] topic "${tag.slug}" render failed — carrying forward prior BLOB: ${err.message}`);
    }
  }

  // Corrupt-run guard: if a large fraction of topics errored, abort so the
  // caller can roll the session back rather than commit a degraded corpus.
  if (topicsSeen > 0 && topicsErrored / topicsSeen > MAX_ERROR_RATE) {
    throw new Error(`render-topics: error rate too high (${topicsErrored}/${topicsSeen}) — aborting phase`);
  }

  // Append in batches of BATCH_SIZE.
  const keys = Object.keys(changedFiles);
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    const slice = keys.slice(i, i + BATCH_SIZE);
    const files = {};
    for (const k of slice) files[k] = changedFiles[k];
    await helpers.appendToSession({ sessionId, files });
  }

  const durationMs = Date.now() - started;
  const topicsChanged = keys.length;
  metrics.observe('topic_render_ms', durationMs);
  metrics.counter('topics_rendered_total', topicsChanged);
  metrics.counter('topics_skipped_total', topicsSkipped);
  return { topicsSeen, topicsChanged, topicsSkipped, topicsErrored, durationMs };
}

/**
 * Load prior stored `topic-<slug>` → contentHash map for the per-topic delta skip.
 * #3595: reads ContentCurrent when Option-B read is active (ContentFiles @ activeVersion
 * is sparse under skip-carry-forward), mirroring loadPriorConceptHashesFor (#3135).
 */
export async function loadPriorTopicHashesFor({ namespace = DEFAULT_NAMESPACE } = {}) {
  const ents = cds.entities(namespace);
  const toTopicMap = (rows) => {
    const out = {};
    for (const r of rows) {
      if (typeof r.slug === 'string' && r.slug.startsWith('topic-')) out[r.slug] = r.contentHash;
    }
    return out;
  };
  if (isDeltaRead() && ents.ContentCurrent) {
    const rows = await SELECT.from(ents.ContentCurrent).columns('slug', 'contentHash');
    return toTopicMap(rows);
  }
  const { ContentManifest, ContentFiles } = ents;
  const [m] = await SELECT.from(ContentManifest).where({ status: 'ACTIVE' }).columns('version');
  const activeVersion = m?.version ?? null;
  if (activeVersion === null) return {};
  const rows = await SELECT.from(ContentFiles)
    .where({ version: activeVersion })
    .columns('slug', 'contentHash');
  return toTopicMap(rows);
}

/**
 * Express handler factory for POST /content/publish/render-topics. Bound to
 * a namespace; owns getActiveVersion + shellLoader + prior-hash lookup.
 */
export function createRenderTopics({ namespace = DEFAULT_NAMESPACE } = {}) {
  const hanaTableName = () => `${namespace.replace(/\./g, '_').toUpperCase()}_CONTENTFILES`;
  const hanaCurrentTableName = () => `${namespace.replace(/\./g, '_').toUpperCase()}_CONTENTCURRENT`;

  async function getActiveVersion() {
    const { ContentManifest } = cds.entities(namespace);
    const [row] = await SELECT.from(ContentManifest).where({ status: 'ACTIVE' }).columns('version');
    return row?.version ?? null;
  }

  const shellLoader = createShellLoader({ namespace, hanaTableName, hanaCurrentTableName, getActiveVersion });
  const helpers = createSessionHelpers({ namespace });

  async function loadPriorTopicHashes() {
    return loadPriorTopicHashesFor({ namespace });
  }

  async function renderTopicsHandler(req, res) {
    const sessionId = req.body?.sessionId;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    try {
      const db = await cds.connect.to('db');
      const shell = await shellLoader.getForSession(sessionId); // { before, after, version } | null
      const priorHashes = await loadPriorTopicHashes();
      const counts = await renderTopicsIntoSession({ db, sessionId, helpers, priorHashes, shell });
      return res.status(200).json(counts);
    } catch (err) {
      console.error('[render-topics] phase failed:', err?.message);
      metrics.counter('topic_render_batch_failure');
      // Leave the session for the caller to abort — do not commit here.
      return res.status(500).json({ error: err?.message || 'render-topics failed' });
    }
  }

  return { renderTopicsHandler };
}

const _default = createRenderTopics();
export const renderTopicsHandler = _default.renderTopicsHandler;
