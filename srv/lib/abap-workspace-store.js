// srv/lib/abap-workspace-store.js
//
// Core persistence store for per-user ABAP Cloud Playground workspaces (#3664).
//
// HANA safety rule: NEVER select `bundleGzip` alongside metadata in one CDS QL
// query (HANA LOB locators expire). Metadata queries (`getWorkspaceStats`,
// conflict checks, global circuit breaker) read pure scalar columns via CDS QL;
// BLOB reads/writes use raw `db.run()` on HANA (matching packages/content/
// content-store.js) and standard CDS QL on SQLite unit tests.

import { gzipSync, gunzipSync } from 'node:zlib';
import cds from '@sap/cds';
import { getAbapWorkspaceConfig } from './abap-workspace-config.js';
import { signServiceRequest } from './abap-workspace-hmac.js';
import { resolveSecret } from './secret-resolver.js';

const DAY_MS = 86_400_000;
const LAST_ACCESSED_THROTTLE_MS = 3_600_000; // 1 hour
const MAX_DECOMPRESSED_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MiB guard against gzip bombs
const ADT_EVICT_TIMEOUT_MS = 3_000;
const HANA_TABLE = 'COM_SAP_DEVELOPERS_IMS_ABAPPLAYGROUNDWORKSPACES';

const METADATA_COLUMNS = [
  'ID',
  'user_ID',
  'revision',
  'starterId',
  'activeFile',
  'fileCount',
  'rawBytes',
  'compressedBytes',
  'objectSummaryJson',
  'lastClient',
  'isCustomized',
  'lastAccessedAt',
  'expiresAt',
  'expiryWarningSentAt',
  'flushesToday',
  'flushDay',
];

// Verbatim starter objects from sap-tutorials/abap-cloud-rs
// (crates/abap-cloud-adt/src/starter.rs).
const STARTER_HELLO_CLASS_MAIN = `CLASS zcl_demo_hello DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
    CLASS-METHODS greet
      IMPORTING iv_name          TYPE string
      RETURNING VALUE(rv_result) TYPE string.
ENDCLASS.

CLASS zcl_demo_hello IMPLEMENTATION.
  METHOD greet.
    rv_result = |Hello, { iv_name }! Welcome to ABAP Cloud Playground.|.
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    out->write( greet( \`ABAP Cloud Developer\` ) ).

    SELECT carrier_id, connection_id, flight_date, price, currency_code
      FROM /dmo/flight
      INTO TABLE @FINAL(lt_flights)
      UP TO 5 ROWS.

    out->write( |Found { lines( lt_flights ) } sample flights from /DMO/FLIGHT:| ).
    out->write( lt_flights ).
  ENDMETHOD.
ENDCLASS.
`;

const STARTER_HELLO_CLASS_TESTS = `CLASS ltcl_demo_hello DEFINITION FINAL FOR TESTING
  DURATION SHORT
  RISK LEVEL HARMLESS.

  PRIVATE SECTION.
    METHODS test_greet FOR TESTING.
ENDCLASS.

CLASS ltcl_demo_hello IMPLEMENTATION.
  METHOD test_greet.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_demo_hello=>greet( \`VS Code\` )
      exp = \`Hello, VS Code! Welcome to ABAP Cloud Playground.\` ).
  ENDMETHOD.
ENDCLASS.
`;

const STARTER_FLIGHT_DDLS = `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Demo Flight View Entity'
define view entity ZI_DEMO_FLIGHT
  as select from /dmo/flight as Flight
    inner join   /dmo/carrier as Carrier
      on Flight.carrier_id = Carrier.carrier_id
{
  key Flight.carrier_id     as CarrierId,
  key Flight.connection_id  as ConnectionId,
  key Flight.flight_date    as FlightDate,
      Carrier.name          as CarrierName,
      Flight.price          as Price,
      Flight.currency_code  as CurrencyCode,
      Flight.seats_max      as SeatsMax,
      Flight.seats_occupied as SeatsOccupied
}
`;

export const DEFAULT_STARTER_FILES = Object.freeze([
  Object.freeze({ name: 'zcl_demo_hello.clas.abap', content: STARTER_HELLO_CLASS_MAIN }),
  Object.freeze({ name: 'zcl_demo_hello.clas.testclasses.abap', content: STARTER_HELLO_CLASS_TESTS }),
  Object.freeze({ name: 'zi_demo_flight.ddls.asddls', content: STARTER_FLIGHT_DDLS }),
]);

// Longest-first suffix table matching crates/abap-cloud-aff/src/lib.rs.
const AFF_EXTENSION_SPECS = Object.freeze([
  Object.freeze({ ext: '.clas.testclasses.abap', type: 'CLAS' }),
  Object.freeze({ ext: '.clas.locals_def.abap', type: 'CLAS' }),
  Object.freeze({ ext: '.clas.locals_imp.abap', type: 'CLAS' }),
  Object.freeze({ ext: '.clas.abap', type: 'CLAS' }),
  Object.freeze({ ext: '.intf.abap', type: 'INTF' }),
  Object.freeze({ ext: '.ddls.asddls', type: 'DDLS' }),
  Object.freeze({ ext: '.ddls.acds', type: 'DDLS' }),
  Object.freeze({ ext: '.bdef.asbdef', type: 'BDEF' }),
  Object.freeze({ ext: '.bdef.acds', type: 'BDEF' }),
  Object.freeze({ ext: '.ddlx.asddlx', type: 'DDLX' }),
  Object.freeze({ ext: '.ddlx.acds', type: 'DDLX' }),
  Object.freeze({ ext: '.dcls.asdcls', type: 'DCLS' }),
  Object.freeze({ ext: '.dcls.acds', type: 'DCLS' }),
  Object.freeze({ ext: '.dcl.acds', type: 'DCLS' }),
  Object.freeze({ ext: '.srvd.assrvd', type: 'SRVD' }),
  Object.freeze({ ext: '.srvd.acds', type: 'SRVD' }),
  Object.freeze({ ext: '.tabl.abap', type: 'TABL' }),
  Object.freeze({ ext: '.tabl.acds', type: 'TABL' }),
  Object.freeze({ ext: '.asddls', type: 'DDLS' }),
  Object.freeze({ ext: '.asbdef', type: 'BDEF' }),
  Object.freeze({ ext: '.asddlx', type: 'DDLX' }),
  Object.freeze({ ext: '.asdcls', type: 'DCLS' }),
  Object.freeze({ ext: '.assrvd', type: 'SRVD' }),
  Object.freeze({ ext: '.astabl', type: 'TABL' }),
  Object.freeze({ ext: '.ddls', type: 'DDLS' }),
  Object.freeze({ ext: '.bdef', type: 'BDEF' }),
  Object.freeze({ ext: '.ddlx', type: 'DDLX' }),
  Object.freeze({ ext: '.dcls', type: 'DCLS' }),
  Object.freeze({ ext: '.dcl', type: 'DCLS' }),
  Object.freeze({ ext: '.srvd', type: 'SRVD' }),
  Object.freeze({ ext: '.tabl', type: 'TABL' }),
  Object.freeze({ ext: '.acds', type: 'DDLS' }),
  Object.freeze({ ext: '.abap', type: 'CLAS' }),
]);

export const SUPPORTED_AFF_EXTENSIONS = Object.freeze(AFF_EXTENSION_SPECS.map((s) => s.ext));

const SAFE_FILENAME_RE = /^[a-z0-9_][a-z0-9_.-]*$/i;

function classifyAffFile(fileName) {
  const low = String(fileName || '').toLowerCase();
  for (const spec of AFF_EXTENSION_SPECS) {
    if (low.endsWith(spec.ext)) {
      const stem = low.slice(0, low.length - spec.ext.length);
      if (stem.length > 0 && !stem.includes('.')) {
        return { type: spec.type, name: stem.toUpperCase(), ext: spec.ext };
      }
      return null;
    }
  }
  return null;
}

function normalizeLineEndings(s) {
  return String(s ?? '').replace(/\r\n/g, '\n');
}

function isHanaDb(db) {
  const target = db || cds.db;
  return target?.options?.kind === 'hana' || target?.kind === 'hana' || target?.constructor?.name === 'HANAService';
}

async function toBuffer(val) {
  if (val == null) return null;
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  if (typeof val === 'string') return Buffer.from(val, 'base64');
  if (typeof val[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of val) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  if (typeof val.read === 'function') {
    return new Promise((resolve, reject) => {
      const chunks = [];
      val.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      val.on('end', () => resolve(Buffer.concat(chunks)));
      val.on('error', reject);
    });
  }
  return null;
}

/**
 * Validate an array of AFF workspace source files against security rules and
 * configured per-user quotas (`cfg.maxFiles`, `cfg.maxRawBytes`).
 */
export function validateWorkspaceFiles(files, cfg) {
  const maxFiles = cfg?.maxFiles ?? 20;
  const maxRawBytes = cfg?.maxRawBytes ?? 262144;

  if (!Array.isArray(files)) {
    return {
      ok: false,
      status: 400,
      errorCode: 'invalid_files',
      message: 'Workspace files must be an array of { name, content } entries.',
    };
  }

  if (files.length > maxFiles) {
    return {
      ok: false,
      status: 413,
      errorCode: 'quota_exceeded',
      message: `Workspace exceeds maximum file limit (${files.length} > ${maxFiles}).`,
    };
  }

  const seen = new Set();
  const normalized = [];
  let rawBytes = 0;

  for (const item of files) {
    if (!item || typeof item !== 'object') {
      return {
        ok: false,
        status: 400,
        errorCode: 'invalid_files',
        message: 'Each workspace file must be an object with string name and content.',
      };
    }
    const { name, content, active } = item;
    if (typeof name !== 'string' || typeof content !== 'string') {
      return {
        ok: false,
        status: 400,
        errorCode: 'invalid_files',
        message: 'Each workspace file must have string name and content.',
      };
    }
    const trimmedName = name.trim();
    if (
      !trimmedName ||
      trimmedName.length > 128 ||
      trimmedName.includes('..') ||
      trimmedName.includes('/') ||
      trimmedName.includes('\\') ||
      trimmedName.includes('\0') ||
      !SAFE_FILENAME_RE.test(trimmedName)
    ) {
      return {
        ok: false,
        status: 400,
        errorCode: 'invalid_filename',
        message: `Invalid workspace filename: "${name}".`,
      };
    }

    const canonicalName = trimmedName.toLowerCase();
    if (!classifyAffFile(canonicalName)) {
      return {
        ok: false,
        status: 400,
        errorCode: 'unsupported_extension',
        message: `Unsupported ABAP/AFF file extension for "${canonicalName}".`,
      };
    }

    if (seen.has(canonicalName)) {
      return {
        ok: false,
        status: 400,
        errorCode: 'duplicate_filename',
        message: `Duplicate workspace filename: "${canonicalName}".`,
      };
    }
    seen.add(canonicalName);

    const bytes = Buffer.byteLength(content, 'utf8');
    rawBytes += bytes;
    if (rawBytes > maxRawBytes) {
      return {
        ok: false,
        status: 413,
        errorCode: 'quota_exceeded',
        message: `Workspace exceeds maximum size (${rawBytes} > ${maxRawBytes} bytes).`,
      };
    }

    const entry = { name: canonicalName, content };
    if (typeof active === 'boolean') entry.active = active;
    normalized.push(entry);
  }

  return {
    ok: true,
    files: normalized,
    fileCount: normalized.length,
    rawBytes,
  };
}

/**
 * Build normalized object inventory metadata stored in `objectSummaryJson`.
 * @param {Array<{ name: string, content: string, active?: boolean }>} files
 * @returns {Array<{ type: string, name: string, file: string, active: boolean, bytes: number }>}
 */
export function buildObjectSummary(files) {
  if (!Array.isArray(files)) return [];
  return files.map((f) => {
    const file = String(f?.name || '').toLowerCase();
    const info = classifyAffFile(file);
    return {
      type: info?.type ?? 'CLAS',
      name: info?.name ?? file.toUpperCase(),
      file,
      active: f?.active !== false,
      bytes: Buffer.byteLength(String(f?.content ?? ''), 'utf8'),
    };
  });
}

const DEFAULT_STARTER_MAP = new Map(
  DEFAULT_STARTER_FILES.map((f) => [f.name.toLowerCase(), normalizeLineEndings(f.content)])
);

/**
 * Returns `false` iff the normalized set of files and contents equals
 * `DEFAULT_STARTER_FILES` (ignoring CRLF vs LF differences).
 */
export function computeIsCustomized(files) {
  if (!Array.isArray(files) || files.length !== DEFAULT_STARTER_MAP.size) {
    return true;
  }
  const seen = new Set();
  for (const f of files) {
    const key = String(f?.name || '').trim().toLowerCase();
    if (!DEFAULT_STARTER_MAP.has(key) || seen.has(key)) return true;
    seen.add(key);
    if (normalizeLineEndings(f?.content) !== DEFAULT_STARTER_MAP.get(key)) {
      return true;
    }
  }
  return seen.size !== DEFAULT_STARTER_MAP.size;
}

async function readBundleBlob(userId, db) {
  const target = db || cds.db;
  if (isHanaDb(target)) {
    const rows = await target.run(
      `SELECT TOP 1 "BUNDLEGZIP" FROM "${HANA_TABLE}" WHERE "USER_ID" = ?`,
      [userId]
    );
    const raw = rows?.[0]?.BUNDLEGZIP ?? rows?.[0]?.bundleGzip ?? null;
    return toBuffer(raw);
  }
  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const q = SELECT.one.from(AbapPlaygroundWorkspaces).columns('bundleGzip').where({ user_ID: userId });
  const row = await (db ? db.run(q) : q);
  return toBuffer(row?.bundleGzip ?? null);
}

async function writeWorkspaceRow({ existing, rowId, metadata, bundleGzip, db }) {
  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const target = db || cds.db;
  const hana = isHanaDb(target);

  if (existing) {
    const setPayload = hana ? { ...metadata } : { ...metadata, bundleGzip };
    const q = UPDATE(AbapPlaygroundWorkspaces).where({ ID: existing.ID }).set(setPayload);
    await (db ? db.run(q) : q);
    if (hana) {
      await target.run(
        `UPDATE "${HANA_TABLE}" SET "BUNDLEGZIP" = ? WHERE "ID" = ?`,
        [bundleGzip, existing.ID]
      );
    }
    return existing.ID;
  }

  const insertPayload = hana
    ? { ID: rowId, ...metadata }
    : { ID: rowId, ...metadata, bundleGzip };
  const q = INSERT.into(AbapPlaygroundWorkspaces).entries(insertPayload);
  await (db ? db.run(q) : q);
  if (hana) {
    await target.run(
      `UPDATE "${HANA_TABLE}" SET "BUNDLEGZIP" = ? WHERE "ID" = ?`,
      [bundleGzip, rowId]
    );
  }
  return rowId;
}

/**
 * Metadata-only workspace statistics (NEVER selects `bundleGzip`).
 */
export async function getWorkspaceStats(userId, { db, now = new Date() } = {}) {
  const cfg = await getAbapWorkspaceConfig(db);
  const empty = {
    enabled: cfg.enabled,
    exists: false,
    revision: 0,
    fileCount: 0,
    maxFiles: cfg.maxFiles,
    rawBytes: 0,
    maxRawBytes: cfg.maxRawBytes,
    compressedBytes: 0,
    isCustomized: false,
    lastClient: null,
    lastAccessedAt: null,
    expiresAt: null,
    expiryWarningSentAt: null,
    warningDaysBeforeDelete: cfg.warningDaysBeforeDelete,
    ttlDays: cfg.ttlDays,
    inWarningWindow: false,
    objectsJson: '[]',
  };

  if (!userId) return empty;

  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const q = SELECT.one.from(AbapPlaygroundWorkspaces)
    .columns(...METADATA_COLUMNS)
    .where({ user_ID: userId });
  const row = await (db ? db.run(q) : q);
  if (!row) return empty;

  const nowMs = now.getTime();
  const expiresMs = row.expiresAt ? new Date(row.expiresAt).getTime() : null;
  const warningWindowMs = cfg.warningDaysBeforeDelete * DAY_MS;
  const inWarningWindow = Boolean(
    row.expiryWarningSentAt != null ||
    (expiresMs != null && Number.isFinite(expiresMs) && cfg.warningDaysBeforeDelete > 0 && (expiresMs - nowMs) <= warningWindowMs)
  );

  return {
    enabled: cfg.enabled,
    exists: true,
    revision: Number(row.revision ?? 1),
    fileCount: Number(row.fileCount ?? 0),
    maxFiles: cfg.maxFiles,
    rawBytes: Number(row.rawBytes ?? 0),
    maxRawBytes: cfg.maxRawBytes,
    compressedBytes: Number(row.compressedBytes ?? 0),
    isCustomized: Boolean(row.isCustomized),
    lastClient: row.lastClient ?? null,
    lastAccessedAt: row.lastAccessedAt ?? null,
    expiresAt: row.expiresAt ?? null,
    expiryWarningSentAt: row.expiryWarningSentAt ?? null,
    warningDaysBeforeDelete: cfg.warningDaysBeforeDelete,
    ttlDays: cfg.ttlDays,
    inWarningWindow,
    objectsJson: row.objectSummaryJson || '[]',
  };
}

/**
 * Load a user's workspace (metadata via CDS QL + `bundleGzip` separately via
 * HANA-safe raw `db.run()` on HANA or CDS QL on SQLite).
 * Throttles `lastAccessedAt`/`expiresAt` refresh to once per hour (or
 * immediately when `expiryWarningSentAt` is set).
 */
export async function getWorkspace(userId, { db, now = new Date() } = {}) {
  const cfg = await getAbapWorkspaceConfig(db);
  const empty = {
    enabled: cfg.enabled,
    exists: false,
    revision: 0,
    starterId: 'default',
    activeFile: 'zcl_demo_hello.clas.abap',
    isCustomized: false,
    lastClient: null,
    expiresAt: null,
    fileCount: 0,
    maxFiles: cfg.maxFiles,
    rawBytes: 0,
    maxRawBytes: cfg.maxRawBytes,
    debounceMs: cfg.debounceMs,
    files: [],
  };

  if (!userId) return empty;

  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const q = SELECT.one.from(AbapPlaygroundWorkspaces)
    .columns(...METADATA_COLUMNS)
    .where({ user_ID: userId });
  const meta = await (db ? db.run(q) : q);
  if (!meta) return empty;

  const blobBuf = await readBundleBlob(userId, db);
  let bundle = { v: 1, starterId: meta.starterId || 'default', activeFile: meta.activeFile || 'zcl_demo_hello.clas.abap', files: [] };
  if (blobBuf && blobBuf.length > 0) {
    const jsonBuf = gunzipSync(blobBuf, { maxOutputLength: MAX_DECOMPRESSED_BUNDLE_BYTES });
    const parsed = JSON.parse(jsonBuf.toString('utf8'));
    if (parsed && typeof parsed === 'object') {
      bundle = parsed;
    }
  }

  let expiresAt = meta.expiresAt ?? null;
  const nowMs = now.getTime();
  const lastAccessedMs = meta.lastAccessedAt ? new Date(meta.lastAccessedAt).getTime() : 0;
  const shouldRefresh =
    meta.expiryWarningSentAt != null ||
    !meta.lastAccessedAt ||
    !Number.isFinite(lastAccessedMs) ||
    (nowMs - lastAccessedMs) >= LAST_ACCESSED_THROTTLE_MS;

  if (shouldRefresh) {
    const nowIso = now.toISOString();
    expiresAt = new Date(nowMs + cfg.ttlDays * DAY_MS).toISOString();
    const uq = UPDATE(AbapPlaygroundWorkspaces)
      .where({ ID: meta.ID })
      .set({
        lastAccessedAt: nowIso,
        expiresAt,
        expiryWarningSentAt: null,
      });
    await (db ? db.run(uq) : uq);
  }

  return {
    enabled: cfg.enabled,
    exists: true,
    revision: Number(meta.revision ?? 1),
    starterId: bundle.starterId || meta.starterId || 'default',
    activeFile: bundle.activeFile || meta.activeFile || 'zcl_demo_hello.clas.abap',
    isCustomized: Boolean(meta.isCustomized),
    lastClient: meta.lastClient ?? null,
    expiresAt,
    fileCount: Number(meta.fileCount ?? 0),
    maxFiles: cfg.maxFiles,
    rawBytes: Number(meta.rawBytes ?? 0),
    maxRawBytes: cfg.maxRawBytes,
    debounceMs: cfg.debounceMs,
    files: Array.isArray(bundle.files) ? bundle.files : [],
  };
}

/**
 * Persist a user's AFF workspace with quota checks, optimistic `revision`
 * concurrency, daily flush limits, global capacity circuit breaker, and
 * HANA-safe BLOB persistence.
 */
export async function saveWorkspace(
  userId,
  { files, expectedRevision, client = 'web-ide', starterId, activeFile } = {},
  { db, now = new Date() } = {}
) {
  const cfg = await getAbapWorkspaceConfig(db);

  if (!cfg.enabled) {
    return {
      ok: false,
      status: 503,
      revision: 0,
      fileCount: 0,
      rawBytes: 0,
      compressedBytes: 0,
      isCustomized: false,
      expiresAt: null,
      conflict: false,
      currentRevision: null,
      lastClient: null,
      ephemeralFallback: true,
      errorCode: 'disabled',
      message: 'ABAP workspace persistence is currently disabled.',
    };
  }

  if (!userId || typeof userId !== 'string') {
    return {
      ok: false,
      status: 400,
      revision: 0,
      fileCount: 0,
      rawBytes: 0,
      compressedBytes: 0,
      isCustomized: false,
      expiresAt: null,
      conflict: false,
      currentRevision: null,
      lastClient: null,
      ephemeralFallback: false,
      errorCode: 'invalid_user',
      message: 'Valid userId is required.',
    };
  }

  const validation = validateWorkspaceFiles(files, cfg);
  if (!validation.ok) {
    return {
      ok: false,
      status: validation.status,
      revision: 0,
      fileCount: 0,
      rawBytes: 0,
      compressedBytes: 0,
      isCustomized: false,
      expiresAt: null,
      conflict: false,
      currentRevision: null,
      lastClient: null,
      ephemeralFallback: false,
      errorCode: validation.errorCode,
      message: validation.message,
    };
  }

  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const existingQ = SELECT.one.from(AbapPlaygroundWorkspaces)
    .columns('ID', 'revision', 'lastClient', 'flushesToday', 'flushDay', 'starterId', 'activeFile')
    .where({ user_ID: userId });
  const existing = await (db ? db.run(existingQ) : existingQ);

  const todayUtc = now.toISOString().slice(0, 10);
  let prevFlushesToday = 0;

  if (!existing) {
    // Global capacity circuit breaker (new users only — existing users can still update/shrink)
    const aggQ = SELECT.one.from(AbapPlaygroundWorkspaces)
      .columns('count(ID) as totalCount', 'sum(compressedBytes) as totalCompressedBytes');
    const agg = await (db ? db.run(aggQ) : aggQ);
    const totalCount = Number(agg?.totalCount ?? 0);
    const totalCompressedBytes = Number(agg?.totalCompressedBytes ?? 0);
    const maxStorageBytes = cfg.globalMaxStorageMb * 1024 * 1024;
    if (totalCount >= cfg.globalMaxWorkspaces || totalCompressedBytes >= maxStorageBytes) {
      return {
        ok: false,
        status: 503,
        revision: 0,
        fileCount: 0,
        rawBytes: 0,
        compressedBytes: 0,
        isCustomized: false,
        expiresAt: null,
        conflict: false,
        currentRevision: null,
        lastClient: null,
        ephemeralFallback: true,
        errorCode: 'capacity_exceeded',
        message: 'Global ABAP workspace storage capacity reached; continuing in ephemeral mode.',
      };
    }
  } else {
    // Optimistic concurrency check
    if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== existing.revision) {
      return {
        ok: false,
        status: 409,
        revision: existing.revision,
        fileCount: 0,
        rawBytes: 0,
        compressedBytes: 0,
        isCustomized: false,
        expiresAt: null,
        conflict: true,
        currentRevision: existing.revision,
        lastClient: existing.lastClient ?? null,
        ephemeralFallback: false,
        errorCode: 'revision_conflict',
        message: `Workspace revision conflict: expected ${expectedRevision}, current is ${existing.revision}.`,
      };
    }

    // Daily flush quota check (UTC day)
    const prevFlushDay = existing.flushDay ? String(existing.flushDay).slice(0, 10) : null;
    prevFlushesToday = prevFlushDay === todayUtc ? Number(existing.flushesToday || 0) : 0;
    if (prevFlushesToday >= cfg.maxFlushesPerDay) {
      return {
        ok: false,
        status: 429,
        revision: existing.revision,
        fileCount: 0,
        rawBytes: 0,
        compressedBytes: 0,
        isCustomized: false,
        expiresAt: null,
        conflict: false,
        currentRevision: existing.revision,
        lastClient: existing.lastClient ?? null,
        ephemeralFallback: false,
        errorCode: 'daily_flush_limit',
        message: `Daily workspace save limit reached (${cfg.maxFlushesPerDay}/day). Try again after 00:00 UTC.`,
      };
    }
  }

  const resolvedStarterId = String(starterId || existing?.starterId || 'default').slice(0, 64);
  const resolvedActiveFile = String(
    activeFile || existing?.activeFile || validation.files[0]?.name || 'zcl_demo_hello.clas.abap'
  ).slice(0, 128);
  const resolvedClient = String(client || 'web-ide').slice(0, 32);

  const bundlePayload = {
    v: 1,
    starterId: resolvedStarterId,
    activeFile: resolvedActiveFile,
    files: validation.files,
  };
  const bundleGzip = gzipSync(Buffer.from(JSON.stringify(bundlePayload), 'utf8'));
  const compressedBytes = bundleGzip.length;
  const objectSummaryJson = JSON.stringify(buildObjectSummary(validation.files));
  const isCustomized = computeIsCustomized(validation.files);
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + cfg.ttlDays * DAY_MS).toISOString();
  const nextRevision = existing ? existing.revision + 1 : 1;
  const nextFlushesToday = prevFlushesToday + 1;

  const metadata = {
    user_ID: userId,
    revision: nextRevision,
    starterId: resolvedStarterId,
    activeFile: resolvedActiveFile,
    fileCount: validation.fileCount,
    rawBytes: validation.rawBytes,
    compressedBytes,
    objectSummaryJson,
    lastClient: resolvedClient,
    isCustomized,
    lastAccessedAt: nowIso,
    expiresAt,
    expiryWarningSentAt: null,
    flushesToday: nextFlushesToday,
    flushDay: todayUtc,
  };

  try {
    await writeWorkspaceRow({
      existing,
      rowId: existing?.ID || cds.utils.uuid(),
      metadata,
      bundleGzip,
      db,
    });
  } catch (err) {
    if (!existing && (/unique|duplicate/i.test(String(err?.message ?? '')) || err?.code === 'UNIQUE_CONSTRAINT_VIOLATION')) {
      const latest = await (db
        ? db.run(SELECT.one.from(AbapPlaygroundWorkspaces).columns('revision', 'lastClient').where({ user_ID: userId }))
        : SELECT.one.from(AbapPlaygroundWorkspaces).columns('revision', 'lastClient').where({ user_ID: userId }));
      return {
        ok: false,
        status: 409,
        revision: latest?.revision ?? 1,
        fileCount: 0,
        rawBytes: 0,
        compressedBytes: 0,
        isCustomized: false,
        expiresAt: null,
        conflict: true,
        currentRevision: latest?.revision ?? 1,
        lastClient: latest?.lastClient ?? null,
        ephemeralFallback: false,
        errorCode: 'revision_conflict',
        message: 'Concurrent workspace creation detected; reload and retry.',
      };
    }
    throw err;
  }

  return {
    ok: true,
    status: 200,
    revision: nextRevision,
    fileCount: validation.fileCount,
    rawBytes: validation.rawBytes,
    compressedBytes,
    isCustomized,
    expiresAt,
    conflict: false,
    currentRevision: nextRevision,
    lastClient: resolvedClient,
    ephemeralFallback: false,
    errorCode: null,
    message: null,
  };
}

/**
 * Extend a user's workspace TTL and clear any pending expiry warning.
 */
export async function keepAliveWorkspace(userId, { db, now = new Date() } = {}) {
  if (!userId) {
    return { ok: false, expiresAt: null, expiryWarningSentAt: null };
  }
  const cfg = await getAbapWorkspaceConfig(db);
  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const q = SELECT.one.from(AbapPlaygroundWorkspaces).columns('ID').where({ user_ID: userId });
  const existing = await (db ? db.run(q) : q);
  if (!existing) {
    return { ok: false, expiresAt: null, expiryWarningSentAt: null };
  }

  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + cfg.ttlDays * DAY_MS).toISOString();
  const uq = UPDATE(AbapPlaygroundWorkspaces)
    .where({ ID: existing.ID })
    .set({
      lastAccessedAt: nowIso,
      expiresAt,
      expiryWarningSentAt: null,
    });
  await (db ? db.run(uq) : uq);

  return {
    ok: true,
    expiresAt,
    expiryWarningSentAt: null,
  };
}

/**
 * Best-effort HMAC-signed eviction notification to abap-cloud-mcp so active
 * VS Code ADT sessions drop stale RAM buffers on /me/ reset. Never throws.
 */
export async function notifyAdtEvictUser(userId, { fetchImpl = globalThis.fetch } = {}) {
  if (!userId || typeof fetchImpl !== 'function') return { notified: false, reason: 'unavailable' };
  const baseUrl = String(process.env.ABAP_MCP_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return { notified: false, reason: 'no_url' };

  const secret = await resolveSecret('ABAP_WORKSPACE_API_KEY', { logTag: '[abap-workspace]' });
  if (!secret) return { notified: false, reason: 'no_secret' };

  const pathname = '/internal/adt/evict-user';
  const rawBody = JSON.stringify({ userId });
  const { ts, sig } = signServiceRequest(secret, 'POST', pathname, rawBody);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ADT_EVICT_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${baseUrl}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Abap-Auth-Ts': ts,
        'X-Abap-Auth-Sig': sig,
      },
      body: rawBody,
      signal: ac.signal,
    });
    if (!res?.ok) {
      cds.log('abap-workspace').warn(`ADT evict-user returned HTTP ${res?.status ?? 'unknown'} for user ${userId}`);
      return { notified: false, status: res?.status ?? null };
    }
    return { notified: true, status: res.status };
  } catch (err) {
    cds.log('abap-workspace').warn(`ADT evict-user failed (best-effort, ignored): ${err?.message ?? err}`);
    return { notified: false, reason: err?.name || 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reset a user's workspace back to `DEFAULT_STARTER_FILES`, bump `revision`,
 * clear `expiryWarningSentAt`, and notify `abap-cloud-mcp` to evict any live
 * RAM session for that user (best-effort).
 */
export async function resetWorkspace(userId, { notifyAdt = true, db, now = new Date(), fetchImpl } = {}) {
  const cfg = await getAbapWorkspaceConfig(db);
  const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
  const q = SELECT.one.from(AbapPlaygroundWorkspaces)
    .columns('ID', 'revision', 'flushesToday', 'flushDay')
    .where({ user_ID: userId });
  const existing = await (db ? db.run(q) : q);

  const files = DEFAULT_STARTER_FILES.map((f) => ({ name: f.name, content: f.content }));
  const rawBytes = files.reduce((sum, f) => sum + Buffer.byteLength(f.content, 'utf8'), 0);
  const starterId = 'default';
  const activeFile = 'zcl_demo_hello.clas.abap';
  const bundlePayload = { v: 1, starterId, activeFile, files };
  const bundleGzip = gzipSync(Buffer.from(JSON.stringify(bundlePayload), 'utf8'));
  const compressedBytes = bundleGzip.length;
  const objectSummaryJson = JSON.stringify(buildObjectSummary(files));

  const nowIso = now.toISOString();
  const todayUtc = nowIso.slice(0, 10);
  const expiresAt = new Date(now.getTime() + cfg.ttlDays * DAY_MS).toISOString();
  const nextRevision = (existing?.revision || 0) + 1;
  const prevFlushDay = existing?.flushDay ? String(existing.flushDay).slice(0, 10) : null;
  const nextFlushesToday = prevFlushDay === todayUtc ? Number(existing?.flushesToday || 0) : 0;

  const metadata = {
    user_ID: userId,
    revision: nextRevision,
    starterId,
    activeFile,
    fileCount: files.length,
    rawBytes,
    compressedBytes,
    objectSummaryJson,
    lastClient: 'reset',
    isCustomized: false,
    lastAccessedAt: nowIso,
    expiresAt,
    expiryWarningSentAt: null,
    flushesToday: nextFlushesToday,
    flushDay: todayUtc,
  };

  await writeWorkspaceRow({
    existing,
    rowId: existing?.ID || cds.utils.uuid(),
    metadata,
    bundleGzip,
    db,
  });

  if (notifyAdt) {
    await notifyAdtEvictUser(userId, fetchImpl ? { fetchImpl } : {});
  }

  return {
    ok: true,
    revision: nextRevision,
    fileCount: files.length,
    rawBytes,
    expiresAt,
    files,
    filesJson: JSON.stringify(files),
  };
}
