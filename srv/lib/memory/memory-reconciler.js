// srv/lib/memory/memory-reconciler.js
//
// Atomic conflict reconciliation & persistence for Joule Memory (#3476).
//
// Responsibilities:
//   - Run enterprise guardrails before any DB write (zero-leak logging)
//   - Canonicalize legacy SAP product names via NamingTermMappings (HIGH
//     confidence, cached in-process, fail-open) when computing normalizedHash
//   - Deduplicate on exact normalizedHash OR token Jaccard >= 0.85 -> SKIP
//   - Enforce ChatSettings.maxMemoriesPerUser cap
//   - Preserve single-step `previousContent` / `previousCategory` & `revision`
//     for zero-LLM 1-click Undo
//   - Link matching SAP Knowledge Graph Concepts deterministically

import cds from '@sap/cds';
import * as metrics from '../metrics.js';
import {
  MEMORY_CATEGORIES,
  MEMORY_SOURCES,
  DUPLICATE_JACCARD_THRESHOLD,
  validateMemoryContent,
  computeMemoryHash,
  tokenJaccardSimilarity,
} from './memory-guardrails.js';
import { linkMemoryToConcept } from './memory-kg-linker.js';

const LOG = cds.log('joule-memory');
const VALID_SOURCE_SET = new Set(MEMORY_SOURCES);
const NAMING_CACHE_TTL_MS = 5 * 60 * 1000;
const NAMING_EMPTY_TTL_MS = 5 * 1000;
export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

const _namingCache = (globalThis[Symbol.for('ims.memoryNamingCanonicalizer.state')] ??= {
  rules: null,
  expiresAt: 0,
});

export function _resetMemoryReconcilerCacheForTest() {
  _namingCache.rules = null;
  _namingCache.expiresAt = 0;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Load HIGH-confidence NamingTermMappings for canonical hash normalization so
 * legacy names (e.g. "SAP CPI") deduplicate against canonical names ("SAP Integration Suite").
 * Fail-open: returns [] if NamingTermMappings is empty or unavailable.
 */
async function loadNamingCanonicalRules() {
  const now = Date.now();
  if (_namingCache.rules && now < _namingCache.expiresAt) return _namingCache.rules;
  try {
    const { NamingTermMappings } = cds.entities('com.sap.developers.ims') || {};
    if (!NamingTermMappings) return [];
    const rows = await SELECT.from(NamingTermMappings)
      .columns('termLower', 'replacementText')
      .where({ confidence: 'HIGH' });
    const rules = (rows || [])
      .filter((r) => r.termLower && r.replacementText && r.termLower.length >= 3)
      .map((r) => ({
        termLower: String(r.termLower).trim().toLowerCase(),
        replacement: String(r.replacementText).trim().toLowerCase(),
      }))
      .filter((r) => r.termLower !== r.replacement)
      .sort((a, b) => b.termLower.length - a.termLower.length);
    _namingCache.rules = rules;
    _namingCache.expiresAt = now + (rules.length > 0 ? NAMING_CACHE_TTL_MS : NAMING_EMPTY_TTL_MS);
    return rules;
  } catch (err) {
    LOG.debug('NamingTermMappings load skipped in memory-reconciler:', err?.message);
    return [];
  }
}

export async function canonicalizeForHash(text) {
  let out = String(text || '').toLowerCase();
  const rules = await loadNamingCanonicalRules();
  for (const r of rules) {
    if (!out.includes(r.termLower)) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(r.termLower)}($|[^a-z0-9])`, 'gi');
    out = out.replace(re, `$1${r.replacement}$2`);
  }
  return out;
}

function normalizeSource(source) {
  return typeof source === 'string' && VALID_SOURCE_SET.has(source) ? source : 'manual';
}

function logBlockedAttempt({ reasonCode, ruleId, category, source }) {
  // ZERO-LEAK: never log raw content
  metrics.counter('joule.memory.blocked', { reasonCode });
  LOG.warn('memory write blocked by guardrails', { reasonCode, ruleId, category, source });
}

/**
 * Hydrate a single DeveloperMemories row with optional conceptSlug / conceptName.
 */
async function hydrateMemoryRow(row) {
  if (!row) return null;
  let conceptSlug = null;
  let conceptName = null;
  if (row.concept_ID) {
    try {
      const { Concepts } = cds.entities('com.sap.developers.ims') || {};
      if (Concepts) {
        const c = await SELECT.one.from(Concepts).columns('slug', 'name').where({ ID: row.concept_ID });
        if (c) {
          conceptSlug = c.slug ?? null;
          conceptName = c.name ?? null;
        }
      }
    } catch { /* fail-open */ }
  }
  return {
    ID: row.ID,
    category: row.category,
    content: row.content,
    source: row.source,
    status: row.status,
    revision: row.revision ?? 1,
    lastConfirmedAt: row.lastConfirmedAt ?? null,
    createdAt: row.createdAt ?? null,
    modifiedAt: row.modifiedAt ?? null,
    conceptSlug,
    conceptName,
  };
}

/**
 * Reconcile and persist a new developer memory (`ADD` or `SKIP` duplicate).
 */
export async function reconcileCreateMemory({ userId, category, content, source = 'manual', maxMemories = 100 }) {
  const safeSource = normalizeSource(source);
  const check = validateMemoryContent(content, category);
  if (!check.ok) {
    logBlockedAttempt({ reasonCode: check.reasonCode, ruleId: check.ruleId, category, source: safeSource });
    return { ok: false, status: 'blocked', ...check };
  }

  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  const canonical = await canonicalizeForHash(check.sanitized);
  const normalizedHash = computeMemoryHash(canonical);
  const now = new Date().toISOString();

  // Check active rows in the same category for exact or near-duplicate SKIP
  const sameCategoryRows = await SELECT.from(DeveloperMemories)
    .where({ user_ID: userId, category: check.category, status: 'ACTIVE' });

  for (const existing of sameCategoryRows) {
    if (existing.normalizedHash === normalizedHash) {
      await UPDATE(DeveloperMemories).where({ ID: existing.ID }).set({ lastConfirmedAt: now });
      return {
        ok: true,
        status: 'skipped',
        action: 'skipped',
        reason: 'duplicate',
        undoable: false,
        memory: await hydrateMemoryRow({ ...existing, lastConfirmedAt: now }),
      };
    }
    const existingCanonical = await canonicalizeForHash(existing.content);
    if (tokenJaccardSimilarity(canonical, existingCanonical) >= DUPLICATE_JACCARD_THRESHOLD) {
      await UPDATE(DeveloperMemories).where({ ID: existing.ID }).set({ lastConfirmedAt: now });
      return {
        ok: true,
        status: 'skipped',
        action: 'skipped',
        reason: 'near_duplicate',
        undoable: false,
        memory: await hydrateMemoryRow({ ...existing, lastConfirmedAt: now }),
      };
    }
  }

  // Enforce per-user ACTIVE storage cap
  const countRow = await SELECT.one.from(DeveloperMemories)
    .columns('count(*) as cnt')
    .where({ user_ID: userId, status: 'ACTIVE' });
  const activeCount = Number(countRow?.cnt ?? countRow?.CNT ?? 0);
  if (activeCount >= maxMemories) {
    return {
      ok: false,
      status: 'limit_reached',
      reasonCode: 'limit_reached',
      maxMemories,
      userMessage: `Joule Memory limit reached (${maxMemories} items). Delete or consolidate an existing memory before adding a new one.`,
    };
  }

  const kgMatch = await linkMemoryToConcept(check.sanitized);
  const id = cds.utils.uuid();
  try {
    await INSERT.into(DeveloperMemories).entries({
      ID: id,
      user_ID: userId,
      category: check.category,
      content: check.sanitized,
      normalizedHash,
      source: safeSource,
      status: 'ACTIVE',
      previousContent: null,
      previousCategory: null,
      revision: 1,
      lastConfirmedAt: now,
      deletedAt: null,
      concept_ID: kgMatch?.conceptId ?? null,
    });
  } catch (err) {
    // Concurrent duplicate INSERT race: recover cleanly as a skipped duplicate
    // instead of surfacing an HTTP 500 unique-constraint violation.
    if (/unique|duplicate/i.test(String(err?.message ?? '')) || err?.code === 'UNIQUE_CONSTRAINT_VIOLATION') {
      const winner = await SELECT.one.from(DeveloperMemories)
        .where({ user_ID: userId, category: check.category, normalizedHash, status: 'ACTIVE' });
      if (winner) {
        await UPDATE(DeveloperMemories).where({ ID: winner.ID }).set({ lastConfirmedAt: now });
        return {
          ok: true,
          status: 'skipped',
          action: 'skipped',
          reason: 'duplicate',
          undoable: false,
          memory: await hydrateMemoryRow({ ...winner, lastConfirmedAt: now }),
        };
      }
    }
    throw err;
  }

  const created = await SELECT.one.from(DeveloperMemories).where({ ID: id });
  metrics.counter('joule.memory.created', { category: check.category, source: safeSource });
  return {
    ok: true,
    status: 'applied',
    action: 'created',
    undoable: true,
    memory: await hydrateMemoryRow(created),
  };
}

/**
 * Reconcile and persist an update to an existing active memory.
 * Strictly enforces ownership (`user_ID === userId`).
 */
export async function reconcileUpdateMemory({ userId, memoryId, category, content, source }) {
  if (!memoryId) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory ID is required.' };
  }
  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  const existing = await SELECT.one.from(DeveloperMemories)
    .where({ ID: memoryId, user_ID: userId, status: 'ACTIVE' });
  if (!existing) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory not found.' };
  }

  const targetCategory = category || existing.category;
  const targetContent = content != null ? content : existing.content;
  const safeSource = source ? normalizeSource(source) : existing.source;

  const check = validateMemoryContent(targetContent, targetCategory);
  if (!check.ok) {
    logBlockedAttempt({ reasonCode: check.reasonCode, ruleId: check.ruleId, category: targetCategory, source: safeSource });
    return { ok: false, status: 'blocked', ...check };
  }

  const canonical = await canonicalizeForHash(check.sanitized);
  const normalizedHash = computeMemoryHash(canonical);
  const now = new Date().toISOString();

  if (existing.category === check.category && existing.content === check.sanitized) {
    const patch = { lastConfirmedAt: now };
    if (existing.normalizedHash !== normalizedHash) {
      const hashConflict = await SELECT.one.from(DeveloperMemories)
        .columns('ID')
        .where({ user_ID: userId, category: check.category, normalizedHash, status: 'ACTIVE', ID: { '!=': existing.ID } });
      if (!hashConflict) patch.normalizedHash = normalizedHash;
    }
    await UPDATE(DeveloperMemories).where({ ID: existing.ID }).set(patch);
    return {
      ok: true,
      status: 'skipped',
      action: 'skipped',
      reason: 'unchanged',
      undoable: false,
      memory: await hydrateMemoryRow({ ...existing, ...patch }),
    };
  }

  // If another active memory in targetCategory already carries this exact hash,
  // merge by confirming the surviving row and soft-deleting `existing`.
  const collision = await SELECT.one.from(DeveloperMemories)
    .where({ user_ID: userId, category: check.category, normalizedHash, status: 'ACTIVE', ID: { '!=': existing.ID } });
  if (collision) {
    await UPDATE(DeveloperMemories)
      .where({ ID: existing.ID, user_ID: userId })
      .set({
        status: 'DELETED',
        deletedAt: now,
        normalizedHash: existing.ID,
        previousContent: null,
        previousCategory: null,
        revision: (existing.revision || 1) + 1,
      });
    await UPDATE(DeveloperMemories)
      .where({ ID: collision.ID, user_ID: userId })
      .set({ lastConfirmedAt: now });
    return {
      ok: true,
      status: 'applied',
      action: 'updated',
      undoable: false,
      mergedIntoId: collision.ID,
      memory: await hydrateMemoryRow({ ...collision, lastConfirmedAt: now }),
    };
  }

  const kgMatch = await linkMemoryToConcept(check.sanitized);
  const nextRevision = (existing.revision || 1) + 1;
  await UPDATE(DeveloperMemories)
    .where({ ID: existing.ID, user_ID: userId })
    .set({
      category: check.category,
      content: check.sanitized,
      normalizedHash,
      source: safeSource,
      previousContent: existing.content,
      previousCategory: existing.category,
      revision: nextRevision,
      lastConfirmedAt: now,
      concept_ID: kgMatch?.conceptId ?? null,
    });

  const updated = await SELECT.one.from(DeveloperMemories).where({ ID: existing.ID });
  metrics.counter('joule.memory.updated', { category: check.category, source: safeSource });
  return {
    ok: true,
    status: 'applied',
    action: 'updated',
    undoable: true,
    memory: await hydrateMemoryRow(updated),
  };
}

/**
 * Delete a single memory owned by `userId`.
 * Default (`hard = false`) soft-deletes to support 1-click inline Undo (within
 * UNDO_WINDOW_MS) and swaps `normalizedHash` to `existing.ID` so re-adding the
 * same fact never hits the unique constraint. Clears `previousContent` so
 * restoring a deleted row cannot chain into an ancient pre-delete edit.
 */
export async function deleteDeveloperMemoryRecord({ userId, memoryId, hard = false }) {
  if (!memoryId) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory ID is required.' };
  }
  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  const existing = await SELECT.one.from(DeveloperMemories)
    .where({ ID: memoryId, user_ID: userId, status: 'ACTIVE' });
  if (!existing) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory not found.' };
  }

  const now = new Date().toISOString();
  if (hard) {
    await DELETE.from(DeveloperMemories).where({ ID: existing.ID, user_ID: userId });
    metrics.counter('joule.memory.deleted', { mode: 'hard' });
    return {
      ok: true,
      status: 'applied',
      action: 'deleted',
      undoable: false,
      memory: await hydrateMemoryRow({ ...existing, status: 'DELETED' }),
    };
  }

  const nextRevision = (existing.revision || 1) + 1;
  await UPDATE(DeveloperMemories)
    .where({ ID: existing.ID, user_ID: userId })
    .set({
      status: 'DELETED',
      deletedAt: now,
      normalizedHash: existing.ID,
      previousContent: null,
      previousCategory: null,
      revision: nextRevision,
    });

  const deletedRow = await SELECT.one.from(DeveloperMemories).where({ ID: existing.ID });
  metrics.counter('joule.memory.deleted', { mode: 'soft' });
  return {
    ok: true,
    status: 'applied',
    action: 'deleted',
    undoable: true,
    memory: await hydrateMemoryRow(deletedRow),
  };
}

/**
 * Zero-LLM 1-click Undo for a single memory mutation (`create`, `update`, or soft `delete`).
 */
export async function undoDeveloperMemoryChange({ userId, memoryId, expectedRevision, maxMemories = 100 }) {
  if (!memoryId) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory ID is required.' };
  }
  const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
  const row = await SELECT.one.from(DeveloperMemories)
    .where({ ID: memoryId, user_ID: userId });
  if (!row) {
    return { ok: false, status: 'not_found', reasonCode: 'not_found', userMessage: 'Memory not found.' };
  }
  if (expectedRevision != null && Number(row.revision) !== Number(expectedRevision)) {
    return {
      ok: false,
      status: 'revision_conflict',
      reasonCode: 'revision_conflict',
      currentRevision: row.revision,
      userMessage: 'This memory has already been modified since that turn.',
    };
  }

  const now = new Date().toISOString();

  // Case A: Undo a soft DELETE -> restore to ACTIVE (within UNDO_WINDOW_MS and maxMemories cap)
  if (row.status === 'DELETED') {
    if (row.deletedAt) {
      const deletedMs = Date.parse(row.deletedAt);
      if (Number.isFinite(deletedMs) && Date.now() - deletedMs > UNDO_WINDOW_MS) {
        return {
          ok: false,
          status: 'undo_expired',
          reasonCode: 'undo_expired',
          userMessage: 'The undo window for this deleted memory has expired.',
        };
      }
    }
    const countRow = await SELECT.one.from(DeveloperMemories)
      .columns('count(*) as cnt')
      .where({ user_ID: userId, status: 'ACTIVE' });
    const activeCount = Number(countRow?.cnt ?? countRow?.CNT ?? 0);
    if (activeCount >= maxMemories) {
      return {
        ok: false,
        status: 'limit_reached',
        reasonCode: 'limit_reached',
        maxMemories,
        userMessage: `Joule Memory limit reached (${maxMemories} items). Delete an existing memory before restoring this one.`,
      };
    }

    const canonical = await canonicalizeForHash(row.content);
    const restoredHash = computeMemoryHash(canonical);
    const conflict = await SELECT.one.from(DeveloperMemories)
      .where({ user_ID: userId, category: row.category, normalizedHash: restoredHash, status: 'ACTIVE' });
    if (conflict) {
      return {
        ok: false,
        status: 'duplicate_conflict',
        reasonCode: 'duplicate_conflict',
        userMessage: 'An identical memory is already active.',
      };
    }
    await UPDATE(DeveloperMemories)
      .where({ ID: row.ID, user_ID: userId })
      .set({
        status: 'ACTIVE',
        deletedAt: null,
        normalizedHash: restoredHash,
        previousContent: null,
        previousCategory: null,
        revision: (row.revision || 1) + 1,
        lastConfirmedAt: now,
      });
    metrics.counter('joule.memory.undone', { revertedAction: 'deleted' });
    return { ok: true, undone: true, revertedAction: 'deleted', memoryId: row.ID };
  }

  // Case B: Undo an initial CREATE -> hard delete the row
  if ((row.revision || 1) === 1 && !row.previousContent) {
    await DELETE.from(DeveloperMemories).where({ ID: row.ID, user_ID: userId });
    metrics.counter('joule.memory.undone', { revertedAction: 'created' });
    return { ok: true, undone: true, revertedAction: 'created', memoryId: row.ID };
  }

  // Case C: Undo an UPDATE -> restore previousContent / previousCategory
  if (row.previousContent) {
    const restoredCategory = row.previousCategory && MEMORY_CATEGORIES.includes(row.previousCategory)
      ? row.previousCategory
      : row.category;
    const canonical = await canonicalizeForHash(row.previousContent);
    const restoredHash = computeMemoryHash(canonical);
    const conflict = await SELECT.one.from(DeveloperMemories)
      .where({
        user_ID: userId,
        category: restoredCategory,
        normalizedHash: restoredHash,
        status: 'ACTIVE',
        ID: { '!=': row.ID },
      });
    if (conflict) {
      return {
        ok: false,
        status: 'duplicate_conflict',
        reasonCode: 'duplicate_conflict',
        userMessage: 'Cannot restore previous value because an identical memory is already active.',
      };
    }
    const kgMatch = await linkMemoryToConcept(row.previousContent);
    await UPDATE(DeveloperMemories)
      .where({ ID: row.ID, user_ID: userId })
      .set({
        content: row.previousContent,
        category: restoredCategory,
        normalizedHash: restoredHash,
        previousContent: null,
        previousCategory: null,
        concept_ID: kgMatch?.conceptId ?? null,
        revision: (row.revision || 1) + 1,
        lastConfirmedAt: now,
      });
    metrics.counter('joule.memory.undone', { revertedAction: 'updated' });
    return { ok: true, undone: true, revertedAction: 'updated', memoryId: row.ID };
  }

  return {
    ok: false,
    status: 'nothing_to_undo',
    reasonCode: 'nothing_to_undo',
    userMessage: 'No prior state is available to undo.',
  };
}
