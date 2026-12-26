import cds from '@sap/cds';

// Direct reads preserve UNLISTED access, but never disclose prerelease content
// without the existing Tutorial.PreRelease role. Do not cache this decision.
export async function canReadTutorial(slug, user = cds.context?.user) {
  if (typeof slug !== 'string' || !slug.trim()) return false;
  let tutorial;
  try {
    const { Tutorials } = cds.entities('com.sap.developers.ims');
    tutorial = await SELECT.one.from(Tutorials)
      .columns('status', 'visibility')
      .where`LOWER(slug) = ${slug.toLowerCase()}`;
  } catch {
    return false; // Metadata failure must not fall through to content/cache reads.
  }
  if (!tutorial) return false;
  const status = tutorial.status ?? tutorial.STATUS;
  const visibility = tutorial.visibility ?? tutorial.VISIBILITY;
  return status !== 'INACTIVE' && status !== 'DELETED'
    && (visibility !== 'ROLE_GATED' || Boolean(user?.is?.('Tutorial.PreRelease')));
}
