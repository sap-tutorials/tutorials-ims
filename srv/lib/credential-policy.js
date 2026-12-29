// Metadata policy only: never retrieves, rotates, or revokes a credential.
// Secrets such as CONTENT_API_KEY, REBUILD_API_KEY, and ABAP_WORKSPACE_API_KEY
// are deliberately absent from CONFIGURATION_KEYS and EXTERNAL_KEYS so they
// receive the default 30-day rotation policy and Credential Store presence checks.
export const ROTATION_POLICY = Object.freeze({ maximumAgeDays: 30, targetRotationAgeDays: 21 });
const DAY = 86_400_000;
const CONFIGURATION_KEYS = new Set([
  'TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_FROM',
  'YOUTUBE_OAUTH_CLIENT_ID', 'GITHUB_CLIENT_ID', 'GITHUB_OIDC_IAS_CLIENT_ID',
  'APPROUTER_URL_DEV', 'APPROUTER_URL_PROD', 'CAP_SRV_URL_DEV', 'CAP_SRV_URL_PROD', 'CAP_SRV_URL_QA',
  'CHAT_DEPLOYMENT_ID', 'CHAT_MODEL_NAME', 'CHAT_REASONING_MODEL_NAME', 'CHAT_BATCH_MODEL_NAME',
]);
const EXTERNAL_KEYS = new Set(['AI_AUTHOR_AICORE_SERVICE_KEY']);
const RANK = { CRITICAL: 3, WARNING: 2, INFO: 1 };

export const rotationRequired = row => !CONFIGURATION_KEYS.has(row.key);
export const managesCredstorePresence = key => !EXTERNAL_KEYS.has(key);

export function daysUntil(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const expiry = new Date(expiresAt).getTime();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Number.isFinite(expiry) ? Math.floor((expiry - today) / DAY) : null;
}
export function classifySeverity(days) {
  if (days == null || !Number.isFinite(days)) return null;
  if (days <= 0) return 'CRITICAL';
  if (days <= 7) return 'WARNING';
  if (days <= 14) return 'INFO';
  return null;
}
function timestamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  // Reject normalized impossible calendar dates, rather than treating them as history.
  const calendar = value.slice(0, 10);
  if (new Date(`${calendar}T00:00:00Z`).toISOString().slice(0, 10) !== calendar) return null;
  return time;
}

export function assessCredential(row, now = new Date()) {
  const required = rotationRequired(row);
  const recorded = timestamp(row.lastRotatedAt);
  const expiry = timestamp(row.expiresAt);
  const validHistory = recorded !== null && recorded <= now.getTime();
  const deadline = required && validHistory ? recorded + ROTATION_POLICY.maximumAgeDays * DAY : null;
  const candidates = [];
  if (row.expiresAt && expiry === null) candidates.push({ severity: 'WARNING', reason: 'policy-metadata', daysRemaining: null });
  if (expiry !== null) {
    const days = daysUntil(new Date(expiry), now);
    const severity = classifySeverity(days);
    if (severity) candidates.push({ severity, reason: 'expiry', daysRemaining: days });
  }
  const ageDays = validHistory ? Math.floor((now.getTime() - recorded) / DAY) : null;
  if (required) {
    if (!validHistory) candidates.push({ severity: 'WARNING', reason: 'missing-history', daysRemaining: null });
    else {
      const days = Math.floor((deadline - now.getTime()) / DAY);
      const severity = now.getTime() >= deadline ? 'CRITICAL'
        : ageDays >= ROTATION_POLICY.targetRotationAgeDays ? 'WARNING' : classifySeverity(days);
      if (severity) candidates.push({ severity, reason: 'rotation-age', daysRemaining: days });
    }
  }
  // One warning per row; highest severity, then earliest known deadline wins.
  candidates.sort((a, b) => RANK[b.severity] - RANK[a.severity]
    || (a.daysRemaining ?? Infinity) - (b.daysRemaining ?? Infinity));
  const warning = candidates[0] ?? null;
  const due = [deadline, expiry].filter(value => value !== null);
  return {
    required, historyRecorded: validHistory, ageDays,
    deadlineAt: due.length ? new Date(Math.min(...due)).toISOString() : null,
    recommendedRotationAt: required && validHistory ? new Date(recorded + ROTATION_POLICY.targetRotationAgeDays * DAY).toISOString() : null,
    status: warning?.severity === 'CRITICAL' ? 'overdue'
      : warning?.reason === 'missing-history' || warning?.reason === 'policy-metadata' ? 'unknown'
      : warning ? 'due' : required ? 'current' : 'configuration',
    warning,
  };
}

export async function collectSecretWarnings(rows, { probe, force = false, now = new Date() }) {
  const warnings = await Promise.all(rows.map(async row => {
    let missing = false;
    if (managesCredstorePresence(row.key)) {
      try { missing = !await probe(row.key, { force }); } catch { missing = true; }
    }
    const assessment = assessCredential(row, now);
    const warning = missing ? { severity: 'CRITICAL', reason: 'missing-value', daysRemaining: null } : assessment.warning;
    if (!warning) return null;
    return { key: row.key, description: row.description ?? '', ...warning,
      rotationOwner: row.rotationOwner ?? '', rotationDocsUrl: row.rotationDocsUrl ?? '' };
  }));
  return warnings.filter(Boolean).sort((a, b) => RANK[b.severity] - RANK[a.severity]
    || (a.daysRemaining == null ? -1 : b.daysRemaining == null ? 1 : a.daysRemaining - b.daysRemaining));
}

export async function populateSecretPresence(rows, probe) {
  const array = Array.isArray(rows) ? rows : [rows];
  await Promise.all(array.filter(row => row?.key).map(async row => {
    if (!managesCredstorePresence(row.key)) { row.hasValue = null; return; }
    try { row.hasValue = await probe(row.key); } catch { row.hasValue = null; }
  }));
}
