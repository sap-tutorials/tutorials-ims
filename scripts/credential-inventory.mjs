#!/usr/bin/env node
import { mkdirSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RotationError } from './credential-rotation.mjs';
import { createGithubClient } from './lib/credential-rotation-github.mjs';
import { createInventoryCfClient, collectCfInventory, collectGithubInventory, buildInventory } from './lib/credential-inventory.mjs';

export function parseInventoryArgs(args) {
  const options = { env: 'dev', check: false, output: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') return { help: true };
    if (args[i] === '--check') options.check = true;
    else if (args[i] === '--env' || args[i] === '--output') {
      const key = args[i].slice(2), value = args[++i];
      if (!value || value.startsWith('--') || options[`${key}Seen`]) throw new RotationError('USAGE', 'Missing/duplicate inventory option.');
      options[key] = value; options[`${key}Seen`] = true;
    } else throw new RotationError('USAGE', 'Inventory supports --env dev|qa|prod|all, --check, and --output. It never mutates credentials.');
  }
  if (!['dev', 'qa', 'prod', 'all'].includes(options.env)) throw new RotationError('USAGE', 'Unsupported inventory environment.');
  return options;
}
export async function main(args = process.argv.slice(2)) {
  const options = parseInventoryArgs(args), now = new Date();
  if (options.help) {
    console.log('Read-only project credential metadata inventory.\n'
      + 'npm run credentials:inventory -- --env dev|qa|prod|all [--output NEW_REPORT_PATH] [--check]\n'
      + 'Exit 0: scoped metadata check passed; 2: policy/history findings; 1: inventory failure.\n'
      + 'This does not read credential values, rotate keys, or attest complete project/provider health.');
    return;
  }
  const cf = await collectCfInventory(createInventoryCfClient(), options.env, now);
  const github = await collectGithubInventory(createGithubClient(), cf.records, now);
  const report = buildInventory(cf, github, now);
  if (options.output) {
    const output = resolve(options.output), parent = dirname(output);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (!lstatSync(parent).isDirectory()) throw new RotationError('OUTPUT_REFUSED', 'Output directory must not be a symlink.');
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify({ metadataOnly: true, environment: options.env, summary: report.summary,
    checkScope: 'Selected CF binding records and repository-secret metadata; not all project credentials',
    output: options.output ?? null, coverage: report.coverage, remainingWork: report.remainingWork }, null, 2));
  // Unknown evidence is not compliance; check mode deliberately fails closed.
  if (options.check && report.records.some(row => row.assessment.warning)) process.exitCode = 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'failed', code: error instanceof RotationError ? error.code : 'INVENTORY_FAILED',
      message: error instanceof RotationError ? error.message : 'Inventory failed; raw details withheld.' }));
    process.exitCode = 1;
  });
}
