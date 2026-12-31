import { create } from 'zustand';
import type {
  CloudDiagnostic,
  DataPreviewResult,
  DebugSessionTrace,
  DebugStepSnapshot,
  DockPosition,
  DocumentSymbol,
  ExecutionResult,
  HttpInvokeResult,
  ODataServiceInfo,
  OutputTabId,
  ReferenceLocation,
  RuntimeContextInput,
  ServiceHistoryEntry,
  SourceFile,
} from '../types/playground';
import { STARTER_TEMPLATES, buildNewArtifactFile, type ArtifactKind } from '../data/starters';
import { wasmClient } from '../lib/wasm-client';
import { loadWorkspaceDraft, saveWorkspaceDraft, type SavedWorkspaceRecord } from '../lib/workspace-storage';
import {
  fetchCloudWorkspace,
  saveCloudWorkspace,
  type CloudConflictInfo,
  type CloudQuotaInfo,
} from '../lib/cloud-workspace';
import { decodeWorkspaceFromHash, encodeWorkspaceToShareUrl } from '../lib/share-url';
import { buildAbapGitZipBytes, importAbapGitZip } from '../lib/abapgit-zip';
import { classifyAffFile, evaluateDebugCondition } from '../lib/ide-helpers';

export interface CustomHeaderRow {
  key: string;
  value: string;
}

export type CloudAuthState = 'unknown' | 'anonymous' | 'authenticated';
export type CloudSyncStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error'
  | 'share-preview'
  | 'disabled';

export interface PlaygroundState {
  starterId: string;
  workspaceTitle: string;
  files: SourceFile[];
  openTabs: string[];
  activeFile: string;
  activeFileSymbols: DocumentSymbol[];
  modeBadge: string;
  perfBadge: string;

  // Layout & UI state
  explorerOpen: boolean;
  dockPosition: DockPosition;
  activeOutputTab: OutputTabId;
  toastMessage: string | null;

  // Dialogs
  starterDialogOpen: boolean;
  newArtifactDialogOpen: boolean;
  commandPaletteOpen: boolean;
  shortcutsDialogOpen: boolean;
  workspaceSearchOpen: boolean;

  // Engine outputs
  busyAction: string | null;
  diagnostics: CloudDiagnostic[];
  execution: ExecutionResult | null;
  availableEntities: string[];
  selectedPreviewEntity: string;
  previewResult: DataPreviewResult | null;
  previewError: string | null;
  disassembly: string;

  // Navigation: Go-to-Definition (F12/F3) & Where-Used (Shift+F12)
  references: ReferenceLocation[];
  referencesSymbol: string | null;
  pendingCursorTarget: { file: string; line: number; column: number; nonce: number } | null;

  // Debugger (`/h`)
  breakpoints: Record<string, number[]>;
  breakpointConditions: Record<string, string>;
  watchExpressions: string[];
  debugTrace: DebugSessionTrace | null;
  debugStepIdx: number;

  // Shared Runtime Context (`sy-uname`, `sy-datum`, Timezone) & Custom HTTP Headers
  runtimeUser: string;
  runtimeDate: string;
  runtimeTimezone: string;
  serviceHeaders: CustomHeaderRow[];

  // Services (OData V4 Service Binding & ICM HTTP Services) + Persistent Sandbox DB
  dirtyTables: string[];
  publishedProgramId: number | null;
  publishedFilesSignature: string;
  publishedServices: ODataServiceInfo[];
  publishedHttpHandlers: string[];
  serviceRequestKind: 'odata' | 'http';
  selectedODataService: string;
  selectedHttpHandler: string;
  serviceMethod: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  servicePath: string;
  serviceRoles: string;
  serviceBody: string;
  lastServiceResult: HttpInvokeResult | null;
  lastServiceElapsedMs: number | null;
  serviceHistory: ServiceHistoryEntry[];
  fioriPreviewTarget: { serviceName: string; entityAlias: string } | null;

  // Authenticated CAP Cloud Workspace Sync
  cloudAuth: CloudAuthState;
  cloudSyncStatus: CloudSyncStatus;
  cloudRevision: number | null;
  cloudQuota: CloudQuotaInfo | null;
  cloudConflict: CloudConflictInfo | null;
  cloudError: string | null;
  pendingLocalImport: SavedWorkspaceRecord | null;
  cloudDebounceMs: number;

  // Actions
  bootstrap: () => Promise<void>;
  reloadFromCloud: () => Promise<void>;
  overwriteCloudWithLocal: () => Promise<void>;
  importLocalDraftToCloud: () => Promise<void>;
  dismissLocalImport: () => void;
  saveShareToCloudSandbox: () => Promise<void>;
  dismissCloudError: () => void;
  loadStarter: (id: string) => Promise<void>;
  resetCurrentStarter: () => Promise<void>;
  selectFile: (name: string) => void;
  closeTab: (name: string) => void;
  updateFileContent: (name: string, content: string) => void;
  setActiveFileSymbols: (symbols: DocumentSymbol[]) => void;
  createArtifact: (kind: ArtifactKind, rawName: string) => void;
  deleteFile: (name: string) => void;
  importFiles: (incoming: SourceFile[]) => void;
  importZipArchive: (bytes: Uint8Array, fileName?: string) => Promise<void>;

  runCheck: () => Promise<CloudDiagnostic[]>;
  runConsole: () => Promise<void>;
  runUnitTests: (filter?: { testClass?: string; testMethod?: string }) => Promise<void>;
  runDataPreview: (entity?: string | null) => Promise<void>;
  runDisassembly: () => Promise<void>;
  formatActiveFile: () => Promise<void>;
  expandScratchpad: () => Promise<void>;

  // Debugger controls
  toggleBreakpoint: (fileName: string, line: number) => void;
  setBreakpointCondition: (fileName: string, line: number, condition: string) => void;
  addWatchExpression: (expr: string) => void;
  removeWatchExpression: (expr: string) => void;
  startDebug: () => Promise<void>;
  debugStepBack: () => void;
  debugStepInto: () => void;
  debugStepOver: () => void;
  debugStepOut: () => void;
  debugContinue: () => void;
  debugStop: () => void;

  // Runtime Context & Service Binding, OData/HTTP Tester & Persistent Sandbox DB
  setRuntimeContext: (patch: { user?: string; date?: string; timezone?: string }) => void;
  setServiceHeaders: (headers: CustomHeaderRow[]) => void;
  publishServices: () => Promise<boolean>;
  unpublishServices: () => Promise<void>;
  sendServiceRequest: (override?: {
    kind?: 'odata' | 'http';
    target?: string;
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path?: string;
    body?: string;
    roles?: string;
    headers?: Record<string, string>;
    user?: string;
    date?: string;
    timezone?: string;
  }) => Promise<void>;
  resetSandboxDb: () => Promise<void>;
  openFioriPreview: (serviceName?: string, entityAlias?: string) => Promise<void>;
  setServiceRequestDraft: (patch: {
    kind?: 'odata' | 'http';
    selectedODataService?: string;
    selectedHttpHandler?: string;
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path?: string;
    roles?: string;
    body?: string;
    headers?: CustomHeaderRow[];
    user?: string;
    date?: string;
    timezone?: string;
  }) => void;

  // Sharing & Export
  copyShareUrl: () => Promise<void>;
  exportAbapGitZip: () => void;

  // UI Setters & Navigation
  setReferences: (refs: ReferenceLocation[], symbol?: string | null) => void;
  jumpToLocation: (file: string, line: number, column: number) => void;
  clearPendingCursorTarget: () => void;
  setExplorerOpen: (v: boolean) => void;
  setDockPosition: (pos: DockPosition) => void;
  setActiveOutputTab: (tab: OutputTabId) => void;
  setToastMessage: (msg: string | null) => void;
  setStarterDialogOpen: (v: boolean) => void;
  setNewArtifactDialogOpen: (v: boolean) => void;
  setCommandPaletteOpen: (v: boolean) => void;
  setShortcutsDialogOpen: (v: boolean) => void;
  setWorkspaceSearchOpen: (v: boolean) => void;
}

const initialStarter = STARTER_TEMPLATES[0];

export function computeModeLabel(
  fileName: string,
  engineMode?: 'scratchpad' | 'adtClass'
): string {
  return classifyAffFile(fileName, engineMode).modeLabel;
}

export function computeFilesSignature(files: SourceFile[]): string {
  return files.map((f) => `${f.name}:${f.content.length}:${f.content}`).join('\u0000');
}

export function splitPathAndQuery(raw: string): { path: string; query: Record<string, string> } {
  const trimmed = raw.trim() || '/';
  const qIdx = trimmed.indexOf('?');
  if (qIdx < 0) return { path: trimmed, query: {} };
  const path = trimmed.slice(0, qIdx) || '/';
  const query: Record<string, string> = {};
  const sp = new URLSearchParams(trimmed.slice(qIdx + 1));
  sp.forEach((value, key) => {
    query[key] = value;
  });
  return { path, query };
}

function parseRolesInput(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildRuntimeContextFromState(
  s: Pick<PlaygroundState, 'runtimeUser' | 'runtimeDate' | 'runtimeTimezone' | 'serviceRoles'>,
  override?: { user?: string; date?: string; timezone?: string; roles?: string }
): RuntimeContextInput {
  const user = override?.user ?? s.runtimeUser;
  const date = override?.date ?? s.runtimeDate;
  const tz = override?.timezone ?? s.runtimeTimezone;
  const roles = parseRolesInput(override?.roles ?? s.serviceRoles);
  return {
    ...(user.trim() ? { uname: user.trim().toUpperCase() } : {}),
    ...(date.trim() ? { datum: date.replace(/-/g, '').trim() } : {}),
    ...(tz.trim() ? { timezone: tz.trim() } : {}),
    roles,
  };
}

function bpConditionKey(fileName: string, line: number): string {
  return `${fileName}:${line}`;
}

function stepMatchesBreakpoint(
  step: DebugStepSnapshot,
  breakpoints: Record<string, number[]>,
  breakpointConditions: Record<string, string>
): boolean {
  if (step.isExplicitBreakpoint) return true;
  const lines = breakpoints[step.loc.file] || [];
  if (!lines.includes(step.loc.line)) return false;
  const cond = breakpointConditions[bpConditionKey(step.loc.file, step.loc.line)];
  if (!cond || !cond.trim()) return true;
  return evaluateDebugCondition(step.variables, step.sy, cond);
}

let nextServiceHistoryId = 1;
let nextCursorJumpNonce = 1;

type StoreSetter = (
  partial: Partial<PlaygroundState> | ((s: PlaygroundState) => Partial<PlaygroundState>)
) => void;

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let cloudSaveTimer: ReturnType<typeof setTimeout> | null = null;
let lastSyncedSignature = '';
let cloudSaveInFlight = false;

export function clearPendingWorkspaceTimers(): void {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  if (cloudSaveTimer) {
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = null;
  }
  lastSyncedSignature = '';
  cloudSaveInFlight = false;
}

function matchesStarterTemplate(starterId: string, files: SourceFile[]): boolean {
  const sig = computeFilesSignature(files);
  const byId = STARTER_TEMPLATES.find((t) => t.id === starterId);
  if (byId && computeFilesSignature(byId.files) === sig) {
    return true;
  }
  return STARTER_TEMPLATES.some((t) => computeFilesSignature(t.files) === sig);
}

function canAutoSyncCloud(s: PlaygroundState): boolean {
  return (
    s.cloudAuth === 'authenticated' &&
    s.cloudSyncStatus !== 'conflict' &&
    s.cloudSyncStatus !== 'share-preview' &&
    s.cloudSyncStatus !== 'disabled'
  );
}

async function performCloudSave(
  get: () => PlaygroundState,
  set: StoreSetter,
  expectedRevision: number
): Promise<boolean> {
  if (cloudSaveInFlight) return false;
  cloudSaveInFlight = true;
  let succeeded = false;
  try {
    const cur = get();
    const filesSnapshot = cur.files.map((f) => ({ ...f }));
    const sig = computeFilesSignature(filesSnapshot);
    set({ cloudSyncStatus: 'syncing' });

    const res = await saveCloudWorkspace({
      files: filesSnapshot,
      expectedRevision,
      starterId: cur.starterId,
      activeFile: cur.activeFile,
    });

    if (!res.authenticated) {
      set({
        cloudAuth: 'anonymous',
        cloudSyncStatus: 'idle',
        cloudRevision: null,
        cloudQuota: null,
        cloudConflict: null,
        cloudError: null,
      });
      return false;
    }

    if (res.conflict) {
      if (cloudSaveTimer) {
        clearTimeout(cloudSaveTimer);
        cloudSaveTimer = null;
      }
      set({
        cloudSyncStatus: 'conflict',
        cloudConflict: {
          currentRevision: res.currentRevision ?? res.revision,
          lastClient: res.lastClient || 'another session',
        },
        cloudError: null,
      });
      return false;
    }

    if (
      !res.ok ||
      res.ephemeralFallback ||
      res.errorCode === 'quota_exceeded' ||
      res.errorCode === 'daily_flush_limit'
    ) {
      const fallbackMessage =
        res.message ||
        (res.errorCode === 'quota_exceeded'
          ? 'Cloud sandbox quota exceeded — changes are still saved locally in your browser.'
          : res.errorCode === 'daily_flush_limit'
          ? 'Daily cloud sync limit reached — changes are still saved locally in your browser.'
          : res.ephemeralFallback
          ? 'Cloud storage temporarily unavailable — changes are still saved locally in your browser.'
          : 'Could not sync to cloud sandbox — changes are still saved locally in your browser.');
      set((prev) => ({
        cloudSyncStatus: 'error',
        cloudError: fallbackMessage,
        cloudQuota: prev.cloudQuota
          ? {
              ...prev.cloudQuota,
              fileCount: res.fileCount,
              rawBytes: res.rawBytes,
              ...(res.expiresAt ? { expiresAt: res.expiresAt } : {}),
            }
          : prev.cloudQuota,
      }));
      return false;
    }

    lastSyncedSignature = sig;
    set((prev) => ({
      cloudSyncStatus: 'synced',
      cloudRevision: res.revision,
      cloudConflict: null,
      cloudError: null,
      cloudQuota: {
        fileCount: res.fileCount,
        maxFiles: prev.cloudQuota?.maxFiles ?? 20,
        rawBytes: res.rawBytes,
        maxRawBytes: prev.cloudQuota?.maxRawBytes ?? 262144,
        ...(res.expiresAt
          ? { expiresAt: res.expiresAt }
          : prev.cloudQuota?.expiresAt
          ? { expiresAt: prev.cloudQuota.expiresAt }
          : {}),
      },
    }));
    succeeded = true;
    return true;
  } finally {
    cloudSaveInFlight = false;
    if (succeeded) {
      const after = get();
      if (canAutoSyncCloud(after) && computeFilesSignature(after.files) !== lastSyncedSignature) {
        scheduleCloudSave(get, set);
      }
    }
  }
}

function scheduleCloudSave(get: () => PlaygroundState, set: StoreSetter): void {
  const s = get();
  if (!canAutoSyncCloud(s)) return;
  if (cloudSaveTimer) {
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = null;
  }
  if (computeFilesSignature(s.files) === lastSyncedSignature) {
    return;
  }
  const delay = s.cloudDebounceMs > 0 ? s.cloudDebounceMs : 4000;
  cloudSaveTimer = setTimeout(() => {
    cloudSaveTimer = null;
    const cur = get();
    if (!canAutoSyncCloud(cur)) return;
    if (computeFilesSignature(cur.files) === lastSyncedSignature) return;
    void performCloudSave(get, set, cur.cloudRevision ?? 0);
  }, delay);
}

function scheduleDraftSave(get: () => PlaygroundState, set: StoreSetter): void {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    const s = get();
    void saveWorkspaceDraft({
      id: 'current',
      starterId: s.starterId,
      title: s.workspaceTitle,
      activeFile: s.activeFile,
      files: s.files,
      updatedAt: Date.now(),
    });
  }, 450);

  scheduleCloudSave(get, set);
}

export const usePlaygroundStore = create<PlaygroundState>((set, get) => ({
  starterId: initialStarter.id,
  workspaceTitle: initialStarter.title,
  files: initialStarter.files.map((f) => ({ ...f })),
  openTabs: initialStarter.files.map((f) => f.name),
  activeFile: initialStarter.defaultActiveFile || initialStarter.files[0].name,
  activeFileSymbols: [],
  modeBadge: 'Strict ADT Class',
  perfBadge: 'WASM Ready',

  explorerOpen: true,
  dockPosition: 'right',
  activeOutputTab: 'console',
  toastMessage: null,

  starterDialogOpen: false,
  newArtifactDialogOpen: false,
  commandPaletteOpen: false,
  shortcutsDialogOpen: false,
  workspaceSearchOpen: false,

  busyAction: null,
  diagnostics: [],
  execution: null,
  availableEntities: [],
  selectedPreviewEntity: '/DMO/TRAVEL',
  previewResult: null,
  previewError: null,
  disassembly: '',

  references: [],
  referencesSymbol: null,
  pendingCursorTarget: null,

  breakpoints: {},
  breakpointConditions: {},
  watchExpressions: [],
  debugTrace: null,
  debugStepIdx: 0,

  runtimeUser: 'DEVELOPER',
  runtimeDate: '',
  runtimeTimezone: 'UTC',
  serviceHeaders: [],

  dirtyTables: [],
  publishedProgramId: null,
  publishedFilesSignature: '',
  publishedServices: [],
  publishedHttpHandlers: [],
  serviceRequestKind: 'odata',
  selectedODataService: '',
  selectedHttpHandler: '',
  serviceMethod: 'GET',
  servicePath: '/',
  serviceRoles: '*',
  serviceBody: '{}',
  lastServiceResult: null,
  lastServiceElapsedMs: null,
  serviceHistory: [],
  fioriPreviewTarget: null,

  cloudAuth: 'unknown',
  cloudSyncStatus: 'idle',
  cloudRevision: null,
  cloudQuota: null,
  cloudConflict: null,
  cloudError: null,
  pendingLocalImport: null,
  cloudDebounceMs: 4000,

  bootstrap: async () => {
    clearPendingWorkspaceTimers();

    // 1. Check URL `#ws=...` permalink first!
    if (typeof window !== 'undefined' && window.location.hash.includes('ws=')) {
      const shared = await decodeWorkspaceFromHash(window.location.hash);
      if (shared && shared.files.length > 0) {
        const active = shared.active || shared.files[0].name;
        set({
          starterId: 'shared',
          workspaceTitle: shared.title || 'Shared Workspace',
          files: shared.files,
          openTabs: shared.files.map((f) => f.name),
          activeFile: active,
          modeBadge: computeModeLabel(active),
          toastMessage: 'Loaded shared workspace from URL permalink.',
        });

        const cloud = await fetchCloudWorkspace();
        if (cloud.authenticated) {
          if (cloud.enabled) {
            set({
              cloudAuth: 'authenticated',
              cloudSyncStatus: 'share-preview',
              cloudRevision: cloud.exists ? cloud.revision : 0,
              cloudQuota: cloud.quota,
              cloudDebounceMs: cloud.debounceMs,
              cloudConflict: null,
              cloudError: null,
              pendingLocalImport: null,
            });
          } else {
            set({
              cloudAuth: 'authenticated',
              cloudSyncStatus: 'disabled',
              cloudRevision: null,
              cloudQuota: null,
              cloudConflict: null,
              cloudError: null,
              pendingLocalImport: null,
            });
          }
        } else {
          set({
            cloudAuth: 'anonymous',
            cloudSyncStatus: 'idle',
            cloudRevision: null,
            cloudQuota: null,
            cloudConflict: null,
            cloudError: null,
            pendingLocalImport: null,
          });
        }

        await get().runConsole();
        return;
      }
    }

    // 2. Probe authenticated CAP Cloud Sandbox
    const cloud = await fetchCloudWorkspace();
    if (cloud.authenticated) {
      if (!cloud.enabled) {
        set({
          cloudAuth: 'authenticated',
          cloudSyncStatus: 'disabled',
          cloudRevision: null,
          cloudQuota: null,
          cloudConflict: null,
          cloudError: null,
          pendingLocalImport: null,
        });
      } else if (cloud.exists && cloud.files.length > 0) {
        const starterTpl = cloud.starterId
          ? STARTER_TEMPLATES.find((t) => t.id === cloud.starterId)
          : undefined;
        const active =
          cloud.activeFile && cloud.files.some((f) => f.name === cloud.activeFile)
            ? cloud.activeFile
            : cloud.files[0].name;
        const title = starterTpl?.title || 'Cloud Sandbox';
        lastSyncedSignature = computeFilesSignature(cloud.files);
        set({
          starterId: cloud.starterId || 'cloud',
          workspaceTitle: title,
          files: cloud.files,
          openTabs: cloud.files.map((f) => f.name),
          activeFile: active,
          modeBadge: computeModeLabel(active),
          cloudAuth: 'authenticated',
          cloudSyncStatus: 'synced',
          cloudRevision: cloud.revision,
          cloudQuota: cloud.quota,
          cloudDebounceMs: cloud.debounceMs,
          cloudConflict: null,
          cloudError: null,
          pendingLocalImport: null,
        });
        void saveWorkspaceDraft({
          id: 'current',
          starterId: cloud.starterId || 'cloud',
          title,
          activeFile: active,
          files: cloud.files,
          updatedAt: Date.now(),
        });
        await get().runConsole();
        return;
      } else {
        const localDraft = await loadWorkspaceDraft('current');
        const hasCustomLocalDraft =
          Boolean(localDraft) &&
          localDraft!.files.length > 0 &&
          !matchesStarterTemplate(localDraft!.starterId, localDraft!.files);
        lastSyncedSignature = computeFilesSignature(get().files);
        set({
          cloudAuth: 'authenticated',
          cloudSyncStatus: 'idle',
          cloudRevision: 0,
          cloudQuota: cloud.quota,
          cloudDebounceMs: cloud.debounceMs,
          cloudConflict: null,
          cloudError: null,
          pendingLocalImport: hasCustomLocalDraft ? localDraft : null,
        });
        await get().runConsole();
        return;
      }
    } else {
      set({
        cloudAuth: 'anonymous',
        cloudSyncStatus: 'idle',
        cloudRevision: null,
        cloudQuota: null,
        cloudConflict: null,
        cloudError: null,
        pendingLocalImport: null,
      });
    }

    // 3. Anonymous or disabled: restore auto-saved IndexedDB workspace if present
    const saved = await loadWorkspaceDraft('current');
    if (saved && saved.files.length > 0) {
      const active = saved.activeFile || saved.files[0].name;
      set({
        starterId: saved.starterId,
        workspaceTitle: saved.title,
        files: saved.files,
        openTabs: saved.files.map((f) => f.name),
        activeFile: active,
        modeBadge: computeModeLabel(active),
      });
    }

    await get().runConsole();
  },

  reloadFromCloud: async () => {
    if (cloudSaveTimer) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    const cloud = await fetchCloudWorkspace();
    if (!cloud.authenticated) {
      set({
        cloudAuth: 'anonymous',
        cloudSyncStatus: 'idle',
        cloudRevision: null,
        cloudQuota: null,
        cloudConflict: null,
        cloudError: null,
      });
      return;
    }
    if (!cloud.enabled) {
      set({
        cloudSyncStatus: 'disabled',
        cloudConflict: null,
        cloudError: null,
      });
      return;
    }
    if (cloud.exists && cloud.files.length > 0) {
      const starterTpl = cloud.starterId
        ? STARTER_TEMPLATES.find((t) => t.id === cloud.starterId)
        : undefined;
      const active =
        cloud.activeFile && cloud.files.some((f) => f.name === cloud.activeFile)
          ? cloud.activeFile
          : cloud.files[0].name;
      const title = starterTpl?.title || 'Cloud Sandbox';
      if (typeof window !== 'undefined' && window.location.hash.includes('ws=')) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      lastSyncedSignature = computeFilesSignature(cloud.files);
      set({
        starterId: cloud.starterId || 'cloud',
        workspaceTitle: title,
        files: cloud.files,
        openTabs: cloud.files.map((f) => f.name),
        activeFile: active,
        modeBadge: computeModeLabel(active),
        cloudAuth: 'authenticated',
        cloudSyncStatus: 'synced',
        cloudRevision: cloud.revision,
        cloudQuota: cloud.quota,
        cloudDebounceMs: cloud.debounceMs,
        cloudConflict: null,
        cloudError: null,
        pendingLocalImport: null,
        toastMessage: 'Reloaded latest workspace from Cloud Sandbox.',
      });
      void saveWorkspaceDraft({
        id: 'current',
        starterId: cloud.starterId || 'cloud',
        title,
        activeFile: active,
        files: cloud.files,
        updatedAt: Date.now(),
      });
      await get().runConsole();
    } else {
      set({
        cloudSyncStatus: 'idle',
        cloudRevision: 0,
        cloudQuota: cloud.quota,
        cloudConflict: null,
        cloudError: null,
      });
    }
  },

  overwriteCloudWithLocal: async () => {
    if (cloudSaveTimer) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    const s = get();
    if (s.cloudAuth !== 'authenticated' || s.cloudSyncStatus === 'disabled') return;
    const expectedRevision = s.cloudConflict?.currentRevision ?? s.cloudRevision ?? 0;
    const ok = await performCloudSave(get, set, expectedRevision);
    if (ok) {
      set({ toastMessage: 'Overwrote Cloud Sandbox with local edits.' });
    }
  },

  importLocalDraftToCloud: async () => {
    const draft = get().pendingLocalImport;
    if (!draft || draft.files.length === 0) return;
    if (cloudSaveTimer) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    const active =
      draft.activeFile && draft.files.some((f) => f.name === draft.activeFile)
        ? draft.activeFile
        : draft.files[0].name;
    set({
      starterId: draft.starterId,
      workspaceTitle: draft.title,
      files: draft.files,
      openTabs: draft.files.map((f) => f.name),
      activeFile: active,
      modeBadge: computeModeLabel(active),
      pendingLocalImport: null,
    });
    const ok = await performCloudSave(get, set, get().cloudRevision ?? 0);
    if (ok) {
      set({ toastMessage: 'Imported local draft to Cloud Sandbox.' });
    }
    await get().runConsole();
  },

  dismissLocalImport: () => set({ pendingLocalImport: null }),

  saveShareToCloudSandbox: async () => {
    if (cloudSaveTimer) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    const s = get();
    if (s.cloudAuth !== 'authenticated' || s.cloudSyncStatus === 'disabled') return;
    if (typeof window !== 'undefined' && window.location.hash.includes('ws=')) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    const ok = await performCloudSave(get, set, s.cloudRevision ?? 0);
    if (ok) {
      set({ toastMessage: 'Saved shared snippet to your Cloud Sandbox.' });
    }
  },

  dismissCloudError: () =>
    set((s) => ({
      cloudError: null,
      cloudSyncStatus:
        s.cloudSyncStatus === 'error'
          ? computeFilesSignature(s.files) === lastSyncedSignature
            ? 'synced'
            : 'idle'
          : s.cloudSyncStatus,
    })),

  loadStarter: async (id: string) => {
    const tpl = STARTER_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    const prevPid = get().publishedProgramId;
    if (prevPid !== null) {
      void wasmClient.disposeProgram(prevPid);
    }
    await wasmClient.resetDb();
    const files = tpl.files.map((f) => ({ ...f }));
    const active = tpl.defaultActiveFile || files[files.length - 1].name;
    if (typeof window !== 'undefined' && window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    set({
      starterId: tpl.id,
      workspaceTitle: tpl.title,
      files,
      openTabs: files.map((f) => f.name),
      activeFile: active,
      modeBadge: computeModeLabel(active),
      debugTrace: null,
      references: [],
      referencesSymbol: null,
      pendingCursorTarget: null,
      starterDialogOpen: false,
      dirtyTables: [],
      publishedProgramId: null,
      publishedFilesSignature: '',
      publishedServices: [],
      publishedHttpHandlers: [],
      lastServiceResult: null,
      lastServiceElapsedMs: null,
      serviceHistory: [],
      fioriPreviewTarget: null,
    });
    scheduleDraftSave(get, set);
    if (tpl.openFioriOnLoad) {
      const hasClassrun = files.some(
        (f) => f.name.endsWith('.clas.abap') && f.content.toLowerCase().includes('if_oo_adt_classrun')
      );
      if (hasClassrun) {
        await get().runConsole();
      }
      await get().openFioriPreview();
    } else if (tpl.publishOnLoad) {
      const hasClassrun = files.some(
        (f) => f.name.endsWith('.clas.abap') && f.content.toLowerCase().includes('if_oo_adt_classrun')
      );
      if (hasClassrun) {
        await get().runConsole();
      }
      const ok = await get().publishServices();
      if (ok) {
        await get().sendServiceRequest();
      }
    } else if (tpl.runUnitOnLoad) {
      await get().runUnitTests();
    } else {
      await get().runConsole();
    }
  },

  resetCurrentStarter: async () => {
    const curId = get().starterId;
    const tpl = STARTER_TEMPLATES.find((t) => t.id === curId) || STARTER_TEMPLATES[0];
    await get().loadStarter(tpl.id);
    set({ toastMessage: `Reset workspace to "${tpl.title}".` });
  },

  selectFile: (name: string) => {
    const s = get();
    if (!s.files.some((f) => f.name === name)) return;
    const openTabs = s.openTabs.includes(name) ? s.openTabs : [...s.openTabs, name];
    set({
      activeFile: name,
      openTabs,
      modeBadge: computeModeLabel(name, s.execution?.mode),
    });
    scheduleDraftSave(get, set);
  },

  closeTab: (name: string) => {
    const s = get();
    if (s.openTabs.length <= 1) return;
    const nextTabs = s.openTabs.filter((t) => t !== name);
    const nextActive =
      s.activeFile === name ? nextTabs[nextTabs.length - 1] : s.activeFile;
    set({
      openTabs: nextTabs,
      activeFile: nextActive,
      modeBadge: computeModeLabel(nextActive, s.execution?.mode),
    });
  },

  updateFileContent: (name: string, content: string) => {
    set((s) => ({
      files: s.files.map((f) => (f.name === name ? { ...f, content } : f)),
    }));
    scheduleDraftSave(get, set);
  },

  setActiveFileSymbols: (activeFileSymbols) => set({ activeFileSymbols }),

  createArtifact: (kind: ArtifactKind, rawName: string) => {
    const newFile = buildNewArtifactFile(kind, rawName);
    const s = get();
    const uniqueName = s.files.some((f) => f.name === newFile.name)
      ? `2_${newFile.name}`
      : newFile.name;
    const file = { ...newFile, name: uniqueName };
    set({
      files: [...s.files, file],
      openTabs: [...s.openTabs, file.name],
      activeFile: file.name,
      modeBadge: computeModeLabel(file.name),
      newArtifactDialogOpen: false,
      toastMessage: `Created ${file.name}`,
    });
    scheduleDraftSave(get, set);
  },

  deleteFile: (name: string) => {
    const s = get();
    if (s.files.length <= 1) {
      set({ toastMessage: 'Workspace must keep at least one source file.' });
      return;
    }
    const nextFiles = s.files.filter((f) => f.name !== name);
    const nextTabs = s.openTabs.filter((t) => t !== name);
    const tabs = nextTabs.length > 0 ? nextTabs : [nextFiles[0].name];
    const nextActive = tabs.includes(s.activeFile) ? s.activeFile : tabs[0];
    set({
      files: nextFiles,
      openTabs: tabs,
      activeFile: nextActive,
      modeBadge: computeModeLabel(nextActive, s.execution?.mode),
    });
    scheduleDraftSave(get, set);
  },

  importFiles: (incoming: SourceFile[]) => {
    if (incoming.length === 0) return;
    const s = get();
    const byName = new Map(s.files.map((f) => [f.name, f]));
    for (const f of incoming) {
      byName.set(f.name, f);
    }
    const merged = [...byName.values()];
    const active = incoming[0].name;
    const openTabs = [...new Set([...s.openTabs, ...incoming.map((f) => f.name)])];
    set({
      files: merged,
      openTabs,
      activeFile: active,
      modeBadge: computeModeLabel(active),
      toastMessage: `Imported ${incoming.length} file(s) into workspace.`,
    });
    scheduleDraftSave(get, set);
  },

  importZipArchive: async (bytes: Uint8Array, fileName = 'archive.zip') => {
    try {
      const extracted = await importAbapGitZip(bytes);
      if (extracted.length === 0) {
        set({
          toastMessage: `No supported ABAP/CDS/AFF source files found inside ${fileName}.`,
        });
        return;
      }
      get().importFiles(extracted);
      set({
        toastMessage: `Imported ${extracted.length} AFF file(s) from ${fileName}.`,
      });
    } catch (err) {
      set({
        toastMessage: `Failed to import ${fileName}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  },

  runCheck: async () => {
    const { files, activeFile } = get();
    const { elapsedMs, data } = await wasmClient.check(files);
    set({
      diagnostics: data.diagnostics || [],
      modeBadge: computeModeLabel(activeFile, data.mode),
      perfBadge: `Check ${elapsedMs} ms`,
    });
    return data.diagnostics || [];
  },

  runConsole: async () => {
    const s = get();
    const hasAbap = s.files.some((f) => f.name.endsWith('.abap'));
    if (!hasAbap) {
      await get().runDataPreview(null);
      return;
    }
    set({ busyAction: 'run', debugTrace: null });
    try {
      const ctx = buildRuntimeContextFromState(s);
      const { elapsedMs, data } = await wasmClient.run(s.files, false, 150_000, s.activeFile, {
        context: ctx,
      });
      const diags = data.diagnostics || [];
      set({
        diagnostics: diags,
        execution: data.execution || null,
        dirtyTables: data.dirtyTables ?? s.dirtyTables,
        activeOutputTab:
          diags.some((d) => d.severity === 'error') && !data.execution ? 'problems' : 'console',
        modeBadge: computeModeLabel(s.activeFile, data.execution?.mode),
        perfBadge: `${elapsedMs} ms` + (data.execution ? ` · ${data.execution.fuelUsed} ops` : ''),
      });
    } finally {
      set({ busyAction: null });
    }
  },

  runUnitTests: async (filter) => {
    const s = get();
    set({ busyAction: 'unit', debugTrace: null });
    try {
      const ctx = buildRuntimeContextFromState(s);
      const { elapsedMs, data } = await wasmClient.run(s.files, true, 150_000, s.activeFile, {
        testClass: filter?.testClass,
        testMethod: filter?.testMethod,
        context: ctx,
      });
      let exec = data.execution || null;
      if (exec && (filter?.testClass || filter?.testMethod)) {
        const filtered = exec.unitTests.filter((u) => {
          if (filter.testClass && u.className.toUpperCase() !== filter.testClass.toUpperCase()) {
            return false;
          }
          if (
            filter.testMethod &&
            u.methodName.toUpperCase() !== filter.testMethod.toUpperCase()
          ) {
            return false;
          }
          return true;
        });
        if (filtered.length > 0) {
          exec = { ...exec, unitTests: filtered };
        }
      }
      const labelSuffix = filter?.testMethod
        ? ` (${filter.testMethod})`
        : filter?.testClass
        ? ` (${filter.testClass})`
        : '';
      set({
        diagnostics: data.diagnostics || [],
        execution: exec,
        activeOutputTab: 'unit',
        perfBadge: `ABAP Unit${labelSuffix} ${elapsedMs} ms`,
      });
    } finally {
      set({ busyAction: null });
    }
  },

  runDataPreview: async (entity = null) => {
    const s = get();
    set({ busyAction: 'preview' });
    try {
      const ctx = buildRuntimeContextFromState(s);
      const { elapsedMs, data } = await wasmClient.preview(s.files, entity, 100, ctx);
      const chosen =
        data.preview?.entityName || entity || data.availableEntities?.[0] || '/DMO/TRAVEL';
      set({
        diagnostics: data.diagnostics || [],
        availableEntities: data.availableEntities || [],
        selectedPreviewEntity: chosen,
        previewResult: data.preview || null,
        previewError: data.error || null,
        activeOutputTab: 'preview',
        perfBadge:
          `F8 Preview ${elapsedMs} ms` + (data.preview ? ` · ${data.preview.rowCount} rows` : ''),
      });
    } finally {
      set({ busyAction: null });
    }
  },

  runDisassembly: async () => {
    const s = get();
    const { elapsedMs, data } = await wasmClient.disasm(s.files);
    set({
      diagnostics: data.diagnostics || [],
      disassembly: data.disassembly || '(No ABAP bytecode in current workspace)',
      activeOutputTab: 'disasm',
      perfBadge: `Disasm ${elapsedMs} ms`,
    });
  },

  formatActiveFile: async () => {
    const s = get();
    const cur = s.files.find((f) => f.name === s.activeFile);
    if (!cur) return;
    if (cur.name.toLowerCase().endsWith('.json')) {
      try {
        const pretty = `${JSON.stringify(JSON.parse(cur.content), null, 2)}\n`;
        if (pretty !== cur.content) {
          get().updateFileContent(cur.name, pretty);
          set({ toastMessage: `Formatted JSON in ${cur.name}` });
        } else {
          set({ toastMessage: `${cur.name} is already formatted.` });
        }
      } catch {
        set({ toastMessage: `Cannot format ${cur.name}: invalid JSON.` });
      }
      return;
    }
    const { elapsedMs, data } = await wasmClient.format(cur.name, cur.content);
    if (data.formatted && data.formatted !== cur.content) {
      get().updateFileContent(cur.name, data.formatted);
      set({
        perfBadge: `Pretty Printer ${elapsedMs} ms`,
        toastMessage: `Pretty Printer formatted ${cur.name}`,
      });
    } else {
      set({ toastMessage: `${cur.name} is already formatted.` });
    }
  },

  expandScratchpad: async () => {
    const s = get();
    const cur = s.files.find((f) => f.name === s.activeFile);
    if (!cur || !cur.name.endsWith('.abap')) return;
    const { data } = await wasmClient.expand(cur.content, 'zcl_playground_demo');
    if (!data.source) return;
    const newName = cur.name.includes('.clas.') ? cur.name : 'zcl_playground_demo.clas.abap';
    set({
      files: s.files.map((f) =>
        f.name === cur.name ? { name: newName, content: data.source } : f
      ),
      openTabs: s.openTabs.map((t) => (t === cur.name ? newName : t)),
      activeFile: newName,
      modeBadge: 'Strict ADT Class',
      toastMessage: `Expanded Scratchpad into ${newName}`,
    });
    scheduleDraftSave(get, set);
  },

  toggleBreakpoint: (fileName: string, line: number) => {
    set((s) => {
      const existing = new Set(s.breakpoints[fileName] || []);
      const nextConds = { ...s.breakpointConditions };
      if (existing.has(line)) {
        existing.delete(line);
        delete nextConds[bpConditionKey(fileName, line)];
      } else {
        existing.add(line);
      }
      return {
        breakpoints: {
          ...s.breakpoints,
          [fileName]: [...existing].sort((a, b) => a - b),
        },
        breakpointConditions: nextConds,
      };
    });
  },

  setBreakpointCondition: (fileName: string, line: number, condition: string) => {
    set((s) => {
      const nextConds = { ...s.breakpointConditions };
      const key = bpConditionKey(fileName, line);
      if (condition.trim()) nextConds[key] = condition.trim();
      else delete nextConds[key];
      const existing = new Set(s.breakpoints[fileName] || []);
      existing.add(line);
      return {
        breakpoints: {
          ...s.breakpoints,
          [fileName]: [...existing].sort((a, b) => a - b),
        },
        breakpointConditions: nextConds,
      };
    });
  },

  addWatchExpression: (expr: string) => {
    const clean = expr.trim();
    if (!clean) return;
    set((s) => ({
      watchExpressions: s.watchExpressions.some((w) => w.toLowerCase() === clean.toLowerCase())
        ? s.watchExpressions
        : [...s.watchExpressions, clean],
    }));
  },

  removeWatchExpression: (expr: string) => {
    set((s) => ({
      watchExpressions: s.watchExpressions.filter((w) => w !== expr),
    }));
  },

  startDebug: async () => {
    const s = get();
    set({ busyAction: 'debug' });
    try {
      const ctx = buildRuntimeContextFromState(s);
      const { elapsedMs, data } = await wasmClient.debug(
        s.files,
        1_500,
        150_000,
        s.activeFile,
        ctx
      );
      const steps = data.trace?.steps || [];
      if (!data.trace || steps.length === 0) {
        set({
          diagnostics: data.diagnostics || [],
          debugTrace: null,
          activeOutputTab: data.diagnostics?.length ? 'problems' : 'debug',
        });
        return;
      }

      const firstHit = steps.findIndex((st) =>
        stepMatchesBreakpoint(st, s.breakpoints, s.breakpointConditions)
      );
      const idx = firstHit >= 0 ? firstHit : 0;
      const targetFile = steps[idx].loc.file;
      const openTabs = s.openTabs.includes(targetFile) ? s.openTabs : [...s.openTabs, targetFile];

      set({
        diagnostics: data.diagnostics || [],
        execution: data.trace.execution,
        debugTrace: data.trace,
        debugStepIdx: idx,
        activeFile: targetFile,
        openTabs,
        activeOutputTab: 'debug',
        perfBadge: `Debug Trace ${elapsedMs} ms · ${steps.length} steps`,
      });
    } finally {
      set({ busyAction: null });
    }
  },

  debugStepBack: () => {
    const s = get();
    if (!s.debugTrace) return;
    const idx = Math.max(0, s.debugStepIdx - 1);
    const f = s.debugTrace.steps[idx].loc.file;
    set({
      debugStepIdx: idx,
      activeFile: f,
      openTabs: s.openTabs.includes(f) ? s.openTabs : [...s.openTabs, f],
    });
  },

  debugStepInto: () => {
    const s = get();
    if (!s.debugTrace) return;
    const idx = Math.min(s.debugTrace.steps.length - 1, s.debugStepIdx + 1);
    const f = s.debugTrace.steps[idx].loc.file;
    set({
      debugStepIdx: idx,
      activeFile: f,
      openTabs: s.openTabs.includes(f) ? s.openTabs : [...s.openTabs, f],
    });
  },

  debugStepOver: () => {
    const s = get();
    if (!s.debugTrace) return;
    const steps = s.debugTrace.steps;
    const curDepth = steps[s.debugStepIdx].stackDepth;
    let target = steps.length - 1;
    for (let i = s.debugStepIdx + 1; i < steps.length; i++) {
      const hitBp = stepMatchesBreakpoint(steps[i], s.breakpoints, s.breakpointConditions);
      if (steps[i].stackDepth <= curDepth || hitBp) {
        target = i;
        break;
      }
    }
    const f = steps[target].loc.file;
    set({
      debugStepIdx: target,
      activeFile: f,
      openTabs: s.openTabs.includes(f) ? s.openTabs : [...s.openTabs, f],
    });
  },

  debugStepOut: () => {
    const s = get();
    if (!s.debugTrace) return;
    const steps = s.debugTrace.steps;
    const curDepth = steps[s.debugStepIdx].stackDepth;
    let target = steps.length - 1;
    for (let i = s.debugStepIdx + 1; i < steps.length; i++) {
      const hitBp = stepMatchesBreakpoint(steps[i], s.breakpoints, s.breakpointConditions);
      if (steps[i].stackDepth < curDepth || hitBp) {
        target = i;
        break;
      }
    }
    const f = steps[target].loc.file;
    set({
      debugStepIdx: target,
      activeFile: f,
      openTabs: s.openTabs.includes(f) ? s.openTabs : [...s.openTabs, f],
    });
  },

  debugContinue: () => {
    const s = get();
    if (!s.debugTrace) return;
    const steps = s.debugTrace.steps;
    let target = steps.length - 1;
    for (let i = s.debugStepIdx + 1; i < steps.length; i++) {
      if (stepMatchesBreakpoint(steps[i], s.breakpoints, s.breakpointConditions)) {
        target = i;
        break;
      }
    }
    const f = steps[target].loc.file;
    set({
      debugStepIdx: target,
      activeFile: f,
      openTabs: s.openTabs.includes(f) ? s.openTabs : [...s.openTabs, f],
    });
  },

  debugStop: () => set({ debugTrace: null, debugStepIdx: 0 }),

  setRuntimeContext: (patch) =>
    set((s) => ({
      runtimeUser: patch.user ?? s.runtimeUser,
      runtimeDate: patch.date ?? s.runtimeDate,
      runtimeTimezone: patch.timezone ?? s.runtimeTimezone,
    })),

  setServiceHeaders: (serviceHeaders) => set({ serviceHeaders }),

  publishServices: async () => {
    const s = get();
    set({ busyAction: 'publish' });
    try {
      const prevPid = s.publishedProgramId;
      const { elapsedMs, data } = await wasmClient.compileService(s.files);
      const diags = data.diagnostics || [];
      if (!data.ok || data.programId == null) {
        set({
          diagnostics: diags,
          activeOutputTab: diags.length > 0 ? 'problems' : 'services',
          perfBadge: `Publish failed (${elapsedMs} ms)`,
          toastMessage: 'Fix compilation errors before publishing services.',
        });
        return false;
      }
      if (prevPid !== null && prevPid !== data.programId) {
        void wasmClient.disposeProgram(prevPid);
      }

      const services = data.services || [];
      const httpHandlers = data.httpHandlers || [];
      const hasOdata = services.length > 0;
      const hasHttp = httpHandlers.length > 0;

      let kind: 'odata' | 'http' = s.serviceRequestKind;
      let selectedODataService = s.selectedODataService;
      let selectedHttpHandler = s.selectedHttpHandler;
      let servicePath = s.servicePath;
      let serviceMethod = s.serviceMethod;

      if (hasOdata && (!selectedODataService || !services.some((x) => x.name === selectedODataService))) {
        selectedODataService = services[0].name;
      }
      if (hasHttp && (!selectedHttpHandler || !httpHandlers.includes(selectedHttpHandler))) {
        selectedHttpHandler = httpHandlers[0];
      }

      if (hasOdata && (!hasHttp || kind === 'odata')) {
        kind = 'odata';
        const activeSrv = services.find((x) => x.name === selectedODataService) || services[0];
        const firstEnt = activeSrv.entities[0];
        serviceMethod = 'GET';
        servicePath = firstEnt
          ? `${activeSrv.basePath}/${firstEnt.alias}`
          : `${activeSrv.basePath}/`;
      } else if (hasHttp) {
        kind = 'http';
        serviceMethod = 'GET';
        servicePath = '/flights';
      }

      set({
        diagnostics: diags,
        publishedProgramId: data.programId,
        publishedFilesSignature: computeFilesSignature(s.files),
        publishedServices: services,
        publishedHttpHandlers: httpHandlers,
        serviceRequestKind: kind,
        selectedODataService,
        selectedHttpHandler,
        serviceMethod,
        servicePath,
        activeOutputTab: 'services',
        perfBadge: `Published (${elapsedMs} ms) · ${services.length} OData · ${httpHandlers.length} HTTP`,
        toastMessage:
          hasOdata || hasHttp
            ? `Published ${services.length} OData V4 service(s) & ${httpHandlers.length} HTTP handler(s).`
            : 'Workspace compiled, but no SRVD or IF_HTTP_SERVICE_EXTENSION was found.',
      });
      return true;
    } finally {
      set({ busyAction: null });
    }
  },

  unpublishServices: async () => {
    const pid = get().publishedProgramId;
    if (pid !== null) {
      await wasmClient.disposeProgram(pid);
    }
    set({
      publishedProgramId: null,
      publishedFilesSignature: '',
      publishedServices: [],
      publishedHttpHandlers: [],
      lastServiceResult: null,
      lastServiceElapsedMs: null,
      toastMessage: 'Unpublished workspace services.',
    });
  },

  sendServiceRequest: async (override) => {
    let s = get();
    const curSig = computeFilesSignature(s.files);
    if (s.publishedProgramId === null || s.publishedFilesSignature !== curSig) {
      const ok = await get().publishServices();
      if (!ok) return;
      s = get();
    }
    const pid = s.publishedProgramId;
    if (pid === null) return;

    const kind = override?.kind ?? s.serviceRequestKind;
    const method = override?.method ?? s.serviceMethod;
    const rawPath = override?.path ?? s.servicePath;
    const body = override?.body ?? s.serviceBody;
    const rolesStr = override?.roles ?? s.serviceRoles;
    const user = override?.user ?? s.runtimeUser;
    const date = override?.date ?? s.runtimeDate;
    const timezone = override?.timezone ?? s.runtimeTimezone;
    const target =
      override?.target ??
      (kind === 'odata' ? s.selectedODataService : s.selectedHttpHandler);

    const { path, query } = splitPathAndQuery(rawPath);
    const roles = parseRolesInput(rolesStr);
    const headers: Record<string, string> = {};
    if (method === 'POST' || method === 'PATCH') {
      headers['Content-Type'] = 'application/json';
    }
    if (roles.length > 0) {
      headers['X-Roles'] = roles.join(',');
    }
    for (const h of s.serviceHeaders) {
      if (h.key.trim()) {
        headers[h.key.trim()] = h.value;
      }
    }
    if (override?.headers) {
      Object.assign(headers, override.headers);
    }

    const ctx = buildRuntimeContextFromState(s, { user, date, timezone, roles: rolesStr });

    set({
      busyAction: 'service-call',
      serviceRequestKind: kind,
      ...(kind === 'odata' && target ? { selectedODataService: target } : {}),
      ...(kind === 'http' && target ? { selectedHttpHandler: target } : {}),
      serviceMethod: method,
      servicePath: rawPath,
      serviceBody: body,
      serviceRoles: rolesStr,
      runtimeUser: user,
      runtimeDate: date,
      runtimeTimezone: timezone,
      activeOutputTab: 'services',
    });

    try {
      const req = {
        method,
        path,
        query,
        headers,
        body: method === 'GET' || method === 'DELETE' ? '' : body,
      };
      const { elapsedMs, data } =
        kind === 'odata'
          ? await wasmClient.handleOdata({
              programId: pid,
              serviceName: target || undefined,
              request: req,
              roles,
              context: ctx,
            })
          : await wasmClient.handleHttp({
              programId: pid,
              className: target || undefined,
              request: req,
              roles,
              context: ctx,
            });

      const res = data.result ?? null;
      const deltaCount =
        res?.tableDeltas?.reduce(
          (acc, d) => acc + d.inserted.length + d.updated.length + d.deleted.length,
          0
        ) ?? 0;

      const customHeaderSnap: Record<string, string> = {};
      for (const [hk, hv] of Object.entries(headers)) {
        if (hk !== 'Content-Type' && hk !== 'X-Roles') {
          customHeaderSnap[hk] = hv;
        }
      }

      const entry: ServiceHistoryEntry | null = res
        ? {
            id: nextServiceHistoryId++,
            timestamp: new Date().toLocaleTimeString(),
            kind,
            target: target || (kind === 'odata' ? 'OData' : 'HTTP'),
            method,
            path: rawPath,
            status: res.response.status,
            elapsedMs,
            fuelUsed: res.fuelUsed,
            deltaCount,
            headers: customHeaderSnap,
            body: method === 'POST' || method === 'PATCH' ? body : undefined,
            roles: rolesStr,
            user,
            date,
            timezone,
          }
        : null;

      set((prev) => ({
        lastServiceResult: res,
        lastServiceElapsedMs: elapsedMs,
        dirtyTables: data.dirtyTables ?? prev.dirtyTables,
        serviceHistory: entry ? [entry, ...prev.serviceHistory].slice(0, 20) : prev.serviceHistory,
        perfBadge: res
          ? `${method} ${res.response.status} · ${elapsedMs} ms · ${res.fuelUsed} ops`
          : `Service error (${elapsedMs} ms)`,
      }));
    } finally {
      set({ busyAction: null });
    }
  },

  resetSandboxDb: async () => {
    await wasmClient.resetDb();
    set({
      dirtyTables: [],
      previewResult: null,
      toastMessage: 'Reset in-memory /DMO/ Sandbox DB back to initial seed data.',
    });
  },

  openFioriPreview: async (serviceName, entityAlias) => {
    let s = get();
    const curSig = computeFilesSignature(s.files);
    if (s.publishedProgramId === null || s.publishedFilesSignature !== curSig) {
      const ok = await get().publishServices();
      if (!ok) return;
      s = get();
    }
    const srv =
      (serviceName
        ? s.publishedServices.find(
            (x) =>
              x.name.toUpperCase() === serviceName.toUpperCase() ||
              x.displayName.toUpperCase() === serviceName.toUpperCase()
          )
        : undefined) || s.publishedServices[0];
    if (!srv || srv.entities.length === 0) {
      set({
        activeOutputTab: 'services',
        toastMessage:
          'Publish a CDS Service Definition (SRVD) with at least one entity set to preview a Fiori App.',
      });
      return;
    }
    const ent =
      (entityAlias
        ? srv.entities.find((e) => e.alias.toLowerCase() === entityAlias.toLowerCase())
        : undefined) || srv.entities[0];
    set({
      selectedODataService: srv.name,
      fioriPreviewTarget: { serviceName: srv.name, entityAlias: ent.alias },
      activeOutputTab: 'fiori',
    });
  },

  setServiceRequestDraft: (patch) =>
    set((s) => ({
      serviceRequestKind: patch.kind ?? s.serviceRequestKind,
      selectedODataService: patch.selectedODataService ?? s.selectedODataService,
      selectedHttpHandler: patch.selectedHttpHandler ?? s.selectedHttpHandler,
      serviceMethod: patch.method ?? s.serviceMethod,
      servicePath: patch.path ?? s.servicePath,
      serviceRoles: patch.roles ?? s.serviceRoles,
      serviceBody: patch.body ?? s.serviceBody,
      serviceHeaders: patch.headers ?? s.serviceHeaders,
      runtimeUser: patch.user ?? s.runtimeUser,
      runtimeDate: patch.date ?? s.runtimeDate,
      runtimeTimezone: patch.timezone ?? s.runtimeTimezone,
    })),

  copyShareUrl: async () => {
    const s = get();
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const res = await encodeWorkspaceToShareUrl(s.files, s.activeFile, s.workspaceTitle, baseUrl);
    if (res.exceedsSafeLimit) {
      set({ toastMessage: res.warning || 'Share URL exceeds safe length — export abapGit .zip instead.' });
      return;
    }
    history.replaceState(null, '', `#${res.hash}`);
    try {
      await navigator.clipboard.writeText(res.fullUrl);
      set({
        toastMessage: `Copied compressed workspace Share URL (${res.length} chars) to clipboard!`,
      });
    } catch {
      set({ toastMessage: 'Updated browser URL hash (#ws=...) — copy from address bar!' });
    }
  },

  exportAbapGitZip: () => {
    const s = get();
    const bytes = buildAbapGitZipBytes(s.files);
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'abap-cloud-playground-abapgit.zip';
    a.click();
    URL.revokeObjectURL(url);
    set({ toastMessage: 'Downloaded abapGit-compatible .zip archive!' });
  },

  setReferences: (references, symbol = null) =>
    set({
      references,
      referencesSymbol: symbol ?? references[0]?.symbol ?? null,
      activeOutputTab: 'references',
    }),

  jumpToLocation: (file, line, column) => {
    const s = get();
    const matched = s.files.find((f) => f.name.toLowerCase() === file.toLowerCase());
    if (!matched) {
      set({
        toastMessage: `External object ${file} is not an editable workspace tab (use Data Preview F8 for /DMO/* tables).`,
      });
      return;
    }
    const openTabs = s.openTabs.includes(matched.name)
      ? s.openTabs
      : [...s.openTabs, matched.name];
    set({
      activeFile: matched.name,
      openTabs,
      modeBadge: computeModeLabel(matched.name, s.execution?.mode),
      pendingCursorTarget: {
        file: matched.name,
        line: Math.max(1, line),
        column: Math.max(1, column),
        nonce: nextCursorJumpNonce++,
      },
    });
    scheduleDraftSave(get, set);
  },

  clearPendingCursorTarget: () => set({ pendingCursorTarget: null }),

  setExplorerOpen: (explorerOpen) => set({ explorerOpen }),
  setDockPosition: (dockPosition) => set({ dockPosition }),
  setActiveOutputTab: (activeOutputTab) => set({ activeOutputTab }),
  setToastMessage: (toastMessage) => set({ toastMessage }),
  setStarterDialogOpen: (starterDialogOpen) => set({ starterDialogOpen }),
  setNewArtifactDialogOpen: (newArtifactDialogOpen) => set({ newArtifactDialogOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setShortcutsDialogOpen: (shortcutsDialogOpen) => set({ shortcutsDialogOpen }),
  setWorkspaceSearchOpen: (workspaceSearchOpen) => set({ workspaceSearchOpen }),
}));
