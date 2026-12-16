// test/unit/srv/homepage-layout-service.test.js
//
// Comprehensive CAP backend integration test suite for Issue #3474
// (WYSIWYG Editor for Homepage and Content Shelves — PR 4):
//   - Cold-start idempotent seeding across all 8 workspaces
//   - listHomepageWorkspaces (excludes draftLayoutJson) & getHomepageEditorBundle
//   - saveHomepageDraft optimistic concurrency (409 Conflict) + snapshots
//   - validateHomepageLayout server-side internal slug resolution & dynamic shelves
//   - Two-tier Admin vs SuperAdmin RBAC + privilege-escalation guard on HomepageConfig
//   - SuperAdmin setEditorPublishPolicy(true) promotion unlocking Admin publish
//   - publishHomepageLayout (PUBLISHED revision + HomepageShelves sync + gzipped BLOB)
//   - rollbackHomepageLayout (forward ROLLBACK revision + live BLOB update)
//   - scheduleHomepageLayout + cancelHomepageSchedule + homepage-layout-schedule-job
//   - createHomepagePreviewLink / revokeHomepagePreviewLink + GET /preview/pages/:token
//   - searchCuratableContent & previewDynamicShelf (with fallback modes)
//   - GET /build/homepage-layouts feed & _classify-rebuild-mode.js classification

import { gunzipSync } from 'node:zlib';
import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';
import { seedHomepageLayoutWorkspaces } from '../../../srv/lib/homepage-layout/seed-homepage-layout.js';
import { runHomepageLayoutSchedule } from '../../../srv/jobs/homepage-layout-schedule-job.js';
import { _resetPreviewRateLimitForTests } from '../../../srv/routes/homepage-preview.js';
import { classifyRebuildMode } from '../../../srv/lib/_classify-rebuild-mode.js';
import { toBuffer } from '../../../srv/lib/content-store.js';

const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };
const SUPERADMIN_AUTH = { auth: { username: 'superadmin', password: 'superadmin' } };
const NS = 'com.sap.developers.ims';
const EXT_NS = 'com.sap.developers.ims.external';
const HOMEPAGE_CONFIG_ID = '00000000-0000-0000-0000-00000000c8ae';

describe('WYSIWYG Homepage & Content Shelves Editor CAP Backend (#3474)', () => {
  const { GET, POST, PATCH } = cds.test('serve', '--project', '.', '--in-memory');

  beforeAll(async () => {
    _resetPreviewRateLimitForTests();
    // Seed a handful of curatable records (Tutorials, Concepts, ConceptLinks, TutorialRank, BlogPosts, Videos)
    const ims = cds.entities(NS);
    const ext = cds.entities(EXT_NS);
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 1000 * 86_400_000).toISOString(); // 1000 days ago

    const tutFreshId = '3474aaaa-0000-4000-8000-000000000001';
    const tutOldId = '3474aaaa-0000-4000-8000-000000000002';
    const conceptId = '3474bbbb-0000-4000-8000-000000000001';

    await INSERT.into(ims.Tutorials).entries([
      {
        ID: tutFreshId,
        legacyId: 347401,
        slug: 'cap-fresh-tutorial',
        title: 'Fresh CAP Tutorial on SAP BTP',
        description: 'Build a CAP service with HANA Cloud.',
        status: 'ACTIVE',
        visibility: 'LISTED',
        primaryTag: 'cap',
        experienceTag: 'beginner',
      },
      {
        ID: tutOldId,
        legacyId: 347402,
        slug: 'cap-legacy-tutorial',
        title: 'Legacy CAP Tutorial',
        description: 'Older CAP tutorial for freshness fallback testing.',
        status: 'ACTIVE',
        visibility: 'LISTED',
        primaryTag: 'cap',
        experienceTag: 'advanced',
      },
    ]);

    await INSERT.into(ims.TutorialMeta).entries([
      { ID: '3474cccc-0000-4000-8000-000000000001', tutorial_ID: tutFreshId, reviewedDate: nowIso },
      { ID: '3474cccc-0000-4000-8000-000000000002', tutorial_ID: tutOldId, reviewedDate: oldIso },
    ]);

    await INSERT.into(ims.Concepts).entries({
      ID: conceptId,
      slug: 'sap-cap-3474',
      name: 'SAP CAP Framework',
      description: 'Cloud Application Programming Model.',
      status: 'ACTIVE',
      publishedAt: nowIso,
      extractionCount: 15,
      aliasSearchBlob: 'cap cds cloud-application-programming',
    });

    await INSERT.into(ims.TutorialConceptLinks).entries([
      {
        ID: '3474dddd-0000-4000-8000-000000000001',
        tutorial_ID: tutFreshId,
        concept_ID: conceptId,
        predicate: 'teaches',
        confidence: 0.95,
      },
      {
        ID: '3474dddd-0000-4000-8000-000000000002',
        tutorial_ID: tutOldId,
        concept_ID: conceptId,
        predicate: 'teaches',
        confidence: 0.85,
      },
    ]);

    await INSERT.into(ims.TutorialRank).entries([
      { slug: 'cap-fresh-tutorial', score: 0.95, computedAt: nowIso },
      { slug: 'cap-legacy-tutorial', score: 0.42, computedAt: nowIso },
    ]);

    await INSERT.into(ext.BlogPosts).entries({
      ID: '3474eeee-0000-4000-8000-000000000001',
      slug: 'cap-blog-3474',
      title: 'SAP CAP 10 Release Highlights',
      excerpt: 'Overview of CAP 10 features.',
      url: 'https://community.sap.com/t5/cap-10-highlights',
      postedAt: nowIso,
    });

    await INSERT.into(ext.Videos).entries({
      ID: '3474ffff-0000-4000-8000-000000000001',
      slug: 'cap-video-3474',
      title: 'CAP Deep Dive Video',
      url: 'https://www.youtube.com/watch?v=cap3474',
      publishedAt: nowIso,
      channelTitle: 'SAP Developers',
      viewCount: 5000,
      excludeFromHomepage: false,
    });
  });

  // ─── 1. Cold-start idempotent seeding & list exclusion ───────────────────
  it('seeds all 8 workspaces idempotently without overwriting edits', async () => {
    const first = await seedHomepageLayoutWorkspaces(cds.db);
    expect(first.total).toBe(8);

    const listRes = await GET('/admin/listHomepageWorkspaces()', ADMIN_AUTH);
    expect(listRes.status).toBe(200);
    const items = listRes.data.value;
    expect(items).toHaveLength(8);
    expect(items.map((w) => w.pageSlug)).toEqual([
      'home',
      'verb-learn',
      'verb-build',
      'verb-integrate',
      'verb-model',
      'verb-operate',
      'verb-ai',
      'verb-connect',
    ]);
    // Must NEVER include LargeString draftLayoutJson on list queries
    for (const w of items) {
      expect(w.draftLayoutJson).toBeUndefined();
    }

    // Second seed call must be a complete no-op (0 seeded)
    const second = await seedHomepageLayoutWorkspaces(cds.db);
    expect(second.seeded).toBe(0);
    expect(second.skipped).toBe(8);
  });

  // ─── 2. getHomepageEditorBundle & capabilities ───────────────────────────
  it('returns workspace bundle with two-tier capabilities for Admin vs SuperAdmin', async () => {
    const adminRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      ADMIN_AUTH,
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.data.workspace.pageSlug).toBe('home');
    expect(adminRes.data.capabilities).toMatchObject({
      isSuperAdmin: false,
      editorAllowAdminPublish: false,
      canSaveDraft: true,
      canSharePreview: true,
      canPublish: false,
    });
    const draftDoc = JSON.parse(adminRes.data.draftDocumentJson);
    expect(draftDoc.pageSlug).toBe('home');
    expect(draftDoc.sections.length).toBeGreaterThan(0);

    const superRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      SUPERADMIN_AUTH,
    );
    expect(superRes.status).toBe(200);
    expect(superRes.data.capabilities).toMatchObject({
      isSuperAdmin: true,
      canPublish: true,
    });
  });

  // ─── 3. saveHomepageDraft optimistic concurrency (409) & snapshot ────────
  it('saves working draft with optimistic concurrency and rejects stale expectedDraftRevision with 409', async () => {
    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      ADMIN_AUTH,
    );
    const doc = JSON.parse(bundleRes.data.draftDocumentJson);
    const rev1 = bundleRes.data.workspace.draftRevision;

    // Update hero headline
    const hero = doc.sections.find((s) => s.type === 'hero-banner');
    hero.headline = 'SAP Developers Portal — Updated Draft';

    const saveRes = await POST(
      '/admin/saveHomepageDraft',
      {
        pageSlug: 'home',
        layoutJson: JSON.stringify(doc),
        expectedDraftRevision: rev1,
        createSnapshot: true,
        commitMessage: 'Draft headline tweak',
      },
      ADMIN_AUTH,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.data.draftRevision).toBe(rev1 + 1);
    expect(saveRes.data.snapshotRevisionNumber).toBeGreaterThanOrEqual(2);

    // Stale expectedDraftRevision must fail with 409 Conflict
    await expect(
      POST(
        '/admin/saveHomepageDraft',
        {
          pageSlug: 'home',
          layoutJson: JSON.stringify(doc),
          expectedDraftRevision: rev1,
          createSnapshot: false,
          commitMessage: 'Stale write',
        },
        ADMIN_AUTH,
      ),
    ).rejects.toMatchObject({ response: { status: 409 } });
  });

  // ─── 4. validateHomepageLayout server-side broken internal links ─────────
  it('flags broken internal /tutorials/:slug links on server validation', async () => {
    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      ADMIN_AUTH,
    );
    const doc = JSON.parse(bundleRes.data.draftDocumentJson);
    const hero = doc.sections.find((s) => s.type === 'hero-banner');
    hero.primaryCta = {
      label: 'Missing Tutorial',
      href: '/tutorials/does-not-exist-anywhere/',
    };

    const valRes = await POST(
      '/admin/validateHomepageLayout',
      { pageSlug: 'home', layoutJson: JSON.stringify(doc) },
      ADMIN_AUTH,
    );
    expect(valRes.status).toBe(200);
    expect(valRes.data.canPublish).toBe(false);
    expect(valRes.data.errorCount).toBeGreaterThanOrEqual(1);
    expect(
      valRes.data.diagnostics.some((d) => d.code === 'BROKEN_INTERNAL_LINK'),
    ).toBe(true);

    // Valid active tutorial slug passes
    hero.primaryCta = {
      label: 'Fresh CAP Tutorial',
      href: '/tutorials/cap-fresh-tutorial/',
    };
    const okRes = await POST(
      '/admin/validateHomepageLayout',
      { pageSlug: 'home', layoutJson: JSON.stringify(doc) },
      ADMIN_AUTH,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.data.canPublish).toBe(true);
  });

  // ─── 5. Two-tier RBAC & Mandatory Privilege-Escalation Guard ─────────────
  it('blocks standard Admin from publish/schedule/rollback/policy AND direct HomepageConfig elevation (403)', async () => {
    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      ADMIN_AUTH,
    );
    const rev = bundleRes.data.workspace.draftRevision;

    // 5a. Standard Admin blocked on publishHomepageLayout
    await expect(
      POST(
        '/admin/publishHomepageLayout',
        { pageSlug: 'home', expectedDraftRevision: rev, commitMessage: 'Unauthorized publish' },
        ADMIN_AUTH,
      ),
    ).rejects.toMatchObject({ response: { status: 403 } });

    // 5b. Standard Admin blocked on scheduleHomepageLayout
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    await expect(
      POST(
        '/admin/scheduleHomepageLayout',
        {
          pageSlug: 'home',
          expectedDraftRevision: rev,
          publishAt: futureIso,
          unpublishAt: null,
          commitMessage: 'Unauthorized schedule',
        },
        ADMIN_AUTH,
      ),
    ).rejects.toMatchObject({ response: { status: 403 } });

    // 5c. Standard Admin blocked on rollbackHomepageLayout
    await expect(
      POST(
        '/admin/rollbackHomepageLayout',
        { pageSlug: 'home', targetRevisionNumber: 1, commitMessage: 'Unauthorized rollback' },
        ADMIN_AUTH,
      ),
    ).rejects.toMatchObject({ response: { status: 403 } });

    // 5d. Standard Admin blocked on setEditorPublishPolicy
    await expect(
      POST('/admin/setEditorPublishPolicy', { allowAdminPublish: true }, ADMIN_AUTH),
    ).rejects.toMatchObject({ response: { status: 403 } });

    // 5e. MANDATORY PRIVILEGE-ESCALATION GUARD: Standard Admin blocked on direct PATCH /admin/HomepageConfig
    await GET('/admin/HomepageConfig', ADMIN_AUTH); // ensure singleton row exists
    await expect(
      PATCH(
        `/admin/HomepageConfig(${HOMEPAGE_CONFIG_ID})`,
        { editorAllowAdminPublish: true },
        ADMIN_AUTH,
      ),
    ).rejects.toMatchObject({ response: { status: 403 } });

    // Standard Admin CAN still update non-privileged HomepageConfig fields (e.g. videoBandEnabled)
    const okPatch = await PATCH(
      `/admin/HomepageConfig(${HOMEPAGE_CONFIG_ID})`,
      { videoBandEnabled: true },
      ADMIN_AUTH,
    );
    expect(okPatch.status).toBe(200);
  });

  // ─── 6. SuperAdmin publishes + syncs verb HomepageShelves + writes BLOB ──
  it('publishes verb-build layout, syncs canonical HomepageShelves, and writes gzipped page-build BLOB', async () => {
    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='verb-build')",
      SUPERADMIN_AUTH,
    );
    const doc = JSON.parse(bundleRes.data.draftDocumentJson);
    const startHere = doc.sections.find(
      (s) => s.type === 'verb-canonical-shelf' && s.shelfKey === 'START_HERE',
    );
    expect(startHere).toBeTruthy();

    startHere.items.push({
      slotId: '34749999-0000-4000-8000-000000000099',
      title: 'Fresh CAP Tutorial Link',
      url: '/tutorials/cap-fresh-tutorial/',
      description: 'Added via WYSIWYG editor and synced to HomepageShelves',
      badge: 'NEW',
      isExternal: false,
      isActive: true,
      requiresLogin: false,
      sortOrder: 5,
      linkStatus: 'OK',
      personaTags: [],
      personaWeight: 0,
      personaHidden: [],
      overrides: {},
    });

    const saveRes = await POST(
      '/admin/saveHomepageDraft',
      {
        pageSlug: 'verb-build',
        layoutJson: JSON.stringify(doc),
        expectedDraftRevision: bundleRes.data.workspace.draftRevision,
        createSnapshot: false,
        commitMessage: 'Add canonical CAP link',
      },
      SUPERADMIN_AUTH,
    );
    expect(saveRes.status).toBe(200);

    const pubRes = await POST(
      '/admin/publishHomepageLayout',
      {
        pageSlug: 'verb-build',
        expectedDraftRevision: saveRes.data.draftRevision,
        commitMessage: 'Publish updated Build hub',
      },
      SUPERADMIN_AUTH,
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.data.pageKey).toBe('page-build');
    expect(pubRes.data.publishedRevisionNumber).toBeGreaterThanOrEqual(2);
    expect(pubRes.data.shelfSyncOps).toBeGreaterThan(0);

    // Verify canonical HomepageShelves row was synced!
    const { HomepageShelves, ContentCurrent } = cds.entities(NS);
    const syncedRow = await SELECT.one
      .from(HomepageShelves)
      .where({ verb: 'BUILD', url: '/tutorials/cap-fresh-tutorial/' });
    expect(syncedRow).toBeTruthy();
    expect(syncedRow.title).toBe('Fresh CAP Tutorial Link');
    expect(syncedRow.isActive).toBe(true);

    // Verify gzipped BLOB in ContentCurrent
    const blobRow = await SELECT.one
      .from(ContentCurrent)
      .columns('content', 'contentHash')
      .where({ slug: 'page-build' });
    expect(blobRow).toBeTruthy();
    const html = gunzipSync(await toBuffer(blobRow.content)).toString('utf8');
    expect(html).toContain('Fresh CAP Tutorial Link');
    expect(html).toContain('data-page-slug="verb-build"');
  });

  // ─── 7. SuperAdmin promotes Admin policy → standard Admin can publish ────
  it('allows standard Admin to publish immediately after SuperAdmin enables editorAllowAdminPublish', async () => {
    const policyRes = await POST(
      '/admin/setEditorPublishPolicy',
      { allowAdminPublish: true },
      SUPERADMIN_AUTH,
    );
    expect(policyRes.status).toBe(200);
    expect(policyRes.data.editorAllowAdminPublish).toBe(true);

    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='home')",
      ADMIN_AUTH,
    );
    expect(bundleRes.data.capabilities.canPublish).toBe(true);

    const pubRes = await POST(
      '/admin/publishHomepageLayout',
      {
        pageSlug: 'home',
        expectedDraftRevision: bundleRes.data.workspace.draftRevision,
        commitMessage: 'Admin direct publish after policy promotion',
      },
      ADMIN_AUTH,
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.data.pageKey).toBe('page-index');

    // Verify revision history list excludes layoutJson & rollback creates forward ROLLBACK rev
    const revListRes = await GET(
      "/admin/listHomepageRevisions(pageSlug='home',limit=20)",
      ADMIN_AUTH,
    );
    expect(revListRes.status).toBe(200);
    expect(revListRes.data.value.length).toBeGreaterThanOrEqual(2);
    for (const r of revListRes.data.value) {
      expect(r.layoutJson).toBeUndefined();
    }

    const rollbackRes = await POST(
      '/admin/rollbackHomepageLayout',
      {
        pageSlug: 'home',
        targetRevisionNumber: 1,
        commitMessage: 'Rollback to initial seed',
      },
      ADMIN_AUTH,
    );
    expect(rollbackRes.status).toBe(200);
    expect(rollbackRes.data.publishedRevisionNumber).toBeGreaterThan(
      pubRes.data.publishedRevisionNumber,
    );

    const revDetailRes = await GET(
      `/admin/getHomepageRevision(pageSlug='home',revisionNumber=${rollbackRes.data.publishedRevisionNumber})`,
      ADMIN_AUTH,
    );
    expect(revDetailRes.data.kind).toBe('ROLLBACK');

    // Restore policy back to false
    await POST('/admin/setEditorPublishPolicy', { allowAdminPublish: false }, SUPERADMIN_AUTH);
  });

  // ─── 8. Scheduling + Cancel + Scheduled Launch & Auto-Unpublish Job ──────
  it('supports scheduling, canceling, cron auto-publish, and cron auto-unpublish revert', async () => {
    const bundleRes = await GET(
      "/admin/getHomepageEditorBundle(pageSlug='verb-learn')",
      SUPERADMIN_AUTH,
    );
    const doc = JSON.parse(bundleRes.data.draftDocumentJson);
    const hero = doc.sections.find((s) => s.type === 'hero-banner');
    hero.headline = 'Learn Campaign Headline';

    const saveRes = await POST(
      '/admin/saveHomepageDraft',
      {
        pageSlug: 'verb-learn',
        layoutJson: JSON.stringify(doc),
        expectedDraftRevision: bundleRes.data.workspace.draftRevision,
        createSnapshot: false,
        commitMessage: 'Campaign hero',
      },
      SUPERADMIN_AUTH,
    );

    const tPub = new Date(Date.now() + 600_000).toISOString();
    const tUnpub = new Date(Date.now() + 1_200_000).toISOString();

    const schedRes = await POST(
      '/admin/scheduleHomepageLayout',
      {
        pageSlug: 'verb-learn',
        expectedDraftRevision: saveRes.data.draftRevision,
        publishAt: tPub,
        unpublishAt: tUnpub,
        commitMessage: 'Scheduled campaign',
      },
      SUPERADMIN_AUTH,
    );
    expect(schedRes.status).toBe(200);
    expect(schedRes.data.status).toBe('SCHEDULED');
    expect(schedRes.data.revertToRevisionNumber).toBe(1);

    // Cancel and verify restoration
    const cancelRes = await POST(
      '/admin/cancelHomepageSchedule',
      { pageSlug: 'verb-learn' },
      SUPERADMIN_AUTH,
    );
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.data.status).toBe('PUBLISHED');
    expect(cancelRes.data.scheduledPublishAt).toBeNull();

    // Re-schedule and exercise cron promotion + auto-unpublish revert
    const sched2 = await POST(
      '/admin/scheduleHomepageLayout',
      {
        pageSlug: 'verb-learn',
        expectedDraftRevision: saveRes.data.draftRevision,
        publishAt: tPub,
        unpublishAt: tUnpub,
        commitMessage: 'Scheduled campaign 2',
      },
      SUPERADMIN_AUTH,
    );
    expect(sched2.data.status).toBe('SCHEDULED');

    // Run cron at tPub + 10s → should promote scheduled revision
    const promoteRun = await runHomepageLayoutSchedule(null, {
      now: Date.parse(tPub) + 10_000,
      skipRebuildTrigger: true,
    });
    expect(promoteRun.promoted).toBe(1);
    expect(promoteRun.reverted).toBe(0);

    const { ContentCurrent, HomepageLayoutWorkspaces } = cds.entities(NS);
    const midBlob = await SELECT.one
      .from(ContentCurrent)
      .columns('content')
      .where({ slug: 'page-learn' });
    const midHtml = gunzipSync(await toBuffer(midBlob.content)).toString('utf8');
    expect(midHtml).toContain('Learn Campaign Headline');

    // Run cron at tUnpub + 10s → should auto-unpublish & revert to revision #1
    const revertRun = await runHomepageLayoutSchedule(null, {
      now: Date.parse(tUnpub) + 10_000,
      skipRebuildTrigger: true,
    });
    expect(revertRun.reverted).toBe(1);

    const afterWs = await SELECT.one
      .from(HomepageLayoutWorkspaces)
      .columns('status', 'scheduledUnpublishAt', 'revertToRevisionNumber')
      .where({ pageSlug: 'verb-learn' });
    expect(afterWs.status).toBe('PUBLISHED');
    expect(afterWs.scheduledUnpublishAt).toBeNull();
    expect(afterWs.revertToRevisionNumber).toBeNull();

    const revertedBlob = await SELECT.one
      .from(ContentCurrent)
      .columns('content')
      .where({ slug: 'page-learn' });
    const revertedHtml = gunzipSync(await toBuffer(revertedBlob.content)).toString('utf8');
    expect(revertedHtml).not.toContain('Learn Campaign Headline');
  });

  // ─── 9. Shareable Preview Links & GET /preview/pages/:token ──────────────
  it('mints, serves (200 noindex/no-store), rejects invalid (404), and revokes (410) preview links', async () => {
    const createRes = await POST(
      '/admin/createHomepagePreviewLink',
      {
        pageSlug: 'verb-ai',
        revisionNumber: null,
        label: 'TechEd Stakeholder Review',
        ttlHours: 24,
      },
      ADMIN_AUTH,
    );
    expect(createRes.status).toBe(200);
    expect(createRes.data.token).toBeTruthy();
    expect(createRes.data.previewUrl).toBe(`/preview/pages/${createRes.data.token}`);

    // List links never exposes raw token
    const listRes = await GET(
      "/admin/listHomepagePreviewLinks(pageSlug='verb-ai')",
      ADMIN_AUTH,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.value.some((l) => l.ID === createRes.data.ID)).toBe(true);
    expect(listRes.data.value[0].token).toBeUndefined();

    // GET /preview/pages/:token (anonymous!) returns 200 with preview banner + headers
    const previewRes = await GET(createRes.data.previewUrl);
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers['cache-control']).toContain('no-store');
    expect(previewRes.headers['x-robots-tag']).toContain('noindex');
    expect(previewRes.data).toContain('data-testid="homepage-preview-banner"');
    expect(previewRes.data).toContain('TechEd Stakeholder Review');
    expect(previewRes.data).toContain('data-page-slug="verb-ai"');

    // Unknown token → 404
    await expect(
      GET('/preview/pages/aaaaaaaaaaaaaaaaaaaa'),
    ).rejects.toMatchObject({ response: { status: 404 } });

    // Revoke → 410 Gone
    const revokeRes = await POST(
      '/admin/revokeHomepagePreviewLink',
      { linkId: createRes.data.ID },
      ADMIN_AUTH,
    );
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.data.revokedAt).toBeTruthy();

    await expect(GET(createRes.data.previewUrl)).rejects.toMatchObject({
      response: { status: 410 },
    });
  });

  // ─── 10. searchCuratableContent & previewDynamicShelf (with fallback) ────
  it('searches multi-corpus content and evaluates dynamic KG rules with freshness fallback', async () => {
    const searchRes = await POST(
      '/admin/searchCuratableContent',
      {
        query: 'CAP',
        kinds: ['tutorial', 'concept', 'blog', 'video'],
        kgConceptSlug: '',
        verb: '',
        tags: [],
        limit: 20,
      },
      ADMIN_AUTH,
    );
    expect(searchRes.status).toBe(200);
    const kindsFound = new Set(searchRes.data.value.map((i) => i.kind));
    expect(kindsFound.has('tutorial')).toBe(true);
    expect(kindsFound.has('concept')).toBe(true);
    expect(kindsFound.has('blog')).toBe(true);
    expect(kindsFound.has('video')).toBe(true);

    // Dynamic shelf filtered by KG concept slug & freshness floor
    const freshRule = {
      contentTypes: ['tutorial'],
      kgConceptSlugs: ['sap-cap-3474'],
      tags: [],
      sortBy: 'pagerank',
      maxAgeDays: 90,
      limit: 6,
      fallbackMode: 'relax_freshness',
      fallbackItems: [],
    };
    const dynRes = await POST(
      '/admin/previewDynamicShelf',
      { ruleJson: JSON.stringify(freshRule) },
      ADMIN_AUTH,
    );
    expect(dynRes.status).toBe(200);
    const dynItems = JSON.parse(dynRes.data.itemsJson);
    expect(dynItems.map((i) => i.refSlugOrId)).toEqual(['cap-fresh-tutorial']);
    expect(dynRes.data.usedFallback).toBe(false);

    // Tight freshness on advanced-only tutorial triggers relax_freshness fallback
    const fallbackRule = {
      contentTypes: ['tutorial'],
      kgConceptSlugs: ['sap-cap-3474'],
      tags: [],
      experienceLevel: 'advanced',
      sortBy: 'pagerank',
      maxAgeDays: 30,
      limit: 6,
      fallbackMode: 'relax_freshness',
      fallbackItems: [],
    };
    const fbRes = await POST(
      '/admin/previewDynamicShelf',
      { ruleJson: JSON.stringify(fallbackRule) },
      ADMIN_AUTH,
    );
    expect(fbRes.status).toBe(200);
    const fbItems = JSON.parse(fbRes.data.itemsJson);
    expect(fbItems.map((i) => i.refSlugOrId)).toEqual(['cap-legacy-tutorial']);
    expect(fbRes.data.usedFallback).toBe(true);
  });

  // ─── 11. GET /build/homepage-layouts & _classify-rebuild-mode.js ─────────
  it('serves anonymous /build/homepage-layouts feed and classifies rebuild mode as catalog-only', async () => {
    const feedRes = await GET('/build/homepage-layouts');
    expect(feedRes.status).toBe(200);
    expect(feedRes.data.layoutEngineEnabled).toBe(true);
    expect(Object.keys(feedRes.data.pages)).toHaveLength(8);
    expect(feedRes.data.pages.home.renderedHtml).toContain('class="developer-homepage"');
    expect(feedRes.data.pages['verb-ai'].renderedHtml).toContain('class="verb-page"');

    expect(classifyRebuildMode('HomepageLayoutWorkspaces', 'crud').mode).toBe('catalog-only');
    expect(classifyRebuildMode('publishHomepageLayout', 'action').mode).toBe('catalog-only');
    expect(classifyRebuildMode('rollbackHomepageLayout', 'action').mode).toBe('catalog-only');
  });
});
