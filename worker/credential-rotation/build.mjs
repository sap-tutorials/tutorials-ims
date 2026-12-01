// Build only into this NEW worker directory; never root gen/ or existing files.
import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, relative, join } from 'node:path';
import cds from '@sap/cds';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../..');
const output = join(here, 'dist');
const manifest = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
await mkdir(join(output, 'src'), { recursive: true });
for (const file of ['package.json', 'profile.dev.json']) await copyFile(join(here, file), join(output, file));
for (const file of ['errors.mjs', 'config.mjs', 'bindings.mjs', 'destinations.mjs', 'control.mjs', 'discovery.mjs', 'main.mjs']) {
  await copyFile(join(here, 'src', file), join(output, 'src', file));
}
// Copy the concrete existing native dependency closure, not a host plugin. It is
// packaged for subsequent authority-backed integration, not executed at startup.
const visited = new Set();
async function copyClosure(file) {
  if (visited.has(file)) return;
  visited.add(file);
  const name = relative(root, file);
  if (name.startsWith('..') || !name.startsWith(`scripts`)) throw new Error('BUILD_SCOPE_INVALID');
  const text = await readFile(file, 'utf8'), target = join(output, name);
  for (const match of text.matchAll(/(?:from\s*|import\s*)['"]([^.'"][^'"]*)['"]/g)) {
    if (match[1].startsWith('node:')) continue;
    const segments = match[1].split('/');
    const dependency = match[1].startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
    if (!Object.hasOwn(manifest.dependencies, dependency)) throw new Error('BUILD_DEPENDENCY_UNDECLARED');
  }
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target);
  for (const match of text.matchAll(/(?:from\s*|import\s*|require\(\s*)['"](\.[^'"]+\.(?:mjs|cjs|js))['"]/g)) {
    await copyClosure(resolve(dirname(file), match[1]));
  }
}
await copyClosure(join(root, 'scripts/lib/service-key-job-worker.mjs'));
await copyClosure(join(root, 'scripts/lib/credential-coordinated-execution.mjs'));
await writeFile(join(output, 'model.csn'), JSON.stringify(await cds.load(join(root, 'db'))));
// Real module-graph smoke check: detect omitted non-ESM dependencies as well.
// Importing these factories does not invoke provider/control/lease operations.
await import(pathToFileURL(join(output, 'scripts/lib/service-key-job-worker.mjs')).href);
await import(pathToFileURL(join(output, 'scripts/lib/credential-coordinated-execution.mjs')).href);
console.log(JSON.stringify({ packaged: true, executionReady: false }));
