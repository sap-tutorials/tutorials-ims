import cds from '@sap/cds';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { acquireLock, releaseLock, verifyOrRenewLock } from '@tutorials/core/jobs/job-lock.js';
import { getNextLegacyId } from '@tutorials/core/legacy-id.js';
import { toBuffer } from '@tutorials/core/buffers.js';
import * as metrics from '@tutorials/core/metrics.js';
import * as alerting from '@tutorials/core/alerting.js';
import { recomputeTutorialProgressBulkSQL } from './recompute-tutorial-progress-bulk-sql.js';
import { tutorialsTableInfo } from '@tutorials/core/_tutorials-table.js';
import { logPipelineStart, logPipelineEnd, logPipelineItem } from '@tutorials/core/pipeline-log.js';
import { resolveTutorialAuthor } from '@tutorials/core/resolve-tutorial-author.js';
import { isDeltaWrite, isDeltaSkipCarryForward } from '@tutorials/core/content-delta-flags.js';
import { classifyAndPersist } from './category-classifier.js';
import { upsertTutorialVariables } from '../../srv/lib/variables-publish.js';

// Incremental publishes above this many touched tutorials are treated as "bulk"
// and skip the fire-and-forget self-heal (categories are (re)populated in bulk by
// scripts/backfill-categories.cjs instead). Rationale: a full rebuild touches
// ~all tutorials; firing an unbounded classification per tutorial (each does an
// AI-Core embedding call) OOM-killed tutorials-srv mid-publish. See memory
// srv-category-selfheal-bulk-publish-oom.
const SELF_HEAL_MAX_TUTORIALS = 25;
export const MAX_DECOMPRESSED_CONTENT_BYTES = 25 * 1024 * 1024;

export function gunzipBounded(compressed, { slug, field = 'content', maxOutputLength = MAX_DECOMPRESSED_CONTENT_BYTES } = {}) {
  try {
    return gunzipSync(compressed, { maxOutputLength });
  } catch (err) {
    const isTooLarge = err?.code === 'ERR_BUFFER_TOO_LARGE';
    const statusCode = isTooLarge ? 413 : 400;
    const message = isTooLarge
      ? `Decompressed ${field} for "${slug}" exceeds ${maxOutputLength} bytes`
      : `Invalid gzip ${field} for "${slug}": ${err?.message ?? err}`;
    throw Object.assign(new Error(message), { statusCode, code: err?.code });
  }
}

// Exported for unit testing; classifies touched tutorials without ever throwing
// into the publish tx (publish bypasses the CAP after('CREATE') classifier hook).
// Bulk publishes are skipped (backfill script handles them); incremental publishes
// classify SEQUENTIALLY — never a fan-out Promise.all — so the classifier can't
// stampede the srv / AI Core during a publish.
export async function classifyTouchedTutorials(tutorialIds) {
  const ids = tutorialIds || [];
  if (ids.length === 0) return;
  if (ids.length > SELF_HEAL_MAX_TUTORIALS) {
    console.warn(
      `[publish] category self-heal skipped for bulk publish (${ids.length} tutorials > ${SELF_HEAL_MAX_TUTORIALS}); ` +
        `run scripts/backfill-categories.cjs to (re)classify in bulk`,
    );
    return;
  }
  for (const id of ids) {
    try {
      await classifyAndPersist('tutorial', id);
    } catch (e) {
      console.warn('[publish] category classify skipped', id, e?.message);
    }
  }
}

const LOG = cds.log('content-publish');
const LOCK_NAME = 'content-publish';
const LOCK_DURATION_MS = 30 * 60 * 1000;

// #1387 — The chunked publish protocol splits begin / append / commit into
// SEPARATE HTTP requests, and PROD tutorials-srv runs `instances: 2`
// (deploy/prod.mtaext). If we owned the JobLock by CF instance id, `begin`
// could acquire it on instance A while `commit` runs on instance B, whose
// `releaseLock(..., <B's id>)` DELETE (WHERE lockedBy = B) matches nothing —
// the lock then lingers until its 30-min TTL and every rebuild in that window
// 409s ("Another publish in progress"). Root cause of issue #1387: a PROD
// rebuild kept failing even AFTER a clean success left a stale lock behind.
// Fix: own the lock by the *session id* (threaded across all three requests),
// not by the instance. DEV (`instances: 1`) never reproduced this because a
// single instance always matched its own id. The legacy single-shot publish
// path in content-store.js acquires+releases inside ONE request, so its
// instance-scoped ownership is still correct and is left unchanged.

// #672 — used when merging rejectedReverts into PipelineLog.metadata after
// logPipelineEnd. The PipelineLog row's begin-time fields (trigger,
// hugoVersion, etc.) are stored as a JSON string; we parse, merge, and
// re-serialize. Defensive on malformed JSON so a corrupt row can't take
// down the publish.
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

export function createSessionHelpers({ namespace }) {
  async function getNextVersion() {
    const { ContentManifest } = cds.entities(namespace);
    const max = await SELECT.one.from(ContentManifest).columns('max(version) as v');
    return (max?.v || 0) + 1;
  }

  async function beginPublishSession({ trigger, hugoVersion, expectedSlugCount, initiator }) {
    // #1387 — own the lock by sessionId (stable across begin/append/commit
    // requests, even across CF instances), not by instance id. Generate it
    // BEFORE acquiring so the lock row records the session as its owner.
    const sessionId = cds.utils.uuid();
    const locked = await acquireLock(LOCK_NAME, sessionId, LOCK_DURATION_MS, namespace);
    if (!locked) {
      const err = new Error('Another publish in progress');
      err.statusCode = 409;
      throw err;
    }

    try {
      const version = await getNextVersion();
      const { ContentManifest } = cds.entities(namespace);

      await INSERT.into(ContentManifest).entries({
        version,
        status: 'PUBLISHING',
        sessionId,
        trigger: (trigger || 'unknown').slice(0, 500),
        // #672 — clients pass initiator via x-initiator header; beginHandler
        // forwards it as the `initiator` arg. Falls back to 'publish-script'
        // when absent (legacy single-shot publishHandler still uses that).
        initiator: (initiator || 'publish-script').slice(0, 255),
        fileCount: 0,
        totalSizeBytes: 0,
        changedSlugs: JSON.stringify([]),
        hugoVersion: hugoVersion || null,
        lastAppendAt: new Date().toISOString()
      });

      // Emit PipelineLog RUNNING row for the admin Pipeline Log tile. The
      // PipelineLog.ID equals ContentManifest.sessionId so a publish session
      // 1:1's its log row. Logging failures must NOT take down the publish
      // (the user's content is more important than telemetry) — catch + warn.
      try {
        await logPipelineStart(
          'CONTENT_PUBLISH',
          initiator || 'publish-script',
          { trigger, hugoVersion, expectedSlugCount, version, namespace },
          namespace,
          { id: sessionId }
        );
      } catch (logErr) {
        LOG.warn(`[content/publish/begin] PipelineLog start failed (non-fatal): ${logErr.message}`);
      }

      return { sessionId, version, expectedSlugCount: expectedSlugCount || 0 };
    } catch (err) {
      await releaseLock(LOCK_NAME, sessionId, namespace).catch(() => {});
      throw err;
    } finally {
      metrics.counter('publish.attempt');  // #805
    }
  }

  async function findActiveSession(sessionId) {
    const { ContentManifest } = cds.entities(namespace);
    const lockCheck = await verifyOrRenewLock(LOCK_NAME, sessionId, LOCK_DURATION_MS, namespace);
    if (!lockCheck.ok) {
      const err = new Error(`Publish session ${sessionId} lost lock ownership`);
      err.statusCode = 409;
      throw err;
    }
    const row = await SELECT.one.from(ContentManifest).where({ sessionId, status: 'PUBLISHING' });
    if (!row) {
      const err = new Error(`No PUBLISHING session for sessionId ${sessionId}`);
      err.statusCode = 404;
      throw err;
    }
    return row;
  }

  async function appendToSession({ sessionId, files = {}, metadata = {}, bodyTexts = {}, branchSpecs = {}, sources = {}, sourceCommits = {}, sourceRepos = {}, bodyHashes = {} }) {
    const appendStartHr = process.hrtime.bigint();  // #805
    const session = await findActiveSession(sessionId);
    const { ContentFiles, ContentManifest } = cds.entities(namespace);

    const slugs = Object.keys(files);

    // Public-namespace -Contribution guard. QA/working repos (owner/name ending
    // in "-Contribution", case-insensitive) must never be published into the PUBLIC content
    // namespace.
    const isPublicNamespace = namespace === 'com.sap.developers.ims';
    const blockedContributionSlugs = isPublicNamespace
      ? slugs.filter((s) => {
          const repo = sourceRepos[s];
          return typeof repo === 'string' && /[-_]contribution$/i.test(repo.trim());
        })
      : [];
    const blockedSet = new Set(blockedContributionSlugs);
    for (const s of blockedContributionSlugs) {
      console.warn(`[content-publish] BLOCKED -Contribution slug from public namespace: ${s} (repo=${sourceRepos[s]})`);
    }
    const writeSlugs = slugs.filter((s) => !blockedSet.has(s));

    // The guard must exclude blocked slugs from EVERY public write path, not
    // just the ContentFiles BLOB. metadata/bodyTexts/branchSpecs feed the
    // Tutorials / TutorialMeta / Steps upserts, which surface in the public
    // catalog/browse/sitemap — a blocked slug left in those maps would create
    // a catalog-visible (dead-link) public row despite its BLOB being dropped.
    // Sweep the UNION of all four maps' keys so a blocked slug present in
    // metadata/bodyTexts/branchSpecs but absent from `files` is still caught.
    // On the QA namespace isPublicNamespace is false, so this is a no-op.
    if (isPublicNamespace) {
      const metaKeys = new Set([
        ...Object.keys(metadata),
        ...Object.keys(bodyTexts),
        ...Object.keys(branchSpecs),
      ]);
      for (const s of metaKeys) {
        const repo = sourceRepos[s];
        if (typeof repo === 'string' && repo.endsWith('-Contribution')) {
          if (!blockedSet.has(s)) {
            console.warn(`[content-publish] BLOCKED -Contribution slug (metadata) from public namespace: ${s} (repo=${sourceRepos[s]})`);
            blockedSet.add(s);
          }
          delete metadata[s];
          delete bodyTexts[s];
          delete branchSpecs[s];
        }
      }
    }

    const entries = [];
    let totalSizeBytes = 0;
    const batchHasher = createHash('sha256');
    // Collect decoded HTML per slug for publish-time image warming (see
    // setImmediate below). Captured here because gunzipSync runs anyway;
    // no extra decompression cost.
    const slugHtmlMap = new Map();

    for (const slug of writeSlugs) {
      const compressed = Buffer.from(files[slug], 'base64');
      const decompressed = gunzipBounded(compressed, { slug, field: 'content' });
      // Capture HTML for image warming (fire-and-forget after INSERTs).
      slugHtmlMap.set(slug, decompressed.toString('utf8'));
      const contentHash = createHash('sha256').update(decompressed).digest('hex');
      batchHasher.update(slug).update(contentHash);

      // PR #591: optional source-markdown side of the publish payload.
      // `sources[slug]` (if present) is base64(gzip(rawMarkdownBytes)). We
      // gunzip, hash, and store both the compressed bytes AND the hash on
      // the same ContentFiles row. Both columns are nullable so legacy
      // payloads (no `sources`) still produce valid rows.
      let sourceContent = null;
      let sourceHash = null;
      if (sources && typeof sources[slug] === 'string') {
        const srcCompressed = Buffer.from(sources[slug], 'base64');
        const srcDecompressed = gunzipBounded(srcCompressed, { slug, field: 'source' });
        sourceContent = srcCompressed;
        sourceHash = createHash('sha256').update(srcDecompressed).digest('hex');
      }

      entries.push({
        slug,
        version: session.version,
        content: compressed,
        contentHash,
        sizeBytes: decompressed.length,
        compressedBytes: compressed.length,
        mimeType: 'text/html',
        sourceContent,
        sourceHash,
        sourceCommit: sourceCommits[slug] || null,
        sourceRepo: sourceRepos[slug] || null,
        bodyHash: bodyHashes[slug] ?? null,
      });
      totalSizeBytes += decompressed.length;
    }

    if (entries.length > 0) {
      // Make append idempotent for (sessionId, slug): DELETE any existing rows
      // for these (version, slug) tuples before INSERT. A client retry after a
      // transient failure would otherwise hit a PK violation on (slug, version),
      // misclassify as transient, retry to exhaustion, and abort the session.
      // DELETE-before-INSERT is correct on both HANA and SQLite and keeps the
      // INSERT path simple.
      //
      // Chunk the slug IN-list to stay under HANA's parameter-batch ceiling
      // (see docs/developers/reference/hana-hdi-gotchas.md and memory note
      // cqn-where-in-hana-packet-cap.md). Typical append batch is 50, but the
      // legacy publishHandler allowed up to 5000 in a single call — chunking
      // is belt-and-suspenders in case a caller sends a large batch.
      for (let i = 0; i < writeSlugs.length; i += 500) {
        const chunk = writeSlugs.slice(i, i + 500);
        await DELETE.from(ContentFiles).where({ version: session.version, slug: { in: chunk } });
      }

      // Insert in groups of 50 — same batch size publishHandler uses.
      for (let i = 0; i < entries.length; i += 50) {
        await INSERT.into(ContentFiles).entries(entries.slice(i, i + 50));
      }
    }

    if (Object.keys(metadata).length > 0) {
      const { tutorialIds } = await upsertTutorialMetadata(namespace, metadata);
      // [#382 phase E] Bulk-recompute TUTORIAL TaskRecords progress in ONE SQL
      // for every tutorial whose metadata was just upserted. Replaces the
      // per-slug loop inside upsertTutorialMetadata that was issuing 3 + 2N
      // queries per tutorial — for ~25-slug append batches with thousands of
      // user TaskRecords each, that loop was the dominant publish cost.
      if (tutorialIds.length > 0) {
        const db = await cds.connect.to('db');
        await recomputeTutorialProgressBulkSQL(db, namespace, tutorialIds);
      }
      // Authorship FK auto-set (spec 2026-06-24-tutorial-authorship-fk).
      // Best-effort: errors logged + swallowed so authorship resolution
      // can't fail a content publish. `npm run migrate:authors` catches
      // anything missed.
      try {
        await linkTutorialAuthorship(namespace, metadata);
      } catch (err) {
        LOG.warn('linkTutorialAuthorship failed; skipping', err);
      }
      // [#2811] Persist tutorial variable declarations to HANA. Best-effort:
      // errors logged + swallowed so a variable write failure never fails the
      // content publish. Slugs with no `variables` key are skipped cheaply.
      try {
        await upsertTutorialVariables(namespace, metadata);
      } catch (err) {
        LOG.warn('upsertTutorialVariables failed; skipping', err);
      }
      // Fire-and-forget: keep categories populated for publish-created tutorials.
      classifyTouchedTutorials(tutorialIds);
    }
    if (Object.keys(bodyTexts).length > 0) {
      await upsertBodyTexts(namespace, bodyTexts);
    }
    if (branchSpecs && Object.keys(branchSpecs).length > 0) {
      await upsertBranchSpecs(namespace, branchSpecs);
    }

    await UPDATE(ContentManifest)
      .where({ sessionId })
      .set({ lastAppendAt: new Date().toISOString() });

    // #805 — accumulate wall-clock onto ContentManifest so a load-balanced
    // append batch on instance A survives a commit on instance B.
    // #1667 — use CQL, not raw SQL. The hand-authored .hdbmigrationtable
    // declares these columns UNQUOTED, so HANA folds them to UPPERCASE
    // (APPENDMSTOTAL/FIRSTAPPENDAT). The old raw `"appendMsTotal"` (quoted
    // camelCase) UPDATE therefore never matched the real column — it failed
    // every batch with "invalid column name" and the timing telemetry was
    // silently lost. CQL lets CAP emit the correct per-dialect identifier
    // casing on both HANA and SQLite. `firstAppendAt` is stamped once, on the
    // first append (guarded by the already-loaded session row), reproducing
    // the original COALESCE(firstAppendAt, now) intent without a raw SQL
    // expression; `appendMsTotal` defaults to 0 at begin so `+=` is safe.
    try {
      const appendMs = Math.round(Number(process.hrtime.bigint() - appendStartHr) / 1e6);
      const setClause = { appendMsTotal: { '+=': appendMs } };
      if (!session.firstAppendAt) setClause.firstAppendAt = new Date().toISOString();
      await UPDATE(ContentManifest).where({ sessionId }).set(setClause);
    } catch (err) {
      LOG.warn(`[content/publish/append] timing update failed (non-fatal): ${err.message}`);
    }

    // Fire-and-forget: warm the image store for every image referenced in this
    // append batch. Uses setImmediate (same pattern as the post-publish
    // embeddings trigger in commitSession) so the append response returns
    // immediately and warming runs in the background. Failures are caught
    // inside warmImages — a warm failure NEVER fails the publish.
    // Skip under VITEST: the test can't await this fire-and-forget job, so its
    // post-teardown LOG.warn races vitest's forks-pool worker shutdown and
    // rejects a pending `onUserConsoleLog` RPC (EnvironmentTeardownError), reding
    // an otherwise-green suite. No image CDN/warm target exists in the unit env.
    if (slugHtmlMap.size > 0 && !process.env.VITEST) {
      setImmediate(async () => {
        try {
          const { extractImgCdnUrls } = await import('./image-warm-utils.js');
          const { warmImagesLive } = await import('./image-source-handler.js');
          for (const [slug, html] of slugHtmlMap) {
            const urls = extractImgCdnUrls(html);
            if (urls.length > 0) await warmImagesLive(urls, { slug });
          }
          const { extractAttachmentUrls } = await import('./attachment-warm-utils.js');
          const { warmAttachmentsLive } = await import('./attachment-source-handler.js');
          for (const [slug, html] of slugHtmlMap) {
            const aUrls = extractAttachmentUrls(html);
            if (aUrls.length > 0) await warmAttachmentsLive(aUrls, { slug });
          }
        } catch (err) {
          LOG.warn(`[image-warm] post-publish warm failed (non-fatal): ${err.message}`);
        }
      });
    }

    return {
      slugsAccepted: writeSlugs.length,
      writtenSlugs: writeSlugs,
      blockedContributionSlugs: [...blockedSet],
      totalSizeBytes,
      batchHash: batchHasher.digest('hex')
    };
  }

  // Derive the HANA table name from the namespace, matching content-store.js.
  const hanaTableName = () => `${namespace.replace(/\./g, '_').toUpperCase()}_CONTENTFILES`;

  async function getActiveVersion() {
    const { ContentManifest } = cds.entities(namespace);
    const [row] = await SELECT.from(ContentManifest)
      .where({ status: 'ACTIVE' })
      .columns('version');
    return row?.version ?? null;
  }

  /**
   * #672 no-revert guard. For each slug freshly written in `newVersion`, check
   * whether its sourceHash matches an *abandoned* hash from history — i.e. a
   * hash older than the most recent prior hash that differs from the incoming
   * one. If yes, the publish is trying to roll back content the server has
   * since moved past, so we reject the slug (caller DELETEs it from this
   * version; carryForwardUnchanged then re-pulls the current ACTIVE row).
   *
   * Legitimate flap `A → B → A` is permitted: when the *current upstream* IS
   * A and the most-recent-prior-differing hash is B, A does NOT appear in
   * "older than B" history → not a revert.
   *
   * Slugs without a sourceHash (pre-PR#591 legacy rows or special slugs like
   * __shell__/__nav__/__404__) are skipped — nothing to compare against.
   *
   * Two SQL round-trips total (not per-slug). Runs inside the publish lock.
   *
   * @returns {Promise<string[]>} slugs to reject (carry-forward instead of commit)
   */
  async function detectReverts(newVersion, freshSlugs) {
    if (!freshSlugs.length) return [];
    const { ContentFiles } = cds.entities(namespace);
    // On full-repo publishes freshSlugs is ~7,315 entries. A slug-IN filter
    // here would send one bound parameter per slug and
    // blow HANA's packet cap (memory note: cqn-where-in-hana-packet-cap.md;
    // same class as #1063 and #1103). Fetch the two versioned windows
    // unbounded and filter into `freshSet` in Node. ContentFiles pruned
    // to (retained versions × slugs) ≈ ~22K short rows without BLOBs stays
    // comfortably under the 5 MB per-read budget the memory note specifies.
    const freshSet = new Set(freshSlugs);

    // 1. Incoming hashes for this version (only slugs that have a sourceHash
    //    — null-sourceHash rows can't be checked).
    const incoming = (await SELECT.from(ContentFiles)
      .columns('slug', 'sourceHash')
      .where({ version: newVersion })
      .and({ sourceHash: { '!=': null } })
    ).filter(r => freshSet.has(r.slug));
    if (!incoming.length) return [];

    const incomingMap = new Map(incoming.map((r) => [r.slug, r.sourceHash]));
    const slugsWithSrcSet = new Set(incomingMap.keys());

    // 2. All prior versions of those slugs (newest-first). Same reasoning as
    //    §1: fetch versioned rows unbounded and filter by slug in Node.
    const priors = (await SELECT.from(ContentFiles)
      .columns('slug', 'sourceHash', 'version')
      .where({ version: { '<': newVersion } })
      .and({ sourceHash: { '!=': null } })
      .orderBy({ slug: 'asc', version: 'desc' })
    ).filter(r => slugsWithSrcSet.has(r.slug));

    // 3. Per slug, walk newest-first: find V_div (most recent prior hash that
    //    differs from incoming). If incoming appears in any version older
    //    than V_div, it's a revert.
    const bySlug = new Map();
    for (const r of priors) {
      if (!bySlug.has(r.slug)) bySlug.set(r.slug, []);
      bySlug.get(r.slug).push(r);
    }

    const rejected = [];
    for (const slug of slugsWithSrcSet) {
      const incomingHash = incomingMap.get(slug);
      const history = bySlug.get(slug) || [];

      // No-op republish fast-path. If the most-recent prior version already
      // has this exact sourceHash, the server's current ACTIVE state IS the
      // incoming content — re-uploading the same bytes cannot semantically
      // be a revert, regardless of what older history looks like.
      //
      // Without this fast-path the deep-history scan below can false-positive
      // on multi-flip patterns like `[X, X, Y, X]` (e.g., a slug that was
      // freshly published with hash X, carry-forwarded across several
      // versions (still X), briefly republished as Y, then back to X).
      // Walking newest-first finds Y at divIdx>0, then matches the older X
      // as "abandoned" and rejects — even though X IS the current state.
      //
      // Surfaced by rebuild-content workflow run 28322396467 (2026-06-28):
      // after PR #692 fixed the source-only short-circuit, 7 slugs whose
      // upstream markdown was unchanged for many versions but had a single
      // transient flip somewhere in their history were spuriously rejected.
      if (history.length > 0 && history[0].sourceHash === incomingHash) continue;

      // Find V_div index — the first entry whose hash differs from incoming.
      let divIdx = -1;
      for (let i = 0; i < history.length; i++) {
        if (history[i].sourceHash !== incomingHash) { divIdx = i; break; }
      }
      if (divIdx === -1) continue; // every prior hash equals incoming — re-publish of unchanged content, not a revert
      // Anything strictly older than V_div is "abandoned history". If
      // incoming matches any of those, it's a revert.
      for (let i = divIdx + 1; i < history.length; i++) {
        if (history[i].sourceHash === incomingHash) {
          rejected.push(slug);
          break;
        }
      }
    }
    return rejected;
  }

  async function commitSession({ sessionId, allowRevertSlugs = [], pipelineToken = null, conceptPhaseToken = null }) {
    const { ContentManifest } = cds.entities(namespace);

    const existing = await SELECT.one.from(ContentManifest).where({ sessionId });
    if (!existing) {
      const err = new Error(`No manifest for sessionId ${sessionId}`);
      err.statusCode = 404;
      throw err;
    }
    if (existing.status === 'ACTIVE') {
      return {
        version: existing.version,
        fileCount: existing.fileCount,
        totalSizeBytes: existing.totalSizeBytes,
        durationMs: existing.publishDurationMs || 0,
        freshSlugs: [], // already active → nothing freshly published to purge
        alreadyActive: true
      };
    }
    if (existing.status !== 'PUBLISHING') {
      const err = new Error(`Cannot commit session in status ${existing.status}`);
      err.statusCode = 409;
      throw err;
    }

    // [#NEW-03] Fence stale lease-holders and atomically claim PUBLISHING -> COMMITTING
    // so neither duplicate commit requests, late appends, nor the 5-min watchdog can race.
    const lockCheck = await verifyOrRenewLock(LOCK_NAME, sessionId, LOCK_DURATION_MS, namespace);
    if (!lockCheck.ok) {
      const err = new Error(`Publish session ${sessionId} lost lock ownership`);
      err.statusCode = 409;
      throw err;
    }
    const claimed = await UPDATE(ContentManifest)
      .where({ sessionId, status: 'PUBLISHING' })
      .set({ status: 'COMMITTING', lastAppendAt: new Date().toISOString() });
    if (!claimed) {
      const latest = await SELECT.one.from(ContentManifest).where({ sessionId });
      if (latest?.status === 'ACTIVE') {
        return {
          version: latest.version,
          fileCount: latest.fileCount,
          totalSizeBytes: latest.totalSizeBytes,
          durationMs: latest.publishDurationMs || 0,
          freshSlugs: [],
          alreadyActive: true,
        };
      }
      const err = new Error(`Cannot commit session in status ${latest?.status ?? 'UNKNOWN'}`);
      err.statusCode = 409;
      throw err;
    }

    const startTime = Date.now();
    const newVersion = existing.version;

    // Capture the set of slugs freshly written by /append BEFORE carry-forward
    // runs (carry-forward INSERTs more rows for this version, which would
    // otherwise inflate the "fresh" set used for embedding triggering).
    const { ContentFiles } = cds.entities(namespace);
    const freshRows = await SELECT.from(ContentFiles)
      .columns('slug')
      .where({ version: newVersion });
    let freshSlugs = freshRows.map((r) => r.slug);

    // #672 — no-revert guard. Detect slugs whose incoming sourceHash matches a
    // previously-superseded version (i.e. the publish would roll back content
    // the server has moved past). DELETE rejected slugs from the in-flight
    // version; carryForwardUnchanged below then re-pulls the current ACTIVE
    // row for them, so the result is "we silently kept the existing content."
    //
    // Operator override (allowRevertSlugs): the guard cannot distinguish a
    // stale-cache revert from an intentional re-publish of current upstream
    // that the guard reads as an abandoned-history match (source-byte churn,
    // e.g. commit-timestamp / injected-frontmatter drift across a branch
    // migration). A slug explicitly listed in allowRevertSlugs is committed
    // anyway — logged + recorded for audit, never silently. Default (empty
    // list) preserves the original guard behavior exactly.
    const detectedReverts = await detectReverts(newVersion, freshSlugs);
    const allowRevertSet = new Set(Array.isArray(allowRevertSlugs) ? allowRevertSlugs : []);
    const allowedReverts = detectedReverts.filter((s) => allowRevertSet.has(s));
    const rejectedReverts = detectedReverts.filter((s) => !allowRevertSet.has(s));
    if (allowedReverts.length) {
      LOG.warn(`[content/publish/commit] #672 override: committing ${allowedReverts.length} operator-approved revert(s): ${allowedReverts.join(', ')}`);
    }
    if (rejectedReverts.length) {
      LOG.warn(`[content/publish/commit] #672 rejecting ${rejectedReverts.length} revert(s): ${rejectedReverts.join(', ')}`);
      // Chunk to stay under HANA's packet cap: rejectedReverts can in
      // principle be as large as freshSlugs (~7,315 on a full publish).
      // Same rationale as the appendToSession DELETE above. Only slugs NOT
      // operator-approved are deleted; allowed reverts stay committed.
      for (let i = 0; i < rejectedReverts.length; i += 500) {
        const chunk = rejectedReverts.slice(i, i + 500);
        await DELETE.from(ContentFiles).where({ version: newVersion, slug: { in: chunk } });
      }
      const rejectedSet = new Set(rejectedReverts);
      freshSlugs = freshSlugs.filter((s) => !rejectedSet.has(s));
    }

    // Carry forward unchanged slugs from the previously-ACTIVE manifest.
    // This logic is lifted verbatim from the legacy publishHandler at
    // srv/lib/content-store.js:320-378 so prod/SQLite parity is preserved.
    // Carry forward unchanged slugs from the previously-ACTIVE manifest — UNLESS
    // Option B steady state (CONTENT_DELTA_SKIP_CARRYFORWARD) is on. Skipping it
    // makes the publish O(changed slugs): ContentFiles(newVersion) then holds only
    // the freshly-appended slugs; ALL reads serve from ContentCurrent (read flag)
    // and rollback replays from ContentHistory. Only enable once the read cutover
    // is complete AND ContentCurrent is fully seeded — else serving breaks.
    let carriedForward = 0;
    let carriedSize = 0;
    if (!isDeltaSkipCarryForward()) {
      ({ carriedForward, carriedSize } = await carryForwardUnchanged(namespace, newVersion, hanaTableName, getActiveVersion));
    } else {
      LOG.info('[content/publish/commit] Option B: carry-forward SKIPPED (O(changed) publish)');
    }

    // Option B dual-write (Workstream D, flag-gated, fail-safe). Mirror the
    // freshly-published slugs into the mutable ContentCurrent + append-only
    // ContentHistory alongside the legacy ContentFiles write, so readers can be
    // cut over behind a separate read flag with a safe fallback. Never throws
    // into the commit tx — the legacy write remains the source of truth until
    // the read cutover.
    if (isDeltaWrite()) {
      try {
        const { written } = await dualWriteCurrentAndHistory(namespace, newVersion, freshSlugs, hanaTableName);
        LOG.info(`[content/publish/commit] Option B dual-write: ${written} slug(s) → ContentCurrent/ContentHistory`);
      } catch (err) {
        LOG.error('[content/publish/commit] Option B dual-write failed (non-fatal; legacy ContentFiles write is source of truth):', err.message);
      }
    }

    // Compute aggregated size after carry-forward for the manifest stats.
    const freshAgg = await SELECT.one.from(ContentFiles)
      .columns('count(*) as c', 'sum(sizeBytes) as s')
      .where({ version: newVersion });
    const freshCount = (freshAgg?.c || 0) - carriedForward;
    const freshSize  = (Number(freshAgg?.s) || 0) - carriedSize;

    // Recompute TaskRecords progress for any tutorials whose stepCount changed.
    await recomputeProgressForChangedTutorials(namespace, newVersion);

    // Mark previous ACTIVE as SUPERSEDED, flip new to ACTIVE.
    await UPDATE(ContentManifest)
      .where({ status: 'ACTIVE' })
      .and({ version: { '!=': newVersion } })
      .set({ status: 'SUPERSEDED' });

    const durationMs = Date.now() - startTime;
    const activated = await UPDATE(ContentManifest)
      .where({ sessionId, status: 'COMMITTING' })
      .set({
        status: 'ACTIVE',
        fileCount: freshCount + carriedForward,
        totalSizeBytes: freshSize + carriedSize,
        publishDurationMs: durationMs,
        // #2727 — record the render-pipeline token this publish was rendered
        // with so the next publish can detect a parser/template/CSS change.
        // null (older client that omits it) leaves the column NULL → the next
        // delta publish sees serverToken=undefined and force-republishes once,
        // which is the safe degrade.
        pipelineToken: pipelineToken ?? null,
        // #2802 — record the concept-render phase token so the next publish can
        // skip the concept-render phase when concepts + shell are unchanged.
        // null (older client or skip path) leaves the column NULL → force-renders
        // on the next publish, which is the safe degrade.
        conceptPhaseToken: conceptPhaseToken ?? null
      });
    if (!activated) {
      const err = new Error(`Publish session ${sessionId} was invalidated before final activation`);
      err.statusCode = 409;
      throw err;
    }

    await releaseLock(LOCK_NAME, sessionId, namespace).catch(() => {});

    // Trigger post-publish embeddings for fresh slugs (parity with the legacy
    // publishHandler at srv/lib/content-store.js:578-588). Scheduled via
    // setImmediate so the commit response returns immediately and the embedding
    // job runs in the background. Without this, RAG freshness would lag behind
    // every chunked publish until the hourly reconciliation job catches up.
    // Skip under VITEST — see the image-warm block above: the unmanaged
    // setImmediate callback's LOG.warn (ChatSettings table absent in the unit
    // in-memory DB) fires after the worker tears down, rejecting a pending
    // `onUserConsoleLog` RPC and reding a green suite.
    if (freshSlugs.length > 0 && !process.env.VITEST) {
      setImmediate(async () => {
        try {
          const { ChatSettings } = cds.entities(namespace);
          const settings = await SELECT.one.from(ChatSettings);
          const { triggerPostPublishEmbeddings } = await import('./content-store.js');
          await triggerPostPublishEmbeddings({ changedSlugs: freshSlugs, settings });
        } catch (err) {
          LOG.warn('post-publish embeddings setup failed (non-fatal)', err.message);
        }
      });
    }

    // Close the PipelineLog row started in beginPublishSession. The summary
    // text is what shows in the Pipeline Logs list-report row; metadata
    // captures the full structured result for the Object Page Metadata facet.
    try {
      const revertSuffix = rejectedReverts.length ? ` (${rejectedReverts.length} revert${rejectedReverts.length === 1 ? '' : 's'} rejected)` : '';
      const overrideSuffix = allowedReverts.length ? ` (${allowedReverts.length} revert${allowedReverts.length === 1 ? '' : 's'} overridden)` : '';
      const summary = `Published v${newVersion}: ${freshCount} new + ${carriedForward} carried = ${freshCount + carriedForward} slugs in ${durationMs}ms${revertSuffix}${overrideSuffix}`;
      await logPipelineEnd(
        sessionId,
        'SUCCESS',
        summary,
        null,  // errorDetails — none on SUCCESS
        namespace
      );
      // #672 — surface rejected + operator-overridden slugs on the PipelineLog
      // row's metadata. logPipelineEnd's 4th arg is errorDetails (not
      // metadata); metadata was set at logPipelineStart. We merge here rather
      // than changing the shared pipeline-log.js API.
      if (rejectedReverts.length || allowedReverts.length) {
        const { PipelineLog } = cds.entities(namespace);
        const existing = await SELECT.one.from(PipelineLog, sessionId).columns('metadata');
        const merged = { ...(existing?.metadata ? safeJsonParse(existing.metadata) : {}) };
        if (rejectedReverts.length) merged.rejectedReverts = rejectedReverts;
        if (allowedReverts.length) merged.allowedReverts = allowedReverts;
        await UPDATE(PipelineLog, sessionId).set({ metadata: JSON.stringify(merged) });
      }
    } catch (logErr) {
      LOG.warn(`[content/publish/commit] PipelineLog end failed (non-fatal): ${logErr.message}`);
    }

    // #805 — Write PublishTimings row + histogram observations.
    // Best-effort — failure here MUST NOT prevent commit success.
    try {
      const { PublishTimings } = cds.entities(namespace);
      const [freshManifest] = await SELECT.from(ContentManifest).where({ sessionId }).columns(
        'createdAt', 'firstAppendAt', 'appendMsTotal', 'version', 'trigger', 'initiator'
      );
      if (freshManifest) {
        const createdAtMs = new Date(freshManifest.createdAt).getTime();
        const firstAppendMs = freshManifest.firstAppendAt
          ? new Date(freshManifest.firstAppendAt).getTime()
          : createdAtMs;
        const beginMs = Math.max(0, firstAppendMs - createdAtMs);
        const appendMsTotal = freshManifest.appendMsTotal || 0;
        const commitMs = durationMs;
        const totalMs = Math.round(Date.now() - createdAtMs);
        const outcome = rejectedReverts.length ? 'rejected' : 'committed';

        await INSERT.into(PublishTimings).entries({
          sessionId,
          manifestVersion: freshManifest.version,
          mode: freshManifest.trigger || 'unknown',
          initiator: freshManifest.initiator || null,
          slugCount: freshCount + carriedForward,
          beginMs, appendMsTotal, commitMs, totalMs,
          outcome,
        });

        metrics.observe('publish.begin.ms', beginMs);
        metrics.observe('publish.append.ms', appendMsTotal);
        metrics.observe('publish.commit.ms', commitMs);
        metrics.observe('publish.total.ms', totalMs);
        metrics.counter(outcome === 'rejected' ? 'publish.commit.reject' : 'publish.commit.ok');
        if (outcome === 'rejected') {
          void alerting.raise({
            eventType: 'PublishRejected',
            severity: 'ERROR',
            category: 'ALERT',
            subject: `Content publish rejected ${rejectedReverts.length} slug(s)`,
            body: `Rejected reverts: ${rejectedReverts.join(', ')}`,
            resource: { resourceName: 'content-publish', resourceType: 'service' }
          }); // fire-and-forget; helper is fail-open, do NOT await-block the commit path
        }
      }
    } catch (metricsErr) {
      LOG.warn(`[content/publish/commit] PublishTimings insert failed (non-fatal): ${metricsErr.message}`);
    }

    return {
      version: newVersion,
      fileCount: freshCount + carriedForward,
      totalSizeBytes: freshSize + carriedSize,
      durationMs,
      carriedForward,
      // freshSlugs — the slugs freshly written by this publish (post revert
      // filtering), surfaced so commitHandler can issue a targeted edge
      // Fast-Purge by per-item tag (srv/lib/fast-purge.js).
      freshSlugs,
      // #672 — empty array (not omitted) so clients can rely on the field
      // being present in every commit response. `allowedReverts` lists slugs
      // that WERE detected as reverts but committed anyway per an explicit
      // operator override (allowRevertSlugs); also always present.
      rejectedReverts,
      allowedReverts,
      alreadyActive: false
    };
  }

  async function abortSession({ sessionId, reason }) {
    const { ContentManifest } = cds.entities(namespace);
    const existing = await SELECT.one.from(ContentManifest).where({ sessionId });
    if (!existing) {
      // Idempotent: nothing to abort.
      return { aborted: true };
    }
    if (existing.status === 'PUBLISHING') {
      await UPDATE(ContentManifest)
        .where({ sessionId })
        .set({ status: 'FAILED', trigger: ((existing.trigger || '') + ` [aborted: ${reason || 'unknown'}]`).slice(0, 500) });
      await releaseLock(LOCK_NAME, sessionId, namespace).catch(() => {});

      // Close the PipelineLog row started in beginPublishSession (FAILED).
      try {
        await logPipelineEnd(
          sessionId,
          'FAILED',
          `Aborted v${existing.version}: ${reason || 'unknown'}`,
          reason || null,
          namespace
        );
      } catch (logErr) {
        LOG.warn(`[content/publish/abort] PipelineLog end failed (non-fatal): ${logErr.message}`);
      }

      // #805 — Write PublishTimings row for the aborted publish.
      try {
        const { PublishTimings } = cds.entities(namespace);
        const createdAtMs = new Date(existing.createdAt).getTime();
        const firstAppendMs = existing.firstAppendAt
          ? new Date(existing.firstAppendAt).getTime()
          : createdAtMs;
        await INSERT.into(PublishTimings).entries({
          sessionId,
          manifestVersion: existing.version,
          mode: existing.trigger || 'unknown',
          initiator: existing.initiator || null,
          slugCount: 0,
          beginMs: Math.max(0, firstAppendMs - createdAtMs),
          appendMsTotal: existing.appendMsTotal || 0,
          commitMs: 0,
          totalMs: Math.round(Date.now() - createdAtMs),
          outcome: 'aborted',
        });
        metrics.counter('publish.abort');
      } catch (metricsErr) {
        LOG.warn(`[content/publish/abort] PublishTimings insert failed (non-fatal): ${metricsErr.message}`);
      }
    }
    // FAILED, ACTIVE, SUPERSEDED → no-op, idempotent.
    return { aborted: true };
  }

  return { beginPublishSession, appendToSession, commitSession, abortSession };
}

// ---------------------------------------------------------------------------
// Module-private helpers — lifted verbatim from srv/lib/content-store.js
// (the publishHandler metadata + body-text upsert loop). Parameterized on
// namespace so prod and QA channels share the implementation. PipelineLog
// instrumentation lives at the session boundary (beginPublishSession /
// commitSession / abortSession) — these helpers stay log-free for clean
// composition.
// ---------------------------------------------------------------------------

async function upsertTutorialMetadata(namespace, metadata) {
  // Batched implementation (#2802): replaces per-slug N+1 SELECT+write loop.
  //
  // Phase 1 — Slug → tutorialId resolution via ONE LOWER(slug) IN query per
  //   500-slug chunk (HANA packet-safe ceiling, mirrors
  //   recomputeProgressForChangedTutorials:1619). Per-row LOWER(slug) = ?
  //   is replaced by a single batch SELECT with positional-bind → inline-
  //   literal fallback for HANA driver quirks.
  //
  // Phase 2 — For all resolved tutorialIds: ONE SELECT on Tutorials (legacyId
  //   self-heal check), ONE SELECT on Steps, ONE SELECT on TutorialMeta.
  //   Maps keyed by ID / (tutorial_ID, stepOrder) / tutorial_ID.
  //
  // Phase 3 — legacyId allocation: read MAX(legacyId) once per entity that
  //   needs new IDs and increment in-memory. Same semantics as the old
  //   getNextLegacyId() calls: only assigns on INSERT or NULL self-heal.
  //
  // Phase 4 — Writes: multi-row INSERT for new rows; per-row UPDATE for
  //   existing rows (UPDATEs stay per-row so update failures stay isolated,
  //   matching tasks 6/7 pattern).
  //
  // ROW-EQUIVALENCE: same rows, same values, same insert-vs-update decision,
  // same legacyId assignment semantics as the original per-row code.
  const { Tutorials, Steps } = cds.entities(namespace);
  const { TutorialMeta } = cds.entities(namespace);
  const db = await cds.connect.to('db');
  const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
  const { table, idCol, slugCol } = tutorialsTableInfo(namespace, isHana);

  // Normalize all slugs to lowercase upfront.
  // Canonical slug is lowercase. Source repos sometimes ship folder names with
  // uppercase (e.g. .../extend-RAP-App/) but Hugo emits lowercase URLs and the
  // read path 301-redirects to the lowercase form (see content-store.js
  // serveHandler). Lowercasing here keeps the write path consistent with reads
  // and prevents duplicate Tutorials rows when reference data was originally
  // seeded with mixed case. See plan 2026-05-31-mixed-case-slug-stepcount.md.
  const entries = Object.entries(metadata).map(([rawSlug, meta]) => [rawSlug.toLowerCase(), meta]);
  if (entries.length === 0) return { tutorialIds: [] };

  // -----------------------------------------------------------------------
  // Phase 1: Batch LOWER(slug) IN lookup → slug→tutorialId Map
  // -----------------------------------------------------------------------
  // slug → tutorialId for slugs that already exist in Tutorials.
  const slugToExistingId = new Map();
  const lowerSlugs = entries.map(([slug]) => slug);
  const CHUNK = 500;

  for (let i = 0; i < lowerSlugs.length; i += CHUNK) {
    const chunk = lowerSlugs.slice(i, i + CHUNK);
    let batch;
    try {
      const placeholders = chunk.map(() => '?').join(',');
      batch = await db.run(
        `SELECT ${idCol}, LOWER(${slugCol}) AS LSLUG FROM ${table} WHERE LOWER(${slugCol}) IN (${placeholders})`,
        chunk
      );
    } catch (e) {
      // Fallback: some HANA driver versions reject positional placeholders for
      // IN (...). Interpolate a sanitized single-quoted list. Slugs are
      // case-folded already and the DB schema constrains them, but the
      // single-quote escape is belt-and-suspenders.
      LOG.warn(`upsertTutorialMetadata: positional bind failed (${e.message}); falling back to inline literal`);
      const lit = chunk.map(s => `'${String(s).replace(/'/g, "''")}'`).join(',');
      batch = await db.run(
        `SELECT ${idCol}, LOWER(${slugCol}) AS LSLUG FROM ${table} WHERE LOWER(${slugCol}) IN (${lit})`
      );
    }
    if (batch) {
      for (const row of batch) {
        // HANA returns uppercase column names; SQLite returns mixed-case.
        const id = row.ID ?? row.id;
        const lslug = row.LSLUG ?? row.lslug;
        if (id && lslug) slugToExistingId.set(lslug, id);
      }
    }
  }

  // Partition entries into updates (existing) and inserts (new).
  // Assign new UUIDs for inserts now so we have all tutorialIds before writes.
  const toUpdate = []; // { slug, meta, tutorialId }
  const toInsert = []; // { slug, meta, tutorialId (new UUID) }
  for (const [slug, meta] of entries) {
    const existingId = slugToExistingId.get(slug);
    if (existingId) {
      toUpdate.push({ slug, meta, tutorialId: existingId });
    } else {
      toInsert.push({ slug, meta, tutorialId: cds.utils.uuid() });
    }
  }

  const allTutorialIds = [
    ...toUpdate.map(e => e.tutorialId),
    ...toInsert.map(e => e.tutorialId),
  ];

  // -----------------------------------------------------------------------
  // Phase 2: Batch reads for legacyId self-heal (Tutorials), Steps, TutorialMeta
  // -----------------------------------------------------------------------

  // Tutorials legacyId check for existing rows (self-heal: fill NULL legacyIds).
  // ONE SELECT for all IDs to be updated.
  const existingTutLegacyIds = new Map(); // tutorialId → legacyId (or null)
  if (toUpdate.length > 0) {
    const updateIds = toUpdate.map(e => e.tutorialId);
    for (let i = 0; i < updateIds.length; i += CHUNK) {
      const chunkIds = updateIds.slice(i, i + CHUNK);
      const rows = await SELECT.from(Tutorials)
        .where({ ID: { in: chunkIds } })
        .columns('ID', 'legacyId');
      for (const row of rows) {
        existingTutLegacyIds.set(row.ID, row.legacyId ?? null);
      }
    }
  }

  // Steps: ONE SELECT for all tutorial IDs.
  // Map keyed by "tutorial_ID:stepOrder" → { ID, legacyId }.
  const existingStepMap = new Map(); // `${tutorial_ID}:${stepOrder}` → { ID, legacyId }
  if (allTutorialIds.length > 0) {
    for (let i = 0; i < allTutorialIds.length; i += CHUNK) {
      const chunkIds = allTutorialIds.slice(i, i + CHUNK);
      const rows = await SELECT.from(Steps)
        .where({ tutorial_ID: { in: chunkIds } })
        .columns('ID', 'tutorial_ID', 'stepOrder', 'legacyId');
      for (const row of rows) {
        existingStepMap.set(`${row.tutorial_ID}:${row.stepOrder}`, { ID: row.ID, legacyId: row.legacyId ?? null });
      }
    }
  }

  // TutorialMeta: ONE SELECT for all tutorial IDs.
  const existingMetaMap = new Map(); // tutorial_ID → { ID, legacyId, reviewedDate }
  if (allTutorialIds.length > 0) {
    for (let i = 0; i < allTutorialIds.length; i += CHUNK) {
      const chunkIds = allTutorialIds.slice(i, i + CHUNK);
      const rows = await SELECT.from(TutorialMeta)
        .where({ tutorial_ID: { in: chunkIds } })
        .columns('ID', 'tutorial_ID', 'legacyId', 'reviewedDate');
      for (const row of rows) {
        existingMetaMap.set(row.tutorial_ID, {
          ID: row.ID,
          legacyId: row.legacyId ?? null,
          reviewedDate: row.reviewedDate ?? null,
        });
      }
    }
  }

  // -----------------------------------------------------------------------
  // Phase 3: legacyId allocation — read MAX once per entity, then increment
  // in memory. Only allocates where the old code would have (INSERT, or NULL
  // self-heal on UPDATE). Preserves exact semantics.
  //
  // For HANA: MAX(legacyId) over the table (publish is serialised by the
  // LOCK_NAME advisory lock so concurrent collision is not possible).
  // For SQLite: same approach — avoids module-level counter drift in tests.
  // -----------------------------------------------------------------------

  // Determine how many new IDs are needed per entity, then read MAX once.
  // Tutorials: new = toInsert.length + toUpdate rows with legacyId==null
  // Steps: count across all tutorials
  // TutorialMeta: toInsert.length + toUpdate rows with no existing meta

  // Count Tutorials needing a new legacyId
  let tutLegacyNeeded = toInsert.length;
  for (const { tutorialId } of toUpdate) {
    if ((existingTutLegacyIds.get(tutorialId) ?? null) == null) tutLegacyNeeded++;
  }

  // Count Steps needing a new legacyId
  let stepsLegacyNeeded = 0;
  for (const { meta, tutorialId } of [...toUpdate, ...toInsert]) {
    if (!Array.isArray(meta.steps)) continue;
    for (const step of meta.steps) {
      const existing = existingStepMap.get(`${tutorialId}:${step.number}`);
      if (!existing || !existing.legacyId) stepsLegacyNeeded++;
    }
  }

  // Count TutorialMeta needing a new legacyId (only on INSERT — no self-heal for meta)
  let metaLegacyNeeded = 0;
  for (const { tutorialId } of [...toUpdate, ...toInsert]) {
    if (!existingMetaMap.has(tutorialId)) metaLegacyNeeded++;
  }

  // Read MAX(legacyId) once per entity needing IDs, then allocate in-memory.
  // Returns a counter function that dispenses the next legacyId sequentially.
  async function makeCounter(entity, needed) {
    if (needed === 0) return () => { throw new Error(`no legacyIds needed for ${entity}`); };
    const isHanaDb = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
    if (isHanaDb) {
      // On HANA use the sequence for correctness (concurrent safety, gaps OK).
      // Publish is serialised by the LOCK_NAME advisory lock so in-memory
      // allocation would also be safe, but the HANA sequence is the canonical
      // source of truth — keep it. Each call is a single NEXTVAL roundtrip.
      return async () => getNextLegacyId(entity, db);
    }
    // SQLite: compute MAX(legacyId) with raw SQL once, then allocate in-memory.
    // Table name follows the CDS SQLite naming convention:
    //   "namespace_Entity" e.g. "com_sap_developers_ims_Tutorials"
    const sqliteTable = `"${namespace.replace(/\./g, '_')}_${entity}"`;
    let maxRow;
    try {
      const rows = await db.run(`SELECT MAX(legacyId) AS maxId FROM ${sqliteTable}`);
      maxRow = rows?.[0];
    } catch {
      maxRow = null;
    }
    // maxRow.maxId is null when the table is empty — start from 10_000_000 to
    // match the module-counter baseline in getNextLegacyId on SQLite.
    let current = (maxRow?.maxId ?? 10_000_000);
    return () => ++current;
  }

  const getTutLegacyId   = await makeCounter('Tutorials',   tutLegacyNeeded);
  const getStepLegacyId  = await makeCounter('Steps',       stepsLegacyNeeded);
  const getMetaLegacyId  = await makeCounter('TutorialMeta', metaLegacyNeeded);

  // -----------------------------------------------------------------------
  // Phase 4a: Write Tutorials (multi-row INSERT for new; per-row UPDATE for
  // existing). Chunk-level try/catch for INSERT; per-row catch for UPDATE.
  // -----------------------------------------------------------------------
  // [tutorial-step-pacing] optionalSteps is stored as a comma-joined string
  // of step numbers (e.g. "2,5") — mirrors the existing low-cardinality
  // scalar-column convention on this table (no new composition/child table
  // needed for a handful of step numbers). Null when the tutorial has no
  // optional steps. Read back + parsed in srv/developer-service.js's
  // completion calc.
  const serializeOptionalSteps = (meta) =>
    Array.isArray(meta.optionalSteps) && meta.optionalSteps.length > 0
      ? meta.optionalSteps.join(',')
      : null;

  const tutorialInsertRows = [];
  for (const { slug, meta, tutorialId } of toInsert) {
    tutorialInsertRows.push({
      ID: tutorialId,
      slug,
      title: meta.title,
      description: meta.description || null,
      averageTimeToComplete: meta.time || null,
      experienceTag: meta.level || null,
      primaryTag: meta.primaryTag || null,
      stepCount: Array.isArray(meta.steps) ? meta.steps.length : null,
      optionalSteps: serializeOptionalSteps(meta),
      status: 'ACTIVE',
      legacyId: await getTutLegacyId(),  // [#431]
    });
  }
  // Track which NEW tutorialIds actually landed in the DB. On INSERT chunk
  // success all toInsert IDs are present; on failure none are. This gates the
  // step/meta writes below so we never attempt FK-violating step inserts for a
  // tutorial row that doesn't exist.
  const insertedTutorialIds = new Set();
  if (tutorialInsertRows.length > 0) {
    try {
      await INSERT.into(Tutorials).entries(tutorialInsertRows);
      // Chunk succeeded — all IDs are now in the DB.
      for (const { tutorialId } of toInsert) insertedTutorialIds.add(tutorialId);
    } catch (err) {
      console.warn(`[content/publish] Tutorials INSERT chunk failed:`, err.message);
      // insertedTutorialIds stays empty — steps and meta for these tutorials
      // will be skipped below rather than causing FK-violation warnings.
    }
  }

  for (const { slug, meta, tutorialId } of toUpdate) {
    try {
      const updates = {
        title: meta.title,
        description: meta.description || null,
        averageTimeToComplete: meta.time || null,
        experienceTag: meta.level || null,
        primaryTag: meta.primaryTag || null,
        stepCount: Array.isArray(meta.steps) ? meta.steps.length : null,
        optionalSteps: serializeOptionalSteps(meta),
        status: 'ACTIVE',
      };
      // [#431] Self-heal: fill NULL legacyId on existing rows.
      // Note: this does NOT propagate to CompletionPathItems — that fixup is
      // the repair script's job (scripts/repair-tutorial-legacyid.cjs).
      if ((existingTutLegacyIds.get(tutorialId) ?? null) == null) {
        updates.legacyId = await getTutLegacyId();
      }
      await UPDATE(Tutorials).where({ ID: tutorialId }).set(updates);
    } catch (err) {
      console.warn(`[content/publish] metadata upsert failed for ${slug}:`, err.message);
    }
  }

  // -----------------------------------------------------------------------
  // Phase 4b: Write Steps. Partition into INSERT rows and per-row UPDATEs.
  // -----------------------------------------------------------------------
  const stepInsertRows = [];
  // insertedTutorialIds was populated above after the Tutorials INSERT chunk.
  // Existing tutorials (toUpdate) always proceed — their ID is already in the DB.
  // New tutorials (toInsert) only get steps written if their Tutorials row landed.

  const tutorialIds = []; // for the batched progress recompute (#382 phase E)

  // Set of IDs that came from toInsert (used to distinguish new vs existing).
  const isNewTutorial = new Set(toInsert.map(e => e.tutorialId));

  for (const { slug, meta, tutorialId } of [...toUpdate, ...toInsert]) {
    if (!Array.isArray(meta.steps)) continue;

    // For NEW tutorials whose Tutorials INSERT chunk failed, skip all steps —
    // the parent row doesn't exist in the DB and FK-violating writes would warn.
    if (isNewTutorial.has(tutorialId) && !insertedTutorialIds.has(tutorialId)) continue;

    // Collect tutorialIds for the batched bulk recompute (#382 phase E).
    // The caller in appendToSession runs ONE set-based MERGE for every
    // tutorial in this batch after the upsert loop completes. Without
    // this, users who marked steps complete before the authoritative
    // stepCount was set keep stale progress=100/COMPLETED rows even
    // after the true denominator grows. See issue #89.
    tutorialIds.push(tutorialId);

    for (const step of meta.steps) {
      const key = `${tutorialId}:${step.number}`;
      const existingStep = existingStepMap.get(key);

      if (existingStep) {
        // Per-row UPDATE so failures stay isolated.
        try {
          const updates = { title: step.title, status: 'ACTIVE' };
          if (!existingStep.legacyId) {
            updates.legacyId = await getStepLegacyId();
          }
          await UPDATE(Steps).where({ ID: existingStep.ID }).set(updates);
        } catch (err) {
          console.warn(`[content/publish] Step UPDATE failed (${slug}:${step.number}):`, err.message);
        }
      } else {
        stepInsertRows.push({
          ID: cds.utils.uuid(),
          tutorial_ID: tutorialId,
          stepOrder: step.number,
          title: step.title,
          status: 'ACTIVE',
          legacyId: await getStepLegacyId(),
        });
      }
    }
  }

  if (stepInsertRows.length > 0) {
    try {
      await INSERT.into(Steps).entries(stepInsertRows);
    } catch (err) {
      console.warn(`[content/publish] Steps INSERT chunk failed:`, err.message);
    }
  }

  // -----------------------------------------------------------------------
  // Phase 4c: Write TutorialMeta. Multi-row INSERT for new rows; per-row
  // UPDATE for existing rows (only refreshes reviewedDate when newer).
  // Auto-init TutorialMeta: new tutorial → INSERT; refreshed → UPDATE reviewedDate.
  //
  // #862 reopen (2026-07-02): DO NOT stamp `owner`/`ownerEmail` from
  // `primaryContributorEmail` here. A contributor is not the owner —
  // someone who fixed a typo shouldn't inherit responsibility for a
  // tutorial they didn't author. Prior versions of this code set
  // `owner: primaryContributorEmail, ownerEmail: primaryContributorEmail`
  // which silently promoted committers to declared owners across
  // hundreds of tutorials.
  //
  // `TutorialMeta.ownerEmail` is now set exclusively by
  // linkTutorialAuthorship() below (which runs after this function
  // in the same publish session). That path resolves the owner from
  // frontmatter `author_profile` → `Users.githubLogin` — the
  // authoritative "declared owner" signal — and only fills NULL for
  // existing rows so admin corrections are preserved.
  // -----------------------------------------------------------------------
  const metaInsertRows = [];

  for (const { slug, meta, tutorialId } of [...toUpdate, ...toInsert]) {
    // For NEW tutorials whose Tutorials INSERT chunk failed, skip meta —
    // the parent row doesn't exist in the DB.
    if (isNewTutorial.has(tutorialId) && !insertedTutorialIds.has(tutorialId)) continue;

    const lastUpdated = meta.lastUpdated || null;
    const existingMeta = existingMetaMap.get(tutorialId);

    if (!existingMeta) {
      metaInsertRows.push({
        ID: cds.utils.uuid(),
        tutorial_ID: tutorialId,
        owner: null,
        ownerEmail: null,
        reviewedDate: lastUpdated,
        monitoredStatus: 'ACTIVE',
        notificationNumber: 0,
        lastNotificationDate: null,
        legacyId: await getMetaLegacyId(),
      });
    } else {
      // Per-row UPDATE so failures stay isolated.
      try {
        const newTs = lastUpdated ? Date.parse(lastUpdated) : NaN;
        const existingTs = existingMeta.reviewedDate ? Date.parse(existingMeta.reviewedDate) : null;
        if (Number.isFinite(newTs)) {
          if (existingTs === null || (Number.isFinite(existingTs) && existingTs < newTs)) {
            const updates = {
              reviewedDate: lastUpdated,
              notificationNumber: 0,
              lastNotificationDate: null,
            };
            // #862 reopen: do NOT touch ownerEmail here. If it's currently
            // NULL, linkTutorialAuthorship() below will fill it from the
            // authoritative frontmatter signal. If it's non-NULL, that's
            // either a valid legacy value or an admin correction — leave it.
            await UPDATE(TutorialMeta).where({ ID: existingMeta.ID }).set(updates);
          } else if (existingTs !== null && Number.isNaN(existingTs)) {
            LOG.warn(`TutorialMeta ${slug} has unparseable reviewedDate; skipping refresh`);
          }
        }
      } catch (metaInitErr) {
        LOG.error(`TutorialMeta upsert failed for ${slug}`, metaInitErr);
      }
    }
  }

  if (metaInsertRows.length > 0) {
    try {
      await INSERT.into(TutorialMeta).entries(metaInsertRows);
    } catch (err) {
      console.warn(`[content/publish] TutorialMeta INSERT chunk failed:`, err.message);
    }
  }

  const metaUpserted = entries.length;
  if (metaUpserted > 0) {
    console.log(`[content/publish] Upserted metadata for ${metaUpserted} tutorials`);
  }
  return { tutorialIds };
}

// Authorship FK auto-set (spec 2026-06-24-tutorial-authorship-fk).
// Runs after upsertTutorialMetadata in every publish session. Uses the
// same resolveTutorialAuthor() resolver as the offline backfill
// (scripts/backfill-tutorial-authors.cjs) so the two paths can't
// diverge.
//
// Resolution sources at publish time:
//   - metadata[slug].frontmatterGithubLogin → Users.githubLogin (Phase 0,
//     durable signal; overrides existing author_ID when it hits)
//   - any existing TutorialContributors rows on this tutorial (Phase a/b,
//     role-match then any-contributor; also opportunistic contributor →
//     user_ID link for unlinked contributor rows)
//   - metadata[slug].primaryContributorEmail is passed as `ownerEmail` to
//     the resolver for orphan reporting only. As of #862 reopen, Phase (c)
//     (ownerEmail fallback) is REMOVED: TutorialMeta.ownerEmail encodes a
//     monitoring/staleness signal, not authorship, and elevating it to
//     author_ID caused 36 tutorials to falsely attribute to a monitoring
//     user on DEV. See srv/lib/resolve-tutorial-author.js for full rationale.
//
// Conservative: every UPDATE is gated by `…_ID IS NULL` so admin
// corrections are preserved. Failure mode: caller wraps this in
// try/catch — publish must not fail because of authorship resolution.
//
// #862 reopen (2026-07-02) — also fills TutorialMeta.ownerEmail from the
// resolved-author signal (only when the existing ownerEmail is NULL, to
// preserve admin corrections and legitimate legacy values). This is where
// the "declared owner" identity now enters TutorialMeta; upsertTutorial
// Metadata used to stamp it from contributors[0].email, which conflated
// "committer" with "owner." See the comment block in upsertTutorial
// Metadata for the full rationale.
//
// #777 followup — frontmatter-authoritative ownership (2026-06-30):
//   * Builds loginToUserId map from Users.githubLogin
//   * Per slug: bootstraps Users.githubLogin from frontmatter when null
//   * Calls resolver with the new frontmatterGithubLogin + loginToUserId args
//   * When resolver returns source='frontmatter', OVERWRITES Tutorials.author_ID
//     (frontmatter is durable signal). Otherwise: fills NULL only (admin
//     corrections preserved for commit-history fallback hits).
export async function linkTutorialAuthorship(namespace, metadata) {
  const db = await cds.connect.to('db');
  const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';

  // Build email→user map ONCE per publish session. Skip the whole step
  // gracefully if Users table is empty (fresh deploy before any user has
  // logged in).
  const usersTable = isHana
    ? '"COM_SAP_DEVELOPERS_IMS_USERS"'
    : 'com_sap_developers_ims_Users';
  // #862 reopen (2026-07-02): also select the raw (non-lowered) email so
  // we can write TutorialMeta.ownerEmail with the canonical Users.email
  // casing rather than a lowered version. The lowered form is used only as
  // the map key for the resolver.
  const userRows = await db.run(
    `SELECT "ID" AS id, "EMAIL" AS raw_email, LOWER(TRIM("EMAIL")) AS email FROM ${usersTable} WHERE "EMAIL" IS NOT NULL AND LENGTH(TRIM("EMAIL")) > 0`
  );
  // #1501 — do NOT return early when Users is empty: TutorialMeta.owner comes
  // from frontmatterAuthorName (no Users lookup needed) and must be stamped
  // even on a fresh deploy with no user rows. The user-dependent phases
  // (author_ID, ownerEmail) are already gated on authorUserId / map hits and
  // will naturally no-op when the maps are empty.
  const emailToUserId = new Map();
  const userIdToEmail = new Map(); // #862 reopen — id → raw email (canonical case)
  for (const r of (userRows || [])) {
    const email = r.email || r.EMAIL;
    const id = r.id || r.ID;
    const rawEmail = r.raw_email || r.RAW_EMAIL;
    if (email && !emailToUserId.has(email)) emailToUserId.set(email, id);
    if (id && rawEmail && !userIdToEmail.has(id)) userIdToEmail.set(id, rawEmail);
  }

  // Build login→user map ONCE per publish session. Used by resolver Phase 0
  // (#777 followup): frontmatterGithubLogin → Users.ID. Only rows with a
  // populated githubLogin contribute; NULL githubLogin users fall through to
  // the email-based phases.
  const loginRows = await db.run(
    `SELECT "ID" AS id, LOWER(TRIM("GITHUBLOGIN")) AS login FROM ${usersTable} WHERE "GITHUBLOGIN" IS NOT NULL AND LENGTH(TRIM("GITHUBLOGIN")) > 0`
  );
  const loginToUserId = new Map();
  for (const r of (loginRows || [])) {
    const login = r.login || r.LOGIN;
    const id = r.id || r.ID;
    if (login && !loginToUserId.has(login)) loginToUserId.set(login, id);
  }

  const tutorialsTable = isHana
    ? '"COM_SAP_DEVELOPERS_IMS_TUTORIALS"'
    : 'com_sap_developers_ims_Tutorials';
  const contributorsTable = isHana
    ? '"COM_SAP_DEVELOPERS_IMS_TUTORIALCONTRIBUTORS"'
    : 'com_sap_developers_ims_TutorialContributors';
  // #862 reopen (2026-07-02) — TutorialMeta.ownerEmail is now filled from the
  // resolved-author signal here (formerly stamped from contributors[0].email
  // in upsertTutorialMetadata). Only fills NULL — never overwrites existing.
  const tutorialMetaTable = isHana
    ? '"COM_SAP_DEVELOPERS_IMS_TUTORIALMETA"'
    : 'com_sap_developers_ims_TutorialMeta';

  let linkedAuthors = 0;
  let linkedContributors = 0;
  let linkedOwnerEmails = 0;  // #862 reopen
  let linkedOwners = 0;  // #1501 — TutorialMeta.owner from frontmatter author_name

  // -----------------------------------------------------------------------
  // Phase 0: Batch-resolve slug → tutorialId (one IN-list SELECT per 500-
  // slug chunk, matching the LOWER-IN pattern in upsertTutorialMetadata).
  // This eliminates the dominant N+1 per-slug SELECT on the Tutorials table.
  // -----------------------------------------------------------------------
  const slugToTutorialId = new Map();
  const allSlugs = Object.keys(metadata).map(s => s.toLowerCase());
  const AUTH_CHUNK = 500;

  for (let i = 0; i < allSlugs.length; i += AUTH_CHUNK) {
    const chunk = allSlugs.slice(i, i + AUTH_CHUNK);
    let batch;
    try {
      const placeholders = chunk.map(() => '?').join(',');
      batch = await db.run(
        `SELECT "ID" AS id, LOWER("SLUG") AS lslug FROM ${tutorialsTable} WHERE LOWER("SLUG") IN (${placeholders})`,
        chunk
      );
    } catch (e) {
      // Fallback: some HANA driver versions reject positional placeholders for
      // IN (...). Interpolate a sanitized single-quoted list (slug is already
      // lowercased and the DB schema constrains it, but the single-quote
      // escape is belt-and-suspenders).
      LOG.warn(`linkTutorialAuthorship: positional bind failed (${e.message}); falling back to inline literal`);
      const lit = chunk.map(s => `'${String(s).replace(/'/g, "''")}'`).join(',');
      batch = await db.run(
        `SELECT "ID" AS id, LOWER("SLUG") AS lslug FROM ${tutorialsTable} WHERE LOWER("SLUG") IN (${lit})`
      );
    }
    if (batch) {
      for (const row of batch) {
        const id  = row.id  || row.ID;
        const lsl = row.lslug || row.LSLUG;
        if (id && lsl) slugToTutorialId.set(lsl, id);
      }
    }
  }

  // -----------------------------------------------------------------------
  // Phase 0b: Batch-fetch contributors for all resolved tutorial IDs (one IN-
  // list SELECT per 500-id chunk). Groups rows by tutorial_ID so the per-slug
  // loop below can do a Map lookup instead of a DB round-trip.
  // -----------------------------------------------------------------------
  const contribsByTutorialId = new Map();
  const resolvedTutorialIds = [...slugToTutorialId.values()];

  for (let i = 0; i < resolvedTutorialIds.length; i += AUTH_CHUNK) {
    const chunk = resolvedTutorialIds.slice(i, i + AUTH_CHUNK);
    let batch;
    try {
      const placeholders = chunk.map(() => '?').join(',');
      batch = await db.run(
        `SELECT "ID" AS id, "TUTORIAL_ID" AS tutorial_id, "EMAIL" AS email, "ROLE" AS role FROM ${contributorsTable} WHERE "TUTORIAL_ID" IN (${placeholders})`,
        chunk
      );
    } catch (e) {
      LOG.warn(`linkTutorialAuthorship: contributors positional bind failed (${e.message}); falling back to inline literal`);
      const lit = chunk.map(s => `'${String(s).replace(/'/g, "''")}'`).join(',');
      batch = await db.run(
        `SELECT "ID" AS id, "TUTORIAL_ID" AS tutorial_id, "EMAIL" AS email, "ROLE" AS role FROM ${contributorsTable} WHERE "TUTORIAL_ID" IN (${lit})`
      );
    }
    if (batch) {
      for (const row of batch) {
        const tid = row.tutorial_id || row.TUTORIAL_ID;
        if (!tid) continue;
        if (!contribsByTutorialId.has(tid)) contribsByTutorialId.set(tid, []);
        contribsByTutorialId.get(tid).push({
          id:    row.id    || row.ID,
          email: row.email || row.EMAIL || null,
          role:  row.role  || row.ROLE  || null,
        });
      }
    }
  }

  for (const [rawSlug, meta] of Object.entries(metadata)) {
    const slug = rawSlug.toLowerCase();
    try {
      // Look up tutorial ID from the pre-built batch map. If the row didn't
      // get upserted for some reason, skip — backfill will catch it later.
      const tutorialId = slugToTutorialId.get(slug);
      if (!tutorialId) continue;

      // Fetch existing contributors from the pre-built batch map (to
      // opportunistically link their user_IDs AND to feed the resolver's
      // "first contributor (any role)" fallback).
      const contribs = contribsByTutorialId.get(tutorialId) || [];

      // ownerEmail = TutorialMeta.ownerEmail (already written above) OR
      // the publish payload's primaryContributorEmail as a fallback for
      // the first publish.
      const ownerEmail = meta.primaryContributorEmail || null;

      // Bootstrap pass: populate Users.githubLogin from frontmatter on the
      // first publish of each tutorial. Only runs when:
      //   - frontmatter declared a GitHub login for this tutorial
      //   - the primary contributor's email matches an existing Users row
      //   - that Users row has NULL githubLogin (idempotent — never overwrites
      //     an admin correction or a value set by an earlier bootstrap pass)
      //
      // After this fires, the loginToUserId map needs to be updated so the
      // resolver below can see the newly-populated mapping in the same loop
      // iteration.
      const fmLogin = (typeof meta.frontmatterGithubLogin === 'string' && meta.frontmatterGithubLogin.trim().length > 0)
        ? meta.frontmatterGithubLogin.trim()
        : null;
      if (fmLogin && ownerEmail) {
        const normEmail = String(ownerEmail).trim().toLowerCase();
        const bootstrapUserId = emailToUserId.get(normEmail);
        if (bootstrapUserId) {
          const res = await db.run(
            `UPDATE ${usersTable} SET "GITHUBLOGIN" = ? WHERE "ID" = ? AND ("GITHUBLOGIN" IS NULL OR LENGTH(TRIM("GITHUBLOGIN")) = 0)`,
            [fmLogin, bootstrapUserId]
          );
          if (res && (typeof res === 'number' ? res : 1) > 0) {
            // Reflect the new mapping in the session map so Phase 0 below can
            // hit it on this same iteration. Use the lowercased key — match
            // the loginToUserId map's normalization.
            loginToUserId.set(fmLogin.toLowerCase(), bootstrapUserId);
          }
        }
      }

      const { authorUserId, source, contributorUserIds } = resolveTutorialAuthor({
        contributors: contribs,
        ownerEmail,
        emailToUserId,
        frontmatterGithubLogin: fmLogin,  // NEW
        loginToUserId,                     // NEW
      });

      if (authorUserId) {
        if (source === 'frontmatter') {
          // Frontmatter is authoritative — overwrite any existing author_ID.
          // This is the architectural switch: previously, contributors[0] (the
          // most recent committer) latched into author_ID and was never corrected.
          // Now, the tutorial markdown's author_profile wins on every publish.

          // Read the existing author_ID first so we can log if we're actually
          // changing it. The extra round-trip is cheap (microseconds vs the
          // existing per-slug HANA calls) and gives us debuggability when ops
          // notices a tutorial's owner suddenly changed.
          const existing = await db.run(
            `SELECT "AUTHOR_ID" AS id FROM ${tutorialsTable} WHERE "ID" = ?`,
            [tutorialId]
          );
          const existingAuthorId = existing?.[0]?.id ?? existing?.[0]?.ID ?? null;

          const res = await db.run(
            `UPDATE ${tutorialsTable} SET "AUTHOR_ID" = ? WHERE "ID" = ?`,
            [authorUserId, tutorialId]
          );
          if (res && (typeof res === 'number' ? res : 1) > 0) {
            linkedAuthors++;
            if (existingAuthorId && existingAuthorId !== authorUserId) {
              LOG.info(`linkTutorialAuthorship: ${slug}: frontmatter overrode author_ID (was: ${existingAuthorId}, now: ${authorUserId})`);
            }
          }
        } else {
          // Commit-history fallback (role-match / any-contributor).
          // (Phase (c) `owner-email` was removed in #862 reopen; see
          // srv/lib/resolve-tutorial-author.js for rationale.)
          // Preserve admin corrections by only filling NULL.
          const res = await db.run(
            `UPDATE ${tutorialsTable} SET "AUTHOR_ID" = ? WHERE "ID" = ? AND "AUTHOR_ID" IS NULL`,
            [authorUserId, tutorialId]
          );
          // CAP's db.run for UPDATE returns affected rows on HANA as
          // either a number or an object — count it loosely.
          if (res && (typeof res === 'number' ? res : 1) > 0) linkedAuthors++;
        }
      }

      // Opportunistic per-contributor link (only NULL user_ID rows).
      for (const c of contributorUserIds) {
        const cRow = contribs[c.contributorIndex];
        if (!cRow?.id) continue;
        await db.run(
          `UPDATE ${contributorsTable} SET "USER_ID" = ? WHERE "ID" = ? AND "USER_ID" IS NULL`,
          [c.userId, cRow.id]
        );
        linkedContributors++;
      }

      // #862 reopen (2026-07-02) — TutorialMeta.ownerEmail from resolved author.
      //
      // Formerly upsertTutorialMetadata stamped `ownerEmail = primaryContributor
      // Email`, which conflated "someone who committed a change" with "declared
      // owner." That contaminated hundreds of DEV TutorialMeta rows across
      // multiple users. The fix: only set ownerEmail from the authoritative
      // author signal (Phase 0 frontmatter or role-match contributor), and
      // only when the current row's ownerEmail is NULL (never overwrite an
      // admin correction or a legacy legitimate value from IMS migration).
      //
      // If Phase 0 (frontmatter) resolved, this is the strongest signal — same
      // logic as Tutorials.author_ID. If a lower phase resolved, we still fill
      // NULL only. Rationale: ADR 0006 treats TutorialMeta.ownerEmail as a
      // MONITORING signal ("who watches for staleness"); the declared author
      // is a defensible initial monitor. If they want to stop monitoring, the
      // admin UI can clear the row explicitly.
      if (authorUserId) {
        const authorEmail = userIdToEmail.get(authorUserId);
        if (authorEmail) {
          const res = await db.run(
            `UPDATE ${tutorialMetaTable} SET "OWNEREMAIL" = ? WHERE "TUTORIAL_ID" = ? AND "OWNEREMAIL" IS NULL`,
            [authorEmail, tutorialId]
          );
          if (res && (typeof res === 'number' ? res : 1) > 0) linkedOwnerEmails++;
        }
      }

      // #1501 — TutorialMeta.owner from the declared-author display name.
      // Overwrite-on-strong-signal: frontmatter author_name always wins when
      // present (same policy as Tutorials.author_ID above; both derive from the
      // same declared-author signal). Never blanks owner from an empty value.
      // Raw db.run to match the sibling writes (bypasses managed modifiedBy —
      // intentional; see spec's rejected-modifiedBy note).
      const fmAuthorName = (typeof meta.frontmatterAuthorName === 'string' && meta.frontmatterAuthorName.trim())
        ? meta.frontmatterAuthorName.trim()
        : null;
      if (fmAuthorName) {
        const res = await db.run(
          `UPDATE ${tutorialMetaTable} SET "OWNER" = ? WHERE "TUTORIAL_ID" = ?`,
          [fmAuthorName, tutorialId]
        );
        if (res && (typeof res === 'number' ? res : 1) > 0) linkedOwners++;
      }
    } catch (perSlugErr) {
      LOG.warn(`linkTutorialAuthorship: ${slug} failed`, perSlugErr.message);
    }
  }

  if (linkedAuthors || linkedContributors || linkedOwnerEmails || linkedOwners) {
    LOG.info(`linkTutorialAuthorship: linked ${linkedAuthors} author(s), ${linkedContributors} contributor(s), ${linkedOwnerEmails} ownerEmail(s), ${linkedOwners} owner(s)`);
  }
}

async function upsertBodyTexts(namespace, bodyTexts) {
  // Upsert TutorialBodyText (sidecar for SearchableItems full-text search).
  // Replace-on-publish so search reflects current content; per-slug upsert means
  // partial publishes (e.g. single-slug rebuild) don't wipe other tutorials' body text.
  //
  // Batched: one SELECT per 500-slug chunk (HANA packet-safe ceiling established
  // at content-publish-session.js:265) → one multi-row INSERT for new slugs +
  // one UPDATE per changed slug. Replaces per-slug N+1 SELECT+write pattern.
  const { TutorialBodyText } = cds.entities(namespace);
  let bodyUpserted = 0;

  // Filter to valid entries up-front
  const entries = Object.entries(bodyTexts).filter(([, text]) => typeof text === 'string');
  if (entries.length === 0) return;

  const CHUNK = 500;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const chunk = entries.slice(i, i + CHUNK);
    const chunkSlugs = chunk.map(([slug]) => slug);
    try {
      // ONE SELECT for the whole chunk — slug-canonical: write-path-canonicalizes
      const existing = await SELECT.from(TutorialBodyText)
        .where({ slug: { in: chunkSlugs } })
        .columns('slug');
      const existingSet = new Set(existing.map(r => r.slug));

      const insertRows = [];
      for (const [slug, text] of chunk) {
        if (existingSet.has(slug)) {
          // slug-canonical: write-path-canonicalizes
          await UPDATE(TutorialBodyText).where({ slug }).set({ bodyText: text });
          bodyUpserted++;
        } else {
          insertRows.push({ slug, bodyText: text });
        }
      }
      if (insertRows.length > 0) {
        await INSERT.into(TutorialBodyText).entries(insertRows);
        bodyUpserted += insertRows.length;
      }
    } catch (bodyErr) {
      console.warn(`[content/publish] body text upsert failed for chunk [${chunkSlugs[0]}..]:`, bodyErr.message);
    }
  }

  if (bodyUpserted > 0) {
    console.log(`[content/publish] Upserted body text for ${bodyUpserted} tutorials`);
  }
}

async function upsertBranchSpecs(namespace, branchSpecs) {
  // Upsert BranchSpecs (sidecar for issue #172 PR 3 — branchPoints / skipPoints
  // JSON per slug). The decide handler reads from this rather than re-parsing
  // the gzipped HTML BLOB. Tutorials without branches/skips never appear in
  // the payload, so absence implicitly means "linear" — no row write needed.
  //
  // Batched: one SELECT per 500-slug chunk (HANA packet-safe ceiling established
  // at content-publish-session.js:265) → one multi-row INSERT for new slugs +
  // one UPDATE per changed slug. Replaces per-slug N+1 SELECT+write pattern.
  // JSON.stringify of branchPoints/skipPoints is preserved identical to before.
  const { BranchSpecs } = cds.entities(namespace);
  let bsUpserted = 0;

  // Filter to valid entries up-front; compute JSON strings before chunking
  const entries = Object.entries(branchSpecs)
    .filter(([, spec]) => spec && typeof spec === 'object')
    .map(([slug, spec]) => ({
      slug,
      branchPointsJson: JSON.stringify(spec.branchPoints ?? []),
      skipPointsJson:   JSON.stringify(spec.skipPoints   ?? []),
    }));
  if (entries.length === 0) return;

  const CHUNK = 500;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const chunk = entries.slice(i, i + CHUNK);
    const chunkSlugs = chunk.map(e => e.slug);
    try {
      // ONE SELECT for the whole chunk — slug-canonical: write-path-canonicalizes
      const existing = await SELECT.from(BranchSpecs)
        .where({ slug: { in: chunkSlugs } })
        .columns('slug');
      const existingSet = new Set(existing.map(r => r.slug));

      const insertRows = [];
      for (const { slug, branchPointsJson, skipPointsJson } of chunk) {
        if (existingSet.has(slug)) {
          // slug-canonical: write-path-canonicalizes
          await UPDATE(BranchSpecs).where({ slug }).set({
            branchPoints: branchPointsJson,
            skipPoints:   skipPointsJson,
          });
          bsUpserted++;
        } else {
          insertRows.push({
            slug,
            branchPoints: branchPointsJson,
            skipPoints:   skipPointsJson,
          });
        }
      }
      if (insertRows.length > 0) {
        await INSERT.into(BranchSpecs).entries(insertRows);
        bsUpserted += insertRows.length;
      }
    } catch (bsErr) {
      console.warn(`[content/publish] branch specs upsert failed for chunk [${chunkSlugs[0]}..]:`, bsErr.message);
    }
  }

  if (bsUpserted > 0) {
    console.log(`[content/publish] Upserted branch specs for ${bsUpserted} tutorials`);
  }
}

// ---------------------------------------------------------------------------
// Carry forward unchanged slugs from the previously-ACTIVE manifest.
// Lifted verbatim from srv/lib/content-store.js:320-378 with one adaptation:
// the "currently-being-published" slug list is determined by SELECTing distinct
// `slug` from ContentFiles WHERE version = newVersion (since /append has already
// written them) instead of being passed in as a function arg from a single-shot
// publish payload. Preserves the HANA-vs-SQLite branching exactly.
// ---------------------------------------------------------------------------
async function carryForwardUnchanged(namespace, newVersion, hanaTableName, getActiveVersion) {
  const { ContentFiles } = cds.entities(namespace);
  const prevVersion = await getActiveVersion();
  if (prevVersion === null) {
    return { carriedForward: 0, carriedSize: 0 };
  }

  const db = await cds.connect.to('db');
  const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';

  // Discover the set of slugs already appended for `newVersion`. These are the
  // "fresh" slugs we must NOT carry forward (they would duplicate-key on insert).
  const freshRows = await SELECT.from(ContentFiles)
    .columns('slug')
    .where({ version: newVersion });
  const freshSlugSet = new Set(freshRows.map(r => r.slug));

  // #1932 — slug-list-first carry forward. Read ONLY the slug column for the
  // previously-ACTIVE version to decide what actually needs carrying forward,
  // then pull the BLOB columns (CONTENT + SOURCECONTENT) for that set in small
  // chunks. This bounds commit memory to one chunk of BLOBs regardless of
  // catalog size.
  //
  // The prior implementation materialized the ENTIRE prev-version catalog —
  // every CONTENT + SOURCECONTENT BLOB — into one in-memory array (raw
  // `WHERE VERSION = ?` with no slug filter) and then discarded the fresh
  // slugs in Node. On a full/force rebuild every slug is fresh, so nothing was
  // carried forward, yet the whole catalog's BLOBs were still loaded first. As
  // the catalog grew (~2,200 tutorials) that peak tripped V8's heap limit
  // (SIGABRT / exit 134) on the memory-constrained srv-qa instance, crashing
  // the /content/publish commit with 502/503. See #1932.
  const prevSlugRows = await SELECT.from(ContentFiles)
    .columns('slug')
    .where({ version: prevVersion });
  const carrySlugs = prevSlugRows.map(r => r.slug).filter(s => !freshSlugSet.has(s));

  // Fast path — force/full rebuild re-appended every slug, so nothing carries
  // forward and, crucially, we read ZERO content BLOBs.
  if (carrySlugs.length === 0) {
    return { carriedForward: 0, carriedSize: 0 };
  }

  // Chunk size stays well under HANA's parameter-batch ceiling (packet-cap
  // guard: cqn-where-in-hana-packet-cap.md; same class as #1103) AND bounds the
  // peak BLOB footprint. 50 matches the append/insert batch size used elsewhere.
  const CHUNK = 50;
  let carriedForward = 0;
  let carriedSize = 0;

  for (let i = 0; i < carrySlugs.length; i += CHUNK) {
    const chunk = carrySlugs.slice(i, i + CHUNK);

    let carryRows;
    if (isHana) {
      // On HANA, BLOBs come back as locator-bound streams when mixed with
      // metadata in CQL. Use raw SQL to materialize content as buffers up front
      // (same pattern as the serve handler). One chunk at a time keeps the
      // in-memory BLOB footprint bounded — this is the #1932 fix.
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = await db.run(
        `SELECT "SLUG", "CONTENT", "CONTENTHASH", "SIZEBYTES", "COMPRESSEDBYTES", "MIMETYPE", "SOURCECONTENT", "SOURCEHASH"
           FROM "${hanaTableName()}"
          WHERE "VERSION" = ? AND "SLUG" IN (${placeholders})`,
        [prevVersion, ...chunk]
      );
      carryRows = rows.map((r) => ({
        slug: r.SLUG,
        content: r.CONTENT,
        contentHash: r.CONTENTHASH,
        sizeBytes: r.SIZEBYTES,
        compressedBytes: r.COMPRESSEDBYTES,
        mimeType: r.MIMETYPE,
        sourceContent: r.SOURCECONTENT,
        sourceHash: r.SOURCEHASH,
      }));
    } else {
      carryRows = await SELECT.from(ContentFiles)
        .columns('slug', 'content', 'contentHash', 'sizeBytes', 'compressedBytes', 'mimeType', 'sourceContent', 'sourceHash')
        .where({ version: prevVersion, slug: { in: chunk } });
    }

    const carryEntries = [];
    for (const row of carryRows) {
      const buf = Buffer.isBuffer(row.content) ? row.content : await toBuffer(row.content);
      // PR #591: bring sourceContent forward too. Pre-PR-#591 rows have null
      // sourceContent/sourceHash; we preserve those nulls unchanged. New rows
      // carry forward intact so a 'no-op republish' keeps source hashes
      // available for the drift workflow without re-uploading the markdown.
      let srcBuf = null;
      if (row.sourceContent != null) {
        srcBuf = Buffer.isBuffer(row.sourceContent) ? row.sourceContent : await toBuffer(row.sourceContent);
      }
      carryEntries.push({
        slug: row.slug,
        version: newVersion,
        content: buf,
        contentHash: row.contentHash,
        sizeBytes: row.sizeBytes,
        compressedBytes: row.compressedBytes,
        mimeType: row.mimeType,
        sourceContent: srcBuf,
        sourceHash: row.sourceHash ?? null,
      });
      carriedSize += Number(row.sizeBytes) || 0;
    }

    await INSERT.into(ContentFiles).entries(carryEntries);
    carriedForward += carryEntries.length;
  }

  return { carriedForward, carriedSize };
}

// ---------------------------------------------------------------------------
// Option B dual-write (Workstream D, slug-targeted-delta-rebuild). When the
// CONTENT_DELTA_WRITE_ENABLED flag is on, mirror the freshly-published slugs
// into the mutable ContentCurrent table (UPSERT — one row per slug, no version)
// and append a WRITTEN row per (version, slug) to the append-only ContentHistory.
// This runs ALONGSIDE the legacy ContentFiles write during the migration window
// (dual-write), so readers can be cut over behind a separate read flag with a
// safe rollback to ContentFiles. Fail-SAFE: any fault here is logged and
// swallowed — it must never break the legacy commit (which remains the source
// of truth until the read cutover).
//
// BLOB handling mirrors carryForwardUnchanged: chunked, raw db.run on HANA to
// materialize LOBs as buffers (LOB-locator gotcha), CQL on SQLite.
async function dualWriteCurrentAndHistory(namespace, newVersion, freshSlugs, hanaTableName) {
  if (!freshSlugs || freshSlugs.length === 0) return { written: 0 };
  const ents = cds.entities(namespace);
  const { ContentFiles, ContentCurrent, ContentHistory } = ents;
  if (!ContentCurrent || !ContentHistory) {
    LOG.warn('[content/publish/commit] dual-write skipped — ContentCurrent/ContentHistory not in model');
    return { written: 0 };
  }

  const db = await cds.connect.to('db');
  const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
  const CHUNK = 50;
  let written = 0;

  for (let i = 0; i < freshSlugs.length; i += CHUNK) {
    const chunk = freshSlugs.slice(i, i + CHUNK);

    let rows;
    if (isHana) {
      const placeholders = chunk.map(() => '?').join(', ');
      const raw = await db.run(
        `SELECT "SLUG", "CONTENT", "CONTENTHASH", "SIZEBYTES", "COMPRESSEDBYTES", "MIMETYPE", "SOURCECONTENT", "SOURCEHASH", "SOURCECOMMIT"
           FROM "${hanaTableName()}"
          WHERE "VERSION" = ? AND "SLUG" IN (${placeholders})`,
        [newVersion, ...chunk]
      );
      rows = raw.map((r) => ({
        slug: r.SLUG, content: r.CONTENT, contentHash: r.CONTENTHASH,
        sizeBytes: r.SIZEBYTES, compressedBytes: r.COMPRESSEDBYTES,
        mimeType: r.MIMETYPE, sourceContent: r.SOURCECONTENT, sourceHash: r.SOURCEHASH,
        sourceCommit: r.SOURCECOMMIT,
      }));
    } else {
      rows = await SELECT.from(ContentFiles)
        .columns('slug', 'content', 'contentHash', 'sizeBytes', 'compressedBytes', 'mimeType', 'sourceContent', 'sourceHash', 'sourceCommit')
        .where({ version: newVersion, slug: { in: chunk } });
    }

    const currentEntries = [];
    const historyEntries = [];
    for (const row of rows) {
      const buf = Buffer.isBuffer(row.content) ? row.content : await toBuffer(row.content);
      let srcBuf = null;
      if (row.sourceContent != null) {
        srcBuf = Buffer.isBuffer(row.sourceContent) ? row.sourceContent : await toBuffer(row.sourceContent);
      }
      currentEntries.push({
        slug: row.slug, content: buf, contentHash: row.contentHash,
        sizeBytes: row.sizeBytes, compressedBytes: row.compressedBytes,
        mimeType: row.mimeType, sourceContent: srcBuf, sourceHash: row.sourceHash ?? null,
        sourceCommit: row.sourceCommit ?? null,
        sourceVersion: newVersion,
      });
      historyEntries.push({
        version: newVersion, slug: row.slug, action: 'WRITTEN', content: buf,
        contentHash: row.contentHash, sizeBytes: row.sizeBytes, compressedBytes: row.compressedBytes,
        mimeType: row.mimeType, sourceContent: srcBuf, sourceHash: row.sourceHash ?? null,
        sourceCommit: row.sourceCommit ?? null,
      });
    }

    // UPSERT ContentCurrent by replace (DELETE-then-INSERT keyed on slug) —
    // portable across SQLite + HANA and avoids relying on native UPSERT.
    const chunkSlugs = currentEntries.map((e) => e.slug);
    if (chunkSlugs.length) {
      await DELETE.from(ContentCurrent).where({ slug: { in: chunkSlugs } });
      await INSERT.into(ContentCurrent).entries(currentEntries);
      // History is append-only keyed on (version, slug); a re-commit of the same
      // version (idempotent retry) would duplicate-key, so clear this version's
      // rows for the chunk first.
      await DELETE.from(ContentHistory).where({ version: newVersion, slug: { in: chunkSlugs } });
      await INSERT.into(ContentHistory).entries(historyEntries);
      written += currentEntries.length;
    }
  }

  return { written };
}
// was published in this version. appendToSession already calls the bulk
// recompute when metadata is provided, but if a chunk arrived with body text
// only (no metadata payload), the recompute would be skipped. Re-running here
// is a safety net — the bulk function is idempotent (the MERGE's
// WHEN MATCHED predicate filters no-op rows).
//
// [#382 phase E] Slug → tutorialId resolution is ONE batched query, not N.
// With ~1400 slugs × ~50ms HANA latency, the per-slug loop alone would burn
// 70+ seconds of the 90s publish budget before recompute even started.
// HANA driver caveat: @cap-js/hana does not accept array binding for
// `IN (?, ?, ...)`; we use positional `?` placeholders expanded inline (one
// per slug). This was validated in Phase C.
// ---------------------------------------------------------------------------
async function recomputeProgressForChangedTutorials(namespace, newVersion) {
  // QA is a content-only schema: it has no users, steps or TaskRecords.
  if (namespace !== 'com.sap.developers.ims') return;
  const { ContentFiles } = cds.entities(namespace);
  const db = await cds.connect.to('db');

  const rows = await SELECT.from(ContentFiles)
    .columns('slug')
    .where({ version: newVersion });
  const slugs = [...new Set(rows.map(r => r.slug))];
  if (slugs.length === 0) return;

  const isHana = db.options?.kind === 'hana' || db.constructor?.name === 'HANAService';
  const { table, idCol, slugCol } = tutorialsTableInfo(namespace, isHana);

  // Resolve all slugs → tutorialIds. Chunk the IN-list to stay under
  // HANA's parameter batch (memory: cqn-where-in-hana-packet-cap.md;
  // same class as PR #1108). Positive IN chunks correctly — union of
  // per-chunk hits is the same as the single unbounded query. Prior
  // implementation sent one placeholder per slug (~7,315) which blew
  // the packet cap on every commit.
  const lowerSlugs = slugs.map(s => s.toLowerCase());
  const CHUNK = 500;
  const hits = [];
  for (let i = 0; i < lowerSlugs.length; i += CHUNK) {
    const chunk = lowerSlugs.slice(i, i + CHUNK);
    let batch;
    try {
      const placeholders = chunk.map(() => '?').join(',');
      batch = await db.run(
        `SELECT ${idCol}, LOWER(${slugCol}) AS LSLUG FROM ${table} WHERE LOWER(${slugCol}) IN (${placeholders})`,
        chunk
      );
    } catch (e) {
      // Fallback: some HANA driver versions reject positional placeholders for
      // IN (...). Interpolate a sanitized single-quoted list. Slugs are
      // case-folded already and the DB schema constrains them, but the
      // single-quote escape is belt-and-suspenders.
      LOG.warn(`recomputeProgressForChangedTutorials: positional bind failed (${e.message}); falling back to inline literal`);
      const lit = chunk.map(s => `'${String(s).replace(/'/g, "''")}'`).join(',');
      batch = await db.run(
        `SELECT ${idCol}, LOWER(${slugCol}) AS LSLUG FROM ${table} WHERE LOWER(${slugCol}) IN (${lit})`
      );
    }
    if (batch) hits.push(...batch);
  }
  const tutorialIds = hits
    .map(h => h.ID ?? h.id)
    .filter(id => typeof id === 'string' && id.length > 0);
  if (tutorialIds.length === 0) return;

  await recomputeTutorialProgressBulkSQL(db, namespace, tutorialIds);
}
