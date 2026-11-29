import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  ROTATION_POLICY, assessCredential, collectSecretWarnings, populateSecretPresence,
  rotationRequired, managesCredstorePresence,
} from '../../srv/lib/credential-policy.js';
import { POLICY } from '../../scripts/credential-rotation.mjs';

const now = new Date('2026-11-29T12:00:00.000Z');
const ago = days => new Date(now.getTime() - days * 86_400_000).toISOString();

describe('30-day credential metadata policy', () => {
  it('keeps operator and server policy defaults aligned', () => {
    expect(ROTATION_POLICY).toEqual(POLICY);
  });
  it('warns at exactly 21 days and is critical at exactly 30 days', () => {
    expect(assessCredential({ key: 'TOKEN', lastRotatedAt: ago(21) }, now).warning).toMatchObject({ severity: 'WARNING', reason: 'rotation-age', daysRemaining: 9 });
    expect(assessCredential({ key: 'TOKEN', lastRotatedAt: ago(30) }, now).warning).toMatchObject({ severity: 'CRITICAL', reason: 'rotation-age', daysRemaining: 0 });
    expect(assessCredential({ key: 'TOKEN', lastRotatedAt: ago(29.99) }, now).warning.severity).toBe('WARNING');
    expect(assessCredential({ key: 'TOKEN', lastRotatedAt: ago(0) }, now).warning).toBeNull();
  });
  it.each([null, '', 'invalid', '2026-02-30T00:00:00Z', '2026-12-01T00:00:00Z'])('does not fabricate history for %s', lastRotatedAt => {
    const result = assessCredential({ key: 'TOKEN', lastRotatedAt }, now);
    expect(result.historyRecorded).toBe(false);
    expect(result.status).toBe('unknown');
    expect(result.warning).toMatchObject({ reason: 'missing-history', severity: 'WARNING', daysRemaining: null });
  });
  it('uses the highest-severity warning and earliest known deadline once per row', () => {
    const result = assessCredential({ key: 'TOKEN', lastRotatedAt: ago(22), expiresAt: '2026-11-28' }, now);
    expect(result.warning).toMatchObject({ severity: 'CRITICAL', reason: 'expiry' });
    expect(result.deadlineAt).toBe('2026-11-28T00:00:00.000Z');
    const ageFirst = assessCredential({ key: 'TOKEN', lastRotatedAt: ago(31), expiresAt: '2027-01-01' }, now);
    expect(ageFirst.warning.reason).toBe('rotation-age');
  });
  it('does not hide missing history just because the provider expiry is distant', () => {
    expect(assessCredential({ key: 'TOKEN', expiresAt: '2027-01-01' }, now).warning.reason).toBe('missing-history');
  });
  it('exempts only known configuration identifiers, not arbitrary config kinds', () => {
    for (const key of ['TUTORIALS_APP_ID', 'TUTORIALS_APP_INSTALLATION_ID', 'SMTP_HOST', 'GITHUB_CLIENT_ID']) {
      expect(rotationRequired({ key })).toBe(false);
      expect(assessCredential({ key, lastRotatedAt: ago(90) }, now).warning).toBeNull();
    }
    expect(rotationRequired({ key: 'UNREVIEWED_TOKEN', kind: 'github-app-config' })).toBe(true);
  });
  it('marks malformed expiry metadata for review, not as a proven expiration', () => {
    const result = assessCredential({ key: 'TOKEN', expiresAt: '2026-02-30', lastRotatedAt: ago(0) }, now);
    expect(result.status).toBe('unknown'); expect(result.warning.reason).toBe('policy-metadata');
  });
});

describe('shared warnings and storage-aware presence', () => {
  it('never probes the CI-only key in Credential Store or marks it missing there', async () => {
    const probe = vi.fn(async () => false);
    const rows = [{ key: 'AI_AUTHOR_AICORE_SERVICE_KEY', lastRotatedAt: ago(0) }];
    expect(await collectSecretWarnings(rows, { probe, now })).toEqual([]);
    await populateSecretPresence(rows, probe);
    expect(rows[0].hasValue).toBeNull(); expect(probe).not.toHaveBeenCalled();
    expect(managesCredstorePresence('OTHER_SERVICE_KEY')).toBe(true);
  });
  it('still checks history for the external CI key', async () => {
    const probe = vi.fn();
    const warnings = await collectSecretWarnings([{ key: 'AI_AUTHOR_AICORE_SERVICE_KEY' }], { probe, now });
    expect(warnings[0]).toMatchObject({ reason: 'missing-history', severity: 'WARNING' });
    expect(probe).not.toHaveBeenCalled();
  });
  it('missing/unavailable values remain critical and override other policy findings', async () => {
    const warnings = await collectSecretWarnings([{ key: 'TOKEN', expiresAt: '2027-01-01' }], { probe: async () => false, now });
    expect(warnings).toHaveLength(1); expect(warnings[0].reason).toBe('missing-value');
    expect(warnings[0].severity).toBe('CRITICAL');
  });
  it('sorts critical findings before warning-only unknown history', async () => {
    const warnings = await collectSecretWarnings([
      { key: 'UNKNOWN' }, { key: 'EXPIRED', expiresAt: '2026-11-28', lastRotatedAt: ago(0) },
    ], { probe: async () => true, now });
    expect(warnings.map(w => w.key)).toEqual(['EXPIRED', 'UNKNOWN']);
  });
  it('keeps presence unknown on unexpected transport exceptions', async () => {
    const rows = [{ key: 'TOKEN' }];
    await populateSecretPresence(rows, async () => { throw new Error('sensitive test marker'); });
    expect(rows[0].hasValue).toBeNull();
  });
});

describe('admin warning summaries', () => {
  let formatter;
  runInNewContext(readFileSync('app/admin-shell/webapp/model/credentialWarnings.js', 'utf8'), {
    sap: { ui: { define: (_deps, factory) => { formatter = factory(); } } },
  });
  it('renders reason-aware summaries without null-day expiry messages', () => {
    expect(formatter.summary({ reason: 'missing-value', daysRemaining: null })).toContain('missing or unavailable');
    expect(formatter.summary({ reason: 'missing-history', daysRemaining: null })).toContain('Rotation history');
    expect(formatter.summary({ reason: 'rotation-age', severity: 'CRITICAL', daysRemaining: -1 })).toContain('30-day');
    expect(formatter.summary({ reason: 'expiry', daysRemaining: 0 })).toBe('Expires today');
    expect(formatter.summary({ daysRemaining: null })).not.toContain('null');
    expect(formatter.summary({ reason: 'rotation-age', severity: 'WARNING', daysRemaining: null })).not.toContain('null');
  });
});
