// srv/lib/homepage-layout/layout-service-handlers.js
//
// CAP AdminService RPC handlers for the WYSIWYG Homepage & Content Shelves
// Editor (#3474):
//   1. listHomepageWorkspaces
//   2. getHomepageEditorBundle
//   3. saveHomepageDraft (atomic optimistic concurrency → 409 Conflict)
//   4. validateHomepageLayout (server-side link/slug + dynamic shelf guardrails)
//   5. publishHomepageLayout (two-tier RBAC + blocking guardrails + live BLOB)
//   6. scheduleHomepageLayout / cancelHomepageSchedule
//   7. listHomepageRevisions / getHomepageRevision / rollbackHomepageLayout
//   8. setEditorPublishPolicy (SuperAdmin-only)
//   9. searchCuratableContent
//  10. previewDynamicShelf
//  11. createHomepagePreviewLink / revokeHomepagePreviewLink / listHomepagePreviewLinks
//
// Also exports `guardHomepageConfigAdminPublish` for the mandatory privilege-
// escalation guard on direct HomepageConfig / HomepageConfig.drafts writes.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import cds from '@sap/cds';
import {
  HomepageLayoutDocumentSchema,
  PAGE_SLUGS,
  PAGE_WORKSPACE_BY_SLUG,
  validateHomepageLayoutDocument,
} from './_pkg.js';
import { computeLayoutHash, seedHomepageLayoutWorkspaces } from './seed-homepage-layout.js';
import { resolveCardsForDocument, searchCuratableContent } from './curation-search.js';
import { previewDynamicShelf, resolveDynamicShelvesForDocument } from './dynamic-shelf-resolver.js';
import { publishPageLayout } from './publish-page-layout.js';

const NS = 'com.sap.developers.ims';
const HOMEPAGE_CONFIG_SINGLETON_ID = '00000000-0000-0000-0000-00000000c8ae';
const LOG = cds.log('homepage-layout');

const WORKSPACE_SUMMARY_COLUMNS = [
  'ID',
  'pageSlug',
  'title',
  'status',
  'draftRevision',
  'draftContentHash',
  'draftUpdatedBy',
  'draftUpdatedAt',
  'publishedRevisionNumber',
  'publishedAt',
  'publishedBy',
  'scheduledRevisionNumber',
  'scheduledPublishAt',
  'scheduledUnpublishAt',
  'revertToRevisionNumber',
  'scheduledBy',
  'isSystemSeeded',
];

function isValidPageSlug(pageSlug) {
  return typeof pageSlug === 'string' && Boolean(PAGE_WORKSPACE_BY_SLUG[pageSlug]);
}

function toWorkspaceSummary(row) {
  if (!row) return null;
  return {
    ID: row.ID,
    pageSlug: row.pageSlug,
    title: row.title || PAGE_WORKSPACE_BY_SLUG[row.pageSlug]?.label || row.pageSlug,
    status: row.status || 'DRAFT_ONLY',
    draftRevision: Number(row.draftRevision) || 1,
    draftContentHash: row.draftContentHash || null,
    draftUpdatedBy: row.draftUpdatedBy || null,
    draftUpdatedAt: row.draftUpdatedAt || null,
    publishedRevisionNumber: row.publishedRevisionNumber ?? null,
    publishedAt: row.publishedAt || null,
    publishedBy: row.publishedBy || null,
    scheduledRevisionNumber: row.scheduledRevisionNumber ?? null,
    scheduledPublishAt: row.scheduledPublishAt || null,
    scheduledUnpublishAt: row.scheduledUnpublishAt || null,
    revertToRevisionNumber: row.revertToRevisionNumber ?? null,
    scheduledBy: row.scheduledBy || null,
    isSystemSeeded: Boolean(row.isSystemSeeded),
  };
}

export async function ensureHomepageConfigRow(db = cds.db) {
  const runner = db || (await cds.connect.to('db'));
  const { HomepageConfig } = cds.entities(NS);
  let row = await runner.run(
    SELECT.one.from(HomepageConfig).where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID }),
  );
  if (!row) {
    try {
      await runner.run(
        INSERT.into(HomepageConfig).entries({
          ID: HOMEPAGE_CONFIG_SINGLETON_ID,
          developerNewsPlaylistId: null,
          videoBandEnabled: true,
          eventsBandEnabled: true,
          communityLaneEnabled: true,
          personalizationEnabled: false,
          editorAllowAdminPublish: false,
          layoutEngineEnabled: true,
        }),
      );
    } catch {
      // concurrent insert race
    }
    row = await runner.run(
      SELECT.one.from(HomepageConfig).where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID }),
    );
  }
  return row;
}

export async function loadHomepageEditorCapabilities(req, db = cds.db) {
  const isSuperAdmin = Boolean(req?.user?.is?.('SuperAdmin'));
  const cfg = await ensureHomepageConfigRow(db);
  const editorAllowAdminPublish = Boolean(cfg?.editorAllowAdminPublish);
  const layoutEngineEnabled = cfg?.layoutEngineEnabled !== false;
  return {
    isSuperAdmin,
    editorAllowAdminPublish,
    layoutEngineEnabled,
    canSaveDraft: true,
    canSharePreview: true,
    canPublish: isSuperAdmin || editorAllowAdminPublish,
  };
}

/**
 * Mandatory Privilege-Escalation Guard on `HomepageConfig` / `HomepageConfig.drafts`
 * direct writes (Issue #3474 §1.1).
 * Prevents a standard `Admin` from flipping `editorAllowAdminPublish` via OData PATCH/PUT.
 */
export async function guardHomepageConfigAdminPublish(req) {
  if (!req?.data || !('editorAllowAdminPublish' in req.data)) return;
  if (req.user?.is?.('SuperAdmin')) return;

  const current = await SELECT.one
    .from('com.sap.developers.ims.HomepageConfig')
    .columns('editorAllowAdminPublish')
    .where({ ID: req.data.ID || HOMEPAGE_CONFIG_SINGLETON_ID });
  const persistedVal = Boolean(current?.editorAllowAdminPublish);
  if (Boolean(req.data.editorAllowAdminPublish) === persistedVal) {
    return;
  }
  return req.reject(
    403,
    'Only SuperAdmin can modify HomepageConfig.editorAllowAdminPublish',
  );
}

/**
 * Loads active internal slug sets from HANA/SQLite for server-side
 * `BROKEN_INTERNAL_LINK` resolution.
 */
export async function loadKnownInternalSlugs(db = cds.db) {
  const runner = db || (await cds.connect.to('db'));
  const { Tutorials, Missions, Groups, Concepts } = cds.entities(NS);

  const [tuts, missions, groups, concepts] = await Promise.all([
    Tutorials
      ? runner
          .run(SELECT.from(Tutorials).columns('slug', 'status', 'visibility'))
          .catch(() => [])
      : [],
    Missions
      ? runner
          .run(SELECT.from(Missions).columns('slug', 'status', 'published'))
          .catch(() => [])
      : [],
    Groups
      ? runner
          .run(SELECT.from(Groups).columns('slug', 'status', 'published'))
          .catch(() => [])
      : [],
    Concepts
      ? runner
          .run(SELECT.from(Concepts).columns('slug', 'status', 'publishedAt'))
          .catch(() => [])
      : [],
  ]);

  return {
    tutorials: new Set(
      tuts
        .filter((r) => r?.slug && (!r.status || r.status === 'ACTIVE') && (!r.visibility || r.visibility === 'LISTED'))
        .map((r) => String(r.slug).toLowerCase()),
    ),
    missions: new Set(
      missions
        .filter((r) => r?.slug && (!r.status || r.status === 'ACTIVE') && r.published !== false)
        .map((r) => String(r.slug).toLowerCase()),
    ),
    groups: new Set(
      groups
        .filter((r) => r?.slug && (!r.status || r.status === 'ACTIVE') && r.published !== false)
        .map((r) => String(r.slug).toLowerCase()),
    ),
    concepts: new Set(
      concepts
        .filter((r) => r?.slug && r.status === 'ACTIVE' && r.publishedAt != null)
        .map((r) => String(r.slug).toLowerCase()),
    ),
  };
}

/**
 * Full server-side guardrail validation combining Zod schema, active DB slug
 * resolution, live dynamic shelf counts, and optional schedule window validation.
 */
export async function runServerLayoutValidation(db, doc, options = {}) {
  const runner = db || (await cds.connect.to('db'));
  const [knownInternalSlugs, { dynamicShelfCounts }] = await Promise.all([
    loadKnownInternalSlugs(runner),
    resolveDynamicShelvesForDocument(runner, doc, { now: options.now }),
  ]);

  const result = validateHomepageLayoutDocument(doc, {
    knownInternalSlugs,
    dynamicShelfCounts,
    ...(options.scheduleWindow ? { scheduleWindow: options.scheduleWindow } : {}),
  });

  return {
    ...result,
    resolvedPreviewCounts: dynamicShelfCounts,
  };
}

async function getNextRevisionNumber(runner, workspaceId) {
  const { HomepageLayoutRevisions } = cds.entities(NS);
  const latest = await runner.run(
    SELECT.one
      .from(HomepageLayoutRevisions)
      .columns('revisionNumber')
      .where({ workspace_ID: workspaceId })
      .orderBy({ revisionNumber: 'desc' }),
  );
  return (Number(latest?.revisionNumber) || 0) + 1;
}

async function ensureWorkspacesBootstrapped(runner) {
  const { HomepageLayoutWorkspaces } = cds.entities(NS);
  const countRows = await runner.run(
    SELECT.from(HomepageLayoutWorkspaces).columns('pageSlug'),
  );
  if (countRows.length < PAGE_SLUGS.length) {
    await seedHomepageLayoutWorkspaces(runner);
  }
}

async function emitAudit(auditEvent, action, data) {
  if (typeof auditEvent !== 'function') return;
  try {
    await auditEvent(action, data);
  } catch (err) {
    LOG.warn(`audit emit failed for ${action}: ${err?.message ?? err}`);
  }
}

function parseJsonStrict(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) {
    const err = new Error(`${label} is required and must be a JSON string`);
    err.status = 400;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    const err = new Error(`Malformed ${label}: ${e.message}`);
    err.status = 400;
    throw err;
  }
}

/**
 * Registers all 11 WYSIWYG Homepage Editor action/function groups on `AdminService`.
 *
 * @param {object} srv — AdminService instance
 * @param {{ auditEvent?: Function, scheduleRebuild?: Function }} [ctx]
 */
export function registerHomepageLayoutHandlers(srv, ctx = {}) {
  const { auditEvent, scheduleRebuild } = ctx;

  // ─── 1. listHomepageWorkspaces (NEVER selects draftLayoutJson) ──────────
  srv.on('listHomepageWorkspaces', async () => {
    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces } = cds.entities(NS);
    const rows = await db.run(
      SELECT.from(HomepageLayoutWorkspaces).columns(...WORKSPACE_SUMMARY_COLUMNS),
    );
    const bySlug = new Map(rows.map((r) => [r.pageSlug, toWorkspaceSummary(r)]));
    return PAGE_SLUGS.map((slug) => bySlug.get(slug)).filter(Boolean);
  });

  // ─── 2. getHomepageEditorBundle ─────────────────────────────────────────
  srv.on('getHomepageEditorBundle', async (req) => {
    const pageSlug = req.data?.pageSlug;
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const {
      HomepageLayoutWorkspaces,
      HomepageLayoutRevisions,
      VerbDefinitions,
      ShelfDefinitions,
      HomepageShelves,
    } = cds.entities(NS);

    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    let publishedDocumentJson = null;
    if (ws.publishedRevisionNumber != null) {
      const pubRev = await db.run(
        SELECT.one
          .from(HomepageLayoutRevisions)
          .columns('layoutJson')
          .where({ workspace_ID: ws.ID, revisionNumber: ws.publishedRevisionNumber }),
      );
      publishedDocumentJson = pubRev?.layoutJson || null;
    }

    const draftDoc = ws.draftLayoutJson ? JSON.parse(ws.draftLayoutJson) : null;
    const [
      resolvedCardsMap,
      verbDefinitions,
      shelfDefinitions,
      allShelfRows,
      capabilities,
    ] = await Promise.all([
      draftDoc ? resolveCardsForDocument(db, draftDoc) : {},
      VerbDefinitions
        ? db.run(SELECT.from(VerbDefinitions).orderBy('sortOrder')).catch(() => [])
        : [],
      ShelfDefinitions
        ? db.run(SELECT.from(ShelfDefinitions).orderBy('sortOrder')).catch(() => [])
        : [],
      HomepageShelves
        ? db
            .run(
              SELECT.from(HomepageShelves)
                .where({ isActive: true })
                .orderBy('verb', 'shelf', 'sortOrder'),
            )
            .catch(() => [])
        : [],
      loadHomepageEditorCapabilities(req, db),
    ]);

    return {
      workspace: toWorkspaceSummary(ws),
      draftDocumentJson: ws.draftLayoutJson || '{}',
      publishedDocumentJson,
      resolvedCardsMapJson: JSON.stringify(resolvedCardsMap),
      verbDefinitionsJson: JSON.stringify(verbDefinitions),
      shelfDefinitionsJson: JSON.stringify(shelfDefinitions),
      allShelfRowsJson: JSON.stringify(allShelfRows),
      capabilities,
    };
  });

  // ─── 3. saveHomepageDraft (atomic optimistic concurrency → 409) ─────────
  srv.on('saveHomepageDraft', async (req) => {
    const {
      pageSlug,
      layoutJson,
      expectedDraftRevision,
      createSnapshot = false,
      commitMessage = '',
    } = req.data || {};

    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    if (!Number.isInteger(expectedDraftRevision) || expectedDraftRevision < 1) {
      return req.reject(400, 'expectedDraftRevision must be a positive integer');
    }

    let parsedRaw;
    try {
      parsedRaw = parseJsonStrict(layoutJson, 'layoutJson');
    } catch (e) {
      return req.reject(e.status || 400, e.message);
    }

    if (parsedRaw?.pageSlug !== pageSlug) {
      return req.reject(
        400,
        `layoutJson.pageSlug ("${parsedRaw?.pageSlug}") does not match workspace "${pageSlug}"`,
      );
    }

    const schemaCheck = HomepageLayoutDocumentSchema.safeParse(parsedRaw);
    if (!schemaCheck.success) {
      return req.reject(
        400,
        `Invalid layout document: ${schemaCheck.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }

    const canonicalJson = JSON.stringify(schemaCheck.data);
    const contentHash = computeLayoutHash(canonicalJson);
    const nowIso = new Date().toISOString();
    const userId = req.user?.id || 'admin';
    const nextDraftRevision = expectedDraftRevision + 1;

    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);

    const ws = await db.run(
      SELECT.one
        .from(HomepageLayoutWorkspaces)
        .columns('ID', 'draftRevision', 'status')
        .where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    // Atomic optimistic-concurrency UPDATE WHERE ID = ? AND draftRevision = ?
    const affected = await db.run(
      UPDATE(HomepageLayoutWorkspaces)
        .set({
          draftRevision: nextDraftRevision,
          draftLayoutJson: canonicalJson,
          draftContentHash: contentHash,
          draftUpdatedBy: userId,
          draftUpdatedAt: nowIso,
        })
        .where({ ID: ws.ID, draftRevision: expectedDraftRevision }),
    );

    if (!affected || affected === 0) {
      const latest = await db.run(
        SELECT.one
          .from(HomepageLayoutWorkspaces)
          .columns('draftRevision', 'draftUpdatedBy', 'draftUpdatedAt')
          .where({ ID: ws.ID }),
      );
      return req.reject(
        409,
        `Conflict: workspace "${pageSlug}" was modified by ${latest?.draftUpdatedBy || 'another editor'} (server draftRevision=${latest?.draftRevision}, expected=${expectedDraftRevision}). Reload latest draft before saving.`,
      );
    }

    let snapshotRevisionNumber = null;
    if (createSnapshot) {
      snapshotRevisionNumber = await getNextRevisionNumber(db, ws.ID);
      await db.run(
        INSERT.into(HomepageLayoutRevisions).entries({
          ID: randomUUID(),
          workspace_ID: ws.ID,
          revisionNumber: snapshotRevisionNumber,
          kind: 'DRAFT_SAVE',
          layoutJson: canonicalJson,
          contentHash,
          commitMessage: String(commitMessage || 'Saved draft snapshot').slice(0, 500),
          sectionCount: schemaCheck.data.sections.length,
        }),
      );
    }

    await emitAudit(auditEvent, 'homepage.layout.draft_saved', {
      user: userId,
      pageSlug,
      draftRevision: nextDraftRevision,
      contentHash,
      snapshotRevisionNumber,
    });

    return {
      pageSlug,
      draftRevision: nextDraftRevision,
      draftContentHash: contentHash,
      draftUpdatedAt: nowIso,
      draftUpdatedBy: userId,
      snapshotRevisionNumber,
    };
  });

  // ─── 4. validateHomepageLayout ──────────────────────────────────────────
  srv.on('validateHomepageLayout', async (req) => {
    const { pageSlug, layoutJson } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    let parsedRaw;
    try {
      parsedRaw = parseJsonStrict(layoutJson, 'layoutJson');
    } catch (e) {
      return req.reject(e.status || 400, e.message);
    }
    const db = await cds.connect.to('db');
    const result = await runServerLayoutValidation(db, parsedRaw);
    return {
      valid: result.valid,
      canPublish: result.canPublish,
      errorCount: result.errorCount,
      warningCount: result.warningCount,
      diagnostics: result.diagnostics.map((d) => ({
        code: d.code,
        severity: d.severity,
        sectionId: d.sectionId || null,
        slotId: d.slotId || null,
        fieldPath: d.fieldPath || '$',
        message: d.message,
      })),
      resolvedPreviewCountsJson: JSON.stringify(result.resolvedPreviewCounts || {}),
    };
  });

  // ─── 5. publishHomepageLayout ───────────────────────────────────────────
  srv.on('publishHomepageLayout', async (req) => {
    const { pageSlug, expectedDraftRevision, commitMessage = '' } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    const caps = await loadHomepageEditorCapabilities(req, db);
    if (!caps.canPublish) {
      return req.reject(
        403,
        'Publishing requires SuperAdmin role (or SuperAdmin must enable HomepageConfig.editorAllowAdminPublish).',
      );
    }

    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    if (
      expectedDraftRevision != null &&
      Number(expectedDraftRevision) !== Number(ws.draftRevision)
    ) {
      return req.reject(
        409,
        `Conflict: workspace "${pageSlug}" draftRevision is ${ws.draftRevision}, expected ${expectedDraftRevision}.`,
      );
    }

    let doc;
    try {
      doc = JSON.parse(ws.draftLayoutJson || '{}');
    } catch {
      return req.reject(400, 'Stored draftLayoutJson is corrupted');
    }

    const validation = await runServerLayoutValidation(db, doc);
    if (!validation.canPublish) {
      const summary = validation.diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => `[${d.code}] ${d.message}`)
        .join(' | ');
      return req.reject(
        400,
        `Publish blocked by ${validation.errorCount} guardrail error(s): ${summary}`,
      );
    }

    const parsedDoc = HomepageLayoutDocumentSchema.parse(doc);
    const canonicalJson = JSON.stringify(parsedDoc);
    const contentHash = computeLayoutHash(canonicalJson);
    const userId = req.user?.id || 'admin';
    const nowIso = new Date().toISOString();
    const revNumber = await getNextRevisionNumber(db, ws.ID);

    await db.run(
      INSERT.into(HomepageLayoutRevisions).entries({
        ID: randomUUID(),
        workspace_ID: ws.ID,
        revisionNumber: revNumber,
        kind: 'PUBLISHED',
        layoutJson: canonicalJson,
        contentHash,
        commitMessage: String(commitMessage || `Published revision #${revNumber}`).slice(0, 500),
        sectionCount: parsedDoc.sections.length,
      }),
    );

    const publishRes = await publishPageLayout(db, parsedDoc, {
      userId,
      revisionNumber: revNumber,
      auditEvent,
      scheduleRebuild,
      auditAction: 'homepage.layout.published',
    });

    await db.run(
      UPDATE(HomepageLayoutWorkspaces)
        .set({
          status: 'PUBLISHED',
          publishedRevisionNumber: revNumber,
          publishedAt: nowIso,
          publishedBy: userId,
          // Clear any superseded pending schedule when publishing immediately
          scheduledRevisionNumber: null,
          scheduledPublishAt: null,
          scheduledUnpublishAt: null,
          revertToRevisionNumber: null,
          scheduledBy: null,
        })
        .where({ ID: ws.ID }),
    );

    return {
      pageSlug,
      pageKey: publishRes.pageKey,
      status: 'PUBLISHED',
      publishedRevisionNumber: revNumber,
      publishedAt: nowIso,
      publishedBy: userId,
      draftRevision: Number(ws.draftRevision),
      contentHash: publishRes.contentHash,
      sizeBytes: publishRes.sizeBytes,
      shelfSyncOps: publishRes.shelfSync?.opsCount ?? 0,
    };
  });

  // ─── 6a. scheduleHomepageLayout ─────────────────────────────────────────
  srv.on('scheduleHomepageLayout', async (req) => {
    const {
      pageSlug,
      expectedDraftRevision,
      publishAt,
      unpublishAt = null,
      commitMessage = '',
    } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    const caps = await loadHomepageEditorCapabilities(req, db);
    if (!caps.canPublish) {
      return req.reject(
        403,
        'Scheduling launches requires SuperAdmin role (or SuperAdmin must enable HomepageConfig.editorAllowAdminPublish).',
      );
    }

    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    if (
      expectedDraftRevision != null &&
      Number(expectedDraftRevision) !== Number(ws.draftRevision)
    ) {
      return req.reject(
        409,
        `Conflict: workspace "${pageSlug}" draftRevision is ${ws.draftRevision}, expected ${expectedDraftRevision}.`,
      );
    }

    const doc = JSON.parse(ws.draftLayoutJson || '{}');
    const validation = await runServerLayoutValidation(db, doc, {
      scheduleWindow: {
        publishAt: publishAt ? new Date(publishAt).toISOString() : '',
        ...(unpublishAt ? { unpublishAt: new Date(unpublishAt).toISOString() } : {}),
      },
    });
    if (!validation.canPublish) {
      const summary = validation.diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => `[${d.code}] ${d.message}`)
        .join(' | ');
      return req.reject(
        400,
        `Schedule blocked by ${validation.errorCount} guardrail error(s): ${summary}`,
      );
    }

    const parsedDoc = HomepageLayoutDocumentSchema.parse(doc);
    const canonicalJson = JSON.stringify(parsedDoc);
    const contentHash = computeLayoutHash(canonicalJson);
    const userId = req.user?.id || 'admin';
    const revNumber = await getNextRevisionNumber(db, ws.ID);
    const pubIso = new Date(publishAt).toISOString();
    const unpubIso = unpublishAt ? new Date(unpublishAt).toISOString() : null;
    const revertTo = ws.publishedRevisionNumber ?? 1;

    await db.run(
      INSERT.into(HomepageLayoutRevisions).entries({
        ID: randomUUID(),
        workspace_ID: ws.ID,
        revisionNumber: revNumber,
        kind: 'SCHEDULED_PUBLISH',
        layoutJson: canonicalJson,
        contentHash,
        commitMessage: String(commitMessage || `Scheduled launch for ${pubIso}`).slice(0, 500),
        sectionCount: parsedDoc.sections.length,
      }),
    );

    await db.run(
      UPDATE(HomepageLayoutWorkspaces)
        .set({
          status: 'SCHEDULED',
          scheduledRevisionNumber: revNumber,
          scheduledPublishAt: pubIso,
          scheduledUnpublishAt: unpubIso,
          revertToRevisionNumber: unpubIso ? revertTo : null,
          scheduledBy: userId,
        })
        .where({ ID: ws.ID }),
    );

    await emitAudit(auditEvent, 'homepage.layout.scheduled', {
      user: userId,
      pageSlug,
      scheduledRevisionNumber: revNumber,
      scheduledPublishAt: pubIso,
      scheduledUnpublishAt: unpubIso,
      revertToRevisionNumber: unpubIso ? revertTo : null,
    });

    return {
      pageSlug,
      status: 'SCHEDULED',
      scheduledRevisionNumber: revNumber,
      scheduledPublishAt: pubIso,
      scheduledUnpublishAt: unpubIso,
      revertToRevisionNumber: unpubIso ? revertTo : null,
      scheduledBy: userId,
    };
  });

  // ─── 6b. cancelHomepageSchedule ─────────────────────────────────────────
  srv.on('cancelHomepageSchedule', async (req) => {
    const pageSlug = req.data?.pageSlug;
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    const caps = await loadHomepageEditorCapabilities(req, db);
    if (!caps.canPublish) {
      return req.reject(
        403,
        'Canceling a scheduled launch requires SuperAdmin role (or Admin publish policy enabled).',
      );
    }

    const { HomepageLayoutWorkspaces } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one
        .from(HomepageLayoutWorkspaces)
        .columns(...WORKSPACE_SUMMARY_COLUMNS)
        .where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    const restoredStatus = ws.publishedRevisionNumber != null ? 'PUBLISHED' : 'DRAFT_ONLY';
    await db.run(
      UPDATE(HomepageLayoutWorkspaces)
        .set({
          status: restoredStatus,
          scheduledRevisionNumber: null,
          scheduledPublishAt: null,
          scheduledUnpublishAt: null,
          revertToRevisionNumber: null,
          scheduledBy: null,
        })
        .where({ ID: ws.ID }),
    );

    await emitAudit(auditEvent, 'homepage.layout.schedule_cancelled', {
      user: req.user?.id || 'admin',
      pageSlug,
    });

    const updated = await db.run(
      SELECT.one
        .from(HomepageLayoutWorkspaces)
        .columns(...WORKSPACE_SUMMARY_COLUMNS)
        .where({ ID: ws.ID }),
    );
    return toWorkspaceSummary(updated);
  });

  // ─── 7a. listHomepageRevisions (NEVER selects layoutJson) ───────────────
  srv.on('listHomepageRevisions', async (req) => {
    const { pageSlug, limit = 50 } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).columns('ID').where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const rows = await db.run(
      SELECT.from(HomepageLayoutRevisions)
        .columns(
          'ID',
          'revisionNumber',
          'kind',
          'contentHash',
          'commitMessage',
          'sectionCount',
          'createdAt',
          'createdBy',
        )
        .where({ workspace_ID: ws.ID })
        .orderBy({ revisionNumber: 'desc' })
        .limit(safeLimit),
    );
    return rows;
  });

  // ─── 7b. getHomepageRevision ────────────────────────────────────────────
  srv.on('getHomepageRevision', async (req) => {
    const { pageSlug, revisionNumber } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
      return req.reject(400, 'revisionNumber must be a positive integer');
    }
    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).columns('ID').where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    const rev = await db.run(
      SELECT.one
        .from(HomepageLayoutRevisions)
        .where({ workspace_ID: ws.ID, revisionNumber }),
    );
    if (!rev) {
      return req.reject(404, `Revision #${revisionNumber} not found for ${pageSlug}`);
    }
    return {
      ID: rev.ID,
      revisionNumber: rev.revisionNumber,
      kind: rev.kind,
      layoutJson: rev.layoutJson,
      contentHash: rev.contentHash,
      commitMessage: rev.commitMessage,
      sectionCount: rev.sectionCount,
      createdAt: rev.createdAt,
      createdBy: rev.createdBy,
    };
  });

  // ─── 7c. rollbackHomepageLayout ─────────────────────────────────────────
  srv.on('rollbackHomepageLayout', async (req) => {
    const { pageSlug, targetRevisionNumber, commitMessage = '' } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    if (!Number.isInteger(targetRevisionNumber) || targetRevisionNumber < 1) {
      return req.reject(400, 'targetRevisionNumber must be a positive integer');
    }
    const db = await cds.connect.to('db');
    const caps = await loadHomepageEditorCapabilities(req, db);
    if (!caps.canPublish) {
      return req.reject(
        403,
        'Rollback requires SuperAdmin role (or Admin publish policy enabled).',
      );
    }

    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    const targetRev = await db.run(
      SELECT.one
        .from(HomepageLayoutRevisions)
        .where({ workspace_ID: ws.ID, revisionNumber: targetRevisionNumber }),
    );
    if (!targetRev) {
      return req.reject(404, `Target revision #${targetRevisionNumber} not found for ${pageSlug}`);
    }

    const parsedDoc = HomepageLayoutDocumentSchema.parse(JSON.parse(targetRev.layoutJson));
    const canonicalJson = JSON.stringify(parsedDoc);
    const contentHash = computeLayoutHash(canonicalJson);
    const userId = req.user?.id || 'admin';
    const nowIso = new Date().toISOString();
    const newRevNumber = await getNextRevisionNumber(db, ws.ID);
    const nextDraftRevision = (Number(ws.draftRevision) || 1) + 1;

    await db.run(
      INSERT.into(HomepageLayoutRevisions).entries({
        ID: randomUUID(),
        workspace_ID: ws.ID,
        revisionNumber: newRevNumber,
        kind: 'ROLLBACK',
        layoutJson: canonicalJson,
        contentHash,
        commitMessage: String(
          commitMessage || `Rolled back to revision #${targetRevisionNumber}`,
        ).slice(0, 500),
        sectionCount: parsedDoc.sections.length,
      }),
    );

    const publishRes = await publishPageLayout(db, parsedDoc, {
      userId,
      revisionNumber: newRevNumber,
      auditEvent,
      scheduleRebuild,
      auditAction: 'homepage.layout.rolled_back',
    });

    await db.run(
      UPDATE(HomepageLayoutWorkspaces)
        .set({
          status: 'PUBLISHED',
          draftRevision: nextDraftRevision,
          draftLayoutJson: canonicalJson,
          draftContentHash: contentHash,
          draftUpdatedBy: userId,
          draftUpdatedAt: nowIso,
          publishedRevisionNumber: newRevNumber,
          publishedAt: nowIso,
          publishedBy: userId,
          scheduledRevisionNumber: null,
          scheduledPublishAt: null,
          scheduledUnpublishAt: null,
          revertToRevisionNumber: null,
          scheduledBy: null,
        })
        .where({ ID: ws.ID }),
    );

    return {
      pageSlug,
      pageKey: publishRes.pageKey,
      status: 'PUBLISHED',
      publishedRevisionNumber: newRevNumber,
      publishedAt: nowIso,
      publishedBy: userId,
      draftRevision: nextDraftRevision,
      contentHash: publishRes.contentHash,
      sizeBytes: publishRes.sizeBytes,
      shelfSyncOps: publishRes.shelfSync?.opsCount ?? 0,
    };
  });

  // ─── 8. setEditorPublishPolicy (SuperAdmin-only) ────────────────────────
  srv.on('setEditorPublishPolicy', async (req) => {
    if (!req.user?.is?.('SuperAdmin')) {
      return req.reject(
        403,
        'Only SuperAdmin can change the Homepage Editor publish policy.',
      );
    }
    const allow = Boolean(req.data?.allowAdminPublish);
    const db = await cds.connect.to('db');
    await ensureHomepageConfigRow(db);
    const { HomepageConfig } = cds.entities(NS);
    await db.run(
      UPDATE(HomepageConfig)
        .set({ editorAllowAdminPublish: allow })
        .where({ ID: HOMEPAGE_CONFIG_SINGLETON_ID }),
    );

    await emitAudit(auditEvent, 'homepage.editor.policy_updated', {
      user: req.user?.id || 'superadmin',
      editorAllowAdminPublish: allow,
    });

    return loadHomepageEditorCapabilities(req, db);
  });

  // ─── 9. searchCuratableContent ──────────────────────────────────────────
  srv.on('searchCuratableContent', async (req) => {
    const db = await cds.connect.to('db');
    return searchCuratableContent(db, req.data || {});
  });

  // ─── 10. previewDynamicShelf ────────────────────────────────────────────
  srv.on('previewDynamicShelf', async (req) => {
    const db = await cds.connect.to('db');
    let ruleObj;
    try {
      ruleObj = parseJsonStrict(req.data?.ruleJson, 'ruleJson');
    } catch (e) {
      return req.reject(e.status || 400, e.message);
    }
    try {
      const res = await previewDynamicShelf(db, ruleObj);
      return {
        itemsJson: JSON.stringify(res.items),
        totalMatched: res.totalMatched,
        usedFallback: res.usedFallback,
        executionMs: res.executionMs,
      };
    } catch (e) {
      return req.reject(e.status || 400, e.message);
    }
  });

  // ─── 11a. createHomepagePreviewLink ─────────────────────────────────────
  srv.on('createHomepagePreviewLink', async (req) => {
    const {
      pageSlug,
      revisionNumber = null,
      label = '',
      ttlHours = 72,
    } = req.data || {};
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const clampedTtl = Math.max(1, Math.min(Number(ttlHours) || 72, 24 * 30));

    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepageLayoutRevisions, HomepagePreviewLinks } =
      cds.entities(NS);

    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).columns('ID').where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    if (revisionNumber != null) {
      const rev = await db.run(
        SELECT.one
          .from(HomepageLayoutRevisions)
          .columns('ID')
          .where({ workspace_ID: ws.ID, revisionNumber }),
      );
      if (!rev) {
        return req.reject(404, `Revision #${revisionNumber} not found for ${pageSlug}`);
      }
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
    const tokenPrefix = rawToken.slice(0, 12);
    const expiresAt = new Date(Date.now() + clampedTtl * 3_600_000).toISOString();
    const linkId = randomUUID();
    const cleanLabel = String(label || `Stakeholder preview (${pageSlug})`).slice(0, 120);

    await db.run(
      INSERT.into(HomepagePreviewLinks).entries({
        ID: linkId,
        workspace_ID: ws.ID,
        revisionNumber: revisionNumber ?? null,
        tokenHash,
        tokenPrefix,
        label: cleanLabel,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
      }),
    );

    await emitAudit(auditEvent, 'homepage.preview_link.created', {
      user: req.user?.id || 'admin',
      pageSlug,
      linkId,
      tokenPrefix,
      revisionNumber: revisionNumber ?? null,
      expiresAt,
    });

    return {
      ID: linkId,
      pageSlug,
      revisionNumber: revisionNumber ?? null,
      token: rawToken,
      tokenPrefix,
      previewUrl: `/preview/pages/${rawToken}`,
      label: cleanLabel,
      expiresAt,
    };
  });

  // ─── 11b. revokeHomepagePreviewLink ─────────────────────────────────────
  srv.on('revokeHomepagePreviewLink', async (req) => {
    const linkId = req.data?.linkId;
    if (!linkId) return req.reject(400, 'linkId is required');
    const db = await cds.connect.to('db');
    const { HomepagePreviewLinks } = cds.entities(NS);
    const existing = await db.run(
      SELECT.one.from(HomepagePreviewLinks).columns('ID', 'tokenPrefix').where({ ID: linkId }),
    );
    if (!existing) return req.reject(404, `Preview link not found: ${linkId}`);

    const nowIso = new Date().toISOString();
    const userId = req.user?.id || 'admin';
    await db.run(
      UPDATE(HomepagePreviewLinks)
        .set({ revokedAt: nowIso, revokedBy: userId })
        .where({ ID: linkId }),
    );

    await emitAudit(auditEvent, 'homepage.preview_link.revoked', {
      user: userId,
      linkId,
      tokenPrefix: existing.tokenPrefix,
    });

    return { ID: linkId, revokedAt: nowIso, revokedBy: userId };
  });

  // ─── 11c. listHomepagePreviewLinks ──────────────────────────────────────
  srv.on('listHomepagePreviewLinks', async (req) => {
    const pageSlug = req.data?.pageSlug;
    if (!isValidPageSlug(pageSlug)) {
      return req.reject(400, `Unsupported pageSlug: ${String(pageSlug)}`);
    }
    const db = await cds.connect.to('db');
    await ensureWorkspacesBootstrapped(db);
    const { HomepageLayoutWorkspaces, HomepagePreviewLinks } = cds.entities(NS);
    const ws = await db.run(
      SELECT.one.from(HomepageLayoutWorkspaces).columns('ID').where({ pageSlug }),
    );
    if (!ws) return req.reject(404, `Workspace not found: ${pageSlug}`);

    const rows = await db.run(
      SELECT.from(HomepagePreviewLinks)
        .columns(
          'ID',
          'revisionNumber',
          'tokenPrefix',
          'label',
          'expiresAt',
          'revokedAt',
          'revokedBy',
          'createdAt',
          'createdBy',
        )
        .where({ workspace_ID: ws.ID })
        .orderBy({ createdAt: 'desc' })
        .limit(50),
    );
    const nowMs = Date.now();
    return rows.map((r) => ({
      ID: r.ID,
      pageSlug,
      revisionNumber: r.revisionNumber ?? null,
      tokenPrefix: r.tokenPrefix,
      label: r.label,
      expiresAt: r.expiresAt,
      revokedAt: r.revokedAt || null,
      revokedBy: r.revokedBy || null,
      createdAt: r.createdAt,
      createdBy: r.createdBy,
      isExpired: Boolean(r.expiresAt && Date.parse(r.expiresAt) <= nowMs),
      isRevoked: Boolean(r.revokedAt),
    }));
  });
}
