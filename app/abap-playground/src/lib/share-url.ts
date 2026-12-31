import type { SourceFile } from '../types/playground';

export const MAX_SAFE_SHARE_URL_LEN = 8000;

interface SharedPayloadV1 {
  v: 1;
  title?: string;
  active?: string;
  files: SourceFile[];
}

export interface ShareUrlGuardResult {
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

export async function encodeWorkspaceToHash(
  files: SourceFile[],
  activeFile?: string,
  title?: string
): Promise<string> {
  const payload: SharedPayloadV1 = { v: 1, title, active: activeFile, files };
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (typeof CompressionStream === 'function') {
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
  activeFile?: string,
  title?: string,
  baseUrl = ''
): Promise<ShareUrlGuardResult> {
  const hash = await encodeWorkspaceToHash(files, activeFile, title);
  const fullUrl = `${baseUrl}#${hash}`;
  const length = fullUrl.length;
  const exceedsSafeLimit = length > MAX_SAFE_SHARE_URL_LEN;
  return {
    hash,
    fullUrl,
    length,
    exceedsSafeLimit,
    warning: exceedsSafeLimit
      ? `Share URL is ${length.toLocaleString()} chars (exceeds safe ${MAX_SAFE_SHARE_URL_LEN.toLocaleString()}-char limit). Some browsers/chats may truncate it — consider exporting as abapGit .zip instead.`
      : undefined,
  };
}

export async function decodeWorkspaceFromHash(
  hash: string
): Promise<{ files: SourceFile[]; active?: string; title?: string } | null> {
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

    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes)) as SharedPayloadV1;
    if (parsed.v !== 1 || !Array.isArray(parsed.files) || parsed.files.length === 0) {
      return null;
    }
    return { files: parsed.files, active: parsed.active, title: parsed.title };
  } catch {
    return null;
  }
}
