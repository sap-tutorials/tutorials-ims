// srv/lib/admin-curation-tools.js
//
// Issue #3393 — First-class Agent Mass-Curation via AdminService (MCP + CLI).
// Provides batch curation actions (dryRun: true by default) and read-only
// inspection helpers for:
//   A. curate_homepage_shelves
//   B. curate_for_you_candidates
//   C. curate_missions_and_groups
//   D. curate_concepts
//   + list_homepage_shelves, list_for_you_candidates, get_mission_or_group_detail
//
// All mutations validate inputs against the same domain rules as /admin-ui/,
// enforce draft-lock checks (409 Conflict) and human-edit protection
// (humanEditedWarning + field preservation unless allowOverwriteReviewed=true),
// emit BtpAuditLog (SecurityEvent) with initiator (`mcp:<user>` or `cli:<user>`),
// and trigger scheduleRebuild(..., { mode: 'catalog-only' }) on commit.

import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { validateTags } from './homepage/persona-tag-validator.js';
import { scheduleRebuild as realScheduleRebuild } from './rebuild-trigger.js';
import { getNextLegacyId } from './legacy-id.js';
import { slugify, ensureUniqueSlug } from './slug-utils.js';
import { titlePathToMdFormat } from './tag-md-format.js';

const NS = 'com.sap.developers.ims';
const LOG = cds.log('admin-curation');

const VALID_SHELF_VERBS = new Set([
  'LEARN', 'BUILD', 'INTEGRATE', 'MODEL', 'OPERATE', 'AI', 'CONNECT',
]);
const VALID_SHELF_KEYS = new Set([
  'START_HERE', 'REFERENCE', 'TOOLS', 'KEEP_CURRENT',
]);
const VALID_SHELF_BADGES = new Set([
  'NEW', 'UPDATED', 'HIDDEN_GEM', 'THIRD_PARTY',
]);
const VALID_LINK_STATUS = new Set(['OK', 'BROKEN', 'SLOW', 'UNKNOWN']);
const VALID_AUTHORING_STATUS = new Set(['BLANK', 'AI_SEEDED', 'REVIEWED']);
const VALID_FOR_YOU_KINDS = new Set(['tutorial', 'mission', 'video', 'blog', 'shelf']);
const VALID_EXPERIENCE = new Set(['beginner', 'intermediate', 'advanced']);
const VALID_TASK_STATUS = new Set(['ACTIVE', 'INACTIVE']);
const VALID_MISSION_TYPES = new Set(['SEQUENTIAL', 'SET']);
const VALID_CONCEPT_STATUS = new Set(['ACTIVE', 'MERGED', 'VETOED', 'RETIRED']);

export const REQUIRED_FOR_YOU_COHORTS = Object.freeze([
  'role:developer',
  'role:architect',
  'role:sysadmin',
  'role:student',
  'deployment:onprem',
]);
export const FOR_YOU_MIN_COHORT_COUNT = 3;

const SYSTEM_MODIFIERS = new Set([
  'system', 'anonymous', 'migration', 'seed', 'ai', 'cron',
]);

function normalizeStringArray(val) {
  if (val == null) return [];
  if (Array.isArray(val)) return val.map((v) => String(v));
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((v) => String(v));
      } catch {
        // fall through
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function resolveInitiator(req) {
  const explicit = req?.data?._initiator || req?.headers?.['x-curation-initiator'];
  if (explicit && typeof explicit === 'string') return explicit;
  const surface =
    req?.data?._initiatorSurface === 'cli' ||
    req?.headers?.['x-curation-surface'] === 'cli'
      ? 'cli'
      : 'mcp';
  const userId =
    req?.user?.id ||
    process.env.USER ||
    process.env.USERNAME ||
    'unknown';
  return `${surface}:${userId}`;
}

function computeChangedFields(before, after, fields) {
  if (!before) {
    return fields.filter((f) => after?.[f] !== undefined && after?.[f] !== null);
  }
  const changed = [];
  for (const f of fields) {
    const bVal = before[f];
    const aVal = after[f];
    if (JSON.stringify(bVal ?? null) !== JSON.stringify(aVal ?? null)) {
      changed.push(f);
    }
  }
  return changed;
}

function isShelfRowHumanEdited(row) {
  if (!row) return false;
  if (row.authoringStatus === 'REVIEWED') return true;
  const modBy = row.modifiedBy ? String(row.modifiedBy).trim() : '';
  if (!modBy) return false;
  const lc = modBy.toLowerCase();
  if (SYSTEM_MODIFIERS.has(lc)) return false;
  if (lc.startsWith('mcp:') || lc.startsWith('cli:')) return false;
  return true;
}

async function emitCurationAudit(req, serviceCtx, actionName, payload) {
  const auditFn = req?._audit ?? serviceCtx?.auditEvent;
  if (typeof auditFn === 'function') {
    try {
      await auditFn(actionName, payload);
    } catch (err) {
      LOG.warn(`audit emit failed for ${actionName}: ${err?.message ?? err}`);
    }
  }
}

async function triggerCatalogRebuild(req, serviceCtx, reason) {
  const scheduleFn = req?._schedule ?? serviceCtx?.scheduleRebuild ?? realScheduleRebuild;
  if (typeof scheduleFn === 'function') {
    await scheduleFn(reason, { mode: 'catalog-only' });
  }
}

function getTxRunner(req) {
  if (req?._dbTx) return req._dbTx;
  return cds.db;
}

function getDraftEntity(service, entityName) {
  const fromSrv = service?.entities?.[entityName]?.drafts;
  if (fromSrv) return fromSrv;
  const adminSvc = cds.services?.AdminService;
  if (adminSvc?.entities?.[entityName]?.drafts) {
    return adminSvc.entities[entityName].drafts;
  }
  return cds.entities('AdminService')?.[`${entityName}.drafts`] ?? null;
}

async function hasActiveDraftForId(tx, service, entityName, id) {
  if (!id) return false;
  const draftEntity = getDraftEntity(service, entityName);
  if (!draftEntity) return false;
  try {
    const row = await tx.run(
      SELECT.one.from(draftEntity).columns('ID').where({ ID: id })
    );
    return Boolean(row);
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A. curate_homepage_shelves
// ─────────────────────────────────────────────────────────────────────────────

const SHELF_SNAPSHOT_FIELDS = [
  'ID', 'verb', 'shelf', 'sortOrder', 'title', 'url', 'description',
  'badge', 'isExternal', 'isActive', 'requiresLogin', 'linkStatusOverride',
  'tagline', 'whyItMatters', 'authoringStatus', 'personaTags',
  'personaWeight', 'personaHidden',
];

function toShelfSnapshot(row) {
  if (!row) return null;
  return {
    ID: row.ID,
    verb: row.verb,
    shelf: row.shelf,
    sortOrder: row.sortOrder ?? 100,
    title: row.title,
    url: row.url,
    description: row.description ?? null,
    badge: row.badge ?? null,
    isExternal: row.isExternal ?? true,
    isActive: row.isActive ?? true,
    requiresLogin: row.requiresLogin ?? false,
    linkStatusOverride: row.linkStatusOverride ?? null,
    tagline: row.tagline ?? null,
    whyItMatters: row.whyItMatters ?? null,
    authoringStatus: row.authoringStatus ?? 'BLANK',
    personaTags: normalizeStringArray(row.personaTags),
    personaWeight: row.personaWeight ?? 0,
    personaHidden: normalizeStringArray(row.personaHidden),
  };
}

function validateShelfItem(item, idx) {
  const prefix = `ops[${idx}]`;
  if (!item || typeof item !== 'object') {
    return `${prefix}: must be an object`;
  }
  if (!['upsert', 'patch', 'deactivate'].includes(item.op)) {
    return `${prefix}.op: must be one of 'upsert', 'patch', 'deactivate'`;
  }
  if (item.verb !== undefined && item.verb !== null && !VALID_SHELF_VERBS.has(item.verb)) {
    return `${prefix}.verb: invalid HomepageVerb '${item.verb}'`;
  }
  if (item.shelf !== undefined && item.shelf !== null && !VALID_SHELF_KEYS.has(item.shelf)) {
    return `${prefix}.shelf: invalid HomepageShelf '${item.shelf}'`;
  }
  if (item.badge !== undefined && item.badge !== null && item.badge !== '' && !VALID_SHELF_BADGES.has(item.badge)) {
    return `${prefix}.badge: invalid HomepageBadge '${item.badge}'`;
  }
  if (item.linkStatusOverride !== undefined && item.linkStatusOverride !== null && item.linkStatusOverride !== '' && !VALID_LINK_STATUS.has(item.linkStatusOverride)) {
    return `${prefix}.linkStatusOverride: invalid HomepageLinkStatus '${item.linkStatusOverride}'`;
  }
  if (item.authoringStatus !== undefined && item.authoringStatus !== null && !VALID_AUTHORING_STATUS.has(item.authoringStatus)) {
    return `${prefix}.authoringStatus: invalid AuthoringStatus '${item.authoringStatus}'`;
  }
  if (typeof item.title === 'string' && item.title.length > 120) {
    return `${prefix}.title: exceeds max length of 120 characters (${item.title.length})`;
  }
  if (typeof item.url === 'string' && item.url.length > 500) {
    return `${prefix}.url: exceeds max length of 500 characters (${item.url.length})`;
  }
  if (typeof item.description === 'string' && item.description.length > 280) {
    return `${prefix}.description: exceeds max length of 280 characters (${item.description.length})`;
  }
  if (typeof item.tagline === 'string' && item.tagline.length > 140) {
    return `${prefix}.tagline: exceeds max length of 140 characters (${item.tagline.length})`;
  }
  if (typeof item.whyItMatters === 'string' && item.whyItMatters.length > 800) {
    return `${prefix}.whyItMatters: exceeds max length of 800 characters (${item.whyItMatters.length})`;
  }
  for (const tagField of ['personaTags', 'personaHidden']) {
    if (item[tagField] != null) {
      const normalized = normalizeStringArray(item[tagField]);
      const v = validateTags(normalized);
      if (!v.ok) {
        return `${prefix}.${tagField}: Unknown persona tag(s): ${v.invalid.join(', ')}`;
      }
    }
  }
  return null;
}

export async function handleCurateHomepageShelves(req, serviceCtx = {}) {
  const ops = req.data?.ops;
  const dryRun = req.data?.dryRun !== false;
  const allowOverwriteReviewed = req.data?.allowOverwriteReviewed === true;

  if (!Array.isArray(ops) || ops.length === 0) {
    return req.reject(400, 'ops must be a non-empty array');
  }

  for (let i = 0; i < ops.length; i++) {
    const errMsg = validateShelfItem(ops[i], i);
    if (errMsg) return req.reject(400, errMsg);
  }

  const { HomepageShelves } = cds.entities(NS);
  const tx = getTxRunner(req);
  const initiator = resolveInitiator(req);

  const summary = {
    total: ops.length,
    inserted: 0,
    updated: 0,
    deactivated: 0,
    unchanged: 0,
    warnings: 0,
  };
  const diffs = [];

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    let existing = null;
    if (item.ID) {
      existing = await tx.run(SELECT.one.from(HomepageShelves).where({ ID: item.ID }));
    }
    if (!existing && item.verb && item.url) {
      existing = await tx.run(
        SELECT.one.from(HomepageShelves).where({ verb: item.verb, url: item.url })
      );
    }

    if ((item.op === 'patch' || item.op === 'deactivate') && !existing) {
      return req.reject(
        404,
        `ops[${i}]: HomepageShelves row not found for ${item.ID || `${item.verb}:${item.url}`}`
      );
    }

    if (existing) {
      const locked = await hasActiveDraftForId(tx, this, 'HomepageShelves', existing.ID);
      if (locked) {
        return req.reject(
          409,
          `ops[${i}]: Active draft exists for HomepageShelves ID ${existing.ID}`
        );
      }
    }

    const beforeSnap = toShelfSnapshot(existing);
    let afterSnap;
    let humanEditedWarning = false;
    let warningReason = null;

    if (!existing) {
      // Insert via upsert
      if (!item.verb || !item.shelf || !item.title || !item.url) {
        return req.reject(
          400,
          `ops[${i}]: upsert of new HomepageShelves row requires verb, shelf, title, and url`
        );
      }
      const newId = item.ID || randomUUID();
      afterSnap = toShelfSnapshot({
        ID: newId,
        verb: item.verb,
        shelf: item.shelf,
        sortOrder: item.sortOrder ?? 100,
        title: item.title,
        url: item.url,
        description: item.description ?? null,
        badge: item.badge ?? null,
        isExternal: item.isExternal ?? !String(item.url).startsWith('/'),
        isActive: item.isActive ?? true,
        requiresLogin: item.requiresLogin ?? false,
        linkStatusOverride: item.linkStatusOverride ?? null,
        tagline: item.tagline ?? null,
        whyItMatters: item.whyItMatters ?? null,
        authoringStatus: item.authoringStatus ?? 'BLANK',
        personaTags: item.personaTags != null ? normalizeStringArray(item.personaTags) : [],
        personaWeight: item.personaWeight ?? 0,
        personaHidden: item.personaHidden != null ? normalizeStringArray(item.personaHidden) : [],
      });

      if (!dryRun) {
        await tx.run(
          INSERT.into(HomepageShelves).entries({
            ...afterSnap,
            linkStatus: 'UNKNOWN',
            modifiedBy: initiator,
          })
        );
      }
      summary.inserted++;
    } else if (item.op === 'deactivate') {
      afterSnap = { ...beforeSnap, isActive: false };
      const changed = computeChangedFields(beforeSnap, afterSnap, SHELF_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          await tx.run(
            UPDATE(HomepageShelves)
              .set({ isActive: false, modifiedBy: initiator })
              .where({ ID: existing.ID })
          );
        }
        summary.deactivated++;
      }
    } else {
      // upsert or patch on existing row
      const humanEdited = isShelfRowHumanEdited(existing);
      const protectedFields = ['tagline', 'whyItMatters', 'url'];
      const attemptedProtectedChanges = protectedFields.filter(
        (f) => item[f] !== undefined && item[f] !== beforeSnap[f]
      );

      if (humanEdited && !allowOverwriteReviewed) {
        humanEditedWarning = true;
        summary.warnings++;
        warningReason = attemptedProtectedChanges.length > 0
          ? `Row is human-reviewed/edited (authoringStatus=${existing.authoringStatus}); refused to overwrite protected field(s): ${attemptedProtectedChanges.join(', ')}. Pass allowOverwriteReviewed: true to confirm.`
          : `Row is human-reviewed/edited (authoringStatus=${existing.authoringStatus}); protected fields (tagline, whyItMatters, url) preserved.`;
      }

      afterSnap = {
        ...beforeSnap,
        ...(item.verb !== undefined ? { verb: item.verb } : {}),
        ...(item.shelf !== undefined ? { shelf: item.shelf } : {}),
        ...(item.sortOrder !== undefined ? { sortOrder: item.sortOrder } : {}),
        ...(item.title !== undefined ? { title: item.title } : {}),
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(item.badge !== undefined ? { badge: item.badge || null } : {}),
        ...(item.isExternal !== undefined ? { isExternal: item.isExternal } : {}),
        ...(item.isActive !== undefined ? { isActive: item.isActive } : {}),
        ...(item.requiresLogin !== undefined ? { requiresLogin: item.requiresLogin } : {}),
        ...(item.linkStatusOverride !== undefined ? { linkStatusOverride: item.linkStatusOverride || null } : {}),
        ...(item.personaTags !== undefined ? { personaTags: normalizeStringArray(item.personaTags) } : {}),
        ...(item.personaWeight !== undefined ? { personaWeight: item.personaWeight } : {}),
        ...(item.personaHidden !== undefined ? { personaHidden: normalizeStringArray(item.personaHidden) } : {}),
      };

      if (!humanEdited || allowOverwriteReviewed) {
        if (item.url !== undefined) afterSnap.url = item.url;
        if (item.tagline !== undefined) afterSnap.tagline = item.tagline;
        if (item.whyItMatters !== undefined) afterSnap.whyItMatters = item.whyItMatters;
        if (item.authoringStatus !== undefined) afterSnap.authoringStatus = item.authoringStatus;
      }

      const changed = computeChangedFields(beforeSnap, afterSnap, SHELF_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          const updatePatch = {};
          for (const f of changed) updatePatch[f] = afterSnap[f];
          updatePatch.modifiedBy = initiator;
          await tx.run(
            UPDATE(HomepageShelves).set(updatePatch).where({ ID: existing.ID })
          );
        }
        summary.updated++;
      }
    }

    const changedFields = computeChangedFields(beforeSnap, afterSnap, SHELF_SNAPSHOT_FIELDS);
    diffs.push({
      id: afterSnap.ID,
      key: `${afterSnap.verb}:${afterSnap.url}`,
      op: item.op,
      changedFields,
      before: beforeSnap,
      after: afterSnap,
      humanEditedWarning,
      warningReason,
    });
  }

  if (!dryRun) {
    await emitCurationAudit(req, serviceCtx, 'admin.curate_homepage_shelves', {
      tool: 'curate_homepage_shelves',
      initiator,
      summary,
      diffCount: diffs.length,
    });
    await triggerCatalogRebuild(req, serviceCtx, 'mcp:curate_homepage_shelves');
  }

  return { dryRun, summary, diffs };
}

// ─────────────────────────────────────────────────────────────────────────────
// B. curate_for_you_candidates
// ─────────────────────────────────────────────────────────────────────────────

const FOR_YOU_SNAPSHOT_FIELDS = [
  'ID', 'kind', 'targetSlug', 'title', 'description', 'imageUrl',
  'personaTags', 'personaWeight', 'personaHidden', 'sortOrder',
  'active', 'linkStatusOverride',
];

function toForYouSnapshot(row) {
  if (!row) return null;
  return {
    ID: row.ID,
    kind: row.kind,
    targetSlug: row.targetSlug,
    title: row.title,
    description: row.description ?? null,
    imageUrl: row.imageUrl ?? null,
    personaTags: normalizeStringArray(row.personaTags),
    personaWeight: row.personaWeight ?? 0,
    personaHidden: normalizeStringArray(row.personaHidden),
    sortOrder: row.sortOrder ?? 100,
    active: row.active ?? true,
    linkStatusOverride: row.linkStatusOverride ?? null,
  };
}

function computeForYouCohortCounts(rows) {
  const counts = {};
  for (const cohort of REQUIRED_FOR_YOU_COHORTS) counts[cohort] = 0;
  for (const row of rows) {
    if (!row || row.active === false) continue;
    const tags = normalizeStringArray(row.personaTags);
    const hidden = normalizeStringArray(row.personaHidden);
    for (const cohort of REQUIRED_FOR_YOU_COHORTS) {
      if (tags.includes(cohort) && !hidden.includes(cohort)) {
        counts[cohort]++;
      }
    }
  }
  return counts;
}

function validateForYouItem(item, idx) {
  const prefix = `ops[${idx}]`;
  if (!item || typeof item !== 'object') return `${prefix}: must be an object`;
  if (!['upsert', 'patch', 'deactivate'].includes(item.op)) {
    return `${prefix}.op: must be one of 'upsert', 'patch', 'deactivate'`;
  }
  if (item.kind !== undefined && item.kind !== null && !VALID_FOR_YOU_KINDS.has(item.kind)) {
    return `${prefix}.kind: invalid ForYouKind '${item.kind}'`;
  }
  if (typeof item.targetSlug === 'string' && item.targetSlug.length > 200) {
    return `${prefix}.targetSlug: exceeds max length of 200 characters`;
  }
  if (typeof item.title === 'string' && item.title.length > 255) {
    return `${prefix}.title: exceeds max length of 255 characters`;
  }
  if (typeof item.description === 'string' && item.description.length > 500) {
    return `${prefix}.description: exceeds max length of 500 characters`;
  }
  if (typeof item.imageUrl === 'string' && item.imageUrl.length > 500) {
    return `${prefix}.imageUrl: exceeds max length of 500 characters`;
  }
  for (const tagField of ['personaTags', 'personaHidden']) {
    if (item[tagField] != null) {
      const normalized = normalizeStringArray(item[tagField]);
      const v = validateTags(normalized);
      if (!v.ok) {
        return `${prefix}.${tagField}: Unknown persona tag(s): ${v.invalid.join(', ')}`;
      }
    }
  }
  return null;
}

export async function handleCurateForYouCandidates(req, serviceCtx = {}) {
  const ops = req.data?.ops;
  const dryRun = req.data?.dryRun !== false;

  if (!Array.isArray(ops) || ops.length === 0) {
    return req.reject(400, 'ops must be a non-empty array');
  }

  for (let i = 0; i < ops.length; i++) {
    const errMsg = validateForYouItem(ops[i], i);
    if (errMsg) return req.reject(400, errMsg);
  }

  const { HomepageForYouCandidates } = cds.entities(NS);
  const tx = getTxRunner(req);
  const initiator = resolveInitiator(req);

  const allRows = await tx.run(SELECT.from(HomepageForYouCandidates));
  const poolById = new Map();
  const poolBySlug = new Map();
  for (const r of allRows) {
    const snap = toForYouSnapshot(r);
    poolById.set(snap.ID, snap);
    if (snap.targetSlug) poolBySlug.set(snap.targetSlug, snap);
  }

  const beforeCounts = computeForYouCohortCounts([...poolById.values()]);

  const summary = {
    total: ops.length,
    inserted: 0,
    updated: 0,
    deactivated: 0,
    unchanged: 0,
    warnings: 0,
  };
  const diffs = [];
  const plannedMutations = [];

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    let existing = null;
    if (item.ID && poolById.has(item.ID)) {
      existing = poolById.get(item.ID);
    } else if (item.targetSlug && poolBySlug.has(item.targetSlug)) {
      existing = poolBySlug.get(item.targetSlug);
    }

    if ((item.op === 'patch' || item.op === 'deactivate') && !existing) {
      return req.reject(
        404,
        `ops[${i}]: HomepageForYouCandidates row not found for ${item.ID || item.targetSlug}`
      );
    }

    if (existing) {
      const locked = await hasActiveDraftForId(
        tx,
        this,
        'HomepageForYouCandidatesAdmin',
        existing.ID
      );
      if (locked) {
        return req.reject(
          409,
          `ops[${i}]: Active draft exists for HomepageForYouCandidates ID ${existing.ID}`
        );
      }
    }

    const beforeSnap = existing ? { ...existing } : null;
    let afterSnap;

    if (!existing) {
      if (!item.kind || !item.targetSlug || !item.title) {
        return req.reject(
          400,
          `ops[${i}]: upsert of new HomepageForYouCandidates row requires kind, targetSlug, and title`
        );
      }
      const newId = item.ID || randomUUID();
      afterSnap = toForYouSnapshot({
        ID: newId,
        kind: item.kind,
        targetSlug: item.targetSlug,
        title: item.title,
        description: item.description ?? null,
        imageUrl: item.imageUrl ?? null,
        personaTags: item.personaTags != null ? normalizeStringArray(item.personaTags) : [],
        personaWeight: item.personaWeight ?? 0,
        personaHidden: item.personaHidden != null ? normalizeStringArray(item.personaHidden) : [],
        sortOrder: item.sortOrder ?? 100,
        active: item.active ?? true,
        linkStatusOverride: item.linkStatusOverride ?? null,
      });
      poolById.set(afterSnap.ID, afterSnap);
      poolBySlug.set(afterSnap.targetSlug, afterSnap);
      plannedMutations.push({ type: 'insert', afterSnap });
      summary.inserted++;
    } else if (item.op === 'deactivate') {
      afterSnap = { ...beforeSnap, active: false };
      poolById.set(afterSnap.ID, afterSnap);
      if (afterSnap.targetSlug) poolBySlug.set(afterSnap.targetSlug, afterSnap);
      const changed = computeChangedFields(beforeSnap, afterSnap, FOR_YOU_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        plannedMutations.push({
          type: 'update',
          id: existing.ID,
          patch: { active: false, modifiedBy: initiator },
        });
        summary.deactivated++;
      }
    } else {
      afterSnap = {
        ...beforeSnap,
        ...(item.kind !== undefined ? { kind: item.kind } : {}),
        ...(item.targetSlug !== undefined ? { targetSlug: item.targetSlug } : {}),
        ...(item.title !== undefined ? { title: item.title } : {}),
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(item.imageUrl !== undefined ? { imageUrl: item.imageUrl } : {}),
        ...(item.personaTags !== undefined ? { personaTags: normalizeStringArray(item.personaTags) } : {}),
        ...(item.personaWeight !== undefined ? { personaWeight: item.personaWeight } : {}),
        ...(item.personaHidden !== undefined ? { personaHidden: normalizeStringArray(item.personaHidden) } : {}),
        ...(item.sortOrder !== undefined ? { sortOrder: item.sortOrder } : {}),
        ...(item.active !== undefined ? { active: item.active } : {}),
        ...(item.linkStatusOverride !== undefined ? { linkStatusOverride: item.linkStatusOverride || null } : {}),
      };
      poolById.set(afterSnap.ID, afterSnap);
      if (afterSnap.targetSlug) poolBySlug.set(afterSnap.targetSlug, afterSnap);

      const changed = computeChangedFields(beforeSnap, afterSnap, FOR_YOU_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        const updatePatch = {};
        for (const f of changed) updatePatch[f] = afterSnap[f];
        updatePatch.modifiedBy = initiator;
        plannedMutations.push({ type: 'update', id: existing.ID, patch: updatePatch });
        summary.updated++;
      }
    }

    const changedFields = computeChangedFields(beforeSnap, afterSnap, FOR_YOU_SNAPSHOT_FIELDS);
    diffs.push({
      id: afterSnap.ID,
      key: afterSnap.targetSlug,
      op: item.op,
      changedFields,
      before: beforeSnap,
      after: afterSnap,
      humanEditedWarning: false,
      warningReason: null,
    });
  }

  // Enforce post-change role-coverage minimum guard (min: 3)
  const afterCounts = computeForYouCohortCounts([...poolById.values()]);
  const hasReducingOp = ops.some(
    (o) =>
      o.op === 'deactivate' ||
      o.active === false ||
      o.personaTags !== undefined ||
      o.personaHidden !== undefined
  );
  const violatedCohorts = REQUIRED_FOR_YOU_COHORTS.filter((cohort) => {
    const beforeN = beforeCounts[cohort] ?? 0;
    const afterN = afterCounts[cohort] ?? 0;
    if (afterN >= FOR_YOU_MIN_COHORT_COUNT) return false;
    // Reject if the batch drops a previously healthy cohort below 3, reduces an
    // already under-threshold cohort further, or deactivates/Withholds candidates
    // leaving a cohort with >0 rows below 3.
    return (
      beforeN >= FOR_YOU_MIN_COHORT_COUNT ||
      afterN < beforeN ||
      (hasReducingOp && beforeN > 0)
    );
  });

  if (violatedCohorts.length > 0) {
    const detail = violatedCohorts
      .map((c) => `${c} (${beforeCounts[c]} -> ${afterCounts[c]}, min ${FOR_YOU_MIN_COHORT_COUNT})`)
      .join(', ');
    return req.reject(
      400,
      `Batch rejected: post-change For-You cohort coverage drops below minimum (${FOR_YOU_MIN_COHORT_COUNT}): ${detail}`
    );
  }

  if (!dryRun) {
    for (const m of plannedMutations) {
      if (m.type === 'insert') {
        await tx.run(
          INSERT.into(HomepageForYouCandidates).entries({
            ...m.afterSnap,
            linkStatus: 'UNKNOWN',
            modifiedBy: initiator,
          })
        );
      } else if (m.type === 'update') {
        await tx.run(
          UPDATE(HomepageForYouCandidates).set(m.patch).where({ ID: m.id })
        );
      }
    }

    await emitCurationAudit(req, serviceCtx, 'admin.curate_for_you_candidates', {
      tool: 'curate_for_you_candidates',
      initiator,
      summary,
      cohortCounts: afterCounts,
      diffCount: diffs.length,
    });
    await triggerCatalogRebuild(req, serviceCtx, 'mcp:curate_for_you_candidates');
  }

  return { dryRun, summary, diffs };
}

// ─────────────────────────────────────────────────────────────────────────────
// C. curate_missions_and_groups
// ─────────────────────────────────────────────────────────────────────────────

const MISSION_GROUP_SNAPSHOT_FIELDS = [
  'ID', 'kind', 'legacyId', 'slug', 'title', 'description',
  'primaryTag', 'primaryTagRef_ID', 'experienceTag', 'missionType',
  'published', 'status', 'items',
];

async function loadMissionOrGroupHierarchy(tx, kind, entityRow) {
  const { CompletionPaths, CompletionPathItems, GroupPathItems, Tutorials, Groups } =
    cds.entities(NS);
  if (!entityRow) return [];

  if (kind === 'GROUP') {
    const rows = await tx.run(
      SELECT.from(GroupPathItems)
        .where({ group_ID: entityRow.ID })
        .orderBy('itemOrder asc')
    );
    if (!rows.length) return [];
    const tutIds = [...new Set(rows.map((r) => r.tutorial_ID).filter(Boolean))];
    const tuts = tutIds.length
      ? await tx.run(
          SELECT.from(Tutorials)
            .columns('ID', 'slug', 'legacyId', 'title')
            .where({ ID: { in: tutIds } })
        )
      : [];
    const tutById = new Map(tuts.map((t) => [t.ID, t]));
    return rows.map((r, idx) => {
      const t = tutById.get(r.tutorial_ID);
      return {
        slug: t?.slug ?? null,
        taskType: 'TUTORIAL',
        taskLegacyId: t?.legacyId ?? null,
        itemOrder: r.itemOrder ?? (idx + 1) * 10,
      };
    });
  }

  // MISSION
  const paths = await tx.run(
    SELECT.from(CompletionPaths)
      .where({ mission_ID: entityRow.ID })
      .orderBy('pathOrder asc')
  );
  if (!paths.length) return [];
  const pathIds = paths.map((p) => p.ID);
  const cpiRows = await tx.run(
    SELECT.from(CompletionPathItems)
      .where({ path_ID: { in: pathIds } })
      .orderBy('itemOrder asc')
  );
  if (!cpiRows.length) return [];

  const tutIds = [...new Set(cpiRows.map((r) => r.tutorial_ID).filter(Boolean))];
  const grpIds = [...new Set(cpiRows.map((r) => r.group_ID).filter(Boolean))];
  const legacyIds = [...new Set(cpiRows.map((r) => r.taskLegacyId).filter((v) => v != null))];

  const tutsById = tutIds.length
    ? await tx.run(
        SELECT.from(Tutorials)
          .columns('ID', 'slug', 'legacyId', 'title')
          .where({ ID: { in: tutIds } })
      )
    : [];
  const tutsByLegacy = legacyIds.length
    ? await tx.run(
        SELECT.from(Tutorials)
          .columns('ID', 'slug', 'legacyId', 'title')
          .where({ legacyId: { in: legacyIds } })
      )
    : [];
  const tuts = [...tutsById, ...tutsByLegacy];

  const grpsById = grpIds.length
    ? await tx.run(
        SELECT.from(Groups)
          .columns('ID', 'slug', 'legacyId', 'title')
          .where({ ID: { in: grpIds } })
      )
    : [];
  const grpsByLegacy = legacyIds.length
    ? await tx.run(
        SELECT.from(Groups)
          .columns('ID', 'slug', 'legacyId', 'title')
          .where({ legacyId: { in: legacyIds } })
      )
    : [];
  const grps = [...grpsById, ...grpsByLegacy];

  const tutById = new Map(tuts.map((t) => [t.ID, t]));
  const tutByLegacy = new Map(tuts.filter((t) => t.legacyId != null).map((t) => [t.legacyId, t]));
  const grpById = new Map(grps.map((g) => [g.ID, g]));
  const grpByLegacy = new Map(grps.filter((g) => g.legacyId != null).map((g) => [g.legacyId, g]));

  return cpiRows.map((r, idx) => {
    const taskType = r.taskType || 'TUTORIAL';
    if (taskType === 'GROUP') {
      const g = grpById.get(r.group_ID) || grpByLegacy.get(r.taskLegacyId);
      return {
        slug: g?.slug ?? null,
        taskType: 'GROUP',
        taskLegacyId: r.taskLegacyId ?? g?.legacyId ?? null,
        itemOrder: r.itemOrder ?? (idx + 1) * 10,
      };
    }
    const t = tutById.get(r.tutorial_ID) || tutByLegacy.get(r.taskLegacyId);
    return {
      slug: t?.slug ?? null,
      taskType,
      taskLegacyId: r.taskLegacyId ?? t?.legacyId ?? null,
      itemOrder: r.itemOrder ?? (idx + 1) * 10,
    };
  });
}

async function resolveHierarchyInputs(tx, parentKind, parentEntity, rawItems, opPrefix) {
  const { Tutorials, Groups } = cds.entities(NS);
  const resolved = [];

  for (let j = 0; j < (rawItems || []).length; j++) {
    const raw = rawItems[j];
    let slug = null;
    let legacyId = null;
    let requestedType = null;

    if (typeof raw === 'string') {
      if (/^\d+$/.test(raw.trim())) {
        legacyId = Number(raw.trim());
      } else {
        slug = raw.trim().toLowerCase();
      }
    } else if (typeof raw === 'number') {
      legacyId = raw;
    } else if (raw && typeof raw === 'object') {
      if (raw.slug) slug = String(raw.slug).trim().toLowerCase();
      if (raw.legacyId != null) legacyId = Number(raw.legacyId);
      if (raw.taskLegacyId != null && legacyId == null) legacyId = Number(raw.taskLegacyId);
      if (raw.taskType) requestedType = String(raw.taskType).toUpperCase();
    }

    if (!slug && legacyId == null) {
      throw Object.assign(
        new Error(`${opPrefix}.items[${j}]: each item must specify slug or legacyId`),
        { code: 400 }
      );
    }

    if (parentKind === 'GROUP') {
      if (requestedType && requestedType !== 'TUTORIAL') {
        throw Object.assign(
          new Error(`${opPrefix}.items[${j}]: Groups can only contain TUTORIAL items (got ${requestedType})`),
          { code: 400 }
        );
      }
      const tut = slug
        ? await tx.run(SELECT.one.from(Tutorials).columns('ID', 'slug', 'legacyId').where({ slug: slug.toLowerCase() }))
        : await tx.run(SELECT.one.from(Tutorials).columns('ID', 'slug', 'legacyId').where({ legacyId }));
      if (!tut) {
        throw Object.assign(
          new Error(`${opPrefix}.items[${j}]: Tutorial not found for ${slug || legacyId}`),
          { code: 400 }
        );
      }
      resolved.push({
        ID: tut.ID,
        slug: tut.slug,
        taskType: 'TUTORIAL',
        taskLegacyId: tut.legacyId ?? null,
      });
    } else {
      // MISSION: can contain TUTORIAL or GROUP
      if (requestedType === 'GROUP') {
        const grp = slug
          ? await tx.run(SELECT.one.from(Groups).columns('ID', 'slug', 'legacyId').where({ slug: slug.toLowerCase() }))
          : await tx.run(SELECT.one.from(Groups).columns('ID', 'slug', 'legacyId').where({ legacyId }));
        if (!grp) {
          throw Object.assign(
            new Error(`${opPrefix}.items[${j}]: Group not found for ${slug || legacyId}`),
            { code: 400 }
          );
        }
        resolved.push({
          ID: grp.ID,
          slug: grp.slug,
          taskType: 'GROUP',
          taskLegacyId: grp.legacyId ?? null,
        });
      } else {
        let tut = slug
          ? await tx.run(SELECT.one.from(Tutorials).columns('ID', 'slug', 'legacyId').where({ slug: slug.toLowerCase() }))
          : await tx.run(SELECT.one.from(Tutorials).columns('ID', 'slug', 'legacyId').where({ legacyId }));
        if (tut) {
          resolved.push({
            ID: tut.ID,
            slug: tut.slug,
            taskType: 'TUTORIAL',
            taskLegacyId: tut.legacyId ?? null,
          });
          continue;
        }
        // Fallback: check Groups if not explicitly constrained to TUTORIAL
        if (!requestedType) {
          const grp = slug
            ? await tx.run(SELECT.one.from(Groups).columns('ID', 'slug', 'legacyId').where({ slug: slug.toLowerCase() }))
            : await tx.run(SELECT.one.from(Groups).columns('ID', 'slug', 'legacyId').where({ legacyId }));
          if (grp) {
            resolved.push({
              ID: grp.ID,
              slug: grp.slug,
              taskType: 'GROUP',
              taskLegacyId: grp.legacyId ?? null,
            });
            continue;
          }
        }
        throw Object.assign(
          new Error(`${opPrefix}.items[${j}]: Tutorial/Group not found for ${slug || legacyId}`),
          { code: 400 }
        );
      }
    }
  }

  // Deduplicate while preserving order & assign sequence numbering (10, 20, 30...)
  const seen = new Set();
  const deduped = [];
  for (const r of resolved) {
    const key = `${r.taskType}:${r.ID || r.slug || r.taskLegacyId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (parentEntity && r.slug && parentEntity.slug && r.slug === parentEntity.slug && r.taskType === parentKind) {
      throw Object.assign(
        new Error(`${opPrefix}: self-referential cycle detected for ${r.slug}`),
        { code: 400 }
      );
    }
    deduped.push({
      ...r,
      itemOrder: (deduped.length + 1) * 10,
    });
  }
  return deduped;
}

async function resolvePrimaryTag(tx, primaryTag, primaryTagRef_ID, opPrefix) {
  const { Tags } = cds.entities(NS);
  if (primaryTagRef_ID) {
    const row = await tx.run(SELECT.one.from(Tags).where({ ID: primaryTagRef_ID }));
    if (!row) {
      throw Object.assign(
        new Error(`${opPrefix}: primaryTagRef_ID '${primaryTagRef_ID}' does not exist in Tags`),
        { code: 400 }
      );
    }
    return {
      primaryTag: primaryTag ?? row.titlePath ?? row.name,
      primaryTagRef_ID: row.ID,
    };
  }
  if (!primaryTag) return { primaryTag: undefined, primaryTagRef_ID: undefined };

  const allTags = await tx.run(SELECT.from(Tags).columns('ID', 'name', 'label', 'titlePath'));
  const needle = String(primaryTag).trim().toLowerCase();
  const match = allTags.find((t) => {
    if (t.ID && String(t.ID).toLowerCase() === needle) return true;
    if (t.name && String(t.name).toLowerCase() === needle) return true;
    if (t.label && String(t.label).toLowerCase() === needle) return true;
    if (t.titlePath && String(t.titlePath).toLowerCase() === needle) return true;
    if (t.titlePath && titlePathToMdFormat(t.titlePath) === needle) return true;
    return false;
  });

  return {
    primaryTag: String(primaryTag).trim(),
    primaryTagRef_ID: match?.ID ?? null,
  };
}

function toMissionOrGroupSnapshot(kind, row, hierarchyItems) {
  if (!row) return null;
  return {
    ID: row.ID,
    kind,
    legacyId: row.legacyId ?? null,
    slug: row.slug ?? null,
    title: row.title ?? null,
    description: row.description ?? null,
    primaryTag: row.primaryTag ?? null,
    primaryTagRef_ID: row.primaryTagRef_ID ?? null,
    experienceTag: row.experienceTag ?? null,
    ...(kind === 'MISSION' ? { missionType: row.missionType ?? 'SEQUENTIAL' } : {}),
    published: Boolean(row.published),
    status: row.status ?? 'ACTIVE',
    items: (hierarchyItems || []).map((it, idx) => ({
      slug: it.slug,
      taskType: it.taskType || 'TUTORIAL',
      taskLegacyId: it.taskLegacyId ?? null,
      itemOrder: it.itemOrder ?? (idx + 1) * 10,
    })),
  };
}

async function persistMissionOrGroupHierarchy(tx, kind, parentRow, itemsWithIds) {
  const { CompletionPaths, CompletionPathItems, GroupPathItems } = cds.entities(NS);

  if (kind === 'GROUP') {
    await tx.run(DELETE.from(GroupPathItems).where({ group_ID: parentRow.ID }));
    if (itemsWithIds.length > 0) {
      const entries = [];
      for (let idx = 0; idx < itemsWithIds.length; idx++) {
        const it = itemsWithIds[idx];
        const legacyId = await getNextLegacyId('GroupPathItems', tx);
        entries.push({
          ID: randomUUID(),
          legacyId,
          group_ID: parentRow.ID,
          tutorial_ID: it.ID,
          itemOrder: (idx + 1) * 10,
        });
      }
      await tx.run(INSERT.into(GroupPathItems).entries(entries));
    }
    return;
  }

  // MISSION
  let paths = await tx.run(
    SELECT.from(CompletionPaths)
      .where({ mission_ID: parentRow.ID })
      .orderBy('pathOrder asc')
  );
  let primaryPath = paths[0];
  if (!primaryPath) {
    const pathId = randomUUID();
    const pathLegacyId = await getNextLegacyId('CompletionPaths', tx);
    primaryPath = {
      ID: pathId,
      legacyId: pathLegacyId,
      mission_ID: parentRow.ID,
      name: parentRow.title || 'Default',
      slug: `${parentRow.slug || parentRow.ID}-default`,
      pathOrder: 10,
    };
    await tx.run(INSERT.into(CompletionPaths).entries(primaryPath));
  }

  const allPathIds = paths.length ? paths.map((p) => p.ID) : [primaryPath.ID];
  await tx.run(DELETE.from(CompletionPathItems).where({ path_ID: { in: allPathIds } }));

  if (itemsWithIds.length > 0) {
    const entries = [];
    for (let idx = 0; idx < itemsWithIds.length; idx++) {
      const it = itemsWithIds[idx];
      const legacyId = await getNextLegacyId('CompletionPathItems', tx);
      entries.push({
        ID: randomUUID(),
        legacyId,
        path_ID: primaryPath.ID,
        taskType: it.taskType || 'TUTORIAL',
        taskLegacyId: it.taskLegacyId ?? null,
        tutorial_ID: (it.taskType || 'TUTORIAL') === 'TUTORIAL' ? it.ID : null,
        group_ID: it.taskType === 'GROUP' ? it.ID : null,
        itemOrder: (idx + 1) * 10,
      });
    }
    await tx.run(INSERT.into(CompletionPathItems).entries(entries));
  }
}

export async function handleCurateMissionsAndGroups(req, serviceCtx = {}) {
  const ops = req.data?.ops;
  const dryRun = req.data?.dryRun !== false;

  if (!Array.isArray(ops) || ops.length === 0) {
    return req.reject(400, 'ops must be a non-empty array');
  }

  const { Missions, Groups, MissionTags, GroupTags } = cds.entities(NS);
  const tx = getTxRunner(req);
  const initiator = resolveInitiator(req);

  const summary = {
    total: ops.length,
    inserted: 0,
    updated: 0,
    deactivated: 0,
    unchanged: 0,
    warnings: 0,
  };
  const diffs = [];

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    const prefix = `ops[${i}]`;
    if (!item || typeof item !== 'object') {
      return req.reject(400, `${prefix}: must be an object`);
    }
    const validOps = ['create', 'patchMetadata', 'setHierarchy', 'addItems', 'removeItems'];
    if (!validOps.includes(item.op)) {
      return req.reject(400, `${prefix}.op: must be one of ${validOps.join(', ')}`);
    }

    const kind = String(item.kind || 'MISSION').toUpperCase();
    if (kind !== 'MISSION' && kind !== 'GROUP') {
      return req.reject(400, `${prefix}.kind: must be 'MISSION' or 'GROUP'`);
    }

    const expVal = item.experienceTag ?? item.experience;
    if (expVal !== undefined && expVal !== null && !VALID_EXPERIENCE.has(expVal)) {
      return req.reject(400, `${prefix}.experience: invalid ExperienceLevel '${expVal}'`);
    }
    if (item.status !== undefined && item.status !== null && !VALID_TASK_STATUS.has(item.status)) {
      return req.reject(400, `${prefix}.status: invalid TaskStatus '${item.status}'`);
    }
    if (kind === 'MISSION' && item.missionType !== undefined && item.missionType !== null && !VALID_MISSION_TYPES.has(item.missionType)) {
      return req.reject(400, `${prefix}.missionType: invalid MissionType '${item.missionType}'`);
    }

    const Entity = kind === 'MISSION' ? Missions : Groups;
    const entityName = kind === 'MISSION' ? 'Missions' : 'Groups';

    let existing = null;
    if (item.ID) {
      existing = await tx.run(SELECT.one.from(Entity).where({ ID: item.ID }));
    }
    if (!existing && item.slug) {
      existing = await tx.run(
        SELECT.one.from(Entity).where({ slug: String(item.slug).trim().toLowerCase() })
      );
    }
    if (!existing && item.legacyId != null) {
      existing = await tx.run(SELECT.one.from(Entity).where({ legacyId: Number(item.legacyId) }));
    }

    if (item.op !== 'create' && !existing) {
      return req.reject(
        404,
        `${prefix}: ${kind} not found for ${item.ID || item.slug || item.legacyId}`
      );
    }

    // Draft-lock guardrail: refuse with 409 Conflict if an active Fiori draft exists
    if (existing) {
      const locked = await hasActiveDraftForId(tx, this, entityName, existing.ID);
      if (locked) {
        return req.reject(
          409,
          `${prefix}: Active draft exists in ${entityName}.drafts for ${existing.slug || existing.ID}. Discard or activate the draft in /admin-ui/ first.`
        );
      }
    }

    let tagResolution = { primaryTag: undefined, primaryTagRef_ID: undefined };
    try {
      if (item.primaryTag !== undefined || item.primaryTagRef_ID !== undefined) {
        tagResolution = await resolvePrimaryTag(
          tx,
          item.primaryTag,
          item.primaryTagRef_ID,
          prefix
        );
      }
    } catch (err) {
      return req.reject(err.code || 400, err.message);
    }

    const beforeHierarchy = existing
      ? await loadMissionOrGroupHierarchy(tx, kind, existing)
      : [];
    const beforeSnap = existing
      ? toMissionOrGroupSnapshot(kind, existing, beforeHierarchy)
      : null;

    if (item.op === 'create') {
      if (!item.title) {
        return req.reject(400, `${prefix}: create requires title`);
      }
      const existingRows = await tx.run(
        SELECT.from(Entity).columns('ID', 'slug').where({ slug: { '!=': null } })
      );
      const takenSlugs = new Set(existingRows.map((r) => r.slug).filter(Boolean));
      const baseSlug = item.slug ? String(item.slug).trim().toLowerCase() : slugify(item.title);
      const finalSlug = ensureUniqueSlug(baseSlug, takenSlugs, null);

      let resolvedItems = [];
      const createItemsInput = item.items ?? item.itemSlugs;
      try {
        if (Array.isArray(createItemsInput) && createItemsInput.length > 0) {
          resolvedItems = await resolveHierarchyInputs(
            tx,
            kind,
            { slug: finalSlug },
            createItemsInput,
            prefix
          );
        }
      } catch (err) {
        return req.reject(err.code || 400, err.message);
      }

      const newId = item.ID || randomUUID();
      const newLegacyId =
        item.legacyId != null
          ? Number(item.legacyId)
          : !dryRun
            ? await getNextLegacyId(entityName, tx)
            : null;

      const newRow = {
        ID: newId,
        legacyId: newLegacyId,
        slug: finalSlug,
        title: item.title,
        description: item.description ?? null,
        primaryTag: tagResolution.primaryTag ?? null,
        primaryTagRef_ID: tagResolution.primaryTagRef_ID ?? null,
        experienceTag: expVal ?? 'beginner',
        ...(kind === 'MISSION' ? { missionType: item.missionType ?? 'SEQUENTIAL' } : {}),
        published: item.published ?? false,
        status: item.status ?? 'ACTIVE',
      };

      const afterSnap = toMissionOrGroupSnapshot(kind, newRow, resolvedItems);

      if (!dryRun) {
        await tx.run(
          INSERT.into(Entity).entries({
            ...newRow,
            modifiedBy: initiator,
          })
        );
        if (tagResolution.primaryTagRef_ID) {
          const TagLink = kind === 'MISSION' ? MissionTags : GroupTags;
          const fk = kind === 'MISSION' ? 'mission_ID' : 'group_ID';
          await tx.run(
            INSERT.into(TagLink).entries({
              ID: randomUUID(),
              [fk]: newId,
              tag_ID: tagResolution.primaryTagRef_ID,
            })
          );
        }
        if (resolvedItems.length > 0) {
          await persistMissionOrGroupHierarchy(tx, kind, newRow, resolvedItems);
        }
      }

      summary.inserted++;
      diffs.push({
        id: newId,
        key: `${kind}:${finalSlug}`,
        op: item.op,
        changedFields: computeChangedFields(beforeSnap, afterSnap, MISSION_GROUP_SNAPSHOT_FIELDS),
        before: beforeSnap,
        after: afterSnap,
        humanEditedWarning: false,
        warningReason: null,
      });
      continue;
    }

    // Existing row operations: patchMetadata, setHierarchy, addItems, removeItems
    const updatedRow = { ...existing };
    let nextItems = beforeHierarchy.map((it) => ({ ...it }));
    let resolvedWithIds = null;

    if (item.op === 'patchMetadata') {
      if (item.title !== undefined) updatedRow.title = item.title;
      if (item.description !== undefined) updatedRow.description = item.description;
      if (tagResolution.primaryTag !== undefined) updatedRow.primaryTag = tagResolution.primaryTag;
      if (tagResolution.primaryTagRef_ID !== undefined) {
        updatedRow.primaryTagRef_ID = tagResolution.primaryTagRef_ID;
      }
      if (expVal !== undefined) updatedRow.experienceTag = expVal;
      if (kind === 'MISSION' && item.missionType !== undefined) {
        updatedRow.missionType = item.missionType;
      }
      if (item.published !== undefined) updatedRow.published = Boolean(item.published);
      if (item.status !== undefined) updatedRow.status = item.status;
    } else if (item.op === 'setHierarchy') {
      const rawHierarchy = item.items ?? item.itemSlugs;
      if (!Array.isArray(rawHierarchy)) {
        return req.reject(400, `${prefix}: setHierarchy requires an items array`);
      }
      try {
        resolvedWithIds = await resolveHierarchyInputs(tx, kind, existing, rawHierarchy, prefix);
      } catch (err) {
        return req.reject(err.code || 400, err.message);
      }
      nextItems = resolvedWithIds;
    } else if (item.op === 'addItems') {
      const rawAdd = item.items ?? item.itemSlugs;
      if (!Array.isArray(rawAdd) || rawAdd.length === 0) {
        return req.reject(400, `${prefix}: addItems requires a non-empty items array`);
      }
      const combinedInputs = [
        ...beforeHierarchy.map((it) => ({
          slug: it.slug,
          legacyId: it.taskLegacyId,
          taskType: it.taskType,
        })),
        ...rawAdd,
      ];
      try {
        resolvedWithIds = await resolveHierarchyInputs(tx, kind, existing, combinedInputs, prefix);
      } catch (err) {
        return req.reject(err.code || 400, err.message);
      }
      nextItems = resolvedWithIds;
    } else if (item.op === 'removeItems') {
      const rawRemove = item.items ?? item.itemSlugs;
      if (!Array.isArray(rawRemove) || rawRemove.length === 0) {
        return req.reject(400, `${prefix}: removeItems requires a non-empty items array`);
      }
      const removeSlugs = new Set();
      const removeLegacyIds = new Set();
      for (const rem of rawRemove) {
        if (typeof rem === 'string') {
          if (/^\d+$/.test(rem.trim())) removeLegacyIds.add(Number(rem.trim()));
          else removeSlugs.add(rem.trim().toLowerCase());
        } else if (typeof rem === 'number') {
          removeLegacyIds.add(rem);
        } else if (rem && typeof rem === 'object') {
          if (rem.slug) removeSlugs.add(String(rem.slug).trim().toLowerCase());
          if (rem.legacyId != null) removeLegacyIds.add(Number(rem.legacyId));
          if (rem.taskLegacyId != null) removeLegacyIds.add(Number(rem.taskLegacyId));
        }
      }
      const remainingInputs = beforeHierarchy
        .filter(
          (it) =>
            !(it.slug && removeSlugs.has(it.slug.toLowerCase())) &&
            !(it.taskLegacyId != null && removeLegacyIds.has(it.taskLegacyId))
        )
        .map((it) => ({
          slug: it.slug,
          legacyId: it.taskLegacyId,
          taskType: it.taskType,
        }));
      try {
        resolvedWithIds = await resolveHierarchyInputs(tx, kind, existing, remainingInputs, prefix);
      } catch (err) {
        return req.reject(err.code || 400, err.message);
      }
      nextItems = resolvedWithIds;
    }

    const afterSnap = toMissionOrGroupSnapshot(kind, updatedRow, nextItems);
    const changedFields = computeChangedFields(beforeSnap, afterSnap, MISSION_GROUP_SNAPSHOT_FIELDS);

    if (changedFields.length === 0) {
      summary.unchanged++;
    } else {
      if (!dryRun) {
        if (item.op === 'patchMetadata') {
          const metaPatch = { modifiedBy: initiator };
          for (const f of [
            'title', 'description', 'primaryTag', 'primaryTagRef_ID',
            'experienceTag', 'missionType', 'published', 'status',
          ]) {
            if (changedFields.includes(f)) metaPatch[f] = afterSnap[f];
          }
          await tx.run(UPDATE(Entity).set(metaPatch).where({ ID: existing.ID }));
          if (changedFields.includes('primaryTagRef_ID') && afterSnap.primaryTagRef_ID) {
            const TagLink = kind === 'MISSION' ? MissionTags : GroupTags;
            const fk = kind === 'MISSION' ? 'mission_ID' : 'group_ID';
            const hasLink = await tx.run(
              SELECT.one
                .from(TagLink)
                .where({ [fk]: existing.ID, tag_ID: afterSnap.primaryTagRef_ID })
            );
            if (!hasLink) {
              await tx.run(
                INSERT.into(TagLink).entries({
                  ID: randomUUID(),
                  [fk]: existing.ID,
                  tag_ID: afterSnap.primaryTagRef_ID,
                })
              );
            }
          }
        } else if (resolvedWithIds !== null) {
          await persistMissionOrGroupHierarchy(tx, kind, existing, resolvedWithIds);
          await tx.run(
            UPDATE(Entity).set({ modifiedBy: initiator }).where({ ID: existing.ID })
          );
        }
      }
      if (afterSnap.status === 'INACTIVE' && beforeSnap.status !== 'INACTIVE') {
        summary.deactivated++;
      } else {
        summary.updated++;
      }
    }

    diffs.push({
      id: existing.ID,
      key: `${kind}:${existing.slug || existing.ID}`,
      op: item.op,
      changedFields,
      before: beforeSnap,
      after: afterSnap,
      humanEditedWarning: false,
      warningReason: null,
    });
  }

  if (!dryRun) {
    await emitCurationAudit(req, serviceCtx, 'admin.curate_missions_and_groups', {
      tool: 'curate_missions_and_groups',
      initiator,
      summary,
      diffCount: diffs.length,
    });
    await triggerCatalogRebuild(req, serviceCtx, 'mcp:curate_missions_and_groups');
  }

  return { dryRun, summary, diffs };
}

// ─────────────────────────────────────────────────────────────────────────────
// D. curate_concepts
// ─────────────────────────────────────────────────────────────────────────────

const CONCEPT_SNAPSHOT_FIELDS = [
  'ID', 'slug', 'name', 'description', 'descriptionStatus',
  'status', 'publishedAt', 'publishedBy',
];

function toConceptSnapshot(row) {
  if (!row) return null;
  return {
    ID: row.ID,
    slug: row.slug,
    name: row.name ?? null,
    description: row.description ?? null,
    descriptionStatus: row.descriptionStatus ?? null,
    status: row.status ?? 'ACTIVE',
    publishedAt: row.publishedAt ?? null,
    publishedBy: row.publishedBy ?? null,
  };
}

function validateConceptItem(item, idx) {
  const prefix = `ops[${idx}]`;
  if (!item || typeof item !== 'object') return `${prefix}: must be an object`;
  const validOps = ['upsert', 'patch', 'publish', 'unpublish', 'retire'];
  if (!validOps.includes(item.op)) {
    return `${prefix}.op: must be one of ${validOps.join(', ')}`;
  }
  if (!item.slug || typeof item.slug !== 'string') {
    return `${prefix}.slug: required string`;
  }
  if (item.slug.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug)) {
    return `${prefix}.slug: must be lowercase kebab-case and <= 80 characters (got '${item.slug}')`;
  }
  if (item.name !== undefined && item.name !== null) {
    if (typeof item.name !== 'string' || item.name.trim().length === 0 || item.name.length > 120) {
      return `${prefix}.name: must be 1..120 characters`;
    }
  }
  if (item.description !== undefined && item.description !== null) {
    if (typeof item.description !== 'string' || item.description.length < 20 || item.description.length > 500) {
      return `${prefix}.description: must be 20..500 characters (got ${String(item.description).length})`;
    }
  }
  if (item.status !== undefined && item.status !== null && !VALID_CONCEPT_STATUS.has(item.status)) {
    return `${prefix}.status: invalid concept status '${item.status}'`;
  }
  return null;
}

export async function handleCurateConcepts(req, serviceCtx = {}) {
  const ops = req.data?.ops;
  const dryRun = req.data?.dryRun !== false;
  const allowOverwriteReviewed = req.data?.allowOverwriteReviewed === true;

  if (!Array.isArray(ops) || ops.length === 0) {
    return req.reject(400, 'ops must be a non-empty array');
  }

  for (let i = 0; i < ops.length; i++) {
    const errMsg = validateConceptItem(ops[i], i);
    if (errMsg) return req.reject(400, errMsg);
  }

  const { Concepts } = cds.entities(NS);
  const tx = getTxRunner(req);
  const initiator = resolveInitiator(req);
  const nowIso = new Date().toISOString();

  const summary = {
    total: ops.length,
    inserted: 0,
    updated: 0,
    deactivated: 0,
    unchanged: 0,
    warnings: 0,
  };
  const diffs = [];

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    const existing = await tx.run(
      SELECT.one
        .from(Concepts)
        .columns(
          'ID', 'slug', 'name', 'description', 'descriptionStatus',
          'descriptionReviewedAt', 'descriptionReviewedBy',
          'status', 'publishedAt', 'publishedBy'
        )
        .where({ slug: item.slug.toLowerCase() })
    );

    if (item.op !== 'upsert' && !existing) {
      return req.reject(404, `ops[${i}]: Concept not found for slug '${item.slug}'`);
    }

    const beforeSnap = toConceptSnapshot(existing);
    let afterSnap;
    let humanEditedWarning = false;
    let warningReason = null;

    if (!existing) {
      if (!item.name || !item.description) {
        return req.reject(
          400,
          `ops[${i}]: upsert of new Concept '${item.slug}' requires name and description (20..500 chars)`
        );
      }
      const newId = item.ID || randomUUID();
      const shouldPublish = item.publish !== false;
      afterSnap = toConceptSnapshot({
        ID: newId,
        slug: item.slug,
        name: item.name,
        description: item.description,
        descriptionStatus: item.descriptionStatus || 'APPROVED',
        status: item.status || 'ACTIVE',
        publishedAt: shouldPublish ? nowIso : null,
        publishedBy: shouldPublish ? initiator : null,
      });

      if (!dryRun) {
        await tx.run(
          INSERT.into(Concepts).entries({
            ...afterSnap,
            descriptionReviewedAt: afterSnap.descriptionStatus === 'APPROVED' ? nowIso : null,
            descriptionReviewedBy: afterSnap.descriptionStatus === 'APPROVED' ? initiator : null,
            extractionCount: 0,
            firstSeenAt: nowIso,
            lastSeenAt: nowIso,
            modifiedBy: initiator,
          })
        );
      }
      summary.inserted++;
    } else if (item.op === 'publish') {
      afterSnap = {
        ...beforeSnap,
        status: 'ACTIVE',
        publishedAt: beforeSnap.publishedAt || nowIso,
        publishedBy: beforeSnap.publishedBy || initiator,
      };
      const changed = computeChangedFields(beforeSnap, afterSnap, CONCEPT_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          await tx.run(
            UPDATE(Concepts)
              .set({
                status: 'ACTIVE',
                publishedAt: afterSnap.publishedAt,
                publishedBy: afterSnap.publishedBy,
                modifiedBy: initiator,
              })
              .where({ ID: existing.ID })
          );
        }
        summary.updated++;
      }
    } else if (item.op === 'unpublish') {
      afterSnap = {
        ...beforeSnap,
        publishedAt: null,
        publishedBy: null,
      };
      const changed = computeChangedFields(beforeSnap, afterSnap, CONCEPT_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          await tx.run(
            UPDATE(Concepts)
              .set({ publishedAt: null, publishedBy: null, modifiedBy: initiator })
              .where({ ID: existing.ID })
          );
        }
        summary.updated++;
      }
    } else if (item.op === 'retire') {
      afterSnap = {
        ...beforeSnap,
        status: 'VETOED',
        publishedAt: null,
      };
      const changed = computeChangedFields(beforeSnap, afterSnap, CONCEPT_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          await tx.run(
            UPDATE(Concepts)
              .set({ status: 'VETOED', publishedAt: null, modifiedBy: initiator })
              .where({ ID: existing.ID })
          );
        }
        summary.deactivated++;
      }
    } else {
      // upsert or patch on existing Concept
      const isReviewed =
        existing.descriptionStatus === 'APPROVED' ||
        existing.descriptionStatus === 'REVIEWED';
      const wantsDescChange =
        item.description !== undefined && item.description !== beforeSnap.description;

      if (isReviewed && !allowOverwriteReviewed && (wantsDescChange || item.descriptionStatus !== undefined)) {
        humanEditedWarning = true;
        summary.warnings++;
        warningReason = `Concept '${item.slug}' has descriptionStatus=${existing.descriptionStatus}; preserved reviewed description. Pass allowOverwriteReviewed: true to overwrite.`;
      }

      afterSnap = {
        ...beforeSnap,
        ...(item.name !== undefined ? { name: item.name } : {}),
        ...(item.status !== undefined ? { status: item.status } : {}),
      };

      if (item.publish === true && !afterSnap.publishedAt) {
        afterSnap.publishedAt = nowIso;
        afterSnap.publishedBy = initiator;
        afterSnap.status = 'ACTIVE';
      } else if (item.publish === false) {
        afterSnap.publishedAt = null;
      }

      if (!isReviewed || allowOverwriteReviewed) {
        if (item.description !== undefined) {
          afterSnap.description = item.description;
          afterSnap.descriptionStatus = item.descriptionStatus || 'APPROVED';
        } else if (item.descriptionStatus !== undefined) {
          afterSnap.descriptionStatus = item.descriptionStatus;
        }
      }

      const changed = computeChangedFields(beforeSnap, afterSnap, CONCEPT_SNAPSHOT_FIELDS);
      if (changed.length === 0) {
        summary.unchanged++;
      } else {
        if (!dryRun) {
          const updatePatch = {};
          for (const f of changed) updatePatch[f] = afterSnap[f];
          if (changed.includes('description') && afterSnap.descriptionStatus === 'APPROVED') {
            updatePatch.descriptionReviewedAt = nowIso;
            updatePatch.descriptionReviewedBy = initiator;
          }
          updatePatch.modifiedBy = initiator;
          await tx.run(UPDATE(Concepts).set(updatePatch).where({ ID: existing.ID }));
        }
        summary.updated++;
      }
    }

    const changedFields = computeChangedFields(beforeSnap, afterSnap, CONCEPT_SNAPSHOT_FIELDS);
    diffs.push({
      id: afterSnap.ID,
      key: afterSnap.slug,
      op: item.op,
      changedFields,
      before: beforeSnap,
      after: afterSnap,
      humanEditedWarning,
      warningReason,
    });
  }

  if (!dryRun) {
    await emitCurationAudit(req, serviceCtx, 'admin.curate_concepts', {
      tool: 'curate_concepts',
      initiator,
      summary,
      diffCount: diffs.length,
    });
    await triggerCatalogRebuild(req, serviceCtx, 'mcp:curate_concepts');
  }

  return { dryRun, summary, diffs };
}

// ─────────────────────────────────────────────────────────────────────────────
// Read-only inspection tools on AdminService MCP
// ─────────────────────────────────────────────────────────────────────────────

export async function handleListHomepageShelves(req) {
  const { HomepageShelves } = cds.entities(NS);
  const { verb, shelf, includeInactive } = req.data || {};
  const where = {};
  if (verb) where.verb = String(verb).toUpperCase();
  if (shelf) where.shelf = String(shelf).toUpperCase();
  if (includeInactive !== true) where.isActive = true;

  const rows = await getTxRunner(req).run(
    SELECT.from(HomepageShelves)
      .where(where)
      .orderBy('verb asc', 'shelf asc', 'sortOrder asc', 'title asc')
  );
  return rows.map(toShelfSnapshot);
}

export async function handleListForYouCandidates(req) {
  const { HomepageForYouCandidates } = cds.entities(NS);
  const { kind, includeInactive } = req.data || {};
  const where = {};
  if (kind) where.kind = String(kind).toLowerCase();
  if (includeInactive !== true) where.active = true;

  const rows = await getTxRunner(req).run(
    SELECT.from(HomepageForYouCandidates)
      .where(where)
      .orderBy('sortOrder asc', 'personaWeight desc', 'title asc')
  );
  return rows.map(toForYouSnapshot);
}

export async function handleGetMissionOrGroupDetail(req) {
  const { Missions, Groups } = cds.entities(NS);
  const tx = getTxRunner(req);
  const rawKind = req.data?.kind ? String(req.data.kind).toUpperCase() : null;
  const slugOrId = req.data?.slugOrId ? String(req.data.slugOrId).trim() : '';

  if (!slugOrId) {
    return req.reject(400, 'slugOrId is required');
  }
  if (rawKind && rawKind !== 'MISSION' && rawKind !== 'GROUP') {
    return req.reject(400, "kind must be 'MISSION' or 'GROUP'");
  }

  const searchOrder = rawKind ? [rawKind] : ['MISSION', 'GROUP'];
  for (const kind of searchOrder) {
    const Entity = kind === 'MISSION' ? Missions : Groups;
    const entityName = kind === 'MISSION' ? 'Missions' : 'Groups';
    let row = await tx.run(SELECT.one.from(Entity).where({ ID: slugOrId }));
    if (!row) {
      row = await tx.run(
        SELECT.one.from(Entity).where({ slug: slugOrId.toLowerCase() })
      );
    }
    if (!row && /^\d+$/.test(slugOrId)) {
      row = await tx.run(
        SELECT.one.from(Entity).where({ legacyId: Number(slugOrId) })
      );
    }
    if (row) {
      const items = await loadMissionOrGroupHierarchy(tx, kind, row);
      const hasActiveDraft = await hasActiveDraftForId(tx, this, entityName, row.ID);
      return {
        ...toMissionOrGroupSnapshot(kind, row, items),
        hasActiveDraft,
      };
    }
  }

  return req.reject(404, `Mission or Group not found for '${slugOrId}'`);
}
