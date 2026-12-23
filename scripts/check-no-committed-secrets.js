#!/usr/bin/env node
// scripts/check-no-committed-secrets.js
//
// #887 backstop. Scans the tracked file tree for known-bad literal secret
// values and fails if any are present. Runs in CI on every push; also
// runnable locally (`node scripts/check-no-committed-secrets.js`).
//
// KEEP THIS LIST SHORT AND SPECIFIC. It is a tripwire for known-exposed
// values (rotated after #887), not a general-purpose secret scanner —
// gitleaks / trufflehog are better for that. The point of the tripwire
// is that if someone accidentally reintroduces one of these values via
// a doc revert or a copy-paste from an old branch, the build fails
// loudly instead of silently reopening the vulnerability.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const KNOWN_BAD_SECRETS = [
  {
    // #887 — DEV CONTENT_API_KEY that was committed to the repo + published docs
    // site before rotation (2026-07). Stored as SHA-256 so the retired plaintext
    // string does not appear anywhere on HEAD while still tripping CI if ever
    // reintroduced via a revert or old-branch merge.
    id: 'issue-887-dev-content-api-key',
    sha256: '58e59896275295e58a8d78af27149243c7d58ffbba48f48caa06f716174782d0',
    length: 30,
  },
];

const IGNORE_PATHS = [];

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Scan text content for any known-bad secret by SHA-256 digest without storing
 * plaintext secret literals in source.
 *
 * @param {string} content
 * @param {Array<{ id: string, sha256: string, length: number }>} [entries]
 * @returns {Array<{ id: string, line: number, sha256Prefix: string }>}
 */
export function scanContentForKnownBadSecrets(content, entries = KNOWN_BAD_SECRETS) {
  if (!content || entries.length === 0) return [];

  const minLen = Math.min(...entries.map(e => e.length));
  const byLength = new Map();
  for (const entry of entries) {
    let set = byLength.get(entry.length);
    if (!set) {
      set = new Map();
      byLength.set(entry.length, set);
    }
    set.set(entry.sha256, entry);
  }
  const lengths = [...byLength.keys()].sort((a, b) => a - b);

  const tokenRe = new RegExp(`[A-Za-z0-9_-]{${minLen},}`, 'g');
  const findings = [];
  const matchedIds = new Set();

  let match;
  while ((match = tokenRe.exec(content)) !== null) {
    const token = match[0];
    const tokenLen = token.length;

    const exactMap = byLength.get(tokenLen);
    if (exactMap) {
      const digest = sha256Hex(token);
      const hit = exactMap.get(digest);
      if (hit && !matchedIds.has(hit.id)) {
        matchedIds.add(hit.id);
        const line = content.slice(0, match.index).split('\n').length;
        findings.push({ id: hit.id, line, sha256Prefix: hit.sha256.slice(0, 12) });
        continue;
      }
    }

    if (tokenLen <= 256) {
      for (const len of lengths) {
        if (len >= tokenLen) break;
        const map = byLength.get(len);
        for (let i = 0; i <= tokenLen - len; i += 1) {
          const digest = sha256Hex(token.slice(i, i + len));
          const hit = map.get(digest);
          if (hit && !matchedIds.has(hit.id)) {
            matchedIds.add(hit.id);
            const line = content.slice(0, match.index + i).split('\n').length;
            findings.push({ id: hit.id, line, sha256Prefix: hit.sha256.slice(0, 12) });
          }
        }
      }
    }
  }

  return findings;
}

function main() {
  const trackedFiles = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .filter(f => !IGNORE_PATHS.includes(f));

  let hits = 0;
  for (const file of trackedFiles) {
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      // Binary or unreadable — skip (git ls-files includes both).
      continue;
    }
    const findings = scanContentForKnownBadSecrets(content);
    for (const finding of findings) {
      console.error(
        `::error file=${file},line=${finding.line}::Known-exposed secret matched (${finding.id}, sha256:${finding.sha256Prefix}…)`,
      );
      hits += 1;
    }
  }

  if (hits > 0) {
    console.error(`\ncheck-no-committed-secrets: ${hits} occurrence(s) found. See docs/developers/operations/rotate-content-api-key.md.`);
    process.exit(1);
  }
  console.log(`check-no-committed-secrets: ok — scanned ${trackedFiles.length} tracked files against ${KNOWN_BAD_SECRETS.length} known-bad digest(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
