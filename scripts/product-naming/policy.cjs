'use strict';

const registry = require('./registry.json');
const syntax = new Set('.*+?^${}()|[]\\');
const escape = value => [...value].map(char => syntax.has(char) ? '\\' + char : char).join('');
const patterns = registry.entries.flatMap(entry =>
  [entry.oldName, ...entry.aliases].map(name => ({ entry, name,
    pattern: escape(name).replace(/'/g, "(?:'|’|&#39;|&apos;)"),
  }))).sort((a, b) => b.name.length - a.name.length);
const byName = new Map(patterns.map(p => [p.name.toLowerCase().replace(/’|&#39;|&apos;/g, "'"), p.entry]));
const oldNames = new RegExp(`(?<![A-Za-z0-9_])(?:${patterns.map(p => p.pattern).join('|')})(?![A-Za-z0-9_])`, 'gi');
const broad = /\b(?:BTP|BAIP)\b|Business Technology Platform/i;

function protectedRanges(text) {
  const ranges = [];
  // Technical examples, tag attributes, and destinations stay literal.
  for (const re of [/```[\s\S]*?```|~~~[\s\S]*?~~~/g, /`[^`\n]*`/g, /<[^>]*>/g,
    /https?:\/\/[^\s<>"')]+/g, /\]\([^)]*\)/g]) {
    for (const match of text.matchAll(re)) ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function propose(value, options = {}) {
  if (typeof value !== 'string') return null;
  const ranges = protectedRanges(value);
  const matches = [...value.matchAll(oldNames)].map(match => {
    const entry = byName.get(match[0].toLowerCase().replace(/’|&#39;|&apos;/g, "'"));
    return { id: entry.id, start: match.index, end: match.index + match[0].length,
      oldName: match[0], newName: options.context === 'body' ? entry.firstMention : entry.newName,
      protected: ranges.some(([start, end]) => match.index < end && match.index + match[0].length > start),
    };
  });
  if (!matches.length && !broad.test(value)) return null;
  const editable = matches.filter(m => !m.protected);
  // A helpful editorial proposal for database text that already abbreviates
  // the new parent name. This is deliberately NEVER an automatic mapping.
  const parentSuggestions = options.ownership ? [...value.matchAll(/\b(?:SAP[ \t]+)?BAIP\b/g)]
    .filter(m => !ranges.some(([start, end]) => m.index < end && m.index + m[0].length > start))
    .map(m => ({ start: m.index, end: m.index + m[0].length, newName: 'SAP Business AI Platform' })) : [];
  let proposedValue = value;
  for (const match of [...editable, ...parentSuggestions].sort((a, b) => b.start - a.start)) {
    proposedValue = proposedValue.slice(0, match.start) + match.newName + proposedValue.slice(match.end);
  }
  const reasons = [];
  if (parentSuggestions.length) reasons.push('Editorial proposal to expand the existing parent-name abbreviation; outside the 27 literal mappings and always reviewed.');
  if (editable.length && options.context === 'body') reasons.push('Contextual prose needs editorial review for grammar and usage.');
  if (/Cloud Foundry runtime\s*(?:and|&)\s*environment/i.test(value)) {
    reasons.push('Combined Cloud Foundry runtime/environment category requires an editorial decision.');
  }
  // A base name cannot authorize renaming an unlisted edition or option.
  if (editable.some(m => /^,\s*[^.;\n]*\b(?:edition|option)\b/i.test(value.slice(m.end)))) {
    reasons.push('Unmapped edition or option; preserve the product variant.');
  }
  if (editable.some(m => /^\s*[\[(][^)]*\b(?:edition|option)\b/i.test(value.slice(m.end)))) {
    reasons.push('Unmapped parenthetical edition or option; preserve the product variant.');
  }
  let residual = value;
  for (const [start, end] of [...ranges, ...matches.map(m => [m.start, m.end])].sort((a, b) => b[0] - a[0])) {
    // Mask without changing offsets, including overlapping spans.
    residual = residual.slice(0, start) + ' '.repeat(end - start) + residual.slice(end);
  }
  if (broad.test(residual)) reasons.push('Unmapped platform/tool wording; these tranches do not rename every BTP occurrence.');
  if (editable.length && options.ownership === 'external') reasons.push('External or ingested wording needs owner/overlay review before updating.');
  if (editable.length && options.ownership === 'alias') reasons.push('Retain deliberate old-name search aliases unless the taxonomy owner approves removal.');
  if (options.maxLength && proposedValue.length > options.maxLength) reasons.push(`Proposed value exceeds the CDS limit of ${options.maxLength} characters.`);
  const action = reasons.length ? 'NEEDS_REVIEW' : editable.length ? 'REPLACE' : 'KEEP';
  return { action, oldValue: value, newValue: action === 'REPLACE' ? proposedValue : null,
    proposedValue: editable.length || parentSuggestions.length ? proposedValue : null, matches,
    rationale: reasons.join(' ') || (editable.length ? 'Approved literal name; preserve identifiers and destinations.' : 'Technical or quoted occurrence retained.'),
  };
}

module.exports = { registry, propose, protectedRanges };
