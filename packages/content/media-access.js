import cds from '@sap/cds';
import { createRequire } from 'node:module';
import { MAX_PUBLIC_MEDIA_BYTES } from './media-resource-budget.js';
const { parseMediaUrl } = createRequire(import.meta.url)('./media-policy.cjs');

function matchesCatalog(source, catalog) {
  if (!catalog || typeof catalog.repo !== 'string' ||
      catalog.owner != null && typeof catalog.owner !== 'string') return false;
  return catalog && source.owner.toLowerCase() === (catalog.owner || 'sap-tutorials').toLowerCase() &&
    source.repo.toLowerCase() === catalog.repo.toLowerCase() && source.ref === catalog.branch;
}

// Resolve eligibility before opening any stored attachment. URL/channel
// hints do not grant private access; only protected server mounts select it.
export async function mediaAccess(sourceUrl, kind, store, { privateChannel = null } = {}) {
  const source = parseMediaUrl(sourceUrl, kind);
  if (!source) return { status: 404 };
  if (privateChannel) {
    const role = privateChannel === 'qa' ? 'Tutorial.Author' : 'Tutorial.PreRelease';
    if (!cds.context?.user?.is(role)) return { status: 403 };
  }
  const { Tutorials, RepoCatalog } = cds.entities('com.sap.developers.ims');
  const metadata = await store.head(sourceUrl);
  const oversized = metadata.exists && Number.isFinite(metadata.byteSize) && metadata.byteSize > MAX_PUBLIC_MEDIA_BYTES;
  const tutorialFor = slug => slug
    ? SELECT.one.from(Tutorials).columns('slug', 'status', 'visibility').where({ slug }) : null;
  const tutorial = await tutorialFor(source.slug);
  const associated = metadata.slug && metadata.slug !== source.slug ? await tutorialFor(metadata.slug) : tutorial;
  const catalog = source.slug
    ? await SELECT.one.from(RepoCatalog).columns('owner', 'repo', 'branch').where({ slug: source.slug }) : null;

  if (privateChannel === 'qa') {
    if (source.owner.toLowerCase() !== 'sap-tutorials' || !source.qa || !source.slug) return { status: 403 };
    const publicRepo = source.repo.slice(0, -'-Contribution'.length);
    const approved = await SELECT.one.from(RepoCatalog).columns('owner', 'branch').where({ repo: publicRepo });
    const stored = metadata.exists && metadata.channel === 'qa' && metadata.slug === source.slug;
    if (!approved || (approved.owner || 'sap-tutorials') !== 'sap-tutorials' ||
        !stored && source.ref !== approved.branch) return { status: 403 };
    if (oversized) return { status: 413 };
    return { status: 200, source, stored, allowPrivate: source.ref === approved.branch, mayPersist: !metadata.exists };
  }
  if (privateChannel === 'prerelease') {
    const parent = associated || tutorial;
    if (source.qa || parent?.visibility !== 'ROLE_GATED' || parent.status !== 'ACTIVE' ||
        !metadata.exists || metadata.channel !== 'prod' || metadata.slug !== parent.slug) return { status: 403 };
    if (oversized) return { status: 413 };
    // Beta readers receive only assets already declared by publication. They
    // cannot borrow a repository token to fetch arbitrary source files.
    return { status: 200, source, stored: true, allowPrivate: false, mayPersist: false };
  }

  // Gated tutorial assets cannot fail open to a public cached object/fetch.
  if (source.qa) return { status: 403, privateChannel: 'qa' };
  if (tutorial?.visibility === 'ROLE_GATED') return { status: 403, privateChannel: 'prerelease' };
  const published = tutorial?.status === 'ACTIVE' &&
    ['LISTED', 'UNLISTED'].includes(tutorial.visibility ?? 'LISTED') && matchesCatalog(source, catalog);
  // An anonymous endpoint is not a general-purpose public GitHub proxy.
  // Cold reads need a current published tutorial and its declared source/ref.
  if (!published) return { status: 404 };
  if (oversized) return { status: 413 };
  const stored = metadata.exists && metadata.channel === 'prod' && published && metadata.slug === source.slug;
  // Unknown historical rows are not public evidence. Only catalog-eligible
  // cold requests may obtain fresh anonymous bytes, never those stored bytes.
  return { status: 200, source, stored, allowPrivate: false, slug: published ? source.slug : '',
    mayPersist: published && !metadata.exists, cacheable: published && (!metadata.exists || stored),
    fallbackChannel: !stored && associated?.visibility === 'ROLE_GATED' ? 'prerelease' : null };
}
