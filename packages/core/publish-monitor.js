// packages/core/publish-monitor.js
//
// Real-time Content Publishing Monitor store & query helpers (issue #3447).
// Shared across tutorials-srv (AuthorService, AdminService, /content/publish-monitor/event)
// and tutorials-srv-sage (AuthorSageService) via @tutorials/core + core.bundle.mjs.

import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { resolveDbUser } from './resolve-db-user.js';

const LOG = cds.log('publish-monitor');

export const VALID_CHANNELS = new Set(['qa', 'dev', 'prod']);
export const VALID_STATUSES = new Set(['QUEUED', 'RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED', 'CANCELLED']);
export const TERMINAL_STATUSES = new Set(['SUCCESS', 'PARTIAL', 'FAILED', 'CANCELLED']);
export const ACTIVE_STATUSES = new Set(['QUEUED', 'RUNNING']);
export const VALID_LOG_LEVELS = new Set(['INFO', 'WARN', 'ERROR']);

export const ACTIVE_POLL_INTERVAL_MS = 3000;
export const IDLE_POLL_INTERVAL_MS = 30000;
export const STALE_HEARTBEAT_MS = 45 * 60 * 1000;

const MAX_STORED_SLUGS = 500;
const MAX_PREVIEW_URLS = 25;
const MAX_LOGS_PER_EVENT = 200;
const MAX_DETAIL_LOGS = 500;
const MAX_LIST_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 50;

export const PHASE_DEFINITIONS = Object.freeze({
  queued:     { pct: 0,   label: 'Queued' },
  setup:      { pct: 10,  label: 'Setting up build environment' },
  fetch:      { pct: 25,  label: 'Fetching tutorial sources' },
  validate:   { pct: 40,  label: 'Validating & linting tutorials' },
  hugo_build: { pct: 60,  label: 'Building Hugo pages' },
  guards:     { pct: 70,  label: 'Running pre-publish asset guards' },
  publish:    { pct: 75,  label: 'Publishing content to HANA' },
  verify:     { pct: 95,  label: 'Verifying published pages' },
  images:     { pct: 98,  label: 'Refreshing tutorial images' },
  complete:   { pct: 100, label: 'Completed' },
  partial:    { pct: 100, label: 'Completed with source errors' },
  failed:     { pct: null, label: 'Failed' },
  cancelled:  { pct: null, label: 'Cancelled' },
});

function truncate(val, maxLen) {
  if (val == null) return null;
  const s = String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampPct(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/**
 * Validates and normalizes an ISO timestamp; throws HTTP 400 on invalid input.
 */
export function parseIsoTimestamp(val, fieldName, fallbackIso) {
  if (val == null || val === '') return fallbackIso;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw badRequest(`Invalid timestamp for ${fieldName}`);
  }
  return d.toISOString();
}

/**
 * Accepts only strictly well-formed https:// URLs (blocks javascript:, data:, etc.).
 */
export function sanitizeHttpsUrl(raw, maxLen = 500) {
  if (raw == null || raw === '') return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    return truncate(parsed.toString(), maxLen);
  } catch {
    return null;
  }
}

export function normalizeChannel(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return VALID_CHANNELS.has(v) ? v : 'prod';
}

export function normalizeMode(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (['full', 'slug-targeted', 'catalog-only', 'deletion-only'].includes(v)) return v;
  return v ? truncate(v, 25) : 'full';
}

export function normalizeStatus(raw, fallback = 'RUNNING') {
  const v = String(raw || '').trim().toUpperCase();
  return VALID_STATUSES.has(v) ? v : fallback;
}

export function normalizePhase(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return v ? truncate(v, 60) : 'setup';
}

export function defaultPhaseLabel(phase) {
  return PHASE_DEFINITIONS[phase]?.label || phase || 'Running';
}

/**
 * Interpolates publish-phase progress smoothly between 75% and 92% as batches append.
 */
export function computePublishBatchPct(completedBatches, totalBatches) {
  const total = Number(totalBatches);
  const done = Number(completedBatches);
  if (!Number.isFinite(total) || total <= 0) return 75;
  const ratio = Math.max(0, Math.min(1, (Number.isFinite(done) ? done : 0) / total));
  return Math.round(75 + ratio * 17);
}

/**
 * Normalizes slugs from an array, JSON array string, or comma/whitespace-separated string.
 * Slugs are canonical lowercase per platform convention.
 */
export function normalizeSlugs(input) {
  if (!input) return [];
  let rawList = [];
  if (Array.isArray(input)) {
    rawList = input;
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) rawList = parsed;
      } catch {
        rawList = trimmed.split(/[\s,]+/);
      }
    } else {
      rawList = trimmed.split(/[\s,]+/);
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const s = String(item ?? '').trim().toLowerCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= MAX_STORED_SLUGS) break;
  }
  return out;
}

export function parseJsonArray(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function buildPreviewUrls(slugs, channel, opts = {}) {
  const list = Array.isArray(slugs) ? slugs : normalizeSlugs(slugs);
  if (!list.length) return [];
  const ch = normalizeChannel(channel);
  const prodOrigin = (opts.prodOrigin || process.env.PUBLIC_PORTAL_URL || 'https://developers.sap.com').replace(/\/+$/, '');
  const devOrigin = (
    opts.devOrigin ||
    process.env.APPROUTER_DEV_URL ||
    'https://tutorial-system-dev-tutorials-approuter.cfapps.eu10-005.hana.ondemand.com'
  ).replace(/\/+$/, '');

  return list.slice(0, MAX_PREVIEW_URLS).map((slug) => {
    const safeSlug = encodeURIComponent(slug);
    let url;
    if (ch === 'qa') {
      url = `${prodOrigin}/tutorials-qa/${safeSlug}`;
    } else if (ch === 'dev') {
      url = `${devOrigin}/tutorials/${safeSlug}`;
    } else {
      url = `${prodOrigin}/tutorials/${safeSlug}`;
    }
    return { slug, url, channel: ch };
  });
}

export function isRunStale(run, nowMs = Date.now()) {
  if (!run || !ACTIVE_STATUSES.has(run.status)) return false;
  const ref = run.lastHeartbeatAt || run.modifiedAt || run.startedAt || run.createdAt;
  if (!ref) return false;
  const ts = new Date(ref).getTime();
  if (!Number.isFinite(ts)) return false;
  return (nowMs - ts) > STALE_HEARTBEAT_MS;
}

export function computeReadinessMessage(run, { isStale = false } = {}) {
  const ch = String(run?.channel || 'prod').toLowerCase();
  const chLabel = ch === 'qa' ? 'QA preview' : ch === 'dev' ? 'DEV' : 'Production';
  const status = String(run?.status || 'RUNNING').toUpperCase();

  if (status === 'SUCCESS') {
    if (ch === 'qa') return 'Build complete — safe to check QA preview now.';
    if (ch === 'dev') return 'Build complete — safe to verify on DEV now.';
    return 'Published to Production — live pages are up to date.';
  }
  if (status === 'PARTIAL') {
    const errs = Number(run?.errorCount || 0);
    return `Completed with ${errs} error${errs === 1 ? '' : 's'} — valid tutorials published to ${chLabel}; inspect error logs below.`;
  }
  if (status === 'FAILED') {
    const phase = run?.phaseLabel || defaultPhaseLabel(run?.currentPhase);
    const detail = run?.errorSummary ? `: ${run.errorSummary}` : '. See error logs below.';
    return `Failed during ${phase}${detail}`;
  }
  if (status === 'CANCELLED') {
    return 'Rebuild run was cancelled in GitHub Actions.';
  }
  if (isStale) {
    return 'No heartbeat received for over 45 minutes — check the GitHub Actions run to confirm status.';
  }
  const pct = Number.isFinite(Number(run?.progressPct)) ? Number(run.progressPct) : 0;
  const phase = run?.phaseLabel || defaultPhaseLabel(run?.currentPhase);
  return `In progress (${pct}% — ${phase}). Wait for completion before checking ${chLabel} to avoid viewing a stale copy.`;
}

function computeNextProgressPct({ existingPct, existingStatus, incomingPct, phase, nextStatus }) {
  const prev = Number.isFinite(Number(existingPct)) ? Number(existingPct) : 0;
  if (nextStatus === 'SUCCESS' || nextStatus === 'PARTIAL') {
    return 100;
  }
  const explicit = clampPct(incomingPct);
  const phasePct = PHASE_DEFINITIONS[phase]?.pct ?? null;
  const candidate = explicit !== null ? explicit : (phasePct !== null ? phasePct : prev);

  if (nextStatus === 'FAILED' || nextStatus === 'CANCELLED') {
    // Keep the highest known progress up to 99% so authors see which stage failed.
    const best = Math.max(prev, candidate);
    return existingStatus === 'SUCCESS' ? prev : Math.min(99, Math.max(0, best));
  }
  return Math.max(prev, Math.min(99, candidate));
}

function logDedupKey(entry) {
  return `${entry.level || 'INFO'}|${entry.slug || ''}|${entry.message || ''}`;
}

function mergeLogsInput(payload, phase, nowIso) {
  const items = [];
  const seen = new Set();
  const pushUnique = (entry) => {
    const key = logDedupKey(entry);
    if (seen.has(key)) return;
    seen.add(key);
    items.push(entry);
  };

  if (Array.isArray(payload.logs)) {
    for (const raw of payload.logs.slice(0, MAX_LOGS_PER_EVENT)) {
      if (!raw || !raw.message) continue;
      const lvl = String(raw.level || 'INFO').trim().toUpperCase();
      pushUnique({
        phase: normalizePhase(raw.phase || phase),
        level: VALID_LOG_LEVELS.has(lvl) ? lvl : 'INFO',
        slug: raw.slug ? truncate(String(raw.slug).trim().toLowerCase(), 255) : null,
        message: truncate(raw.message, 2000),
        details: raw.details ? truncate(typeof raw.details === 'string' ? raw.details : JSON.stringify(raw.details), 32000) : null,
        timestamp: parseIsoTimestamp(raw.timestamp, 'logs[].timestamp', nowIso),
      });
    }
  }
  if (payload.logMessage) {
    const lvl = String(payload.logLevel || (payload.status === 'FAILED' ? 'ERROR' : 'INFO')).trim().toUpperCase();
    pushUnique({
      phase,
      level: VALID_LOG_LEVELS.has(lvl) ? lvl : 'INFO',
      slug: payload.logSlug ? truncate(String(payload.logSlug).trim().toLowerCase(), 255) : null,
      message: truncate(payload.logMessage, 2000),
      details: payload.logDetails ? truncate(String(payload.logDetails), 32000) : null,
      timestamp: nowIso,
    });
  }
  return items;
}

/**
 * Idempotently upserts a ContentPublishRuns row (keyed by githubRunId) and
 * appends deduplicated structured log/error entries into ContentPublishRunLogs.
 */
export async function recordPublishMonitorEvent(payload) {
  if (!payload || typeof payload !== 'object') {
    throw badRequest('Request body must be a JSON object');
  }

  const githubRunId = truncate(String(payload.githubRunId ?? '').trim(), 64);
  if (!githubRunId) {
    throw badRequest('githubRunId is required');
  }

  const { ContentPublishRuns, ContentPublishRunLogs } = cds.entities('com.sap.developers.ims');
  if (!ContentPublishRuns || !ContentPublishRunLogs) {
    throw new Error('ContentPublishRuns entities are not loaded in the CDS model');
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // Validate timestamps upfront so malformed payloads always yield HTTP 400.
  const validatedStartedAt = payload.startedAt != null ? parseIsoTimestamp(payload.startedAt, 'startedAt', nowIso) : null;
  const validatedFinishedAt = payload.finishedAt != null ? parseIsoTimestamp(payload.finishedAt, 'finishedAt', nowIso) : null;

  const existing = await SELECT.one.from(ContentPublishRuns).where({ githubRunId });

  const incomingStatus = payload.status ? normalizeStatus(payload.status, null) : null;

  // Protect terminal runs completely from late/out-of-order non-terminal heartbeats
  // so failure phase, percentage, status, and logs are never overwritten.
  if (existing && TERMINAL_STATUSES.has(existing.status) && (!incomingStatus || !TERMINAL_STATUSES.has(incomingStatus))) {
    return {
      id: existing.ID,
      githubRunId,
      channel: existing.channel,
      status: existing.status,
      progressPct: Number(existing.progressPct ?? 0),
      currentPhase: existing.currentPhase,
      phaseLabel: existing.phaseLabel,
      errorCount: Number(existing.errorCount ?? 0),
      logsAppended: 0,
      ignoredLateHeartbeat: true,
    };
  }

  // Preserve an established non-prod channel on an existing run so secondary reporters
  // (e.g. publish-content.ts without PM_CHANNEL) can never flip a QA/DEV run to PROD.
  // However, if the initial event omitted `channel` (defaulting to 'prod') and a later
  // phase explicitly declares 'qa' or 'dev', allow correcting the defaulted 'prod' row.
  const rawIncomingChannel = String(payload.channel ?? '').trim().toLowerCase();
  const explicitIncomingChannel = VALID_CHANNELS.has(rawIncomingChannel) ? rawIncomingChannel : null;
  let channel;
  if (!existing?.channel) {
    channel = explicitIncomingChannel || normalizeChannel(payload.channel);
  } else if (
    existing.channel === 'prod' &&
    explicitIncomingChannel &&
    explicitIncomingChannel !== 'prod'
  ) {
    channel = explicitIncomingChannel;
  } else {
    channel = existing.channel;
  }
  const mode = payload.mode ? normalizeMode(payload.mode) : (existing?.mode || 'full');
  const nextStatus = incomingStatus || (existing?.status || 'RUNNING');

  // On terminal FAILED/CANCELLED, keep the last real build phase if incoming phase
  // is generic 'failed'/'cancelled' so authors see which stage actually broke.
  const rawIncomingPhase = payload.phase ? normalizePhase(payload.phase) : null;
  let phase;
  if (
    existing?.currentPhase &&
    (nextStatus === 'FAILED' || nextStatus === 'CANCELLED') &&
    (!rawIncomingPhase || rawIncomingPhase === 'failed' || rawIncomingPhase === 'cancelled')
  ) {
    phase = existing.currentPhase;
  } else {
    phase = rawIncomingPhase || existing?.currentPhase || 'setup';
  }

  // Merge slugs: union existing + incoming so earlier metadata isn't lost on later batch pings.
  const existingSlugs = parseJsonArray(existing?.slugs);
  const incomingSlugs = normalizeSlugs(payload.slugs ?? payload.slug);
  const mergedSlugs = incomingSlugs.length
    ? Array.from(new Set([...existingSlugs, ...incomingSlugs])).slice(0, MAX_STORED_SLUGS)
    : existingSlugs;

  const progressPct = computeNextProgressPct({
    existingPct: existing?.progressPct,
    existingStatus: existing?.status,
    incomingPct: payload.progressPct,
    phase,
    nextStatus,
  });

  const phaseLabel = truncate(
    payload.phaseLabel || (rawIncomingPhase ? defaultPhaseLabel(phase) : existing?.phaseLabel || defaultPhaseLabel(phase)),
    200
  );

  const startedAt = existing?.startedAt || validatedStartedAt || nowIso;
  let finishedAt = existing?.finishedAt || null;
  let durationMs = existing?.durationMs ?? null;
  if (TERMINAL_STATUSES.has(nextStatus)) {
    finishedAt = validatedFinishedAt || finishedAt || nowIso;
    const startMs = new Date(startedAt).getTime();
    const endMs = new Date(finishedAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      durationMs = Math.round(endMs - startMs);
    }
  }

  const incomingLogs = mergeLogsInput(payload, phase, nowIso);
  const publishedCount = Number.isFinite(Number(payload.publishedCount))
    ? Math.max(existing?.publishedCount || 0, Math.max(0, Number(payload.publishedCount)))
    : (existing?.publishedCount || 0);

  const slugCount = Number.isFinite(Number(payload.slugCount))
    ? Math.max(mergedSlugs.length, Math.max(0, Number(payload.slugCount)))
    : Math.max(existing?.slugCount || 0, mergedSlugs.length);

  const previewUrls = buildPreviewUrls(mergedSlugs, channel);
  const prNumber = Number.isFinite(Number(payload.prNumber)) && Number(payload.prNumber) > 0
    ? Math.round(Number(payload.prNumber))
    : (existing?.prNumber ?? null);

  const sourceRepo = truncate(payload.sourceRepo || existing?.sourceRepo, 200);
  const sanitizedGithubRunUrl = payload.githubRunUrl !== undefined
    ? sanitizeHttpsUrl(payload.githubRunUrl, 500)
    : (existing?.githubRunUrl ?? null);
  let prUrl = payload.prUrl !== undefined
    ? sanitizeHttpsUrl(payload.prUrl, 500)
    : (existing?.prUrl ?? null);
  if (!prUrl && prNumber && sourceRepo && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(sourceRepo)) {
    prUrl = `https://github.com/${sourceRepo}/pull/${prNumber}`;
  }

  const baseFields = {
    githubRunNumber: Number.isFinite(Number(payload.githubRunNumber))
      ? Math.round(Number(payload.githubRunNumber))
      : (existing?.githubRunNumber ?? null),
    githubRunUrl: sanitizedGithubRunUrl,
    workflowName: truncate(payload.workflowName || existing?.workflowName, 120),
    channel,
    mode,
    triggerEvent: truncate(payload.triggerEvent || existing?.triggerEvent, 40),
    triggerSource: truncate(payload.triggerSource || existing?.triggerSource, 255),
    status: nextStatus,
    progressPct,
    currentPhase: phase,
    phaseLabel,
    slugs: JSON.stringify(mergedSlugs),
    slugCount,
    publishedCount,
    errorCount: existing?.errorCount || 0,
    sourceRepo,
    sourceRef: truncate(payload.sourceRef || existing?.sourceRef, 120),
    prNumber,
    prUrl,
    actor: truncate(payload.actor || existing?.actor, 120),
    initiator: truncate(payload.initiator || existing?.initiator || `ci/${githubRunId}`, 255),
    manifestVersion: Number.isFinite(Number(payload.manifestVersion))
      ? Math.round(Number(payload.manifestVersion))
      : (existing?.manifestVersion ?? null),
    previewUrls: JSON.stringify(previewUrls),
    summary: truncate(payload.summary ?? existing?.summary, 2000),
    errorSummary: truncate(payload.errorSummary ?? existing?.errorSummary, 2000),
    startedAt,
    finishedAt,
    durationMs,
    lastHeartbeatAt: nowIso,
  };

  let runId;
  if (existing) {
    runId = existing.ID;
    await UPDATE(ContentPublishRuns).set(baseFields).where({ ID: runId });
  } else {
    runId = randomUUID();
    try {
      await INSERT.into(ContentPublishRuns).entries({
        ID: runId,
        githubRunId,
        ...baseFields,
      });
    } catch (insertErr) {
      // Handle concurrent first-event upsert race on unique githubRunId.
      const raced = await SELECT.one.from(ContentPublishRuns).where({ githubRunId });
      if (!raced) throw insertErr;
      runId = raced.ID;
      await UPDATE(ContentPublishRuns).set(baseFields).where({ ID: runId });
    }
  }

  // Dedupe incoming logs against already-persisted logs for this run so
  // repeated --errors-file posts or HTTP retries never duplicate rows or double errorCount.
  let logsAppended = 0;
  let finalErrorCount = existing?.errorCount || 0;

  if (incomingLogs.length > 0) {
    const existingLogs = await SELECT.from(ContentPublishRunLogs)
      .columns('seq', 'level', 'slug', 'message')
      .where({ run_ID: runId })
      .orderBy('seq desc');

    const existingKeys = new Set(existingLogs.map(logDedupKey));
    let nextSeq = (existingLogs[0]?.seq || 0) + 1;
    const toInsert = incomingLogs.filter((l) => !existingKeys.has(logDedupKey(l)));

    if (toInsert.length > 0) {
      const entries = toInsert.map((l) => ({
        ID: randomUUID(),
        run_ID: runId,
        seq: nextSeq++,
        timestamp: l.timestamp,
        phase: l.phase,
        level: l.level,
        slug: l.slug,
        message: l.message,
        details: l.details,
      }));
      await INSERT.into(ContentPublishRunLogs).entries(entries);
      logsAppended = entries.length;
    }

    const totalPersistedErrors =
      existingLogs.filter((l) => l.level === 'ERROR').length +
      toInsert.filter((l) => l.level === 'ERROR').length;
    const explicitErrorCount = Number.isFinite(Number(payload.errorCount))
      ? Math.max(0, Number(payload.errorCount))
      : 0;
    finalErrorCount = Math.max(totalPersistedErrors, explicitErrorCount);
    if (finalErrorCount !== baseFields.errorCount) {
      await UPDATE(ContentPublishRuns).set({ errorCount: finalErrorCount }).where({ ID: runId });
    }
  } else if (Number.isFinite(Number(payload.errorCount))) {
    finalErrorCount = Math.max(existing?.errorCount || 0, Math.max(0, Number(payload.errorCount)));
    if (finalErrorCount !== baseFields.errorCount) {
      await UPDATE(ContentPublishRuns).set({ errorCount: finalErrorCount }).where({ ID: runId });
    }
  }

  return {
    id: runId,
    githubRunId,
    channel,
    status: nextStatus,
    progressPct,
    currentPhase: phase,
    phaseLabel,
    errorCount: finalErrorCount,
    logsAppended,
  };
}

/**
 * Resolves the caller's identity tokens + owned/authored tutorial slugs for "My Jobs" matching.
 */
async function resolveCallerMatchContext(user) {
  const ownedSlugs = new Set();
  const identityTokens = new Set();

  const addToken = (val) => {
    const s = String(val ?? '').trim().toLowerCase();
    if (s) identityTokens.add(s);
  };

  if (user?.id && user.id !== 'anonymous') {
    addToken(user.id);
    if (user.id.includes('@')) addToken(user.id.split('@')[0]);
  }
  if (user?.attr?.email) {
    addToken(user.attr.email);
    if (String(user.attr.email).includes('@')) addToken(String(user.attr.email).split('@')[0]);
  }

  try {
    const dbUser = await resolveDbUser(user, ['uuid', 'email', 'sapId', 'githubLogin', 'firstName', 'lastName']);
    if (dbUser) {
      addToken(dbUser.email);
      if (dbUser.email && dbUser.email.includes('@')) addToken(dbUser.email.split('@')[0]);
      addToken(dbUser.sapId);
      addToken(dbUser.githubLogin);
      if (dbUser.firstName && dbUser.lastName) {
        addToken(`${dbUser.firstName} ${dbUser.lastName}`);
      }
      if (dbUser.uuid) {
        const { MyTutorialsView } = cds.entities('com.sap.developers.ims');
        if (MyTutorialsView) {
          const rows = await SELECT.from(MyTutorialsView)
            .columns('slug')
            .where({ userId: dbUser.uuid, bestPriority: { in: [1, 3, 4] } });
          for (const r of rows) {
            if (r.slug) ownedSlugs.add(String(r.slug).trim().toLowerCase());
          }
        }
      }
    }
  } catch (err) {
    LOG.warn('[publish-monitor] caller ownership resolution degraded (non-fatal):', err?.message ?? err);
  }

  return { ownedSlugs, identityTokens };
}

/**
 * Exact-token matching for "My Jobs": matches owned tutorial slugs, exact actor,
 * structured CAP triggerSource user segments (e.g. `author-ui:rebuild-button:<user>`),
 * or non-CI initiator — never loose arbitrary substrings.
 */
function isRunMine(run, slugs, { ownedSlugs, identityTokens }) {
  if (slugs.length > 0 && ownedSlugs.size > 0) {
    for (const s of slugs) {
      if (ownedSlugs.has(s)) return true;
    }
  }
  const actor = String(run.actor || '').trim().toLowerCase();
  if (actor && identityTokens.has(actor)) return true;

  const triggerSource = String(run.triggerSource || '').trim().toLowerCase();
  if (triggerSource && triggerSource.includes(':')) {
    const segments = triggerSource.split(':').map((p) => p.trim()).filter(Boolean);
    for (const seg of segments) {
      if (identityTokens.has(seg)) return true;
      if (seg.includes('@') && identityTokens.has(seg.split('@')[0])) return true;
    }
  }
  const initiator = String(run.initiator || '').trim().toLowerCase();
  if (initiator && !initiator.startsWith('ci/')) {
    if (identityTokens.has(initiator)) return true;
    if (initiator.includes('@') && identityTokens.has(initiator.split('@')[0])) return true;
  }
  return false;
}

function formatRunDto(row, matchCtx, nowMs) {
  const slugs = parseJsonArray(row.slugs);
  const previewUrls = parseJsonArray(row.previewUrls);
  const stale = isRunStale(row, nowMs);
  const startMs = row.startedAt ? new Date(row.startedAt).getTime() : null;
  const elapsedMs = row.durationMs != null
    ? row.durationMs
    : (ACTIVE_STATUSES.has(row.status) && Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : null);

  return {
    ID: row.ID,
    githubRunId: row.githubRunId,
    githubRunNumber: row.githubRunNumber ?? null,
    githubRunUrl: sanitizeHttpsUrl(row.githubRunUrl, 500),
    workflowName: row.workflowName ?? null,
    channel: row.channel,
    mode: row.mode,
    triggerEvent: row.triggerEvent ?? null,
    triggerSource: row.triggerSource ?? null,
    status: row.status,
    progressPct: Number(row.progressPct ?? 0),
    currentPhase: row.currentPhase ?? null,
    phaseLabel: row.phaseLabel || defaultPhaseLabel(row.currentPhase),
    slugs,
    slugCount: Number(row.slugCount ?? slugs.length),
    publishedCount: Number(row.publishedCount ?? 0),
    errorCount: Number(row.errorCount ?? 0),
    sourceRepo: row.sourceRepo ?? null,
    sourceRef: row.sourceRef ?? null,
    prNumber: row.prNumber ?? null,
    prUrl: sanitizeHttpsUrl(row.prUrl, 500),
    actor: row.actor ?? null,
    initiator: row.initiator ?? null,
    manifestVersion: row.manifestVersion ?? null,
    previewUrls,
    summary: row.summary ?? null,
    errorSummary: row.errorSummary ?? null,
    startedAt: row.startedAt ?? null,
    finishedAt: row.finishedAt ?? null,
    durationMs: elapsedMs,
    lastHeartbeatAt: row.lastHeartbeatAt ?? null,
    isMine: isRunMine(row, slugs, matchCtx),
    isStale: stale,
    readyToPreview: row.status === 'SUCCESS' || row.status === 'PARTIAL',
    readinessMessage: computeReadinessMessage(row, { isStale: stale }),
  };
}

const LIST_COLUMNS = [
  'ID', 'githubRunId', 'githubRunNumber', 'githubRunUrl', 'workflowName',
  'channel', 'mode', 'triggerEvent', 'triggerSource', 'status',
  'progressPct', 'currentPhase', 'phaseLabel', 'slugs', 'slugCount',
  'publishedCount', 'errorCount', 'sourceRepo', 'sourceRef', 'prNumber',
  'prUrl', 'actor', 'initiator', 'manifestVersion', 'previewUrls',
  'summary', 'errorSummary', 'startedAt', 'finishedAt', 'durationMs',
  'lastHeartbeatAt', 'createdAt', 'modifiedAt',
];

/**
 * Lists recent ContentPublishRuns with "My Jobs" tagging, filtering, channel-independent
 * KPI counts, and adaptive pollIntervalMs (3s while any run is active, 30s when idle).
 */
export async function listPublishRunsForCaller({
  user,
  scope = 'all',
  channel = 'all',
  status = 'all',
  search = '',
  slug = '',
  limit = DEFAULT_LIST_LIMIT,
} = {}) {
  const { ContentPublishRuns } = cds.entities('com.sap.developers.ims');
  const normScope = String(scope || 'all').trim().toLowerCase() === 'mine' ? 'mine' : 'all';
  const normChannel = String(channel || 'all').trim().toLowerCase();
  const normStatus = String(status || 'all').trim().toUpperCase();
  const normSearch = String(search || '').trim().toLowerCase();
  const normSlug = String(slug || '').trim().toLowerCase();
  const cappedLimit = Math.max(1, Math.min(MAX_LIST_LIMIT, Number(limit) || DEFAULT_LIST_LIMIT));

  const nowMs = Date.now();
  const dayAgoIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();

  // Lightweight KPI query across all channels (active + last 24h) so channel filters
  // never distort global KPI counts or adaptive polling cadence.
  const kpiQuery = SELECT.from(ContentPublishRuns)
    .columns('ID', 'status', 'startedAt', 'lastHeartbeatAt', 'modifiedAt', 'createdAt', 'slugs', 'actor', 'triggerSource', 'initiator')
    .where`status in ('QUEUED', 'RUNNING') or startedAt >= ${dayAgoIso}`;

  const listQuery = SELECT.from(ContentPublishRuns)
    .columns(...LIST_COLUMNS)
    .orderBy('startedAt desc', 'createdAt desc')
    .limit(normScope === 'mine' || normSearch || normSlug ? 250 : Math.max(cappedLimit, 100));
  if (VALID_CHANNELS.has(normChannel)) {
    listQuery.where({ channel: normChannel });
  }

  const [kpiRows, rows, matchCtx] = await Promise.all([
    kpiQuery,
    listQuery,
    resolveCallerMatchContext(user),
  ]);

  const dayAgoMs = nowMs - 24 * 60 * 60 * 1000;
  let activeCount = 0;
  let myActiveCount = 0;
  let succeeded24h = 0;
  let failed24h = 0;

  for (const r of kpiRows) {
    const stale = isRunStale(r, nowMs);
    if (ACTIVE_STATUSES.has(r.status) && !stale) {
      activeCount++;
      const slugs = parseJsonArray(r.slugs);
      if (isRunMine(r, slugs, matchCtx)) myActiveCount++;
    }
    const ts = r.startedAt ? new Date(r.startedAt).getTime() : 0;
    if (ts >= dayAgoMs) {
      if (r.status === 'SUCCESS' || r.status === 'PARTIAL') succeeded24h++;
      if (r.status === 'FAILED') failed24h++;
    }
  }

  const allDtos = rows.map((r) => formatRunDto(r, matchCtx, nowMs));
  const filtered = allDtos.filter((dto) => {
    if (normScope === 'mine' && !dto.isMine) return false;
    if (normStatus === 'ACTIVE') {
      if (!ACTIVE_STATUSES.has(dto.status)) return false;
    } else if (normStatus && normStatus !== 'ALL' && VALID_STATUSES.has(normStatus)) {
      if (dto.status !== normStatus) return false;
    }
    if (normSlug && !dto.slugs.includes(normSlug)) return false;
    if (normSearch) {
      const hay = [
        dto.githubRunId,
        dto.sourceRepo,
        dto.actor,
        dto.triggerSource,
        dto.summary,
        dto.errorSummary,
        dto.phaseLabel,
        dto.prNumber != null ? `#${dto.prNumber}` : '',
        ...dto.slugs,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(normSearch)) return false;
    }
    return true;
  });

  return {
    runs: filtered.slice(0, cappedLimit),
    totalMatched: filtered.length,
    activeCount,
    myActiveCount,
    succeeded24h,
    failed24h,
    pollIntervalMs: activeCount > 0 ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS,
    serverTime: new Date(nowMs).toISOString(),
  };
}

/**
 * Returns full detail + ordered phase/error logs for a single run (by UUID ID or githubRunId).
 */
export async function getPublishRunDetail({ runId, user } = {}) {
  const key = String(runId || '').trim();
  if (!key) return null;

  const { ContentPublishRuns, ContentPublishRunLogs } = cds.entities('com.sap.developers.ims');
  let row = await SELECT.one.from(ContentPublishRuns).where({ ID: key });
  if (!row) {
    row = await SELECT.one.from(ContentPublishRuns).where({ githubRunId: key });
  }
  if (!row) return null;

  const [logs, matchCtx] = await Promise.all([
    SELECT.from(ContentPublishRunLogs)
      .where({ run_ID: row.ID })
      .orderBy('timestamp asc', 'seq asc')
      .limit(MAX_DETAIL_LOGS),
    resolveCallerMatchContext(user),
  ]);

  const dto = formatRunDto(row, matchCtx, Date.now());
  return {
    ...dto,
    logs: logs.map((l) => ({
      ID: l.ID,
      seq: l.seq ?? 0,
      timestamp: l.timestamp ?? null,
      phase: l.phase ?? null,
      level: l.level || 'INFO',
      slug: l.slug ?? null,
      message: l.message ?? '',
      details: l.details ?? null,
    })),
  };
}
