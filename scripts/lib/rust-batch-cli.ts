// scripts/lib/rust-batch-cli.ts
//
// Fail-open Node.js wrapper around the standalone pure-Rust `tutorials-batch-cli`
// binary (`sap-tutorials/tutorials-rs`, `hash-gzip` subcommand).
//
// Binary discovery order:
//   1. If `USE_RUST_BATCH_CLI` is explicitly `'false'` or `'0'`, return null (kill-switch).
//   2. If `TUTORIALS_BATCH_CLI_BIN` is set and points to an existing executable file, use it.
//   3. If `USE_RUST_BATCH_CLI` is `'true'` or `'1'`, search `PATH` for `tutorials-batch-cli`
//      (or `tutorials-batch-cli.exe` on Windows).
//   4. Otherwise return null so callers stay on the JS `node:crypto` + `node:zlib` path.
//
// Strictly fail-open: any spawn error, non-zero exit code, timeout, or malformed
// manifest JSON logs a warning and returns `null`, letting callers fall back
// seamlessly to JS SHA-256 + gzip.

import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { spawnSync as _spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export interface RustHashGzipEntry {
  slug: string;
  relPath: string;
  contentHash: string;
  rawSize: number;
  gzipSize: number;
  gzipPath?: string;
  gzipBase64?: string;
}

export interface RustHashGzipManifest {
  generatedAt: string;
  totalFiles: number;
  totalRawBytes: number;
  totalGzipBytes: number;
  files: RustHashGzipEntry[];
}

export interface RustHashGzipResult {
  binPath: string;
  hashes: Map<string, string>;
  gzipPayloads: Map<string, string>;
  totalFiles: number;
  totalRawBytes: number;
  totalGzipBytes: number;
}

export interface DiscoverOptions {
  platform?: NodeJS.Platform;
  isExecutable?: (p: string) => boolean;
}

export interface RunHashGzipOptions {
  publicDir: string;
  slugs?: string[];
  includePages?: boolean;
  inlineGzip?: boolean;
  level?: number;
  env?: NodeJS.ProcessEnv;
  binPath?: string | null;
  spawnSyncFn?: typeof _spawnSync;
  timeoutMs?: number;
  warn?: (msg: string) => void;
}

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!existsSync(filePath)) return false;
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (platform === 'win32') return true;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isTruthyEnv(val: string | undefined): boolean {
  return val === 'true' || val === '1';
}

function isFalsyEnv(val: string | undefined): boolean {
  return val === 'false' || val === '0';
}

/**
 * Discover the `tutorials-batch-cli` binary path, or return `null` when
 * disabled or unavailable.
 */
export function discoverRustBatchCli(
  env: NodeJS.ProcessEnv = process.env,
  opts: DiscoverOptions = {},
): string | null {
  if (isFalsyEnv(env.USE_RUST_BATCH_CLI)) return null;

  const platform = opts.platform ?? process.platform;
  const checkExec = opts.isExecutable ?? ((p: string) => defaultIsExecutable(p, platform));

  const explicit = (env.TUTORIALS_BATCH_CLI_BIN || '').trim();
  if (explicit) {
    return checkExec(explicit) ? explicit : null;
  }

  if (!isTruthyEnv(env.USE_RUST_BATCH_CLI)) return null;

  const pathEnv = env.PATH || env.Path || '';
  if (!pathEnv) return null;

  const candidates = platform === 'win32'
    ? ['tutorials-batch-cli.exe', 'tutorials-batch-cli.cmd', 'tutorials-batch-cli']
    : ['tutorials-batch-cli'];

  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    for (const name of candidates) {
      const full = join(trimmed, name);
      if (checkExec(full)) return full;
    }
  }

  return null;
}

/**
 * Build CLI arguments for `tutorials-batch-cli hash-gzip`.
 */
export function buildHashGzipArgs(opts: {
  publicDir: string;
  outManifest: string;
  inlineGzip?: boolean;
  includePages?: boolean;
  slugs?: string[];
  level?: number;
}): string[] {
  const args = [
    'hash-gzip',
    '--public-dir', opts.publicDir,
    '--out-manifest', opts.outManifest,
    '--level', String(opts.level ?? 6),
  ];
  if (opts.inlineGzip) args.push('--inline-gzip');
  if (opts.includePages) args.push('--include-pages');
  if (opts.slugs && opts.slugs.length > 0) {
    args.push('--slugs', opts.slugs.join(','));
  }
  return args;
}

/**
 * Invoke `tutorials-batch-cli hash-gzip` and return parsed SHA-256 hashes +
 * optional base64 gzip payloads. Returns `null` on any failure (strictly fail-open).
 */
export function runRustHashGzip(opts: RunHashGzipOptions): RustHashGzipResult | null {
  const warn = opts.warn ?? ((msg: string) => console.warn(msg));
  const binPath = opts.binPath !== undefined ? opts.binPath : discoverRustBatchCli(opts.env ?? process.env);
  if (!binPath) return null;

  const spawn = opts.spawnSyncFn ?? _spawnSync;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  let tempDir: string | null = null;

  try {
    tempDir = mkdtempSync(join(tmpdir(), 'tutorials-batch-cli-'));
    const outManifest = join(tempDir, 'manifest.json');
    const args = buildHashGzipArgs({
      publicDir: opts.publicDir,
      outManifest,
      inlineGzip: opts.inlineGzip,
      includePages: opts.includePages,
      slugs: opts.slugs,
      level: opts.level,
    });

    const proc = spawn(binPath, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env ?? process.env,
    });

    if (proc.error) {
      warn(`[rust-batch-cli] spawn failed (falling back to JS): ${proc.error.message}`);
      return null;
    }
    if (proc.status !== 0) {
      const detail = String(proc.stderr || proc.stdout || '').trim().slice(0, 300);
      warn(`[rust-batch-cli] hash-gzip exited with code ${proc.status} (falling back to JS)${detail ? `: ${detail}` : ''}`);
      return null;
    }
    if (!existsSync(outManifest)) {
      warn('[rust-batch-cli] hash-gzip did not write manifest file (falling back to JS)');
      return null;
    }

    const parsed = JSON.parse(readFileSync(outManifest, 'utf8')) as Partial<RustHashGzipManifest>;
    if (!parsed || !Array.isArray(parsed.files)) {
      warn('[rust-batch-cli] hash-gzip produced invalid manifest JSON (falling back to JS)');
      return null;
    }

    const hashes = new Map<string, string>();
    const gzipPayloads = new Map<string, string>();
    for (const entry of parsed.files) {
      if (!entry || typeof entry.slug !== 'string' || typeof entry.contentHash !== 'string') continue;
      const slug = entry.slug.toLowerCase();
      hashes.set(slug, entry.contentHash);
      if (typeof entry.gzipBase64 === 'string' && entry.gzipBase64.length > 0) {
        gzipPayloads.set(slug, entry.gzipBase64);
      }
    }

    return {
      binPath,
      hashes,
      gzipPayloads,
      totalFiles: typeof parsed.totalFiles === 'number' ? parsed.totalFiles : hashes.size,
      totalRawBytes: typeof parsed.totalRawBytes === 'number' ? parsed.totalRawBytes : 0,
      totalGzipBytes: typeof parsed.totalGzipBytes === 'number' ? parsed.totalGzipBytes : 0,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warn(`[rust-batch-cli] hash-gzip error (falling back to JS): ${msg}`);
    return null;
  } finally {
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup
      }
    }
  }
}

/**
 * Compute SHA-256 hashes (and optional pre-computed gzip base64 payloads) for
 * every entry in `tutorials` using `tutorials-batch-cli hash-gzip` when
 * available, falling back seamlessly to JS `node:crypto` + `node:zlib` for
 * any missing key or when the Rust CLI is absent/fails.
 */
export function preparePublishArtifacts(opts: {
  publicDir: string;
  tutorials: Map<string, string>;
  includePages?: boolean;
  inlineGzip?: boolean;
  scopedSlugs?: string[];
  env?: NodeJS.ProcessEnv;
  binPath?: string | null;
  spawnSyncFn?: typeof _spawnSync;
  warn?: (msg: string) => void;
}): {
  hashes: Map<string, string>;
  gzipPayloads: Map<string, string>;
  engine: 'rust' | 'js';
} {
  const rust = runRustHashGzip({
    publicDir: opts.publicDir,
    slugs: opts.scopedSlugs,
    includePages: opts.includePages ?? true,
    inlineGzip: opts.inlineGzip ?? true,
    env: opts.env,
    binPath: opts.binPath,
    spawnSyncFn: opts.spawnSyncFn,
    warn: opts.warn,
  });

  const hashes = new Map<string, string>();
  const gzipPayloads = new Map<string, string>();

  if (rust) {
    for (const [slug, filePath] of opts.tutorials) {
      const h = rust.hashes.get(slug);
      if (h) {
        hashes.set(slug, h);
        const gz = rust.gzipPayloads.get(slug);
        if (gz) gzipPayloads.set(slug, gz);
      } else {
        // Backfill any key not discovered by Rust CLI via JS so results are always complete.
        const content = readFileSync(filePath);
        hashes.set(slug, createHash('sha256').update(content).digest('hex'));
        if (opts.inlineGzip !== false) {
          gzipPayloads.set(slug, gzipSync(content).toString('base64'));
        }
      }
    }
    return { hashes, gzipPayloads, engine: 'rust' };
  }

  for (const [slug, filePath] of opts.tutorials) {
    const content = readFileSync(filePath);
    hashes.set(slug, createHash('sha256').update(content).digest('hex'));
  }
  return { hashes, gzipPayloads, engine: 'js' };
}
