import type {
  DynamicShelfRule,
  HomepageLayoutDocument,
  PageSlug,
  ResolvedCardData,
  ValidationDiagnostic,
} from '@tutorials/homepage-layout';
import type {
  ConceptSuggestion,
  CuratableItem,
  CurationClientAdapter,
  DynamicShelfPreviewResult,
  SearchCuratableContentParams,
} from '../lib/curation-client';
import { DEFAULT_CONCEPT_SUGGESTIONS } from '../lib/curation-client';
import type { EditorCapabilities, WorkspaceStatus } from '../store/useEditorStore';
import { csrfFetch } from './csrf-fetch';

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export class ConflictError extends ApiError {
  constructor(message: string, body?: unknown) {
    super(409, message, body);
    this.name = 'ConflictError';
  }
}

export interface ServerWorkspaceSummary {
  ID: string;
  pageSlug: PageSlug;
  title: string;
  status: WorkspaceStatus;
  draftRevision: number;
  draftContentHash: string | null;
  draftUpdatedBy: string | null;
  draftUpdatedAt: string | null;
  publishedRevisionNumber: number | null;
  publishedAt: string | null;
  publishedBy: string | null;
  scheduledRevisionNumber: number | null;
  scheduledPublishAt: string | null;
  scheduledUnpublishAt: string | null;
  revertToRevisionNumber: number | null;
  scheduledBy: string | null;
  isSystemSeeded: boolean;
}

export interface ServerEditorBundle {
  workspace: ServerWorkspaceSummary;
  draftDocument: HomepageLayoutDocument;
  publishedDocument: HomepageLayoutDocument | null;
  resolvedCardsMap: Record<string, ResolvedCardData>;
  verbDefinitions: Array<Record<string, unknown>>;
  shelfDefinitions: Array<Record<string, unknown>>;
  allShelfRows: Array<Record<string, unknown>>;
  capabilities: EditorCapabilities & { layoutEngineEnabled?: boolean };
}

export interface ServerDraftSaveResult {
  pageSlug: PageSlug;
  draftRevision: number;
  draftContentHash: string;
  draftUpdatedAt: string;
  draftUpdatedBy: string;
  snapshotRevisionNumber: number | null;
}

export interface ServerValidationResponse {
  valid: boolean;
  canPublish: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ValidationDiagnostic[];
  resolvedPreviewCounts: Record<string, number>;
}

export interface ServerPublishResult {
  pageSlug: PageSlug;
  pageKey: string;
  status: WorkspaceStatus;
  publishedRevisionNumber: number;
  publishedAt: string;
  publishedBy: string;
  draftRevision: number;
  contentHash: string;
  sizeBytes: number;
  shelfSyncOps: number;
}

export interface ServerScheduleResult {
  pageSlug: PageSlug;
  status: WorkspaceStatus;
  scheduledRevisionNumber: number;
  scheduledPublishAt: string;
  scheduledUnpublishAt: string | null;
  revertToRevisionNumber: number | null;
  scheduledBy: string;
}

export interface ServerRevisionSummary {
  ID: string;
  revisionNumber: number;
  kind: string;
  contentHash: string | null;
  commitMessage: string | null;
  sectionCount: number | null;
  createdAt: string | null;
  createdBy: string | null;
}

export interface ServerRevisionDetail extends ServerRevisionSummary {
  layoutJson: string;
  document: HomepageLayoutDocument;
}

export interface ServerPreviewLinkSummary {
  ID: string;
  pageSlug: PageSlug;
  revisionNumber: number | null;
  tokenPrefix: string;
  label: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  createdAt: string | null;
  createdBy: string | null;
  isExpired: boolean;
  isRevoked: boolean;
}

export interface ServerPreviewLinkCreated {
  ID: string;
  pageSlug: PageSlug;
  revisionNumber: number | null;
  token: string;
  tokenPrefix: string;
  previewUrl: string;
  label: string;
  expiresAt: string;
}

const ADMIN_BASE = '/admin';

function quoteODataString(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

async function parseODataResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errObj = parsed as { error?: { message?: string }; message?: string } | null;
    const msg =
      errObj?.error?.message ||
      errObj?.message ||
      (typeof parsed === 'string' && parsed.trim()) ||
      `HTTP ${res.status}`;
    if (res.status === 409) {
      throw new ConflictError(msg, parsed);
    }
    throw new ApiError(res.status, msg, parsed);
  }

  if (parsed && typeof parsed === 'object' && 'value' in (parsed as Record<string, unknown>)) {
    return (parsed as { value: T }).value;
  }
  return parsed as T;
}

async function odataGet<T>(path: string): Promise<T> {
  const res = await fetch(`${ADMIN_BASE}${path}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  return parseODataResponse<T>(res);
}

async function odataPost<T>(action: string, body: Record<string, unknown>): Promise<T> {
  const res = await csrfFetch(`${ADMIN_BASE}/${action}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  return parseODataResponse<T>(res);
}

export async function listHomepageWorkspaces(): Promise<ServerWorkspaceSummary[]> {
  return odataGet<ServerWorkspaceSummary[]>('/listHomepageWorkspaces()');
}

export async function getHomepageEditorBundle(pageSlug: PageSlug): Promise<ServerEditorBundle> {
  const raw = await odataGet<{
    workspace: ServerWorkspaceSummary;
    draftDocumentJson: string;
    publishedDocumentJson: string | null;
    resolvedCardsMapJson: string;
    verbDefinitionsJson: string;
    shelfDefinitionsJson: string;
    allShelfRowsJson: string;
    capabilities: EditorCapabilities & { layoutEngineEnabled?: boolean };
  }>(`/getHomepageEditorBundle(pageSlug=${quoteODataString(pageSlug)})`);

  return {
    workspace: raw.workspace,
    draftDocument: JSON.parse(raw.draftDocumentJson) as HomepageLayoutDocument,
    publishedDocument: raw.publishedDocumentJson
      ? (JSON.parse(raw.publishedDocumentJson) as HomepageLayoutDocument)
      : null,
    resolvedCardsMap: raw.resolvedCardsMapJson
      ? (JSON.parse(raw.resolvedCardsMapJson) as Record<string, ResolvedCardData>)
      : {},
    verbDefinitions: raw.verbDefinitionsJson ? JSON.parse(raw.verbDefinitionsJson) : [],
    shelfDefinitions: raw.shelfDefinitionsJson ? JSON.parse(raw.shelfDefinitionsJson) : [],
    allShelfRows: raw.allShelfRowsJson ? JSON.parse(raw.allShelfRowsJson) : [],
    capabilities: raw.capabilities,
  };
}

export async function saveHomepageDraft(params: {
  pageSlug: PageSlug;
  document: HomepageLayoutDocument;
  expectedDraftRevision: number;
  createSnapshot?: boolean;
  commitMessage?: string;
}): Promise<ServerDraftSaveResult> {
  return odataPost<ServerDraftSaveResult>('saveHomepageDraft', {
    pageSlug: params.pageSlug,
    layoutJson: JSON.stringify(params.document),
    expectedDraftRevision: params.expectedDraftRevision,
    createSnapshot: Boolean(params.createSnapshot),
    commitMessage: params.commitMessage ?? '',
  });
}

export async function validateHomepageLayout(
  pageSlug: PageSlug,
  document: HomepageLayoutDocument,
): Promise<ServerValidationResponse> {
  const raw = await odataPost<{
    valid: boolean;
    canPublish: boolean;
    errorCount: number;
    warningCount: number;
    diagnostics: ValidationDiagnostic[];
    resolvedPreviewCountsJson: string;
  }>('validateHomepageLayout', {
    pageSlug,
    layoutJson: JSON.stringify(document),
  });
  return {
    valid: raw.valid,
    canPublish: raw.canPublish,
    errorCount: raw.errorCount,
    warningCount: raw.warningCount,
    diagnostics: Array.isArray(raw.diagnostics) ? raw.diagnostics : [],
    resolvedPreviewCounts: raw.resolvedPreviewCountsJson
      ? JSON.parse(raw.resolvedPreviewCountsJson)
      : {},
  };
}

export async function publishHomepageLayout(params: {
  pageSlug: PageSlug;
  expectedDraftRevision: number;
  commitMessage?: string;
}): Promise<ServerPublishResult> {
  return odataPost<ServerPublishResult>('publishHomepageLayout', {
    pageSlug: params.pageSlug,
    expectedDraftRevision: params.expectedDraftRevision,
    commitMessage: params.commitMessage ?? '',
  });
}

export async function scheduleHomepageLayout(params: {
  pageSlug: PageSlug;
  expectedDraftRevision: number;
  publishAt: string;
  unpublishAt?: string | null;
  commitMessage?: string;
}): Promise<ServerScheduleResult> {
  return odataPost<ServerScheduleResult>('scheduleHomepageLayout', {
    pageSlug: params.pageSlug,
    expectedDraftRevision: params.expectedDraftRevision,
    publishAt: params.publishAt,
    unpublishAt: params.unpublishAt ?? null,
    commitMessage: params.commitMessage ?? '',
  });
}

export async function cancelHomepageSchedule(
  pageSlug: PageSlug,
): Promise<ServerWorkspaceSummary> {
  return odataPost<ServerWorkspaceSummary>('cancelHomepageSchedule', { pageSlug });
}

export async function listHomepageRevisions(
  pageSlug: PageSlug,
  limit = 50,
): Promise<ServerRevisionSummary[]> {
  return odataGet<ServerRevisionSummary[]>(
    `/listHomepageRevisions(pageSlug=${quoteODataString(pageSlug)},limit=${limit})`,
  );
}

export async function getHomepageRevision(
  pageSlug: PageSlug,
  revisionNumber: number,
): Promise<ServerRevisionDetail> {
  const raw = await odataGet<Omit<ServerRevisionDetail, 'document'>>(
    `/getHomepageRevision(pageSlug=${quoteODataString(pageSlug)},revisionNumber=${revisionNumber})`,
  );
  return {
    ...raw,
    document: JSON.parse(raw.layoutJson) as HomepageLayoutDocument,
  };
}

export async function rollbackHomepageLayout(params: {
  pageSlug: PageSlug;
  targetRevisionNumber: number;
  commitMessage?: string;
}): Promise<ServerPublishResult> {
  return odataPost<ServerPublishResult>('rollbackHomepageLayout', {
    pageSlug: params.pageSlug,
    targetRevisionNumber: params.targetRevisionNumber,
    commitMessage: params.commitMessage ?? '',
  });
}

export async function setEditorPublishPolicy(
  allowAdminPublish: boolean,
): Promise<EditorCapabilities> {
  return odataPost<EditorCapabilities>('setEditorPublishPolicy', {
    allowAdminPublish,
  });
}

export async function searchCuratableContentApi(
  params: SearchCuratableContentParams,
): Promise<CuratableItem[]> {
  return odataPost<CuratableItem[]>('searchCuratableContent', {
    query: params.query ?? '',
    kinds: params.kinds ?? [],
    kgConceptSlug: params.kgConceptSlug ?? '',
    verb: params.verb ?? '',
    tags: params.tags ?? [],
    limit: params.limit ?? 25,
  });
}

export async function previewDynamicShelfApi(
  rule: DynamicShelfRule,
): Promise<DynamicShelfPreviewResult> {
  const raw = await odataPost<{
    itemsJson: string;
    totalMatched: number;
    usedFallback: boolean;
    executionMs: number;
  }>('previewDynamicShelf', {
    ruleJson: JSON.stringify(rule),
  });
  return {
    items: raw.itemsJson ? (JSON.parse(raw.itemsJson) as ResolvedCardData[]) : [],
    totalMatched: raw.totalMatched,
    usedFallback: raw.usedFallback,
    executionMs: raw.executionMs,
  };
}

export async function createHomepagePreviewLink(params: {
  pageSlug: PageSlug;
  revisionNumber?: number | null;
  label?: string;
  ttlHours?: number;
}): Promise<ServerPreviewLinkCreated> {
  return odataPost<ServerPreviewLinkCreated>('createHomepagePreviewLink', {
    pageSlug: params.pageSlug,
    revisionNumber: params.revisionNumber ?? null,
    label: params.label ?? '',
    ttlHours: params.ttlHours ?? 72,
  });
}

export async function revokeHomepagePreviewLink(
  linkId: string,
): Promise<{ ID: string; revokedAt: string; revokedBy: string }> {
  return odataPost('revokeHomepagePreviewLink', { linkId });
}

export async function listHomepagePreviewLinks(
  pageSlug: PageSlug,
): Promise<ServerPreviewLinkSummary[]> {
  return odataGet<ServerPreviewLinkSummary[]>(
    `/listHomepagePreviewLinks(pageSlug=${quoteODataString(pageSlug)})`,
  );
}

/**
 * Live CAP-backed CurationClientAdapter wired when the editor connects to
 * AdminService. Falls back to default concept suggestions when empty.
 */
export function createCapCurationAdapter(): CurationClientAdapter {
  return {
    async searchCuratableContent(params: SearchCuratableContentParams): Promise<CuratableItem[]> {
      return searchCuratableContentApi(params);
    },
    async previewDynamicShelf(rule: DynamicShelfRule): Promise<DynamicShelfPreviewResult> {
      return previewDynamicShelfApi(rule);
    },
    async listConceptSuggestions(query?: string): Promise<ConceptSuggestion[]> {
      try {
        const items = await searchCuratableContentApi({
          query: query ?? '',
          kinds: ['concept'],
          limit: 20,
        });
        if (items.length > 0) {
          return items.map((c) => ({
            slug: c.refSlugOrId,
            title: c.title,
            aliases: c.tags,
            communityId: c.kgCommunityId,
          }));
        }
      } catch {
        // fall through to defaults
      }
      const q = (query ?? '').trim().toLowerCase();
      if (!q) return [...DEFAULT_CONCEPT_SUGGESTIONS];
      return DEFAULT_CONCEPT_SUGGESTIONS.filter((c) =>
        [c.slug, c.title, ...(c.aliases ?? [])].join(' ').toLowerCase().includes(q),
      );
    },
  };
}
