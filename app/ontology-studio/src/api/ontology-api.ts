import { csrfFetch } from './csrf-fetch';

export interface OntologySessionInfo {
  authenticated: boolean;
  canEditOntology: boolean;
  userId: string | null;
}

export interface OntologyWorkspaceSummary {
  ID: string;
  slug: string;
  title: string;
  description: string | null;
  ontologyIri: string;
  tboxGraphIri: string;
  aboxGraphIri: string | null;
  defaultPrefix: string;
  defaultNamespace: string;
  prefixesJson: string | null;
  isSystemSeeded: boolean;
  isPublic: boolean;
  currentRevision: number;
  classCount: number;
  propertyCount: number;
  tripleCount: number;
  validationErrors: number;
  modifiedAt: string | null;
}

export interface OntologyDiagramDto {
  ID: string;
  lensKey: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isDefault: boolean;
  layoutAlgorithm: string;
  positionsJson: string | null;
  viewportJson: string | null;
}

export interface OntologyTableMappingDto {
  ID: string;
  subjectClassIri: string;
  predicateIri: string | null;
  mappingKind: string;
  cdsEntityName: string;
  hanaTableName: string;
  keyColumn: string | null;
  valueColumn: string | null;
  uriTemplate: string | null;
  projectionModule: string | null;
  notes: string | null;
}

export interface OntologyBundle {
  workspace: OntologyWorkspaceSummary;
  revisionNumber: number;
  turtleSource: string;
  commitMessage: string | null;
  contentHash: string | null;
  diagrams: OntologyDiagramDto[];
  tableMappings: OntologyTableMappingDto[];
}

export interface OntologySaveResult {
  slug: string;
  revisionNumber: number;
  contentHash: string;
  turtleSource: string;
  classCount: number;
  propertyCount: number;
  tripleCount: number;
  validationErrors: number;
  syncedToKge: boolean;
}

export interface ClassInstanceItem {
  iri: string;
  slug: string;
  label: string;
  altLabels: string[];
  governanceBadge: string | null;
}

export interface ClassInstancePreview {
  classIri: string;
  source: 'hana-kge' | 'cds-fallback' | string;
  totalReturned: number;
  items: ClassInstanceItem[];
}

export interface HanaColumnInfo {
  name: string;
  type: string;
  isKey: boolean;
}

export interface HanaMappingTarget {
  cdsEntityName: string;
  hanaTableName: string;
  columns: HanaColumnInfo[];
}

export type OntologyMappingKind = 'PRIMARY_TABLE' | 'LEFT_JOIN_ENRICHMENT' | 'JOIN_EDGE';

export interface UpsertTableMappingParams {
  slug: string;
  mappingId?: string;
  subjectClassIri: string;
  predicateIri?: string | null;
  mappingKind: OntologyMappingKind;
  cdsEntityName: string;
  hanaTableName?: string;
  keyColumn?: string;
  valueColumn?: string;
  uriTemplate?: string;
  projectionModule?: string;
  notes?: string;
}

export interface OntologySparqlResponse {
  queryType: string;
  acceptMime: string;
  columns: string[];
  rows: string[];
  rawResponse: string | null;
  latencyMs: number;
  limitApplied: number | null;
  rewrittenQuery: string | null;
}

export interface OntologyRevisionSummary {
  ID: string;
  revisionNumber: number;
  commitMessage: string | null;
  contentHash: string | null;
  tripleCount: number;
  createdAt: string | null;
  createdBy: string | null;
}

export interface OntologyRevisionDetail extends OntologyRevisionSummary {
  turtleSource: string;
}

function escapeODataString(val: string): string {
  return encodeURIComponent(val.replace(/'/g, "''"));
}

export async function parseODataJson<T>(res: Response, fallbackLabel: string): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    if (!res.ok) {
      throw new Error(`${fallbackLabel} (${res.status}): ${text.slice(0, 200)}`);
    }
    throw new Error(`${fallbackLabel}: unexpected non-JSON response`);
  }

  if (!res.ok) {
    const errObj = parsed as { error?: { message?: string } } | null;
    const msg = errObj?.error?.message || `${fallbackLabel} failed with HTTP ${res.status}`;
    throw new Error(msg);
  }

  return parsed as T;
}

/**
 * Unwrap OData v4 function/action payloads that CAP may return either directly
 * as an object or inside `{ value: ... }`.
 */
export function unwrapOData<T>(payload: unknown): T {
  if (payload && typeof payload === 'object' && 'value' in (payload as Record<string, unknown>)) {
    return (payload as { value: T }).value;
  }
  return payload as T;
}

function isJsonResponse(res: Response): boolean {
  if (!res.ok || res.redirected) return false;
  const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase();
  return ct.includes('application/json');
}

/**
 * Probe the active user's session safely without triggering a login wall for
 * anonymous visitors.
 *
 * On BTP AppRouter, `authenticationType: "none"` routes strip the XSUAA JWT,
 * whereas `/auth/user` (and `/graph/ontologySession()`) run under `xsuaa`:
 *  - Anonymous browser → AppRouter answers `/auth/user` with 200 text/html
 *    interstitial or 401 → we treat cleanly as `{ authenticated: false }`.
 *  - Signed-in browser → AppRouter forwards JWT → `/auth/user` returns JSON
 *    with `{ authenticated: true, id, isAdmin, isKgAdmin }`.
 *  - If `/auth/user` is absent (e.g. minimal local CAP mock), fall back to
 *    `/graph/ontologySession()` only when JSON is returned.
 */
export async function fetchOntologySession(): Promise<OntologySessionInfo> {
  const anon: OntologySessionInfo = {
    authenticated: false,
    canEditOntology: false,
    userId: null,
  };

  try {
    const authRes = await fetch('/auth/user', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });

    if (isJsonResponse(authRes)) {
      const body = (await authRes.json()) as {
        authenticated?: boolean;
        id?: string;
        userId?: string;
        isAdmin?: boolean;
        isKgAdmin?: boolean;
      };
      if (!body || body.authenticated !== true) {
        return anon;
      }
      const userId =
        typeof body.userId === 'string'
          ? body.userId
          : typeof body.id === 'string'
            ? body.id
            : null;
      if (typeof body.isKgAdmin === 'boolean' || typeof body.isAdmin === 'boolean') {
        return {
          authenticated: true,
          canEditOntology: Boolean(body.isAdmin || body.isKgAdmin),
          userId,
        };
      }
      // Authenticated session without explicit role booleans — confirm with CAP
      const sessRes = await fetch('/graph/ontologySession()', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (isJsonResponse(sessRes)) {
        const info = unwrapOData<Partial<OntologySessionInfo>>(await sessRes.json()) || {};
        return {
          authenticated: Boolean(info.authenticated),
          canEditOntology: Boolean(info.canEditOntology),
          userId: typeof info.userId === 'string' ? info.userId : userId,
        };
      }
      return { authenticated: true, canEditOntology: false, userId };
    }

    // Only fall back to /graph/ontologySession() if /auth/user returned 404 (not mounted)
    if (authRes.status === 404) {
      const sessRes = await fetch('/graph/ontologySession()', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (isJsonResponse(sessRes)) {
        const info = unwrapOData<Partial<OntologySessionInfo>>(await sessRes.json()) || {};
        return {
          authenticated: Boolean(info.authenticated),
          canEditOntology: Boolean(info.canEditOntology),
          userId: typeof info.userId === 'string' ? info.userId : null,
        };
      }
    }
  } catch {
    // Fail open to anonymous Public Viewer on network error
  }

  return anon;
}

export async function fetchOntologyWorkspaces(): Promise<OntologyWorkspaceSummary[]> {
  const res = await fetch('/graph/listOntologies()', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const data = await parseODataJson<unknown>(res, 'listOntologies');
  const list = unwrapOData<OntologyWorkspaceSummary[]>(data);
  return Array.isArray(list) ? list : [];
}

export async function fetchOntologyBundle(slug: string): Promise<OntologyBundle> {
  const safeSlug = escapeODataString(slug.trim().toLowerCase() || 'core');
  const res = await fetch(`/graph/getOntologyBundle(slug='${safeSlug}')`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const data = await parseODataJson<unknown>(res, `getOntologyBundle(${slug})`);
  return unwrapOData<OntologyBundle>(data);
}

export async function saveOntologyRevisionApi(params: {
  slug: string;
  turtleSource: string;
  commitMessage: string;
  prefixesJson: string;
  expectedRevision?: number;
}): Promise<OntologySaveResult> {
  const res = await csrfFetch('/graph/saveOntologyRevision', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(params),
  });
  const data = await parseODataJson<unknown>(res, 'saveOntologyRevision');
  return unwrapOData<OntologySaveResult>(data);
}

export async function saveOntologyDiagramApi(params: {
  slug: string;
  diagramId?: string;
  lensKey: string;
  name: string;
  description?: string;
  sortOrder?: number;
  isDefault?: boolean;
  layoutAlgorithm: string;
  positionsJson: string;
  viewportJson: string;
}): Promise<OntologyDiagramDto> {
  const res = await csrfFetch('/graph/saveOntologyDiagram', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(params),
  });
  const data = await parseODataJson<unknown>(res, 'saveOntologyDiagram');
  return unwrapOData<OntologyDiagramDto>(data);
}

export async function fetchPreviewClassInstances(
  slug: string,
  classIri: string,
  limit = 15,
  signal?: AbortSignal
): Promise<ClassInstancePreview> {
  const safeSlug = escapeODataString(slug.trim().toLowerCase() || 'core');
  const safeIri = escapeODataString(classIri.trim());
  const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 15), 25);
  const res = await fetch(
    `/graph/previewClassInstances(slug='${safeSlug}',classIri='${safeIri}',limit=${safeLimit})`,
    {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    }
  );
  const data = await parseODataJson<unknown>(res, `previewClassInstances(${classIri})`);
  return unwrapOData<ClassInstancePreview>(data);
}

export async function fetchIntrospectHanaMappingTargets(): Promise<HanaMappingTarget[]> {
  const res = await fetch('/graph/introspectHanaMappingTargets()', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const data = await parseODataJson<unknown>(res, 'introspectHanaMappingTargets');
  const list = unwrapOData<HanaMappingTarget[]>(data);
  return Array.isArray(list) ? list : [];
}

export async function upsertTableMappingApi(
  params: UpsertTableMappingParams
): Promise<OntologyTableMappingDto> {
  const res = await csrfFetch('/graph/upsertTableMapping', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(params),
  });
  const data = await parseODataJson<unknown>(res, 'upsertTableMapping');
  return unwrapOData<OntologyTableMappingDto>(data);
}

export async function deleteTableMappingApi(
  mappingId: string
): Promise<{ deleted: boolean }> {
  const res = await csrfFetch('/graph/deleteTableMapping', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ mappingId }),
  });
  const data = await parseODataJson<unknown>(res, 'deleteTableMapping');
  return unwrapOData<{ deleted: boolean }>(data);
}

export async function runPublicOntologySparqlApi(
  params: { slug: string; query: string },
  signal?: AbortSignal
): Promise<OntologySparqlResponse> {
  const res = await fetch('/graph/runPublicOntologySparql', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(params),
    ...(signal ? { signal } : {}),
  });
  const data = await parseODataJson<unknown>(res, 'runPublicOntologySparql');
  return unwrapOData<OntologySparqlResponse>(data);
}

export async function runAdminOntologySparqlApi(
  params: { slug: string; query: string; acceptMime?: string },
  signal?: AbortSignal
): Promise<OntologySparqlResponse> {
  const res = await csrfFetch('/graph/runAdminOntologySparql', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      slug: params.slug,
      query: params.query,
      acceptMime: params.acceptMime || 'application/sparql-results+json',
    }),
    ...(signal ? { signal } : {}),
  });
  const data = await parseODataJson<unknown>(res, 'runAdminOntologySparql');
  return unwrapOData<OntologySparqlResponse>(data);
}

export async function fetchOntologyRevisions(
  slug: string,
  limit = 30,
  signal?: AbortSignal
): Promise<OntologyRevisionSummary[]> {
  const safeSlug = escapeODataString(slug.trim().toLowerCase() || 'core');
  const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 30), 100);
  const res = await fetch(
    `/graph/listOntologyRevisions(slug='${safeSlug}',limit=${safeLimit})`,
    {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    }
  );
  const data = await parseODataJson<unknown>(res, `listOntologyRevisions(${slug})`);
  const list = unwrapOData<OntologyRevisionSummary[]>(data);
  return Array.isArray(list) ? list : [];
}

export async function fetchOntologyRevisionDetail(
  slug: string,
  revisionNumber: number,
  signal?: AbortSignal
): Promise<OntologyRevisionDetail> {
  const safeSlug = escapeODataString(slug.trim().toLowerCase() || 'core');
  const safeRev = Math.max(1, Math.floor(revisionNumber));
  const res = await fetch(
    `/graph/getOntologyRevision(slug='${safeSlug}',revisionNumber=${safeRev})`,
    {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    }
  );
  const data = await parseODataJson<unknown>(
    res,
    `getOntologyRevision(${slug}, ${safeRev})`
  );
  return unwrapOData<OntologyRevisionDetail>(data);
}

export async function rollbackOntologyRevisionApi(params: {
  slug: string;
  revisionNumber: number;
}): Promise<OntologySaveResult> {
  const res = await csrfFetch('/graph/rollbackOntologyRevision', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(params),
  });
  const data = await parseODataJson<unknown>(res, 'rollbackOntologyRevision');
  return unwrapOData<OntologySaveResult>(data);
}
