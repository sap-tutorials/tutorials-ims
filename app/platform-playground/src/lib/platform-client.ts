import type {
  CapCompileResult,
  CapImportExternalResult,
  CapReplResult,
  CapRunResult,
  CapTestSuiteResult,
  EventMeshPipelineResult,
  HighlightSpan,
  HttpMethod,
  McpGatewayResult,
  MeshRunResult,
  NotebookCell,
  PersonaInfo,
  PlatformCliSessionResult,
  PlatformSimResult,
  PythonNotebookResult,
  PythonRunResult,
  SourceFile,
} from '../types/platform';

interface WasmFallbackModule {
  default?: (moduleOrPath?: unknown) => Promise<unknown>;
  runCapWorkspaceJson: (reqJson: string) => string;
  compileCapCdsJson: (reqJson: string) => string;
  runPythonWorkspaceJson: (reqJson: string) => string;
  runPlatformSimJson: (reqJson: string) => string;
  runMeshRequestJson: (reqJson: string) => string;
  highlightSourceJson: (reqJson: string) => string;
  getStarterTemplatesJson: () => string;
  runPlatformCliSessionJson?: (reqJson: string) => string;
  runPythonNotebookJson?: (reqJson: string) => string;
  runCapTestSuiteJson?: (reqJson: string) => string;
  runCapReplJson?: (reqJson: string) => string;
  importCapExternalJson?: (reqJson: string) => string;
  runMcpGatewayJson?: (reqJson: string) => string;
  runEventMeshPipelineJson?: (reqJson: string) => string;
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (res: { elapsedMs: number; data: unknown }) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../worker/platform.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance.onmessage = (ev: MessageEvent) => {
      const { id, ok, elapsedMs, data, error } = ev.data;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve({ elapsedMs, data });
      else entry.reject(new Error(error));
    };
    workerInstance.onerror = (ev) => {
      const err = new Error(ev.message || 'Platform worker error');
      for (const [, entry] of pending) {
        entry.reject(err);
      }
      pending.clear();
    };
  }
  return workerInstance;
}

function invokeOptionalFallback(
  mod: WasmFallbackModule,
  exportName: keyof WasmFallbackModule,
  reqJson: string
): string {
  const fn = mod[exportName];
  if (typeof fn !== 'function') {
    throw new Error(
      `WASM capability "${String(exportName)}" is not present in the loaded WebAssembly binary (requires sap-platform-wasm v0.2.0+).`
    );
  }
  return (fn as (arg: string) => string)(reqJson);
}

async function fallbackDirectCall<T>(action: string, payload: unknown): Promise<{ elapsedMs: number; data: T }> {
  const t0 = performance.now();
  const mod = (await import('../wasm-pkg/sap_platform_wasm.js')) as unknown as WasmFallbackModule;
  if (typeof mod.default === 'function') {
    await mod.default();
  }
  const reqJson = JSON.stringify(payload ?? {});
  let raw: string;
  switch (action) {
    case 'runCap':
      raw = mod.runCapWorkspaceJson(reqJson);
      break;
    case 'compileCap':
      raw = mod.compileCapCdsJson(reqJson);
      break;
    case 'runPython':
      raw = mod.runPythonWorkspaceJson(reqJson);
      break;
    case 'runPlatformSim':
      raw = mod.runPlatformSimJson(reqJson);
      break;
    case 'runMesh':
      raw = mod.runMeshRequestJson(reqJson);
      break;
    case 'highlight':
      raw = mod.highlightSourceJson(reqJson);
      break;
    case 'getStarters':
      raw = mod.getStarterTemplatesJson();
      break;
    case 'runPlatformCliSession':
      raw = invokeOptionalFallback(mod, 'runPlatformCliSessionJson', reqJson);
      break;
    case 'runPythonNotebook':
      raw = invokeOptionalFallback(mod, 'runPythonNotebookJson', reqJson);
      break;
    case 'runCapTestSuite':
      raw = invokeOptionalFallback(mod, 'runCapTestSuiteJson', reqJson);
      break;
    case 'runCapRepl':
      raw = invokeOptionalFallback(mod, 'runCapReplJson', reqJson);
      break;
    case 'importCapExternal':
      raw = invokeOptionalFallback(mod, 'importCapExternalJson', reqJson);
      break;
    case 'runMcpGateway':
      raw = invokeOptionalFallback(mod, 'runMcpGatewayJson', reqJson);
      break;
    case 'runEventMeshPipeline':
      raw = invokeOptionalFallback(mod, 'runEventMeshPipelineJson', reqJson);
      break;
    default:
      throw new Error(`Unknown action: ${action}`);
  }
  return {
    elapsedMs: +(performance.now() - t0).toFixed(2),
    data: JSON.parse(raw) as T,
  };
}

async function call<T>(action: string, payload: unknown): Promise<{ elapsedMs: number; data: T }> {
  const w = getWorker();
  if (!w) {
    return fallbackDirectCall<T>(action, payload);
  }
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (res: { elapsedMs: number; data: unknown }) => void,
      reject,
    });
    w.postMessage({ id, action, payload });
  });
}

function buildPersonaContext(persona: PersonaInfo) {
  return {
    user: persona.user,
    roles: persona.roles,
    scopes: persona.scopes,
  };
}

export function buildEventMeshPipelinePayload(params: {
  files: SourceFile[];
  topic: string;
  eventType: string;
  data: unknown;
  queryAfter?: string;
  persona: PersonaInfo;
  maxFuel?: number;
}) {
  return {
    files: params.files,
    event: {
      topic: params.topic,
      type: params.eventType,
      eventType: params.eventType,
      data: params.data,
    },
    ...(params.queryAfter ? { queryAfter: params.queryAfter } : {}),
    persona: params.persona,
    roles: params.persona.roles,
    user: params.persona.user,
    context: buildPersonaContext(params.persona),
    maxFuel: params.maxFuel ?? 350_000,
  };
}

export const platformClient = {
  runCap: (params: {
    files: SourceFile[];
    request: { method: HttpMethod; path: string; body?: string; headers?: Record<string, string> };
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<CapRunResult>('runCap', {
      files: params.files,
      request: params.request,
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      maxFuel: params.maxFuel ?? 200_000,
    }),

  compileCap: (files: SourceFile[]) => call<CapCompileResult>('compileCap', { files }),

  runPython: (params: {
    files: SourceFile[];
    entryFile?: string;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<PythonRunResult>('runPython', {
      files: params.files,
      entryFile: params.entryFile,
      persona: params.persona,
      maxFuel: params.maxFuel ?? 200_000,
    }),

  runPlatformSim: (params: {
    files: SourceFile[];
    command?: string;
    routePath?: string;
    persona: PersonaInfo;
  }) =>
    call<PlatformSimResult>('runPlatformSim', {
      files: params.files,
      command: params.command,
      routePath: params.routePath,
      persona: params.persona,
      roles: params.persona.roles,
    }),

  runMesh: (params: {
    files: SourceFile[];
    request: { method: HttpMethod; path: string; body?: string; headers?: Record<string, string> };
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<MeshRunResult>('runMesh', {
      files: params.files,
      request: params.request,
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      maxFuel: params.maxFuel ?? 300_000,
    }),

  highlight: (fileName: string, content: string) =>
    call<{ spans: HighlightSpan[] }>('highlight', { fileName, content }),

  getStarters: () => call<{ templates: unknown[] }>('getStarters', {}),

  /* ─── v0.2.0 WASM Capabilities ─── */

  runPlatformCliSession: (params: {
    files: SourceFile[];
    history?: string[];
    command?: string;
    completePrefix?: string;
    persona: PersonaInfo;
  }) =>
    call<PlatformCliSessionResult>('runPlatformCliSession', {
      files: params.files,
      history: params.history ?? [],
      command: params.command ?? '',
      ...(params.completePrefix !== undefined ? { completePrefix: params.completePrefix } : {}),
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      context: buildPersonaContext(params.persona),
    }),

  runPythonNotebook: (params: {
    files: SourceFile[];
    cells: NotebookCell[];
    runUpToIndex?: number;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<PythonNotebookResult>('runPythonNotebook', {
      files: params.files,
      cells: params.cells.map((c) => ({ id: c.id, kind: c.kind, source: c.source })),
      ...(typeof params.runUpToIndex === 'number' ? { runUpToIndex: params.runUpToIndex } : {}),
      persona: params.persona,
      context: buildPersonaContext(params.persona),
      maxFuel: params.maxFuel ?? 400_000,
    }),

  runCapTestSuite: (params: {
    files: SourceFile[];
    testFile?: string;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<CapTestSuiteResult>('runCapTestSuite', {
      files: params.files,
      ...(params.testFile ? { testFile: params.testFile } : {}),
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      context: buildPersonaContext(params.persona),
      maxFuel: params.maxFuel ?? 300_000,
    }),

  runCapRepl: (params: {
    files: SourceFile[];
    history?: string[];
    line: string;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<CapReplResult>('runCapRepl', {
      files: params.files,
      history: params.history ?? [],
      line: params.line,
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      context: buildPersonaContext(params.persona),
      maxFuel: params.maxFuel ?? 200_000,
    }),

  importCapExternal: (params: { fileName: string; content: string }) =>
    call<CapImportExternalResult>('importCapExternal', {
      fileName: params.fileName,
      content: params.content,
    }),

  runMcpGateway: (params: {
    files: SourceFile[];
    method: 'tools/list' | 'tools/call';
    toolName?: string;
    arguments?: Record<string, unknown>;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<McpGatewayResult>('runMcpGateway', {
      files: params.files,
      method: params.method,
      ...(params.toolName ? { toolName: params.toolName } : {}),
      ...(params.arguments !== undefined ? { arguments: params.arguments } : {}),
      persona: params.persona,
      roles: params.persona.roles,
      user: params.persona.user,
      context: buildPersonaContext(params.persona),
      maxFuel: params.maxFuel ?? 250_000,
    }),

  runEventMeshPipeline: (params: {
    files: SourceFile[];
    topic: string;
    eventType: string;
    data: unknown;
    queryAfter?: string;
    persona: PersonaInfo;
    maxFuel?: number;
  }) =>
    call<EventMeshPipelineResult>(
      'runEventMeshPipeline',
      buildEventMeshPipelinePayload(params)
    ),
};
