// srv/jobs/secret-expiry-check.js
// Daily cron (04:11 UTC) — checks expiry and 21/30-day rotation metadata
// and surfaces warnings via the admin-shell notifications popover. Stateless
// — no per-row state in the schema; the popover queries live via
// /admin/secretWarnings() so today's warning state is always fresh.
//
// #1018: in addition to expiry, the cron now probes credstore presence for
// EVERY tracked row. A row whose `expiresAt` is far in the future but whose
// value never landed in credstore (or was silently lost during a binding
// transition) is treated as CRITICAL with reason='missing-value' so the
// popover and the daily PipelineLog both surface it.
//
// Returns a structured summary for the scheduler's PipelineLog row so admins
// can audit the daily run history.

import cds from '@sap/cds';
import { checkSecretPresence } from '../lib/secret-presence.js';
import * as alerting from '../lib/alerting.js';
import { collectSecretWarnings, assessCredential } from '../lib/credential-policy.js';
export { daysUntil, classifySeverity } from '../lib/credential-policy.js';

const LOG = cds.log('jobs/secret-expiry-check');

/**
 * Alert-decision policy for one expiry run. Pure — no I/O — so thresholds and
 * severities are unit-testable in isolation (mirrors buildRetryAlerts in
 * ngds-retry.js). Returns 0 or 1 SecretExpiringSoon alert.
 *
 * Severity ladder: any CRITICAL (already expired, or value missing from
 * credstore) is urgent → ERROR (routes to devrel-oncall). Warning-tier only
 * (expiring within WARNING_THRESHOLD_DAYS) → WARNING (routes to devrel-deploys).
 * Missing history and the 21-day target also warn. INFO-tier alone is silent —
 * it already shows in the admin
 * popover and would only add noise to an on-call channel.
 */
export function buildSecretExpiryAlerts({ critical = 0, warning = 0, criticalKeys = [], warningKeys = [] } = {}) {
  if (critical === 0 && warning === 0) return [];
  const parts = [];
  if (critical > 0) parts.push(`${critical} overdue, expired, or unavailable`);
  if (warning > 0) parts.push(`${warning} needing rotation or history review`);
  const bodyLines = [];
  if (criticalKeys.length) bodyLines.push(`Critical credentials: ${criticalKeys.join(', ')}`);
  if (warningKeys.length) bodyLines.push(`Rotation/history review: ${warningKeys.join(', ')}`);
  return [{
    eventType: 'SecretExpiringSoon',
    severity: critical > 0 ? 'ERROR' : 'WARNING',
    subject: `Secrets: ${parts.join(', ')}`,
    body: bodyLines.join('. ') || 'One or more tracked secrets need rotation.',
  }];
}

/**
 * Run the daily expiry check. Returns a structured summary for PipelineLog.
 *
 * The cron passes `force: true` to `checkSecretPresence` so the daily
 * probe bypasses the 5-min presence cache and always hits credstore fresh.
 *
 * @param {object} [deps] — Optional dependency-injection seam for tests.
 *   Use `deps.checkSecretPresence` to stub the credstore probe. Default is
 *   the shared implementation from srv/lib/secret-presence.js.
 * @returns {Promise<{ critical: number, warning: number, info: number,
 *                     missingValues: number, total: number,
 *                     criticalKeys: string[] }>}
 */
export async function runSecretExpiryCheck(deps = {}) {
  const probe = deps.checkSecretPresence ?? checkSecretPresence;
  const rows = deps.loadRows ? await deps.loadRows() : await SELECT.from(cds.entities('com.sap.developers.ims').Secrets)
    .columns('key', 'kind', 'expiresAt', 'lastRotatedAt');
  const now = deps.now ?? new Date();
  const counts = { critical: 0, warning: 0, info: 0, missingValues: 0 };
  const criticalKeys = [];
  const warningKeys = [];
  const warnings = await collectSecretWarnings(rows, { probe, force: true, now });
  for (const warning of warnings) {
    counts[warning.severity.toLowerCase()] += 1;
    if (warning.reason === 'missing-value') counts.missingValues += 1;
    if (warning.severity === 'CRITICAL') criticalKeys.push(warning.key);
    if (warning.severity === 'WARNING') warningKeys.push(warning.key);
    LOG[warning.severity === 'CRITICAL' ? 'warn' : 'info'](`credential ${warning.key}: ${warning.reason}`);
  }

  // Push-alert on findings (fail-open, DB-gated, no-op when disabled). Sits
  // BESIDE the popover/PipelineLog signals — never replaces them. Full key
  // lists (not the summary's truncated criticalKeys) go into the alert body,
  // themselves capped so a large backlog can't bloat the payload.
  for (const alert of buildSecretExpiryAlerts({
    critical: counts.critical,
    warning: counts.warning,
    criticalKeys: criticalKeys.slice(0, 10),
    warningKeys: warningKeys.slice(0, 10),
  })) {
    await alerting.raise({
      ...alert,
      category: 'ALERT',
      resource: { resourceName: 'secret-expiry-check', resourceType: 'job' },
    });
  }

  return {
    total: rows.length,
    critical: counts.critical,
    warning: counts.warning,
    info: counts.info,
    missingValues: counts.missingValues,
    missingHistory: rows.filter(row => { const assessment = assessCredential(row, now); return assessment.required && !assessment.historyRecorded; }).length,
    criticalKeys: criticalKeys.slice(0, 5),  // truncate for readable PipelineLog summary
  };
}
