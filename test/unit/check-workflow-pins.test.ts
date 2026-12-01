import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { checkWorkflowSource, checkWorkflowPins } = require('../../scripts/check-workflow-pins.cjs');
const sha = 'a'.repeat(40);
const temporaryRoots: string[] = [];
const workflow = (uses: string) => 'jobs:\n  build:\n    steps:\n      - uses: ' + uses + '\n';

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('workflow reference hardening', () => {
  it.each(['actions/checkout@v4', 'owner/repo@main', 'owner/repo@abcdef0', 'docker://alpine:latest', '$' + '{{ inputs.action }}'])('rejects mutable or unresolved reference %s', (uses) => {
    expect(checkWorkflowSource(workflow(uses), 'example.yml')).toHaveLength(1);
  });

  it.each(['actions/checkout@' + sha, 'owner/repo/path/to/action@' + sha, './.github/actions/local', 'docker://alpine@sha256:' + 'b'.repeat(64)])('accepts immutable or local reference %s', (uses) => {
    expect(checkWorkflowSource(workflow(uses), 'example.yml')).toEqual([]);
  });

  it('checks reusable workflows at job level', () => {
    expect(checkWorkflowSource('jobs:\n  reusable:\n    uses: owner/repo/.github/workflows/build.yml@main\n', 'reuse.yml')[0]).toContain('jobs.reusable.uses');
  });

  it('checks quoted, flow-style, folded and aliased YAML values', () => {
    const source = "action: &action actions/checkout@v4\njobs:\n  build:\n    steps:\n      - {uses: 'actions/checkout@v4'}\n      - uses: >-\n          actions/checkout@v4\n      - uses: *action\n";
    expect(checkWorkflowSource(source, 'syntax.yml')).toHaveLength(3);
  });

  it('ignores comments, shell script text, and action inputs named uses', () => {
    const source = "# uses: actions/checkout@v4\njobs:\n  build:\n    steps:\n      - run: |\n          echo 'uses: actions/checkout@v4'\n      - uses: owner/repo@" + sha + '\n        with:\n          uses: a regular input\n';
    expect(checkWorkflowSource(source, 'shell.yml')).toEqual([]);
  });

  it('reports malformed YAML and non-string uses values', () => {
    expect(checkWorkflowSource('jobs: [', 'broken.yml')).not.toEqual([]);
    expect(checkWorkflowSource(workflow('null'), 'null.yml')[0]).toContain('found null');
  });

  it('discovers new workflows, composite actions, and both installed templates', () => {
    const root = mkdtempSync(join(tmpdir(), 'workflow-pins-'));
    temporaryRoots.push(root);
    const sources = {
      '.github/workflows/new.yaml': workflow('actions/checkout@v4'),
      '.github/workflows/notify-qa.yml.template': workflow('actions/checkout@v4'),
      'docs/authors/tutorial-repo-dispatch.yml': workflow('actions/checkout@v4'),
      '.github/actions/nested/example/action.yml': 'runs:\n  using: composite\n  steps:\n    - uses: actions/checkout@v4\n',
    };
    for (const [file, source] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), source);
    }
    const result = checkWorkflowPins(root);
    expect(result.files).toHaveLength(4);
    expect(result.errors).toHaveLength(4);
    for (const file of Object.keys(sources)) expect(result.errors.some((error: string) => error.startsWith(file))).toBe(true);
  });
});
