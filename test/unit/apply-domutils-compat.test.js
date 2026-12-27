import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { applyDomutilsCompat } = createRequire(import.meta.url)('../../scripts/apply-domutils-compat.cjs');

function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'domutils-compat-'));
  const module = join(root, 'node_modules/domutils');
  mkdirSync(join(module, 'dist'), { recursive: true });
  writeFileSync(join(module, 'package.json'), JSON.stringify({ version: '4.1.2' }));
  for (const extension of ['js', 'd.ts']) {
    const source = ['feeds', 'helpers', 'legacy', 'manipulation', 'querying', 'stringify', 'traversal']
      .map(name => `export * from "./${name}.js";\n`).join('') + `//# sourceMappingURL=index.${extension}.map\n`;
    writeFileSync(join(module, 'dist/index.' + extension), source);
  }
  try { run(root, module); } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('standalone DOM adapter compatibility', () => {
  it('accepts the actual installed package bytes, including the absent final LF', () => {
    expect(applyDomutilsCompat(fileURLToPath(new URL('../../', import.meta.url))))
      .toEqual({ version: '4.1.2', legacyAdapterExports: true });
  });
  it('restores only the reviewed deprecated exports and is idempotent', () => fixture((root, module) => {
    expect(applyDomutilsCompat(root)).toEqual({ version: '4.1.2', legacyAdapterExports: true });
    const source = readFileSync(join(module, 'dist/index.js'), 'utf8');
    expect(source).toContain('export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";');
    applyDomutilsCompat(root);
    expect(readFileSync(join(module, 'dist/index.js'), 'utf8')).toBe(source);
    expect(readFileSync(join(module, 'dist/index.d.ts'), 'utf8')).toContain('hasChildren');
  }));

  it('patches freshly installed source without adding a final LF', () => fixture((root, module) => {
    for (const extension of ['js', 'd.ts']) {
      const file = join(module, 'dist/index.' + extension);
      writeFileSync(file, readFileSync(file, 'utf8').trimEnd());
    }
    applyDomutilsCompat(root);
    expect(readFileSync(join(module, 'dist/index.js'), 'utf8').endsWith('\n')).toBe(false);
    expect(() => applyDomutilsCompat(root)).not.toThrow();
  }));

  it('fails closed on an unreviewed package version', () => fixture((root, module) => {
    writeFileSync(join(module, 'package.json'), JSON.stringify({ version: '4.2.0' }));
    expect(() => applyDomutilsCompat(root)).toThrow(/Review/);
  }));

  it('fails closed on changed upstream source bytes', () => fixture((root, module) => {
    writeFileSync(join(module, 'dist/index.js'), '// changed upstream bytes');
    expect(() => applyDomutilsCompat(root)).toThrow(/Review changed/);
  }));
});
