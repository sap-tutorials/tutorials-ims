import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

describe('reviewed DOM adapter compatibility packaging', () => {
  it.each([
    ['.deploy/mta.yaml', 'tutorials-srv-qa'],
    ['mta.yaml', 'tutorials-srv-qa'],
    ['mta-mcp.yaml', 'tutorials-srv-mcp'],
    ['mta-sage.yaml', 'tutorials-srv-sage'],
  ])('ships and explicitly applies the patch in %s', (file, name) => {
    const mta = parse(readFileSync(file, 'utf8'));
    const commands = mta.modules.find(module => module.name === name)['build-parameters'].commands;
    const copy = commands.findIndex(command => command.includes('cp ../../scripts/apply-domutils-compat.cjs'));
    const install = commands.findIndex(command => command.startsWith('npm install --omit=dev'));
    const apply = commands.findIndex(command => command === 'node scripts/apply-domutils-compat.cjs');
    expect(copy).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(copy);
    expect(apply).toBeGreaterThan(install);
  });

  it.each(['srv-qa', 'srv-mcp', 'srv-sage'])('reapplies the patch when %s is staged', directory => {
    const manifest = JSON.parse(readFileSync(`${directory}/package.json`, 'utf8'));
    expect(manifest.scripts.postinstall).toBe('node scripts/apply-domutils-compat.cjs');
    expect(manifest.overrides.domutils).toBe('4.1.2');
    expect(manifest.overrides.parse5).toBe('8.1.1');
  });

  it('does not depend on npm lifecycle hooks for standalone admin builds', () => {
    const manifest = JSON.parse(readFileSync('app/admin-shell/package.json', 'utf8'));
    expect(manifest.scripts.build).toMatch(/^node .*apply-domutils-compat\.cjs && ui5 build/);
    expect(manifest.scripts.start).toMatch(/^node .*apply-domutils-compat\.cjs && ui5 serve/);
  });
});
