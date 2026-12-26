'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function checkSecretScanCoverage(config = path.resolve(__dirname, '..', '.gitleaks.toml')) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorials-secret-coverage-'));
  const files = [
    'docs/superpowers/plans/synthetic.md',
    'docs/superpowers/plans/2026-07-15-feature-flag-viewer.md',
    'test/unit/synthetic.test.js',
    'test/unit/check-ui5-single-copy.test.js',
    'test/unit/__fixtures__/synthetic.json',
    'srv/lib/__tests__/synthetic.test.js',
  ];
  // Deliberately synthetic scanner canaries, assembled so source scanning does
  // not mistake this regression test itself for a newly committed credential.
  const github = ['ghp_', 'Ab3dEf5hIj7lMn9pQr1tUv3xYz5bCd7fGh9j'].join('');
  const pat = ['pat_', '1a2b3c4d_', Buffer.alloc(24, 0x5a).toString('base64url')].join('');
  try {
    for (const file of files) {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `github_token = "${github}"\nsap_token = "${pat}"\n`);
    }
    fs.appendFileSync(path.join(directory, files[1]), `key: '${['MCP', 'PHASE3', 'ENABLED'].join('_')}'\n`);
    fs.appendFileSync(path.join(directory, files[3]), `const vendorKey = '${['_ui5', 'vendor', 'LIVE.js'].join('-')}';\n`);
    const report = path.join(directory, 'findings.json');
    const result = spawnSync('gitleaks', [
      'detect', '--no-git', '--source', '.', '--config', config,
      '--report-format', 'json', '--report-path', report,
      '--redact', '--no-banner', '--exit-code', '0',
    ], { cwd: directory, encoding: 'utf8', timeout: 30_000, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Gitleaks coverage scan failed; inspect scanner/configuration');
    const findings = JSON.parse(fs.readFileSync(report, 'utf8'));
    for (const file of files) {
      const own = findings.filter(item => item.File.replaceAll('\\', '/').endsWith(file));
      assert.ok(own.some(item => item.RuleID === 'github-pat'), `GitHub canary missed in ${file}`);
      assert.ok(own.some(item => item.RuleID === 'sap-mcp-pat'), `SAP PAT canary missed in ${file}`);
      assert.ok(!own.some(item => item.RuleID === 'generic-api-key'), `Reviewed identifier exception regressed in ${file}`);
    }
    return { files: files.length, detectedCanaries: files.length * 2 };
  } finally {
    // Only this function's freshly created, synthetic fixture directory.
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) console.log('secret-scan coverage: ' + JSON.stringify(checkSecretScanCoverage()));
module.exports = { checkSecretScanCoverage };
