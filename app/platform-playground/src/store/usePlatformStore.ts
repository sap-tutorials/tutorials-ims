import { create } from 'zustand';
import {
  PERSONAS,
  STARTER_TEMPLATES,
  getStarterById,
  getStarterForRuntime,
} from '../data/starters';
import { platformClient } from '../lib/platform-client';
import { decodeWorkspaceFromHash, encodeWorkspaceToShareUrl } from '../lib/share-hash';
import { buildProjectZipBytes, triggerZipDownload } from '../lib/zip-export';
import type {
  CapCompileResult,
  ConsoleEntry,
  HttpMethod,
  HttpResponseData,
  MeshRunResult,
  OutputTab,
  PersonaId,
  PlatformDiagnostic,
  PlatformSimResult,
  PythonTableResult,
  RuntimeMode,
  SourceFile,
} from '../types/platform';

const STORAGE_KEY = 'sap-business-ai-platform-playground-v1';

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

function defaultOutputTabFor(runtime: RuntimeMode): OutputTab {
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

export interface PlatformState {
  runtime: RuntimeMode;
  starterId: string;
  workspaceTitle: string;
  files: SourceFile[];
  openTabs: string[];
  activeFile: string;
  persona: PersonaId;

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

    bootstrap: async () => {
      if (typeof window !== 'undefined') {
        // 1. Deep-link `#ws=z...` or `#ws=u...` from inline tutorial :::playground blocks
        const decoded = await decodeWorkspaceFromHash(window.location.hash);
        if (decoded) {
          const active =
            decoded.active && decoded.files.some((f) => f.name === decoded.active)
              ? decoded.active
              : decoded.files[0].name;
          const starter = getStarterForRuntime(decoded.runtime);
          set({
            runtime: decoded.runtime,
            starterId: starter.id,
            workspaceTitle: decoded.title || starter.title,
            files: decoded.files,
            openTabs: [active],
            activeFile: active,
            activeOutputTab: defaultOutputTabFor(decoded.runtime),
            httpMethod: starter.defaultRequest?.method ?? 'GET',
            httpPath: starter.defaultRequest?.path ?? '/odata/v4/catalog/Books',
            httpBody: starter.defaultRequest?.body ?? '{}',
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
          await get().runActiveRuntime();
          return;
        }
        if (
          reqRuntime === 'cap' ||
          reqRuntime === 'python' ||
          reqRuntime === 'platform' ||
          reqRuntime === 'mesh'
        ) {
          get().setRuntime(reqRuntime);
          await get().runActiveRuntime();
          return;
        }

        // 3. Restore localStorage autosave
        const saved = readLocalDraft();
        if (saved) {
          const active = saved.files.some((f) => f.name === saved.activeFile)
            ? saved.activeFile
            : saved.files[0].name;
          set({
            runtime: saved.runtime,
            starterId: saved.starterId,
            workspaceTitle: saved.workspaceTitle,
            files: saved.files,
            openTabs: [active],
            activeFile: active,
            persona: saved.persona || 'admin',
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
      set({
        runtime: starter.runtime,
        starterId: starter.id,
        workspaceTitle: starter.title,
        files: starter.files.map((f) => ({ ...f })),
        openTabs: [starter.defaultFile],
        activeFile: starter.defaultFile,
        httpMethod: starter.defaultRequest?.method ?? 'GET',
        httpPath: starter.defaultRequest?.path ?? '/odata/v4/catalog/Books',
        httpBody: starter.defaultRequest?.body ?? '{}',
        cliCommand: starter.defaultCommand ?? 'btp list accounts/subaccount',
        activeOutputTab: defaultOutputTabFor(starter.runtime),
        consoleLogs: [],
        diagnostics: [],
        httpResponse: null,
        cdsCompile: null,
        pythonTables: [],
        platformSim: null,
        meshResult: null,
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
        if (!s.files.some((f) => f.name === name)) return s;
        const openTabs = s.openTabs.includes(name) ? s.openTabs : [...s.openTabs, name];
        return { activeFile: name, openTabs };
      });
      persist();
    },

    closeTab: (name) => {
      set((s) => {
        const nextTabs = s.openTabs.filter((t) => t !== name);
        if (nextTabs.length === 0 && s.files.length > 0) {
          const fallback = s.files[0].name;
          return { openTabs: [fallback], activeFile: fallback };
        }
        const nextActive =
          s.activeFile === name ? nextTabs[nextTabs.length - 1] ?? '' : s.activeFile;
        return { openTabs: nextTabs, activeFile: nextActive };
      });
      persist();
    },

    updateFileContent: (name, content) => {
      set((s) => ({
        files: s.files.map((f) => (f.name === name ? { ...f, content } : f)),
      }));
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
      set((s) => ({
        files: [...s.files, { name, content }],
        openTabs: [...s.openTabs, name],
        activeFile: name,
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
        return { files, openTabs: ensuredTabs, activeFile, toastMessage: `Deleted ${name}` };
      });
      persist();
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
        pendingCursorTarget: { file: targetFile, line, column, nonce: Date.now() },
      });
    },

    clearPendingCursorTarget: () => set({ pendingCursorTarget: null }),

    runActiveRuntime: async () => {
      const s = get();
      const personaInfo = PERSONAS[s.persona];

      if (s.runtime === 'cap') {
        await get().sendHttpRequest();
        return;
      }

      if (s.runtime === 'mesh') {
        await get().sendHttpRequest();
        return;
      }

      if (s.runtime === 'platform') {
        await get().runCliCommand();
        return;
      }

      // Python runtime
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
          set({
            busyAction: null,
            elapsedMs,
            fuelUsed: data.fuelUsed ?? null,
            meshResult: data,
            httpResponse: data.response ?? null,
            consoleLogs: data.console ?? [],
            diagnostics: data.diagnostics ?? [],
            activeOutputTab: 'mesh',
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

        set({
          busyAction: null,
          elapsedMs,
          fuelUsed: data.fuelUsed ?? null,
          httpResponse: data.response ?? null,
          cdsCompile: compiled,
          consoleLogs: data.console ?? [],
          diagnostics: data.diagnostics ?? [],
          activeOutputTab: 'http',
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
      const res = await encodeWorkspaceToShareUrl(s.files, {
        runtime: s.runtime,
        active: s.activeFile,
        title: s.workspaceTitle,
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
      set({ toastMessage: `Exported ${slug}-sap-platform.zip (${bytes.byteLength.toLocaleString()} bytes).` });
    },
  };
});
