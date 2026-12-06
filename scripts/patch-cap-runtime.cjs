'use strict';

// Run after the MTA module installs its own dependencies. Root postinstall
// does not patch that runtime copy and may be disabled by npm script policy.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const { replaceDeveloperKitBundles } = require('./replace-cds-dk-bundles.cjs');
const ATOMIC_SET = 'await db.run(cds.ql.UPSERT.into(entity).entries({ ID: key, value, expiresAt }));';

function patchRuntime(runtimeDirectory, projectRoot = ROOT) {
  const runtime = path.resolve(runtimeDirectory);
  const sourcePatches = path.join(projectRoot, 'patches');
  const requiredPatch = 'cds-caching+2.1.0.patch';
  const installed = path.join(runtime, 'node_modules', 'cds-caching');
  const metadata = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
  if (metadata.version !== '2.1.0' || !fs.existsSync(path.join(sourcePatches, requiredPatch))) {
    throw new Error('CAP cache dependency/patch version mismatch; update and review the runtime patch');
  }
  const packagedPatches = path.join(runtime, 'patches');
  fs.mkdirSync(packagedPatches, { recursive: true });
  const patches = fs.readdirSync(sourcePatches).filter(file => file.endsWith('.patch')).sort();
  for (const file of patches) {
    // Keep the patches in the generated module so CF install/rebuild hooks
    // can reapply them if staging refreshes the installed dependency.
    fs.copyFileSync(path.join(sourcePatches, file), path.join(packagedPatches, file));
  }
  const packagedScripts = path.join(runtime, 'scripts');
  fs.mkdirSync(packagedScripts, { recursive: true });
  for (const script of ['replace-cds-dk-bundles.cjs', 'repair-cds-dk-lock.cjs']) {
    fs.copyFileSync(path.join(projectRoot, 'scripts', script), path.join(packagedScripts, script));
  }
  const manifestFile = path.join(runtime, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.scripts = { ...manifest.scripts, postinstall: 'patch-package --error-on-fail && node scripts/replace-cds-dk-bundles.cjs' };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  const developerKit = replaceDeveloperKitBundles(runtime);
  const cli = path.join(projectRoot, 'node_modules', 'patch-package', 'index.js');
  const result = spawnSync(process.execPath, [cli, '--patch-dir', 'patches', '--error-on-fail'], {
    cwd: runtime, stdio: 'inherit', windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error('CAP runtime patch application failed');
  const implementation = fs.readFileSync(path.join(installed, 'lib', 'support', 'KeyvCDS.js'), 'utf8');
  if (!implementation.includes(ATOMIC_SET)) throw new Error('CAP runtime is missing the atomic cache UPSERT');
  for (const file of patches) {
    if (!fs.readFileSync(path.join(sourcePatches, file)).equals(fs.readFileSync(path.join(packagedPatches, file)))) {
      throw new Error('Packaged runtime patch differs from reviewed source');
    }
  }
  return { dependency: 'cds-caching', version: metadata.version, patches, atomicCacheSet: true, developerKit };
}

if (require.main === module) {
  if (process.argv.length !== 2 || path.resolve(process.cwd()) !== path.join(ROOT, 'gen', 'srv')) {
    throw new Error('Run only from the generated CAP runtime module during its MTA build');
  }
  console.log('[patch-cap-runtime] ' + JSON.stringify(patchRuntime(process.cwd())));
}

module.exports = { patchRuntime, ATOMIC_SET };
