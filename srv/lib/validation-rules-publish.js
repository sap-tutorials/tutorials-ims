// srv/lib/validation-rules-publish.js
// Handler for POST /content/publish-validation-rules.
//
// Bearer auth is delegated to `contentAuthMiddleware` from
// srv/lib/content-store.js — same shape as /content/publish-contributors:
// 503 when CONTENT_API_KEY is unset, 401 on missing Bearer header, 403 on
// wrong key, with timing-safe comparison.
//
// Accepts `{ slug, rules: AllRuleRow[] }` and REPLACE-per-slug:
// DELETEs all TutorialValidationRules rows for that tutorial then INSERTs
// the new set atomically inside cds.tx(). Publishing slug A never touches
// slug B's rows.

import cds from '@sap/cds'
import { hashValidationRules } from './sidecar-hash.js'
import {
  verifyAndResolveSentinelAnswers,
  canPromoteStagedSet,
} from './rules-vr-serializer.js'
import {
  STAGED_ARTIFACT_KINDS,
  assertStagingSlugRepoAllowed,
  loadStagedItems,
  loadStagedItemsForSlugs,
  loadStageMeta,
  loadStageMetaForSlugs,
  upsertStageMeta,
  listStagedSlugRevs,
  replaceStagedItems,
  deleteStagedItems,
  cleanupStageMetaIfEmpty,
  deleteAllStagedForSlugs,
} from './staged-rules-vr-answers.js'

const NS = 'com.sap.developers.ims'
const STORED_IN_IMS_SENTINEL = '@stored-in-ims'

// Chunk sizes match content-publish-session.js conventions.
const DELETE_IN_CHUNK = 500
const INSERT_CHUNK = 50

function isStoredSentinel(val) {
  return typeof val === 'string' && val.trim() === STORED_IN_IMS_SENTINEL
}

/** Map validation-rule sidecar rows → DB entries for one tutorial. */
function ruleEntries(tutorialId, rules, existingAnswerByKey = null) {
  return (rules || []).map((r) => {
    const qid = String(r.questionId).slice(0, 100)
    const key = `${r.stepNumber}:${qid}`
    let correctAnswer = r.correctAnswer ?? null
    if (isStoredSentinel(correctAnswer)) {
      correctAnswer = existingAnswerByKey?.get(key) ?? null
    }
    return {
      tutorial_ID: tutorialId,
      stepNumber: r.stepNumber,
      questionId: qid,
      questionText: (r.questionText || '').slice(0, 2000),
      ruleType: (r.ruleType || '').slice(0, 50),
      questionType: (r.questionType || '').slice(0, 20),
      choiceMode: r.choiceMode || null,
      options: r.options || null,
      correctAnswer,
      aiGrading: Boolean(r.aiGrading),
    }
  })
}

/**
 * Core, unit-testable: REPLACE all validation-rule rows for one slug.
 * [#1729] When a rule's `correctAnswer` is `@stored-in-ims` (sanitized public
 * rules.vr), preserves the existing stored `correctAnswer` for that
 * `(stepNumber, questionId)`.
 * @param {object} db   – connected CDS db service (cds.connect.to('db'))
 * @param {string} slug – tutorial slug (case-insensitive)
 * @param {Array}  rules – array of rule objects from the sidecar JSON
 */
export async function replaceValidationRulesForSlug(db, slug, rules, opts = {}) {
  const { stageIfMissing = false, stageOnly = false, dryRun = false, stageRev = null, sourceRepo = null } = opts
  const { Tutorials, TutorialValidationRules } = cds.entities(NS)
  const lcSlug = String(slug || '').toLowerCase()
  const incomingList = Array.isArray(rules) ? rules : []
  const nonAiIncoming = incomingList.filter((r) => !r?.aiGrading)
  const tut = await db.run(SELECT.one.from(Tutorials).columns('ID').where({ slug: lcSlug }))
  if (!tut && !stageIfMissing && !stageOnly) {
    return { ok: false, reason: 'tutorial_not_found', slug: lcSlug }
  }

  const [existingRows, stagedRows, stageMeta] = await Promise.all([
    tut
      ? db.run(
          SELECT.from(TutorialValidationRules)
            .columns(
              'stepNumber',
              'questionId',
              'ruleType',
              'questionText',
              'options',
              'correctAnswer',
              'aiGrading',
            )
            .where({ tutorial_ID: tut.ID })
        )
      : Promise.resolve([]),
    loadStagedItems(db, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE),
    loadStageMeta(db, lcSlug),
  ])

  const liveNonAi = existingRows.filter((r) => !r.aiGrading)
  const stagedNonAi = stagedRows
    .map((s) => s.payload)
    .filter((p) => p && !p.aiGrading)
  const hasStagedSet =
    stagedRows.length > 0 ||
    Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.VALIDATION_RULE])
  const storedStageRev =
    stageMeta?.stageRev ||
    stagedRows.find((s) => typeof s.payload?.stageRev === 'string')?.payload?.stageRev ||
    null

  // [#3420 / #3483] Stage-only (or unpublished slug with stageIfMissing):
  // write exclusively to StagedRulesVrAnswers - never mutate live Production rows.
  if (stageOnly || !tut) {
    // Staged snapshot REPLACES live rows as the primary baseline (preventing false
    // orderChanged/movedFrom when a PR deletes a question), with live rows as fallback.
    const primaryRows = hasStagedSet ? stagedNonAi : liveNonAi
    const fallbackRows = hasStagedSet ? liveNonAi : []
    const check = verifyAndResolveSentinelAnswers(nonAiIncoming, primaryRows, fallbackRows)
    if (!check.ok) {
      return {
        ok: false,
        status: 409,
        reason: 'answer_fingerprint_mismatch',
        slug: lcSlug,
        orderChanged: check.orderChanged,
        orderChangeSummary: check.orderChangeSummary,
        mismatches: check.mismatches,
        detail: check.mismatches.map((m) => m.detail).join(' '),
      }
    }
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        staged: true,
        slug: lcSlug,
        count: incomingList.length,
        orderChanged: check.orderChanged,
        orderChangeSummary: check.orderChangeSummary,
      }
    }
    const cleanStageRev =
      typeof stageRev === 'string' && stageRev.trim() ? stageRev.trim().toLowerCase() : null
    const stagedEntries = ruleEntries(null, incomingList, check.resolvedAnswerByKey).map((e) => {
      const { tutorial_ID: _unused, ...payload } = e
      return {
        itemKey: `${e.stepNumber}:${e.questionId}`,
        stepNumber: e.stepNumber,
        payload: cleanStageRev ? { ...payload, stageRev: cleanStageRev } : payload,
      }
    })
    await cds.tx(async (tx) => {
      await replaceStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE, stagedEntries)
      if (cleanStageRev || stageOnly || sourceRepo) {
        await upsertStageMeta(tx, lcSlug, {
          stageRev: cleanStageRev,
          sourceRepo,
          stagedKinds: { [STAGED_ARTIFACT_KINDS.VALIDATION_RULE]: true },
        })
      }
    })
    return {
      ok: true,
      staged: true,
      slug: lcSlug,
      count: stagedEntries.length,
      ...(check.orderChanged
        ? { orderChanged: true, orderChangeSummary: check.orderChangeSummary }
        : {}),
    }
  }

  // [#3483] Production publish: promote StagedRulesVrAnswers ONLY when the merged
  // `main` sidecar carries the matching stageRev token (or on first publish of a
  // legacy #3420 brand-new slug with no live rows). Unrelated Production publishes
  // while a PR is open ignore AND preserve StagedRulesVrAnswers!
  const shouldPromoteStaged =
    hasStagedSet &&
    canPromoteStagedSet({
      incomingStageRev: stageRev,
      stagedRev: storedStageRev,
      hasLiveRows: existingRows.length > 0,
    })

  const primaryRows = shouldPromoteStaged ? stagedNonAi : liveNonAi
  const fallbackRows = shouldPromoteStaged ? liveNonAi : []
  const check = verifyAndResolveSentinelAnswers(nonAiIncoming, primaryRows, fallbackRows)
  if (!check.ok) {
    return {
      ok: false,
      status: 409,
      reason: 'answer_fingerprint_mismatch',
      slug: lcSlug,
      orderChanged: check.orderChanged,
      orderChangeSummary: check.orderChangeSummary,
      mismatches: check.mismatches,
      detail: check.mismatches.map((m) => m.detail).join(' '),
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      staged: false,
      slug: lcSlug,
      count: incomingList.length,
      orderChanged: check.orderChanged,
      orderChangeSummary: check.orderChangeSummary,
    }
  }

  const entries = ruleEntries(tut.ID, incomingList, check.resolvedAnswerByKey)

  await cds.tx(async (tx) => {
    await tx.run(DELETE.from(TutorialValidationRules).where({ tutorial_ID: tut.ID }))
    if (entries.length) await tx.run(INSERT.into(TutorialValidationRules).entries(entries))
    if (shouldPromoteStaged) {
      await deleteStagedItems(tx, lcSlug, STAGED_ARTIFACT_KINDS.VALIDATION_RULE)
      await cleanupStageMetaIfEmpty(tx, lcSlug)
    }
  })
  return stageIfMissing || stageOnly
    ? {
        ok: true,
        staged: false,
        slug: lcSlug,
        count: entries.length,
        ...(check.orderChanged
          ? { orderChanged: true, orderChangeSummary: check.orderChangeSummary }
          : {}),
      }
    : { ok: true, slug: lcSlug, count: entries.length }
}

/**
 * Bulk REPLACE for many slugs in one call (#2463). Same shape/contract as
 * replaceContributorsBulk: chunked slug→ID resolve, single cds.tx wrapping
 * chunked DELETE-IN + chunked INSERT, notFound slugs reported and skipped.
 *
 * @param {object} db
 * @param {Array<{slug:string, rules:Array}>} items
 * @returns {Promise<{ok:true, replaced:number, notFound:string[]}>}
 */
export async function replaceValidationRulesBulk(db, items) {
  const { Tutorials, TutorialValidationRules } = cds.entities(NS)
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) return { ok: true, replaced: 0, notFound: [] }

  const bySlug = new Map()
  const stageRevBySlug = new Map()
  for (const it of list) {
    if (!it || !it.slug) continue
    const lc = String(it.slug).toLowerCase()
    bySlug.set(lc, it.rules || [])
    if (typeof it.stageRev === 'string' && it.stageRev.trim()) {
      stageRevBySlug.set(lc, it.stageRev.trim().toLowerCase())
    }
  }
  const slugs = [...bySlug.keys()]

  const idBySlug = new Map()
  for (let i = 0; i < slugs.length; i += DELETE_IN_CHUNK) {
    const chunk = slugs.slice(i, i + DELETE_IN_CHUNK)
    const rows = await db.run(SELECT.from(Tutorials).columns('ID', 'slug').where({ slug: { in: chunk } }))
    for (const r of rows) idBySlug.set(r.slug, r.ID)
  }

  const notFound = slugs.filter((s) => !idBySlug.has(s))
  const foundIds = [...idBySlug.values()]
  if (foundIds.length === 0) return { ok: true, replaced: 0, notFound }

  // [#1729 / #3420 / #3422 / #3483] Load live + staged rows.
  // Staged rows are ONLY promoted when the merged `main` sidecar carries the matching
  // stageRev token (or on first publish of a legacy #3420 brand-new slug). Unrelated
  // Production publishes while a PR is open keep live rows AND preserve StagedRulesVrAnswers.
  const liveRowsByTutId = new Map()
  const allLiveCountByTutId = new Map()
  const needsExistingIds = []
  const needsStagedSlugs = []
  for (const [slug, id] of idBySlug) {
    if ((bySlug.get(slug) || []).some((r) => isStoredSentinel(r?.correctAnswer)) || stageRevBySlug.has(slug)) {
      needsExistingIds.push(id)
      needsStagedSlugs.push(slug)
    }
  }
  for (let i = 0; i < needsExistingIds.length; i += DELETE_IN_CHUNK) {
    const chunk = needsExistingIds.slice(i, i + DELETE_IN_CHUNK)
    const existingRows = await db.run(
      SELECT.from(TutorialValidationRules)
        .columns(
          'tutorial_ID',
          'stepNumber',
          'questionId',
          'ruleType',
          'questionText',
          'options',
          'correctAnswer',
          'aiGrading',
        )
        .where({ tutorial_ID: { in: chunk } })
    )
    for (const row of existingRows) {
      allLiveCountByTutId.set(row.tutorial_ID, (allLiveCountByTutId.get(row.tutorial_ID) || 0) + 1)
      if (row.aiGrading) continue
      if (!liveRowsByTutId.has(row.tutorial_ID)) liveRowsByTutId.set(row.tutorial_ID, [])
      liveRowsByTutId.get(row.tutorial_ID).push(row)
    }
  }
  const [stagedBySlug, stageMetaBySlug] =
    needsStagedSlugs.length > 0
      ? await Promise.all([
          loadStagedItemsForSlugs(db, needsStagedSlugs, STAGED_ARTIFACT_KINDS.VALIDATION_RULE),
          loadStageMetaForSlugs(db, needsStagedSlugs),
        ])
      : [new Map(), new Map()]

  const allEntries = []
  const validIds = []
  const promotedSlugs = []
  const mismatched = []
  for (const [slug, id] of idBySlug) {
    const slugRules = bySlug.get(slug) || []
    const stagedList = stagedBySlug.get(slug) || []
    const stageMeta = stageMetaBySlug.get(slug) || null
    const hasStagedSet =
      stagedList.length > 0 ||
      Boolean(stageMeta?.stagedKinds?.[STAGED_ARTIFACT_KINDS.VALIDATION_RULE])
    const storedStageRev =
      stageMeta?.stageRev ||
      stagedList.find((s) => typeof s.payload?.stageRev === 'string')?.payload?.stageRev ||
      null
    const hasLiveRows = (allLiveCountByTutId.get(id) || 0) > 0
    const shouldPromote =
      hasStagedSet &&
      canPromoteStagedSet({
        incomingStageRev: stageRevBySlug.get(slug) || null,
        stagedRev: storedStageRev,
        hasLiveRows,
      })

    let resolvedMap = null
    if (slugRules.some((r) => isStoredSentinel(r?.correctAnswer))) {
      const liveRows = liveRowsByTutId.get(id) || []
      const stagedNonAi = stagedList
        .map((s) => s.payload)
        .filter((p) => p && !p.aiGrading)
      const primaryRows = shouldPromote ? stagedNonAi : liveRows
      const fallbackRows = shouldPromote ? liveRows : []
      const check = verifyAndResolveSentinelAnswers(
        slugRules.filter((r) => !r?.aiGrading),
        primaryRows,
        fallbackRows,
      )
      if (!check.ok) {
        mismatched.push({ slug, mismatches: check.mismatches })
        continue
      }
      resolvedMap = check.resolvedAnswerByKey
    }
    validIds.push(id)
    if (shouldPromote) promotedSlugs.push(slug)
    for (const e of ruleEntries(id, slugRules, resolvedMap)) allEntries.push(e)
  }

  if (validIds.length > 0) {
    await cds.tx(async (tx) => {
      for (let i = 0; i < validIds.length; i += DELETE_IN_CHUNK) {
        const chunk = validIds.slice(i, i + DELETE_IN_CHUNK)
        await tx.run(DELETE.from(TutorialValidationRules).where({ tutorial_ID: { in: chunk } }))
      }
      for (let i = 0; i < allEntries.length; i += INSERT_CHUNK) {
        const batch = allEntries.slice(i, i + INSERT_CHUNK)
        if (batch.length) await tx.run(INSERT.into(TutorialValidationRules).entries(batch))
      }
      if (promotedSlugs.length > 0) {
        await deleteStagedItems(tx, promotedSlugs, STAGED_ARTIFACT_KINDS.VALIDATION_RULE)
        await cleanupStageMetaIfEmpty(tx, promotedSlugs)
      }
    })
  }

  return mismatched.length > 0
    ? { ok: true, replaced: validIds.length, notFound, mismatched }
    : { ok: true, replaced: validIds.length, notFound }
}

/**
 * Compute the canonical {slug: hash} map over ALL stored validation-rule rows
 * (#2464). Grouped by slug and hashed with the shared helper so it matches the
 * client's hash of the sidecar JSON.
 */
export async function validationRuleHashesBySlug(db) {
  const { TutorialValidationRules } = cds.entities(NS)
  const rows = await db.run(
    SELECT.from(TutorialValidationRules).columns(
      'tutorial.slug as slug', 'stepNumber', 'questionId', 'questionText',
      'ruleType', 'questionType', 'choiceMode', 'options', 'correctAnswer', 'aiGrading'
    )
  )
  const bySlug = new Map()
  for (const r of rows) {
    if (!r.slug) continue
    if (!bySlug.has(r.slug)) bySlug.set(r.slug, [])
    bySlug.get(r.slug).push(r)
  }
  const out = {}
  for (const [slug, list] of bySlug) out[slug] = hashValidationRules(list)
  return out
}

/**
 * Express handler mirroring the publish-contributors route shape.
 * Mounted in server.js with contentAuthMiddleware + express.json().
 */
export async function publishValidationRules(req, res) {
  try {
    const { slug, rules } = req.body || {}
    if (!slug || !Array.isArray(rules)) {
      return res.status(400).json({ error: 'bad_request', detail: 'expected { slug, rules[] }' })
    }
    if (req.contentAuth?.role === 'staging' && !Boolean(req.body?.stageOnly)) {
      return res.status(403).json({ error: 'staging_key_requires_stage_only' })
    }

    // entity_not_in_model guard (QA namespace safety — mirrors contributors-publish.js).
    let entities
    try { entities = cds.entities(NS) } catch { entities = null }
    if (!entities || !entities.TutorialValidationRules) {
      return res.status(409).json({ error: 'entity_not_in_model' })
    }

    const db = await cds.connect.to('db')
    const repoCheck = await assertStagingSlugRepoAllowed(db, slug, req.contentAuth, NS)
    if (!repoCheck.ok) {
      return res.status(repoCheck.status || 403).json({ error: repoCheck.error, slug: repoCheck.slug })
    }
    const result = await replaceValidationRulesForSlug(db, slug, rules, {
      stageIfMissing: Boolean(req.body?.stageIfMissing),
      stageOnly: Boolean(req.body?.stageOnly),
      dryRun: Boolean(req.body?.dryRun),
      stageRev: typeof req.body?.stageRev === 'string' ? req.body.stageRev : null,
      sourceRepo: repoCheck.sourceRepo,
    })
    if (!result.ok) return res.status(result.status || 404).json(result)
    return res.json(result)
  } catch (e) {
    return res.status(500).json({ error: 'internal', detail: e?.message })
  }
}

/**
 * Bulk handler for POST /content/publish-validation-rules-bulk (#2463).
 * Accepts `{ items: [{ slug, rules[] }] }`.
 */
export async function publishValidationRulesBulk(req, res) {
  try {
    const { items } = req.body || {}
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: 'bad_request', detail: 'expected { items: [{ slug, rules[] }] }' })
    }

    let entities
    try { entities = cds.entities(NS) } catch { entities = null }
    if (!entities || !entities.TutorialValidationRules) {
      return res.status(409).json({ error: 'entity_not_in_model' })
    }

    const db = await cds.connect.to('db')
    const result = await replaceValidationRulesBulk(db, items)
    return res.json(result)
  } catch (e) {
    return res.status(500).json({ error: 'internal', detail: e?.message })
  }
}

/**
 * Hash-feed handler for GET /content/validation-rule-hashes (#2464).
 * Public-read; fails SOFT to `{}` on QA-absent entity or any fault.
 */
export async function validationRuleHashesHandler(_req, res) {
  try {
    let entities
    try { entities = cds.entities(NS) } catch { entities = null }
    if (!entities || !entities.TutorialValidationRules) {
      res.set('Cache-Control', 'no-cache')
      return res.json({})
    }
    const db = await cds.connect.to('db')
    const map = await validationRuleHashesBySlug(db)
    res.set('Cache-Control', 'no-cache')
    return res.json(map)
  } catch {
    res.set('Cache-Control', 'no-cache')
    return res.json({})
  }
}

/**
 * [#3483] List slugs with pending `StagedRulesVrAnswers` rows.
 * Bearer-protected (`CONTENT_API_KEY`) and used by `scripts/publish-content.ts`
 * so answer-only PRs (whose HTML/source hashes match Production) still promote
 * staged answers instead of short-circuiting under #672.
 */
export async function stagedRulesVrSlugsHandler(_req, res) {
  try {
    const db = await cds.connect.to('db')
    const { slugs, stageRevs } = await listStagedSlugRevs(db)
    res.set('Cache-Control', 'no-cache')
    return res.json({ slugs, stageRevs })
  } catch (e) {
    return res.status(500).json({ error: 'internal', detail: e?.message })
  }
}

/**
 * [#3483] Discard all pending `StagedRulesVrAnswers` rows for a slug.
 * Called by `tutorial-pr.yml` when a PR is closed without merging so abandoned
 * draft answers do not linger in staging.
 */
export async function discardStagedRulesVrHandler(req, res) {
  try {
    const rawSlug = req.params?.slug
    if (typeof rawSlug !== 'string' || !rawSlug.trim()) {
      return res.status(400).json({ error: 'bad_request', detail: 'expected :slug param' })
    }
    const lcSlug = rawSlug.trim().toLowerCase()
    const db = await cds.connect.to('db')
    const repoCheck = await assertStagingSlugRepoAllowed(db, lcSlug, req.contentAuth, NS)
    if (!repoCheck.ok) {
      return res.status(repoCheck.status || 403).json({ error: repoCheck.error, slug: lcSlug })
    }
    await deleteAllStagedForSlugs(db, lcSlug)
    return res.json({ ok: true, slug: lcSlug })
  } catch (e) {
    return res.status(500).json({ error: 'internal', detail: e?.message })
  }
}
