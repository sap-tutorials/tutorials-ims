// packages/core/staged-rules-vr-answers.js
//
// Issue #3420 & #3483 - Staging helpers for single-repo `rules.vr` secret answers
// pushed from a PR branch or SAGE before Production merge/publish.
//
// Keyed by canonical lowercase `slug` + `artifactKind` + `itemKey`.
// Kept isolated from live Production grading tables (`TutorialValidationRules`,
// `ValidateAnswerSpecs`, `CodeCheckSpecs`, `TutorialGradingContext`) until
// Production `/content/publish` sees the matching `# @ims-stage: <rev>` token
// on `main` and promotes + deletes them atomically.
//
// Shared by BOTH `srv/` and the isolated `srv-sage/` (via `@tutorials/core` /
// `core.bundle.mjs`).

import cds from '@sap/cds';

const NS = 'com.sap.developers.ims';
const DELETE_IN_CHUNK = 500;
const INSERT_CHUNK = 50;

export const STAGED_ARTIFACT_KINDS = Object.freeze({
  VALIDATION_RULE: 'VALIDATION_RULE',
  VALIDATE_ANSWER_SPEC: 'VALIDATE_ANSWER_SPEC',
  CODECHECK_SPEC: 'CODECHECK_SPEC',
  GRADING_CONTEXT: 'GRADING_CONTEXT',
  STAGE_META: 'STAGE_META',
});

const STAGE_META_KEY = 'meta';

function getStagedEntity() {
  try {
    return cds.entities(NS)?.StagedRulesVrAnswers ?? null;
  } catch {
    return null;
  }
}

function runQuery(runner, query) {
  if (runner && typeof runner.run === 'function') {
    return runner.run(query);
  }
  return query;
}

function parsePayload(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Load staged rows for one `(slug, artifactKind)` pair.
 * Fails open to `[]` if `StagedRulesVrAnswers` is absent in a restricted model.
 */
export async function loadStagedItems(runner, slug, artifactKind) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return [];
  const lcSlug = String(slug || '').trim().toLowerCase();
  if (!lcSlug) return [];
  const { SELECT } = cds.ql;
  const rows = await runQuery(
    runner,
    SELECT.from(StagedRulesVrAnswers)
      .columns('slug', 'itemKey', 'stepNumber', 'payloadJson')
      .where({ slug: lcSlug, artifactKind }),
  );
  const out = [];
  for (const r of rows || []) {
    const payload = parsePayload(r.payloadJson);
    if (payload != null) {
      out.push({
        slug: r.slug,
        itemKey: r.itemKey,
        stepNumber: r.stepNumber,
        payload,
      });
    }
  }
  return out;
}

/**
 * Load staged rows for multiple slugs (`Map<slug, Array<{ itemKey, stepNumber, payload }>>`).
 */
export async function loadStagedItemsForSlugs(runner, slugs, artifactKind) {
  const result = new Map();
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return result;
  const cleanSlugs = [
    ...new Set((slugs || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)),
  ];
  if (cleanSlugs.length === 0) return result;

  const { SELECT } = cds.ql;
  for (let i = 0; i < cleanSlugs.length; i += DELETE_IN_CHUNK) {
    const chunk = cleanSlugs.slice(i, i + DELETE_IN_CHUNK);
    const rows = await runQuery(
      runner,
      SELECT.from(StagedRulesVrAnswers)
        .columns('slug', 'itemKey', 'stepNumber', 'payloadJson')
        .where({ slug: { in: chunk }, artifactKind }),
    );
    for (const r of rows || []) {
      const payload = parsePayload(r.payloadJson);
      if (payload == null) continue;
      if (!result.has(r.slug)) result.set(r.slug, []);
      result.get(r.slug).push({
        slug: r.slug,
        itemKey: r.itemKey,
        stepNumber: r.stepNumber,
        payload,
      });
    }
  }
  return result;
}

/**
 * Load the stage revision metadata (`{ stageRev, stagedKinds }`) for one slug (#3483).
 * Returns null if no STAGE_META row exists.
 */
export async function loadStageMeta(runner, slug) {
  const rows = await loadStagedItems(runner, slug, STAGED_ARTIFACT_KINDS.STAGE_META);
  const metaRow = rows.find((r) => r.itemKey === STAGE_META_KEY) || rows[0];
  if (!metaRow?.payload) return null;
  return {
    stageRev: typeof metaRow.payload.stageRev === 'string' ? metaRow.payload.stageRev : null,
    stagedKinds:
      metaRow.payload.stagedKinds && typeof metaRow.payload.stagedKinds === 'object'
        ? metaRow.payload.stagedKinds
        : {},
  };
}

/**
 * Load stage revision metadata for multiple slugs (`Map<slug, { stageRev, stagedKinds }>`).
 */
export async function loadStageMetaForSlugs(runner, slugs) {
  const bySlug = await loadStagedItemsForSlugs(runner, slugs, STAGED_ARTIFACT_KINDS.STAGE_META);
  const out = new Map();
  for (const [slug, rows] of bySlug) {
    const metaRow = rows.find((r) => r.itemKey === STAGE_META_KEY) || rows[0];
    if (metaRow?.payload) {
      out.set(slug, {
        stageRev: typeof metaRow.payload.stageRev === 'string' ? metaRow.payload.stageRev : null,
        stagedKinds:
          metaRow.payload.stagedKinds && typeof metaRow.payload.stagedKinds === 'object'
            ? metaRow.payload.stagedKinds
            : {},
      });
    }
  }
  return out;
}

/**
 * Record/update stage revision metadata for a slug (#3483).
 * When `stageRev` matches the existing meta row (e.g. multiple sequential endpoint
 * calls in one PR sync run), `stagedKinds` is merged; when `stageRev` changes (or
 * `replaceKinds` is true), `stagedKinds` is replaced cleanly.
 */
export async function upsertStageMeta(
  runner,
  slug,
  { stageRev = null, stagedKinds = {}, replaceKinds = false } = {},
) {
  const cleanRev =
    typeof stageRev === 'string' && stageRev.trim() ? stageRev.trim().toLowerCase() : null;
  let mergedKinds = { ...stagedKinds };
  if (!replaceKinds) {
    const prev = await loadStageMeta(runner, slug);
    if (prev && (!cleanRev || !prev.stageRev || prev.stageRev === cleanRev)) {
      mergedKinds = { ...prev.stagedKinds, ...stagedKinds };
    }
  }
  await upsertStagedItem(
    runner,
    slug,
    STAGED_ARTIFACT_KINDS.STAGE_META,
    STAGE_META_KEY,
    null,
    {
      stageRev: cleanRev,
      stagedKinds: mergedKinds,
    },
  );
}

/**
 * Return sorted unique lowercase slugs currently holding any staged rows (#3483).
 * Fails open to `[]` if `StagedRulesVrAnswers` is absent in a restricted model.
 */
export async function listStagedSlugs(runner) {
  const { slugs } = await listStagedSlugRevs(runner);
  return slugs;
}

/**
 * Return `{ slugs, stageRevs }` for all slugs currently holding staged rows (#3483).
 * `stageRevs[slug]` is the staged revision token (`string | null`) so
 * `scripts/publish-content.ts` only promotes slugs whose merged `main` sidecar
 * carries the exact matching `# @ims-stage: <rev>` token (never open PRs).
 */
export async function listStagedSlugRevs(runner) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return { slugs: [], stageRevs: {} };
  const { SELECT } = cds.ql;
  const rows = await runQuery(
    runner,
    SELECT.from(StagedRulesVrAnswers).columns('slug', 'artifactKind', 'itemKey', 'payloadJson'),
  );
  const slugs = new Set();
  const stageRevs = {};
  for (const r of rows || []) {
    if (!r?.slug) continue;
    const lc = String(r.slug).trim().toLowerCase();
    slugs.add(lc);
    if (!(lc in stageRevs)) stageRevs[lc] = null;
    if (r.artifactKind === STAGED_ARTIFACT_KINDS.STAGE_META) {
      const p = parsePayload(r.payloadJson);
      if (typeof p?.stageRev === 'string' && p.stageRev.trim()) {
        stageRevs[lc] = p.stageRev.trim().toLowerCase();
      }
    } else if (!stageRevs[lc]) {
      const p = parsePayload(r.payloadJson);
      if (typeof p?.stageRev === 'string' && p.stageRev.trim()) {
        stageRevs[lc] = p.stageRev.trim().toLowerCase();
      }
    }
  }
  return { slugs: [...slugs].sort(), stageRevs };
}

/**
 * Replace all staged rows for `(slug, artifactKind)` inside the caller's runner/tx.
 */
export async function replaceStagedItems(runner, slug, artifactKind, items) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) {
    const err = new Error('entity_not_in_model');
    err.status = 500;
    throw err;
  }
  const lcSlug = String(slug || '').trim().toLowerCase();
  const { DELETE, INSERT } = cds.ql;
  await runQuery(
    runner,
    DELETE.from(StagedRulesVrAnswers).where({ slug: lcSlug, artifactKind }),
  );
  const entries = (items || []).map((it) => ({
    slug: lcSlug,
    artifactKind,
    itemKey: String(it.itemKey).slice(0, 120),
    stepNumber: typeof it.stepNumber === 'number' ? it.stepNumber : null,
    payloadJson: JSON.stringify(it.payload),
  }));
  for (let i = 0; i < entries.length; i += INSERT_CHUNK) {
    const batch = entries.slice(i, i + INSERT_CHUNK);
    if (batch.length > 0) {
      await runQuery(runner, INSERT.into(StagedRulesVrAnswers).entries(batch));
    }
  }
}

/**
 * Upsert a single staged row `(slug, artifactKind, itemKey)` (carry-forward semantics for CodeCheck).
 */
export async function upsertStagedItem(runner, slug, artifactKind, itemKey, stepNumber, payload) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) {
    const err = new Error('entity_not_in_model');
    err.status = 500;
    throw err;
  }
  const lcSlug = String(slug || '').trim().toLowerCase();
  const cleanKey = String(itemKey).slice(0, 120);
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const existing = await runQuery(
    runner,
    SELECT.one
      .from(StagedRulesVrAnswers)
      .columns('itemKey')
      .where({ slug: lcSlug, artifactKind, itemKey: cleanKey }),
  );
  const payloadJson = JSON.stringify(payload);
  if (existing) {
    await runQuery(
      runner,
      UPDATE(StagedRulesVrAnswers)
        .set({ stepNumber, payloadJson })
        .where({ slug: lcSlug, artifactKind, itemKey: cleanKey }),
    );
  } else {
    await runQuery(
      runner,
      INSERT.into(StagedRulesVrAnswers).entries({
        slug: lcSlug,
        artifactKind,
        itemKey: cleanKey,
        stepNumber,
        payloadJson,
      }),
    );
  }
}

/**
 * Delete staged rows for consumed slug(s) and `artifactKind` (optionally scoped to `itemKey`).
 */
export async function deleteStagedItems(runner, slugs, artifactKind, itemKey = null) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return;
  const list = Array.isArray(slugs) ? slugs : [slugs];
  const cleanSlugs = [
    ...new Set(list.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)),
  ];
  if (cleanSlugs.length === 0) return;

  const { DELETE } = cds.ql;
  for (let i = 0; i < cleanSlugs.length; i += DELETE_IN_CHUNK) {
    const chunk = cleanSlugs.slice(i, i + DELETE_IN_CHUNK);
    const whereClause =
      itemKey != null
        ? { slug: { in: chunk }, artifactKind, itemKey: String(itemKey).slice(0, 120) }
        : { slug: { in: chunk }, artifactKind };
    await runQuery(runner, DELETE.from(StagedRulesVrAnswers).where(whereClause));
  }
}

/**
 * Remove `STAGE_META` rows for any slug that no longer has any non-meta staged rows (#3483).
 */
export async function cleanupStageMetaIfEmpty(runner, slugs) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return;
  const list = Array.isArray(slugs) ? slugs : [slugs];
  const cleanSlugs = [
    ...new Set(list.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)),
  ];
  if (cleanSlugs.length === 0) return;

  const { SELECT, DELETE } = cds.ql;
  for (let i = 0; i < cleanSlugs.length; i += DELETE_IN_CHUNK) {
    const chunk = cleanSlugs.slice(i, i + DELETE_IN_CHUNK);
    const remaining = await runQuery(
      runner,
      SELECT.from(StagedRulesVrAnswers)
        .columns('slug', 'artifactKind')
        .where({ slug: { in: chunk } }),
    );
    const slugsWithArtifacts = new Set();
    for (const r of remaining || []) {
      if (r.artifactKind && r.artifactKind !== STAGED_ARTIFACT_KINDS.STAGE_META) {
        slugsWithArtifacts.add(r.slug);
      }
    }
    const emptyMetaSlugs = chunk.filter((s) => !slugsWithArtifacts.has(s));
    if (emptyMetaSlugs.length > 0) {
      await runQuery(
        runner,
        DELETE.from(StagedRulesVrAnswers).where({
          slug: { in: emptyMetaSlugs },
          artifactKind: STAGED_ARTIFACT_KINDS.STAGE_META,
        }),
      );
    }
  }
}

/**
 * Delete all staged rows across every `artifactKind` for one or more slugs (#3483).
 * Used when an unmerged PR is closed so abandoned drafts never linger.
 */
export async function deleteAllStagedForSlugs(runner, slugs) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return;
  const list = Array.isArray(slugs) ? slugs : [slugs];
  const cleanSlugs = [
    ...new Set(list.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)),
  ];
  if (cleanSlugs.length === 0) return;

  const { DELETE } = cds.ql;
  for (let i = 0; i < cleanSlugs.length; i += DELETE_IN_CHUNK) {
    const chunk = cleanSlugs.slice(i, i + DELETE_IN_CHUNK);
    await runQuery(runner, DELETE.from(StagedRulesVrAnswers).where({ slug: { in: chunk } }));
  }
}
