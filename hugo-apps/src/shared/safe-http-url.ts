// Shared HTTP(S) URL scheme & structure guard for Vue islands (#3613).
// Returns the trimmed URL string only when it parses as a well-formed http(s)
// URL without credentials, backslashes, or ASCII control characters.

const MAX_URL_LENGTH = 2048;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BACKSLASH_RE = /[\u0000-\u001f\u007f\\]/;

export function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return undefined;
  if (CONTROL_OR_BACKSLASH_RE.test(raw)) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (!parsed.hostname || parsed.username || parsed.password) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}
