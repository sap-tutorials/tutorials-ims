#!/usr/bin/env node
'use strict';

// Path-based CI scope classifier for `.github/workflows/unit-tests.yml`.
//
// Zero external dependencies so the GitHub Actions `changes` job runs in ~5s
// without `npm ci`. Also usable locally to see which Vitest unit projects a
// branch impacts:
//   node scripts/classify-ci-scopes.cjs --base origin/DEV
//   node scripts/classify-ci-scopes.cjs --files app/explore/src/App.vue

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const ALL_SCOPES = [
  'cap',
  'hugo-apps',
  'hugo',
  'scripts',
  'analytics',
  'explore',
  'channel-atlas',
  'skills',
];

const FULL_SUITE_EXACT_FILES = new Set([
  'package.json',
  'package-lock.json',
  '.npmrc',
  'tsconfig.json',
  'vitest.config.ts',
  'postcss.config.cjs',
  'mta.yaml',
  '.deploy/mta.yaml',
  'scripts/unit-test-scopes.mjs',
  'scripts/classify-ci-scopes.cjs',
  'scripts/replace-cds-dk-bundles.cjs',
  'scripts/check-dependency-security.cjs',
  'scripts/repair-cds-dk-lock.cjs',
  '.github/workflows/unit-tests.yml',
  '.github/actions/setup-unit-deps/action.yml',
]);

const FULL_SUITE_PREFIXES = [
  'patches/',
  'db/',
  'db-qa/',
  'packages/core/',
  'test/helpers/',
  'test/harness/',
  'test/fixtures/',
  'test/data/',
];

const IGNORED_EXACT_FILES = new Set([
  'LICENSE',
  'REUSE.toml',
  '.gitignore',
  '.gitleaks.toml',
  '.gitleaksignore',
  '.env.example',
  '.mcp.json.example',
  'deploy-watcher.yaml',
  'mta-activity-badges-redirect.yaml',
  '.github/CODEOWNERS',
]);

const IGNORED_PREFIXES = [
  'docs/',
  'openspec/',
  'approuter-activity-badges/',
  'LICENSES/',
  '.vscode/',
  '.github/ISSUE_TEMPLATE/',
  '.github/PULL_REQUEST_TEMPLATE',
  '.github/workflows/',
  '.github/actions/',
  // Non-unit test tiers (run by hybrid / smoke / e2e / a11y / load / mcp-ux).
  'test/hybrid/',
  'test/hybrid-qa/',
  'test/smoke/',
  'test/e2e/',
  'test/a11y/',
  'test/build/',
  'test/load/',
  'test/mcp-ux/',
];

// Keep in sync with `scripts/unit-test-scopes.mjs` (enforced by
// `scripts/__tests__/unit-test-scopes.test.mjs`).
const HUGO_APPS_UNIT_FILES = new Set([
  'test/unit/app-space-gating.test.js',
  'test/unit/app-space-unavailable-gating.test.js',
  'test/unit/dependency-security-compat.test.mjs',
  'test/unit/homepage-events-region-drift.test.js',
  'test/unit/kg-reason-popover.test.ts',
  'test/unit/related-graph-island.test.ts',
  'test/unit/related-graph-main.test.ts',
  'test/unit/tutorial-codecheck-gate.test.js',
  'test/unit/validation-grading.test.js',
]);

const HUGO_UNIT_FILES = new Set([
  'test/unit/hugo-homepage-partials.test.ts',
  'test/unit/option-figure-list-nesting.test.ts',
  'test/unit/option-tabs-aria.test.ts',
  'test/unit/option-tabs-image-render.test.ts',
  'test/unit/option-tabs-render.test.ts',
  'test/unit/option-tail-leak.test.ts',
  'test/unit/render-link-attachment-encode.test.ts',
  'test/codeblock-err-styling.test.js',
  'test/codeblock-hl-styling.test.js',
  'test/hugo-css-fingerprint.test.js',
  'test/hugo-step-badges.test.js',
  'test/icon-subset-guard.test.js',
  'test/parsers/blockquote-alert-css.test.ts',
  'test/parsers/option-codeblock-indent-css.test.ts',
]);

const SKILLS_UNIT_FILES = new Set([
  'test/unit/author-skills-parity.test.js',
]);

const CAP_PREFIXES = [
  'srv/',
  'srv-qa/',
  'srv-mcp/',
  'srv-sage/',
  'packages/',
  'approuter/',
  'app/admin/',
  'app/admin-shell/',
  'app/display-app/',
  'app/display-app-drawings/',
  'app/scanner/',
  'data/',
  'graphql/',
  'schemas/',
  'deploy/',
  'infrastructure/',
  'preview-site/',
  'tools/',
];

const CAP_EXACT_FILES = new Set([
  'mta-mcp.yaml',
  'mta-sage.yaml',
  'xs-security.json',
  'xs-security-prod.json',
  '.cdsrc.json',
  '.cdsrc-private.json',
]);

function normalizePath(file) {
  return String(file).replace(/\\/g, '/').replace(/^\.\//, '');
}

function makeEmptyScopes() {
  const scopes = {};
  for (const s of ALL_SCOPES) scopes[s] = false;
  return scopes;
}

function makeAllScopes() {
  const scopes = {};
  for (const s of ALL_SCOPES) scopes[s] = true;
  return scopes;
}

function isFullSuiteTrigger(file) {
  if (FULL_SUITE_EXACT_FILES.has(file)) return true;
  return FULL_SUITE_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function isIgnoredForUnitTests(file) {
  if (IGNORED_EXACT_FILES.has(file)) return true;
  if (/^deploy\/activity-badges-redirect-.*\.mtaext$/.test(file)) return true;
  if (/^[^/]+\.md$/i.test(file)) return true;
  if (file.startsWith('.claude/')) {
    return !file.startsWith('.claude/skills/') && !file.startsWith('.claude/hooks/');
  }
  return IGNORED_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function classifyTestPath(file) {
  if (file.startsWith('test/unit/hugo-apps/') || HUGO_APPS_UNIT_FILES.has(file)) {
    return ['hugo-apps'];
  }
  if (file.startsWith('test/unit/hugo/') || HUGO_UNIT_FILES.has(file)) {
    return ['hugo'];
  }
  if (SKILLS_UNIT_FILES.has(file)) {
    return ['skills'];
  }
  if (
    file.startsWith('test/scripts/') ||
    file.startsWith('test/parsers/') ||
    file.startsWith('test/unit/scripts/') ||
    file.startsWith('test/unit/docs-tooling/') ||
    file.startsWith('test/unit/agent-config/') ||
    /^test\/unit\/check-[^/]+\.test\.(js|mjs|ts)$/.test(file)
  ) {
    return ['scripts'];
  }
  return ['cap'];
}

function classifySingleFile(file) {
  if (isFullSuiteTrigger(file)) {
    return { full: true, reason: `shared/root file changed: ${file}` };
  }
  if (isIgnoredForUnitTests(file)) {
    return { scopes: [] };
  }

  // Sub-projects with isolated test suites
  if (file.startsWith('app/explore/')) return { scopes: ['explore'] };
  if (file.startsWith('app/channel-atlas/')) return { scopes: ['channel-atlas'] };
  if (file.startsWith('app/analytics-explorer/')) return { scopes: ['analytics'] };

  // Skills & parity tests
  if (file.startsWith('skills/') || file.startsWith('.claude/skills/')) {
    return { scopes: ['skills'] };
  }

  // Agent hook scripts (tested in test/unit/agent-config/)
  if (file.startsWith('.github/hooks/') || file.startsWith('.claude/hooks/')) {
    return { scopes: ['scripts'] };
  }

  // Hugo & Hugo-apps (coupled via CSS/JS imports, icon subset, prepaint constants)
  if (file.startsWith('hugo-apps/')) {
    return { scopes: ['hugo-apps', 'hugo'] };
  }
  if (file.startsWith('hugo/') || file === 'hugo.qa.toml' || file === 'hugo.prerelease.toml') {
    return { scopes: ['hugo', 'hugo-apps'] };
  }

  // Scripts (with specific cross-project edges)
  if (file.startsWith('scripts/parsers/')) {
    return { scopes: ['scripts', 'cap', 'hugo'] };
  }
  if (file === 'scripts/lib/background-removal-security-patch.mjs') {
    return { scopes: ['scripts', 'hugo-apps'] };
  }
  if (file === 'scripts/lib/used-sap-icons.cjs' || file === 'scripts/build-icon-subset.cjs') {
    return { scopes: ['scripts', 'hugo'] };
  }
  if (file.startsWith('scripts/')) {
    return { scopes: ['scripts', 'cap'] };
  }

  // CAP backend cross-project edges
  if (file.startsWith('srv/lib/branch/') || file.startsWith('srv/lib/events/')) {
    return { scopes: ['cap', 'hugo-apps', 'analytics'] };
  }
  if (file.startsWith('srv/lib/')) {
    return { scopes: ['cap', 'analytics'] };
  }

  // CAP backend & remaining main-platform modules
  if (CAP_EXACT_FILES.has(file) || CAP_PREFIXES.some((prefix) => file.startsWith(prefix))) {
    return { scopes: ['cap'] };
  }

  // Direct edits inside test/**
  if (file.startsWith('test/')) {
    return { scopes: classifyTestPath(file) };
  }

  // Fail safe: unknown top-level path runs full suite so new directories
  // never silently bypass unit tests.
  return { full: true, reason: `unmapped path: ${file}` };
}

function classifyChangedFiles(files, options = {}) {
  const {
    event = 'pull_request',
    baseBranch = '',
    headBranch = '',
    labels = [],
    forceFull = false,
  } = options;

  const reasons = [];

  if (forceFull) {
    reasons.push('forced full suite');
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }
  if (event === 'push') {
    reasons.push(`push event (${headBranch || 'branch'}) runs full suite`);
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }
  if (baseBranch === 'main' && headBranch === 'DEV') {
    reasons.push('DEV -> main promotion PR runs full suite');
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }
  if (labels.some((l) => String(l).trim().toLowerCase() === 'run-full-tests')) {
    reasons.push('PR label run-full-tests present');
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }
  if (!Array.isArray(files)) {
    reasons.push('changed-file list unavailable — failing safe to full suite');
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }

  const scopes = makeEmptyScopes();
  let runFull = false;

  for (const raw of files) {
    const file = normalizePath(raw).trim();
    if (!file) continue;
    const res = classifySingleFile(file);
    if (res.full) {
      runFull = true;
      reasons.push(res.reason);
      break;
    }
    for (const s of res.scopes) {
      scopes[s] = true;
    }
  }

  if (runFull) {
    return { scopes: makeAllScopes(), runFull: true, reasons };
  }

  const active = ALL_SCOPES.filter((s) => scopes[s]);
  if (active.length === 0) {
    reasons.push('only docs/metadata/non-unit paths changed — skipping unit suites');
  } else {
    reasons.push(`scoped to: ${active.join(', ')}`);
  }

  return { scopes, runFull: false, reasons };
}

function getGitChangedFiles(base, head) {
  const range = `${base}...${head}`;
  const out = execFileSync('git', ['diff', '--name-only', range], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function toOutputKey(scope) {
  return scope.replace(/-/g, '_');
}

function parseArgs(argv) {
  const opts = {
    base: null,
    head: 'HEAD',
    event: process.env.GITHUB_EVENT_NAME || 'pull_request',
    baseBranch: process.env.GITHUB_BASE_REF || '',
    headBranch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || '',
    labels: (process.env.PR_LABELS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    forceFull: false,
    githubOutput: null,
    json: false,
    files: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base') opts.base = argv[++i];
    else if (arg === '--head') opts.head = argv[++i];
    else if (arg === '--event') opts.event = argv[++i];
    else if (arg === '--base-branch') opts.baseBranch = argv[++i];
    else if (arg === '--head-branch') opts.headBranch = argv[++i];
    else if (arg === '--labels') {
      opts.labels = (argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--force-full') opts.forceFull = true;
    else if (arg === '--github-output') opts.githubOutput = argv[++i];
    else if (arg === '--json') opts.json = true;
    else if (arg === '--files') {
      opts.files = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        opts.files.push(argv[++i]);
      }
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let files = opts.files;

  if (files === null && opts.event !== 'push' && !opts.forceFull) {
    if (opts.base) {
      try {
        files = getGitChangedFiles(opts.base, opts.head);
      } catch (err) {
        console.error(`[classify-ci-scopes] git diff failed (${err.message}); failing safe to full suite`);
        files = null;
      }
    } else {
      files = null;
    }
  }

  const result = classifyChangedFiles(files, opts);
  const summary = result.reasons.join('; ');

  if (opts.githubOutput) {
    const lines = [`run_full=${result.runFull}`];
    for (const scope of ALL_SCOPES) {
      lines.push(`${toOutputKey(scope)}=${result.scopes[scope]}`);
    }
    lines.push(`summary=${summary.replace(/[\r\n]+/g, ' ')}`);
    fs.appendFileSync(opts.githubOutput, lines.join('\n') + '\n', 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify({ ...result, fileCount: Array.isArray(files) ? files.length : null }, null, 2));
  } else {
    const active = ALL_SCOPES.filter((s) => result.scopes[s]);
    console.log(`[classify-ci-scopes] ${summary}`);
    console.log(`[classify-ci-scopes] active projects: ${active.length ? active.map((s) => `unit-${s}`).join(', ') : '(none)'}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  ALL_SCOPES,
  HUGO_APPS_UNIT_FILES,
  HUGO_UNIT_FILES,
  SKILLS_UNIT_FILES,
  classifyChangedFiles,
  classifySingleFile,
  isFullSuiteTrigger,
  isIgnoredForUnitTests,
  normalizePath,
  toOutputKey,
};
