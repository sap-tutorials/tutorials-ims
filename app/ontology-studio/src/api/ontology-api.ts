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

function escapeODataString(val: string): string {
  return encodeURIComponent(val.replace(/'/g, "''"));
}

async function parseODataJson<T>(res: Response, fallbackLabel: string): Promise<T> {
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
function unwrapOData<T>(payload: unknown): T {
  if (payload && typeof payload === 'object' && 'value' in (payload as Record<string, unknown>)) {
    return (payload as { value: T }).value;
  }
  return payload as T;
}

export async function fetchOntologySession(): Promise<OntologySessionInfo> {
  const res = await fetch('/graph/ontologySession()', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const data = await parseODataJson<unknown>(res, 'ontologySession');
  const info = unwrapOData<Partial<OntologySessionInfo>>(data) || {};
  return {
    authenticated: Boolean(info.authenticated),
    canEditOntology: Boolean(info.canEditOntology),
    userId: typeof info.userId === 'string' ? info.userId : null,
  };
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
