import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

describe('tutorial PR branch metadata', () => {
  const workflow = parse(readFileSync('.github/workflows/tutorial-pr.yml.template', 'utf8'));
  const step = workflow.jobs['pr-qa-and-rules'].steps.find(item => item.name === 'Commit sanitized rules.vr back to PR branch');

  it('passes branch input as data and validates/quotes the refspec', () => {
    expect(step.env.HEAD_REF).toBe('${{ github.event.pull_request.head.ref }}');
    expect(step.run).toContain('git check-ref-format --branch "$HEAD_REF"');
    expect(step.run).toContain('git push origin "HEAD:${HEAD_REF}"');
    expect(step.run).not.toContain('${{');
  });

  it('supports valid Git branch names containing shell metacharacters', () => {
    const result = spawnSync('git', ['check-ref-format', '--branch', 'review-$(id)'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('review-$(id)');
  });

  it('never exposes full CONTENT_API_KEY or org-wide TUTORIALS_APP_PRIVATE_KEY to tutorial PR branches (#CRIT-01)', () => {
    const raw = readFileSync('.github/workflows/tutorial-pr.yml.template', 'utf8');
    expect(raw).not.toContain('secrets.CONTENT_API_KEY');
    expect(raw).not.toContain('secrets.TUTORIALS_APP_PRIVATE_KEY');
    expect(raw).toContain('secrets.CONTENT_STAGING_KEY');
  });

  it('supports dedicated TUTORIALS_DISPATCH_APP_CLIENT_ID and fails clearly when DISPATCH_TOKEN is empty', () => {
    const mintStep = workflow.jobs['pr-qa-and-rules'].steps.find(item => item.id === 'app-token');
    const dispatchStep = workflow.jobs['pr-qa-and-rules'].steps.find(item => item.name === 'Trigger QA Preview Build');
    expect(mintStep.with['client-id']).toContain('vars.TUTORIALS_DISPATCH_APP_CLIENT_ID');
    expect(dispatchStep.run).toContain('if [ -z "${DISPATCH_TOKEN:-}" ]; then');
  });
});
