import init, * as wasmPkg from '../wasm-pkg/abap_cloud_wasm.js';
import wasmUrl from '../wasm-pkg/abap_cloud_wasm_bg.wasm?url';

const {
  checkWorkspaceJson,
  runWorkspaceJson,
  debugWorkspaceJson,
  previewEntityJson,
  highlightSourceJson,
  completeAtJson,
  hoverAtJson,
  expandScratchpadJson,
  disassembleWorkspaceJson,
  formatSourceJson,
  compileScriptWorkspaceJson,
  handleHttpJson,
  handleOdataJson,
  disposeProgramJson,
} = wasmPkg;

type WasmJsonFn = (reqJson: string) => string;

function getOptionalWasmFn(name: string): WasmJsonFn | null {
  const candidate = (wasmPkg as unknown as Record<string, unknown>)[name];
  return typeof candidate === 'function' ? (candidate as WasmJsonFn) : null;
}

let initPromise: Promise<unknown> | null = null;
/**
 * Persistent in-memory sandbox DB overrides shared across F9 Console runs,
 * F8 Data Preview, OData V4 requests, and IF_HTTP_SERVICE_EXTENSION handlers.
 */
let sessionTables: Record<string, unknown[]> = {};

function ensureInitialized(): Promise<unknown> {
  if (!initPromise) {
    initPromise = init({ module_or_path: wasmUrl });
  }
  return initPromise;
}

function withSessionTables(payload: Record<string, unknown>): Record<string, unknown> {
  if (Object.keys(sessionTables).length === 0) return payload;
  return { ...payload, tables: { ...sessionTables, ...((payload.tables as Record<string, unknown[]>) || {}) } };
}

function absorbUpdatedTables(parsed: Record<string, unknown>): string[] {
  const updated = parsed.updatedTables as Record<string, unknown[]> | undefined;
  if (updated && typeof updated === 'object') {
    for (const [tbl, rows] of Object.entries(updated)) {
      if (Array.isArray(rows)) {
        sessionTables[tbl] = rows;
      }
    }
    delete parsed.updatedTables;
  }
  return Object.keys(sessionTables).sort();
}

self.onmessage = async (ev: MessageEvent<{ id: number; action: string; payload: unknown }>) => {
  const { id, action, payload } = ev.data;
  try {
    await ensureInitialized();
    const t0 = performance.now();

    if (action === 'resetDb') {
      sessionTables = {};
      const elapsedMs = +(performance.now() - t0).toFixed(2);
      self.postMessage({ id, ok: true, elapsedMs, data: { ok: true, dirtyTables: [] } });
      return;
    }

    const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    let rawJson: string;
    let trackSessionTables = false;

    switch (action) {
      case 'check':
        rawJson = checkWorkspaceJson(JSON.stringify(obj));
        break;
      case 'run': {
        const useSession = !obj.runUnitTests;
        rawJson = runWorkspaceJson(JSON.stringify(useSession ? withSessionTables(obj) : obj));
        trackSessionTables = useSession;
        break;
      }
      case 'debug':
        rawJson = debugWorkspaceJson(JSON.stringify(withSessionTables(obj)));
        break;
      case 'preview':
        rawJson = previewEntityJson(JSON.stringify(withSessionTables(obj)));
        break;
      case 'highlight':
        rawJson = highlightSourceJson(JSON.stringify(obj));
        break;
      case 'complete':
        rawJson = completeAtJson(JSON.stringify(obj));
        break;
      case 'hover':
        rawJson = hoverAtJson(JSON.stringify(obj));
        break;
      case 'findDefinition': {
        const fn = getOptionalWasmFn('findDefinitionAtJson');
        rawJson = fn ? fn(JSON.stringify(obj)) : JSON.stringify({ definition: null });
        break;
      }
      case 'findReferences': {
        const fn = getOptionalWasmFn('findReferencesAtJson');
        rawJson = fn ? fn(JSON.stringify(obj)) : JSON.stringify({ references: [] });
        break;
      }
      case 'signatureHelp': {
        const fn = getOptionalWasmFn('signatureHelpAtJson');
        rawJson = fn ? fn(JSON.stringify(obj)) : JSON.stringify({ signatureHelp: null });
        break;
      }
      case 'documentSymbols': {
        const fn = getOptionalWasmFn('documentSymbolsJson');
        rawJson = fn ? fn(JSON.stringify(obj)) : JSON.stringify({ symbols: null });
        break;
      }
      case 'expand':
        rawJson = expandScratchpadJson(JSON.stringify(obj));
        break;
      case 'disasm':
        rawJson = disassembleWorkspaceJson(JSON.stringify(obj));
        break;
      case 'format':
        rawJson = formatSourceJson(JSON.stringify(obj));
        break;
      case 'compileService':
        rawJson = compileScriptWorkspaceJson(JSON.stringify(obj));
        break;
      case 'handleOdata':
        rawJson = handleOdataJson(JSON.stringify(withSessionTables(obj)));
        trackSessionTables = true;
        break;
      case 'handleHttp':
        rawJson = handleHttpJson(JSON.stringify(withSessionTables(obj)));
        trackSessionTables = true;
        break;
      case 'disposeProgram':
        rawJson = disposeProgramJson(JSON.stringify(obj));
        break;
      default:
        throw new Error(`Unknown ABAP WASM worker action: ${action}`);
    }

    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (trackSessionTables) {
      parsed.dirtyTables = absorbUpdatedTables(parsed);
    }
    const elapsedMs = +(performance.now() - t0).toFixed(2);
    self.postMessage({ id, ok: true, elapsedMs, data: parsed });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
