'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { requireBoundary } = require('../app/identity-canary/boundary.cjs');
const { root, sourceInputs, target, checkCfConfig, readSource, checkArchive } = require('./check-identity-canary.cjs');

function command(tool, args, capture = false) {
  if (process.platform === 'win32' && tool === 'mbt') {
    // npm installs MBT's launcher beside node.exe; execute it with the same
    // Node 22 runtime, avoiding cmd.exe argument parsing and another Node version.
    const bin = command('where.exe', ['mbt.cmd'], true).split(/\r?\n/)[0];
    const launcher = path.join(path.dirname(bin), 'node_modules/mbt/bin/mbt');
    requireBoundary(fs.existsSync(launcher));
    return command(process.execPath, [launcher, ...args], capture);
  }
  if (capture) return execFileSync(tool, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const result = spawnSync(tool, args, { cwd: root, stdio: 'inherit' });
  requireBoundary(!result.error && result.status === 0);
}

function verifyTarget() {
  const cfHome = process.env.CF_HOME || os.homedir();
  checkCfConfig(JSON.parse(fs.readFileSync(path.join(cfHome, '.cf/config.json'), 'utf8')));
  const org = JSON.parse(command('cf', ['curl', '/v3/organizations/' + target.orgId], true));
  const space = JSON.parse(command('cf', ['curl', '/v3/spaces/' + target.spaceId], true));
  requireBoundary(org.guid === target.orgId && org.name === target.orgName
    && space.guid === target.spaceId && space.name === target.spaceName
    && space.relationships.organization.data.guid === target.orgId);
  // Catch drift during metadata calls, before a live deploy can create services.
  checkCfConfig(JSON.parse(fs.readFileSync(path.join(cfHome, '.cf/config.json'), 'utf8')));
}

function verifyRevision() {
  const head = command('git', ['rev-parse', 'HEAD'], true);
  requireBoundary(head === command('git', ['rev-parse', 'refs/remotes/origin/DEV'], true));
  requireBoundary(command('git', ['status', '--porcelain', '--untracked-files=all', '--', ...sourceInputs], true) === '');
  return head;
}

async function main() {
  requireBoundary(process.argv.slice(2).join(' ') === '--env dev');
  requireBoundary(process.versions.node.split('.')[0] === '22');
  command('git', ['fetch', 'origin', 'DEV']);
  const revision = verifyRevision();
  readSource();
  verifyTarget();
  console.log('CANARY TARGET VERIFIED revision=' + revision);
  const output = path.join(root, '.quiet-logs', 'identity-canary-' + revision);
  fs.mkdirSync(output, { recursive: true });
  command('mbt', ['build', '-f', 'mta-identity-canary.yaml', '-t', output]);
  const archive = path.join(output, 'tutorials-identity-canary_1.1.1.mtar');
  await checkArchive(archive);
  console.log('CANARY ARCHIVE VERIFIED');
  requireBoundary(verifyRevision() === revision);
  verifyTarget();
  // No extensions, module selection, skip-build or target override supported.
  command('cf', ['deploy', archive, '-f']);
  verifyTarget();
  command(process.execPath, [path.join(root, 'scripts/smoke-identity-canary.cjs')]);
  console.log('CANARY DEPLOY COMPLETE; registered login and role checks remain required.');
}

if (require.main === module) main().catch(() => {
  console.error('CANARY BOUNDARY REJECTED; deployment details withheld.');
  process.exitCode = 1;
});
