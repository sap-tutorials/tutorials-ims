import type {
  CapCompileResult,
  CapRunResult,
  HighlightSpan,
  HttpMethod,
  MeshRunResult,
  PersonaInfo,
  PlatformSimResult,
  PythonRunResult,
  SourceFile,
} from '../types/platform';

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

async function fallbackDirectCall<T>(action: string, payload: unknown): Promise<{ elapsedMs: number; data: T }> {
  const t0 = performance.now();
  const mod = await import('../wasm-pkg/sap_platform_wasm.js');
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
};
