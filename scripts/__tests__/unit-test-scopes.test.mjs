import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';
import {
  ALL_UNIT_INCLUDE,
  BASE_UNIT_EXCLUDE,
  HUGO_APPS_TEST_INCLUDES,
  HUGO_TEST_INCLUDES,
  SKILLS_TEST_INCLUDES,
  UNIT_SCOPE_DEFINITIONS,
  UNIT_SCOPE_NAMES,
} from '../unit-test-scopes.mjs';

const require = createRequire(import.meta.url);
const {
  ALL_SCOPES,
  HUGO_APPS_UNIT_FILES,
  HUGO_UNIT_FILES,
  SKILLS_UNIT_FILES,
  classifyChangedFiles,
  toOutputKey,
} = require('../classify-ci-scopes.cjs');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function expandPatterns(include, exclude) {
  const excludePatterns = [
    ...exclude.flatMap((p) => (p.includes('*') ? [p] : [p, `${p}/**`])),
    '**/node_modules/**',
    '.worktrees/**',
    '.claude/worktrees/**',
  ];
  const matched = new Set();
  for (const pattern of include) {
    for (const file of fs.globSync(pattern, { cwd: REPO_ROOT, exclude: excludePatterns })) {
      const normalized = file.replace(/\\/g, '/');
      if (fs.statSync(path.join(REPO_ROOT, normalized)).isFile()) {
        matched.add(normalized);
      }
    }
  }
  return matched;
}

const REL_IMPORT_RX = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.\.?\/[^'"\n]+)['"]/g;
const ROOT_JOIN_RX = /(?:join|resolve)\s*\([^)\n]*['"]((?:\.\.\/)*[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)+)['"]/g;
const DIRECT_FS_RX = /(?:readFileSync|existsSync|readdirSync|statSync)\s*\(\s*['"]([^'"\n]+)['"]/g;
const EXTENSIONS = ['', '.js', '.mjs', '.cjs', '.ts', '.vue', '.json'];

function extractReferencedRepoFiles(testFile) {
  const absFile = path.join(REPO_ROOT, testFile);
  const dir = path.dirname(absFile);
  const src = fs.readFileSync(absFile, 'utf8');
  const targets = new Set();

  for (const rx of [REL_IMPORT_RX, ROOT_JOIN_RX, DIRECT_FS_RX]) {
    rx.lastIndex = 0;
    let match;
    while ((match = rx.exec(src))) {
      const raw = match[1];
      for (const base of [dir, REPO_ROOT]) {
        const full = path.resolve(base, raw);
        if (!full.startsWith(REPO_ROOT + path.sep)) continue;
        const hit = EXTENSIONS.map((ext) => full + ext).find(
          (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
        );
        if (hit) {
          const rel = path.relative(REPO_ROOT, hit).replace(/\\/g, '/');
          if (!rel.startsWith('node_modules/') && !rel.startsWith('test/')) {
            targets.add(rel);
          }
          break;
        }
      }
    }
  }
  return targets;
}

describe('unit-test-scopes partition invariants', () => {
  it('partitions the monolithic `unit` project with zero gaps and zero overlaps', () => {
    const fullSet = expandPatterns(ALL_UNIT_INCLUDE, BASE_UNIT_EXCLUDE);
    expect(fullSet.size).toBeGreaterThan(500);

    const seenBy = new Map();
    const overlaps = [];

    for (const [scopeName, def] of Object.entries(UNIT_SCOPE_DEFINITIONS)) {
      const files = expandPatterns(def.include, def.exclude);
      expect(files.size, `scope ${scopeName} should match at least one test file`).toBeGreaterThan(0);

      for (const file of files) {
        if (seenBy.has(file)) {
          overlaps.push(`${file} matched by both ${seenBy.get(file)} and ${scopeName}`);
        } else {
          seenBy.set(file, scopeName);
        }
      }
    }

    expect(overlaps, 'unit scopes must be pairwise disjoint').toEqual([]);

    const missingFromScopes = [...fullSet].filter((f) => !seenBy.has(f)).sort();
    const extraInScopes = [...seenBy.keys()].filter((f) => !fullSet.has(f)).sort();

    expect(missingFromScopes, 'every unit test must belong to a scope').toEqual([]);
    expect(extraInScopes, 'no scope may include files outside the unit project').toEqual([]);
  });

  it('routes every real cross-scope repo file referenced by a test back to that test scope', () => {
    const missingRoutes = [];

    for (const [scopeName, def] of Object.entries(UNIT_SCOPE_DEFINITIONS)) {
      const files = expandPatterns(def.include, def.exclude);
      for (const testFile of files) {
        for (const target of extractReferencedRepoFiles(testFile)) {
          const cls = classifyChangedFiles([target]);
          if (!cls.scopes[scopeName]) {
            missingRoutes.push(`${scopeName} test ${testFile} references ${target} (classifier missed ${scopeName})`);
          }
        }
      }
    }

    expect(
      missingRoutes,
      'Every repo file imported/read by a test must trigger that test scope in classify-ci-scopes.cjs',
    ).toEqual([]);
  });

  it('keeps classify-ci-scopes.cjs in sync with unit-test-scopes.mjs', () => {
    expect(ALL_SCOPES).toEqual(UNIT_SCOPE_NAMES);

    const exactTestFiles = (list) =>
      new Set(list.filter((p) => p.startsWith('test/') && !p.includes('*')));

    expect(HUGO_APPS_UNIT_FILES).toEqual(exactTestFiles(HUGO_APPS_TEST_INCLUDES));
    expect(HUGO_UNIT_FILES).toEqual(exactTestFiles(HUGO_TEST_INCLUDES));
    expect(SKILLS_UNIT_FILES).toEqual(exactTestFiles(SKILLS_TEST_INCLUDES));
  });

  it('wires every scope, label triggers, and the `unit` gate job in .github/workflows/unit-tests.yml', () => {
    const workflow = yaml.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/unit-tests.yml'), 'utf8'),
    );
    expect(workflow.on.pull_request.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled']),
    );
    expect(workflow.jobs.changes).toBeDefined();
    expect(workflow.jobs.unit).toBeDefined();
    expect(workflow.jobs.unit.if).toBe('always()');

    for (const scope of UNIT_SCOPE_NAMES) {
      const jobName = `unit-${scope}`;
      const outputKey = toOutputKey(scope);
      expect(workflow.jobs.changes.outputs[outputKey], `changes.outputs.${outputKey}`).toBeDefined();
      expect(workflow.jobs[jobName], `job ${jobName}`).toBeDefined();
      expect(workflow.jobs.unit.needs, `unit.needs includes ${jobName}`).toContain(jobName);
    }
  });
});

describe('classifyChangedFiles', () => {
  const activeScopes = (files, options) => {
    const res = classifyChangedFiles(files, options);
    return {
      runFull: res.runFull,
      active: ALL_SCOPES.filter((s) => res.scopes[s]).sort(),
    };
  };

  it('skips all unit scopes for ordinary docs, metadata, standalone MTAs, and non-unit test tiers', () => {
    expect(
      activeScopes([
        'docs/developers/architecture/build.md',
        'README.md',
        'CLAUDE.md',
        'openspec/changes/foo/proposal.md',
        'approuter-activity-badges/xs-app.json',
        'mta-activity-badges-redirect.yaml',
        'deploy/activity-badges-redirect-prod.mtaext',
        '.github/workflows/activity-badges-redirect.yml',
        'test/e2e/admin-smoke.test.ts',
        'test/smoke/homepage.smoke.test.js',
        'test/hybrid/sample.test.js',
      ]),
    ).toEqual({ runFull: false, active: [] });
  });

  it('still runs tests for workflows and test-guarded doc/spec files', () => {
    expect(activeScopes(['.github/workflows/rebuild-content.yml'])).toEqual({
      runFull: false,
      active: ['cap', 'scripts'],
    });
    expect(activeScopes(['docs/.vitepress/config.ts'])).toEqual({
      runFull: false,
      active: ['cap', 'scripts'],
    });
    expect(
      activeScopes(['docs/public/downloads/product-naming/product-naming-source-2026-12-03.json']),
    ).toEqual({
      runFull: false,
      active: ['cap'],
    });
    expect(activeScopes(['docs/authors/tutorial-repo-dispatch.yml'])).toEqual({
      runFull: false,
      active: ['scripts'],
    });
  });

  it.each(['.gitleaks.toml', '.gitleaksignore'])('runs scanner-related test scopes for %s changes', file => {
    expect(activeScopes([file])).toEqual({
      runFull: false,
      active: ['cap', 'scripts'],
    });
  });

  it('isolates standalone frontend sub-projects and skills', () => {
    expect(activeScopes(['app/explore/src/App.vue'])).toEqual({
      runFull: false,
      active: ['explore'],
    });
    expect(activeScopes(['app/channel-atlas/src/graph.ts'])).toEqual({
      runFull: false,
      active: ['channel-atlas'],
    });
    expect(activeScopes(['app/analytics-explorer/src/views/SurveyReport.vue'])).toEqual({
      runFull: false,
      active: ['analytics'],
    });
    const ontologyRes = classifyChangedFiles(['app/ontology-studio/src/App.tsx']);
    expect(ontologyRes.runFull).toBe(false);
    expect(ontologyRes.ontologyStudio).toBe(true);
    expect(ALL_SCOPES.filter((s) => ontologyRes.scopes[s])).toEqual([]);
    const ontologyPresetsRes = classifyChangedFiles(['app/ontology-studio/src/lib/sparql-presets.ts']);
    expect(ontologyPresetsRes.runFull).toBe(false);
    expect(ontologyPresetsRes.ontologyStudio).toBe(true);
    expect(ALL_SCOPES.filter((s) => ontologyPresetsRes.scopes[s])).toEqual(['cap']);
    const pkgOntologyRes = classifyChangedFiles(['packages/ontology/validator.js']);
    expect(pkgOntologyRes.ontologyStudio).toBe(true);
    expect(activeScopes(['skills/sap-tutorial-author/SKILL.md'])).toEqual({
      runFull: false,
      active: ['skills'],
    });
    expect(activeScopes(['.claude/skills/sap-tutorial-author/SKILL.md'])).toEqual({
      runFull: false,
      active: ['skills'],
    });
  });

  it('captures verified cross-project edges', () => {
    expect(activeScopes(['hugo-apps/src/browse/BrowsePage.vue'])).toEqual({
      runFull: false,
      active: ['hugo', 'hugo-apps', 'scripts'],
    });
    expect(activeScopes(['hugo/assets/js/os-toggle.ts'])).toEqual({
      runFull: false,
      active: ['hugo', 'hugo-apps', 'scripts'],
    });
    expect(activeScopes(['hugo/layouts/partials/head.html'])).toEqual({
      runFull: false,
      active: ['cap', 'hugo', 'hugo-apps', 'scripts'],
    });
    expect(activeScopes(['srv/lib/spec-to-sql.mjs'])).toEqual({
      runFull: false,
      active: ['analytics', 'cap', 'scripts'],
    });
    expect(activeScopes(['srv/lib/branch/profile-fields.js'])).toEqual({
      runFull: false,
      active: ['analytics', 'cap', 'hugo-apps', 'scripts'],
    });
    expect(activeScopes(['srv/lib/events/region-from-location.js'])).toEqual({
      runFull: false,
      active: ['analytics', 'cap', 'hugo-apps', 'scripts'],
    });
    expect(activeScopes(['scripts/parsers/options.ts'])).toEqual({
      runFull: false,
      active: ['cap', 'hugo', 'scripts'],
    });
    expect(activeScopes(['scripts/lib/background-removal-security-patch.mjs'])).toEqual({
      runFull: false,
      active: ['hugo-apps', 'scripts'],
    });
    expect(activeScopes(['srv/admin-service.js'])).toEqual({
      runFull: false,
      active: ['cap', 'scripts'],
    });
    expect(activeScopes(['approuter/xs-app.json'])).toEqual({
      runFull: false,
      active: ['cap', 'scripts'],
    });
    expect(activeScopes(['data/browse.json'])).toEqual({
      runFull: false,
      active: ['cap', 'hugo', 'hugo-apps', 'scripts'],
    });
  });

  it('routes direct test-file edits to the owning scope', () => {
    expect(activeScopes(['test/unit/hugo/header-shellbar-tooltips.test.ts'])).toEqual({
      runFull: false,
      active: ['hugo'],
    });
    expect(activeScopes(['test/unit/os-toggle.test.ts'])).toEqual({
      runFull: false,
      active: ['hugo'],
    });
    expect(activeScopes(['test/unit/hugo-apps/related-graph-videos.test.ts'])).toEqual({
      runFull: false,
      active: ['hugo-apps'],
    });
    expect(activeScopes(['test/unit/check-workflow-pins.test.ts'])).toEqual({
      runFull: false,
      active: ['scripts'],
    });
    expect(activeScopes(['test/unit/author-skills-parity.test.js'])).toEqual({
      runFull: false,
      active: ['skills'],
    });
    expect(activeScopes(['test/admin-service.test.js'])).toEqual({
      runFull: false,
      active: ['cap'],
    });
  });

  it('escalates to full suite on shared/root files, push, promotion PR, label, or unknown paths', () => {
    const allSorted = [...ALL_SCOPES].sort();

    for (const file of [
      'package.json',
      'package-lock.json',
      'vitest.config.ts',
      'db/schema.cds',
      'packages/core/index.js',
      'patches/cds-caching+2.1.0.patch',
      '.github/workflows/unit-tests.yml',
      '.github/actions/setup-unit-deps/action.yml',
      'test/helpers/mock-db.js',
      'brand-new-top-level-dir/index.js',
    ]) {
      expect(activeScopes([file]), `trigger: ${file}`).toEqual({
        runFull: true,
        active: allSorted,
      });
    }

    expect(activeScopes(['docs/README.md'], { event: 'push', headBranch: 'DEV' })).toEqual({
      runFull: true,
      active: allSorted,
    });
    expect(
      activeScopes(['docs/README.md'], {
        event: 'pull_request',
        baseBranch: 'main',
        headBranch: 'DEV',
      }),
    ).toEqual({
      runFull: true,
      active: allSorted,
    });
    expect(
      activeScopes(['docs/README.md'], {
        event: 'pull_request',
        labels: ['run-full-tests'],
      }),
    ).toEqual({
      runFull: true,
      active: allSorted,
    });
    expect(activeScopes(null)).toEqual({
      runFull: true,
      active: allSorted,
    });
  });
});
