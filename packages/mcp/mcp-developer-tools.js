// srv/lib/mcp-developer-tools.js
//
// Handlers for the 5 authenticated MCP curated tools on DeveloperService.
// Wired via developer-service.js init(). (#1105 Task 11)

import cds from '@sap/cds';
import { resolveDbUser } from '@tutorials/core/resolve-db-user.js';
import { MEMORY_CATEGORIES } from '@tutorials/core/memory-guardrails.js';
import { sliceStep, sliceStepMarkdown } from './tutorial-step-slicer.js';
import { assertEnum, clampLimit } from './mcp-arg-validators.js';
import * as store from './mcp-progress-store.js';
import * as metrics from '@tutorials/core/metrics.js';

const LOG = cds.log('mcp-dev');
export const MANAGE_MEMORY_ACTIONS = ['create', 'update', 'delete', 'clear_all'];

/**
 * Enforce PAT `write` scope (`pat-write` pseudo-role) on mutating MCP tools.
 * JWT/OAuth callers (`tokenSource !== 'pat'`) are unaffected.
 * Returns `true` when allowed; calls `req.reject(403, ...)` and returns `false` when denied.
 */
export function assertPatWriteScope(req) {
  if (req.user?.tokenSource === 'pat' && !req.user.is?.('pat-write')) {
    req.reject(403, 'this token lacks write scope');
    return false;
  }
  return true;
}

/**
 * Validate arguments for `manage_my_memories` uniformly across `/mcp-pat/api`
 * and `/mcp-auth/api` before any persistence or write-forward call.
 */
export function validateManageMyMemoriesArgs(data = {}) {
  const action = typeof data?.action === 'string' ? data.action.trim().toLowerCase() : '';
  if (!MANAGE_MEMORY_ACTIONS.includes(action)) {
    return {
      ok: false,
      message: `action must be one of: ${MANAGE_MEMORY_ACTIONS.join(', ')}`,
    };
  }
  if ((action === 'update' || action === 'delete') && (!data?.memoryId || typeof data.memoryId !== 'string' || !data.memoryId.trim())) {
    return {
      ok: false,
      message: `memoryId is required for ${action}`,
    };
  }
  return {
    ok: true,
    action,
    category: typeof data?.category === 'string' ? data.category.trim() : undefined,
    content: data?.content,
    memoryId: typeof data?.memoryId === 'string' ? data.memoryId.trim() : undefined,
  };
}

/** Fire-and-forget tool invocation counter. Emitted at handler exit. */
async function withToolMetrics(req, fn) {
  try {
    const result = await fn();
    metrics.counter('mcp.tool.ok');
    return result;
  } catch (err) {
    metrics.counter('mcp.tool.error');
    throw err;
  }
}

const STATUS_TUT = ['in_progress', 'completed', 'all'];
const STATUS_MIS = ['in_progress', 'completed', 'not_started', 'all'];
const WHEN_EVT   = ['upcoming', 'past', 'registered'];
const STEP_FORMAT = ['markdown', 'html'];
const OWNED_FILTER = ['all', 'needs_review'];

async function requireDbUser(req) {
  const dbUser = await resolveDbUser(req.user);
  if (!dbUser) {
    // WARN-log the miss so a stale-OAuth-clientId or unmigrated user shows up
    // in logs rather than a silent 401 (see resolveDbUser silent-resolution
    // fact / #1049). req.reject throws, so callers never see a return value.
    LOG.warn('[mcp-dev] resolveDbUser miss', { userId: req.user?.id, tokenSource: req.user?.tokenSource });
    return req.reject(401, 'unable to resolve user');
  }
  return dbUser;
}

export async function handleGetMyTutorials(req) {
  return withToolMetrics(req, async () => {
    const status = req.data.status ?? 'all';
    try { assertEnum({ name: 'status', value: status, allowed: STATUS_TUT }); }
    catch (e) { return req.reject(400, e.message); }
    const limit = clampLimit(req.data.limit, 20, 50);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return; // unreachable (req.reject throws) — defensive for mock contexts
    return store.getMyTutorials(req.user, { status, limit });
  });
}

export async function handleGetMyMissions(req) {
  return withToolMetrics(req, async () => {
    const status = req.data.status ?? 'all';
    try { assertEnum({ name: 'status', value: status, allowed: STATUS_MIS }); }
    catch (e) { return req.reject(400, e.message); }
    const limit = clampLimit(req.data.limit, 10, 50);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return; // unreachable (req.reject throws) — defensive
    return store.getMyMissions(req.user, { status, limit });
  });
}

export async function handleGetMyEvents(req) {
  return withToolMetrics(req, async () => {
    const when = req.data.when ?? 'upcoming';
    try { assertEnum({ name: 'when', value: when, allowed: WHEN_EVT }); }
    catch (e) { return req.reject(400, e.message); }
    const limit = clampLimit(req.data.limit, 20, 50);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return; // unreachable (req.reject throws) — defensive
    return store.getMyEvents(req.user, { when, limit });
  });
}

export async function handleGetMyCompletedSteps(req) {
  return withToolMetrics(req, async () => {
    const { slug } = req.data;
    if (!slug || typeof slug !== 'string') return req.reject(400, 'slug is required');
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return; // unreachable (req.reject throws) — defensive
    const result = await store.getMyCompletedSteps(req.user, slug.toLowerCase());
    if (result === null) return req.reject(404, `tutorial not found: ${slug}`);
    return result;
  });
}

/** Also re-used by SearchService (anonymous mount) via the same handler symbol.
 *  `format` selects a single representation — 'markdown' (default, agent-first,
 *  token-efficient source markdown consistent with /tutorials/<slug>.md) or the
 *  legacy sliced 'html'. Exactly one body field (`content`) is ever returned;
 *  `contentFormat` echoes which representation it is (#2244).
 *  `variants` is an optional JSON-encoded map of sync-key→preferred-value
 *  (e.g. `{"runtime":"java"}`). When provided and the step contains OPTION
 *  blocks tagged with the matching sync= key, only the preferred variant's
 *  content is returned (only applies to format='markdown'). */
export async function handleGetTutorialStep(req) {
  return withToolMetrics(req, async () => {
    const { slug, stepNumber } = req.data;
    const format = req.data.format ?? 'markdown';
    if (!slug || typeof slug !== 'string') return req.reject(400, 'slug is required');
    if (!Number.isInteger(stepNumber) || stepNumber < 1)
      return req.reject(400, 'stepNumber must be a positive integer');
    try { assertEnum({ name: 'format', value: format, allowed: STEP_FORMAT }); }
    catch (e) { return req.reject(400, e.message); }

    // variants: optional JSON-encoded preference map. Fail-open on parse errors.
    let variants = {};
    if (req.data.variants) {
      try {
        const parsed = typeof req.data.variants === 'string'
          ? JSON.parse(req.data.variants)
          : req.data.variants;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          variants = parsed;
        }
      } catch {
        // Malformed JSON → ignore, treat as no preference.
      }
    }

    // Analytics: count when a variant preference is actively applied (fail-open).
    if (Object.keys(variants).length > 0) {
      try { metrics.counter('mcp.get_tutorial_step.variants_filter'); } catch { /* fail-open */ }
    }

    const lcSlug = slug.toLowerCase();
    const { Tutorials } = cds.entities('com.sap.developers.ims') ?? {};
    if (Tutorials) {
      const tutRows = await SELECT.from(Tutorials)
        .columns('status', 'visibility')
        .where`LOWER(slug) = ${lcSlug}`;
      const tut = tutRows?.find(r => (r.status ?? r.STATUS) !== 'INACTIVE') ?? tutRows?.[0] ?? null;
      const vis = tut?.visibility ?? tut?.VISIBILITY ?? null;
      if (vis === 'ROLE_GATED' && !req.user?.is?.('Tutorial.PreRelease')) {
        return req.reject(404, 'step not found');
      }
    }
    if (format === 'html') {
      const slice = await sliceStep(lcSlug, stepNumber, req.user);
      if (!slice) return req.reject(404, 'step not found');
      return {
        slug: lcSlug,
        stepNumber,
        stepTitle: slice.stepTitle,
        content: slice.html,
        contentFormat: 'html',
        textLength: slice.text.length,
        totalSteps: slice.totalSteps,
      };
    }

    const slice = await sliceStepMarkdown(lcSlug, stepNumber, variants, req.user);
    if (!slice) return req.reject(404, 'step not found');
    const result = {
      slug: lcSlug,
      stepNumber,
      stepTitle: slice.stepTitle,
      content: slice.markdown,
      contentFormat: 'markdown',
      textLength: slice.text.length,
      totalSteps: slice.totalSteps,
    };
    // [tutorial-step-pacing] spec "Pacing data in machine consumers" — parsed
    // from the step's `{time=… optional}` heading attribute block by
    // packages/core/tutorial-markdown-steps.js. Omitted (not false/0) when
    // the step doesn't use the syntax.
    if (slice.timeMinutes !== undefined) result.timeMinutes = slice.timeMinutes;
    if (slice.optional) result.optional = true;
    return result;
  });
}

/**
 * complete_step is a pure delegation to the existing completeStep action.
 * One code path so the audit trail fires identically for browser and MCP callers.
 *
 * PAT scope gate: a PAT with scopes=['read'] only must NOT be allowed to mutate
 * progress. JWT/OAuth callers (browser) have no tokenSource and are always allowed.
 */
export async function handleCompleteStep(req) {
  return withToolMetrics(req, async () => {
    if (!assertPatWriteScope(req)) return;
    const { slug, stepNumber } = req.data;
    if (!slug || typeof slug !== 'string') return req.reject(400, 'slug is required');
    if (!Number.isInteger(stepNumber) || stepNumber < 1)
      return req.reject(400, 'stepNumber must be a positive integer');
    const srv = (req._?.service) ?? cds.services.DeveloperService;
    return srv.send({
      event: 'completeStep',
      data: { slug: slug.toLowerCase(), stepNumber },
      user: req.user,
    });
  });
}

/**
 * reset_tutorial_progress is a pure delegation to the existing
 * resetTutorialProgress action. The existing handler emits the
 * TutorialProgressReset audit event with the tokenSource field from req.user
 * (set by the PAT middleware, or null for JWT/OAuth callers).
 *
 * PAT scope gate: read-only PATs are rejected with 403.
 */
export async function handleResetTutorialProgress(req) {
  return withToolMetrics(req, async () => {
    if (!assertPatWriteScope(req)) return;
    const { slug } = req.data;
    if (!slug || typeof slug !== 'string') return req.reject(400, 'slug is required');
    const srv = (req._?.service) ?? cds.services.DeveloperService;
    return srv.send({
      event: 'resetTutorialProgress',
      data: { slug: slug.toLowerCase() },
      user: req.user,
    });
  });
}

// ---- Phase 4 (#3373) — Author-scoped MCP tools on DeveloperService ----

export async function handleGetMyOwnedTutorials(req) {
  return withToolMetrics(req, async () => {
    const filter = req.data.filter ?? 'all';
    try {
      assertEnum({ name: 'filter', value: filter, allowed: OWNED_FILTER });
    } catch (e) {
      return req.reject(400, e.message);
    }
    const limit = clampLimit(req.data.limit, 50, 100);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return;
    return store.getMyOwnedTutorials(req.user, { filter, limit });
  });
}

export async function handleGetMyTutorialFeedback(req) {
  return withToolMetrics(req, async () => {
    const { slug } = req.data;
    if (!slug || typeof slug !== 'string') {
      return req.reject(400, 'slug is required');
    }
    const limit = clampLimit(req.data.limit, 20, 50);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return;
    const res = await store.getMyTutorialFeedback(req.user, slug, { limit });
    if (res.error === 'not_found') {
      return req.reject(404, `tutorial not found: ${slug}`);
    }
    if (res.error === 'forbidden') {
      return req.reject(403, 'not the owner of this tutorial');
    }
    return res.items ?? [];
  });
}

export async function handleCheckSlugAvailable(req) {
  return withToolMetrics(req, async () => {
    const { slug } = req.data;
    if (!slug || typeof slug !== 'string' || !slug.trim()) {
      return req.reject(400, 'slug is required');
    }
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return;
    return store.checkSlugAvailable(slug);
  });
}

export async function handleSearchTaxonomyTags(req) {
  return withToolMetrics(req, async () => {
    const query = req.data.query ?? '';
    const limit = clampLimit(req.data.limit, 20, 50);
    const dbUser = await requireDbUser(req);
    if (dbUser === undefined) return;
    return store.searchTaxonomyTags(query, { limit });
  });
}

// ---- Joule Memory (#3476, PR 2) — Authenticated MCP tools ----

export async function handleGetMyMemories(req) {
  return withToolMetrics(req, async () => {
    if (!req.user?.id || req.user.id === 'anonymous') {
      return req.reject(401, 'unauthenticated');
    }
    const rawCat = req.data?.category;
    let category;
    if (rawCat !== undefined && rawCat !== null && String(rawCat).trim() !== '') {
      category = String(rawCat).trim();
      try {
        assertEnum({ name: 'category', value: category, allowed: MEMORY_CATEGORIES });
      } catch (e) {
        return req.reject(400, e.message);
      }
    }
    return store.getMyMemories(req.user, { category });
  });
}

/**
 * Shared guard + validator wrapper for `manage_my_memories`.
 * Enforces authentication, PAT `write` scope (`assertPatWriteScope`), and
 * argument validation before invoking the surface-specific `executor`
 * (direct persistence on `tutorials-srv` / write-forward on `srv-mcp`).
 */
export async function handleManageMyMemories(req, executor) {
  return withToolMetrics(req, async () => {
    if (!req.user?.id || req.user.id === 'anonymous') {
      return req.reject(401, 'unauthenticated');
    }
    if (!assertPatWriteScope(req)) return;
    const parsed = validateManageMyMemoriesArgs(req.data);
    if (!parsed.ok) {
      return req.reject(400, parsed.message);
    }
    if (typeof executor === 'function') {
      return executor(req, parsed);
    }
    const srv = (req._?.service) ?? cds.services.DeveloperService;
    if (typeof srv?._executeManageMyMemories === 'function') {
      return srv._executeManageMyMemories(req, parsed);
    }
    return req.reject(503, 'memory service temporarily unavailable');
  });
}
