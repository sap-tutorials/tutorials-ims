// srv/lib/prompt-optimizer/input-guard.js
// Stage 1: Input bounds validation & secret/credential redaction (#3477).
// Reuses sanitization primitives from packages/core/memory-guardrails.js while
// redacting credentials/tokens rather than rejecting legitimate technical drafts.

import { MAX_PROMPT_LENGTH } from './constants.js';
import { sanitizeMemoryText } from '../memory/memory-guardrails.js';

const REDACTION_PATTERNS = [
  {
    id: 'pem_or_ssh_key',
    label: 'Private key / SSH key',
    re: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z0-9 ]*PRIVATE KEY-----|-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----|ssh-(?:rsa|ed25519|dss)\s+[A-Za-z0-9+/]{30,}/gi,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    id: 'jwt_token',
    label: 'JWT bearer token',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    id: 'platform_pat',
    label: 'Personal Access Token',
    re: /\bpat_[0-9a-f]{8}_[A-Za-z0-9_-]{24,}\b/gi,
    replacement: '[REDACTED_PAT]',
  },
  {
    id: 'github_token',
    label: 'GitHub token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    id: 'cloud_or_ai_key',
    label: 'Cloud / AI API key',
    re: /\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    id: 'auth_header',
    label: 'Authorization header secret',
    re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
    replacement: '$1 [REDACTED_TOKEN]',
  },
  {
    id: 'credentialed_uri',
    label: 'URI with embedded credentials',
    re: /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@([^\s]+)/gi,
    replacement: '$1[REDACTED_CREDENTIALS]@$2',
  },
  {
    id: 'btp_service_key_json',
    label: 'BTP service key secret field',
    re: /("(?:clientsecret|client_secret|verificationkey|binding_secret)"\s*:\s*)"[^"]*"/gi,
    replacement: '$1"[REDACTED_SECRET]"',
  },
  {
    id: 'secret_assignment',
    label: 'Inline password/secret assignment',
    re: /\b(password|passwd|pwd|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|auth[_-]?token|secret[_-]?key)(\s*[:=]\s*["']?)[^\s"']{6,}(["']?)/gi,
    replacement: '$1$2[REDACTED_SECRET]$3',
  },
  {
    id: 'internal_sap_host',
    label: 'Internal SAP corporate host',
    re: /\b[a-z0-9.-]+\.(?:sap\.corp|wdf\.sap\.corp|global\.corp\.sap)\b/gi,
    replacement: '{{SAP_SYSTEM_HOST}}',
  },
];

/**
 * Validate and sanitize a raw prompt input.
 * Preserves multi-line structure (unlike single-line memory sanitization) while
 * stripping control/format chars via NFKC and redacting secrets/credentials.
 *
 * @param {string} rawPrompt
 * @returns {{ ok: boolean, error?: string, sanitizedPrompt: string, redactions: Array<{ id: string, label: string, count: number }> }}
 */
export function guardPromptInput(rawPrompt) {
  if (typeof rawPrompt !== 'string') {
    return { ok: false, error: 'Prompt must be a non-empty string.', sanitizedPrompt: '', redactions: [] };
  }

  // Normalize line by line so we keep user newlines/paragraphs while stripping invisible/control chars
  const normalizedLines = rawPrompt
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      // Preserve leading indentation for code blocks while cleaning control/format chars
      const leading = line.match(/^\s*/)?.[0] ?? '';
      const rest = line.slice(leading.length);
      if (!rest) return '';
      return leading + sanitizeMemoryText(rest);
    });

  let text = normalizedLines.join('\n').trim();
  if (!text) {
    return { ok: false, error: 'Prompt cannot be empty.', sanitizedPrompt: '', redactions: [] };
  }
  if (text.length > MAX_PROMPT_LENGTH) {
    return {
      ok: false,
      error: `Prompt exceeds maximum length of ${MAX_PROMPT_LENGTH} characters (got ${text.length}).`,
      sanitizedPrompt: '',
      redactions: [],
    };
  }

  const redactions = [];
  for (const rule of REDACTION_PATTERNS) {
    rule.re.lastIndex = 0;
    let count = 0;
    text = text.replace(rule.re, (...args) => {
      count += 1;
      // Handle backreference replacements cleanly
      if (rule.replacement.includes('$')) {
        return rule.replacement.replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? '');
      }
      return rule.replacement;
    });
    if (count > 0) {
      redactions.push({ id: rule.id, label: rule.label, count });
    }
  }

  return { ok: true, sanitizedPrompt: text, redactions };
}
