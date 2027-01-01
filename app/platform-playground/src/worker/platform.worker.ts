interface WasmPlatformModule {
  default?: (moduleOrPath?: unknown) => Promise<unknown>;
  runCapWorkspaceJson: (reqJson: string) => string;
  compileCapCdsJson: (reqJson: string) => string;
  runPythonWorkspaceJson: (reqJson: string) => string;
  runPlatformSimJson: (reqJson: string) => string;
  runMeshRequestJson: (reqJson: string) => string;
  highlightSourceJson: (reqJson: string) => string;
  getStarterTemplatesJson: () => string;
  // v0.2.0 WASM capabilities (optional for safe fallback against v0.1.x binaries)
  runPlatformCliSessionJson?: (reqJson: string) => string;
  runPythonNotebookJson?: (reqJson: string) => string;
  runCapTestSuiteJson?: (reqJson: string) => string;
  runCapReplJson?: (reqJson: string) => string;
  importCapExternalJson?: (reqJson: string) => string;
  runMcpGatewayJson?: (reqJson: string) => string;
  runEventMeshPipelineJson?: (reqJson: string) => string;
}

type OptionalWasmExport =
  | 'runPlatformCliSessionJson'
  | 'runPythonNotebookJson'
  | 'runCapTestSuiteJson'
  | 'runCapReplJson'
  | 'importCapExternalJson'
  | 'runMcpGatewayJson'
  | 'runEventMeshPipelineJson';

let wasmModPromise: Promise<WasmPlatformModule> | null = null;

async function ensureWasmReady(): Promise<WasmPlatformModule> {
  if (!wasmModPromise) {
    wasmModPromise = (async () => {
      const mod = (await import('../wasm-pkg/sap_platform_wasm.js')) as unknown as WasmPlatformModule;
      if (typeof mod.default === 'function') {
        await mod.default();
      }
      return mod;
    })();
  }
  return wasmModPromise;
}

function invokeOptionalWasm(
  mod: WasmPlatformModule,
  exportName: OptionalWasmExport,
  reqJson: string
): string {
  const fn = mod[exportName];
  if (typeof fn !== 'function') {
    throw new Error(
      `WASM capability "${exportName}" is not present in the loaded WebAssembly binary (requires sap-platform-wasm v0.2.0+).`
    );
  }
  return fn(reqJson);
}

self.onmessage = async (ev: MessageEvent<{ id: number; action: string; payload: unknown }>) => {
  const { id, action, payload } = ev.data;
  try {
    const mod = await ensureWasmReady();
    const t0 = performance.now();
    const reqJson = JSON.stringify(payload ?? {});
    let rawJson: string;

    switch (action) {
      case 'runCap':
        rawJson = mod.runCapWorkspaceJson(reqJson);
        break;
      case 'compileCap':
        rawJson = mod.compileCapCdsJson(reqJson);
        break;
      case 'runPython':
        rawJson = mod.runPythonWorkspaceJson(reqJson);
        break;
      case 'runPlatformSim':
        rawJson = mod.runPlatformSimJson(reqJson);
        break;
      case 'runMesh':
        rawJson = mod.runMeshRequestJson(reqJson);
        break;
      case 'highlight':
        rawJson = mod.highlightSourceJson(reqJson);
        break;
      case 'getStarters':
        rawJson = mod.getStarterTemplatesJson();
        break;
      case 'runPlatformCliSession':
        rawJson = invokeOptionalWasm(mod, 'runPlatformCliSessionJson', reqJson);
        break;
      case 'runPythonNotebook':
        rawJson = invokeOptionalWasm(mod, 'runPythonNotebookJson', reqJson);
        break;
      case 'runCapTestSuite':
        rawJson = invokeOptionalWasm(mod, 'runCapTestSuiteJson', reqJson);
        break;
      case 'runCapRepl':
        rawJson = invokeOptionalWasm(mod, 'runCapReplJson', reqJson);
        break;
      case 'importCapExternal':
        rawJson = invokeOptionalWasm(mod, 'importCapExternalJson', reqJson);
        break;
      case 'runMcpGateway':
        rawJson = invokeOptionalWasm(mod, 'runMcpGatewayJson', reqJson);
        break;
      case 'runEventMeshPipeline':
        rawJson = invokeOptionalWasm(mod, 'runEventMeshPipelineJson', reqJson);
        break;
      default:
        throw new Error(`Unknown platform WASM worker action: ${action}`);
    }

    const data = JSON.parse(rawJson) as unknown;
    const elapsedMs = +(performance.now() - t0).toFixed(2);
    self.postMessage({ id, ok: true, elapsedMs, data });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
