import cds from '@sap/cds';

/**
 * Gather all provenance inputs for a tutorial slug at serve time.
 *
 * Returns { contentHash, sourceCommit, builtAt, report } | null
 * Returns null when the content row is absent or on any error (fail-open).
 *
 * report shape: { status, openHighCount, openMediumCount, runAt, model } | null
 */
export async function loadProvenanceInputs(rawSlug, { gated = false } = {}) {
  const slug = String(rawSlug || '').toLowerCase();
  const { ContentCurrent, Tutorials, FreshnessReport, FreshnessFinding } = cds.entities('com.sap.developers.ims');
  try {
    // slug-canonical: pre-canonicalized (lowercased at line 12)
    const content = await SELECT.one.from(ContentCurrent).columns('contentHash', 'sourceCommit', 'modifiedAt').where({ slug });
    if (!content) return null;

    // slug-canonical: pre-canonicalized (lowercased at line 12)
    const tut = await SELECT.one.from(Tutorials).columns('ID', 'status', 'visibility').where({ slug });
    if (tut && (tut.status === 'INACTIVE' || (tut.visibility === 'ROLE_GATED' && !gated))) {
      return null;
    }
    let report = null;
    if (tut) {
      const rep = await SELECT.one.from(FreshnessReport)
        .columns('ID', 'status', 'openHighCount', 'runAt', 'model')
        .where({ tutorial_ID: tut.ID })
        .orderBy('runAt desc');
      if (rep) {
        // Use JS counting to avoid count(*) as n CI-Node fragility (see memory ci-node-version-mismatch).
        // Scope to the fetched report so multi-report tutorials only count findings for the latest run.
        const medRows = await SELECT.from(FreshnessFinding)
          .columns('ID').where({ report_ID: rep.ID, severity: 'Medium', disposition: 'OPEN' });
        report = {
          status: rep.status,
          openHighCount: rep.openHighCount || 0,
          openMediumCount: medRows.length,
          runAt: rep.runAt,
          model: rep.model,
        };
      }
    }
    return {
      contentHash: content.contentHash,
      sourceCommit: content.sourceCommit || null,
      builtAt: content.modifiedAt || null,
      report,
    };
  } catch (e) {
    console.warn('[provenance-data] load failed, fail-open:', e.message);
    return null;
  }
}
