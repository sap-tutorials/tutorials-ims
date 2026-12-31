// test/unit/rust-batch-cli.test.js
// Verifies Item #10:
//   - scripts/lib/rust-batch-cli.ts binary discovery, `hash-gzip` invocation,
//     fail-open fallback to JS crypto/zlib, and backfill of missing keys
//   - .github/workflows/rebuild-content.yml promoted Rust CI defaults + kill-switches

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { load as parseYaml } from 'js-yaml';
import {
  discoverRustBatchCli,
  buildHashGzipArgs,
  runRustHashGzip,
  preparePublishArtifacts,
} from '../../scripts/lib/rust-batch-cli.ts';
import { buildPayload } from '../../scripts/publish-content.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const tempDirs = [];

function makeTempDir(prefix = 'rust-batch-cli-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('scripts/lib/rust-batch-cli.ts', () => {
  describe('discoverRustBatchCli', () => {
    it('returns null when neither TUTORIALS_BATCH_CLI_BIN nor USE_RUST_BATCH_CLI=true is set', () => {
      expect(discoverRustBatchCli({})).toBeNull();
      expect(discoverRustBatchCli({ PATH: '/usr/local/bin' }, { isExecutable: () => true })).toBeNull();
    });

    it('respects explicit USE_RUST_BATCH_CLI=false kill-switch even when TUTORIALS_BATCH_CLI_BIN is set', () => {
      expect(
        discoverRustBatchCli(
          { USE_RUST_BATCH_CLI: 'false', TUTORIALS_BATCH_CLI_BIN: '/opt/tutorials-batch-cli' },
          { isExecutable: () => true },
        ),
      ).toBeNull();
    });

    it('returns explicit TUTORIALS_BATCH_CLI_BIN when executable, or null when missing', () => {
      expect(
        discoverRustBatchCli(
          { TUTORIALS_BATCH_CLI_BIN: '/opt/bin/tutorials-batch-cli' },
          { isExecutable: (p) => p === '/opt/bin/tutorials-batch-cli' },
        ),
      ).toBe('/opt/bin/tutorials-batch-cli');

      expect(
        discoverRustBatchCli(
          { TUTORIALS_BATCH_CLI_BIN: '/nonexistent/tutorials-batch-cli' },
          { isExecutable: () => false },
        ),
      ).toBeNull();
    });

    it('searches PATH for tutorials-batch-cli when USE_RUST_BATCH_CLI=true', () => {
      const binDir = makeTempDir('path-bin-');
      const exeName = process.platform === 'win32' ? 'tutorials-batch-cli.exe' : 'tutorials-batch-cli';
      const expected = path.join(binDir, exeName);
      fs.writeFileSync(expected, 'fake-bin');
      if (process.platform !== 'win32') fs.chmodSync(expected, 0o755);

      const found = discoverRustBatchCli({
        USE_RUST_BATCH_CLI: 'true',
        PATH: `${binDir}${path.delimiter}/no/such/dir`,
      });
      expect(found).toBe(expected);
    });
  });

  describe('buildHashGzipArgs', () => {
    it('builds exact hash-gzip CLI flags matching tutorials-batch-cli', () => {
      expect(
        buildHashGzipArgs({
          publicDir: 'hugo/public',
          outManifest: '/tmp/out.json',
          inlineGzip: true,
          includePages: true,
          slugs: ['cap-intro', 'btp-setup'],
          level: 6,
        }),
      ).toEqual([
        'hash-gzip',
        '--public-dir', 'hugo/public',
        '--out-manifest', '/tmp/out.json',
        '--level', '6',
        '--inline-gzip',
        '--include-pages',
        '--slugs', 'cap-intro,btp-setup',
      ]);
    });
  });

  describe('runRustHashGzip & preparePublishArtifacts', () => {
    it('invokes tutorials-batch-cli hash-gzip and parses SHA-256 + base64 gzip manifest', () => {
      const publicDir = makeTempDir('hugo-pub-');
      const tutHtml = Buffer.from('<html><body><h1>Hello CAP</h1></body></html>', 'utf8');
      const tutPath = path.join(publicDir, 'tutorials', 'cap-intro', 'index.html');
      fs.mkdirSync(path.dirname(tutPath), { recursive: true });
      fs.writeFileSync(tutPath, tutHtml);

      const expectedHash = createHash('sha256').update(tutHtml).digest('hex');
      const expectedGzB64 = gzipSync(tutHtml).toString('base64');

      const spawnSpy = vi.fn((bin, args) => {
        const outIdx = args.indexOf('--out-manifest');
        const outFile = args[outIdx + 1];
        fs.writeFileSync(
          outFile,
          JSON.stringify({
            generatedAt: '2026-12-31T00:00:00Z',
            totalFiles: 1,
            totalRawBytes: tutHtml.length,
            totalGzipBytes: Buffer.from(expectedGzB64, 'base64').length,
            files: [
              {
                slug: 'cap-intro',
                relPath: 'tutorials/cap-intro/index.html',
                contentHash: expectedHash,
                rawSize: tutHtml.length,
                gzipSize: Buffer.from(expectedGzB64, 'base64').length,
                gzipBase64: expectedGzB64,
              },
            ],
          }),
        );
        return { status: 0, stdout: 'Hashed 1 file', stderr: '' };
      });

      const tutorials = new Map([['cap-intro', tutPath]]);
      const prepared = preparePublishArtifacts({
        publicDir,
        tutorials,
        includePages: false,
        inlineGzip: true,
        binPath: '/fake/tutorials-batch-cli',
        spawnSyncFn: spawnSpy,
      });

      expect(spawnSpy).toHaveBeenCalledTimes(1);
      expect(prepared.engine).toBe('rust');
      expect(prepared.hashes.get('cap-intro')).toBe(expectedHash);
      expect(prepared.gzipPayloads.get('cap-intro')).toBe(expectedGzB64);

      const payload = buildPayload(['cap-intro'], tutorials, prepared.gzipPayloads);
      expect(payload['cap-intro']).toBe(expectedGzB64);
      expect(gunzipSync(Buffer.from(payload['cap-intro'], 'base64')).toString('utf8')).toBe(
        tutHtml.toString('utf8'),
      );
    });

    it('backfills any slug omitted by Rust manifest using JS crypto/zlib', () => {
      const publicDir = makeTempDir('hugo-backfill-');
      const f1 = path.join(publicDir, 'a.html');
      const f2 = path.join(publicDir, 'b.html');
      fs.writeFileSync(f1, '<h1>A</h1>');
      fs.writeFileSync(f2, '<h1>B</h1>');

      const hashA = createHash('sha256').update('<h1>A</h1>').digest('hex');
      const hashB = createHash('sha256').update('<h1>B</h1>').digest('hex');
      const gzA = gzipSync(Buffer.from('<h1>A</h1>')).toString('base64');

      const spawnSpy = vi.fn((_bin, args) => {
        const outFile = args[args.indexOf('--out-manifest') + 1];
        fs.writeFileSync(
          outFile,
          JSON.stringify({
            generatedAt: '2026-12-31T00:00:00Z',
            totalFiles: 1,
            totalRawBytes: 10,
            totalGzipBytes: 20,
            files: [{ slug: 'slug-a', relPath: 'a.html', contentHash: hashA, rawSize: 10, gzipSize: 20, gzipBase64: gzA }],
          }),
        );
        return { status: 0, stdout: '', stderr: '' };
      });

      const tutorials = new Map([['slug-a', f1], ['slug-b', f2]]);
      const prepared = preparePublishArtifacts({
        publicDir,
        tutorials,
        binPath: '/fake/tutorials-batch-cli',
        spawnSyncFn: spawnSpy,
      });

      expect(prepared.engine).toBe('rust');
      expect(prepared.hashes.get('slug-a')).toBe(hashA);
      expect(prepared.hashes.get('slug-b')).toBe(hashB);
      expect(gunzipSync(Buffer.from(prepared.gzipPayloads.get('slug-b'), 'base64')).toString('utf8')).toBe('<h1>B</h1>');
    });

    it('fails open seamlessly to JS crypto/zlib when binary exits non-zero, errors, or returns malformed JSON', () => {
      const publicDir = makeTempDir('hugo-fallback-');
      const f1 = path.join(publicDir, 'only.html');
      fs.writeFileSync(f1, '<p>Fallback content</p>');
      const expectedHash = createHash('sha256').update('<p>Fallback content</p>').digest('hex');
      const tutorials = new Map([['only-slug', f1]]);

      const failSpawns = [
        () => ({ status: 1, stdout: '', stderr: 'boom' }),
        () => ({ status: null, error: new Error('ENOENT') }),
        (_bin, args) => {
          fs.writeFileSync(args[args.indexOf('--out-manifest') + 1], '{not json');
          return { status: 0, stdout: '', stderr: '' };
        },
      ];

      for (const spawnSyncFn of failSpawns) {
        const warn = vi.fn();
        const prepared = preparePublishArtifacts({
          publicDir,
          tutorials,
          binPath: '/fake/tutorials-batch-cli',
          spawnSyncFn,
          warn,
        });

        expect(warn).toHaveBeenCalledTimes(1);
        expect(prepared.engine).toBe('js');
        expect(prepared.hashes.get('only-slug')).toBe(expectedHash);
        const payload = buildPayload(['only-slug'], tutorials, prepared.gzipPayloads);
        expect(gunzipSync(Buffer.from(payload['only-slug'], 'base64')).toString('utf8')).toBe(
          '<p>Fallback content</p>',
        );
      }
    });

    it('falls back immediately to JS with zero spawns when binary is absent', () => {
      const publicDir = makeTempDir('hugo-absent-');
      const f1 = path.join(publicDir, 'only.html');
      fs.writeFileSync(f1, '<p>JS path</p>');
      const spawnSpy = vi.fn();

      const res = runRustHashGzip({
        publicDir,
        binPath: null,
        spawnSyncFn: spawnSpy,
      });
      expect(res).toBeNull();
      expect(spawnSpy).not.toHaveBeenCalled();

      const prepared = preparePublishArtifacts({
        publicDir,
        tutorials: new Map([['only', f1]]),
        binPath: null,
        spawnSyncFn: spawnSpy,
      });
      expect(prepared.engine).toBe('js');
      expect(prepared.hashes.get('only')).toBe(createHash('sha256').update('<p>JS path</p>').digest('hex'));
    });
  });
});

describe('rebuild-content.yml promoted Rust CI defaults', () => {
  it('defaults use-rust-cli, use-rust-publisher, and use-rust-webhook to true with QA/secret guards intact', () => {
    const raw = fs.readFileSync(path.join(ROOT, '.github/workflows/rebuild-content.yml'), 'utf8');
    const doc = parseYaml(raw);
    const inputs = doc.on.workflow_dispatch.inputs;

    expect(inputs['use-rust-cli'].type).toBe('boolean');
    expect(inputs['use-rust-cli'].default).toBe(true);

    expect(inputs['use-rust-publisher'].type).toBe('boolean');
    expect(inputs['use-rust-publisher'].default).toBe(true);

    expect(inputs['use-rust-webhook'].type).toBe('boolean');
    expect(inputs['use-rust-webhook'].default).toBe(true);

    // rust-webhook job only spins up on workflow_dispatch when source-repo + slug(s) are supplied
    expect(doc.jobs['rust-webhook'].if).toContain("inputs.source-repo != ''");
    expect(doc.jobs['rust-webhook'].if).toContain("inputs.use-rust-webhook == true");

    // Publish step guards USE_RUST_PUBLISHER against target == 'qa' and missing secrets
    const publishStep = doc.jobs.rebuild.steps.find((s) => s.id === 'publish');
    expect(publishStep.env.USE_RUST_PUBLISHER).toContain("steps.env.outputs.target != 'qa'");
    expect(publishStep.env.USE_RUST_BATCH_CLI).toContain('inputs.use-rust-cli == true');
    expect(publishStep.env.TUTORIALS_BATCH_CLI_BIN).toBe('/tmp/tutorials-rs-bin/tutorials-batch-cli-linux-x64-musl');
  });
});
