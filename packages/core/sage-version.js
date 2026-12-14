// packages/core/sage-version.js
//
// Issue #3448: Shared semantic-version comparison, release-policy evaluation,
// cached version-endpoint loader, and server-side HTTP 426 gate helpers for
// the SAGE VS Code extension.
// Bundled into both srv/lib/_shared/core.bundle.mjs and
// srv-sage/lib/_shared/core.bundle.mjs via scripts/bundle-shared.cjs.

// SemVer 2.0.0: major.minor.patch[-prerelease][+build]
export const SAGE_VERSION_RE = /^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
export const DEFAULT_SAGE_WEB_DOWNLOAD_URL = 'https://developers.sap.com/api-docs/sage/';
export const DEFAULT_MAX_CHANGES_SINCE = 20;

let _cacheGeneration = 0;

/**
 * Invalidate all in-process cached SAGE release rows / version summaries
 * (called after AdminService SageReleases mutations or .vsix uploads).
 */
export function bustSageVersionCache() {
  _cacheGeneration += 1;
}

/**
 * Normalize a version string (e.g. "v2.2.0" -> "2.2.0").
 * Throws an Error with code='BAD_VERSION' if invalid.
 */
export function normalizeSageVersion(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^[vV]/, '');
  if (!cleaned || !SAGE_VERSION_RE.test(cleaned)) {
    const err = new Error('Version must be a valid semantic version (e.g. 2.0.8)');
    err.code = 'BAD_VERSION';
    throw err;
  }
  return cleaned;
}

/**
 * Normalize a version string, returning null instead of throwing when empty/invalid.
 */
export function tryNormalizeSageVersion(raw) {
  if (raw == null || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^[vV]/, '');
  if (!cleaned || !SAGE_VERSION_RE.test(cleaned)) return null;
  return cleaned;
}

function parseSemver(version) {
  const norm = tryNormalizeSageVersion(version);
  if (!norm) return null;
  const m = SAGE_VERSION_RE.exec(norm);
  if (!m) return null;
  // Build metadata (+build) is ignored for version precedence per SemVer 2.0.0 §10.
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

/**
 * SemVer 2.0.0 comparator. Returns -1 if a < b, 0 if a == b, 1 if a > b.
 * Throws if either operand is not a valid semver string.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semantic version comparison: '${a}' vs '${b}'`);
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;  // release > prerelease
  if (bPre.length === 0) return -1; // prerelease < release

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^[0-9]+$/.test(ai);
    const bNum = /^[0-9]+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum) {
      return -1; // numeric identifiers have lower precedence than non-numeric
    } else if (bNum) {
      return 1;
    } else {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Evaluate the current SAGE release catalog for GET /api/sage/version.
 *
 * Key invariants:
 * 1. `minRequiredVersion` is the highest semver among all downloadable
 *    (`hasAsset === true`) releases marked `isRequired === true`.
 *    If v2.2.0 is required and v2.2.1 is later released as recommended,
 *    a client on v2.1.1 is still forced to upgrade.
 * 2. The advertised download target (`latestVersion` / `downloadUrl`) is always
 *    at least `minRequiredVersion` — even if an admin accidentally left `isLatest`
 *    on an older version — so installing the advertised release ALWAYS unlocks
 *    the client.
 */
export function evaluateSageVersion(rows, currentVersionRaw, {
  renderMarkdownFn,
  webDownloadUrl = DEFAULT_SAGE_WEB_DOWNLOAD_URL,
  maxChangesSince = DEFAULT_MAX_CHANGES_SINCE,
} = {}) {
  const currentVersion = tryNormalizeSageVersion(
    typeof currentVersionRaw === 'string' ? currentVersionRaw : null,
  );
  const render = typeof renderMarkdownFn === 'function' ? renderMarkdownFn : () => '';

  // Only consider releases that actually have a downloadable .vsix asset and a valid semver.
  const published = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.hasAsset && tryNormalizeSageVersion(r.version))
    .map((r) => ({ ...r, version: tryNormalizeSageVersion(r.version) }));

  if (published.length === 0) {
    return {
      hasRelease: false,
      latestVersion: null,
      title: null,
      releaseNotes: '',
      releaseNotesHtml: '',
      publishedAt: null,
      isRequired: false,
      minRequiredVersion: null,
      filename: null,
      byteSize: null,
      contentHash: null,
      downloadUrl: null,
      webDownloadUrl,
      currentVersion,
      updateAvailable: false,
      updateRequired: false,
      updateLevel: 'none',
      changesSince: [],
    };
  }

  // Sort descending by semver, tie-break by publishedAt desc
  const sortedBySemverDesc = [...published].sort((a, b) => {
    const cmp = compareSemver(b.version, a.version);
    if (cmp !== 0) return cmp;
    const da = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const db = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return db - da;
  });

  // Highest semver among all published releases marked isRequired === true.
  const highestRequired = sortedBySemverDesc.find((r) => Boolean(r.isRequired)) || null;
  const minRequiredVersion = highestRequired ? highestRequired.version : null;

  // Explicit isLatest wins UNLESS it falls below minRequiredVersion (which would
  // point clients at a version that still fails the required-update lock).
  const markedLatest = sortedBySemverDesc.find((r) => Boolean(r.isLatest)) || sortedBySemverDesc[0];
  const latest =
    highestRequired && compareSemver(markedLatest.version, highestRequired.version) < 0
      ? highestRequired
      : markedLatest;

  let updateAvailable = null;
  let updateRequired = null;
  let updateLevel = null;
  let changesSince = [];

  if (currentVersion) {
    const behindLatest = compareSemver(currentVersion, latest.version) < 0;
    const behindMinRequired = minRequiredVersion != null
      && compareSemver(currentVersion, minRequiredVersion) < 0;
    updateRequired = behindMinRequired;
    updateAvailable = behindLatest || behindMinRequired;
    updateLevel = updateRequired ? 'required' : (updateAvailable ? 'recommended' : 'none');

    if (updateAvailable) {
      const cap = Number.isInteger(maxChangesSince) && maxChangesSince > 0
        ? maxChangesSince
        : DEFAULT_MAX_CHANGES_SINCE;
      changesSince = sortedBySemverDesc
        .filter((r) =>
          compareSemver(r.version, currentVersion) > 0
          && compareSemver(r.version, latest.version) <= 0
        )
        .slice(0, cap)
        .map((r) => ({
          version: r.version,
          title: r.title || `SAGE ${r.version}`,
          isRequired: Boolean(r.isRequired),
          releaseNotes: r.releaseNotes || '',
          releaseNotesHtml: r.releaseNotesHtml ?? render(r.releaseNotes || ''),
          publishedAt: r.publishedAt || null,
        }));
    }
  }

  const filename = latest.filename || `sage-tutorial-extension-${latest.version}.vsix`;
  return {
    hasRelease: true,
    latestVersion: latest.version,
    title: latest.title || `SAGE ${latest.version}`,
    releaseNotes: latest.releaseNotes || '',
    releaseNotesHtml: latest.releaseNotesHtml ?? render(latest.releaseNotes || ''),
    publishedAt: latest.publishedAt || null,
    isRequired: Boolean(latest.isRequired),
    minRequiredVersion,
    filename,
    byteSize: latest.byteSize ?? null,
    contentHash: latest.contentHash || null,
    downloadUrl: `/api/sage/releases/${encodeURIComponent(latest.version)}/download`,
    webDownloadUrl,
    currentVersion,
    updateAvailable,
    updateRequired,
    updateLevel,
    changesSince,
  };
}

/**
 * Create a short-TTL in-memory cache around SageReleases rows + pre-rendered
 * releaseNotesHtml so anonymous GET /api/sage/version requests do not hit HANA
 * or re-render Markdown on every poll.
 */
export function createCachedSageVersionEvaluator({
  loadRows,
  renderMarkdownFn,
  ttlMs = 30_000,
  nowFn = () => Date.now(),
  maxChangesSince = DEFAULT_MAX_CHANGES_SINCE,
} = {}) {
  const render = typeof renderMarkdownFn === 'function' ? renderMarkdownFn : () => '';
  let cached = null; // { expiresAt, generation, rows }

  const getRows = async () => {
    const now = nowFn();
    if (cached && cached.generation === _cacheGeneration && cached.expiresAt > now) {
      return cached.rows;
    }
    const rawRows = await loadRows();
    const enriched = (Array.isArray(rawRows) ? rawRows : []).map((r) => ({
      ...r,
      releaseNotesHtml: render(r.releaseNotes || ''),
    }));
    cached = {
      expiresAt: now + ttlMs,
      generation: _cacheGeneration,
      rows: enriched,
    };
    return enriched;
  };

  const evaluate = async (currentVersionRaw) => {
    const rows = await getRows();
    return evaluateSageVersion(rows, currentVersionRaw, {
      renderMarkdownFn: render,
      maxChangesSince,
    });
  };

  evaluate.clearCache = () => {
    cached = null;
  };

  return evaluate;
}

/**
 * Helper used by the server-side HTTP 426 middleware on srv-sage.
 * Returns true ONLY when clientVersion is a valid semver strictly below minRequiredVersion.
 */
export function isClientBelowMinRequired(clientVersionRaw, minRequiredVersion) {
  const client = tryNormalizeSageVersion(clientVersionRaw);
  const minReq = tryNormalizeSageVersion(minRequiredVersion);
  if (!client || !minReq) return false;
  return compareSemver(client, minReq) < 0;
}

const DEFAULT_EXEMPT_EXACT = ['/healthz', '/api/sage/version'];
const DEFAULT_EXEMPT_PREFIXES = ['/api/sage/releases/'];

function isExemptPath(reqPath, exemptExact, exemptPrefixes) {
  const cleanPath = String(reqPath || '').split('?')[0];
  if (exemptExact.includes(cleanPath)) return true;
  return exemptPrefixes.some((p) => cleanPath.startsWith(p));
}

/**
 * Express middleware that enforces `minRequiredVersion` with HTTP 426 Upgrade Required
 * whenever a client supplies the `X-Sage-Version` request header.
 *
 * - Backwards-compatible: requests without `X-Sage-Version` pass through untouched.
 * - Exempts exact `/healthz`, `/api/sage/version`, and prefix `/api/sage/releases/`
 *   so blocked clients can always inspect release notes and download the required upgrade.
 * - Short-TTL cached and fail-open on DB errors so transient DB hiccups cannot
 *   cause a false lockout.
 */
export function createSageVersionGateMiddleware({
  loadSummary,
  ttlMs = 30_000,
  nowFn = () => Date.now(),
  exemptExact = DEFAULT_EXEMPT_EXACT,
  exemptPrefixes = DEFAULT_EXEMPT_PREFIXES,
  log,
} = {}) {
  let cached = null; // { expiresAt, generation, minRequiredVersion, latestVersion }

  const getSummary = async () => {
    const now = nowFn();
    if (cached && cached.generation === _cacheGeneration && cached.expiresAt > now) {
      return cached;
    }
    const fresh = await loadSummary();
    cached = {
      expiresAt: now + ttlMs,
      generation: _cacheGeneration,
      minRequiredVersion: fresh?.minRequiredVersion ?? null,
      latestVersion: fresh?.latestVersion ?? null,
    };
    return cached;
  };

  const middleware = async (req, res, next) => {
    const reqPath = req.path || req.url || '';
    if (isExemptPath(reqPath, exemptExact, exemptPrefixes)) {
      return next();
    }

    const rawHeader = req.headers?.['x-sage-version'];
    const clientVersion = tryNormalizeSageVersion(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader);
    if (!clientVersion) {
      return next();
    }

    let summary;
    try {
      summary = await getSummary();
    } catch (err) {
      if (log?.warn) log.warn('sage-version-gate: failed to load release policy (failing open):', err?.message ?? err);
      return next();
    }

    if (summary.latestVersion) {
      res.setHeader('X-Sage-Latest-Version', summary.latestVersion);
    }
    if (summary.minRequiredVersion) {
      res.setHeader('X-Sage-Min-Required-Version', summary.minRequiredVersion);
    }

    if (isClientBelowMinRequired(clientVersion, summary.minRequiredVersion)) {
      const target = summary.latestVersion || summary.minRequiredVersion;
      return res.status(426).json({
        error: 'UPGRADE_REQUIRED',
        message: `SAGE v${clientVersion} is no longer supported. Please upgrade to v${target} (minimum required: v${summary.minRequiredVersion}).`,
        currentVersion: clientVersion,
        latestVersion: summary.latestVersion,
        minRequiredVersion: summary.minRequiredVersion,
        updateRequired: true,
        versionCheckUrl: '/api/sage/version',
      });
    }

    return next();
  };

  middleware.clearCache = () => {
    cached = null;
  };

  return middleware;
}
