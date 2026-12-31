import type {
  CloudDiagnostic,
  CompletionResponse,
  DataPreviewResult,
  DebugSessionTrace,
  DefinitionLocation,
  DocumentSymbol,
  ExecutionResult,
  HighlightSpan,
  HoverInfo,
  HttpInvokeResult,
  HttpRequestData,
  ODataServiceInfo,
  ReferenceLocation,
  RuntimeContextInput,
  SignatureHelp,
  SourceFile,
  TableDelta,
} from '../types/playground';
import { extractDocumentSymbolsFallback } from './ide-helpers';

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

function normalizeRuntimeContext(ctx?: RuntimeContextInput): Record<string, unknown> | undefined {
  if (!ctx) return undefined;
  const out: Record<string, unknown> = {};
  if (ctx.uname && ctx.uname.trim()) out.uname = ctx.uname.trim().toUpperCase();
  if (ctx.datum && ctx.datum.trim()) out.datum = ctx.datum.replace(/-/g, '').trim();
  if (ctx.uzeit && ctx.uzeit.trim()) out.uzeit = ctx.uzeit.replace(/:/g, '').trim();
  if (ctx.timezone && ctx.timezone.trim()) out.timezone = ctx.timezone.trim();
  if (ctx.langu && ctx.langu.trim()) out.langu = ctx.langu.trim();
  if (ctx.roles) out.roles = ctx.roles;
  return Object.keys(out).length > 0 ? out : undefined;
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
  run: (
    files: SourceFile[],
    runUnitTests = false,
    maxFuel = 150_000,
    activeFile?: string,
    opts?: {
      testClass?: string;
      testMethod?: string;
      context?: RuntimeContextInput;
    }
  ) =>
    call<RunResponse>('run', {
      files,
      runUnitTests,
      maxFuel,
      activeFile,
      ...(opts?.testClass ? { testClass: opts.testClass } : {}),
      ...(opts?.testMethod ? { testMethod: opts.testMethod } : {}),
      ...(normalizeRuntimeContext(opts?.context)
        ? { context: normalizeRuntimeContext(opts?.context) }
        : {}),
    }),
  debug: (
    files: SourceFile[],
    maxTraceSteps = 1_500,
    maxFuel = 150_000,
    activeFile?: string,
    context?: RuntimeContextInput
  ) =>
    call<DebugResponse>('debug', {
      files,
      maxTraceSteps,
      maxFuel,
      activeFile,
      ...(normalizeRuntimeContext(context) ? { context: normalizeRuntimeContext(context) } : {}),
    }),
  preview: (
    files: SourceFile[],
    entityName?: string | null,
    maxRows = 100,
    context?: RuntimeContextInput
  ) =>
    call<PreviewResponse>('preview', {
      files,
      entityName: entityName || undefined,
      maxRows,
      ...(normalizeRuntimeContext(context) ? { context: normalizeRuntimeContext(context) } : {}),
    }),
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
  documentSymbols: async (
    files: SourceFile[],
    fileName: string,
    content?: string
  ): Promise<{ elapsedMs: number; data: { symbols: DocumentSymbol[] } }> => {
    try {
      const res = await call<{ symbols: DocumentSymbol[] | null }>('documentSymbols', {
        files,
        fileName,
        activeFile: fileName,
      });
      if (Array.isArray(res.data?.symbols) && res.data.symbols.length > 0) {
        return { elapsedMs: res.elapsedMs, data: { symbols: res.data.symbols } };
      }
    } catch {
      // Fall back to deterministic client-side symbol extractor
    }
    const text = content ?? files.find((f) => f.name === fileName)?.content ?? '';
    return {
      elapsedMs: 0,
      data: { symbols: extractDocumentSymbolsFallback(fileName, text) },
    };
  },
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
    context?: RuntimeContextInput;
    maxFuel?: number;
  }) => {
    const ctx = normalizeRuntimeContext({
      ...params.context,
      roles: params.roles ?? params.context?.roles ?? [],
    }) ?? { roles: [] };
    return call<HandleServiceResponse>('handleOdata', {
      programId: params.programId,
      files: params.files,
      serviceName: params.serviceName || undefined,
      request: params.request,
      context: ctx,
      maxFuel: params.maxFuel ?? 200_000,
    });
  },
  handleHttp: (params: {
    programId?: number;
    files?: SourceFile[];
    className?: string;
    request: HttpRequestData;
    roles?: string[];
    context?: RuntimeContextInput;
    maxFuel?: number;
  }) => {
    const ctx = normalizeRuntimeContext({
      ...params.context,
      roles: params.roles ?? params.context?.roles ?? [],
    }) ?? { roles: [] };
    return call<HandleServiceResponse>('handleHttp', {
      programId: params.programId,
      files: params.files,
      className: params.className || undefined,
      request: params.request,
      context: ctx,
      maxFuel: params.maxFuel ?? 200_000,
    });
  },
  disposeProgram: (programId: number) =>
    call<{ ok: boolean; disposed: boolean }>('disposeProgram', { programId }),
  resetDb: () => call<{ ok: boolean; dirtyTables: string[] }>('resetDb', {}),
};
