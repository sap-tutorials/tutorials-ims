// srv/lib/publish-monitor.js
//
// Workspace-first shim for `@tutorials/core/publish-monitor.js` (issue #3447).
// Resolves from `@tutorials/core` in local dev/unit tests and from the bundled
// `srv/lib/_shared/core.bundle.mjs` in CF production deployments.

let mod;
try {
  mod = await import('@tutorials/core/publish-monitor.js');
} catch {
  mod = await import('./_shared/core.bundle.mjs');
}

export const {
  VALID_CHANNELS,
  VALID_STATUSES,
  TERMINAL_STATUSES,
  ACTIVE_STATUSES,
  VALID_LOG_LEVELS,
  ACTIVE_POLL_INTERVAL_MS,
  IDLE_POLL_INTERVAL_MS,
  STALE_HEARTBEAT_MS,
  PHASE_DEFINITIONS,
  normalizeChannel,
  normalizeMode,
  normalizeStatus,
  normalizePhase,
  defaultPhaseLabel,
  computePublishBatchPct,
  normalizeSlugs,
  parseJsonArray,
  buildPreviewUrls,
  isRunStale,
  computeReadinessMessage,
  parseIsoTimestamp,
  sanitizeHttpsUrl,
  recordPublishMonitorEvent,
  listPublishRunsForCaller,
  getPublishRunDetail,
} = mod;
