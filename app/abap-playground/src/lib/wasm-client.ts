import type {
  CloudDiagnostic,
  CompletionResponse,
  DataPreviewResult,
  DebugSessionTrace,
  DefinitionLocation,
  ExecutionResult,
  HighlightSpan,
  HoverInfo,
  HttpInvokeResult,
  HttpRequestData,
  ODataServiceInfo,
  ReferenceLocation,
  SignatureHelp,
  SourceFile,
  TableDelta,
} from '../types/playground';

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (res: { elapsedMs: number; data: unknown }) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../worker/abap-worker.ts', import.meta.url), {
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
  }
  return workerInstance;
}

async function call<T>(action: string, payload: unknown): Promise<{ elapsedMs: number; data: T }> {
  const id = nextRequestId++;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (r: { elapsedMs: number; data: unknown }) => void,
      reject,
    });
    w.postMessage({ id, action, payload });
  });
}

export interface CheckResponse {
  ok: boolean;
  mode: 'scratchpad' | 'adtClass';
  entrypointClass?: string;
  testClasses: string[];
  diagnostics: CloudDiagnostic[];
}

export interface RunResponse {
  ok: boolean;
  diagnostics: CloudDiagnostic[];
  execution?: ExecutionResult;
  plainConsole?: string;
  tableDeltas?: TableDelta[];
  dirtyTables?: string[];
}

export interface DebugResponse {
  ok: boolean;
  diagnostics: CloudDiagnostic[];
  trace?: DebugSessionTrace;
}

export interface PreviewResponse {
  ok: boolean;
  diagnostics: CloudDiagnostic[];
  availableEntities: string[];
  preview?: DataPreviewResult;
  error?: string;
}

export interface CompileServiceResponse {
  ok: boolean;
  programId?: number;
  diagnostics: CloudDiagnostic[];
  httpHandlers: string[];
  services: ODataServiceInfo[];
  tables: string[];
}

export interface HandleServiceResponse {
  ok: boolean;
  diagnostics: CloudDiagnostic[];
  result?: HttpInvokeResult;
  error?: string;
  dirtyTables?: string[];
}

export const wasmClient = {
  check: (files: SourceFile[]) => call<CheckResponse>('check', { files }),
  run: (files: SourceFile[], runUnitTests = false, maxFuel = 150_000, activeFile?: string) =>
    call<RunResponse>('run', { files, runUnitTests, maxFuel, activeFile }),
  debug: (files: SourceFile[], maxTraceSteps = 1_500, maxFuel = 150_000, activeFile?: string) =>
    call<DebugResponse>('debug', { files, maxTraceSteps, maxFuel, activeFile }),
  preview: (files: SourceFile[], entityName?: string | null, maxRows = 100) =>
    call<PreviewResponse>('preview', { files, entityName: entityName || undefined, maxRows }),
  highlight: (fileName: string, content: string) =>
    call<{ spans: HighlightSpan[] }>('highlight', { fileName, content }),
  complete: (files: SourceFile[], activeFile: string, utf16Offset: number) =>
    call<CompletionResponse>('complete', { files, activeFile, utf16Offset }),
  hover: (files: SourceFile[], activeFile: string, utf16Offset: number) =>
    call<{ hover: HoverInfo | null }>('hover', { files, activeFile, utf16Offset }),
  findDefinition: (files: SourceFile[], fileName: string, line: number, column: number) =>
    call<{ definition: DefinitionLocation | null }>('findDefinition', {
      files,
      activeFile: fileName,
      line,
      column,
    }),
  findReferences: (files: SourceFile[], fileName: string, line: number, column: number) =>
    call<{ references: ReferenceLocation[] }>('findReferences', {
      files,
      activeFile: fileName,
      line,
      column,
    }),
  signatureHelp: (files: SourceFile[], fileName: string, line: number, column: number) =>
    call<{ signatureHelp: SignatureHelp | null }>('signatureHelp', {
      files,
      activeFile: fileName,
      line,
      column,
    }),
  expand: (snippet: string, className = 'zcl_playground_demo') =>
    call<{ className: string; source: string }>('expand', { snippet, className }),
  disasm: (files: SourceFile[]) =>
    call<{ ok: boolean; diagnostics: CloudDiagnostic[]; disassembly: string }>('disasm', { files }),
  format: (fileName: string, content: string) =>
    call<{ formatted: string }>('format', { fileName, content }),
  compileService: (files: SourceFile[]) =>
    call<CompileServiceResponse>('compileService', { files }),
  handleOdata: (params: {
    programId?: number;
    files?: SourceFile[];
    serviceName?: string;
    request: HttpRequestData;
    roles?: string[];
    maxFuel?: number;
  }) =>
    call<HandleServiceResponse>('handleOdata', {
      programId: params.programId,
      files: params.files,
      serviceName: params.serviceName || undefined,
      request: params.request,
      context: { roles: params.roles ?? [] },
      maxFuel: params.maxFuel ?? 200_000,
    }),
  handleHttp: (params: {
    programId?: number;
    files?: SourceFile[];
    className?: string;
    request: HttpRequestData;
    roles?: string[];
    maxFuel?: number;
  }) =>
    call<HandleServiceResponse>('handleHttp', {
      programId: params.programId,
      files: params.files,
      className: params.className || undefined,
      request: params.request,
      context: { roles: params.roles ?? [] },
      maxFuel: params.maxFuel ?? 200_000,
    }),
  disposeProgram: (programId: number) =>
    call<{ ok: boolean; disposed: boolean }>('disposeProgram', { programId }),
  resetDb: () => call<{ ok: boolean; dirtyTables: string[] }>('resetDb', {}),
};
