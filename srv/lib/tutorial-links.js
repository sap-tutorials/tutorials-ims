//
// Pure URL/label builder for the ACTIVE-only source & preview links surfaced
// on the admin Tutorials Object Page Lifecycle tab.
// Spec: docs/superpowers/specs/2026-07-28-tutorial-lifecycle-source-preview-links-design.md
//
// Kept pure (no DB, no cds) so the URL logic is unit-testable without a round
// trip. The after('READ','Tutorials') decorator in admin-service.js calls this
// once per row with values it already has (status, slug) plus the RepoCatalog
// lookup (owner, repo, branch).

const GITHUB_BASE = 'https://github.com';
const EMPTY = {
  sourceRepoUrl: undefined, sourceRepoLabel: undefined,
  contribRepoUrl: undefined, contribRepoLabel: undefined,
  qaPreviewUrl: undefined, qaPreviewLabel: undefined,
  mainPreviewUrl: undefined, mainPreviewLabel: undefined,
};

// [#1729] Mirror of SINGLE_REPO_RULES_VR_DEFAULT_REPOS / SINGLE_REPO_RULES_VR_REPOS
// so migrated repos omit the retired `<repo>-Contribution` link on the Admin
// Lifecycle tab.
const SINGLE_REPO_DEFAULTS = new Set(['developer-advocates', 'meta-tutorials', 'community', 'data-warehouse-cloud', 'eda', 'sap-conversational-ai', 'sap-btp-sdk-android', 'xpa-tutorials', 'sap-btp-sdk-ios', 'btp-dev-guidance', 'sap-build-apps', 'sap-mobile-development-kit', 'btp-foundation', 'btp-adai', 'sap-build-process-automation', 'abap-core-development', 'Tutorials', 'tutorials']);

export function isSingleRepoMigrated(repo) {
  if (!repo) return false;
  const baseRepo = String(repo).replace(/-Contribution$/, '');
  const rawEnv = String(process.env.SINGLE_REPO_RULES_VR_REPOS || '').trim();
  if (rawEnv === '*') return true;
  if (rawEnv.length > 0) {
    const allowed = new Set(rawEnv.split(',').map((s) => s.trim()).filter(Boolean));
    if (allowed.has(baseRepo) || allowed.has(repo)) return true;
  }
  return SINGLE_REPO_DEFAULTS.has(baseRepo);
}

export function buildTutorialLinks({ status, slug, owner, repo, branch, singleRepo } = {}) {
  // Non-ACTIVE rows (and rows with no slug) get no links — FE renders the
  // unset DataFieldWithUrl cells as empty. This is the sole ACTIVE gate.
  if (status !== 'ACTIVE' || !slug) return { ...EMPTY };

  const out = { ...EMPTY };

  // QA + main previews depend only on the slug and are always set for ACTIVE
  // rows, independent of RepoCatalog (so a catalog miss/throw never hides them).
  out.qaPreviewUrl = `/tutorials-qa/${slug}`;
  out.qaPreviewLabel = 'View QA Preview';
  out.mainPreviewUrl = `/tutorials/${slug}`;
  out.mainPreviewLabel = 'View Live Tutorial';

  // GitHub links need a repo. owner/branch fall back to project defaults.
  if (repo) {
    const o = owner || 'sap-tutorials';
    const b = branch || 'main';
    out.sourceRepoUrl = `${GITHUB_BASE}/${o}/${repo}/tree/${b}/tutorials/${slug}`;
    out.sourceRepoLabel = `${o}/${repo}`;
    const migrated = singleRepo !== undefined ? Boolean(singleRepo) : isSingleRepoMigrated(repo);
    if (!migrated) {
      out.contribRepoUrl = `${GITHUB_BASE}/${o}/${repo}-Contribution/tree/${b}/tutorials/${slug}`;
      out.contribRepoLabel = `${o}/${repo}-Contribution`;
    }
  }

  return out;
}
