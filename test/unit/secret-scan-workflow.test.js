import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

it('scans full checked-out history without pulling unrelated branches into PR checks', () => {
  const workflow = parse(readFileSync('.github/workflows/secret-scan.yml', 'utf8'));
  const steps = workflow.jobs.gitleaks.steps;
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
  expect(checkout.with['fetch-depth']).toBe(0);
  const scan = steps.find(step => step.name === 'Scan for secrets').run;
  expect(scan).toContain('--log-opts="--full-history HEAD"');
  expect(scan).toContain('--config .gitleaks.toml');
  expect(scan).toContain('--redact');
  expect(scan).not.toContain('--all');
  expect(scan).not.toContain('--baseline-path');
  expect(steps.find(step => step.name === 'Verify scanner coverage of documentation and tests').run)
    .toContain('node scripts/check-secret-scan-coverage.cjs');
});

it('does not exempt entire paths or commits globally', () => {
  const config = readFileSync('.gitleaks.toml', 'utf8');
  const global = config.split('[allowlist]')[1];
  expect(global).toBeDefined();
  expect(global).not.toMatch(/^\s*(paths|commits)\s*=/m);
  expect(config).toContain('condition = "AND"');
});
