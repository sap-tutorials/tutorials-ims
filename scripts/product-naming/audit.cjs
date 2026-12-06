'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { propose, registry } = require('./policy.cjs');
const { collectBuildCache } = require('./build-cache.cjs');

const ROOT = path.resolve(__dirname, '../..');
function sourceFiles() {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--', 'hugo/layouts', 'hugo/content', 'hugo/assets/js',
    'hugo/data/navigation.yaml', 'hugo/data/glossary.yaml', 'hugo-apps/src',
    'app/explore/src', 'app/channel-atlas/src', 'app/display-app/src',
    'srv/lib/homepage', 'srv/lib/prompts', 'scripts/generate-ktt-lessons.ts',
    'scripts/seed-for-you-candidates.cjs', 'scripts/seed-sapphire-2026-concepts.js'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\0').filter(file => file &&
    /\.(?:html|md|yaml|[cm]?js|ts|vue)$/.test(file) &&
    !/^hugo\/content\/(?:tutorials|missions|groups|authors|developer-advocates)\//.test(file) &&
    !/\/(?:__tests__|__fixtures__)\/|\.(?:test|spec)\./.test(file));
}

function auditSources() {
  const files = sourceFiles(), records = [];
  for (const file of files) {
    const value = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const proposal = propose(value, { context: 'body' });
    if (proposal) records.push({ source: 'repository', file, ...proposal,
      // Source suggestions are editorial proposals, never executable line patches.
      action: proposal.action === 'REPLACE' ? 'NEEDS_REVIEW' : proposal.action,
      rationale: `Review owning source and regenerate derivatives. ${proposal.rationale}`,
      occurrences: proposal.matches.map(m => ({ id: m.id, line: value.slice(0, m.start).split('\n').length, protected: m.protected })),
    });
  }
  return { filesScanned: files.length, records };
}

function auditCandidates(candidates) {
  return candidates.flatMap(candidate => {
    const proposal = propose(candidate.value, candidate);
    if (!proposal) return [];
    if (candidate.source === 'build-cache' && proposal.action === 'REPLACE') {
      proposal.action = 'NEEDS_REVIEW';
      proposal.newValue = null;
      proposal.rationale = `Cached build data: verify the current record and its key before updating. ${proposal.rationale}`;
    }
    return [{ ...candidate, ...proposal }];
  });
}

function main() {
  const args = process.argv.slice(2);
  const inputs = [];
  let buildData, out = path.join(ROOT, '.quiet-logs/product-naming'), sources = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--sources') sources = true;
    else if (args[i] === '--input' && args[i + 1]) inputs.push(args[++i]);
    else if (args[i] === '--build-data' && args[i + 1]) buildData = args[++i];
    else if (args[i] === '--out' && args[i + 1]) out = args[++i];
    else throw new Error(`Unknown/incomplete argument: ${args[i]}`);
  }
  if (!sources && !inputs.length && !buildData) throw new Error('Usage: node scripts/product-naming/audit.cjs [--sources] [--input export.json ...] [--build-data hugo/data] [--out directory]');
  const source = sources ? auditSources() : { filesScanned: 0, records: [] };
  const exports = inputs.map(input => JSON.parse(fs.readFileSync(input, 'utf8')));
  if (exports.some(data => !Array.isArray(data.candidates))) throw new Error('Every input must contain a candidates array.');
  const exported = { coverage: exports.flatMap(data => (data.coverage || []).filter(entry => entry.status !== 'not selected')),
    candidates: exports.flatMap(data => data.candidates),
    databaseKind: [...new Set(exports.map(data => data.databaseKind).filter(Boolean))].join(', ') || null,
    generatedAt: exports.map(data => data.generatedAt).filter(Boolean).sort().at(-1) || null };
  const cached = buildData ? collectBuildCache(buildData) : { candidates: [], coverage: [] };
  const records = [...source.records, ...auditCandidates(exported.candidates || []), ...auditCandidates(cached.candidates)];
  const counts = records.reduce((acc, r) => (acc[r.action] = (acc[r.action] || 0) + 1, acc), {});
  const coverage = registry.entries.map(entry => ({ id: entry.id, oldName: entry.oldName, newName: entry.newName,
    matchedRecords: records.filter(r => r.matches.some(m => m.id === entry.id)).length }));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'changeset.json'), JSON.stringify({ generatedAt: new Date().toISOString(),
    registryVersion: registry.version, sourceSha256: registry.sourceSha256,
    filesScanned: source.filesScanned, databaseCoverage: exported.coverage || [], buildDataCoverage: cached.coverage, counts, coverage, records }, null, 2) + '\n');
  const lines = ['# Non-tutorial product naming audit', '', `Registry: ${registry.version}. Repository files scanned: ${source.filesScanned}.`,
    `Database entities exported: ${(exported.coverage || []).length}. Actions: ${JSON.stringify(counts)}.`, '',
    `Cached build feeds inspected: ${cached.coverage.filter(c => c.status === 'cached-build-data').length}. These are database-derived snapshots, not current database evidence.`, '',
    '| Cached feed | Rows | Build date | Status |', '| --- | --- | --- | --- |',
    ...cached.coverage.map(c => `| ${c.file} | ${c.rows ?? '—'} | ${c.buildAt || 'unknown'} | ${c.status} |`), '',
    'This is a review artifact. No source or database content is written. Zero matches applies only to the scanned inputs.', '',
    '## Approved mapping coverage', '', '| Entry | Old name | Approved name | Matched records |', '| --- | --- | --- | --- |',
    ...coverage.map(c => `| ${c.id} | ${c.oldName} | ${c.newName} | ${c.matchedRecords} |`), '', '## Proposed changes and residuals', ''];
  for (const record of records) {
    lines.push(`### ${record.source === 'repository' ? record.file : `${record.entity} / ${record.key || record.lookup} / ${record.field}`} — ${record.action}`, '', record.rationale, '');
    if (record.source === 'repository') lines.push(`Occurrences: ${record.occurrences.map(o => `${o.id}: line ${o.line}${o.protected ? ' (technical)' : ''}`).join(', ') || 'Broad unmapped wording only.'}`, '');
    else lines.push('Before:', '```text', record.oldValue, '```', '', 'Proposed:', '```text', record.proposedValue || '(retain / review)', '```', '');
  }
  fs.writeFileSync(path.join(out, 'report.md'), lines.join('\n') + '\n');
  const proposals = records.filter(r => r.source !== 'repository' && r.proposedValue && r.proposedValue !== r.oldValue);
  const proposalNote = cached.coverage.length
    ? 'Review only. Cached inputs require verification against the current record before any write.'
    : `Review the proposals before applying them. The database rows came from the read-only ${exported.databaseKind || 'configured'} export at ${exported.generatedAt || 'an unknown time'}. No database or published content was changed.`;
  const proposedLines = ['# Database-content wording proposals', '', proposalNote, ''];
  for (const r of proposals) proposedLines.push(`## ${r.entity} / ${r.key || r.lookup} / ${r.field}`, '',
    r.rationale, '', 'Before:', '```text', r.oldValue, '```', '', 'Proposed:', '```text', r.proposedValue, '```', '');
  fs.writeFileSync(path.join(out, 'proposals.md'), proposedLines.join('\n') + '\n');
  console.log(`Audited ${source.filesScanned} source files, ${(exported.coverage || []).length} live-export entities and ${cached.coverage.filter(c => c.status === 'cached-build-data').length} cached feeds. ${JSON.stringify(counts)}. Report: ${path.resolve(out, 'report.md')}`);
}

if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { auditSources, auditCandidates };
