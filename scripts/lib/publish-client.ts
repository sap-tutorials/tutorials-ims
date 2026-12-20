export interface BeginInput {
  baseUrl: string; apiKey: string;
  trigger: string; hugoVersion: string; expectedSlugCount: number;
  /** #672 — sent as `x-initiator` header; persisted on ContentManifest.initiator and PipelineLog.initiator. */
  initiator?: string;
}
export interface BeginResult { sessionId: string; version: number; expiresAt: string }

export interface AppendInput {
  baseUrl: string; apiKey: string;
  sessionId: string;
  files: Record<string, string>;
  metadata?: Record<string, any>;
  bodyTexts?: Record<string, string>;
  branchSpecs?: Record<string, any>;
  // PR #591: per-slug gzipped raw markdown for source-of-truth drift detection.
  // Map keyed by the SAME slug as `files`. Values are base64(gzip(rawMarkdownBytes)).
  // Optional + ignored by server when null/absent — back-compat with older
  // clients and with payload entries (__shell__, __nav__) that have no source.
  sources?: Record<string, string>;
  // #2245: per-slug git commit SHA from the source tutorial repo, keyed by the
  // SAME slug as `files`. Optional — omitted entirely when absent so the server
  // stores null for all slugs in the batch (back-compat with older clients).
  sourceCommits?: Record<string, string>;
  // Public-namespace -Contribution guard: per-slug GitHub `owner/repo`.
  sourceRepos?: Record<string, string>;
  /** #3528 — when true, send zero-base64 `TPB1` binary framing (`application/x-tutorials-batch-bin`)
   * accepted by `tutorials-publisher-rs`. Default false (`application/json`). */
  binaryBatch?: boolean;
}
export interface AppendResult { slugsAccepted: number; batchHash: string; totalSizeBytes: number }

export const BINARY_BATCH_CONTENT_TYPE = 'application/x-tutorials-batch-bin';
const BINARY_BATCH_MAGIC = Buffer.from('TPB1', 'ascii');

/**
 * #3528 — Resolve the target base URL for `/content/publish/{begin,append,render-*,commit,abort}`.
 *
 * Explicit opt-in contract:
 * - When `useRustPublisher` is falsy, always returns CAP `baseUrl` (`usingRustPublisher: false`).
 * - When `useRustPublisher` is true:
 *   - Rejects `channel === 'qa'` loudly so QA runs never send `CONTENT_API_KEY_QA` to a dev/prod publisher.
 *   - Rejects missing/invalid `publisherUrl` loudly instead of silently falling back to CAP.
 */
export function resolvePublishSessionUrl(opts: {
  baseUrl: string;
  publisherUrl?: string;
  useRustPublisher?: boolean;
  channel?: string;
}): { sessionBaseUrl: string; usingRustPublisher: boolean } {
  const fallback = opts.baseUrl.replace(/\/+$/, '');
  if (!opts.useRustPublisher) {
    return { sessionBaseUrl: fallback, usingRustPublisher: false };
  }
  if ((opts.channel ?? 'prod').toLowerCase() === 'qa') {
    throw new Error('USE_RUST_PUBLISHER is not supported for channel=qa (tutorials-publisher-rs targets prod/dev only)');
  }
  const candidate = (opts.publisherUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(candidate)) {
    throw new Error(
      `USE_RUST_PUBLISHER is enabled but PUBLISHER_URL is missing or invalid (got ${JSON.stringify(opts.publisherUrl ?? '')})`
    );
  }
  return { sessionBaseUrl: candidate, usingRustPublisher: true };
}

/**
 * #3528 — Parse CLI flags + env vars for Rust publisher routing with consistent explicit opt-in
 * semantics (`--publisher-url` / `PUBLISHER_URL` alone never enables routing).
 */
export function resolveRustPublisherOptions(
  argv: string[],
  env: Record<string, string | undefined>
): { publisherUrl: string; useRustPublisher: boolean; binaryBatch: boolean } {
  const get = (flag: string, fallback: string): string => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
  };
  const has = (flag: string): boolean => argv.includes(flag);
  const envTruthy = (v: string | undefined): boolean => v === 'true' || v === '1';

  const publisherUrl = get('--publisher-url', env.PUBLISHER_URL || '');
  const useRustPublisher = has('--use-rust-publisher') || envTruthy(env.USE_RUST_PUBLISHER);
  const explicitBinaryEnv = env.PUBLISH_BINARY_BATCH;
  const binaryBatch =
    has('--binary-batch') ||
    (explicitBinaryEnv !== undefined ? envTruthy(explicitBinaryEnv) : useRustPublisher);

  return { publisherUrl, useRustPublisher, binaryBatch };
}

export interface CommitInput { baseUrl: string; apiKey: string; sessionId: string; allowRevertSlugs?: string[];
  /** #2727 — render-pipeline token for the inputs this publish was rendered
   * with. The server records it on the committed ContentManifest so the next
   * publish can detect a pipeline change. Optional (older servers ignore it). */
  pipelineToken?: string;
  /** #2802 — concept-render phase token. Mirrors pipelineToken: the server
   * records it on ContentManifest.conceptPhaseToken so the next render-concepts
   * call can detect an unchanged phase and skip (Level-1 skip). Optional. */
  conceptPhaseToken?: string | null;
}
export interface CommitResult {
  version: number; fileCount: number; totalSizeBytes: number;
  durationMs: number; alreadyActive: boolean;
  /** #672 — slugs whose incoming sourceHash matched a superseded version
   * and were carry-forwarded instead of committed. Always present, often `[]`. */
  rejectedReverts: string[];
  /** #672 — slugs detected as reverts but committed anyway per an explicit
   * operator override (allowRevertSlugs). Present when the server honored one. */
  allowedReverts?: string[];
  /** Carry-forward count from the prior ACTIVE manifest (existing field, now declared). */
  carriedForward?: number;
}

async function postRequest<T>(
  url: string,
  apiKey: string,
  contentType: string,
  body: string | Uint8Array,
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, Authorization: `Bearer ${apiKey}`, ...extraHeaders },
    body,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch { /* ignore */ }
    const err: any = new Error(`HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    err.status = res.status;
    err.responseBody = detail;
    throw err;
  }
  return res.json() as Promise<T>;
}

async function postJson<T>(
  url: string,
  apiKey: string,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  return postRequest<T>(url, apiKey, 'application/json', JSON.stringify(body), extraHeaders);
}

export async function beginSession(i: BeginInput): Promise<BeginResult> {
  const headers: Record<string, string> = {};
  if (i.initiator) headers['x-initiator'] = i.initiator;
  return postJson(
    `${i.baseUrl}/content/publish/begin`,
    i.apiKey,
    { trigger: i.trigger, hugoVersion: i.hugoVersion, expectedSlugCount: i.expectedSlugCount },
    headers
  );
}

/**
 * Build the plain POST body object for an append request. Extracted so it can
 * be unit-tested without network access. `appendBatch` delegates to this.
 *
 * `sourceCommits` is omitted from the body entirely when absent on `opts` — the
 * server treats a missing key as "no commit SHA for any slug in this batch"
 * (back-compat with older clients).
 */
export function buildAppendBody(opts: Omit<AppendInput, 'baseUrl' | 'apiKey' | 'binaryBatch'>): Record<string, unknown> {
  // Keep default CAP JSON payload strictly identical to origin/DEV; sourceRepos
  // forwarding to CAP is intentionally left for a separate PR so enabling this PR
  // with USE_RUST_PUBLISHER=false introduces zero behavior change on CAP.
  const body: Record<string, unknown> = {
    sessionId: opts.sessionId,
    files: opts.files,
    metadata: opts.metadata,
    bodyTexts: opts.bodyTexts,
    branchSpecs: opts.branchSpecs,
    sources: opts.sources,
    ...(opts.sourceCommits ? { sourceCommits: opts.sourceCommits } : {}),
  };
  return body;
}

/**
 * #3528 — Encode an append batch into the pure-Rust `TPB1` wire format
 * (`bins/tutorials-publisher-rs/src/binary_batch.rs`):
 *   - 4 bytes ASCII magic: `TPB1`
 *   - 4 bytes little-endian u32: UTF-8 JSON header byte length
 *   - UTF-8 JSON header (`{ sessionId, entries, metadata, bodyTexts, branchSpecs }`)
 *   - Concatenated raw gzipped HTML + optional raw gzipped source bytes per entry
 */
export function encodeTpb1Batch(
  opts: Omit<AppendInput, 'baseUrl' | 'apiKey' | 'binaryBatch'>
): Buffer {
  const entries: Array<{
    slug: string;
    htmlLen: number;
    sourceLen: number;
    sourceCommit?: string;
    sourceRepo?: string;
  }> = [];
  const payloadChunks: Buffer[] = [];

  for (const [slug, b64Html] of Object.entries(opts.files ?? {})) {
    const htmlBuf = Buffer.from(b64Html, 'base64');
    const b64Src = opts.sources?.[slug];
    const srcBuf = b64Src ? Buffer.from(b64Src, 'base64') : null;

    const desc: {
      slug: string;
      htmlLen: number;
      sourceLen: number;
      sourceCommit?: string;
      sourceRepo?: string;
    } = {
      slug,
      htmlLen: htmlBuf.length,
      sourceLen: srcBuf ? srcBuf.length : 0,
    };
    if (opts.sourceCommits?.[slug]) desc.sourceCommit = opts.sourceCommits[slug];
    if (opts.sourceRepos?.[slug]) desc.sourceRepo = opts.sourceRepos[slug];

    entries.push(desc);
    payloadChunks.push(htmlBuf);
    if (srcBuf && srcBuf.length > 0) payloadChunks.push(srcBuf);
  }

  const headerBuf = Buffer.from(
    JSON.stringify({
      sessionId: opts.sessionId,
      entries,
      metadata: opts.metadata ?? {},
      bodyTexts: opts.bodyTexts ?? {},
      branchSpecs: opts.branchSpecs ?? {},
    }),
    'utf-8'
  );
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(headerBuf.length, 0);

  return Buffer.concat([BINARY_BATCH_MAGIC, lenBuf, headerBuf, ...payloadChunks]);
}

export async function appendBatch(i: AppendInput): Promise<AppendResult> {
  if (i.binaryBatch) {
    return postRequest<AppendResult>(
      `${i.baseUrl}/content/publish/append`,
      i.apiKey,
      BINARY_BATCH_CONTENT_TYPE,
      encodeTpb1Batch(i)
    );
  }
  return postJson(`${i.baseUrl}/content/publish/append`, i.apiKey, buildAppendBody(i));
}

export async function commitSession(i: CommitInput): Promise<CommitResult> {
  return postJson(`${i.baseUrl}/content/publish/commit`, i.apiKey, { sessionId: i.sessionId, allowRevertSlugs: i.allowRevertSlugs ?? [], pipelineToken: i.pipelineToken, conceptPhaseToken: i.conceptPhaseToken ?? null });
}

export interface RenderConceptsInput { baseUrl: string; apiKey: string; sessionId: string }
export interface RenderConceptsResult {
  conceptsSeen: number;
  conceptsChanged: number;
  conceptsSkipped: number;
  conceptsErrored: number;
  durationMs: number;
  /** #2802 — token computed during this render phase. Returned so the publisher
   * can forward it to commitSession → ContentManifest.conceptPhaseToken, enabling
   * Level-1 phase-skip on the next full publish. Mirrors pipelineToken handling. */
  conceptPhaseToken?: string | null;
}

/**
 * #1327 Thread B — trigger the server-side render-concepts phase within an open
 * publish session. CAP reads PublishedConcepts + phase-4 tables, renders each
 * concept detail page, and appends `concept-<slug>` BLOBs to the session (delta
 * skips unchanged). Replaces the legacy "walk hugo/public/concepts" source.
 * Must run AFTER all tutorial batches (so the __shell__ sidecar is present) and
 * BEFORE commit.
 */
export async function renderConceptsPhase(i: RenderConceptsInput): Promise<RenderConceptsResult> {
  return postJson(`${i.baseUrl}/content/publish/render-concepts`, i.apiKey, { sessionId: i.sessionId });
}

export interface RenderTopicsInput { baseUrl: string; apiKey: string; sessionId: string }
export interface RenderTopicsResult {
  topicsSeen: number;
  topicsChanged: number;
  topicsSkipped: number;
  topicsErrored: number;
  durationMs: number;
}

/**
 * tag-tree-topics Task 7 — trigger the server-side render-topics phase within
 * an open publish session. CAP reads live tags, renders each topic detail page,
 * and appends `topic-<slug>` BLOBs to the session (delta skips unchanged).
 * Mirrors renderConceptsPhase exactly: must run AFTER the __shell__ sidecar is
 * present and BEFORE commit.
 */
export async function renderTopicsPhase(i: RenderTopicsInput): Promise<RenderTopicsResult> {
  return postJson(`${i.baseUrl}/content/publish/render-topics`, i.apiKey, { sessionId: i.sessionId });
}

export interface RenderChannelsInput { baseUrl: string; apiKey: string; sessionId: string }
export interface RenderChannelsResult {
  channelsSeen: number;
  channelsChanged: number;
  channelsSkipped: number;
  channelsErrored: number;
  durationMs: number;
}

/**
 * channels-hub Phase 2 — trigger the server-side render-channels phase within an open
 * publish session. CAP reads published Channels + REVIEWED ChannelTopicMap rows,
 * renders each channel detail page, and appends `channel-<slug>` BLOBs to the session.
 * Mirrors renderTopicsPhase: prod-only (srv-qa has no render-channels route), sequenced
 * after render-topics and before commit.
 */
export async function renderChannelsPhase(i: RenderChannelsInput): Promise<RenderChannelsResult> {
  return postJson(`${i.baseUrl}/content/publish/render-channels`, i.apiKey, { sessionId: i.sessionId });
}

export async function abortSession({ baseUrl, apiKey, sessionId, reason }: {
  baseUrl: string; apiKey: string; sessionId: string; reason?: string;
}): Promise<{ aborted: boolean }> {
  try {
    await postJson<{ aborted: boolean }>(`${baseUrl}/content/publish/abort`, apiKey, { sessionId, reason });
    return { aborted: true };
  } catch {
    // Best-effort — even if the server is unreachable, the GC reaper will pick this up.
    return { aborted: false };
  }
}

export async function fetchRemoteHashes({ baseUrl, apiKey }: { baseUrl: string; apiKey?: string }): Promise<{ hashes: Record<string, string>; pipelineToken: string | null }> {
  // srv-qa gates /content/hashes behind contentAuthMiddleware (unlike prod srv,
  // where it's public-read). Send the bearer when we have one — harmless on the
  // public prod route, required on QA or delta detection 401s.
  const res = await fetch(`${baseUrl}/content/hashes`, apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : undefined);
  if (!res.ok) {
    if (res.status === 503) return { hashes: {}, pipelineToken: null };
    const err: any = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const hashes = await res.json() as Record<string, string>;
  // `res.headers?.get` — the X-Pipeline-Token header is optional, and some
  // callers/mocks supply a Response without a `headers` object; treat a missing
  // header as "no token" (null) rather than throwing.
  const pipelineToken = res.headers?.get('x-pipeline-token') ?? null;
  return { hashes, pipelineToken };
}

/**
 * Fetch the server's per-slug SOURCE markdown SHA-256 map (PR #591).
 * `/content/source-hashes` returns the same shape as `/content/hashes` but
 * keyed by sourceHash (markdown bytes) instead of contentHash (rendered HTML).
 * Slugs whose sourceHash is null (e.g. published before PR #591) are omitted
 * from the response — drift check skips those by design.
 *
 * Public-read on prod srv; srv-qa gates it behind contentAuthMiddleware, so pass
 * apiKey when publishing to QA.
 */
export async function fetchRemoteSourceHashes({ baseUrl, apiKey }: { baseUrl: string; apiKey?: string }): Promise<Record<string, string>> {
  const res = await fetch(`${baseUrl}/content/source-hashes`, apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : undefined);
  if (!res.ok) {
    if (res.status === 503) return {};
    if (res.status === 404) {
      // Endpoint not yet deployed on this server. Treat as empty (no source
      // hashes known) so the caller can fall back or report a clean state.
      return {};
    }
    const err: any = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<Record<string, string>>;
}

/**
 * Fetch the lowercased slugs of DELETED/INACTIVE tutorials (#2585 follow-up).
 * `/content/excluded-slugs` returns `{ slugs: string[] }`. The publisher uses
 * this to skip discovering/validating/quarantining retired tutorials.
 *
 * Public-read on prod srv; srv-qa gates it behind hashesAuth, so pass apiKey
 * when targeting QA. Fail-open: any non-OK status or error → empty Set, so a
 * not-yet-deployed endpoint never breaks a rebuild.
 */
export async function fetchExcludedSlugs({ baseUrl, apiKey }: { baseUrl: string; apiKey?: string }): Promise<Set<string>> {
  try {
    const res = await fetch(`${baseUrl}/content/excluded-slugs`, apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : undefined);
    if (!res.ok) return new Set();
    const body = (await res.json()) as { slugs?: string[] };
    return new Set((body.slugs || []).map(s => String(s).toLowerCase()));
  } catch {
    return new Set();
  }
}
