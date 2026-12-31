// srv/lib/prompt-optimizer/input-guard.js
// Stage 1: Input bounds validation & secret/credential redaction (#3477).
// Applies identically to both the raw prompt AND all free-text fields inside
// the optional 4-step Joule Studio Wizard specification.

import { createRequire } from 'node:module';
import { MAX_PROMPT_LENGTH } from './constants.js';
import { sanitizeMemoryText } from '../memory/memory-guardrails.js';

const _require = createRequire(import.meta.url);
let _nativeCache; // undefined = unloaded, null = unavailable, object = loaded addon
let _nativeLoader = () => _require('@sap-tutorials/cap-native');

function getNativeSecretRedactor() {
  if (process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true') return null;
  if (_nativeCache !== undefined) return _nativeCache;
  try {
    const mod = _nativeLoader();
    _nativeCache = mod && typeof mod.redactSecrets === 'function' ? mod : null;
  } catch {
    _nativeCache = null;
  }
  return _nativeCache;
}

export function _setNativeSecretRedactorLoaderForTest(loader = null) {
  _nativeCache = undefined;
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require('@sap-tutorials/cap-native');
}

export function _isNativeSecretRedactorActiveForTest() {
  return getNativeSecretRedactor() !== null;
}

export const MAX_JOULE_WIZARD_JSON_LENGTH = 12000;
const MAX_WIZARD_SHORT_FIELD = 240;
const MAX_WIZARD_LONG_FIELD = 1200;
const MAX_WIZARD_ARRAY_ITEMS = 10;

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

function mergeRedactions(target, additions) {
  const byId = new Map(target.map((r) => [r.id, { ...r }]));
  for (const a of additions || []) {
    const existing = byId.get(a.id);
    if (existing) existing.count += a.count;
    else byId.set(a.id, { ...a });
  }
  return [...byId.values()];
}

/**
 * Clean control/format chars and redact secrets/credentials from any text block.
 */
export function redactSecretsFromText(rawText) {
  if (typeof rawText !== 'string' || !rawText) {
    return { text: '', redactions: [] };
  }

  // Fast single-pass native Rust secret redactor (cap-native >= 0.2.0):
  // replaces per-line sanitizeMemoryText + 10 JS regex passes with one N-API call.
  const native = getNativeSecretRedactor();
  if (native) {
    try {
      const res = native.redactSecrets(rawText, {
        checkHighEntropy: true,
        checkPaymentCards: true,
        preserveIndentation: true,
      });
      const candidateText = res?.text ?? res?.redacted ?? res?.sanitized;
      if (typeof candidateText === 'string') {
        const rawRedactions = Array.isArray(res.redactions) ? res.redactions : [];
        const redactions = rawRedactions.map((r) => ({
          id: r.id ?? r.ruleId ?? 'secret',
          label: r.label ?? r.id ?? r.ruleId ?? 'Secret',
          count: Number.isFinite(r.count) ? r.count : 1,
        }));
        return { text: candidateText.trim(), redactions };
      }
    } catch {
      // Fall back cleanly to JS per-line sanitization + regex redaction
    }
  }

  const normalizedLines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const leading = line.match(/^\s*/)?.[0] ?? '';
      const rest = line.slice(leading.length);
      if (!rest) return '';
      return leading + sanitizeMemoryText(rest);
    });

  let text = normalizedLines.join('\n').trim();
  const redactions = [];
  for (const rule of REDACTION_PATTERNS) {
    rule.re.lastIndex = 0;
    let count = 0;
    text = text.replace(rule.re, (...args) => {
      count += 1;
      if (rule.replacement.includes('$')) {
        return rule.replacement.replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? '');
      }
      return rule.replacement;
    });
    if (count > 0) {
      redactions.push({ id: rule.id, label: rule.label, count });
    }
  }
  return { text, redactions };
}

/**
 * Validate and sanitize a raw prompt input (1..8,000 chars).
 */
export function guardPromptInput(rawPrompt) {
  if (typeof rawPrompt !== 'string') {
    return { ok: false, error: 'Prompt must be a non-empty string.', sanitizedPrompt: '', redactions: [] };
  }

  // Enforce raw length cap before regex processing
  const trimmedRaw = rawPrompt.trim();
  if (!trimmedRaw) {
    return { ok: false, error: 'Prompt cannot be empty.', sanitizedPrompt: '', redactions: [] };
  }
  if (trimmedRaw.length > MAX_PROMPT_LENGTH) {
    return {
      ok: false,
      error: `Prompt exceeds maximum length of ${MAX_PROMPT_LENGTH} characters (got ${trimmedRaw.length}).`,
      sanitizedPrompt: '',
      redactions: [],
    };
  }

  const { text, redactions } = redactSecretsFromText(trimmedRaw);
  if (!text) {
    return { ok: false, error: 'Prompt cannot be empty.', sanitizedPrompt: '', redactions: [] };
  }

  return { ok: true, sanitizedPrompt: text, redactions };
}

/**
 * Validate size bounds and redact secrets across EVERY free-text field and array
 * inside an optional Joule Studio Wizard payload (JSON string or object).
 */
export function guardJouleWizardInput(rawWizard) {
  if (rawWizard == null || rawWizard === '') {
    return { ok: true, sanitizedWizard: null, redactions: [] };
  }

  let parsed = rawWizard;
  if (typeof rawWizard === 'string') {
    if (rawWizard.length > MAX_JOULE_WIZARD_JSON_LENGTH) {
      return {
        ok: false,
        error: `Joule Studio wizard payload exceeds maximum length of ${MAX_JOULE_WIZARD_JSON_LENGTH} characters.`,
        sanitizedWizard: null,
        redactions: [],
      };
    }
    try {
      parsed = JSON.parse(rawWizard);
    } catch {
      return {
        ok: false,
        error: 'jouleWizardJson must be valid JSON.',
        sanitizedWizard: null,
        redactions: [],
      };
    }
  } else if (typeof rawWizard === 'object') {
    const serializedLen = JSON.stringify(rawWizard).length;
    if (serializedLen > MAX_JOULE_WIZARD_JSON_LENGTH) {
      return {
        ok: false,
        error: `Joule Studio wizard payload exceeds maximum size of ${MAX_JOULE_WIZARD_JSON_LENGTH} characters.`,
        sanitizedWizard: null,
        redactions: [],
      };
    }
  } else {
    return { ok: true, sanitizedWizard: null, redactions: [] };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: true, sanitizedWizard: null, redactions: [] };
  }

  let allRedactions = [];
  const cleanStr = (val, maxLen) => {
    if (typeof val !== 'string') return undefined;
    const { text, redactions } = redactSecretsFromText(val.slice(0, maxLen));
    if (redactions.length > 0) allRedactions = mergeRedactions(allRedactions, redactions);
    return text;
  };
  const cleanArr = (val, maxItemLen) => {
    if (Array.isArray(val)) {
      return val
        .slice(0, MAX_WIZARD_ARRAY_ITEMS)
        .map((x) => cleanStr(String(x ?? ''), maxItemLen))
        .filter(Boolean);
    }
    if (typeof val === 'string' && val.trim()) {
      return val
        .split(/\r?\n|;/)
        .slice(0, MAX_WIZARD_ARRAY_ITEMS)
        .map((x) => cleanStr(x.replace(/^[-*•\d.)\s]+/, ''), maxItemLen))
        .filter(Boolean);
    }
    return undefined;
  };

  const sanitizedWizard = {
    solutionType: typeof parsed.solutionType === 'string' ? parsed.solutionType.trim() : undefined,
    solutionName: cleanStr(parsed.solutionName, MAX_WIZARD_SHORT_FIELD),
    identifier: cleanStr(parsed.identifier, 64),
    businessOutcome: cleanStr(parsed.businessOutcome, MAX_WIZARD_LONG_FIELD),
    referenceDomain: cleanStr(parsed.referenceDomain, MAX_WIZARD_SHORT_FIELD),
    targetPersona: cleanStr(parsed.targetPersona, MAX_WIZARD_SHORT_FIELD),
    standardAgentName: cleanStr(parsed.standardAgentName, MAX_WIZARD_SHORT_FIELD),
    positiveTriggers: cleanArr(parsed.positiveTriggers, MAX_WIZARD_SHORT_FIELD),
    negativeIntents: cleanArr(parsed.negativeIntents, MAX_WIZARD_SHORT_FIELD),
    tools: cleanArr(parsed.tools, MAX_WIZARD_SHORT_FIELD),
    groundingSource: cleanStr(parsed.groundingSource, 120),
    authMode: typeof parsed.authMode === 'string' ? parsed.authMode.trim() : undefined,
    destinationVar: cleanStr(parsed.destinationVar, 120),
    requireInputValidation: parsed.requireInputValidation,
    hitlEnabled: parsed.hitlEnabled,
    hitlThreshold: cleanStr(parsed.hitlThreshold, 120),
    prePostHooks: cleanStr(parsed.prePostHooks, MAX_WIZARD_LONG_FIELD),
    outputFormat: cleanStr(parsed.outputFormat, MAX_WIZARD_LONG_FIELD),
  };

  return { ok: true, sanitizedWizard, redactions: allRedactions };
}

export { mergeRedactions };
