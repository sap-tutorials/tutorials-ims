// srv/lib/naming/naming-workbook-parser.js
//
// Parses the SAP Naming Center Excel (.xlsx) export into normalized
// NamingEntries and flattened NamingTermMappings rows (issue #3384).
//
// Works on both file paths and in-memory Buffers (used by both the CLI
// `scripts/seed-naming.cjs` and the AdminService `importNamingWorkbook`
// upload action).

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { slugify } from '../slug-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PATH = path.resolve(__dirname, '..', '..', '..', 'scripts', 'product-naming', 'registry.json');

// Common plain-English words or ultra-short generic tokens that must never
// trigger an automatic HIGH-confidence replacement on their own.
const PLAIN_ENGLISH_STOPWORDS = new Set([
  'build', 'connect', 'flow', 'graph', 'health', 'home', 'identity', 'index',
  'integration', 'intelligence', 'learn', 'link', 'links', 'list', 'logic',
  'mail', 'manage', 'manager', 'map', 'match', 'media', 'mesh', 'message',
  'mobile', 'model', 'monitor', 'monitoring', 'network', 'node', 'notes',
  'object', 'objects', 'open', 'operate', 'order', 'orders', 'page', 'pages',
  'partner', 'partners', 'path', 'paths', 'people', 'perform', 'performance',
  'plan', 'planning', 'platform', 'point', 'portal', 'power', 'process',
  'product', 'products', 'profile', 'project', 'projects', 'protect', 'pulse',
  'query', 'queue', 'quote', 'quotes', 'reach', 'read', 'record', 'records',
  'registry', 'release', 'report', 'reports', 'request', 'requests', 'resource',
  'resources', 'review', 'risk', 'role', 'roles', 'route', 'routes', 'rule',
  'rules', 'run', 'runtime', 'sales', 'sample', 'samples', 'scale', 'scan',
  'schedule', 'scheduler', 'schema', 'scope', 'screen', 'script', 'search',
  'secure', 'security', 'select', 'sense', 'server', 'service', 'services',
  'session', 'sessions', 'set', 'settings', 'share', 'shared', 'sheet', 'shell',
  'shift', 'shop', 'show', 'sign', 'signal', 'site', 'sites', 'skill', 'skills',
  'smart', 'social', 'software', 'solution', 'solutions', 'source', 'space',
  'spaces', 'spark', 'spend', 'sphere', 'spot', 'stage', 'standard', 'start',
  'state', 'status', 'step', 'steps', 'store', 'stream', 'studio', 'style',
  'suite', 'Sourcing', 'supply', 'support', 'survey', 'sync', 'system', 'systems',
  'table', 'tables', 'tag', 'tags', 'talent', 'target', 'task', 'tasks', 'tax',
  'team', 'teams', 'tech', 'template', 'templates', 'term', 'terms', 'test',
  'testing', 'text', 'theme', 'thread', 'time', 'times', 'tool', 'tools',
  'topic', 'topics', 'total', 'touch', 'trace', 'track', 'tracker', 'trade',
  'trading', 'train', 'training', 'transfer', 'transform', 'transit', 'travel',
  'trend', 'trust', 'type', 'types', 'unit', 'units', 'update', 'updates',
  'upgrade', 'upload', 'usage', 'user', 'users', 'utility', 'value', 'values',
  'vault', 'vector', 'vendor', 'Verify', 'version', 'video', 'videos', 'view',
  'views', 'virtual', 'vision', 'visit', 'voice', 'watch', 'wave', 'web',
  'wire', 'work', 'workflow', 'workflows', 'workplace', 'workspace', 'world',
  'zone', 'agent', 'agents', 'assistant', 'assistants', 'copilot', 'cloud',
  'data', 'database', 'developer', 'developers', 'edition', 'editions',
  'enterprise', 'environment', 'event', 'events', 'extension', 'extensions',
  'feature', 'features', 'foundation', 'framework', 'gateway', 'guide', 'hub',
]);

// Consulting / professional-service SKU prefixes that should not bloat the
// compact local SAGE bundle (they remain searchable via server lookupNaming).
const SERVICE_SKU_PREFIXES = [
  'accelerated implementation service',
  'activation service',
  'assessment service',
  'adoption service',
  'baseline activation service',
  'configuration service',
  'custom development service',
  'data migration service',
  'deployment service',
  'design service',
  'discovery service',
  'enablement service',
  'enhancement service',
  'enhanced operations service',
  'extension suite service',
  'health check service',
  'implementation service',
  'integration service for',
  'jump-start service',
  'landscape transformation service',
  'migration service',
  'new implementation service',
  'onboarding service',
  'operations service',
  'optimization service',
  'planning service',
  'preparation service',
  'quick-start service',
  'readiness check service',
  'remote delivery service',
  'replenishment service',
  'rollout service',
  'scoping service',
  'setup assistance service',
  'setup service',
  'solution activation service',
  'starter service',
  'strategic advisory service',
  'system conversion service',
  'technical operations service',
  'technical quality manager service',
  'testing service',
  'transition service',
  'upgrade service',
  'value adoption service',
  'verification service',
];

const DEV_CATEGORIES = new Set([
  'Technology Platform',
  'Analytics',
  'Data Management',
]);

const DEV_TYPES = new Set([
  'Technology',
  'AI Agent',
  'AI Assistant',
  'Internal tool / capability/ feature',
]);

const DEV_RELATIONSHIPS = new Set([
  'SAP technology',
  'SAP Technology',
  'SAP BTP',
  'SAP Business AI Platform',
  'SAP Business AI',
  'SAP HANA',
  'SAP Open Source',
  'SAP S/4HANA Cloud',
]);

const DEV_INDUSTRIES = new Set([
  'Enterprise Technology',
  'Application Development and Integration',
  'Intelligent Technologies',
  'In Memory Technology',
]);

const MONTH_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Normalize whitespace, non-breaking spaces, and smart quotes for consistent storage.
 */
export function cleanText(raw, maxLen = 5000) {
  if (raw == null) return null;
  const s = String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (!s) return null;
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Strip internal `https://brand.sap.com/naming-center/...` URLs from public-facing
 * definitions so public surfaces (/concepts/, glossary, Joule) never leak
 * corporate-only Naming Center links.
 */
export function sanitizePublicDefinition(raw, maxLen = 5000) {
  const cleaned = cleanText(raw, null);
  if (!cleaned) return null;
  const withoutBrandUrls = cleaned
    .replace(/\s*"https?:\/\/brand\.sap\.com\/[^"]*"/gi, '')
    .replace(/\s*\(https?:\/\/brand\.sap\.com\/[^)]*\)/gi, '')
    .replace(/\s*https?:\/\/brand\.sap\.com\/\S+/gi, '')
    // Drop internal editorial instructions starting with "Avoid using this term for marketing"
    .replace(/\n*Avoid using this term for marketing[^\n]*/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!withoutBrandUrls) return null;
  return maxLen && withoutBrandUrls.length > maxLen
    ? withoutBrandUrls.slice(0, maxLen)
    : withoutBrandUrls;
}

/**
 * Distill the first crisp sentence of a public definition for inline tooltips.
 */
export function deriveShortTooltip(publicDefinition, maxLen = 350) {
  if (!publicDefinition) return null;
  const firstPara = publicDefinition.split(/\n+/)[0].trim();
  if (!firstPara) return null;
  // Normalize "This names a/an ..." boilerplate into direct developer prose
  const streamlined = firstPara
    .replace(/^This names\s+(?:a|an|the)\s+/i, (m) => {
      const rest = firstPara.slice(m.length);
      return rest ? rest[0].toUpperCase() + rest.slice(1) : '';
    });
  const sentenceMatch = streamlined.match(/^(.+?[.!?])(?:\s|$)/);
  const candidate = (sentenceMatch ? sentenceMatch[1] : streamlined).trim();
  if (!candidate) return null;
  return candidate.length > maxLen ? `${candidate.slice(0, maxLen - 1).trim()}…` : candidate;
}

/**
 * Extract requestId and brandUrl from the cell value or HYPERLINK formula in Col C.
 */
export function parseBrandLinkCell(cellValue) {
  let rawFormula = '';
  if (cellValue && typeof cellValue === 'object') {
    rawFormula = String(cellValue.formula || cellValue.hyperlink || cellValue.text || cellValue.result || '');
  } else if (cellValue != null) {
    rawFormula = String(cellValue);
  }
  const urlMatch = rawFormula.match(/https?:\/\/brand\.sap\.com\/naming-center\/requests\/([^\s"')]+)/i);
  if (urlMatch) {
    return {
      requestId: urlMatch[1].trim(),
      brandUrl: `https://brand.sap.com/naming-center/requests/${urlMatch[1].trim()}`,
    };
  }
  return { requestId: null, brandUrl: null };
}

/**
 * Parse Naming Center date format e.g. "Apr. 16, 2026 09:44 PM" or "May 02, 2024 11:00 AM"
 */
export function parseApprovedDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const m = s.match(/^([A-Za-z]{3})\.?\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const month = MONTH_MAP[m[1].toLowerCase()];
  if (!month) return null;
  const day = String(m[2]).padStart(2, '0');
  const year = m[3];
  let hour = parseInt(m[4], 10);
  const minute = m[5];
  const ampm = m[6].toUpperCase();
  if (ampm === 'PM' && hour < 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;
  return `${year}-${month}-${day}T${String(hour).padStart(2, '0')}:${minute}:00.000Z`;
}

export function splitSemicolonList(raw, maxItemLen = 250) {
  if (!raw) return [];
  const seen = new Set();
  const out = [];
  for (const part of String(raw).split(';')) {
    const cleaned = part
      .replace(/\u00a0/g, ' ')
      .replace(/^[:\s]+|[:\s]+$/g, '')
      .trim();
    if (!cleaned) continue;
    const item = cleaned.length > maxItemLen ? cleaned.slice(0, maxItemLen) : cleaned;
    const lower = item.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(item);
    }
  }
  return out;
}

/**
 * Extract old product names from the Naming History column ("This name fully replaced X ...").
 */
export function extractReplacedNames(namingHistory, canonicalName) {
  if (!namingHistory) return [];
  const text = String(namingHistory).replace(/\u00a0/g, ' ');
  const results = [];
  const seen = new Set();
  const canonicalLower = String(canonicalName || '').trim().toLowerCase();

  // Pattern: "This name fully replace(d|s) <OldName> "https://..."" or ", <Date>" or "; <Date>"
  const rx = /fully\s+replace[ds]\s+([^\n\r".;]+?)(?=\s*"https?:|\s*"",|\s*,\s*(?:effective|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[\s-]+\d{4})|\s*;\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)|[.;]|$)/gi;
  let m;
  while ((m = rx.exec(text)) !== null) {
    let candidate = m[1]
      .replace(/^["'“”‘’\s]+|["'“”‘’\s,]+$/g, '')
      .trim();
    if (!candidate || candidate.length < 3 || candidate.length > 240) continue;
    if (/^(the|this|that|it|a|an)\b/i.test(candidate)) continue;
    const lower = candidate.toLowerCase();
    if (lower === canonicalLower || seen.has(lower)) continue;
    seen.add(lower);
    results.push(candidate);
  }
  return results;
}

/**
 * Classify whether a trigger term is safe for HIGH-confidence 1-click quick-fix
 * or requires CONTEXTUAL author judgment.
 */
export function classifyConfidence(term, kind) {
  const t = String(term || '').trim();
  if (!t || t.length < 2) return { confidence: 'CONTEXTUAL', caseSensitive: true };

  // Tranche renames are explicitly vetted
  if (kind === 'TRANCHE_RENAME') {
    return { confidence: 'HIGH', caseSensitive: false };
  }

  const lower = t.toLowerCase();
  if (PLAIN_ENGLISH_STOPWORDS.has(lower)) {
    return { confidence: 'CONTEXTUAL', caseSensitive: true };
  }

  // Single short token (<= 4 chars) without "SAP" (e.g. "MMT", "MAG", "DH", "SIS", "SBC")
  const words = t.split(/\s+/);
  if (words.length === 1) {
    if (t.length <= 3) {
      return { confidence: 'CONTEXTUAL', caseSensitive: true };
    }
    // Single all-caps acronym >= 4 chars (e.g. "SBAIP", "CSNIDR") is case-sensitive HIGH
    if (/^[A-Z0-9-]{4,}$/.test(t)) {
      return { confidence: 'HIGH', caseSensitive: true };
    }
    return { confidence: 'CONTEXTUAL', caseSensitive: true };
  }

  // Multi-word phrase starting with generic acronym + "for SAP..." (e.g. "NIS for SAP BTP")
  if (kind === 'INCORRECT_TERM' || kind === 'DEPRECATED_NAME') {
    return { confidence: 'HIGH', caseSensitive: false };
  }

  return { confidence: 'CONTEXTUAL', caseSensitive: false };
}

/**
 * Compute deterministic SHA-256 over the source-owned fields of a NamingEntry.
 */
export function computeNamingContentHash(sourceFields) {
  const normalized = {};
  for (const k of Object.keys(sourceFields).sort()) {
    let v = sourceFields[k];
    if (Array.isArray(v)) v = [...v].map((x) => (x == null ? '' : String(x)));
    else if (v === undefined) v = null;
    normalized[k] = v;
  }
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function generateUniqueSlug(canonicalName, requestId, seenSlugs, existingSlug) {
  if (existingSlug) {
    if (seenSlugs) seenSlugs.add(existingSlug);
    return existingSlug;
  }
  let base = slugify(canonicalName || requestId || 'naming-entry');
  if (!base || base === 'item') base = `naming-${String(requestId).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
  if (base.length > 180) base = base.slice(0, 180).replace(/-+$/, '');

  if (!seenSlugs || !seenSlugs.has(base)) {
    if (seenSlugs) seenSlugs.add(base);
    return base;
  }
  const reqSuffix = String(requestId || '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const withReq = reqSuffix ? `${base}-${reqSuffix}`.slice(0, 195) : `${base}-2`;
  if (!seenSlugs.has(withReq)) {
    seenSlugs.add(withReq);
    return withReq;
  }
  let n = 2;
  while (seenSlugs.has(`${base}-${n}`)) n++;
  const finalSlug = `${base}-${n}`;
  seenSlugs.add(finalSlug);
  return finalSlug;
}

/**
 * Determine if an entry belongs in the compact SAGE local bundle (~3k-5k entries)
 * vs. server-only lookup.
 */
export function shouldIncludeInLocalBundle({
  canonicalName,
  productCategory,
  nameType,
  relationships,
  industryLob,
  approvedAbbreviation,
  hasTrancheRule,
}) {
  if (hasTrancheRule) return true;
  const lowerName = String(canonicalName || '').toLowerCase();
  for (const prefix of SERVICE_SKU_PREFIXES) {
    if (lowerName.startsWith(prefix)) return false;
  }
  if (approvedAbbreviation) return true;
  if (DEV_CATEGORIES.has(productCategory)) return true;
  if (DEV_TYPES.has(nameType)) return true;
  if (Array.isArray(relationships) && relationships.some((r) => DEV_RELATIONSHIPS.has(r))) return true;
  if (industryLob && industryLob.split(';').some((i) => DEV_INDUSTRIES.has(i.trim()))) return true;
  return false;
}

/**
 * Load the curated 27 BAIP / "on SAP platform" entries from scripts/product-naming/registry.json.
 */
export function loadCuratedTrancheRegistry(registryPath = REGISTRY_PATH) {
  try {
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    return Array.isArray(raw?.entries) ? raw.entries : [];
  } catch {
    return [];
  }
}

/**
 * Build flattened NamingTermMappings for a single normalized NamingEntry.
 */
export function buildEntryMappings(entry, trancheEntriesForRow = []) {
  const mappings = [];
  const seenKey = new Set();
  const canonicalName = entry.canonicalName;
  const canonicalLower = canonicalName.toLowerCase();
  const firstMentionDefault = entry.approvedAbbreviation
    ? `${canonicalName} (${entry.approvedAbbreviation})`
    : canonicalName;

  function addMapping({
    term,
    kind,
    replacementText,
    firstMentionText = firstMentionDefault,
    confidence,
    caseSensitive,
    ruleSummary,
  }) {
    const cleanTerm = String(term || '').trim();
    if (!cleanTerm || cleanTerm.length > 250) return;
    const termLower = cleanTerm.toLowerCase();
    // Never map the exact canonical name as an error against itself (unless casing differs)
    if (kind !== 'CANONICAL_NAME' && kind !== 'APPROVED_ABBR' && cleanTerm === canonicalName) return;

    const dedupKey = `${kind}:${caseSensitive ? cleanTerm : termLower}`;
    if (seenKey.has(dedupKey)) return;
    seenKey.add(dedupKey);

    const autoClass = classifyConfidence(cleanTerm, kind);
    mappings.push({
      term: cleanTerm,
      termLower,
      kind,
      replacementText: (replacementText ?? canonicalName).slice(0, 250),
      firstMentionText: (firstMentionText ?? firstMentionDefault).slice(0, 300),
      confidence: confidence ?? autoClass.confidence,
      caseSensitive: caseSensitive ?? autoClass.caseSensitive,
      ruleSummary: String(ruleSummary || '').slice(0, 500),
    });
  }

  // 1) Curated Tranche 1 & 2 renames (highest priority)
  for (const t of trancheEntriesForRow) {
    if (t.oldName) {
      addMapping({
        term: t.oldName,
        kind: 'TRANCHE_RENAME',
        replacementText: t.newName || canonicalName,
        firstMentionText: t.firstMention || t.newName || canonicalName,
        confidence: 'HIGH',
        caseSensitive: false,
        ruleSummary: `Approved SAP naming update (${t.id}): replace "${t.oldName}" with "${t.newName || canonicalName}".`,
      });
    }
    if (Array.isArray(t.aliases)) {
      for (const alias of t.aliases) {
        addMapping({
          term: alias,
          kind: 'TRANCHE_RENAME',
          replacementText: t.newName || canonicalName,
          firstMentionText: t.firstMention || t.newName || canonicalName,
          confidence: 'HIGH',
          caseSensitive: false,
          ruleSummary: `Approved SAP naming update (${t.id}): replace "${alias}" with "${t.newName || canonicalName}".`,
        });
      }
    }
  }

  // 2) Historical renames ("This name fully replaced X")
  for (const oldName of entry.formerlyKnownAs || []) {
    if (oldName.toLowerCase() === canonicalLower) continue;
    addMapping({
      term: oldName,
      kind: 'DEPRECATED_NAME',
      replacementText: canonicalName,
      firstMentionText: firstMentionDefault,
      ruleSummary: `"${oldName}" was officially replaced by "${canonicalName}" (SAP Naming Center #${entry.requestId}).`,
    });
  }

  // 3) Incorrect Terms column (semicolon-separated)
  // Note: some rows embed "Approved Abbreviation: ..." inside Incorrect Terms by mistake; strip that suffix.
  const cleanedIncorrectRaw = String(entry.incorrectTermsRaw || '').replace(/\bApproved Abbreviation:.*$/i, '');
  for (const badTerm of splitSemicolonList(cleanedIncorrectRaw)) {
    // If the incorrect term is "SAP <Abbr>" and an approved abbreviation exists, suggest the abbreviation
    const isSapPlusAbbr = entry.approvedAbbreviation
      && badTerm.toLowerCase() === `sap ${entry.approvedAbbreviation.toLowerCase()}`;
    const replacement = isSapPlusAbbr ? entry.approvedAbbreviation : canonicalName;
    const ruleExplain = isSapPlusAbbr
      ? `Do not precede the abbreviation "${entry.approvedAbbreviation}" with "SAP". Use "${entry.approvedAbbreviation}" or "${canonicalName}".`
      : `Avoid unapproved term "${badTerm}". Use "${canonicalName}"${entry.approvedAbbreviation ? ` (or "${entry.approvedAbbreviation}" after first mention)` : ''}.`;

    addMapping({
      term: badTerm,
      kind: 'INCORRECT_TERM',
      replacementText: replacement,
      firstMentionText: firstMentionDefault,
      ruleSummary: ruleExplain,
    });
  }

  // 4) Explicit "Do not precede with SAP" rule when not already in Incorrect Terms
  if (entry.forbidSapPrefix && !canonicalLower.startsWith('sap ')) {
    addMapping({
      term: `SAP ${canonicalName}`,
      kind: 'INCORRECT_TERM',
      replacementText: canonicalName,
      firstMentionText: firstMentionDefault,
      confidence: 'HIGH',
      caseSensitive: false,
      ruleSummary: `Do not precede "${canonicalName}" with "SAP" (SAP Naming Center #${entry.requestId}).`,
    });
  }

  // 5) Approved Abbreviation
  if (entry.approvedAbbreviation) {
    for (const abbr of splitSemicolonList(entry.approvedAbbreviation)) {
      addMapping({
        term: abbr,
        kind: 'APPROVED_ABBR',
        replacementText: abbr,
        firstMentionText: `${canonicalName} (${abbr})`,
        confidence: 'CONTEXTUAL',
        caseSensitive: true,
        ruleSummary: `Approved abbreviation for "${canonicalName}". Spell out "${canonicalName}" at first mention.`,
      });
    }
  }

  return mappings;
}

function getCellText(row, colNumber) {
  const v = row.getCell(colNumber).value;
  if (v == null) return '';
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text || '').join('');
    }
    if (v.result != null) return String(v.result);
    if (v.text != null) return String(v.text);
    return '';
  }
  return String(v);
}

/**
 * Normalize a single parsed row object into a NamingEntries record + its NamingTermMappings.
 */
export function normalizeNamingRow(rawRow, {
  ingestBatch,
  seenSlugs,
  existingSlug,
  trancheByNewNameLower,
} = {}) {
  const canonicalName = cleanText(rawRow.canonicalName, 250);
  if (!canonicalName || !rawRow.requestId) return null;

  const requestId = String(rawRow.requestId).trim();
  const brandUrl = rawRow.brandUrl || `https://brand.sap.com/naming-center/requests/${requestId}`;
  const status = cleanText(rawRow.status, 20) || 'Approved';
  const ppmsNumber = cleanText(rawRow.ppmsNumber, 30);
  const descriptors = cleanText(rawRow.descriptors, 200);
  const relationships = splitSemicolonList(rawRow.relationshipRaw, 100);
  const usageNotes = cleanText(rawRow.usageNotes, 5000);
  const definition = sanitizePublicDefinition(rawRow.definition, 5000);
  const usageGuidance = cleanText(rawRow.usageGuidance, 5000);
  const namingHistory = cleanText(rawRow.namingHistory, 4000);
  const incorrectTermsRaw = cleanText(rawRow.incorrectTermsRaw, 1000);
  const approvedAbbreviation = cleanText(rawRow.approvedAbbreviation, 200);
  const trademark = cleanText(rawRow.trademark, 250);
  const translatable = /^yes$/i.test(String(rawRow.translatable || '').trim());
  const translationNote = cleanText(rawRow.translationNote, 500);
  const onPriceList = /^yes$/i.test(String(rawRow.onPriceList || '').trim());
  const nameType = cleanText(rawRow.nameType, 50);
  const productCategory = cleanText(rawRow.productCategory, 60);
  const industryLob = cleanText(rawRow.industryLob, 100);
  const approvedDateRaw = cleanText(rawRow.approvedDateRaw, 40);
  const approvedAt = parseApprovedDate(approvedDateRaw);

  const formerlyKnownAs = extractReplacedNames(namingHistory, canonicalName);
  const trancheMatches = trancheByNewNameLower?.get(canonicalName.toLowerCase()) || [];
  for (const t of trancheMatches) {
    if (t.oldName && !formerlyKnownAs.some((f) => f.toLowerCase() === t.oldName.toLowerCase())) {
      formerlyKnownAs.push(t.oldName);
    }
  }

  const combinedGuidance = `${usageGuidance || ''}\n${usageNotes || ''}`;
  const forbidSapPrefix = /do not precede (?:abbreviation )?with (?:the )?["“]?SAP["”]?/i.test(combinedGuidance);
  const forbidAbbreviation = /do not abbreviate\b/i.test(combinedGuidance);
  const requiresLowercase = /^[a-z]/.test(canonicalName)
    || /appears in lowercase in normal text/i.test(combinedGuidance)
    || /use lowercase\b/i.test(combinedGuidance)
    || /^SAP\s+[a-z]/.test(canonicalName);

  const sourceFields = {
    requestId,
    canonicalName,
    status,
    ppmsNumber,
    descriptors,
    relationships,
    usageNotes,
    definition,
    usageGuidance,
    namingHistory,
    incorrectTermsRaw,
    approvedAbbreviation,
    trademark,
    translatable,
    translationNote,
    onPriceList,
    nameType,
    productCategory,
    industryLob,
    approvedDateRaw,
    formerlyKnownAs,
    forbidSapPrefix,
    forbidAbbreviation,
    requiresLowercase,
  };

  const contentHash = computeNamingContentHash(sourceFields);
  const slug = generateUniqueSlug(canonicalName, requestId, seenSlugs, existingSlug);
  const isInLocalBundle = shouldIncludeInLocalBundle({
    canonicalName,
    productCategory,
    nameType,
    relationships,
    industryLob,
    approvedAbbreviation,
    hasTrancheRule: trancheMatches.length > 0,
  });
  const shortTooltip = deriveShortTooltip(definition, 350);

  const entry = {
    ...sourceFields,
    slug,
    brandUrl,
    contentHash,
    ingestBatch: ingestBatch || new Date().toISOString().slice(0, 10),
    approvedAt,
    isInLocalBundle,
    shortTooltip,
  };

  const mappings = buildEntryMappings(entry, trancheMatches);
  return { entry, mappings };
}

/**
 * Parse an Excel (.xlsx) file or Buffer from SAP Naming Center into raw row objects.
 *
 * @param {string | Buffer | Uint8Array} fileOrBuffer
 * @returns {Promise<{ sourceSha256: string, rows: Array<object> }>}
 */
export async function parseNamingWorkbook(fileOrBuffer) {
  const buf = Buffer.isBuffer(fileOrBuffer)
    ? fileOrBuffer
    : fileOrBuffer instanceof Uint8Array
      ? Buffer.from(fileOrBuffer)
      : readFileSync(fileOrBuffer);

  const sourceSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) {
    throw new Error('Naming workbook contains no worksheets');
  }

  const rows = [];
  for (let i = 2; i <= ws.rowCount; i++) {
    const r = ws.getRow(i);
    const canonicalName = getCellText(r, 2).trim();
    if (!canonicalName) continue;
    const { requestId, brandUrl } = parseBrandLinkCell(r.getCell(3).value);
    if (!requestId) continue;

    rows.push({
      status: getCellText(r, 1),
      canonicalName,
      requestId,
      brandUrl,
      ppmsNumber: getCellText(r, 4),
      descriptors: getCellText(r, 5),
      relationshipRaw: getCellText(r, 6),
      usageNotes: getCellText(r, 7),
      definition: getCellText(r, 8),
      usageGuidance: getCellText(r, 9),
      namingHistory: getCellText(r, 10),
      incorrectTermsRaw: getCellText(r, 11),
      approvedAbbreviation: getCellText(r, 12),
      trademark: getCellText(r, 13),
      translatable: getCellText(r, 14),
      translationNote: getCellText(r, 15),
      onPriceList: getCellText(r, 16),
      nameType: getCellText(r, 17),
      productCategory: getCellText(r, 18),
      industryLob: getCellText(r, 19),
      approvedDateRaw: getCellText(r, 20),
    });
  }

  return { sourceSha256, rows };
}

/**
 * Build a lookup map from lowercase `newName` to curated tranche entries.
 */
export function indexTrancheEntries(trancheEntries = loadCuratedTrancheRegistry()) {
  const byNewNameLower = new Map();
  for (const e of trancheEntries) {
    if (!e?.newName) continue;
    const key = e.newName.trim().toLowerCase();
    const list = byNewNameLower.get(key) || [];
    list.push(e);
    byNewNameLower.set(key, list);
  }
  return byNewNameLower;
}
