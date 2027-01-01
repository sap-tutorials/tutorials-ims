import { create } from 'zustand';
import {
  PERSONAS,
  STARTER_TEMPLATES,
  getStarterById,
  getStarterForRuntime,
} from '../data/starters';
import {
  type NotebookCell,
  type NotebookCellResult,
  parseIpynb,
  pyScriptToNotebookCells,
  serializeIpynb,
} from '../lib/ipynb';
import { platformClient } from '../lib/platform-client';
import { decodeWorkspaceFromHash, encodeWorkspaceToShareUrl } from '../lib/share-hash';
import { buildProjectZipBytes, triggerZipDownload } from '../lib/zip-export';
import type {
  CapCompileResult,
  CapTestSuiteResult,
  ConsoleEntry,
  EditorViewMode,
  EventMeshPipelineResult,
  HttpMethod,
  HttpResponseData,
  McpGatewayResult,
  MeshRunResult,
  OutputTab,
  PersonaId,
  PlatformDiagnostic,
  PlatformSimResult,
  PlaygroundMode,
  PythonTableResult,
  RuntimeMode,
  SourceFile,
  TerminalAnsiKind,
  TerminalMode,
  TerminalTranscriptEntry,
} from '../types/platform';

const STORAGE_KEY = 'sap-business-ai-platform-playground-v1';

const DEFAULT_PLATFORM_PROMPT = 'developer@sap-platform:~/workspace $';
const DEFAULT_REPL_PROMPT = 'cds >';

const FALLBACK_CLI_COMPLETIONS = [
  'btp list accounts/subaccount',
  'btp list accounts/entitlement',
  'btp --format json list accounts/subaccount | jq \'.subaccounts[].displayName\'',
  'cf apps',
  'cf services',
  'cf env bookshop-srv',
  'cf deploy',
  'mbt build',
  'kubectl get deployments',
  'kubectl get pods',
  'aem queues',
  'hana-cli tables',
  'curl',
  'jq',
];

interface SavedDraft {
  runtime: RuntimeMode;
  starterId: string;
  workspaceTitle: string;
  files: SourceFile[];
  activeFile: string;
  persona: PersonaId;
  httpMethod: HttpMethod;
  httpPath: string;
  httpBody: string;
  editorViewMode?: EditorViewMode;
  terminalMode?: TerminalMode;
}

function readLocalDraft(): SavedDraft | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedDraft;
    if (!parsed || !Array.isArray(parsed.files) || parsed.files.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleLocalSave(draft: SavedDraft): void {
  if (typeof localStorage === 'undefined') return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Ignore storage quota errors
    }
  }, 250);
}

function defaultOutputTabFor(runtime: RuntimeMode, mode?: PlaygroundMode): OutputTab {
  if (mode === 'terminal' || mode === 'repl') {
    return 'terminal';
  }
  switch (runtime) {
    case 'cap':
      return 'http';
    case 'python':
      return 'console';
    case 'platform':
      return 'cockpit';
    case 'mesh':
      return 'mesh';
  }
}

function normalizeAnsiKind(kind?: string): TerminalAnsiKind {
  switch ((kind ?? '').toLowerCase()) {
    case 'success':
      return 'success';
    case 'warn':
    case 'warning':
      return 'warn';
    case 'error':
      return 'error';
    case 'dim':
      return 'dim';
    case 'cmd':
      return 'cmd';
    case 'json':
      return 'json';
    default:
      return 'info';
  }
}

function extractCellsFromFile(file: SourceFile | undefined): NotebookCell[] {
  if (!file) {
    return [{ id: 'cell-1', kind: 'code', source: '' }];
  }
  if (file.name.toLowerCase().endsWith('.ipynb')) {
    try {
      const parsed = parseIpynb(file.content);
      return parsed.length > 0 ? parsed : [{ id: 'cell-1', kind: 'code', source: '' }];
    } catch {
      return [{ id: 'cell-1', kind: 'code', source: file.content }];
    }
  }
  return pyScriptToNotebookCells(file.content);
}

function notebookCellsToPyScript(cells: NotebookCell[]): string {
  return cells
    .map((c) => {
      if (c.kind === 'markdown') {
        const commented = c.source
          .split('\n')
          .map((l) => (l.length > 0 ? `# ${l}` : '#'))
          .join('\n');
        return `# %% [markdown]\n${commented}`;
      }
      return `# %%\n${c.source}`;
    })
    .join('\n\n');
}

function extractCdsEntityHints(files: SourceFile[], compiledEntities: string[]): string[] {
  const found = new Set<string>(compiledEntities);
  const re = /\bentity\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
  for (const f of files) {
    if (!f.name.toLowerCase().endsWith('.cds')) continue;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(f.content)) !== null) {
      found.add(m[1]);
    }
  }
  return Array.from(found);
}

function normalizePythonTables(
  raw?: PythonTableResult[] | Record<string, unknown[]>
): PythonTableResult[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return Object.entries(raw).map(([name, rows]) => {
    const arr = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    const colSet = new Set<string>();
    for (const r of arr) {
      if (r && typeof r === 'object') {
        Object.keys(r).forEach((k) => colSet.add(k));
      }
    }
    return { name, columns: Array.from(colSet), rows: arr };
  });
}

function normalizeHttpMethod(method: string): HttpMethod {
  const upper = method.toUpperCase();
  if (
    upper === 'GET' ||
    upper === 'POST' ||
    upper === 'PATCH' ||
    upper === 'PUT' ||
    upper === 'DELETE'
  ) {
    return upper;
  }
  return 'GET';
}

function isValidPersonaId(val: unknown): val is PersonaId {
  return val === 'admin' || val === 'viewer' || val === 'developer' || val === 'anonymous';
}

function parseSharedRequest(
  raw?: string
): { method: HttpMethod; path: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(GET|POST|PATCH|PUT|DELETE)\s+(\S+)$/i.exec(trimmed);
  if (match) {
    return {
      method: normalizeHttpMethod(match[1]),
      path: match[2].startsWith('/') ? match[2] : `/${match[2]}`,
    };
  }
  if (trimmed.startsWith('/')) {
    return { method: 'GET', path: trimmed };
  }
  return null;
}

export interface PreviewMutationEntry {
  method: HttpMethod;
  path: string;
  body?: string;
}

function splitODataServicePath(
  rawPath: string
): { serviceBase: string; relativeUrl: string } | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  // Standard CAP OData V4 path: /odata/v4/<service>/<entity-and-query>
  const odataMatch = /^(\/odata\/v\d+\/[^/?#]+)\/(.+)$/i.exec(trimmed);
  if (odataMatch) {
    return { serviceBase: odataMatch[1], relativeUrl: odataMatch[2] };
  }
  // Custom @path service: /<serviceBase>/<entity-and-query>
  const qIdx = trimmed.search(/[?#]/);
  const pathOnly = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const suffix = qIdx >= 0 ? trimmed.slice(qIdx) : '';
  const lastSlash = pathOnly.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  return {
    serviceBase: pathOnly.slice(0, lastSlash),
    relativeUrl: pathOnly.slice(lastSlash + 1) + suffix,
  };
}

function parseBatchSubBody(raw?: string): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function enrichMutationBodyWithReturnedKey(
  method: HttpMethod,
  reqBody: string | undefined,
  respJson: unknown
): string | undefined {
  if (method !== 'POST' || !reqBody || !respJson || typeof respJson !== 'object' || Array.isArray(respJson)) {
    return method === 'DELETE' ? undefined : reqBody;
  }
  try {
    const parsedReq = JSON.parse(reqBody) as Record<string, unknown>;
    if (!parsedReq || typeof parsedReq !== 'object' || Array.isArray(parsedReq)) {
      return reqBody;
    }
    const respRec = respJson as Record<string, unknown>;
    let changed = false;
    for (const keyName of ['ID', 'id']) {
      if (parsedReq[keyName] === undefined && respRec[keyName] !== undefined) {
        parsedReq[keyName] = respRec[keyName];
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsedReq) : reqBody;
  } catch {
    return reqBody;
  }
}

const MAX_TERMINAL_SESSION_HISTORY = 250;
const MAX_PREVIEW_MUTATION_LOG = 100;

export interface PlatformState {
  runtime: RuntimeMode;
  starterId: string;
  workspaceTitle: string;
  files: SourceFile[];
  openTabs: string[];
  activeFile: string;
  persona: PersonaId;

  editorViewMode: EditorViewMode;
  notebookCells: NotebookCell[];
  notebookResults: Record<string, NotebookCellResult>;
  runningCellId: string | null;

  terminalMode: TerminalMode;
  terminalPrompt: string;
  terminalHistory: string[];
  terminalSessionHistory: string[];
  terminalTranscript: TerminalTranscriptEntry[];

  previewMutationLog: PreviewMutationEntry[];

  httpMethod: HttpMethod;
  httpPath: string;
  httpBody: string;

  cliCommand: string;
  cliHistory: string[];
  routeTracePath: string;

  activeOutputTab: OutputTab;
  explorerOpen: boolean;
  dockPosition: 'right' | 'bottom';
  busyAction: string | null;
  elapsedMs: number | null;
  fuelUsed: number | null;
  toastMessage: string | null;
  pendingCursorTarget: { file: string; line: number; column: number; nonce: number } | null;

  consoleLogs: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  httpResponse: HttpResponseData | null;
  cdsCompile: CapCompileResult | null;
  pythonTables: PythonTableResult[];
  platformSim: PlatformSimResult | null;
  meshResult: MeshRunResult | null;
  capTestResult: CapTestSuiteResult | null;
  mcpGatewayResult: McpGatewayResult | null;
  eventPipelineResult: EventMeshPipelineResult | null;

  bootstrap: () => Promise<void>;
  setRuntime: (runtime: RuntimeMode) => void;
  loadStarter: (starterId: string) => void;
  resetCurrentStarter: () => void;
  setPersona: (persona: PersonaId) => void;

  selectFile: (name: string) => void;
  closeTab: (name: string) => void;
  updateFileContent: (name: string, content: string) => void;
  addFile: (name: string, content?: string) => void;
  renameFile: (oldName: string, newName: string) => void;
  deleteFile: (name: string) => void;

  setEditorViewMode: (mode: EditorViewMode) => void;
  setNotebookCells: (cells: NotebookCell[]) => void;
  runNotebookCell: (idx: number) => Promise<void>;
  runAllNotebookCells: () => Promise<void>;
  restartNotebookKernel: () => void;
  clearNotebookOutputs: () => void;
  importIpynbFile: (rawJson: string) => void;
  exportIpynbFile: () => void;

  setTerminalMode: (mode: TerminalMode) => void;
  executeTerminalCommand: (cmd: string) => Promise<void>;
  completeTerminalCommand: (prefix: string) => Promise<string[]>;
  clearTerminal: () => void;
  resetTerminalSession: () => void;

  runCapTests: () => Promise<void>;
  importExternalEdmxOrOpenApi: (fileName: string, content: string) => Promise<void>;
  runMcpGatewayList: () => Promise<void>;
  runMcpGatewayCall: (toolName: string, args: Record<string, unknown>) => Promise<void>;
  runEventMeshPipeline: (
    topic: string,
    eventType: string,
    data: unknown,
    queryAfter?: string
  ) => Promise<void>;
  runPreviewODataRequest: (req: {
    method: string;
    path: string;
    body?: string;
  }) => Promise<{ status: number; body: string; json?: unknown }>;
  resetPreviewMutations: () => void;

  setHttpMethod: (method: HttpMethod) => void;
  setHttpPath: (path: string) => void;
  setHttpBody: (body: string) => void;
  setCliCommand: (cmd: string) => void;
  setRouteTracePath: (path: string) => void;

  setActiveOutputTab: (tab: OutputTab) => void;
  setExplorerOpen: (open: boolean) => void;
  setDockPosition: (pos: 'right' | 'bottom') => void;
  setToastMessage: (msg: string | null) => void;
  jumpToDiagnostic: (file: string, line?: number, column?: number) => void;
  clearPendingCursorTarget: () => void;

  runActiveRuntime: () => Promise<void>;
  compileCds: () => Promise<void>;
  sendHttpRequest: (override?: { method?: HttpMethod; path?: string; body?: string }) => Promise<void>;
  runCliCommand: (command?: string) => Promise<void>;
  copyShareUrl: () => Promise<void>;
  exportProjectZip: () => void;
}

const initialStarter = STARTER_TEMPLATES[0];

export const usePlatformStore = create<PlatformState>((set, get) => {
  const persist = () => {
    const s = get();
    scheduleLocalSave({
      runtime: s.runtime,
      starterId: s.starterId,
      workspaceTitle: s.workspaceTitle,
      files: s.files,
      activeFile: s.activeFile,
      persona: s.persona,
      httpMethod: s.httpMethod,
      httpPath: s.httpPath,
      httpBody: s.httpBody,
      editorViewMode: s.editorViewMode,
      terminalMode: s.terminalMode,
    });
  };

  return {
    runtime: initialStarter.runtime,
    starterId: initialStarter.id,
    workspaceTitle: initialStarter.title,
    files: initialStarter.files.map((f) => ({ ...f })),
    openTabs: [initialStarter.defaultFile],
    activeFile: initialStarter.defaultFile,
    persona: 'admin',

    editorViewMode: 'code',
    notebookCells: [],
    notebookResults: {},
    runningCellId: null,

    terminalMode: 'cap-repl',
    terminalPrompt: DEFAULT_REPL_PROMPT,
    terminalHistory: [],
    terminalSessionHistory: [],
    terminalTranscript: [],

    previewMutationLog: [],

    httpMethod: initialStarter.defaultRequest?.method ?? 'GET',
    httpPath: initialStarter.defaultRequest?.path ?? '/odata/v4/catalog/Books',
    httpBody: initialStarter.defaultRequest?.body ?? '{}',

    cliCommand: 'btp list accounts/subaccount',
    cliHistory: [],
    routeTracePath: '/odata/v4/catalog/Books',

    activeOutputTab: defaultOutputTabFor(initialStarter.runtime),
    explorerOpen: true,
    dockPosition: 'right',
    busyAction: null,
    elapsedMs: null,
    fuelUsed: null,
    toastMessage: null,
    pendingCursorTarget: null,

    consoleLogs: [],
    diagnostics: [],
    httpResponse: null,
    cdsCompile: null,
    pythonTables: [],
    platformSim: null,
    meshResult: null,
    capTestResult: null,
    mcpGatewayResult: null,
    eventPipelineResult: null,

    bootstrap: async () => {
      if (typeof window !== 'undefined') {
        // 1. Deep-link `#ws=z...` or `#ws=u...` from inline tutorial :::playground blocks
        const decoded = await decodeWorkspaceFromHash(window.location.hash);
        if (decoded) {
          const active =
            decoded.active && decoded.files.some((f) => f.name === decoded.active)
              ? decoded.active
              : decoded.files[0].name;
          const activeFileObj = decoded.files.find((f) => f.name === active);
          const starter = getStarterForRuntime(decoded.runtime);
          const openAsNotebook =
            decoded.mode === 'notebook' || active.toLowerCase().endsWith('.ipynb');
          const nextTerminalMode: TerminalMode =
            decoded.mode === 'repl'
              ? 'cap-repl'
              : decoded.mode === 'terminal'
              ? 'platform'
              : decoded.runtime === 'cap'
              ? 'cap-repl'
              : 'platform';

          const parsedReq = parseSharedRequest(decoded.request);
          const nextPersona: PersonaId = isValidPersonaId(decoded.persona)
            ? decoded.persona
            : 'admin';

          set({
            runtime: decoded.runtime,
            starterId: starter.id,
            workspaceTitle: decoded.title || starter.title,
            files: decoded.files,
            openTabs: [active],
            activeFile: active,
            persona: nextPersona,
            editorViewMode: openAsNotebook ? 'notebook' : 'code',
            notebookCells: openAsNotebook ? extractCellsFromFile(activeFileObj) : [],
            notebookResults: {},
            runningCellId: null,
            terminalMode: nextTerminalMode,
            terminalPrompt:
              nextTerminalMode === 'cap-repl' ? DEFAULT_REPL_PROMPT : DEFAULT_PLATFORM_PROMPT,
            terminalHistory: [],
            terminalSessionHistory: [],
            terminalTranscript: [],
            previewMutationLog: [],
            activeOutputTab: defaultOutputTabFor(decoded.runtime, decoded.mode),
            httpMethod: parsedReq?.method ?? starter.defaultRequest?.method ?? 'GET',
            httpPath: parsedReq?.path ?? starter.defaultRequest?.path ?? '/odata/v4/catalog/Books',
            httpBody: starter.defaultRequest?.body ?? '{}',
            cliCommand: decoded.command ?? starter.defaultCommand ?? 'btp list accounts/subaccount',
            toastMessage: 'Loaded shared workspace from link.',
          });
          await get().runActiveRuntime();
          return;
        }

        // 2. Query parameter `?runtime=cap|python|platform|mesh` or `?starter=<id>`
        const qs = new URLSearchParams(window.location.search);
        const reqStarter = qs.get('starter');
        const reqRuntime = qs.get('runtime') as RuntimeMode | null;
        if (reqStarter && getStarterById(reqStarter)) {
          get().loadStarter(reqStarter);
          return;
        }
        if (
          reqRuntime === 'cap' ||
          reqRuntime === 'python' ||
          reqRuntime === 'platform' ||
          reqRuntime === 'mesh'
        ) {
          get().setRuntime(reqRuntime);
          return;
        }

        // 3. Restore localStorage autosave
        const saved = readLocalDraft();
        if (saved) {
          const active = saved.files.some((f) => f.name === saved.activeFile)
            ? saved.activeFile
            : saved.files[0].name;
          const activeFileObj = saved.files.find((f) => f.name === active);
          const openAsNotebook =
            saved.editorViewMode === 'notebook' || active.toLowerCase().endsWith('.ipynb');
          const nextTerminalMode: TerminalMode =
            saved.terminalMode ?? (saved.runtime === 'cap' ? 'cap-repl' : 'platform');
          set({
            runtime: saved.runtime,
            starterId: saved.starterId,
            workspaceTitle: saved.workspaceTitle,
            files: saved.files,
            openTabs: [active],
            activeFile: active,
            persona: saved.persona || 'admin',
            editorViewMode: openAsNotebook ? 'notebook' : 'code',
            notebookCells: openAsNotebook ? extractCellsFromFile(activeFileObj) : [],
            notebookResults: {},
            terminalMode: nextTerminalMode,
            terminalPrompt:
              nextTerminalMode === 'cap-repl' ? DEFAULT_REPL_PROMPT : DEFAULT_PLATFORM_PROMPT,
            httpMethod: saved.httpMethod || 'GET',
            httpPath: saved.httpPath || '/odata/v4/catalog/Books',
            httpBody: saved.httpBody || '{}',
            activeOutputTab: defaultOutputTabFor(saved.runtime),
          });
        }
      }
      await get().runActiveRuntime();
    },

    setRuntime: (runtime) => {
      const starter = getStarterForRuntime(runtime);
      get().loadStarter(starter.id);
    },

    loadStarter: (starterId) => {
      const starter = getStarterById(starterId) ?? STARTER_TEMPLATES[0];
      const clonedFiles = starter.files.map((f) => ({ ...f }));
      const defaultFileObj = clonedFiles.find((f) => f.name === starter.defaultFile) ?? clonedFiles[0];
      const openAsNotebook =
        starter.mode === 'notebook' || starter.defaultFile.toLowerCase().endsWith('.ipynb');
      const nextTerminalMode: TerminalMode =
        starter.mode === 'repl'
          ? 'cap-repl'
          : starter.mode === 'terminal'
          ? 'platform'
          : starter.runtime === 'cap'
          ? 'cap-repl'
          : 'platform';

      const initialOutputTab: OutputTab =
        starter.id === 'cap-fiori-bookshop'
          ? 'ui5'
          : starter.id === 'mesh-event-grounding-mcp'
          ? 'events'
          : defaultOutputTabFor(starter.runtime, starter.mode);

      set({
        runtime: starter.runtime,
        starterId: starter.id,
        workspaceTitle: starter.title,
        files: clonedFiles,
        openTabs: [starter.defaultFile],
        activeFile: starter.defaultFile,
        editorViewMode: openAsNotebook ? 'notebook' : 'code',
        notebookCells: openAsNotebook ? extractCellsFromFile(defaultFileObj) : [],
        notebookResults: {},
        runningCellId: null,
        terminalMode: nextTerminalMode,
        terminalPrompt:
          nextTerminalMode === 'cap-repl' ? DEFAULT_REPL_PROMPT : DEFAULT_PLATFORM_PROMPT,
        terminalHistory: [],
        terminalSessionHistory: [],
        terminalTranscript: [],
        previewMutationLog: [],
        httpMethod: starter.defaultRequest?.method ?? 'GET',
        httpPath: starter.defaultRequest?.path ?? '/odata/v4/catalog/Books',
        httpBody: starter.defaultRequest?.body ?? '{}',
        cliCommand: starter.defaultCommand ?? 'btp list accounts/subaccount',
        activeOutputTab: initialOutputTab,
        consoleLogs: [],
        diagnostics: [],
        httpResponse: null,
        cdsCompile: null,
        pythonTables: [],
        platformSim: null,
        meshResult: null,
        capTestResult: null,
        mcpGatewayResult: null,
        eventPipelineResult: null,
        elapsedMs: null,
        fuelUsed: null,
      });
      persist();
      void get().runActiveRuntime();
    },

    resetCurrentStarter: () => {
      const { starterId } = get();
      get().loadStarter(starterId);
      set({ toastMessage: 'Workspace reset to starter template.' });
    },

    setPersona: (persona) => {
      set({ persona });
      persist();
    },

    selectFile: (name) => {
      set((s) => {
        const target = s.files.find((f) => f.name === name);
        if (!target) return s;
        const openTabs = s.openTabs.includes(name) ? s.openTabs : [...s.openTabs, name];
        if (name.toLowerCase().endsWith('.ipynb')) {
          return {
            activeFile: name,
            openTabs,
            editorViewMode: 'notebook',
            notebookCells: extractCellsFromFile(target),
            notebookResults: {},
          };
        }
        return {
          activeFile: name,
          openTabs,
          editorViewMode: 'code',
        };
      });
      persist();
    },

    closeTab: (name) => {
      set((s) => {
        const nextTabs = s.openTabs.filter((t) => t !== name);
        if (nextTabs.length === 0 && s.files.length > 0) {
          const fallback = s.files[0];
          const isNb = fallback.name.toLowerCase().endsWith('.ipynb');
          return {
            openTabs: [fallback.name],
            activeFile: fallback.name,
            editorViewMode: isNb ? 'notebook' : 'code',
            ...(isNb ? { notebookCells: extractCellsFromFile(fallback), notebookResults: {} } : {}),
          };
        }
        const nextActive =
          s.activeFile === name ? nextTabs[nextTabs.length - 1] ?? '' : s.activeFile;
        const nextFileObj = s.files.find((f) => f.name === nextActive);
        const isNb = nextActive.toLowerCase().endsWith('.ipynb');
        return {
          openTabs: nextTabs,
          activeFile: nextActive,
          editorViewMode: isNb ? 'notebook' : s.activeFile === name ? 'code' : s.editorViewMode,
          ...(s.activeFile === name && isNb
            ? { notebookCells: extractCellsFromFile(nextFileObj), notebookResults: {} }
            : {}),
        };
      });
      persist();
    },

    updateFileContent: (name, content) => {
      set((s) => {
        const files = s.files.map((f) => (f.name === name ? { ...f, content } : f));
        if (name === s.activeFile && name.toLowerCase().endsWith('.ipynb')) {
          try {
            const parsed = parseIpynb(content);
            return { files, notebookCells: parsed, previewMutationLog: [] };
          } catch {
            return { files, previewMutationLog: [] };
          }
        }
        return { files, previewMutationLog: [] };
      });
      persist();
    },

    addFile: (rawName, content = '') => {
      const name = rawName.trim().replace(/^\/+/, '');
      if (!name) return;
      const exists = get().files.some((f) => f.name.toLowerCase() === name.toLowerCase());
      if (exists) {
        set({ toastMessage: `File "${name}" already exists.` });
        return;
      }
      const isNb = name.toLowerCase().endsWith('.ipynb');
      const initialContent =
        isNb && !content.trim()
          ? serializeIpynb([{ id: 'cell-1', kind: 'code', source: 'print("Hello SAP Business AI Platform")' }])
          : content;
      const nextFile: SourceFile = { name, content: initialContent };
      set((s) => ({
        files: [...s.files, nextFile],
        openTabs: [...s.openTabs, name],
        activeFile: name,
        editorViewMode: isNb ? 'notebook' : 'code',
        ...(isNb ? { notebookCells: extractCellsFromFile(nextFile), notebookResults: {} } : {}),
        previewMutationLog: [],
        toastMessage: `Created ${name}`,
      }));
      persist();
    },

    renameFile: (oldName, rawNewName) => {
      const newName = rawNewName.trim().replace(/^\/+/, '');
      if (!newName || newName === oldName) return;
      if (get().files.some((f) => f.name.toLowerCase() === newName.toLowerCase())) {
        set({ toastMessage: `File "${newName}" already exists.` });
        return;
      }
      set((s) => ({
        files: s.files.map((f) => (f.name === oldName ? { ...f, name: newName } : f)),
        openTabs: s.openTabs.map((t) => (t === oldName ? newName : t)),
        activeFile: s.activeFile === oldName ? newName : s.activeFile,
        previewMutationLog: [],
      }));
      persist();
    },

    deleteFile: (name) => {
      set((s) => {
        if (s.files.length <= 1) {
          return { toastMessage: 'Cannot delete the last file in the workspace.' };
        }
        const files = s.files.filter((f) => f.name !== name);
        const openTabs = s.openTabs.filter((t) => t !== name);
        const activeFile =
          s.activeFile === name ? openTabs[0] ?? files[0].name : s.activeFile;
        const ensuredTabs = openTabs.includes(activeFile) ? openTabs : [...openTabs, activeFile];
        const activeObj = files.find((f) => f.name === activeFile);
        const isNb = activeFile.toLowerCase().endsWith('.ipynb');
        return {
          files,
          openTabs: ensuredTabs,
          activeFile,
          editorViewMode: isNb ? 'notebook' : 'code',
          ...(isNb ? { notebookCells: extractCellsFromFile(activeObj), notebookResults: {} } : {}),
          previewMutationLog: [],
          toastMessage: `Deleted ${name}`,
        };
      });
      persist();
    },

    /* ─── Notebook Emulator Actions ─── */

    setEditorViewMode: (mode) => {
      const s = get();
      if (mode === s.editorViewMode) return;
      if (mode === 'notebook') {
        const activeObj = s.files.find((f) => f.name === s.activeFile);
        const cells = extractCellsFromFile(activeObj);
        set({ editorViewMode: 'notebook', notebookCells: cells });
      } else {
        set({ editorViewMode: 'code' });
      }
      persist();
    },

    setNotebookCells: (cells) => {
      set((s) => {
        const activeIsIpynb = s.activeFile.toLowerCase().endsWith('.ipynb');
        const activeIsPy = s.activeFile.toLowerCase().endsWith('.py');
        const serialized = activeIsIpynb
          ? serializeIpynb(cells, s.notebookResults)
          : activeIsPy
          ? notebookCellsToPyScript(cells)
          : null;
        const files =
          serialized !== null
            ? s.files.map((f) => (f.name === s.activeFile ? { ...f, content: serialized } : f))
            : s.files;
        return { notebookCells: cells, files };
      });
      persist();
    },

    runNotebookCell: async (idx) => {
      const s = get();
      const targetCell = s.notebookCells[idx];
      if (!targetCell) return;
      const personaInfo = PERSONAS[s.persona];
      const supportFiles = s.files.filter((f) => f.name !== s.activeFile);

      set({
        busyAction: `Running cell ${idx + 1}...`,
        runningCellId: targetCell.id,
      });

      try {
        const { elapsedMs, data } = await platformClient.runPythonNotebook({
          files: supportFiles,
          cells: s.notebookCells,
          runUpToIndex: idx,
          persona: personaInfo,
        });

        const currentState = get();
        // Drop stale downstream notebookResults for cells at index > idx so they render [ ]
        const upToIds = new Set(currentState.notebookCells.slice(0, idx + 1).map((c) => c.id));
        const nextResults: Record<string, NotebookCellResult> = {};
        for (const [cellId, existingRes] of Object.entries(currentState.notebookResults)) {
          if (upToIds.has(cellId)) {
            nextResults[cellId] = existingRes;
          }
        }
        for (const cr of data.cells ?? []) {
          if (upToIds.has(cr.id)) {
            nextResults[cr.id] = cr;
          }
        }

        const activeIsIpynb = currentState.activeFile.toLowerCase().endsWith('.ipynb');
        const updatedFiles = activeIsIpynb
          ? currentState.files.map((f) =>
              f.name === currentState.activeFile
                ? { ...f, content: serializeIpynb(currentState.notebookCells, nextResults) }
                : f
            )
          : currentState.files;

        const cellLogs: ConsoleEntry[] = [];
        const ran = nextResults[targetCell.id];
        if (ran) {
          for (const line of ran.stdout ?? []) {
            cellLogs.push({ level: 'log', text: line });
          }
          if (!ran.ok && ran.error) {
            cellLogs.push({ level: 'error', text: ran.error });
          }
        }

        set({
          busyAction: null,
          runningCellId: null,
          elapsedMs,
          fuelUsed: data.totalFuelUsed ?? null,
          notebookResults: nextResults,
          files: updatedFiles,
          diagnostics: data.diagnostics ?? [],
          consoleLogs: cellLogs.length > 0 ? cellLogs : currentState.consoleLogs,
        });
        persist();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((st) => {
          const upToIds = new Set(st.notebookCells.slice(0, idx + 1).map((c) => c.id));
          const prunedResults: Record<string, NotebookCellResult> = {};
          for (const [cellId, existingRes] of Object.entries(st.notebookResults)) {
            if (upToIds.has(cellId)) {
              prunedResults[cellId] = existingRes;
            }
          }
          prunedResults[targetCell.id] = {
            id: targetCell.id,
            kind: targetCell.kind,
            ok: false,
            stdout: [],
            error: msg,
            fuelUsed: 0,
          };
          return {
            busyAction: null,
            runningCellId: null,
            notebookResults: prunedResults,
            consoleLogs: [{ level: 'error', text: msg }],
          };
        });
      }
    },

    runAllNotebookCells: async () => {
      const s = get();
      if (s.notebookCells.length === 0) return;
      const personaInfo = PERSONAS[s.persona];
      const supportFiles = s.files.filter((f) => f.name !== s.activeFile);
      const firstCodeCell = s.notebookCells.find((c) => c.kind === 'code');

      set({
        busyAction: 'Running Notebook...',
        runningCellId: firstCodeCell?.id ?? null,
      });

      try {
        const { elapsedMs, data } = await platformClient.runPythonNotebook({
          files: supportFiles,
          cells: s.notebookCells,
          persona: personaInfo,
        });

        const nextResults: Record<string, NotebookCellResult> = {};
        const logs: ConsoleEntry[] = [];
        for (const cr of data.cells ?? []) {
          nextResults[cr.id] = cr;
          for (const line of cr.stdout ?? []) {
            logs.push({ level: 'log', text: line });
          }
          if (!cr.ok && cr.error) {
            logs.push({ level: 'error', text: cr.error });
          }
        }

        const currentState = get();
        const activeIsIpynb = currentState.activeFile.toLowerCase().endsWith('.ipynb');
        const updatedFiles = activeIsIpynb
          ? currentState.files.map((f) =>
              f.name === currentState.activeFile
                ? { ...f, content: serializeIpynb(currentState.notebookCells, nextResults) }
                : f
            )
          : currentState.files;

        set({
          busyAction: null,
          runningCellId: null,
          elapsedMs,
          fuelUsed: data.totalFuelUsed ?? null,
          notebookResults: nextResults,
          files: updatedFiles,
          diagnostics: data.diagnostics ?? [],
          consoleLogs: logs,
        });
        persist();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          runningCellId: null,
          consoleLogs: [{ level: 'error', text: msg }],
          toastMessage: msg,
        });
      }
    },

    restartNotebookKernel: () => {
      set({
        notebookResults: {},
        runningCellId: null,
        toastMessage: 'Python 3 WASM kernel restarted.',
      });
    },

    clearNotebookOutputs: () => {
      set((s) => {
        const activeIsIpynb = s.activeFile.toLowerCase().endsWith('.ipynb');
        const files = activeIsIpynb
          ? s.files.map((f) =>
              f.name === s.activeFile
                ? { ...f, content: serializeIpynb(s.notebookCells, {}) }
                : f
            )
          : s.files;
        return { notebookResults: {}, files, toastMessage: 'Cleared notebook outputs.' };
      });
      persist();
    },

    importIpynbFile: (rawJson) => {
      const parsed = parseIpynb(rawJson);
      const serialized = serializeIpynb(parsed, {});
      set((s) => {
        const targetName = s.activeFile.toLowerCase().endsWith('.ipynb')
          ? s.activeFile
          : 'imported_notebook.ipynb';
        const exists = s.files.some((f) => f.name === targetName);
        const files = exists
          ? s.files.map((f) => (f.name === targetName ? { ...f, content: serialized } : f))
          : [...s.files, { name: targetName, content: serialized }];
        const openTabs = s.openTabs.includes(targetName) ? s.openTabs : [...s.openTabs, targetName];
        return {
          files,
          openTabs,
          activeFile: targetName,
          editorViewMode: 'notebook',
          notebookCells: parsed,
          notebookResults: {},
          toastMessage: `Imported ${parsed.length} notebook cells into ${targetName}.`,
        };
      });
      persist();
    },

    exportIpynbFile: () => {
      const s = get();
      const content = serializeIpynb(s.notebookCells, s.notebookResults);
      if (typeof document === 'undefined' || typeof URL === 'undefined') return;
      const blob = new Blob([content], { type: 'application/x-ipynb+json' });
      const url = URL.createObjectURL(blob);
      const stem =
        (s.activeFile.replace(/\.(ipynb|py)$/i, '') || s.starterId)
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-|-$/g, '') || 'notebook';
      const a = document.createElement('a');
      a.href = url;
      a.download = `${stem}.ipynb`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      set({ toastMessage: `Exported ${stem}.ipynb` });
    },

    /* ─── Interactive Terminal / CAP REPL Actions ─── */

    setTerminalMode: (mode) => {
      set({
        terminalMode: mode,
        terminalPrompt: mode === 'cap-repl' ? DEFAULT_REPL_PROMPT : DEFAULT_PLATFORM_PROMPT,
      });
      persist();
    },

    executeTerminalCommand: async (rawCmd) => {
      const cmd = rawCmd.trim();
      if (!cmd) return;
      const s = get();
      const personaInfo = PERSONAS[s.persona];
      const promptUsed = s.terminalPrompt;

      if (cmd === 'clear' || cmd === '.clear') {
        get().clearTerminal();
        return;
      }

      set({
        busyAction: s.terminalMode === 'cap-repl' ? 'Evaluating CAP REPL...' : 'Running CLI...',
      });

      try {
        if (s.terminalMode === 'cap-repl') {
          const { elapsedMs, data } = await platformClient.runCapRepl({
            files: s.files,
            history: s.terminalSessionHistory,
            line: cmd,
            persona: personaInfo,
          });

          const outLines: TerminalTranscriptEntry['lines'] = [];
          for (const d of data.diagnostics ?? []) {
            outLines.push({
              text: `${d.code ? `[${d.code}] ` : ''}${d.message}`,
              ansiKind: String(d.severity).toLowerCase() === 'warning' ? 'warn' : 'error',
            });
          }
          for (const entry of data.console ?? []) {
            if (entry?.text) {
              outLines.push({
                text: String(entry.text),
                ansiKind: normalizeAnsiKind(entry.level),
              });
            }
          }
          if (typeof data.output === 'string' && data.output.length > 0) {
            for (const line of data.output.replace(/\r\n/g, '\n').split('\n')) {
              outLines.push({ text: line, ansiKind: data.ok ? 'info' : 'error' });
            }
          } else if (data.value !== undefined) {
            const formatted =
              typeof data.value === 'string'
                ? data.value
                : JSON.stringify(data.value, null, 2);
            for (const line of formatted.split('\n')) {
              outLines.push({ text: line, ansiKind: 'json' });
            }
          }

          set((st) => ({
            busyAction: null,
            elapsedMs,
            fuelUsed: data.fuelUsed ?? st.fuelUsed,
            terminalHistory: [...st.terminalHistory.slice(-(MAX_TERMINAL_SESSION_HISTORY - 1)), cmd],
            terminalSessionHistory: data.ok
              ? [...st.terminalSessionHistory.slice(-(MAX_TERMINAL_SESSION_HISTORY - 1)), cmd]
              : st.terminalSessionHistory,
            terminalTranscript: [
              ...st.terminalTranscript,
              { command: cmd, prompt: promptUsed, lines: outLines },
            ],
            diagnostics: data.diagnostics ?? st.diagnostics,
          }));
          return;
        }

        // Platform CLI stateful session
        const { elapsedMs, data } = await platformClient.runPlatformCliSession({
          files: s.files,
          history: s.terminalSessionHistory,
          command: cmd,
          persona: personaInfo,
        });

        const nextPrompt =
          typeof data.prompt === 'string' && data.prompt.trim().length > 0
            ? data.prompt.trim()
            : s.terminalPrompt;
        const lines: TerminalTranscriptEntry['lines'] = (data.lines ?? []).map((l) => ({
          text: l.text,
          ansiKind: normalizeAnsiKind(l.ansiKind),
        }));

        const syncedSim: PlatformSimResult = {
          ok: data.ok,
          console: lines.map((l) => ({
            level: l.ansiKind === 'error' ? 'error' : l.ansiKind === 'warn' ? 'warn' : 'info',
            text: l.text,
          })),
          diagnostics: s.diagnostics,
          topology: data.topology ?? s.platformSim?.topology ?? {},
          vcapServices: data.vcapServices ?? s.platformSim?.vcapServices ?? {},
          vcapApplication: data.vcapApplication ?? s.platformSim?.vcapApplication ?? {},
          mtaGraph: data.mtaGraph ?? s.platformSim?.mtaGraph,
          routeTrace: s.platformSim?.routeTrace,
          jwt: s.platformSim?.jwt,
          events: data.events ?? s.platformSim?.events ?? [],
          auditLog: data.auditLog ?? s.platformSim?.auditLog ?? [],
        };

        set((st) => ({
          busyAction: null,
          elapsedMs,
          terminalPrompt: nextPrompt,
          cliCommand: cmd,
          terminalHistory: [...st.terminalHistory.slice(-(MAX_TERMINAL_SESSION_HISTORY - 1)), cmd],
          terminalSessionHistory: data.ok
            ? [...st.terminalSessionHistory.slice(-(MAX_TERMINAL_SESSION_HISTORY - 1)), cmd]
            : st.terminalSessionHistory,
          cliHistory:
            st.cliHistory[st.cliHistory.length - 1] !== cmd
              ? [...st.cliHistory.slice(-19), cmd]
              : st.cliHistory,
          terminalTranscript: [
            ...st.terminalTranscript,
            { command: cmd, prompt: promptUsed, lines },
          ],
          platformSim: syncedSim,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((st) => ({
          busyAction: null,
          terminalHistory: [...st.terminalHistory.slice(-(MAX_TERMINAL_SESSION_HISTORY - 1)), cmd],
          terminalTranscript: [
            ...st.terminalTranscript,
            {
              command: cmd,
              prompt: promptUsed,
              lines: [{ text: msg, ansiKind: 'error' }],
            },
          ],
        }));
      }
    },

    completeTerminalCommand: async (prefix) => {
      const s = get();
      const low = prefix.trim().toLowerCase();

      if (s.terminalMode === 'cap-repl') {
        const entityNames = extractCdsEntityHints(s.files, s.cdsCompile?.entities ?? []);
        const candidates = [
          '.entities',
          '.services',
          '.help',
          '.clear',
          'await SELECT.from(',
          'await SELECT.one.from(',
          'await INSERT.into(',
          'await UPDATE(',
          'await DELETE.from(',
          ...entityNames.map((e) => `await SELECT.from(${e})`),
        ];
        return candidates.filter((c) => c.toLowerCase().startsWith(low));
      }

      try {
        const { data } = await platformClient.runPlatformCliSession({
          files: s.files,
          history: s.terminalSessionHistory,
          command: '',
          completePrefix: prefix,
          persona: PERSONAS[s.persona],
        });
        if (Array.isArray(data.completions) && data.completions.length > 0) {
          return data.completions;
        }
      } catch {
        // Fallback to static completion list if v0.2.0 WASM export isn't loaded yet
      }
      return FALLBACK_CLI_COMPLETIONS.filter((c) => c.toLowerCase().startsWith(low));
    },

    clearTerminal: () => {
      set({ terminalTranscript: [] });
    },

    resetTerminalSession: () => {
      const mode = get().terminalMode;
      set({
        terminalHistory: [],
        terminalSessionHistory: [],
        terminalTranscript: [],
        terminalPrompt: mode === 'cap-repl' ? DEFAULT_REPL_PROMPT : DEFAULT_PLATFORM_PROMPT,
        toastMessage: 'Terminal session reset.',
      });
    },

    /* ─── CAP Tests & External EDMX/OpenAPI Import ─── */

    runCapTests: async () => {
      const s = get();
      const personaInfo = PERSONAS[s.persona];
      const testFile = s.activeFile.toLowerCase().endsWith('.test.js')
        ? s.activeFile
        : s.files.find((f) => f.name.toLowerCase().endsWith('.test.js'))?.name;

      set({ busyAction: 'Running cds.test()...' });
      try {
        const { elapsedMs, data } = await platformClient.runCapTestSuite({
          files: s.files,
          testFile,
          persona: personaInfo,
        });
        set({
          busyAction: null,
          elapsedMs,
          fuelUsed: data.fuelUsed ?? null,
          capTestResult: data,
          consoleLogs: data.console ?? [],
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'tests',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          consoleLogs: [{ level: 'error', text: msg }],
          activeOutputTab: 'tests',
          toastMessage: msg,
        });
      }
    },

    importExternalEdmxOrOpenApi: async (fileName, content) => {
      set({ busyAction: 'Importing External API...' });
      try {
        const { elapsedMs, data } = await platformClient.importCapExternal({
          fileName,
          content,
        });
        if (data.ok && data.cdsFileName && data.cdsContent) {
          set((s) => {
            const exists = s.files.some((f) => f.name === data.cdsFileName);
            const files = exists
              ? s.files.map((f) =>
                  f.name === data.cdsFileName ? { ...f, content: data.cdsContent } : f
                )
              : [...s.files, { name: data.cdsFileName, content: data.cdsContent }];
            const openTabs = s.openTabs.includes(data.cdsFileName)
              ? s.openTabs
              : [...s.openTabs, data.cdsFileName];
            return {
              busyAction: null,
              elapsedMs,
              files,
              openTabs,
              activeFile: data.cdsFileName,
              editorViewMode: 'code',
              previewMutationLog: [],
              diagnostics: data.diagnostics ?? [],
              toastMessage: `Imported ${data.entities.length} entities into ${data.cdsFileName}.`,
            };
          });
          persist();
        } else {
          set({
            busyAction: null,
            elapsedMs,
            diagnostics: data.diagnostics ?? [],
            toastMessage: 'External API import finished with diagnostics.',
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          consoleLogs: [{ level: 'error', text: msg }],
          toastMessage: msg,
        });
      }
    },

    /* ─── MCP Gateway & Event Mesh Pipeline Actions ─── */

    runMcpGatewayList: async () => {
      const s = get();
      set({ busyAction: 'Discovering MCP Tools...' });
      try {
        const { elapsedMs, data } = await platformClient.runMcpGateway({
          files: s.files,
          method: 'tools/list',
          persona: PERSONAS[s.persona],
        });
        set({
          busyAction: null,
          elapsedMs,
          mcpGatewayResult: data,
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'events',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          consoleLogs: [{ level: 'error', text: msg }],
          toastMessage: msg,
        });
      }
    },

    runMcpGatewayCall: async (toolName, args) => {
      const s = get();
      set({ busyAction: `Calling MCP ${toolName}...` });
      try {
        const { elapsedMs, data } = await platformClient.runMcpGateway({
          files: s.files,
          method: 'tools/call',
          toolName,
          arguments: args,
          persona: PERSONAS[s.persona],
        });
        set((st) => ({
          busyAction: null,
          elapsedMs,
          mcpGatewayResult: {
            ...data,
            tools: data.tools ?? st.mcpGatewayResult?.tools,
          },
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'events',
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          consoleLogs: [{ level: 'error', text: msg }],
          toastMessage: msg,
        });
      }
    },

    runEventMeshPipeline: async (topic, eventType, dataPayload, queryAfter) => {
      const s = get();
      set({ busyAction: 'Publishing CloudEvent...' });
      try {
        const { elapsedMs, data } = await platformClient.runEventMeshPipeline({
          files: s.files,
          topic,
          eventType,
          data: dataPayload,
          queryAfter,
          persona: PERSONAS[s.persona],
        });
        set({
          busyAction: null,
          elapsedMs,
          eventPipelineResult: data,
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'events',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          busyAction: null,
          consoleLogs: [{ level: 'error', text: msg }],
          toastMessage: msg,
        });
      }
    },

    /* ─── Direct OData Helper for Ui5LivePreview (never overwrites editor state) ─── */

    resetPreviewMutations: () => {
      set({ previewMutationLog: [] });
    },

    runPreviewODataRequest: async (req) => {
      const s = get();
      const method = normalizeHttpMethod(req.method);
      const isMutation =
        method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE';
      const isSpecialEndpoint = /\/\$(metadata|batch)([?#]|$)/i.test(req.path);
      const splitTarget = !isSpecialEndpoint ? splitODataServicePath(req.path) : null;

      const populateCsnIfMissing = (data: {
        ok: boolean;
        csn?: unknown;
        ddl?: { sqlite: string; hana: string };
        edmx?: string;
        diagnostics?: PlatformDiagnostic[];
        entities?: string[];
      }) => {
        if (!get().cdsCompile && (data.csn || data.ddl || data.edmx)) {
          set({
            cdsCompile: {
              ok: data.ok,
              csn: data.csn ?? {},
              ddl: data.ddl ?? { sqlite: '', hana: '' },
              edmx: data.edmx ?? '',
              diagnostics: data.diagnostics ?? [],
              entities: data.entities ?? [],
              services: [],
            },
          });
        }
      };

      const recordMutation = (respJson: unknown) => {
        const storedBody = enrichMutationBodyWithReturnedKey(method, req.body, respJson);
        set((st) => ({
          previewMutationLog: [
            ...st.previewMutationLog.slice(-(MAX_PREVIEW_MUTATION_LOG - 1)),
            {
              method,
              path: req.path,
              ...(storedBody !== undefined ? { body: storedBody } : {}),
            },
          ],
        }));
      };

      // Replay prior successful CRUD mutations against the same CapDatabase via OData V4 JSON $batch
      if (s.previewMutationLog.length > 0 && splitTarget) {
        const priorForService = s.previewMutationLog
          .map((m) => ({ entry: m, split: splitODataServicePath(m.path) }))
          .filter(
            (item): item is { entry: PreviewMutationEntry; split: { serviceBase: string; relativeUrl: string } } =>
              Boolean(item.split && item.split.serviceBase === splitTarget.serviceBase)
          );

        if (priorForService.length > 0) {
          const batchRequests = [
            ...priorForService.map((item, idx) => ({
              id: String(idx + 1),
              method: item.entry.method,
              url: item.split.relativeUrl,
              ...(item.entry.method !== 'GET' &&
              item.entry.method !== 'DELETE' &&
              item.entry.body !== undefined
                ? { body: parseBatchSubBody(item.entry.body) }
                : {}),
            })),
            {
              id: String(priorForService.length + 1),
              method,
              url: splitTarget.relativeUrl,
              ...(method !== 'GET' && method !== 'DELETE' && req.body !== undefined
                ? { body: parseBatchSubBody(req.body) }
                : {}),
            },
          ];

          const { data: batchData } = await platformClient.runCap({
            files: s.files,
            request: {
              method: 'POST',
              path: `${splitTarget.serviceBase}/$batch`,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ requests: batchRequests }),
            },
            persona: PERSONAS[s.persona],
          });

          populateCsnIfMissing(batchData);

          const batchResp = batchData.response;
          let parsedBatch: { responses?: Array<{ id?: string; status?: number; body?: unknown }> } | null = null;
          if (batchResp?.json && typeof batchResp.json === 'object') {
            parsedBatch = batchResp.json as { responses?: Array<{ id?: string; status?: number; body?: unknown }> };
          } else if (batchResp?.body) {
            try {
              parsedBatch = JSON.parse(batchResp.body) as {
                responses?: Array<{ id?: string; status?: number; body?: unknown }>;
              };
            } catch {
              parsedBatch = null;
            }
          }

          if (
            batchResp &&
            batchResp.status >= 200 &&
            batchResp.status < 300 &&
            Array.isArray(parsedBatch?.responses) &&
            parsedBatch.responses.length > 0
          ) {
            const lastSub = parsedBatch.responses[parsedBatch.responses.length - 1];
            const subStatus = typeof lastSub.status === 'number' ? lastSub.status : 200;
            const subBodyVal = lastSub.body;
            const subBodyStr =
              typeof subBodyVal === 'string'
                ? subBodyVal
                : subBodyVal !== undefined && subBodyVal !== null
                ? JSON.stringify(subBodyVal)
                : '';
            const subJson = typeof subBodyVal === 'string' ? undefined : subBodyVal;

            if (isMutation && subStatus >= 200 && subStatus < 400) {
              recordMutation(subJson);
            }

            return {
              status: subStatus,
              body: subBodyStr,
              json: subJson,
            };
          }
        }
      }

      const { data } = await platformClient.runCap({
        files: s.files,
        request: {
          method,
          path: req.path,
          body: method === 'GET' || method === 'DELETE' ? undefined : req.body,
        },
        persona: PERSONAS[s.persona],
      });

      populateCsnIfMissing(data);

      const resp = data.response;
      const status = resp?.status ?? (data.ok ? 200 : 500);
      if (isMutation && !isSpecialEndpoint && status >= 200 && status < 400) {
        recordMutation(resp?.json);
      }

      return {
        status,
        body:
          resp?.body ??
          (resp?.json !== undefined
            ? JSON.stringify(resp.json)
            : JSON.stringify({ error: { message: 'Empty OData response' } })),
        json: resp?.json,
      };
    },

    setHttpMethod: (httpMethod) => {
      set({ httpMethod });
      persist();
    },
    setHttpPath: (httpPath) => {
      set({ httpPath });
      persist();
    },
    setHttpBody: (httpBody) => {
      set({ httpBody });
      persist();
    },
    setCliCommand: (cliCommand) => set({ cliCommand }),
    setRouteTracePath: (routeTracePath) => set({ routeTracePath }),

    setActiveOutputTab: (activeOutputTab) => set({ activeOutputTab }),
    setExplorerOpen: (explorerOpen) => set({ explorerOpen }),
    setDockPosition: (dockPosition) => set({ dockPosition }),
    setToastMessage: (toastMessage) => set({ toastMessage }),

    jumpToDiagnostic: (file, line = 1, column = 1) => {
      const s = get();
      const targetFile = s.files.find((f) => f.name === file)?.name ?? s.activeFile;
      const openTabs = s.openTabs.includes(targetFile)
        ? s.openTabs
        : [...s.openTabs, targetFile];
      set({
        activeFile: targetFile,
        openTabs,
        editorViewMode: targetFile.toLowerCase().endsWith('.ipynb') ? 'notebook' : 'code',
        pendingCursorTarget: { file: targetFile, line, column, nonce: Date.now() },
      });
    },

    clearPendingCursorTarget: () => set({ pendingCursorTarget: null }),

    runActiveRuntime: async () => {
      const s = get();
      const personaInfo = PERSONAS[s.persona];

      if (s.runtime === 'cap') {
        if (s.activeFile.toLowerCase().endsWith('.test.js')) {
          await get().runCapTests();
          return;
        }
        await get().sendHttpRequest();
        return;
      }

      if (s.runtime === 'mesh') {
        await get().sendHttpRequest();
        return;
      }

      if (s.runtime === 'platform') {
        if (s.activeOutputTab === 'terminal') {
          await get().executeTerminalCommand(s.cliCommand);
          return;
        }
        await get().runCliCommand();
        return;
      }

      // Python runtime — Notebook mode vs Code script mode
      if (s.editorViewMode === 'notebook') {
        await get().runAllNotebookCells();
        return;
      }

      set({ busyAction: 'Running Python...' });
      try {
        const entryFile = s.activeFile.endsWith('.py')
          ? s.activeFile
          : s.files.find((f) => f.name.endsWith('.py'))?.name;
        const { elapsedMs, data } = await platformClient.runPython({
          files: s.files,
          entryFile,
          persona: personaInfo,
        });
        const extraError = data.error
          ? [{ level: 'error', text: data.error }]
          : [];
        set({
          busyAction: null,
          elapsedMs,
          fuelUsed: data.fuelUsed ?? null,
          consoleLogs: [...(data.console ?? []), ...extraError],
          diagnostics: data.diagnostics ?? [],
          pythonTables: normalizePythonTables(data.tables),
          activeOutputTab: 'console',
        });
      } catch (err) {
        set({
          busyAction: null,
          consoleLogs: [
            {
              level: 'error',
              text: err instanceof Error ? err.message : String(err),
            },
          ],
          activeOutputTab: 'console',
        });
      }
    },

    compileCds: async () => {
      const s = get();
      set({ busyAction: 'Compiling CDS...' });
      try {
        const { elapsedMs, data } = await platformClient.compileCap(s.files);
        set({
          busyAction: null,
          elapsedMs,
          cdsCompile: data,
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'cds',
        });
      } catch (err) {
        set({
          busyAction: null,
          consoleLogs: [
            { level: 'error', text: err instanceof Error ? err.message : String(err) },
          ],
          activeOutputTab: 'console',
        });
      }
    },

    sendHttpRequest: async (override) => {
      const s = get();
      const method = override?.method ?? s.httpMethod;
      const path = override?.path ?? s.httpPath;
      const body = override?.body ?? s.httpBody;
      const personaInfo = PERSONAS[s.persona];

      if (override) {
        set({ httpMethod: method, httpPath: path, httpBody: body });
      }

      if (s.runtime === 'mesh') {
        set({ busyAction: 'Tracing Mesh Request...' });
        try {
          const { elapsedMs, data } = await platformClient.runMesh({
            files: s.files,
            request: { method, path, body: method === 'GET' ? undefined : body },
            persona: personaInfo,
          });
          set((st) => ({
            busyAction: null,
            elapsedMs,
            fuelUsed: data.fuelUsed ?? null,
            meshResult: data,
            httpResponse: data.response ?? null,
            consoleLogs: data.console ?? [],
            diagnostics: data.diagnostics ?? [],
            activeOutputTab: st.activeOutputTab === 'events' || st.activeOutputTab === 'ui5' ? st.activeOutputTab : 'mesh',
          }));
        } catch (err) {
          set({
            busyAction: null,
            consoleLogs: [
              { level: 'error', text: err instanceof Error ? err.message : String(err) },
            ],
            activeOutputTab: 'console',
          });
        }
        return;
      }

      set({ busyAction: 'Executing CAP Request...' });
      try {
        const { elapsedMs, data } = await platformClient.runCap({
          files: s.files,
          request: { method, path, body: method === 'GET' ? undefined : body },
          persona: personaInfo,
        });
        const compiled: CapCompileResult | null =
          data.ddl || data.edmx || data.csn
            ? {
                ok: data.ok,
                csn: data.csn ?? {},
                ddl: data.ddl ?? { sqlite: '', hana: '' },
                edmx: data.edmx ?? '',
                diagnostics: data.diagnostics ?? [],
                entities: data.entities ?? [],
                services: [],
              }
            : s.cdsCompile;

        set((st) => ({
          busyAction: null,
          elapsedMs,
          fuelUsed: data.fuelUsed ?? null,
          httpResponse: data.response ?? null,
          cdsCompile: compiled,
          consoleLogs: data.console ?? [],
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: st.activeOutputTab === 'ui5' && !override ? 'ui5' : 'http',
        }));
      } catch (err) {
        set({
          busyAction: null,
          consoleLogs: [
            { level: 'error', text: err instanceof Error ? err.message : String(err) },
          ],
          activeOutputTab: 'console',
        });
      }
    },

    runCliCommand: async (overrideCmd) => {
      const s = get();
      const command = (overrideCmd ?? s.cliCommand).trim();
      const personaInfo = PERSONAS[s.persona];
      set({ busyAction: 'Simulating Platform...' });
      try {
        const { elapsedMs, data } = await platformClient.runPlatformSim({
          files: s.files,
          command,
          routePath: s.routeTracePath,
          persona: personaInfo,
        });
        const nextHistory =
          command && s.cliHistory[s.cliHistory.length - 1] !== command
            ? [...s.cliHistory.slice(-19), command]
            : s.cliHistory;
        set({
          busyAction: null,
          elapsedMs,
          platformSim: data,
          consoleLogs: data.console ?? [],
          diagnostics: data.diagnostics ?? [],
          cliHistory: nextHistory,
          activeOutputTab: 'cockpit',
        });
      } catch (err) {
        set({
          busyAction: null,
          consoleLogs: [
            { level: 'error', text: err instanceof Error ? err.message : String(err) },
          ],
          activeOutputTab: 'console',
        });
      }
    },

    copyShareUrl: async () => {
      const s = get();
      const baseUrl =
        typeof window !== 'undefined'
          ? `${window.location.origin}${window.location.pathname}`
          : '';
      const derivedMode: PlaygroundMode | undefined =
        s.editorViewMode === 'notebook'
          ? 'notebook'
          : s.activeOutputTab === 'terminal'
          ? s.terminalMode === 'cap-repl'
            ? 'repl'
            : 'terminal'
          : undefined;
      const res = await encodeWorkspaceToShareUrl(s.files, {
        runtime: s.runtime,
        ...(derivedMode ? { mode: derivedMode } : {}),
        active: s.activeFile,
        title: s.workspaceTitle,
        request: `${s.httpMethod} ${s.httpPath}`,
        command: s.cliCommand,
        persona: s.persona,
        baseUrl,
      });
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', `#${res.hash}`);
        if (navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(res.fullUrl);
          } catch {
            // Clipboard permission denied — URL hash still updated
          }
        }
      }
      set({
        toastMessage: res.warning
          ? res.warning
          : `Share link copied (${res.length.toLocaleString()} chars).`,
      });
    },

    exportProjectZip: () => {
      const s = get();
      const bytes = buildProjectZipBytes(s.files, {
        title: s.workspaceTitle,
        runtime: s.runtime,
        includeReadme: true,
      });
      const slug = s.starterId.replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
      triggerZipDownload(bytes, `${slug}-sap-platform.zip`);
      set({
        toastMessage: `Exported ${slug}-sap-platform.zip (${bytes.byteLength.toLocaleString()} bytes).`,
      });
    },
  };
});
