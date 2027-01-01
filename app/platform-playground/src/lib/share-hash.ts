import type { PlaygroundMode, RuntimeMode, SourceFile } from '../types/platform';

export const MAX_SAFE_SHARE_URL_LEN = 8000;

export interface SharedWorkspacePayload {
  v: 1;
  runtime?: RuntimeMode;
  mode?: PlaygroundMode;
  title?: string;
  active?: string;
  files: SourceFile[];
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
    forceUncompressed?: boolean;
  }
): Promise<string> {
  const payload: SharedWorkspacePayload = {
    v: 1,
    ...(options?.runtime ? { runtime: options.runtime } : {}),
    ...(options?.mode ? { mode: options.mode } : {}),
    ...(options?.title ? { title: options.title } : {}),
    ...(options?.active ? { active: options.active } : {}),
    files,
  };
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (!options?.forceUncompressed && typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    void writer.write(rawBytes as unknown as BufferSource);
    void writer.close();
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
      void writer.write(compressed as unknown as BufferSource);
      void writer.close();
      jsonBytes = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    } else if (token.startsWith('u.')) {
      jsonBytes = base64UrlToBytes(token.slice(2));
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

    return {
      runtime: validRuntime,
      ...(validMode ? { mode: validMode } : {}),
      files: validFiles,
      active: parsed.active,
      title: parsed.title,
    };
  } catch {
    return null;
  }
}
