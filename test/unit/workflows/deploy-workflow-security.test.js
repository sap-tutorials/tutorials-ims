import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { discoverPublishingWorkflows } from '../../../scripts/lib/content-credential-dependencies.mjs';

const WORKFLOW_PATH = '.github/workflows/deploy.yml';

describe('deploy.yml security hardening (#3612)', () => {
  const raw = readFileSync(WORKFLOW_PATH, 'utf8');
  const workflow = parse(raw);

  it('never interpolates secrets, inputs, github.event, or any ${{ ... }} expression inside run: blocks', () => {
    const violations = [];

    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      for (const [idx, step] of (job.steps ?? []).entries()) {
        if (typeof step.run !== 'string') continue;
        const label = `${jobName}[${idx}] (${step.name ?? 'unnamed'})`;

        if (/\$\{\{\s*secrets\./i.test(step.run)) {
          violations.push(`${label}: direct secrets.* interpolation in run`);
        }
        if (/\$\{\{\s*inputs\./i.test(step.run)) {
          violations.push(`${label}: direct inputs.* interpolation in run`);
        }
        if (/\$\{\{\s*github\.event\./i.test(step.run)) {
          violations.push(`${label}: direct github.event.* interpolation in run`);
        }
        if (/\$\{\{/.test(step.run)) {
          violations.push(`${label}: GitHub Actions expression interpolation in run`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('enforces refs/heads/main for prod deployments via job condition and pre-checkout fail-fast guards', () => {
    const deployJob = workflow.jobs.deploy;
    expect(deployJob.if).toBe("inputs.environment != 'prod' || github.ref == 'refs/heads/main'");

    for (const jobName of ['validate-mtaext-substitution', 'deploy']) {
      const steps = workflow.jobs[jobName].steps;
      const guardIdx = steps.findIndex(
        (step) => step.name === 'Enforce main branch for prod deployments',
      );
      const checkoutIdx = steps.findIndex((step) =>
        step.uses?.startsWith('actions/checkout@'),
      );

      expect(guardIdx, `${jobName} must include prod main-branch guard`).toBeGreaterThanOrEqual(0);
      expect(checkoutIdx, `${jobName} must include checkout`).toBeGreaterThan(guardIdx);

      const guard = steps[guardIdx];
      expect(guard.env?.DEPLOY_ENV).toBe('${{ inputs.environment }}');
      expect(guard.run).toContain('"$DEPLOY_ENV" = "prod"');
      expect(guard.run).toContain('"$GITHUB_REF" != "refs/heads/main"');
      expect(guard.run).toContain('exit 1');
    }

    expect(workflow.concurrency).toEqual({
      group: 'deploy-${{ inputs.environment }}',
      'cancel-in-progress': false,
    });
  });

  it('keeps deploy job read-only on repository contents/PRs and isolates GitHub write steps from secrets', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });

    const deployPerms = workflow.jobs.deploy.permissions;
    expect(deployPerms).toEqual({
      contents: 'read',
      packages: 'read',
    });

    expect(workflow.jobs['record-release'].permissions).toEqual({
      contents: 'write',
    });
    expect(workflow.jobs['comment-hdi-tripwire'].permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
    });

    for (const writeJobName of ['record-release', 'comment-hdi-tripwire']) {
      const serialized = JSON.stringify(workflow.jobs[writeJobName]);
      expect(serialized, `${writeJobName} must not hold secrets.*`).not.toMatch(/\bsecrets\./i);
    }
  });

  it('pins CF CLI and MultiApps plugin versions with verified SHA-256 digests', () => {
    expect(workflow.env.CF_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(workflow.env.CF_CLI_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(workflow.env.CF_MULTIAPPS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(workflow.env.CF_MULTIAPPS_SHA256).toMatch(/^[0-9a-f]{64}$/);

    const steps = workflow.jobs.deploy.steps;
    const cfCliStep = steps.find((step) => step.name === 'Install CF CLI');
    const mtaPluginStep = steps.find((step) => step.name === 'Install CF MTA plugin');

    expect(cfCliStep?.run).toContain("--proto '=https' --tlsv1.2 -fsSL");
    expect(cfCliStep?.run).toContain('sha256sum -c -');
    expect(cfCliStep?.run).not.toContain('packages.cloudfoundry.org/stable');

    expect(mtaPluginStep?.run).toContain("--proto '=https' --tlsv1.2 -fsSL");
    expect(mtaPluginStep?.run).toContain('sha256sum -c -');
    expect(mtaPluginStep?.run).not.toMatch(/cf install-plugin\s+multiapps\b/);
  });

  it('binds publishing credentials strictly via env without introducing discovery gaps', () => {
    const discovery = discoverPublishingWorkflows({ [WORKFLOW_PATH]: raw });
    expect(discovery.gaps).toEqual([]);
    for (const ref of discovery.references) {
      expect(ref.locations).toEqual(['environment-variable']);
    }
  });
});
