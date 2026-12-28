import init, {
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
} from '../wasm-pkg/abap_cloud_wasm.js';
import wasmUrl from '../wasm-pkg/abap_cloud_wasm_bg.wasm?url';

let initPromise: Promise<unknown> | null = null;

function ensureInitialized(): Promise<unknown> {
  if (!initPromise) {
    initPromise = init({ module_or_path: wasmUrl });
  }
  return initPromise;
}

self.onmessage = async (ev: MessageEvent<{ id: number; action: string; payload: unknown }>) => {
  const { id, action, payload } = ev.data;
  try {
    await ensureInitialized();
    const t0 = performance.now();
    const jsonIn = JSON.stringify(payload);
    let rawJson: string;

    switch (action) {
      case 'check':
        rawJson = checkWorkspaceJson(jsonIn);
        break;
      case 'run':
        rawJson = runWorkspaceJson(jsonIn);
        break;
      case 'debug':
        rawJson = debugWorkspaceJson(jsonIn);
        break;
      case 'preview':
        rawJson = previewEntityJson(jsonIn);
        break;
      case 'highlight':
        rawJson = highlightSourceJson(jsonIn);
        break;
      case 'complete':
        rawJson = completeAtJson(jsonIn);
        break;
      case 'hover':
        rawJson = hoverAtJson(jsonIn);
        break;
      case 'expand':
        rawJson = expandScratchpadJson(jsonIn);
        break;
      case 'disasm':
        rawJson = disassembleWorkspaceJson(jsonIn);
        break;
      case 'format':
        rawJson = formatSourceJson(jsonIn);
        break;
      default:
        throw new Error(`Unknown ABAP WASM worker action: ${action}`);
    }

    const elapsedMs = +(performance.now() - t0).toFixed(2);
    self.postMessage({ id, ok: true, elapsedMs, data: JSON.parse(rawJson) });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
