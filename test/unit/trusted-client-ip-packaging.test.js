import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

it('ships the identical standalone attribution helper in both AppRouter MTA paths', () => {
  const deploy = parse(readFileSync('.deploy/mta.yaml', 'utf8'));
  const app = deploy.modules.find(module => module.name === 'tutorials-approuter');
  expect(app['build-parameters'].commands).toContain('cp ../packages/core/trusted-client-ip.cjs lib/trusted-client-ip.cjs');
  const root = parse(readFileSync('mta.yaml', 'utf8'));
  expect(root['build-parameters']['before-all'][0].commands)
    .toContain('cp packages/core/trusted-client-ip.cjs approuter/lib/trusted-client-ip.cjs');
});
