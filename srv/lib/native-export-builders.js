// srv/lib/native-export-builders.js
// Off-heap CSV-ZIP and Analytics XLSX export builders backed by
// `@sap-tutorials/cap-native` (`buildCsvZip`, `buildAnalyticsXlsx`) when
// available, with seamless JS fallback (`archiver` + `csv-stringify` / `exceljs`).

import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { ZipArchive } from 'archiver';
import { stringify as csvStringify } from 'csv-stringify';
import ExcelJS from 'exceljs';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function isNativeBypassed() {
  return (
    process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
    || process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
  );
}

function getNativeExportBuilders() {
  if (isNativeBypassed()) return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && (
      typeof mod.buildCsvZip === 'function'
      || typeof mod.buildAnalyticsXlsx === 'function'
    ) ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeExportBuildersLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeCsvZipBuilderActiveForTest() {
  const mod = getNativeExportBuilders();
  return Boolean(mod && typeof mod.buildCsvZip === 'function');
}

export function _isNativeXlsxBuilderActiveForTest() {
  const mod = getNativeExportBuilders();
  return Boolean(mod && typeof mod.buildAnalyticsXlsx === 'function');
}

export function _isNativeExportBuildersActiveForTest() {
  return getNativeExportBuilders() !== null;
}

function stringifyCell(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('base64');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function normalizeEntriesForNative(entries) {
  return entries.map((entry) => ({
    name: String(entry.name),
    headers: (entry.headers || []).map(String),
    rows: (entry.rows || []).map((row) =>
      Array.isArray(row) ? row.map(stringifyCell) : [stringifyCell(row)]
    ),
  }));
}

/**
 * Build a ZIP archive containing one or more CSV files.
 *
 * @param {Array<{ name: string, headers: string[], rows: Array<Array<unknown>> }>} entries
 * @param {{ compressionLevel?: number }} [opts]
 * @returns {Promise<Buffer>}
 */
export async function buildCsvZip(entries, opts = {}) {
  const native = getNativeExportBuilders();
  if (native && typeof native.buildCsvZip === 'function') {
    try {
      const normalized = normalizeEntriesForNative(entries);
      const out = await native.buildCsvZip(normalized, opts);
      if (Buffer.isBuffer(out)) return out;
      if (out instanceof Uint8Array) return Buffer.from(out);
    } catch {
      // Fall back seamlessly to JS archiver + csv-stringify
    }
  }

  const sink = new PassThrough();
  const chunks = [];
  sink.on('data', (c) => chunks.push(c));
  const finished = new Promise((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
  });

  const archive = new ZipArchive({ zlib: { level: opts.compressionLevel ?? 6 } });
  archive.on('error', (err) => sink.destroy(err));
  archive.pipe(sink);

  for (const entry of entries) {
    const pass = new PassThrough();
    archive.append(pass, { name: entry.name });
    const stringifier = csvStringify({ header: true, columns: entry.headers });
    stringifier.pipe(pass);
    for (const row of entry.rows || []) {
      if (!stringifier.write(row)) {
        await new Promise((res) => stringifier.once('drain', res));
      }
    }
    stringifier.end();
    await new Promise((res, rej) => {
      pass.on('end', res);
      pass.on('error', rej);
    });
  }

  await archive.finalize();
  return finished;
}

/**
 * Build an XLSX workbook with one or more worksheets.
 *
 * @param {Array<{ name: string, headers: string[], rows: Array<Array<unknown>> }>} sheets
 * @param {object} [opts]
 * @returns {Promise<Buffer>}
 */
export async function buildAnalyticsXlsx(sheets, opts = {}) {
  const native = getNativeExportBuilders();
  if (native && typeof native.buildAnalyticsXlsx === 'function') {
    try {
      const normalized = normalizeEntriesForNative(sheets);
      const out = await native.buildAnalyticsXlsx(normalized, opts);
      if (Buffer.isBuffer(out)) return out;
      if (out instanceof Uint8Array) return Buffer.from(out);
    } catch {
      // Fall back seamlessly to JS ExcelJS
    }
  }

  const wb = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name);
    if (sheet.headers?.length) ws.addRow(sheet.headers);
    for (const row of sheet.rows || []) {
      ws.addRow(row);
    }
  }
  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}
