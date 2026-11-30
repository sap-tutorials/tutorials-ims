import { describe, it, expect, vi } from 'vitest';
import { discoverPublishingWorkflows } from '../../scripts/lib/content-credential-dependencies.mjs';

// No source-inspection regression may inherit authenticated workstation access.
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('External CLI disabled in discovery tests'); }) }));
const PATH = '.github/workflows/publish.yml';
const inspect = contents => discoverPublishingWorkflows({ [PATH]: contents });

describe('publishing workflow dependency hints', () => {
  it('discovers both direct aliases in conditional expressions without emitting source values', () => {
    const result = inspect('jobs:\n  publish:\n    env:\n      KEY: ${{ inputs.target == \'qa\' && secrets.CONTENT_API_KEY_QA || secrets.CONTENT_API_KEY }}\n');
    expect(result.references.map(row => row.alias)).toEqual(['CONTENT_API_KEY', 'CONTENT_API_KEY_QA']);
    expect(result.references[0]).toMatchObject({ workflow: PATH, job: 'publish', locations: ['environment-variable'] });
    expect(result.completeLiveMapping).toBe(false);
    expect(JSON.stringify(result)).not.toContain('inputs.target');
  });
  it('handles constant bracket notation and case-insensitive GitHub names', () => {
    expect(inspect('jobs:\n  publish:\n    env:\n      KEY: ${{ secrets["content_api_key"] }}\n').references[0].alias).toBe('CONTENT_API_KEY');
  });
  it('does not mistake alias mentions in comments, legacy outputs or empty environment values for secret consumers', () => {
    const result = inspect('# CONTENT_API_KEY\njobs:\n  drift:\n    env:\n      CONTENT_API_KEY: ""\n    steps:\n      - run: echo "api_key_secret=CONTENT_API_KEY"\n');
    expect(result.references).toEqual([]);
  });
  it('maps workflow-level environment references to each inheriting job', () => {
    const result = inspect('env:\n  KEY: ${{ secrets.CONTENT_API_KEY }}\njobs:\n  one:\n    runs-on: ubuntu-latest\n  two:\n    runs-on: ubuntu-latest\n');
    expect(result.references.map(row => row.job)).toEqual(['one', 'two']);
  });
  it('flags indirect secret lookup rather than silently reporting an empty scope', () => {
    expect(inspect('jobs:\n  publish:\n    env:\n      KEY: ${{ secrets[steps.target.outputs.secret_name] }}\n').gaps)
      .toContainEqual({ workflow: PATH, job: 'publish', code: 'indirect-secret-access' });
  });
  it.each([
    'jobs:\n  caller:\n    uses: fixture-org/fixture-repo/.github/workflows/publish.yml@main\n    secrets: inherit\n',
    'jobs:\n  caller:\n    uses: fixture-org/fixture-repo/.github/workflows/publish.yml@main\n    secrets:\n      KEY: ${{ secrets.CONTENT_API_KEY }}\n',
  ])('flags reusable workflow secret forwarding', source => {
    expect(inspect(source).gaps).toContainEqual({ workflow: PATH, job: 'caller', code: 'reusable-workflow-forwarding' });
  });
  it('flags job-environment secret precedence for reviewed resolution', () => {
    const result = inspect('jobs:\n  publish:\n    environment: dev\n    env:\n      KEY: ${{ secrets.CONTENT_API_KEY }}\n');
    expect(result.gaps).toContainEqual({ workflow: PATH, job: 'publish', code: 'job-environment-override' });
  });
  it('rejects malformed/cyclic/unbounded or unsafe-path input without revealing source', () => {
    for (const files of [
      { [PATH]: 'jobs: [sensitive-test-marker' },
      { '../private.yml': 'jobs: {}' },
      { [PATH]: 'jobs:\n  cycle: &cycle\n    env: *cycle\n' },
      { [PATH]: 'jobs:\n  invalid: []\n' },
      { [PATH]: 'jobs:\n  invalid:\n    env:\n      KEY: ${{ secrets.CONTENT_API_KEY\n' },
      { [PATH]: 'sensitive-test-marker' },
    ]) {
      expect(() => discoverPublishingWorkflows(files)).toThrow('raw source withheld');
      try { discoverPublishingWorkflows(files); } catch (error) { expect(error.message).not.toContain('sensitive-test-marker'); }
    }
  });
});
