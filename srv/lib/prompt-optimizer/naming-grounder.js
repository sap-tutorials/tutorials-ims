// srv/lib/prompt-optimizer/naming-grounder.js
// Stage 2 & Stage 5: Public-safe SAP Naming Center + Tranches 1 & 2 Registry
// resolver & linter (#3477, enforcing #3384 / #3480 visibility boundary).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditMarkdownNaming,
  computeProtectedMarkdownRanges,
} from '../naming/naming-queries.js';
import { EXCLUDED_NAMING_COLUMN_SET } from './constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PATH = path.resolve(__dirname, '../../../scripts/product-naming/registry.json');

// High-signal historical SAP renames fallback (used alongside live NamingTermMappings
// and scripts/product-naming/registry.json so local SQLite/unseeded envs still catch
// classic deprecated SAP terminology).
const BUILTIN_LEGACY_RENAMES = Object.freeze([
  {
    term: 'SAP Cloud Platform',
    replacementText: 'SAP Business Technology Platform (SAP BTP)',
    canonicalName: 'SAP Business Technology Platform',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP Web IDE',
    replacementText: 'SAP Business Application Studio',
    canonicalName: 'SAP Business Application Studio',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP CPI',
    replacementText: 'SAP Integration Suite',
    canonicalName: 'SAP Integration Suite',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP Cloud Platform Integration',
    replacementText: 'SAP Integration Suite',
    canonicalName: 'SAP Integration Suite',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'Open SQL',
    replacementText: 'ABAP SQL',
    canonicalName: 'ABAP SQL',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP Leonardo',
    replacementText: 'SAP Business AI / SAP AI Core',
    canonicalName: 'SAP AI Core',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP Conversational AI',
    replacementText: 'SAP Joule Studio',
    canonicalName: 'SAP Joule Studio',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
  {
    term: 'SAP Workflow Management',
    replacementText: 'SAP Build Process Automation',
    canonicalName: 'SAP Build Process Automation',
    kind: 'DEPRECATED_NAME',
    requestId: null,
  },
]);

let _cachedRegistryRules = null;

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isRangeProtected(start, end, protectedRanges) {
  for (const [pStart, pEnd] of protectedRanges) {
    if (start < pEnd && end > pStart) return true;
  }
  return false;
}

function buildLineOffsetIndex(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  return function offsetToPos(offset) {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return { line: lineIdx + 1, column: offset - lineStarts[lineIdx] + 1 };
  };
}

/**
 * Load Tranches 1 & 2 approved renames from scripts/product-naming/registry.json.
 * Cached in memory; fail-open to [] if the file is absent in a trimmed container.
 */
export function loadProductNamingRegistryRules() {
  if (_cachedRegistryRules) return _cachedRegistryRules;
  const rules = [];
  try {
    if (fs.existsSync(REGISTRY_PATH)) {
      const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
      const entries = Array.isArray(raw?.entries) ? raw.entries : [];
      for (const entry of entries) {
        if (entry.oldName && entry.newName) {
          rules.push({
            term: entry.oldName,
            replacementText: entry.firstMention || entry.newName,
            firstMentionText: entry.firstMention || entry.newName,
            canonicalName: entry.newName,
            kind: 'TRANCHE_RENAME',
            requestId: entry.id || null,
            source: 'registry',
          });
        }
        if (Array.isArray(entry.aliases)) {
          for (const alias of entry.aliases) {
            if (!alias || !entry.newName) continue;
            rules.push({
              term: alias,
              replacementText: entry.firstMention || entry.newName,
              firstMentionText: entry.firstMention || entry.newName,
              canonicalName: entry.newName,
              kind: 'TRANCHE_RENAME',
              requestId: entry.id || null,
              source: 'registry',
            });
          }
        }
      }
    }
  } catch {
    // fail-open
  }
  for (const r of BUILTIN_LEGACY_RENAMES) {
    rules.push({ ...r, firstMentionText: r.replacementText, source: 'builtin' });
  }
  // Longest term first so more specific names win before shorter substrings
  rules.sort((a, b) => b.term.length - a.term.length);
  _cachedRegistryRules = rules;
  return _cachedRegistryRules;
}

/**
 * Strict visibility sanitizer (#3384 / #3480):
 * Projects a Naming Center diagnostic down to ONLY public-safe fields,
 * guaranteeing zero EXCLUDED_NAMING_COLUMNS (`brandUrl`, `ppmsNumber`,
 * `usageGuidance`, `usageNotes`, `namingHistory`, `incorrectTermsRaw`,
 * `translatable`, `translationNote`, `onPriceList`, `embedding`, `embeddingVec`)
 * ever appear in Web UI or MCP responses.
 */
export function projectPublicNamingDiagnostic(diag) {
  if (!diag || typeof diag !== 'object') return null;
  const projected = {
    kind: diag.kind ?? 'DEPRECATED_NAME',
    confidence: diag.confidence ?? 'HIGH',
    matchedText: diag.matchedText ?? '',
    replacementText: diag.replacementText ?? diag.canonicalName ?? '',
    firstMentionText: diag.firstMentionText ?? diag.replacementText ?? diag.canonicalName ?? '',
    canonicalName: diag.canonicalName ?? diag.replacementText ?? '',
    requestId: diag.requestId ?? null,
    line: Number.isFinite(diag.line) ? diag.line : 1,
    column: Number.isFinite(diag.column) ? diag.column : 1,
    endLine: Number.isFinite(diag.endLine) ? diag.endLine : 1,
    endColumn: Number.isFinite(diag.endColumn) ? diag.endColumn : 1,
    startOffset: Number.isFinite(diag.startOffset) ? diag.startOffset : 0,
    endOffset: Number.isFinite(diag.endOffset) ? diag.endOffset : 0,
    source: diag.source ?? 'naming-center',
  };
  // Belt-and-braces: ensure zero excluded keys can ever exist on the returned object
  for (const excluded of EXCLUDED_NAMING_COLUMN_SET) {
    if (excluded in projected) delete projected[excluded];
  }
  return projected;
}

/**
 * Audit a prompt against:
 *  1) Live SAP Naming Center DB (`auditMarkdownNaming` — HIGH mappings + APPROVED_ABBR)
 *  2) Tranches 1 & 2 approved registry (`scripts/product-naming/registry.json`) + legacy renames
 *
 * Returns strictly public-safe diagnostics via `projectPublicNamingDiagnostic()`.
 */
export async function auditPromptNaming(text) {
  if (typeof text !== 'string' || !text.trim()) return [];

  const protectedRanges = computeProtectedMarkdownRanges(text);
  const offsetToPos = buildLineOffsetIndex(text);
  const occupiedSpans = [];
  const rawDiagnostics = [];

  // 1) Live SAP Naming Center DB rules (fail-open if DB is not connected or empty)
  try {
    const dbDiags = await auditMarkdownNaming(text);
    for (const d of dbDiags || []) {
      const start = Number(d.startOffset ?? 0);
      const end = Number(d.endOffset ?? 0);
      if (end > start) {
        occupiedSpans.push([start, end]);
      }
      rawDiagnostics.push({ ...d, source: 'naming-center' });
    }
  } catch {
    // fail-open to registry + builtin rules
  }

  // 2) Registry (Tranches 1 & 2) + builtin legacy renames for any non-overlapping span
  const registryRules = loadProductNamingRegistryRules();
  const textLower = text.toLowerCase();
  for (const rule of registryRules) {
    const termLower = rule.term.toLowerCase();
    if (!textLower.includes(termLower)) continue;
    const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, 'gi');
    for (const match of text.matchAll(rx)) {
      const start = match.index;
      const end = start + match[0].length;
      if (isRangeProtected(start, end, protectedRanges)) continue;
      if (occupiedSpans.some(([s, e]) => start < e && end > s)) continue;

      // Skip if already part of the canonical name at that position
      const canon = rule.canonicalName || rule.replacementText;
      if (canon && rule.term.length < canon.length) {
        const surrounding = text.slice(Math.max(0, start - canon.length), Math.min(text.length, end + canon.length));
        if (surrounding.toLowerCase().includes(canon.toLowerCase())) continue;
      }

      occupiedSpans.push([start, end]);
      const startPos = offsetToPos(start);
      const endPos = offsetToPos(end);
      rawDiagnostics.push({
        kind: rule.kind,
        confidence: 'HIGH',
        matchedText: match[0],
        replacementText: rule.replacementText,
        firstMentionText: rule.firstMentionText,
        canonicalName: rule.canonicalName,
        requestId: rule.requestId,
        line: startPos.line,
        column: startPos.column,
        endLine: endPos.line,
        endColumn: endPos.column,
        startOffset: start,
        endOffset: end,
        source: rule.source,
      });
    }
  }

  return rawDiagnostics
    .map(projectPublicNamingDiagnostic)
    .filter(Boolean)
    .sort((a, b) => a.startOffset - b.startOffset);
}

/**
 * Apply high-confidence naming replacements (and optionally first-mention abbreviation
 * expansions) to a text string without corrupting overlapping offsets.
 *
 * @param {string} text
 * @param {Array} diagnostics
 * @param {{ includeAbbreviations?: boolean }} [opts]
 * @returns {{ text: string, appliedFixes: Array }}
 */
export function applyNamingFixes(text, diagnostics, { includeAbbreviations = false } = {}) {
  if (typeof text !== 'string' || !Array.isArray(diagnostics) || diagnostics.length === 0) {
    return { text: String(text || ''), appliedFixes: [] };
  }

  const eligible = diagnostics
    .filter((d) => {
      if (!d || typeof d.startOffset !== 'number' || typeof d.endOffset !== 'number') return false;
      if (d.endOffset <= d.startOffset) return false;
      if (!d.replacementText) return false;
      if (d.kind === 'APPROVED_ABBR' && !includeAbbreviations) return false;
      return d.confidence === 'HIGH' || (includeAbbreviations && d.kind === 'APPROVED_ABBR');
    })
    .sort((a, b) => b.startOffset - a.startOffset);

  if (eligible.length === 0) {
    return { text, appliedFixes: [] };
  }

  let out = text;
  const applied = [];
  let minAppliedStart = Infinity;

  for (const fix of eligible) {
    if (fix.endOffset > minAppliedStart) continue; // overlap guard
    const slice = out.slice(fix.startOffset, fix.endOffset);
    if (slice.toLowerCase() !== String(fix.matchedText || '').toLowerCase()) continue;
    const replacement = fix.replacementText;
    out = out.slice(0, fix.startOffset) + replacement + out.slice(fix.endOffset);
    minAppliedStart = fix.startOffset;
    applied.push(fix);
  }

  return { text: out, appliedFixes: applied.reverse() };
}
