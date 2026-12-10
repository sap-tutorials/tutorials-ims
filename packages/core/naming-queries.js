// packages/core/naming-queries.js
//
// Shared SAP Naming Center runtime query, bundle builder, and markdown auditor
// (issue #3384, Phase 2).
//
// Lives in @tutorials/core so both the main CAP server (`AuthorService`,
// `SearchService`) and the isolated SAGE server (`AuthorSageService` in
// `srv-sage/`) share the exact same implementation via `@tutorials/core` /
// `core.bundle.mjs` without duplicating logic or importing across `srv/` and
// `srv-sage/`.
//
// Enforces the strict visibility boundary:
//   - PUBLIC projection (`projectPublicNamingEntry`): ONLY canonicalName, slug,
//     requestId, nameType, productCategory, approvedAbbreviation, descriptors,
//     trademark, definition (already sanitized at ingest), formerlyKnownAs,
//     shortTooltip, publicDocsUrl.
//   - AUTHOR / ADMIN / SAGE projection (`projectAuthorNamingEntry`): adds
//     brandUrl, ppmsNumber, usageGuidance, usageNotes, namingHistory,
//     incorrectTermsRaw, translatable, translationNote, onPriceList,
//     forbidSapPrefix, forbidAbbreviation, requiresLowercase.

import crypto from 'node:crypto';
import cds from '@sap/cds';

const { SELECT } = cds.ql;

const PUBLIC_ENTRY_COLUMNS = [
  'ID',
  'requestId',
  'slug',
  'canonicalName',
  'status',
  'nameType',
  'productCategory',
  'industryLob',
  'relationships',
  'descriptors',
  'approvedAbbreviation',
  'trademark',
  'definition',
  'formerlyKnownAs',
  'shortTooltip',
  'publicDocsUrl',
];

const AUTHOR_ONLY_COLUMNS = [
  'brandUrl',
  'ppmsNumber',
  'usageGuidance',
  'usageNotes',
  'namingHistory',
  'incorrectTermsRaw',
  'translatable',
  'translationNote',
  'onPriceList',
  'forbidSapPrefix',
  'forbidAbbreviation',
  'requiresLowercase',
  'isInLocalBundle',
  'isGlossaryTerm',
];

const ALL_AUTHOR_ENTRY_COLUMNS = [
  ...PUBLIC_ENTRY_COLUMNS,
  ...AUTHOR_ONLY_COLUMNS,
];

function parseArrayField(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.startsWith('[')) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Strip any author/admin-only fields and return the public-safe Naming Center view.
 */
export function projectPublicNamingEntry(row) {
  if (!row) return null;
  return {
    requestId: row.requestId ?? null,
    slug: row.slug ?? null,
    canonicalName: row.canonicalName ?? null,
    nameType: row.nameType ?? null,
    productCategory: row.productCategory ?? null,
    approvedAbbreviation: row.approvedAbbreviation ?? null,
    descriptors: row.descriptors ?? null,
    trademark: row.trademark ?? null,
    definition: row.definition ?? null,
    formerlyKnownAs: parseArrayField(row.formerlyKnownAs),
    shortTooltip: row.shortTooltip ?? null,
    publicDocsUrl: row.publicDocsUrl ?? null,
  };
}

/**
 * Full author/SAGE view including brand guidance, forbidden terms, and Naming Center link.
 */
export function projectAuthorNamingEntry(row, mappings = []) {
  if (!row) return null;
  return {
    ...projectPublicNamingEntry(row),
    brandUrl: row.brandUrl ?? null,
    ppmsNumber: row.ppmsNumber ?? null,
    usageGuidance: row.usageGuidance ?? null,
    usageNotes: row.usageNotes ?? null,
    namingHistory: row.namingHistory ?? null,
    incorrectTermsRaw: row.incorrectTermsRaw ?? null,
    translatable: Boolean(row.translatable),
    translationNote: row.translationNote ?? null,
    onPriceList: Boolean(row.onPriceList),
    forbidSapPrefix: Boolean(row.forbidSapPrefix),
    forbidAbbreviation: Boolean(row.forbidAbbreviation),
    requiresLowercase: Boolean(row.requiresLowercase),
    mappings: mappings.map((m) => ({
      term: m.term,
      kind: m.kind,
      replacementText: m.replacementText,
      firstMentionText: m.firstMentionText,
      confidence: m.confidence,
      caseSensitive: Boolean(m.caseSensitive),
      ruleSummary: m.ruleSummary,
    })),
  };
}

// In-memory ETag cache for the compact SAGE local bundle.
let _bundleCache = null;

export function invalidateNamingBundleCache() {
  _bundleCache = null;
}

/**
 * Build the compact, ETag-versioned ruleset and developer product dictionary
 * for the SAGE extension's fast local engine.
 *
 * If `clientEtag` matches the current bundle ETag, returns `{ notModified: true, etag }`
 * with empty arrays so SAGE skips downloading the payload.
 */
export async function buildNamingBundle({ clientEtag = null } = {}) {
  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');

  if (!_bundleCache) {
    const entries = await SELECT.from(NamingEntries)
      .columns(
        'ID',
        'requestId',
        'slug',
        'canonicalName',
        'nameType',
        'productCategory',
        'approvedAbbreviation',
        'descriptors',
        'trademark',
        'shortTooltip',
        'usageGuidance',
        'incorrectTermsRaw',
        'brandUrl',
        'forbidSapPrefix',
        'forbidAbbreviation',
        'requiresLowercase',
      )
      .where({ isInLocalBundle: true });

    const highRules = await SELECT.from(NamingTermMappings)
      .columns(
        'entry_ID',
        'term',
        'termLower',
        'kind',
        'replacementText',
        'firstMentionText',
        'confidence',
        'caseSensitive',
        'ruleSummary',
      )
      .where({ confidence: 'HIGH' });

    const entryById = new Map(entries.map((e) => [e.ID, e]));
    // Fetch any parent entry referenced by a HIGH rule that wasn't already in `entries`
    const missingIds = [...new Set(highRules.map((r) => r.entry_ID).filter((id) => id && !entryById.has(id)))];
    if (missingIds.length > 0) {
      const extraEntries = await SELECT.from(NamingEntries)
        .columns(
          'ID',
          'requestId',
          'slug',
          'canonicalName',
          'nameType',
          'productCategory',
          'approvedAbbreviation',
          'descriptors',
          'trademark',
          'shortTooltip',
          'usageGuidance',
          'incorrectTermsRaw',
          'brandUrl',
          'forbidSapPrefix',
          'forbidAbbreviation',
          'requiresLowercase',
        )
        .where({ ID: { in: missingIds } });
      for (const e of extraEntries) entryById.set(e.ID, e);
    }

    const rules = highRules.map((r) => {
      const parent = entryById.get(r.entry_ID);
      return {
        requestId: parent?.requestId ?? null,
        canonicalName: parent?.canonicalName ?? r.replacementText,
        brandUrl: parent?.brandUrl ?? null,
        term: r.term,
        kind: r.kind,
        replacementText: r.replacementText,
        firstMentionText: r.firstMentionText,
        confidence: r.confidence,
        caseSensitive: Boolean(r.caseSensitive),
        ruleSummary: r.ruleSummary,
      };
    });

    const bundleEntries = [...entryById.values()].map((e) => ({
      requestId: e.requestId,
      slug: e.slug,
      canonicalName: e.canonicalName,
      nameType: e.nameType,
      productCategory: e.productCategory,
      approvedAbbreviation: e.approvedAbbreviation,
      descriptors: e.descriptors,
      trademark: e.trademark,
      shortTooltip: e.shortTooltip,
      usageGuidance: e.usageGuidance ? e.usageGuidance.slice(0, 1200) : null,
      incorrectTermsRaw: e.incorrectTermsRaw,
      brandUrl: e.brandUrl,
      forbidSapPrefix: Boolean(e.forbidSapPrefix),
      forbidAbbreviation: Boolean(e.forbidAbbreviation),
      requiresLowercase: Boolean(e.requiresLowercase),
    }));

    const hashInput = JSON.stringify({ rulesCount: rules.length, entriesCount: bundleEntries.length, rules, bundleEntries });
    const etag = `W/"naming-${crypto.createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}"`;

    _bundleCache = {
      etag,
      generatedAt: new Date().toISOString(),
      rulesCount: rules.length,
      entriesCount: bundleEntries.length,
      rules,
      entries: bundleEntries,
    };
  }

  if (clientEtag && clientEtag === _bundleCache.etag) {
    return {
      etag: _bundleCache.etag,
      notModified: true,
      generatedAt: _bundleCache.generatedAt,
      rulesCount: _bundleCache.rulesCount,
      entriesCount: _bundleCache.entriesCount,
      rules: [],
      entries: [],
    };
  }

  return {
    etag: _bundleCache.etag,
    notModified: false,
    generatedAt: _bundleCache.generatedAt,
    rulesCount: _bundleCache.rulesCount,
    entriesCount: _bundleCache.entriesCount,
    rules: _bundleCache.rules,
    entries: _bundleCache.entries,
  };
}

/**
 * Search across all 11,407 NamingEntries and 21,000+ NamingTermMappings.
 *
 * Resolution priority:
 *   1. Exact match on canonicalName, approvedAbbreviation, or requestId
 *   2. Exact match on NamingTermMappings.termLower (catches old names & incorrect terms!)
 *   3. Case-insensitive substring match on canonicalName / incorrectTermsRaw / definition
 *
 * @param {object} opts
 * @param {string} opts.query
 * @param {number} [opts.limit=15]
 * @param {'author'|'public'} [opts.audience='public']
 */
export async function lookupNamingTerms({ query, limit = 15, audience = 'public' } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const clampedLimit = Math.min(Math.max(Number(limit) || 15, 1), 50);
  const qLower = q.toLowerCase();

  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
  const cols = audience === 'author' ? ALL_AUTHOR_ENTRY_COLUMNS : PUBLIC_ENTRY_COLUMNS;

  const matchedById = new Map();
  const matchReasonById = new Map();

  function recordMatch(row, reason, score) {
    if (!row?.ID) return;
    const existing = matchedById.get(row.ID);
    if (!existing || score > existing.score) {
      matchedById.set(row.ID, { row, score });
      matchReasonById.set(row.ID, reason);
    }
  }

  // 1) Exact match on canonicalName, requestId, slug, or approvedAbbreviation
  const exactRows = await SELECT.from(NamingEntries)
    .columns(...cols)
    .where`LOWER(canonicalName) = ${qLower} or LOWER(approvedAbbreviation) = ${qLower} or requestId = ${q} or slug = ${qLower}`
    .limit(clampedLimit);
  for (const r of exactRows) {
    recordMatch(r, 'EXACT_CANONICAL', 100);
  }

  // 2) Exact or prefix match in NamingTermMappings (e.g., searching "SAP CPI", "SAP CAP", "SBAIP", or an old name)
  const termHits = await SELECT.from(NamingTermMappings)
    .columns('entry_ID', 'term', 'kind', 'replacementText', 'ruleSummary')
    .where`termLower = ${qLower} or contains(termLower, ${qLower})`
    .limit(clampedLimit * 2);

  if (termHits.length > 0) {
    const entryIds = [...new Set(termHits.map((t) => t.entry_ID).filter(Boolean))];
    if (entryIds.length > 0) {
      const mappedEntries = await SELECT.from(NamingEntries)
        .columns(...cols)
        .where({ ID: { in: entryIds } });
      const byId = new Map(mappedEntries.map((e) => [e.ID, e]));
      for (const hit of termHits) {
        const entry = byId.get(hit.entry_ID);
        if (!entry) continue;
        const isExactTerm = hit.term?.toLowerCase() === qLower;
        recordMatch(
          entry,
          `MAPPED_${hit.kind}:${hit.term}`,
          isExactTerm ? 95 : 80,
        );
      }
    }
  }

  // 3) Substring match on canonicalName / approvedAbbreviation / definition
  if (matchedById.size < clampedLimit) {
    const subRows = await SELECT.from(NamingEntries)
      .columns(...cols)
      .where`contains(LOWER(canonicalName), ${qLower}) or contains(LOWER(definition), ${qLower})`
      .limit(clampedLimit * 2);
    for (const r of subRows) {
      const nameStarts = String(r.canonicalName || '').toLowerCase().startsWith(qLower);
      const nameContains = String(r.canonicalName || '').toLowerCase().includes(qLower);
      recordMatch(r, nameContains ? 'NAME_SUBSTRING' : 'DEFINITION_MATCH', nameStarts ? 85 : nameContains ? 75 : 50);
    }
  }

  const sorted = [...matchedById.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, clampedLimit);

  if (sorted.length === 0) return [];

  // For author audience, attach child mappings; for public audience, strictly omit author-only fields & mappings
  let mappingsByEntryId = new Map();
  if (audience === 'author') {
    const ids = sorted.map((s) => s.row.ID);
    const allMappings = await SELECT.from(NamingTermMappings)
      .columns('entry_ID', 'term', 'kind', 'replacementText', 'firstMentionText', 'confidence', 'caseSensitive', 'ruleSummary')
      .where({ entry_ID: { in: ids } });
    for (const m of allMappings) {
      const list = mappingsByEntryId.get(m.entry_ID) || [];
      list.push(m);
      mappingsByEntryId.set(m.entry_ID, list);
    }
  }

  return sorted.map(({ row, score }) => {
    const matchReason = matchReasonById.get(row.ID) || 'MATCH';
    if (audience === 'author') {
      return {
        ...projectAuthorNamingEntry(row, mappingsByEntryId.get(row.ID) || []),
        matchReason,
        score,
      };
    }
    return {
      ...projectPublicNamingEntry(row),
      matchReason,
      score,
    };
  });
}

/**
 * Expand a user query or RAG question using SAP Naming Center historical renames
 * and unapproved term mappings (issue #3384 Phase 4).
 *
 * When a learner asks Joule about a legacy or unapproved product name (e.g.
 * "SAP Cloud Platform Integration Suite", "SAP CPI", "SAP Alert Notification service for SAP BTP"),
 * returns the expanded query string and a public-safe terminology note so vector
 * retrieval and keyword search find current tutorials.
 *
 * Fail-open: returns `{ expandedQuery: query, replacements: [], namingNote: null }`
 * on any DB error or when no mappings match.
 */
export async function expandQueryWithNaming(query) {
  const raw = String(query || '').trim();
  if (!raw) return { expandedQuery: '', replacements: [], namingNote: null };

  try {
    const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
    if (!NamingTermMappings || !NamingEntries) {
      return { expandedQuery: raw, replacements: [], namingNote: null };
    }

    const qLower = raw.toLowerCase();
    // Match HIGH-confidence DEPRECATED_NAME, TRANCHE_RENAME, or INCORRECT_TERM
    // whose trigger term is equal to or contained inside the user's query
    const candidates = await SELECT.from(NamingTermMappings)
      .columns('entry_ID', 'term', 'termLower', 'kind', 'replacementText', 'caseSensitive')
      .where({ confidence: 'HIGH', kind: { in: ['DEPRECATED_NAME', 'TRANCHE_RENAME', 'INCORRECT_TERM'] } });

    const matchedRules = candidates
      .filter((c) => c.termLower && c.termLower.length >= 4 && qLower.includes(c.termLower))
      .sort((a, b) => b.term.length - a.term.length);

    if (matchedRules.length === 0) {
      return { expandedQuery: raw, replacements: [], namingNote: null };
    }

    const replacements = [];
    const seenCanonical = new Set();
    for (const rule of matchedRules) {
      const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, rule.caseSensitive ? '' : 'i');
      if (!rx.test(raw)) continue;
      const canonical = rule.replacementText;
      if (!canonical || canonical.toLowerCase() === rule.termLower) continue;
      if (qLower.includes(canonical.toLowerCase())) continue;
      if (seenCanonical.has(canonical.toLowerCase())) continue;
      seenCanonical.add(canonical.toLowerCase());
      replacements.push({
        matchedTerm: rule.term,
        canonicalName: canonical,
        kind: rule.kind,
      });
      if (replacements.length >= 3) break;
    }

    if (replacements.length === 0) {
      return { expandedQuery: raw, replacements: [], namingNote: null };
    }

    const appendedNames = replacements.map((r) => r.canonicalName).join(' ');
    const expandedQuery = `${raw} (${appendedNames})`;
    const namingNote = replacements
      .map((r) => `"${r.matchedTerm}" is now officially "${r.canonicalName}"`)
      .join('; ');

    return { expandedQuery, replacements, namingNote };
  } catch {
    return { expandedQuery: raw, replacements: [], namingNote: null };
  }
}

/**
 * Compute protected character ranges in Tutorial Markdown that must NEVER be
 * flagged or auto-replaced by naming rules:
 *   - YAML frontmatter keys/IDs (except `title:` and `description:` values)
 *   - Fenced code blocks (``` ... ``` or ~~~ ... ~~~)
 *   - Inline code spans (` ... `)
 *   - URLs (https://...) and Markdown link destinations `](...)`
 *   - HTML tags `<...>`
 */
export function computeProtectedMarkdownRanges(markdown) {
  const ranges = [];
  if (typeof markdown !== 'string' || !markdown) return ranges;

  // 1) Frontmatter: protect everything in YAML frontmatter except title/description values
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const fmBlock = fmMatch[0];
    const lines = fmBlock.split(/\r?\n/);
    let offset = 0;
    for (const line of lines) {
      const editableMatch = line.match(/^(\s*(?:title|description)\s*:\s*)(.+)$/i);
      if (editableMatch) {
        // Protect the key prefix ("title: "), leave the value editable
        ranges.push([offset, offset + editableMatch[1].length]);
      } else {
        ranges.push([offset, offset + line.length]);
      }
      offset += line.length + 1;
    }
  }

  // 2) Code fences, inline code, HTML tags, URLs, and markdown link targets
  const patterns = [
    /```[\s\S]*?```|~~~[\s\S]*?~~~/g,
    /`[^`\n]+`/g,
    /<[^>]+>/g,
    /https?:\/\/[^\s<>"')]+/g,
    /\]\([^)]*\)/g,
  ];
  for (const re of patterns) {
    for (const m of markdown.matchAll(re)) {
      ranges.push([m.index, m.index + m[0].length]);
    }
  }

  return ranges;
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
  return function offsetToPosition(offset) {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return {
      line: lineIdx + 1,
      column: offset - lineStarts[lineIdx] + 1,
    };
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Audit a Tutorial Markdown document against the SAP Naming Center rules.
 *
 * Checks:
 *   1. High-confidence `TRANCHE_RENAME`, `DEPRECATED_NAME`, and `INCORRECT_TERM`
 *      matches outside protected ranges (longest match wins).
 *   2. First-mention abbreviation rule: if an `APPROVED_ABBR` (like `CAP`) is
 *      used in prose before its `canonicalName` (`SAP Cloud Application Programming Model`)
 *      has appeared in the document, emits a `FIRST_MENTION_ABBR` diagnostic
 *      offering 1-click expansion to `"SAP Cloud Application Programming Model (CAP)"`.
 */
export async function auditMarkdownNaming(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];

  const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
  const protectedRanges = computeProtectedMarkdownRanges(markdown);
  const offsetToPos = buildLineOffsetIndex(markdown);

  // Load HIGH-confidence error mappings + APPROVED_ABBR mappings
  const mappings = await SELECT.from(NamingTermMappings)
    .columns(
      'entry_ID',
      'term',
      'termLower',
      'kind',
      'replacementText',
      'firstMentionText',
      'confidence',
      'caseSensitive',
      'ruleSummary',
    )
    .where`confidence = 'HIGH' or kind = 'APPROVED_ABBR'`;

  if (mappings.length === 0) return [];

  const entryIds = [...new Set(mappings.map((m) => m.entry_ID).filter(Boolean))];
  const entries = entryIds.length > 0
    ? await SELECT.from(NamingEntries)
      .columns('ID', 'requestId', 'canonicalName', 'brandUrl', 'approvedAbbreviation')
      .where({ ID: { in: entryIds } })
    : [];
  const entryById = new Map(entries.map((e) => [e.ID, e]));

  const textLower = markdown.toLowerCase();
  const diagnostics = [];
  const occupiedSpans = [];

  // Sort HIGH error rules longest-first so specific editions match before shorter substrings
  const errorRules = mappings
    .filter((m) => m.confidence === 'HIGH' && m.kind !== 'APPROVED_ABBR')
    .filter((m) => textLower.includes(m.termLower))
    .sort((a, b) => b.term.length - a.term.length);

  for (const rule of errorRules) {
    const parent = entryById.get(rule.entry_ID);
    const flags = rule.caseSensitive ? 'g' : 'gi';
    const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, flags);
    for (const match of markdown.matchAll(rx)) {
      const start = match.index;
      const end = start + match[0].length;
      if (isRangeProtected(start, end, protectedRanges)) continue;
      if (occupiedSpans.some(([s, e]) => start < e && end > s)) continue;

      // Skip if the matched span is already part of the canonical name at that position
      if (parent?.canonicalName) {
        const canonLen = parent.canonicalName.length;
        const surrounding = markdown.slice(Math.max(0, start - canonLen), Math.min(markdown.length, end + canonLen));
        if (surrounding.toLowerCase().includes(parent.canonicalName.toLowerCase()) && rule.term.length < canonLen) {
          continue;
        }
      }

      occupiedSpans.push([start, end]);
      const startPos = offsetToPos(start);
      const endPos = offsetToPos(end);
      diagnostics.push({
        kind: rule.kind,
        confidence: rule.confidence,
        matchedText: match[0],
        replacementText: rule.replacementText,
        firstMentionText: rule.firstMentionText,
        canonicalName: parent?.canonicalName ?? rule.replacementText,
        requestId: parent?.requestId ?? null,
        brandUrl: parent?.brandUrl ?? null,
        ruleSummary: rule.ruleSummary,
        line: startPos.line,
        column: startPos.column,
        endLine: endPos.line,
        endColumn: endPos.column,
        startOffset: start,
        endOffset: end,
      });
    }
  }

  // First-mention check for APPROVED_ABBR (e.g., using "CAP" before "SAP Cloud Application Programming Model")
  const abbrRules = mappings.filter((m) => m.kind === 'APPROVED_ABBR' && m.term.length >= 3);
  for (const rule of abbrRules) {
    const parent = entryById.get(rule.entry_ID);
    if (!parent?.canonicalName) continue;
    const rx = new RegExp(`(?<![A-Za-z0-9_])(${escapeRegExp(rule.term)})(?![A-Za-z0-9_])`, 'g');
    let firstAbbrMatch = null;
    for (const m of markdown.matchAll(rx)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isRangeProtected(start, end, protectedRanges)) continue;
      if (occupiedSpans.some(([s, e]) => start < e && end > s)) continue;
      firstAbbrMatch = { start, end, text: m[0] };
      break;
    }
    if (!firstAbbrMatch) continue;

    // Check if the full canonical name appears anywhere up to (or immediately surrounding) firstAbbrMatch
    const prefixAndContext = markdown.slice(0, Math.min(markdown.length, firstAbbrMatch.end + parent.canonicalName.length + 5)).toLowerCase();
    if (!prefixAndContext.includes(parent.canonicalName.toLowerCase())) {
      const startPos = offsetToPos(firstAbbrMatch.start);
      const endPos = offsetToPos(firstAbbrMatch.end);
      diagnostics.push({
        kind: 'APPROVED_ABBR',
        confidence: 'CONTEXTUAL',
        matchedText: firstAbbrMatch.text,
        replacementText: `${parent.canonicalName} (${rule.term})`,
        firstMentionText: `${parent.canonicalName} (${rule.term})`,
        canonicalName: parent.canonicalName,
        requestId: parent.requestId,
        brandUrl: parent.brandUrl,
        ruleSummary: `Spell out "${parent.canonicalName} (${rule.term})" on first mention before using the abbreviation "${rule.term}".`,
        line: startPos.line,
        column: startPos.column,
        endLine: endPos.line,
        endColumn: endPos.column,
        startOffset: firstAbbrMatch.start,
        endOffset: firstAbbrMatch.end,
      });
    }
  }

  return diagnostics.sort((a, b) => a.startOffset - b.startOffset);
}
