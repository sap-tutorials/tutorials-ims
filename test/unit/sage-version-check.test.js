// test/unit/sage-version-check.test.js
//
// Issue #3448: Unit tests for shared SAGE semver comparison, release-policy
// evaluation, and the srv-sage HTTP 426 Upgrade Required middleware.

import { describe, it, expect, vi } from 'vitest';
import {
  compareSemver,
  evaluateSageVersion,
  createCachedSageVersionEvaluator,
  bustSageVersionCache,
  isClientBelowMinRequired,
  createSageVersionGateMiddleware,
  tryNormalizeSageVersion,
} from '../../packages/core/sage-version.js';

function makeMockRes() {
  const headers = new Map();
  let statusCode = 200;
  let jsonBody = null;
  return {
    setHeader(k, v) { headers.set(k.toLowerCase(), v); },
    getHeader(k) { return headers.get(k.toLowerCase()); },
    status(code) { statusCode = code; return this; },
    json(body) { jsonBody = body; return this; },
    get statusCode() { return statusCode; },
    get jsonBody() { return jsonBody; },
  };
}

describe('SAGE Version Check helpers (#3448)', () => {
  it('compares semantic versions including v-prefix, prereleases, and +build metadata', () => {
    expect(compareSemver('2.1.0', '2.1.1')).toBe(-1);
    expect(compareSemver('2.2.0', '2.1.9')).toBe(1);
    expect(compareSemver('v2.2.0', '2.2.0')).toBe(0);
    expect(compareSemver('2.2.0-beta.1', '2.2.0')).toBe(-1);
    expect(compareSemver('2.2.0-beta.2', '2.2.0-beta.10')).toBe(-1);
    expect(compareSemver('2.2.0-alpha.1', '2.2.0-beta.1')).toBe(-1);
    expect(compareSemver('2.10.0', '2.2.0')).toBe(1);
    // SemVer 2.0.0 §10: +build metadata is valid and ignored for precedence
    expect(tryNormalizeSageVersion('2.2.0+build.123')).toBe('2.2.0+build.123');
    expect(compareSemver('2.2.0+build.1', '2.2.0+build.99')).toBe(0);
    expect(compareSemver('2.2.0-rc.1+sha.abc', '2.2.0')).toBe(-1);
    expect(tryNormalizeSageVersion('not-a-version')).toBeNull();
  });

  it('promotes download target to minRequiredVersion if isLatest was left on an older version', () => {
    const rows = [
      { version: '2.1.0', isLatest: true, isRequired: false, hasAsset: true, releaseNotes: 'old latest' },
      { version: '2.2.0', isLatest: false, isRequired: true, hasAsset: true, releaseNotes: 'required migration' },
    ];
    const res = evaluateSageVersion(rows, '2.0.0');
    expect(res.minRequiredVersion).toBe('2.2.0');
    expect(res.latestVersion).toBe('2.2.0');
    expect(res.downloadUrl).toBe('/api/sage/releases/2.2.0/download');
    expect(res.updateRequired).toBe(true);
  });

  it('ignores invalid ?current= values gracefully and caps changesSince', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      version: `2.${i + 1}.0`,
      isLatest: i === 24,
      isRequired: false,
      hasAsset: true,
      releaseNotes: `Notes ${i + 1}`,
    }));

    const badCurrent = evaluateSageVersion(rows, 'garbage!!!');
    expect(badCurrent.currentVersion).toBeNull();
    expect(badCurrent.updateAvailable).toBeNull();
    expect(badCurrent.changesSince).toEqual([]);

    const capped = evaluateSageVersion(rows, '1.0.0', { maxChangesSince: 5 });
    expect(capped.changesSince).toHaveLength(5);
    expect(capped.changesSince[0].version).toBe('2.25.0');
  });

  it('caches GET /api/sage/version rows within TTL and refreshes on expiry or bustSageVersionCache', async () => {
    let now = 1_000_000;
    const loadRows = vi.fn().mockResolvedValue([
      { version: '2.2.0', isLatest: true, isRequired: false, hasAsset: true, releaseNotes: '**Hello**' },
    ]);
    const renderMarkdownFn = vi.fn((md) => `<p>${md}</p>`);
    const evaluate = createCachedSageVersionEvaluator({
      loadRows,
      renderMarkdownFn,
      ttlMs: 30_000,
      nowFn: () => now,
    });

    const r1 = await evaluate('2.1.0');
    const r2 = await evaluate('2.2.0');
    expect(loadRows).toHaveBeenCalledTimes(1);
    expect(renderMarkdownFn).toHaveBeenCalledTimes(1);
    expect(r1.updateAvailable).toBe(true);
    expect(r2.updateAvailable).toBe(false);

    // Advance past TTL -> refreshes
    now += 31_000;
    await evaluate('2.1.0');
    expect(loadRows).toHaveBeenCalledTimes(2);

    // Bust cache explicitly -> refreshes immediately
    bustSageVersionCache();
    await evaluate('2.1.0');
    expect(loadRows).toHaveBeenCalledTimes(3);
  });

  it('computes minRequiredVersion transitively across downloadable releases', () => {
    const rows = [
      { version: '2.1.0', isLatest: false, isRequired: false, hasAsset: true, releaseNotes: 'old' },
      { version: '2.2.0', isLatest: false, isRequired: true, hasAsset: true, releaseNotes: 'single repo' },
      { version: '2.2.1', isLatest: true, isRequired: false, hasAsset: true, releaseNotes: 'patch' },
      { version: '3.0.0', isLatest: false, isRequired: true, hasAsset: false, releaseNotes: 'draft without asset' },
    ];

    const resOld = evaluateSageVersion(rows, '2.1.0');
    expect(resOld.latestVersion).toBe('2.2.1');
    expect(resOld.minRequiredVersion).toBe('2.2.0');
    expect(resOld.updateAvailable).toBe(true);
    expect(resOld.updateRequired).toBe(true);
    expect(resOld.updateLevel).toBe('required');
    expect(resOld.changesSince.map((c) => c.version)).toEqual(['2.2.1', '2.2.0']);

    const resMid = evaluateSageVersion(rows, '2.2.0');
    expect(resMid.updateAvailable).toBe(true);
    expect(resMid.updateRequired).toBe(false);
    expect(resMid.updateLevel).toBe('recommended');

    const resNoCurrent = evaluateSageVersion(rows, null);
    expect(resNoCurrent.currentVersion).toBeNull();
    expect(resNoCurrent.updateAvailable).toBeNull();
    expect(resNoCurrent.updateRequired).toBeNull();
    expect(resNoCurrent.minRequiredVersion).toBe('2.2.0');
  });

  it('handles isClientBelowMinRequired cleanly for invalid inputs', () => {
    expect(isClientBelowMinRequired('2.1.1', '2.2.0')).toBe(true);
    expect(isClientBelowMinRequired('2.2.0', '2.2.0')).toBe(false);
    expect(isClientBelowMinRequired('2.2.1', '2.2.0')).toBe(false);
    expect(isClientBelowMinRequired(null, '2.2.0')).toBe(false);
    expect(isClientBelowMinRequired('2.1.1', null)).toBe(false);
  });

  describe('createSageVersionGateMiddleware (HTTP 426)', () => {
    it('passes requests without X-Sage-Version header (backwards-compatible with older SAGE)', async () => {
      const loadSummary = vi.fn().mockResolvedValue({ latestVersion: '2.2.0', minRequiredVersion: '2.2.0' });
      const mw = createSageVersionGateMiddleware({ loadSummary });
      const next = vi.fn();
      const res = makeMockRes();

      await mw({ path: '/author/MyOwnedTutorials', headers: {} }, res, next);
      expect(next).toHaveBeenCalledOnce();
      expect(loadSummary).not.toHaveBeenCalled();
    });

    it('rejects clients sending X-Sage-Version below minRequiredVersion with HTTP 426', async () => {
      const loadSummary = vi.fn().mockResolvedValue({ latestVersion: '2.2.1', minRequiredVersion: '2.2.0' });
      const mw = createSageVersionGateMiddleware({ loadSummary });
      const next = vi.fn();
      const res = makeMockRes();

      await mw({ path: '/author/MyOwnedTutorials', headers: { 'x-sage-version': '2.1.1' } }, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(426);
      expect(res.jsonBody).toMatchObject({
        error: 'UPGRADE_REQUIRED',
        currentVersion: '2.1.1',
        latestVersion: '2.2.1',
        minRequiredVersion: '2.2.0',
        updateRequired: true,
        versionCheckUrl: '/api/sage/version',
      });
      expect(res.getHeader('x-sage-latest-version')).toBe('2.2.1');
      expect(res.getHeader('x-sage-min-required-version')).toBe('2.2.0');
    });

    it('allows clients at or above minRequiredVersion and caches summary within TTL', async () => {
      const loadSummary = vi.fn().mockResolvedValue({ latestVersion: '2.2.1', minRequiredVersion: '2.2.0' });
      const mw = createSageVersionGateMiddleware({ loadSummary, ttlMs: 60_000 });
      const next1 = vi.fn();
      const next2 = vi.fn();

      await mw({ path: '/preview/render', headers: { 'x-sage-version': '2.2.0' } }, makeMockRes(), next1);
      await mw({ path: '/author/Tags', headers: { 'x-sage-version': '2.2.1' } }, makeMockRes(), next2);

      expect(next1).toHaveBeenCalledOnce();
      expect(next2).toHaveBeenCalledOnce();
      expect(loadSummary).toHaveBeenCalledTimes(1);
    });

    it('exempts exact /healthz, /api/sage/version, and /api/sage/releases/* but NOT /healthzX or /api/sage/versionX', async () => {
      const loadSummary = vi.fn().mockResolvedValue({ latestVersion: '2.2.0', minRequiredVersion: '2.2.0' });
      const mw = createSageVersionGateMiddleware({ loadSummary });

      for (const path of ['/healthz', '/api/sage/version', '/api/sage/releases/latest/download']) {
        const next = vi.fn();
        await mw({ path, headers: { 'x-sage-version': '1.0.0' } }, makeMockRes(), next);
        expect(next).toHaveBeenCalledOnce();
      }
      expect(loadSummary).not.toHaveBeenCalled();

      // Boundary paths must NOT be exempt
      for (const path of ['/healthzX', '/api/sage/versionX', '/api/sage/releases']) {
        const next = vi.fn();
        const res = makeMockRes();
        await mw({ path, headers: { 'x-sage-version': '1.0.0' } }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(426);
      }
    });

    it('re-fetches release policy after TTL expires', async () => {
      let now = 10_000;
      const loadSummary = vi.fn()
        .mockResolvedValueOnce({ latestVersion: '2.1.0', minRequiredVersion: null })
        .mockResolvedValueOnce({ latestVersion: '2.2.0', minRequiredVersion: '2.2.0' });
      const mw = createSageVersionGateMiddleware({ loadSummary, ttlMs: 30_000, nowFn: () => now });

      const next1 = vi.fn();
      await mw({ path: '/author/Tags', headers: { 'x-sage-version': '2.1.0' } }, makeMockRes(), next1);
      expect(next1).toHaveBeenCalledOnce();

      now += 31_000;
      const next2 = vi.fn();
      const res2 = makeMockRes();
      await mw({ path: '/author/Tags', headers: { 'x-sage-version': '2.1.0' } }, res2, next2);
      expect(next2).not.toHaveBeenCalled();
      expect(res2.statusCode).toBe(426);
      expect(loadSummary).toHaveBeenCalledTimes(2);
    });

    it('fails open when loadSummary throws a DB error', async () => {
      const loadSummary = vi.fn().mockRejectedValue(new Error('HANA transient error'));
      const warn = vi.fn();
      const mw = createSageVersionGateMiddleware({ loadSummary, log: { warn } });
      const next = vi.fn();

      await mw({ path: '/author/Tags', headers: { 'x-sage-version': '1.0.0' } }, makeMockRes(), next);
      expect(next).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
    });
  });
});
