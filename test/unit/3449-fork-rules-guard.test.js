// test/unit/3449-fork-rules-guard.test.js
//
// Issue #3449:
// Verifies the no-secret `fork-rules-guard` job in
// `.github/workflows/tutorial-pr.yml.template` that runs on fork PRs
// (`head.repo != null && head.repo.full_name != github.repository`):
//   1. Structural workflow safety checks (null head.repo guard, three-dot diff,
//      least-privilege `contents: read`, `persist-credentials: false`, zero
//      `secrets.*` references).
//   2. Executing the literal embedded `FORK_GUARD_EOF` Node script across:
//      - Cleartext `[x]` MCQ, uppercase/indented `[X]` multi-choice, cleartext
//        `###Match` text/AI answers, cleartext `[CODECHECK_N] ###ReferenceSolution`.
//      - Inline `###Match: secret` and inline `###ReferenceSolution: secret`.
//      - Mixed clean + dirty blocks, multiple violations across multiple files,
//        CRLF line endings, and missing closing `[VALIDATE_N]` markers.
//      - Properly sanitized `@stored-in-ims` + non-secret directives and
//        Markdown-only PRs.
//   3. Real `git diff --name-only --diff-filter=d "$BASE_SHA...$HEAD_SHA"` file
//      selection (added, modified, renamed, deleted, and unrelated `main` commits).
//   4. Cleartext-detection parity between `pr-qa-and-rules` (`EOF`) and
//      `fork-rules-guard` (`FORK_GUARD_EOF`).

import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const TPL_PATH = path.join(process.cwd(), '.github', 'workflows', 'tutorial-pr.yml.template');

function dedentBlock(block) {
  const lines = block.split(/\r?\n/);
  let minIndent = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(/^ */);
    if (m && m[0].length < minIndent) minIndent = m[0].length;
  }
  const pad = Number.isFinite(minIndent) ? minIndent : 0;
  return lines.map((line) => line.slice(pad)).join('\n');
}

function extractForkGuardJob() {
  const raw = fs.readFileSync(TPL_PATH, 'utf8');
  const idx = raw.indexOf('\n  fork-rules-guard:');
  if (idx < 0) throw new Error('Could not find fork-rules-guard job in tutorial-pr.yml.template');
  return raw.slice(idx);
}

function extractHeredocNodeScript(delimiter) {
  const raw = fs.readFileSync(TPL_PATH, 'utf8');
  const re = new RegExp(`node - <<'${delimiter}'\\r?\\n([\\s\\S]*?)\\r?\\n\\s*${delimiter}`);
  const m = raw.match(re);
  if (!m) throw new Error(`Could not find ${delimiter} heredoc in tutorial-pr.yml.template`);
  return dedentBlock(m[1]);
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
    fs.writeFileSync(scriptPath, extractHeredocNodeScript('FORK_GUARD_EOF'), 'utf8');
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

async function runSyncScriptCleartextCheck(rulesContent) {
  // Runs the literal `pr-qa-and-rules` EOF script against a stub 200 CAP server
  // and returns whether it reported `modified=1` (i.e. detected cleartext).
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-parity-3449-'));
  try {
    const slug = 'parity-slug';
    const rulesPath = path.join(tmpDir, 'tutorials', slug, 'rules.vr');
    fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
    fs.writeFileSync(rulesPath, rulesContent, 'utf8');
    const ghOut = path.join(tmpDir, 'github_output.txt');
    fs.writeFileSync(ghOut, '', 'utf8');
    const scriptPath = path.join(tmpDir, '_sync.cjs');
    fs.writeFileSync(scriptPath, extractHeredocNodeScript('EOF'), 'utf8');

    await execFileAsync(process.execPath, [scriptPath], {
      cwd: tmpDir,
      env: {
        ...process.env,
        ALL_SLUGS: slug,
        CAP_BASE_URL: `http://127.0.0.1:${port}`,
        CONTENT_API_KEY: 'test-key',
        GITHUB_OUTPUT: ghOut,
      },
    });
    const outText = fs.readFileSync(ghOut, 'utf8');
    return /modified=1/.test(outText);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('#3449 — Fork PR cleartext rules.vr guard in tutorial-pr.yml.template', () => {
  it('configures fork-rules-guard as least-privilege, secret-free, null-repo-safe, and three-dot diffed', () => {
    const job = extractForkGuardJob();
    expect(job).toContain(
      'github.event.pull_request.head.repo != null && github.event.pull_request.head.repo.full_name != github.repository',
    );
    expect(job).toContain('git diff --name-only --diff-filter=d "$BASE_SHA...$HEAD_SHA"');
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

  it('blocks inline cleartext on ###Match: and ###ReferenceSolution: header lines', async () => {
    const rules = [
      '[VALIDATE_1]',
      '###Rule',
      'exact-match',
      '###Question',
      'Inline match test',
      '###Match: secret-inline-answer',
      '[VALIDATE_1]',
      '',
      '[CODECHECK_2]',
      '###Goal',
      'Inline codecheck test',
      '###ReferenceSolution: console.log("secret")',
      '[CODECHECK_2]',
      '',
    ].join('\n');

    const res = await runGuardScript(
      { 'tutorials/inline-slug/rules.vr': rules },
      ['tutorials/inline-slug/rules.vr'],
    );
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('cleartext inline ###Match answer in [VALIDATE_1]');
    expect(res.stderr).toContain('cleartext inline ###ReferenceSolution in [CODECHECK_2]');
  });

  it('catches mixed clean+dirty blocks, indented uppercase [X], CRLF endings, missing close marker, and multi-file violations', async () => {
    const fileA = [
      '[VALIDATE_1]',
      '###Rule',
      'single-choice',
      '###Question',
      'Already clean block',
      '###Match',
      '@stored-in-ims',
      '[ ] A',
      '[ ] B',
      '[VALIDATE_1]',
      '',
      '[VALIDATE_2]',
      '###Rule',
      'multiple-choice',
      '###Question',
      'Dirty indented uppercase block with missing close marker',
      '###Match',
      '  [ ] Wrong',
      '  [X] Right answer',
    ].join('\r\n');

    const fileB = [
      '[VALIDATE_1]',
      '###Rule',
      'exact-match',
      '###Question',
      'Second dirty file',
      '###Match',
      'cleartext-in-second-file',
      '[VALIDATE_1]',
      '',
    ].join('\r\n');

    const res = await runGuardScript(
      {
        'tutorials/slug-a/rules.vr': fileA,
        'tutorials/slug-b/rules.vr': fileB,
      },
      ['tutorials/slug-a/rules.vr', 'tutorials/slug-b/rules.vr'],
    );
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('::error file=tutorials/slug-a/rules.vr::');
    expect(res.stderr).toContain('cleartext [x] choice answer in [VALIDATE_2]');
    expect(res.stderr).toContain('::error file=tutorials/slug-b/rules.vr::');
    expect(res.stderr).toContain('cleartext ###Match answer in [VALIDATE_1]');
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

  it('three-dot git diff selects added/modified/renamed rules.vr and excludes deleted and main-only files', async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-guard-git-3449-'));
    const git = (args) =>
      execFileAsync('git', args, {
        cwd: tmpRepo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });
    try {
      await git(['init', '-b', 'main']);
      for (const rel of [
        'tutorials/kept-deleted/rules.vr',
        'tutorials/old-name/rules.vr',
        'tutorials/main-only/rules.vr',
      ]) {
        const p = path.join(tmpRepo, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, '[AUTOAUTHOR_1]\n', 'utf8');
      }
      await git(['add', '-A']);
      await git(['commit', '-m', 'base']);

      // Branch PR off base
      await git(['checkout', '-b', 'pr-branch']);
      fs.unlinkSync(path.join(tmpRepo, 'tutorials/kept-deleted/rules.vr'));
      fs.mkdirSync(path.join(tmpRepo, 'tutorials/new-name'), { recursive: true });
      fs.renameSync(
        path.join(tmpRepo, 'tutorials/old-name/rules.vr'),
        path.join(tmpRepo, 'tutorials/new-name/rules.vr'),
      );
      fs.mkdirSync(path.join(tmpRepo, 'tutorials/added-slug'), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, 'tutorials/added-slug/rules.vr'), '[AUTOAUTHOR_1]\n', 'utf8');
      await git(['add', '-A']);
      await git(['commit', '-m', 'pr changes']);
      const headSha = (await git(['rev-parse', 'HEAD'])).stdout.trim();

      // Advance main independently with an unrelated rules.vr edit
      await git(['checkout', 'main']);
      fs.writeFileSync(path.join(tmpRepo, 'tutorials/main-only/rules.vr'), '[AUTOAUTHOR_2]\n', 'utf8');
      await git(['add', '-A']);
      await git(['commit', '-m', 'main moves forward']);
      const baseSha = (await git(['rev-parse', 'HEAD'])).stdout.trim();

      const { stdout } = await git([
        'diff',
        '--name-only',
        '--diff-filter=d',
        `${baseSha}...${headSha}`,
      ]);
      const matched = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^tutorials\/[^/]+\/rules\.vr$/.test(s))
        .sort();

      expect(matched).toEqual([
        'tutorials/added-slug/rules.vr',
        'tutorials/new-name/rules.vr',
      ]);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('maintains cleartext-detection parity between pr-qa-and-rules and fork-rules-guard', async () => {
    const cases = [
      {
        name: 'clean sanitized MCQ + text + CodeCheck',
        expectedCleartext: false,
        content: [
          '[VALIDATE_1]',
          '###Rule',
          'single-choice',
          '###Question',
          'Q1',
          '###Match',
          '@stored-in-ims',
          '[ ] A',
          '[ ] B',
          '[VALIDATE_1]',
          '',
          '[VALIDATE_2]',
          '###Rule',
          'exact-match',
          '###Question',
          'Q2',
          '###Match',
          '@stored-in-ims',
          '[VALIDATE_2]',
          '',
          '[CODECHECK_3]',
          '###Goal',
          'G3',
          '###ReferenceSolution',
          '@stored-in-ims',
          '[CODECHECK_3]',
          '',
        ].join('\n'),
      },
      {
        name: 'dirty MCQ [x]',
        expectedCleartext: true,
        content: [
          '[VALIDATE_1]',
          '###Rule',
          'single-choice',
          '###Question',
          'Q1',
          '###Match',
          '[ ] A',
          '[x] B',
          '[VALIDATE_1]',
          '',
        ].join('\n'),
      },
      {
        name: 'dirty exact-match text',
        expectedCleartext: true,
        content: [
          '[VALIDATE_1]',
          '###Rule',
          'exact-match',
          '###Question',
          'Q1',
          '###Match',
          '42',
          '[VALIDATE_1]',
          '',
        ].join('\n'),
      },
      {
        name: 'dirty CodeCheck ReferenceSolution',
        expectedCleartext: true,
        content: [
          '[CODECHECK_1]',
          '###Goal',
          'G1',
          '###ReferenceSolution',
          'const x = 1;',
          '[CODECHECK_1]',
          '',
        ].join('\n'),
      },
    ];

    for (const c of cases) {
      const [syncDetected, guardRes] = await Promise.all([
        runSyncScriptCleartextCheck(c.content),
        runGuardScript({ 'tutorials/parity-slug/rules.vr': c.content }, [
          'tutorials/parity-slug/rules.vr',
        ]),
      ]);
      const guardDetected = guardRes.exitCode !== 0;
      expect(syncDetected, `${c.name} (sync)`).toBe(c.expectedCleartext);
      expect(guardDetected, `${c.name} (guard)`).toBe(c.expectedCleartext);
      expect(guardDetected, `${c.name} (parity)`).toBe(syncDetected);
    }
  });
});
