import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  KNOWN_BAD_SECRETS,
  scanContentForKnownBadSecrets,
} from '../../scripts/check-no-committed-secrets.js';

describe('check-no-committed-secrets', () => {
  const syntheticSecret = 'synthetic-retired-token-value-9999';
  const syntheticEntry = {
    id: 'synthetic-test-secret',
    sha256: createHash('sha256').update(syntheticSecret, 'utf8').digest('hex'),
    length: syntheticSecret.length,
  };

  it('detects exact secret tokens in env exports and YAML assignments', () => {
    const sample = [
      'line 1',
      `export CONTENT_API_KEY="${syntheticSecret}"`,
      'line 3',
    ].join('\n');

    const findings = scanContentForKnownBadSecrets(sample, [syntheticEntry]);
    expect(findings).toEqual([
      {
        id: 'synthetic-test-secret',
        line: 2,
        sha256Prefix: syntheticEntry.sha256.slice(0, 12),
      },
    ]);
  });

  it('detects secrets embedded inside a longer identifier token', () => {
    const sample = `prefix_${syntheticSecret}_suffix`;
    const findings = scanContentForKnownBadSecrets(sample, [syntheticEntry]);
    expect(findings).toHaveLength(1);
    expect(findings[0].id).toBe('synthetic-test-secret');
    expect(findings[0].line).toBe(1);
  });

  it('returns no findings on clean content', () => {
    const sample = 'export CONTENT_API_KEY="$CONTENT_API_KEY"\n';
    expect(scanContentForKnownBadSecrets(sample, [syntheticEntry])).toEqual([]);
  });

  it('does not retain any known-bad plaintext literal in the tripwire or gitleaks config', () => {
    const tripwireSource = readFileSync('scripts/check-no-committed-secrets.js', 'utf8');
    const gitleaksConfig = readFileSync('.gitleaks.toml', 'utf8');

    expect(KNOWN_BAD_SECRETS.length).toBeGreaterThan(0);
    expect(scanContentForKnownBadSecrets(tripwireSource)).toEqual([]);
    expect(scanContentForKnownBadSecrets(gitleaksConfig)).toEqual([]);
  });
});
