import type { PlaygroundMode, RuntimeMode, SourceFile } from '../types/platform';

export const MAX_SAFE_SHARE_URL_LEN = 8000;
export const MAX_DECOMPRESSED_SHARE_BYTES = 1024 * 1024; // 1 MiB decompression bomb cap

export interface SharedWorkspacePayload {
  v: 1;
  runtime?: RuntimeMode;
  mode?: PlaygroundMode;
  title?: string;
  active?: string;
  request?: string;
  command?: string;
  persona?: string;
  files: SourceFile[];
}

export type ShareableWorkspacePayload = SharedWorkspacePayload;

async function readStreamWithByteCap(
  readable: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel('Decompressed share payload exceeded 1 MiB safety cap');
        } catch {
          // Ignore cancel errors on closed/aborted stream
        }
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export interface ShareHashResult {
  hash: string;
  fullUrl: string;
  length: number;
  exceedsSafeLimit: boolean;
  warning?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function isValidPlaygroundMode(val: unknown): val is PlaygroundMode {
  return val === 'standard' || val === 'notebook' || val === 'terminal' || val === 'repl';
}

export function inferRuntimeFromFiles(files: SourceFile[]): RuntimeMode {
  const names = files.map((f) => f.name.toLowerCase());
  const hasCds = names.some((n) => n.endsWith('.cds'));
  const hasPy = names.some((n) => n.endsWith('.py') || n.endsWith('.ipynb'));
  const hasMta = names.some((n) => n.endsWith('mta.yaml') || n.endsWith('xs-app.json'));
  if (hasMta && hasCds && hasPy) return 'mesh';
  if (hasMta && !hasCds && !hasPy) return 'platform';
  if (hasPy && !hasCds) return 'python';
  return 'cap';
}

export async function encodeWorkspaceToHash(
  files: SourceFile[],
  options?: {
    runtime?: RuntimeMode;
    mode?: PlaygroundMode;
    active?: string;
    title?: string;
    request?: string;
    command?: string;
    persona?: string;
    forceUncompressed?: boolean;
  }
): Promise<string> {
  const payload: SharedWorkspacePayload = {
    v: 1,
    ...(options?.runtime ? { runtime: options.runtime } : {}),
    ...(options?.mode ? { mode: options.mode } : {}),
    ...(options?.title ? { title: options.title } : {}),
    ...(options?.active ? { active: options.active } : {}),
    ...(options?.request ? { request: options.request } : {}),
    ...(options?.command ? { command: options.command } : {}),
    ...(options?.persona ? { persona: options.persona } : {}),
    files,
  };
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (!options?.forceUncompressed && typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    void writer.write(rawBytes as unknown as BufferSource).catch(() => {});
    void writer.close().catch(() => {});
    const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    return `ws=z.${bytesToBase64Url(compressed)}`;
  }

  return `ws=u.${bytesToBase64Url(rawBytes)}`;
}

export async function encodeWorkspaceToShareUrl(
  files: SourceFile[],
  options?: {
    runtime?: RuntimeMode;
    mode?: PlaygroundMode;
    active?: string;
    title?: string;
    request?: string;
    command?: string;
    persona?: string;
    baseUrl?: string;
  }
): Promise<ShareHashResult> {
  const hash = await encodeWorkspaceToHash(files, options);
  const fullUrl = `${options?.baseUrl ?? ''}#${hash}`;
  const length = fullUrl.length;
  const exceedsSafeLimit = length > MAX_SAFE_SHARE_URL_LEN;
  return {
    hash,
    fullUrl,
    length,
    exceedsSafeLimit,
    warning: exceedsSafeLimit
      ? `Share URL is ${length.toLocaleString()} chars (exceeds ${MAX_SAFE_SHARE_URL_LEN.toLocaleString()}-char safe limit). Consider exporting as a project .zip instead.`
      : undefined,
  };
}

export async function decodeWorkspaceFromHash(
  hash: string
): Promise<{
  runtime: RuntimeMode;
  mode?: PlaygroundMode;
  files: SourceFile[];
  active?: string;
  title?: string;
  request?: string;
  command?: string;
  persona?: string;
} | null> {
  const clean = hash.replace(/^#/, '');
  const params = new URLSearchParams(clean);
  const token = params.get('ws');
  if (!token) return null;

  try {
    let jsonBytes: Uint8Array;
    if (token.startsWith('z.') && typeof DecompressionStream === 'function') {
      const compressed = base64UrlToBytes(token.slice(2));
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      void writer.write(compressed as unknown as BufferSource).catch(() => {});
      void writer.close().catch(() => {});
      const decompressed = await readStreamWithByteCap(ds.readable, MAX_DECOMPRESSED_SHARE_BYTES);
      if (!decompressed) return null;
      jsonBytes = decompressed;
    } else if (token.startsWith('u.')) {
      jsonBytes = base64UrlToBytes(token.slice(2));
      if (jsonBytes.byteLength > MAX_DECOMPRESSED_SHARE_BYTES) {
        return null;
      }
    } else {
      return null;
    }

    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes)) as SharedWorkspacePayload;
    if (parsed.v !== 1 || !Array.isArray(parsed.files) || parsed.files.length === 0) {
      return null;
    }
    const validFiles = parsed.files.filter(
      (f): f is SourceFile =>
        Boolean(f) && typeof f.name === 'string' && f.name.trim().length > 0 && typeof f.content === 'string'
    );
    if (validFiles.length === 0) return null;

    const validRuntime: RuntimeMode =
      parsed.runtime === 'cap' ||
      parsed.runtime === 'python' ||
      parsed.runtime === 'platform' ||
      parsed.runtime === 'mesh'
        ? parsed.runtime
        : inferRuntimeFromFiles(validFiles);

    const validMode = isValidPlaygroundMode(parsed.mode) ? parsed.mode : undefined;
    const validRequest =
      typeof parsed.request === 'string' && parsed.request.trim().length > 0
        ? parsed.request.trim()
        : undefined;
    const validCommand =
      typeof parsed.command === 'string' && parsed.command.trim().length > 0
        ? parsed.command.trim()
        : undefined;
    const validPersona =
      typeof parsed.persona === 'string' && parsed.persona.trim().length > 0
        ? parsed.persona.trim()
        : undefined;

    return {
      runtime: validRuntime,
      ...(validMode ? { mode: validMode } : {}),
      files: validFiles,
      active: parsed.active,
      title: parsed.title,
      ...(validRequest ? { request: validRequest } : {}),
      ...(validCommand ? { command: validCommand } : {}),
      ...(validPersona ? { persona: validPersona } : {}),
    };
  } catch {
    return null;
  }
}
