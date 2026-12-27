import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const YAML = require('yaml');
const { patchRuntime, ATOMIC_SET } = require('../../scripts/patch-cap-runtime.cjs');
const ROOT = process.cwd();
const temporary = [];

function fixture() {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-cache-runtime-'));
  temporary.push(runtime);
  fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ name: 'runtime-patch-fixture', version: '1.0.0' }));
  const installed = path.join(runtime, 'node_modules', 'cds-caching');
  const implementation = path.join(installed, 'lib', 'support', 'KeyvCDS.js');
  fs.mkdirSync(path.dirname(implementation), { recursive: true });
  const actualPackage = path.dirname(require.resolve('cds-caching/package.json'));
  fs.copyFileSync(path.join(actualPackage, 'package.json'), path.join(installed, 'package.json'));
  fs.copyFileSync(path.join(actualPackage, 'lib', 'support', 'KeyvCDS.js'), implementation);
  // CI may have applied root postinstall already. Restore the upstream runtime
  // copy in this isolated fixture to exercise the missing-patch negative case.
  if (fs.readFileSync(implementation, 'utf8').includes(ATOMIC_SET)) {
    execFileSync('git', ['apply', '--reverse', path.join(ROOT, 'patches', 'cds-caching+2.1.0.patch')], { cwd: runtime });
  }
  const globDirectory = path.dirname(require.resolve('glob/package.json'));
  fs.cpSync(globDirectory, path.join(runtime, 'node_modules', 'glob'), { recursive: true });
  // Restore the reviewed upstream Glob entry so the runtime fixture proves
  // that both cache and callback patches are reapplied after installation.
  if (fs.readFileSync(path.join(globDirectory, 'dist', 'commonjs', 'index.js'), 'utf8').includes('function legacyGlob')) {
    execFileSync('git', ['apply', '--reverse', path.join(ROOT, 'patches', 'glob+14.0.7.patch')], { cwd: runtime });
  }
  // Runtime preparation now applies the DOM adapter patch too. Model the real
  // installed runtime instead of omitting a mandatory patched dependency.
  const domutilsDirectory = path.join(ROOT, 'node_modules', 'domutils');
  const runtimeDomutils = path.join(runtime, 'node_modules', 'domutils');
  fs.cpSync(domutilsDirectory, runtimeDomutils, { recursive: true });
  for (const extension of ['js', 'd.ts']) {
    const file = path.join(runtimeDomutils, 'dist', `index.${extension}`);
    const source = fs.readFileSync(file, 'utf8').replace(
      '// Compatibility with Cheerio 1 / css-select 5\'s DOM adapter surface.\n' +
      'export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";\n', ''
    );
    fs.writeFileSync(file, source);
    expect(source).not.toContain('export { isTag, isCDATA');
  }
  return { runtime, installed, implementation };
}
function loadImplementation(file) {
  const loaded = new Module(file);
  loaded.paths = Module._nodeModulePaths(ROOT);
  loaded._compile(fs.readFileSync(file, 'utf8'), file);
  return loaded.exports;
}
afterEach(() => {
  for (const directory of temporary.splice(0)) {
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('cap-cache-runtime-')) {
      throw new Error('Refuse cleanup outside the owned test directory');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

describe('CAP runtime patch packaging', () => {
  for (const descriptor of ['mta.yaml', '.deploy/mta.yaml', 'mta-mcp.yaml', 'mta-sage.yaml']) {
    it('prepares patched developer tools before compilation in ' + descriptor, () => {
      const commands = YAML.parse(fs.readFileSync(descriptor, 'utf8'))['build-parameters']['before-all'][0].commands;
      const preparation = commands.findIndex(command => command.includes('prepare:dependency-security'));
      const compilation = commands.findIndex(command => command.includes('cds build'));
      expect(preparation).toBeGreaterThan(0);
      expect(preparation).toBeLessThan(compilation);
    });
  }
  for (const descriptor of ['mta.yaml', '.deploy/mta.yaml']) {
    it('patches the actual installed module after npm installation in ' + descriptor, () => {
      const model = YAML.parse(fs.readFileSync(descriptor, 'utf8'));
      const module = model.modules.find(item => item.name === 'tutorials-srv');
      const runtime = path.resolve(path.dirname(path.resolve(descriptor)), module.path);
      expect(runtime).toBe(path.join(ROOT, 'gen', 'srv'));
      expect(module['build-parameters'].builder).toBe('custom');
      const commands = module['build-parameters'].commands;
      const prodInstallIndex = commands.findIndex(
        item => /^npm install\b/.test(item) && /(--production|--omit=dev)\b/.test(item),
      );
      const lastInstallIndex = commands.findLastIndex(item => /\bnpm\s+(install|ci)\b/.test(item));
      const patchIndex = commands.findIndex(item => item.includes('patch-cap-runtime.cjs'));
      expect(prodInstallIndex).toBeGreaterThanOrEqual(0);
      expect(patchIndex).toBeGreaterThan(lastInstallIndex);
      const command = commands[patchIndex].trim().split(/\s+/);
      expect(command[0]).toBe('node');
      expect(path.resolve(runtime, command[1])).toBe(path.join(ROOT, 'scripts', 'patch-cap-runtime.cjs'));
    });
  }
  it('replaces the upstream read/write race with actual atomic UPSERTs and packages the staging patch', async () => {
    const { runtime, implementation } = fixture();
    const values = new Map();
    const db = { read: vi.fn(async () => { throw new Error('synthetic concurrent read/write conflict'); }),
      run: vi.fn(async query => {
        expect(query.UPSERT.into.ref).toEqual(['CacheStore']);
        const entry = query.UPSERT.entries[0]; values.set(entry.ID, entry.value);
      }) };
    const context = { _getDB: async () => ({ db, entity: 'CacheStore' }), log: { error: vi.fn() } };
    await loadImplementation(implementation).prototype.set.call(context, 'same-key', 'before', 1000);
    expect(context.log.error).toHaveBeenCalledTimes(1);
    expect(db.run).not.toHaveBeenCalled();
    context.log.error.mockClear(); db.read.mockClear();
    const report = patchRuntime(runtime);
    expect(report.atomicCacheSet).toBe(true);
    expect(report.patches).toContain('domutils+4.1.2.patch');
    expect(fs.readFileSync(path.join(runtime, 'node_modules', 'domutils', 'dist', 'index.js'), 'utf8'))
      .toContain('export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";');
    expect(JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8')).scripts.postinstall)
      .toBe('patch-package --error-on-fail && node scripts/replace-cds-dk-bundles.cjs');
    for (const script of ['replace-cds-dk-bundles.cjs', 'repair-cds-dk-lock.cjs']) {
      expect(fs.readFileSync(path.join(runtime, 'scripts', script)))
        .toEqual(fs.readFileSync(path.join(ROOT, 'scripts', script)));
    }
    const patched = loadImplementation(implementation);
    await Promise.all(['first', 'second'].map(value => patched.prototype.set.call(context, 'same-key', value, 1000)));
    expect(db.read).not.toHaveBeenCalled();
    expect(context.log.error).not.toHaveBeenCalled();
    expect(db.run).toHaveBeenCalledTimes(2);
    expect(values.size).toBe(1);
    expect(values.get('same-key')).toBe('second');
    expect(fs.readFileSync(path.join(runtime, 'patches', 'cds-caching+2.1.0.patch')))
      .toEqual(fs.readFileSync(path.join(ROOT, 'patches', 'cds-caching+2.1.0.patch')));
    expect(fs.readFileSync(path.join(runtime, 'patches', 'domutils+4.1.2.patch')))
      .toEqual(fs.readFileSync(path.join(ROOT, 'patches', 'domutils+4.1.2.patch')));
  });
  it('fails the build on an unexpected cache dependency version', () => {
    const { runtime, installed } = fixture();
    fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: 'cds-caching', version: '2.2.0' }));
    expect(() => patchRuntime(runtime)).toThrow('dependency/patch version mismatch');
    expect(fs.existsSync(path.join(runtime, 'patches'))).toBe(false);
  });
});
