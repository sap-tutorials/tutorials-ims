import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

// Resolve the actual HANA task under production in a separate process. This
// avoids inheriting CAP's cached unit profile and never writes build artifacts.
const probe = String.raw`
  const cds = require('@sap/cds-dk/lib/cds');
  // Expose the build API before plugin loading, as cds-dk's CLI does.
  cds.build = require('@sap/cds-dk/lib/build');
  const { build } = cds.build;
  async function artifacts() {
    const [task] = await build({ resolve: true, for: 'hana', src: 'db' });
    const csn = await cds.load(task.options.model);
    return Object.fromEntries([...cds.compile.to.hdbtable(csn)].map(
      ([ddl, key]) => [key.file || key.name + key.suffix, ddl]
    ));
  }
  (async () => {
    await cds.plugins;
    const current = await artifacts();
    const task = cds.env.build.tasks.find(t => t.for === 'hana' && t.src === 'db');
    delete task.options; // The shared deployer's previous default collector.
    const baseline = await artifacts();
    const added = Object.keys(current).filter(name => !(name in baseline)).sort();
    const removed = Object.keys(baseline).filter(name => !(name in current));
    const changed = Object.keys(baseline).filter(
      name => name in current && current[name] !== baseline[name]
    );
    process.stdout.write(JSON.stringify({ added, removed, changed,
      tags: current['AuthorSageService.Tags.hdbview'],
      owned: current['AuthorSageService.MyOwnedTutorials.hdbview']
    }));
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;

describe('shared HANA collector for isolated SAGE', () => {
  let result;
  beforeAll(() => {
    const env = { ...process.env, CDS_ENV: 'production' };
    // Vitest's unit defaults must not replace production plugin models.
    delete env.cds_requires_caching_impl;
    delete env.cds_requires_caching_namespace;
    delete env.cds_requires_caching_store;
    result = JSON.parse(execFileSync(process.execPath, ['-e', probe], {
      cwd: root, env, encoding: 'utf8', timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
  }, 60_000);

  it('adds exactly the two SAGE views without changing existing HDI definitions', () => {
    expect(result.added).toEqual([
      'AuthorSageService.MyOwnedTutorials.hdbview',
      'AuthorSageService.Tags.hdbview',
    ]);
    expect(result.removed).toEqual([]);
    expect(result.changed).toEqual([]);
  });

  it('projects the shared tag catalog and retains the owned-tutorial priority filter', () => {
    expect(result.tags).toContain('VIEW AuthorSageService_Tags AS SELECT');
    expect(result.tags).toContain('FROM com_sap_developers_ims_Tags');
    expect(result.owned).toContain('FROM com_sap_developers_ims_MyTutorialsView');
    expect(result.owned).toMatch(/bestPriority IN \(1, 3, 4\)/);
  });
});
