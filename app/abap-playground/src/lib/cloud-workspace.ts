import type { SourceFile } from '../types/playground';

const GET_WORKSPACE_URL = '/api/getMyAbapWorkspace()';
const SAVE_WORKSPACE_URL = '/api/saveMyAbapWorkspace';
const RESET_WORKSPACE_URL = '/api/resetMyAbapWorkspace';
const CSRF_FETCH_URL = '/auth/user';

const DEFAULT_DEBOUNCE_MS = 4000;
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MAX_RAW_BYTES = 262144;

let cachedCsrfToken: string | null = null;

/** Test-only helper to clear the cached AppRouter CSRF token between tests. */
export function _resetCloudCsrfTokenForTests(): void {
  cachedCsrfToken = null;
}

function captureCsrfToken(res: Response): string | null {
  const raw = res.headers?.get?.('x-csrf-token');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'required' || trimmed.toLowerCase() === 'fetch') {
    return null;
  }
  cachedCsrfToken = trimmed;
  return trimmed;
}

function isCsrfRequiredResponse(res: Response): boolean {
  if (res.status !== 403) return false;
  const hdr = (res.headers?.get?.('x-csrf-token') || '').trim().toLowerCase();
  return hdr === 'required' || hdr === '';
}

async function ensureCsrfToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedCsrfToken) {
    return cachedCsrfToken;
  }
  if (forceRefresh) {
    cachedCsrfToken = null;
  }
  try {
    const res = await fetch(CSRF_FETCH_URL, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'x-csrf-token': 'fetch',
      },
    });
    return captureCsrfToken(res);
  } catch {
    return null;
  }
}

async function postJsonWithCsrf(url: string, bodyObj: Record<string, unknown>): Promise<Response> {
  const payload = JSON.stringify(bodyObj);
  const send = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (token) {
      headers['x-csrf-token'] = token;
    }
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: payload,
    });
  };

  const res = await send(cachedCsrfToken);
  if (isCsrfRequiredResponse(res)) {
    const freshToken = await ensureCsrfToken(true);
    if (freshToken) {
      return send(freshToken);
    }
  }
  return res;
}

export interface CloudQuotaInfo {
  fileCount: number;
  maxFiles: number;
  rawBytes: number;
  maxRawBytes: number;
  expiresAt?: string;
}

export interface CloudConflictInfo {
  currentRevision: number;
  lastClient: string;
}

export type FetchCloudWorkspaceResult =
  | { authenticated: false }
  | {
      authenticated: true;
      enabled: boolean;
      exists: boolean;
      revision: number;
      starterId: string | null;
      activeFile: string | null;
      isCustomized: boolean;
      lastClient: string | null;
      expiresAt?: string;
      quota: CloudQuotaInfo;
      debounceMs: number;
      files: SourceFile[];
    };

export interface SaveCloudWorkspaceInput {
  files: SourceFile[];
  expectedRevision: number | null;
  starterId: string;
  activeFile: string;
}

export type SaveCloudWorkspaceResult =
  | { authenticated: false }
  | {
      authenticated: true;
      ok: boolean;
      revision: number;
      fileCount: number;
      rawBytes: number;
      compressedBytes?: number;
      isCustomized?: boolean;
      expiresAt?: string;
      conflict: boolean;
      currentRevision?: number;
      lastClient?: string;
      ephemeralFallback?: boolean;
      errorCode?: string;
      message?: string;
    };

export type ResetCloudWorkspaceResult =
  | { authenticated: false }
  | {
      authenticated: true;
      ok: boolean;
      revision: number;
      fileCount: number;
      rawBytes: number;
      expiresAt?: string;
      files: SourceFile[];
      message?: string;
    };

function isJsonResponse(res: Response): boolean {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('application/json');
}

function isUnauthenticatedStatus(status: number): boolean {
  return status === 401 || status === 403;
}

function toFiniteNumber(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function toOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

export function parseCloudFilesJson(filesJson: string | null | undefined): SourceFile[] {
  if (!filesJson || typeof filesJson !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(filesJson);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { files?: unknown }).files)
      ? (parsed as { files: unknown[] }).files
      : [];
    const files: SourceFile[] = [];
    for (const item of list) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { name?: unknown }).name === 'string' &&
        typeof (item as { content?: unknown }).content === 'string'
      ) {
        files.push({
          name: (item as { name: string }).name,
          content: (item as { content: string }).content,
        });
      }
    }
    return files;
  } catch {
    return [];
  }
}

export function serializeCloudFilesJson(files: SourceFile[]): string {
  return JSON.stringify(files.map((f) => ({ name: f.name, content: f.content })));
}

export async function fetchCloudWorkspace(): Promise<FetchCloudWorkspaceResult> {
  try {
    const res = await fetch(GET_WORKSPACE_URL, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'x-csrf-token': 'fetch',
      },
    });

    if (isUnauthenticatedStatus(res.status) || !res.ok || !isJsonResponse(res)) {
      return { authenticated: false };
    }

    captureCsrfToken(res);

    const data = (await res.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object') {
      return { authenticated: false };
    }

    const enabled = data.enabled !== false;
    const exists = Boolean(data.exists);
    const revision = toFiniteNumber(data.revision, 0);
    const expiresAt = toOptionalString(data.expiresAt);
    const files = exists ? parseCloudFilesJson(typeof data.filesJson === 'string' ? data.filesJson : null) : [];
    const debounceMs = Math.max(500, toFiniteNumber(data.debounceMs, DEFAULT_DEBOUNCE_MS));

    const quota: CloudQuotaInfo = {
      fileCount: toFiniteNumber(data.fileCount, files.length),
      maxFiles: toFiniteNumber(data.maxFiles, DEFAULT_MAX_FILES),
      rawBytes: toFiniteNumber(data.rawBytes, 0),
      maxRawBytes: toFiniteNumber(data.maxRawBytes, DEFAULT_MAX_RAW_BYTES),
      ...(expiresAt ? { expiresAt } : {}),
    };

    return {
      authenticated: true,
      enabled,
      exists,
      revision,
      starterId: typeof data.starterId === 'string' ? data.starterId : null,
      activeFile: typeof data.activeFile === 'string' ? data.activeFile : null,
      isCustomized: Boolean(data.isCustomized),
      lastClient: typeof data.lastClient === 'string' ? data.lastClient : null,
      ...(expiresAt ? { expiresAt } : {}),
      quota,
      debounceMs,
      files,
    };
  } catch {
    return { authenticated: false };
  }
}

export async function saveCloudWorkspace(
  input: SaveCloudWorkspaceInput
): Promise<SaveCloudWorkspaceResult> {
  try {
    const res = await postJsonWithCsrf(SAVE_WORKSPACE_URL, {
      filesJson: serializeCloudFilesJson(input.files),
      expectedRevision: input.expectedRevision ?? 0,
      starterId: input.starterId,
      activeFile: input.activeFile,
    });

    if (res.status === 401) {
      return { authenticated: false };
    }

    if (res.status === 403) {
      return {
        authenticated: true,
        ok: false,
        revision: input.expectedRevision ?? 0,
        fileCount: input.files.length,
        rawBytes: 0,
        conflict: false,
        errorCode: 'forbidden',
        message: 'Could not save to Cloud Sandbox (CSRF or permission check failed). Refresh and retry.',
      };
    }

    if (!isJsonResponse(res)) {
      if (res.status === 409) {
        return {
          authenticated: true,
          ok: false,
          revision: input.expectedRevision ?? 0,
          fileCount: input.files.length,
          rawBytes: 0,
          conflict: true,
          currentRevision: (input.expectedRevision ?? 0) + 1,
          lastClient: 'another session',
        };
      }
      return { authenticated: false };
    }

    const data = (await res.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object') {
      return { authenticated: false };
    }

    const isConflict = res.status === 409 || data.conflict === true;
    const revision = toFiniteNumber(data.revision, input.expectedRevision ?? 0);
    const currentRevision = toFiniteNumber(
      data.currentRevision,
      toFiniteNumber(data.revision, (input.expectedRevision ?? 0) + 1)
    );
    const lastClient = toOptionalString(data.lastClient) || 'another session';
    const errorObj =
      data.error && typeof data.error === 'object'
        ? (data.error as Record<string, unknown>)
        : null;
    const message =
      toOptionalString(data.message) || toOptionalString(errorObj?.message);
    const errorCode =
      toOptionalString(data.errorCode) || toOptionalString(errorObj?.code);
    const expiresAt = toOptionalString(data.expiresAt);

    if (isConflict) {
      return {
        authenticated: true,
        ok: false,
        revision,
        fileCount: toFiniteNumber(data.fileCount, input.files.length),
        rawBytes: toFiniteNumber(data.rawBytes, 0),
        conflict: true,
        currentRevision,
        lastClient,
        ...(message ? { message } : {}),
      };
    }

    return {
      authenticated: true,
      ok: res.ok && data.ok !== false && !data.ephemeralFallback && !errorCode,
      revision,
      fileCount: toFiniteNumber(data.fileCount, input.files.length),
      rawBytes: toFiniteNumber(data.rawBytes, 0),
      ...(typeof data.compressedBytes === 'number' ? { compressedBytes: data.compressedBytes } : {}),
      ...(typeof data.isCustomized === 'boolean' ? { isCustomized: data.isCustomized } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      conflict: false,
      ...(data.ephemeralFallback === true ? { ephemeralFallback: true } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(message ? { message } : {}),
    };
  } catch (err) {
    return {
      authenticated: true,
      ok: false,
      revision: input.expectedRevision ?? 0,
      fileCount: input.files.length,
      rawBytes: 0,
      conflict: false,
      errorCode: 'network_error',
      message: err instanceof Error ? err.message : 'Network error syncing workspace',
    };
  }
}

export async function resetCloudWorkspace(): Promise<ResetCloudWorkspaceResult> {
  try {
    const res = await postJsonWithCsrf(RESET_WORKSPACE_URL, {});

    if (res.status === 401) {
      return { authenticated: false };
    }

    if (res.status === 403) {
      return {
        authenticated: true,
        ok: false,
        revision: 0,
        fileCount: 0,
        rawBytes: 0,
        files: [],
        message: 'Could not reset Cloud Sandbox (CSRF or permission check failed). Refresh and retry.',
      };
    }

    if (!isJsonResponse(res)) {
      return { authenticated: false };
    }

    const data = (await res.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object') {
      return { authenticated: false };
    }

    const files = parseCloudFilesJson(typeof data.filesJson === 'string' ? data.filesJson : null);
    const expiresAt = toOptionalString(data.expiresAt);
    const message = toOptionalString(data.message);

    return {
      authenticated: true,
      ok: res.ok && data.ok !== false,
      revision: toFiniteNumber(data.revision, 0),
      fileCount: toFiniteNumber(data.fileCount, files.length),
      rawBytes: toFiniteNumber(data.rawBytes, 0),
      ...(expiresAt ? { expiresAt } : {}),
      files,
      ...(message ? { message } : {}),
    };
  } catch (err) {
    return {
      authenticated: true,
      ok: false,
      revision: 0,
      fileCount: 0,
      rawBytes: 0,
      files: [],
      message: err instanceof Error ? err.message : 'Network error resetting workspace',
    };
  }
}
