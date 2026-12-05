import { describe, it, expect } from 'vitest';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { getHugoBin as getQaBin } from '../../srv-qa/preview-renderer.js';
import { getHugoBin as getSageBin } from '../../srv-sage/preview-renderer.js';

describe.each([['QA', getQaBin], ['SAGE', getSageBin]])('%s preview native executable', (_name, getBin) => {
  it('executes the maintained package binary when Node is absent from PATH', () => {
    const originalCwd = process.cwd();
    const originalOverride = process.env.PREVIEW_HUGO_BIN;
    const base = resolve('.quiet-logs/native-hugo-tests');
    mkdirSync(base, { recursive: true });
    const fixture = mkdtempSync(join(base, 'fixture-'));
    try {
      const nativeDir = join(fixture, 'node_modules/hugo-extended/bin');
      mkdirSync(nativeDir, { recursive: true });
      // A real native executable makes this an execution-boundary check; a
      // Node CLI shim would fail when its interpreter is missing from PATH.
      const executable = join(nativeDir, process.platform === 'win32' ? 'hugo.exe' : 'hugo');
      copyFileSync(process.execPath, executable);
      chmodSync(executable, 0o755);
      delete process.env.PREVIEW_HUGO_BIN;
      process.chdir(fixture);
      const result = execFileSync(getBin(), ['-e', 'process.stdout.write("native-preview-fixture")'], {
        env: { PATH: '', SystemRoot: process.env.SystemRoot },
        encoding: 'utf8', windowsHide: true,
      });
      expect(result).toBe('native-preview-fixture');
    } finally {
      process.chdir(originalCwd);
      if (originalOverride === undefined) delete process.env.PREVIEW_HUGO_BIN;
      else process.env.PREVIEW_HUGO_BIN = originalOverride;
      if (!resolve(fixture).startsWith(base + sep)) throw new Error('Unexpected fixture cleanup path');
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
