#!/usr/bin/env node
// Public metadata files only. This command never connects to a provider or writes a value.
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessManifest, ManifestError } from './lib/credential-manifest.mjs';

export function parseReadinessArgs(args) {
  const options = { check: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help') return { help: true };
    if (flag === '--check' && !options.check) options.check = true;
    else if (['--manifest', '--observation'].includes(flag)) {
      const key = flag.slice(2), value = args[++i];
      if (options[key] || !value || value.startsWith('--')) throw new ManifestError();
      options[key] = value;
    } else throw new ManifestError();
  }
  if (!options.manifest) throw new ManifestError();
  return options;
}
function readMetadata(path) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new ManifestError();
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch { throw new ManifestError(); }
}
export function main(args = process.argv.slice(2), { read = readMetadata, print = console.log, now = new Date() } = {}) {
  const options = parseReadinessArgs(args);
  if (options.help) {
    print('Read-only dependency readiness: --manifest FILE [--observation FILE] [--check].\n'
      + 'Reports approved metadata scope and missing capabilities; never rotates or enables execution.\n'
      + 'Observation files are planning snapshots, not independently authenticated discovery or consumer proofs.\n'
      + '--check exits 2 while operational readiness is blocked; errors exit 1.');
    return 0;
  }
  const report = assessManifest(read(options.manifest), { observation: options.observation ? read(options.observation) : null, now });
  print(JSON.stringify(report, null, 2));
  return options.check && !report.operationalReady ? 2 : 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(); }
  catch {
    console.error(JSON.stringify({ status: 'failed', code: 'INVALID_CREDENTIAL_MANIFEST', message: 'Cannot assess credential dependency metadata; raw input and paths withheld.' }));
    process.exitCode = 1;
  }
}
