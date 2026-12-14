// test/unit/3449-fork-rules-guard.test.js
//
// Issue #3449:
// Verifies the no-secret `fork-rules-guard` job in
// `.github/workflows/tutorial-pr.yml.template` that runs on fork PRs
// (`head.repo.full_name != github.repository`):
//   1. Structural workflow safety checks (least-privilege `contents: read`,
//      `persist-credentials: false`, zero `secrets.*` references, distinct
//      heredoc delimiter so existing sync-script tests stay unaffected).
//   2. Executing the literal embedded `FORK_GUARD_EOF` Node script:
//      - Fails (exit 1 + `::error`) on cleartext `[x]` MCQ options, cleartext
//        `###Match` text/AI answers, or cleartext `[CODECHECK_N] ###ReferenceSolution`.
//      - Passes (exit 0 + informational `::notice`) on sanitized `@stored-in-ims`
//        files, `[AUTOAUTHOR_*]` / `[ASSERT_N]` / `[GRADING_CONTEXT]` /
//        `[CODECHECK_N]` without reference solutions, and Markdown-only PRs.

import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const TPL_PATH = path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template');

function extractForkGuardJob() {
  const raw = fs.readFileSync(TPL_PATH, 'utf8');
  const idx = raw.indexOf('\n  fork-rules-guard:');
  if (idx < 0) throw new Error('Could not find fork-rules-guard job in tutorial-pr.yml.template');
  return raw.slice(idx);
}

function extractForkGuardNodeScript() {
  const raw = fs.readFileSync(TPL_PATH, 'utf8');
  const m = raw.match(/node - <<'FORK_GUARD_EOF'\r?\n([\s\S]*?)\r?\n\s*FORK_GUARD_EOF/);
  if (!m) throw new Error('Could not find FORK_GUARD_EOF heredoc in tutorial-pr.yml.template');
  return m[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}

async function runGuardScript(filesMap, changedList) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-guard-3449-'));
  try {
    for (const [relPath, content] of Object.entries(filesMap)) {
      const fullPath = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }
    const scriptPath = path.join(tmpDir, '_guard.cjs');
    fs.writeFileSync(scriptPath, extractForkGuardNodeScript(), 'utf8');
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath], {
        cwd: tmpDir,
        env: {
          ...process.env,
          CHANGED_RULES_FILES: changedList.join('\n'),
          TARGET_REPO: 'sap-tutorials/meta-tutorials',
        },
      });
      return { exitCode: 0, stdout, stderr };
    } catch (err) {
      return {
        exitCode: typeof err.code === 'number' ? err.code : 1,
        stdout: err.stdout || '',
        stderr: err.stderr || '',
      };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('#3449 — Fork PR cleartext rules.vr guard in tutorial-pr.yml.template', () => {
  it('configures fork-rules-guard as least-privilege and secret-free', () => {
    const job = extractForkGuardJob();
    expect(job).toContain('github.event.pull_request.head.repo.full_name != github.repository');
    expect(job).toContain('contents: read');
    expect(job).toContain('persist-credentials: false');
    expect(job).not.toMatch(/secrets\./);
  });

  it('blocks a fork PR containing a cleartext [x] MCQ answer', async () => {
    const rules = [
      '[VALIDATE_1]',
      '###Rule',
      'single-choice',
      '',
      '###Question',
      'Which command creates a linked worktree?',
      '',
      '###Match',
      '[ ] git fork',
      '[x] git worktree add',
      '[VALIDATE_1]',
      '',
    ].join('\n');

    const res = await runGuardScript(
      { 'tutorials/sample-slug/rules.vr': rules },
      ['tutorials/sample-slug/rules.vr'],
    );
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('::error file=tutorials/sample-slug/rules.vr::');
    expect(res.stderr).toContain('cleartext [x] choice answer in [VALIDATE_1]');
    expect(res.stderr).toContain('Git worktree');
  });

  it('blocks a fork PR containing a cleartext ###Match text/AI answer', async () => {
    const rules = [
      '[VALIDATE_2]',
      '###Rule',
      'exact-match',
      '',
      '###Grading',
      'ai-judged',
      '',
      '###Question',
      'Explain why squash merge is enforced.',
      '',
      '###Match',
      'Squash merge removes transient cleartext commits from main.',
      '[VALIDATE_2]',
      '',
    ].join('\n');

    const res = await runGuardScript(
      { 'tutorials/sample-slug/rules.vr': rules },
      ['tutorials/sample-slug/rules.vr'],
    );
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('cleartext ###Match answer in [VALIDATE_2]');
  });

  it('blocks a fork PR containing a cleartext [CODECHECK_N] ###ReferenceSolution', async () => {
    const rules = [
      '[CODECHECK_3]',
      '###Goal',
      'Write a CDS service definition.',
      '',
      '###Language',
      'cds',
      '',
      '###ReferenceSolution',
      'service CatalogService { entity Books { key ID : UUID; } }',
      '[CODECHECK_3]',
      '',
    ].join('\n');

    const res = await runGuardScript(
      { 'tutorials/sample-slug/rules.vr': rules },
      ['tutorials/sample-slug/rules.vr'],
    );
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('cleartext ###ReferenceSolution in [CODECHECK_3]');
  });

  it('allows a fork PR with properly sanitized @stored-in-ims rules.vr and non-secret directives', async () => {
    const rules = [
      '[GRADING_CONTEXT]',
      'Accept equivalent CAP CDS syntax.',
      '[GRADING_CONTEXT]',
      '',
      '[VALIDATE_1]',
      '###Rule',
      'multiple-choice',
      '',
      '###Question',
      'Pick valid options.',
      '',
      '###Match',
      '@stored-in-ims',
      '[ ] Option A',
      '[ ] Option B',
      '[VALIDATE_1]',
      '',
      '[VALIDATE_2]',
      '###Rule',
      'exact-match',
      '',
      '###Question',
      'Enter the CLI command.',
      '',
      '###Match',
      '@stored-in-ims',
      '[VALIDATE_2]',
      '',
      '[CODECHECK_3]',
      '###Goal',
      'Provide a valid service.',
      '',
      '###ReferenceSolution',
      '@stored-in-ims',
      '[CODECHECK_3]',
      '',
      '[CODECHECK_4]',
      '###Goal',
      'Goal-only codecheck without reference solution.',
      '[CODECHECK_4]',
      '',
      '[AUTOAUTHOR_5]',
      '[ASSERT_6]',
      'cmd: node -v',
      '[ASSERT_6]',
      '',
    ].join('\n');

    const res = await runGuardScript(
      { 'tutorials/sample-slug/rules.vr': rules },
      ['tutorials/sample-slug/rules.vr'],
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('::notice title=Fork pull request::');
    expect(res.stderr).toBe('');
  });

  it('allows a Markdown-only fork PR with no changed rules.vr files and emits guidance notice', async () => {
    const res = await runGuardScript({}, []);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('::notice title=Fork pull request::');
    expect(res.stdout).toContain('branch or Git worktree');
    expect(res.stderr).toBe('');
  });
});
