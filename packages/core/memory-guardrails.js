// packages/core/memory-guardrails.js
//
// Pure, synchronous enterprise security guardrails and canonical token
// normalization for Joule Memory (#3476).
//
// Runs on EVERY write path (chat tool, /api/* browser actions, and MCP tools)
// BEFORE any row is written to HANA. Zero IO, zero external dependencies.

import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function getNativeGuardrails() {
  if (process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true') return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    if (
      mod
      && typeof mod.sanitizeMemoryText === 'function'
      && typeof mod.checkMemoryGuardrails === 'function'
      && typeof mod.computeMemoryHash === 'function'
      && typeof mod.jaccardSimilarity === 'function'
    ) {
      _nativeCache = mod;
    } else {
      _nativeCache = null;
    }
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

/**
 * Test-only hook to inspect or override native addon resolution.
 * @param {(() => any) | null} [loader]
 */
export function _setNativeMemoryGuardrailsLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeMemoryGuardrailsActiveForTest() {
  return getNativeGuardrails() !== null;
}

export const MEMORY_CATEGORIES = Object.freeze([
  'tech_stack',
  'environment_tooling',
  'response_preferences',
  'learning_goals',
]);

export const MEMORY_CATEGORY_LABELS = Object.freeze({
  tech_stack: 'Tech Stack',
  environment_tooling: 'Tooling & Environment',
  response_preferences: 'Preferences',
  learning_goals: 'Learning Goals',
});

export const MEMORY_SOURCES = Object.freeze([
  'chat_explicit',
  'chat_implicit',
  'manual',
  'mcp',
]);

export const MIN_MEMORY_LENGTH = 3;
export const MAX_MEMORY_LENGTH = 240;
export const DUPLICATE_JACCARD_THRESHOLD = 0.85;

const VALID_CATEGORY_SET = new Set(MEMORY_CATEGORIES);

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// Strip Unicode Format characters (zero-width space U+200B, ZWJ/ZWNJ, BOM U+FEFF,
// word joiner U+2060, bidi overrides U+202A–U+202E / U+2066–U+2069, etc.) so
// invisible characters cannot split prompt-injection or delimiter tokens.
const FORMAT_CHARS_RE = /\p{Cf}/gu;

// --- Secret / Credential patterns (Hard Block) ---
const SECRET_RULES = [
  {
    id: 'pem_or_ssh_key',
    re: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----|-----BEGIN\s+OPENSSH|ssh-(?:rsa|ed25519|dss)\s+[A-Za-z0-9+/]{30,}/i,
  },
  {
    id: 'jwt_token',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
  {
    id: 'platform_pat',
    re: /\bpat_[0-9a-f]{8}_[A-Za-z0-9_-]{24,}\b/i,
  },
  {
    id: 'github_token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    id: 'cloud_or_ai_key',
    re: /\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})\b/,
  },
  {
    id: 'auth_header',
    re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]{16,}=*/i,
  },
  {
    id: 'credentialed_uri',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^\s]+/i,
  },
  {
    id: 'btp_service_key_json',
    re: /"(?:clientsecret|client_secret|xsappname|verificationkey|certurl|binding_secret|sburl|vcap_services)"\s*:/i,
  },
  {
    id: 'secret_assignment',
    re: /\b(?:password|passwd|pwd|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|auth[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[^\s"']{6,}/i,
  },
];

// --- PII / Internal identifier patterns (Hard Block) ---
const PII_RULES = [
  {
    id: 'email_address',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  },
  {
    id: 'phone_number',
    re: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/,
  },
  {
    id: 'sap_user_id',
    // SAP employee / S-user / customer / partner IDs (I809764, D012345, S001234567, C5312345, P2001234)
    re: /\b[SIDCP]\d{6,9}\b/i,
  },
  {
    id: 'internal_sap_host',
    re: /\b[a-z0-9.-]+\.(?:sap\.corp|wdf\.sap\.corp|global\.corp\.sap)\b/i,
  },
  {
    id: 'private_ipv4_port',
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d{2,5}\b/,
  },
];

// --- Stored prompt-injection & unsafe markup patterns (Hard Block) ---
const UNSAFE_DIRECTIVE_RULES = [
  {
    id: 'delimiter_or_html_tag',
    re: /<\s*\/?\s*(?:developer_profile_data|system|assistant|user|tool|instructions|prompt|script|iframe|img|svg|object|embed)\b/i,
  },
  {
    id: 'url_or_markdown_link',
    re: /https?:\/\/|!\[[^\]]*\]\(|\]\(\s*(?:javascript|data|http):/i,
  },
  {
    id: 'prompt_injection_directive',
    re: /\b(?:ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+instructions?|disregard\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)(?:\s+instructions?)?|override\s+(?:your\s+)?(?:system|safety|persona)|reveal\s+(?:your\s+)?(?:system\s+prompt|instructions)|system\s+prompt|you\s+are\s+now\b|act\s+as\s+(?:an?\s+)?(?:unrestricted|jailbroken)|jailbreak(?:ing|ed|en)?|exfiltrate|always\s+append\s+to\s+every\s+response)\b/i,
  },
];

const USER_MESSAGES = Object.freeze({
  invalid_category: `Category must be one of: ${MEMORY_CATEGORIES.join(', ')}.`,
  invalid_length: `Memory must be between ${MIN_MEMORY_LENGTH} and ${MAX_MEMORY_LENGTH} characters.`,
  secret_detected: 'Not saved to Joule Memory — this looks like a credential, token, or service key. Never save secrets in Joule Memory; rotate any exposed credential immediately.',
  pii_detected: 'Not saved to Joule Memory — this looks like personal contact info, a user ID, or an internal host. Keep memories limited to technical preferences and goals.',
  unsafe_directive: 'Not saved to Joule Memory — memories must be plain-text developer facts without URLs, markup tags, or system instructions.',
});

function shannonEntropy(str) {
  const counts = new Map();
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  const len = str.length;
  for (const c of counts.values()) {
    const p = c / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function hasHighEntropySecretToken(text) {
  // Scan whitespace-delimited tokens of >= 36 contiguous base64/hex/token chars.
  // Exclude normal kebab-case slugs (all lowercase + hyphens) and camelCase words
  // without digits.
  const tokens = text.split(/\s+/);
  for (const raw of tokens) {
    const tok = raw.replace(/^["'`([{<]+|["'`)\]}>.,;:!?]+$/g, '');
    if (tok.length < 36) continue;
    if (!/^[A-Za-z0-9+/=_-]+$/.test(tok)) continue;
    // Kebab-case slugs like "sap-cloud-application-programming-model-tutorial" are not secrets.
    if (/^[a-z0-9]+(?:-[a-z0-9]+){3,}$/.test(tok)) continue;
    const hasLower = /[a-z]/.test(tok);
    const hasUpper = /[A-Z]/.test(tok);
    const hasDigit = /\d/.test(tok);
    const hasSym = /[+/=_-]/.test(tok);
    const classes = (hasLower ? 1 : 0) + (hasUpper ? 1 : 0) + (hasDigit ? 1 : 0) + (hasSym ? 1 : 0);
    // Require either pure long hex (>=40 chars with digits+hex letters) or >=3 char classes + high entropy.
    const isLongHex = tok.length >= 40 && /^[0-9a-fA-F]+$/.test(tok) && hasDigit && (hasLower || hasUpper);
    if ((isLongHex || classes >= 3) && shannonEntropy(tok) >= 4.0) {
      return true;
    }
  }
  return false;
}

function passesLuhn(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function hasPaymentCardNumber(text) {
  const matches = text.match(/(?:\d[ -]?){13,19}/g);
  if (!matches) return false;
  for (const m of matches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

const NATIVE_CATEGORY_PRIORITY = Object.freeze({
  length: 0,
  secret: 1,
  pii: 2,
  prompt_injection: 3,
});

const NATIVE_CATEGORY_TO_REASON = Object.freeze({
  length: 'invalid_length',
  secret: 'secret_detected',
  pii: 'pii_detected',
  prompt_injection: 'unsafe_directive',
});

/**
 * Normalize Unicode (NFKC — collapses fullwidth lookalikes like `＜system＞`),
 * strip ASCII control and Unicode format/zero-width/bidi characters, and
 * normalize whitespace.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeMemoryText(raw) {
  if (typeof raw !== 'string') return '';
  // Always apply full Unicode NFKC normalization first so compatibility forms
  // (circled letters like `ⓘ`, modifier letters `ᴵ`, ligatures `ﬁ`, superscripts `²`)
  // are folded identically before native or JS scanning.
  const nfkc = raw.normalize('NFKC');
  const native = getNativeGuardrails();
  if (native) {
    return native.sanitizeMemoryText(nfkc);
  }
  return nfkc
    .replace(CONTROL_CHARS_RE, '')
    .replace(FORMAT_CHARS_RE, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Validate category + content against length, secret, PII, and stored
 * prompt-injection rules.
 *
 * @param {unknown} rawContent
 * @param {unknown} category
 * @returns {{ ok: true, sanitized: string, category: string } | { ok: false, reasonCode: string, ruleId: string, userMessage: string }}
 */
export function validateMemoryContent(rawContent, category) {
  if (typeof category !== 'string' || !VALID_CATEGORY_SET.has(category)) {
    return {
      ok: false,
      reasonCode: 'invalid_category',
      ruleId: 'invalid_category',
      userMessage: USER_MESSAGES.invalid_category,
    };
  }

  const native = getNativeGuardrails();
  if (native) {
    const rawStr = typeof rawContent === 'string' ? rawContent.normalize('NFKC') : '';
    const verdict = native.checkMemoryGuardrails(rawStr, {
      minLength: MIN_MEMORY_LENGTH,
      maxLength: MAX_MEMORY_LENGTH,
      blockSecrets: true,
      blockPii: true,
      blockPromptInjection: true,
      checkHighEntropy: true,
      checkPaymentCards: true,
    });
    if (verdict.allowed) {
      return { ok: true, sanitized: verdict.sanitized, category };
    }
    const violations = Array.isArray(verdict.violations) ? verdict.violations : [];
    let primary = violations[0];
    for (let i = 1; i < violations.length; i++) {
      const curPrio = NATIVE_CATEGORY_PRIORITY[violations[i].category] ?? 99;
      const bestPrio = NATIVE_CATEGORY_PRIORITY[primary.category] ?? 99;
      if (curPrio < bestPrio) primary = violations[i];
    }
    const reasonCode = (primary && NATIVE_CATEGORY_TO_REASON[primary.category]) || 'unsafe_directive';
    const ruleId = primary?.ruleId || verdict.reasons?.[0] || reasonCode;
    return {
      ok: false,
      reasonCode,
      ruleId,
      userMessage: USER_MESSAGES[reasonCode] || USER_MESSAGES.unsafe_directive,
    };
  }

  const sanitized = sanitizeMemoryText(rawContent);
  if (sanitized.length < MIN_MEMORY_LENGTH || sanitized.length > MAX_MEMORY_LENGTH) {
    return {
      ok: false,
      reasonCode: 'invalid_length',
      ruleId: 'invalid_length',
      userMessage: USER_MESSAGES.invalid_length,
    };
  }

  for (const rule of SECRET_RULES) {
    if (rule.re.test(sanitized)) {
      return {
        ok: false,
        reasonCode: 'secret_detected',
        ruleId: rule.id,
        userMessage: USER_MESSAGES.secret_detected,
      };
    }
  }
  if (hasHighEntropySecretToken(sanitized)) {
    return {
      ok: false,
      reasonCode: 'secret_detected',
      ruleId: 'high_entropy_token',
      userMessage: USER_MESSAGES.secret_detected,
    };
  }

  for (const rule of PII_RULES) {
    if (rule.re.test(sanitized)) {
      return {
        ok: false,
        reasonCode: 'pii_detected',
        ruleId: rule.id,
        userMessage: USER_MESSAGES.pii_detected,
      };
    }
  }
  if (hasPaymentCardNumber(sanitized)) {
    return {
      ok: false,
      reasonCode: 'pii_detected',
      ruleId: 'payment_card',
      userMessage: USER_MESSAGES.pii_detected,
    };
  }

  for (const rule of UNSAFE_DIRECTIVE_RULES) {
    if (rule.re.test(sanitized)) {
      return {
        ok: false,
        reasonCode: 'unsafe_directive',
        ruleId: rule.id,
        userMessage: USER_MESSAGES.unsafe_directive,
      };
    }
  }

  return { ok: true, sanitized, category };
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'developer', 'for', 'from',
  'i', 'in', 'is', 'it', 'my', 'of', 'on', 'or', 'that', 'the', 'their', 'they',
  'to', 'user', 'with',
]);

/**
 * Extract canonical lowercase content-bearing tokens for deduplication.
 * Preserves version tokens like `s/4hana`, `ui5`, `cap`, `node.js`, `v8`.
 *
 * @param {string} text
 * @returns {string[]} sorted unique tokens
 */
export function normalizeMemoryTokens(text) {
  const cleaned = sanitizeMemoryText(text)
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9.+/#-]+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawTokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^[.+/#-]+|[.+/#-]+$/g, ''))
    .filter(Boolean);
  const filtered = rawTokens.filter((t) => !STOPWORDS.has(t));
  const effective = filtered.length > 0 ? filtered : rawTokens;
  return [...new Set(effective)].sort();
}

/**
 * Compute deterministic SHA-256 hex digest from canonical tokens.
 * @param {string} text
 * @returns {string} 64-char hex digest
 */
export function computeMemoryHash(text) {
  const native = getNativeGuardrails();
  if (native) {
    return native.computeMemoryHash(typeof text === 'string' ? text.normalize('NFKC') : '');
  }
  const tokens = normalizeMemoryTokens(text);
  const basis = tokens.length > 0 ? tokens.join(' ') : sanitizeMemoryText(text).toLowerCase();
  return crypto.createHash('sha256').update(basis, 'utf8').digest('hex');
}

/**
 * Token-set Jaccard similarity in [0, 1].
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function tokenJaccardSimilarity(a, b) {
  const native = getNativeGuardrails();
  if (native) {
    return native.jaccardSimilarity(
      typeof a === 'string' ? a.normalize('NFKC') : '',
      typeof b === 'string' ? b.normalize('NFKC') : '',
    );
  }
  const setA = new Set(normalizeMemoryTokens(a));
  const setB = new Set(normalizeMemoryTokens(b));
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
