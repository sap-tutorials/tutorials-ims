// srv/lib/abap-workspace-config.js
//
// Single source of truth for `abap.workspace.*` runtime tuning keys (#3664).
// Mirrors srv/lib/semaphore-sync/config-keys.js so AdminService.AbapWorkspaceConfig,
// srv/lib/abap-workspace-store.js, and nightly lifecycle jobs share identical
// keys, defaults, validation bounds, and hard clamps matching abap-cloud-rs.

import cds from '@sap/cds';
import { resolveDeployEnvironment } from './deploy-environment.js';

const CACHE_TTL_MS = 60_000;
const STATE_KEY = Symbol.for('com.sap.developers.ims:abap-workspace-config');
const _state = (globalThis[STATE_KEY] ??= {
  config: null,
  isProd: null,
  expiresAt: 0,
});

function isProdSpace() {
  return resolveDeployEnvironment().id === 'prod';
}

export const ABAP_WORKSPACE_CONFIG_KEYS = Object.freeze([
  Object.freeze({
    key: 'abap.workspace.enabled',
    field: 'enabled',
    label: 'Persistence enabled',
    valueType: 'bool',
    default: 'true',
    description:
      'Master kill-switch for persistent ABAP Cloud workspaces. Set to "false" to revert all clients to ephemeral/local mode immediately.',
  }),
  Object.freeze({
    key: 'abap.workspace.ttlDays',
    field: 'ttlDays',
    label: 'Inactivity TTL (days)',
    valueType: 'int',
    default: '30',
    min: 1,
    max: 365,
    description:
      'Number of days of inactivity before a persisted ABAP workspace expires and becomes eligible for cleanup.',
  }),
  Object.freeze({
    key: 'abap.workspace.warningDaysBeforeDelete',
    field: 'warningDaysBeforeDelete',
    label: 'Expiry warning window (days)',
    valueType: 'int',
    default: '5',
    min: 0,
    max: 60,
    description:
      'Days before scheduled deletion to warn users with customized workspaces via email and /me/#abap-sandbox banner (0 disables warning window).',
  }),
  Object.freeze({
    key: 'abap.workspace.warningEmailEnabled',
    field: 'warningEmailEnabled',
    label: 'Expiry warning emails enabled',
    valueType: 'bool',
    default: 'false',
    defaultResolver: () => (isProdSpace() ? 'true' : 'false'),
    description:
      'Send pre-deletion warning emails for customized workspaces. Defaults to "true" in PROD and "false" in non-PROD spaces unless overridden.',
  }),
  Object.freeze({
    key: 'abap.workspace.maxFiles',
    field: 'maxFiles',
    label: 'Max files per workspace',
    valueType: 'int',
    default: '20',
    min: 1,
    max: 20,
    description:
      'Maximum AFF source files per user workspace. Hard-clamped at 20 to match abap-cloud-rs MAX_WORKSPACE_FILES.',
  }),
  Object.freeze({
    key: 'abap.workspace.maxRawBytes',
    field: 'maxRawBytes',
    label: 'Max raw source bytes',
    valueType: 'int',
    default: '262144',
    min: 4096,
    max: 262144,
    description:
      'Maximum total uncompressed UTF-8 bytes per user workspace. Hard-clamped at 262144 (256 KiB) to match abap-cloud-rs.',
  }),
  Object.freeze({
    key: 'abap.workspace.maxFlushesPerDay',
    field: 'maxFlushesPerDay',
    label: 'Max saves per user per UTC day',
    valueType: 'int',
    default: '200',
    min: 10,
    max: 5000,
    description:
      'Per-user daily persistence write quota (resets at 00:00 UTC) to prevent runaway editor loops from amplifying HANA writes.',
  }),
  Object.freeze({
    key: 'abap.workspace.globalMaxWorkspaces',
    field: 'globalMaxWorkspaces',
    label: 'Global max workspaces',
    valueType: 'int',
    default: '25000',
    min: 10,
    max: 500000,
    description:
      'Global circuit breaker on total stored workspaces. New users fail open to ephemeral/local mode once reached.',
  }),
  Object.freeze({
    key: 'abap.workspace.globalMaxStorageMb',
    field: 'globalMaxStorageMb',
    label: 'Global max compressed storage (MB)',
    valueType: 'int',
    default: '1024',
    min: 16,
    max: 65536,
    description:
      'Global circuit breaker on total compressed BLOB storage across all workspaces (MiB). New users fail open to ephemeral mode once reached.',
  }),
  Object.freeze({
    key: 'abap.workspace.debounceMs',
    field: 'debounceMs',
    label: 'Client autosave debounce (ms)',
    valueType: 'int',
    default: '4000',
    min: 500,
    max: 60000,
    description:
      'Debounce window (milliseconds) advertised to Web IDE and ADT write-behind flushers.',
  }),
]);

export const ABAP_WORKSPACE_CONFIG_BY_KEY = new Map(
  ABAP_WORKSPACE_CONFIG_KEYS.map((d) => [d.key, d])
);

export const ABAP_WORKSPACE_CONFIG_KEY_SET = new Set(
  ABAP_WORKSPACE_CONFIG_KEYS.map((d) => d.key)
);

export const ABAP_WORKSPACE_CONFIG_KEY_NAMES = ABAP_WORKSPACE_CONFIG_KEYS.map((d) => d.key);

/**
 * Resolve the effective default string for a config key (dynamically evaluating
 * space-aware defaults such as `abap.workspace.warningEmailEnabled`).
 */
export function getDefaultAbapWorkspaceConfigValue(key) {
  const desc = ABAP_WORKSPACE_CONFIG_BY_KEY.get(key);
  if (!desc) return '';
  if (typeof desc.defaultResolver === 'function') {
    return String(desc.defaultResolver());
  }
  return String(desc.default ?? '');
}

/**
 * Strict validator used by AdminService.AbapWorkspaceConfig.setValue and tests.
 * Rejects unknown keys, malformed booleans/integers, and out-of-range numbers.
 *
 * @param {string} key
 * @param {unknown} rawValue
 * @returns {{ ok: true, normalized: string, parsed: boolean|number } | { ok: false, error: string }}
 */
export function validateAbapWorkspaceConfigValue(key, rawValue) {
  const desc = ABAP_WORKSPACE_CONFIG_BY_KEY.get(key);
  if (!desc) {
    return { ok: false, error: `Unknown ABAP workspace config key: ${key}` };
  }

  if (desc.valueType === 'bool') {
    if (typeof rawValue === 'boolean') {
      return { ok: true, normalized: rawValue ? 'true' : 'false', parsed: rawValue };
    }
    const s = String(rawValue ?? '').trim().toLowerCase();
    if (s === 'true' || s === 'false') {
      return { ok: true, normalized: s, parsed: s === 'true' };
    }
    return { ok: false, error: `${key} must be "true" or "false"` };
  }

  if (desc.valueType === 'int') {
    const s = typeof rawValue === 'number' && Number.isInteger(rawValue)
      ? String(rawValue)
      : String(rawValue ?? '').trim();
    if (!/^-?\d+$/.test(s)) {
      return { ok: false, error: `${key} must be an integer between ${desc.min} and ${desc.max}` };
    }
    const n = Number.parseInt(s, 10);
    if (!Number.isSafeInteger(n) || n < desc.min || n > desc.max) {
      return { ok: false, error: `${key} must be an integer between ${desc.min} and ${desc.max}` };
    }
    return { ok: true, normalized: String(n), parsed: n };
  }

  return { ok: false, error: `Unsupported valueType for ${key}` };
}

function parseWithClamp(desc, rawValue) {
  const effectiveRaw = rawValue != null ? String(rawValue).trim() : getDefaultAbapWorkspaceConfigValue(desc.key);
  if (desc.valueType === 'bool') {
    const low = effectiveRaw.toLowerCase();
    if (low === 'true') return true;
    if (low === 'false') return false;
    return getDefaultAbapWorkspaceConfigValue(desc.key) === 'true';
  }
  const n = Number.parseInt(effectiveRaw, 10);
  if (!Number.isFinite(n)) {
    return Number.parseInt(getDefaultAbapWorkspaceConfigValue(desc.key), 10);
  }
  const clampedLow = desc.min != null ? Math.max(desc.min, n) : n;
  return desc.max != null ? Math.min(desc.max, clampedLow) : clampedLow;
}

/**
 * Resolve all `abap.workspace.*` settings from `ImsConfig` with 60s caching,
 * dynamic PROD/DEV warning-email default, and defensive clamping against
 * direct DB edits.
 *
 * @param {object} [db] Optional CAP transaction/service runner.
 */
export async function getAbapWorkspaceConfig(db) {
  const prod = isProdSpace();
  const now = Date.now();
  if (!db && _state.config && _state.isProd === prod && now < _state.expiresAt) {
    return { ..._state.config };
  }

  const byKey = Object.create(null);
  try {
    const { ImsConfig } = cds.entities('com.sap.developers.ims');
    if (ImsConfig) {
      const q = SELECT.from(ImsConfig)
        .columns('key', 'value')
        .where({ key: { in: ABAP_WORKSPACE_CONFIG_KEY_NAMES } });
      const rows = await (db ? db.run(q) : q);
      for (const r of rows || []) {
        if (r?.key && r.value != null) byKey[r.key] = String(r.value);
      }
    }
  } catch (err) {
    cds.log('abap-workspace').warn(`ImsConfig read failed, using defaults: ${err.message}`);
  }

  const config = {};
  for (const desc of ABAP_WORKSPACE_CONFIG_KEYS) {
    const raw = Object.prototype.hasOwnProperty.call(byKey, desc.key) ? byKey[desc.key] : null;
    config[desc.field] = parseWithClamp(desc, raw);
  }

  if (!db) {
    _state.config = config;
    _state.isProd = prod;
    _state.expiresAt = now + CACHE_TTL_MS;
  }

  return { ...config };
}

/**
 * Bust the 60s in-memory config cache (called by AdminService after setValue /
 * resetToDefault and by unit tests).
 */
export function invalidateAbapWorkspaceConfigCache() {
  _state.config = null;
  _state.isProd = null;
  _state.expiresAt = 0;
}
