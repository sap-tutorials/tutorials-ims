// packages/core/staged-rules-vr-answers.js
//
// Issue #3420 & #3483 — Staging helpers for single-repo `rules.vr` secret answers
// pushed from a PR branch or SAGE before Production merge/publish.
//
// Keyed by canonical lowercase `slug` + `artifactKind` + `itemKey`.
// Kept isolated from live Production grading tables (`TutorialValidationRules`,
// `ValidateAnswerSpecs`, `CodeCheckSpecs`, `TutorialGradingContext`) until
// Production `/content/publish` promotes and deletes them atomically.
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
});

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
 * Return sorted unique lowercase slugs currently holding any staged rows (#3483).
 * Fails open to `[]` if `StagedRulesVrAnswers` is absent in a restricted model.
 */
export async function listStagedSlugs(runner) {
  const StagedRulesVrAnswers = getStagedEntity();
  if (!StagedRulesVrAnswers) return [];
  const { SELECT } = cds.ql;
  const rows = await runQuery(runner, SELECT.from(StagedRulesVrAnswers).columns('slug'));
  const slugs = new Set();
  for (const r of rows || []) {
    if (r?.slug) slugs.add(String(r.slug).trim().toLowerCase());
  }
  return [...slugs].sort();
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
