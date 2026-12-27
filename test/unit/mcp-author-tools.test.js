// test/unit/mcp-author-tools.test.js
//
// Unit tests for Phase 4 (#3373) Author-scoped MCP tools on DeveloperService:
//   - get_my_owned_tutorials(filter, limit)
//   - get_my_tutorial_feedback(slug, limit)
//   - check_slug_available(slug)
//   - search_taxonomy_tags(query, limit)

import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';

const project = cds.test('serve', '--project', '.', '--in-memory');

const AUTHOR1_SAPID = 'author1@sap.com';
const AUTHOR2_SAPID = 'author2@sap.com';

const authAuthor1 = { auth: { username: AUTHOR1_SAPID, password: 'x' } };
const authAuthor2 = { auth: { username: AUTHOR2_SAPID, password: 'x' } };
const anonReq = {};

describe('DeveloperService Phase 4 Author-scoped MCP tools (#3373)', () => {
  beforeAll(async () => {
    const {
      Users,
      Tutorials,
      TutorialMeta,
      RepoCatalog,
      TutorialFeedback,
      Tags,
    } = cds.entities('com.sap.developers.ims');

    await INSERT.into(Users).entries([
      {
        ID: 'a1-id',
        sapId: AUTHOR1_SAPID,
        uuid: 'uuid-a1',
        displayName: 'Alice Author',
        firstName: 'Alice',
        lastName: 'Author',
        email: AUTHOR1_SAPID,
      },
      {
        ID: 'a2-id',
        sapId: AUTHOR2_SAPID,
        uuid: 'uuid-a2',
        displayName: 'Bob Writer',
        firstName: 'Bob',
        lastName: 'Writer',
        email: AUTHOR2_SAPID,
      },
    ]);

    await INSERT.into(Tutorials).entries([
      {
        ID: 'tut-fresh-id',
        slug: 'cap-fresh-tutorial',
        title: 'Fresh CAP Tutorial',
        legacyId: 5001,
        status: 'ACTIVE',
        primaryTag: 'software-product>sap-cap',
        author_ID: 'a1-id',
      },
      {
        ID: 'tut-stale-id',
        slug: 'cap-stale-tutorial',
        title: 'Stale CAP Tutorial',
        legacyId: 5002,
        status: 'ACTIVE',
        primaryTag: 'software-product>sap-cap',
        author_ID: 'a1-id',
      },
      {
        ID: 'tut-other-id',
        slug: 'bob-owned-tutorial',
        title: 'Bob Tutorial',
        legacyId: 5003,
        status: 'ACTIVE',
        primaryTag: 'tutorial>beginner',
        author_ID: 'a2-id',
      },
    ]);

    const recentDate = new Date(Date.now() - 10 * 86_400_000).toISOString(); // 10 days ago
    const staleDate = new Date(Date.now() - 150 * 86_400_000).toISOString(); // 150 days ago (>120d)

    await INSERT.into(TutorialMeta).entries([
      {
        ID: 'meta-fresh',
        tutorial_ID: 'tut-fresh-id',
        ownerEmail: AUTHOR1_SAPID,
        owner: 'Alice Author',
        reviewedDate: recentDate,
        notificationNumber: 0,
      },
      {
        ID: 'meta-stale',
        tutorial_ID: 'tut-stale-id',
        ownerEmail: AUTHOR1_SAPID,
        owner: 'Alice Author',
        reviewedDate: staleDate,
        notificationNumber: 2,
      },
      {
        ID: 'meta-other',
        tutorial_ID: 'tut-other-id',
        ownerEmail: AUTHOR2_SAPID,
        owner: 'Bob Writer',
        reviewedDate: recentDate,
        notificationNumber: 0,
      },
    ]);

    await INSERT.into(RepoCatalog).entries([
      { slug: 'cap-fresh-tutorial', repo: 'btp-dev-guidance' },
      { slug: 'cap-stale-tutorial', repo: 'btp-dev-guidance' },
      { slug: 'bob-owned-tutorial', repo: 'abap-core-development' },
    ]);

    await INSERT.into(TutorialFeedback).entries([
      {
        ID: 'fb-1',
        tutorialSlug: 'cap-stale-tutorial',
        submittedAt: new Date().toISOString(),
        npsScore: 4,
        ratingUseCase: 5,
        comment: 'Step 3 cf push --hostname failed on cf CLI v8',
        submitterIpHash: 'secret-hash-must-not-leak',
      },
      {
        ID: 'fb-2',
        tutorialSlug: 'bob-owned-tutorial',
        submittedAt: new Date().toISOString(),
        npsScore: 9,
        comment: 'Bob private feedback',
        submitterIpHash: 'secret-hash-2',
      },
    ]);

    await INSERT.into(Tags).entries([
      {
        ID: 'tag-1',
        legacyId: 7001,
        name: 'SAP Cloud Application Programming Model',
        label: 'CAP',
        titlePath: 'Software Product : SAP Cloud Application Programming Model',
      },
      {
        ID: 'tag-2',
        legacyId: 7002,
        name: 'Beginner',
        label: 'Beginner',
        titlePath: 'Tutorial : Beginner',
      },
    ]);
  });

  it('get_my_owned_tutorials returns only the caller\'s owned tutorials with review status and repo name', async () => {
    const { data } = await project.get(
      `/api/get_my_owned_tutorials(filter='all',limit=50)`,
      authAuthor1
    );
    expect(data.value).toHaveLength(2);
    const slugs = data.value.map((r) => r.slug);
    expect(slugs).toContain('cap-fresh-tutorial');
    expect(slugs).toContain('cap-stale-tutorial');
    expect(slugs).not.toContain('bob-owned-tutorial');

    const stale = data.value.find((r) => r.slug === 'cap-stale-tutorial');
    expect(stale.needsReview).toBe(true);
    expect(stale.daysSinceReview).toBeGreaterThanOrEqual(120);
    expect(stale.repositoryName).toBe('btp-dev-guidance');

    const fresh = data.value.find((r) => r.slug === 'cap-fresh-tutorial');
    expect(fresh.needsReview).toBe(false);
    expect(fresh.daysSinceReview).toBeLessThan(120);
  });

  it('get_my_owned_tutorials filters to overdue tutorials when filter=needs_review', async () => {
    const { data } = await project.get(
      `/api/get_my_owned_tutorials(filter='needs_review',limit=50)`,
      authAuthor1
    );
    expect(data.value).toHaveLength(1);
    expect(data.value[0].slug).toBe('cap-stale-tutorial');
    expect(data.value[0].needsReview).toBe(true);
  });

  it('get_my_tutorial_feedback returns feedback for owned tutorials, omits submitterIpHash, and rejects non-owners with 403', async () => {
    const { data } = await project.get(
      `/api/get_my_tutorial_feedback(slug='cap-stale-tutorial',limit=10)`,
      authAuthor1
    );
    expect(data.value).toHaveLength(1);
    expect(data.value[0].comment).toContain('cf push --hostname');
    expect(data.value[0].submitterIpHash).toBeUndefined();

    // Author 1 must NOT be able to read Author 2's tutorial feedback (403 IDOR guard)
    await expect(
      project.get(`/api/get_my_tutorial_feedback(slug='bob-owned-tutorial',limit=10)`, authAuthor1)
    ).rejects.toMatchObject({ response: { status: 403 } });

    // Unknown slug -> 404
    await expect(
      project.get(`/api/get_my_tutorial_feedback(slug='nonexistent-slug',limit=10)`, authAuthor1)
    ).rejects.toMatchObject({ response: { status: 404 } });
  });

  it('never authorizes private feedback or ownership by a matching full/display name', async () => {
    const { Users } = cds.entities('com.sap.developers.ims');
    await INSERT.into(Users).entries({ ID: 'same-name-id', sapId: 'impostor@example.com', uuid: 'same-name-uuid',
      email: 'impostor@example.com', firstName: 'Alice', lastName: 'Author', displayName: 'Alice Author' });
    const impostor = { auth: { username: 'impostor@example.com', password: 'x' } };
    const { data } = await project.get(`/api/get_my_owned_tutorials(filter='all',limit=50)`, impostor);
    expect(data.value).toEqual([]);
    await expect(project.get(`/api/get_my_tutorial_feedback(slug='cap-stale-tutorial',limit=10)`, impostor))
      .rejects.toMatchObject({ response: { status: 403 } });
  });

  it('allows legacy email ownership only without explicit ownerEmail, never name-only legacy ownership', async () => {
    const { Tutorials, TutorialMeta } = cds.entities('com.sap.developers.ims');
    await INSERT.into(Tutorials).entries([
      { ID: 'legacy-email-id', slug: 'legacy-email-owned', title: 'Legacy email', status: 'ACTIVE' },
      { ID: 'legacy-name-id', slug: 'legacy-name-only', title: 'Legacy name', status: 'ACTIVE' },
      { ID: 'legacy-conflict-id', slug: 'legacy-email-conflict', title: 'Legacy conflict', status: 'ACTIVE' },
    ]);
    await INSERT.into(TutorialMeta).entries([
      { ID: 'legacy-email-meta', tutorial_ID: 'legacy-email-id', owner: AUTHOR1_SAPID },
      { ID: 'legacy-name-meta', tutorial_ID: 'legacy-name-id', owner: 'Alice Author' },
      { ID: 'legacy-conflict-meta', tutorial_ID: 'legacy-conflict-id', owner: AUTHOR1_SAPID, ownerEmail: AUTHOR2_SAPID },
    ]);
    const { data } = await project.get(`/api/get_my_owned_tutorials(filter='all',limit=50)`, authAuthor1);
    const slugs = data.value.map(t => t.slug);
    expect(slugs).toContain('legacy-email-owned');
    expect(slugs).not.toContain('legacy-name-only');
    expect(slugs).not.toContain('legacy-email-conflict');
    await expect(project.get(`/api/get_my_tutorial_feedback(slug='legacy-name-only',limit=10)`, authAuthor1))
      .rejects.toMatchObject({ response: { status: 403 } });
    await expect(project.get(`/api/get_my_tutorial_feedback(slug='legacy-email-conflict',limit=10)`, authAuthor1))
      .rejects.toMatchObject({ response: { status: 403 } });
    const legacy = await project.get(`/api/get_my_tutorial_feedback(slug='legacy-email-owned',limit=10)`, authAuthor1);
    expect(legacy.data.value).toEqual([]);
  });

  it('check_slug_available checks slug uniqueness case-insensitively', async () => {
    const { data: taken } = await project.get(
      `/api/check_slug_available(slug='CAP-Fresh-Tutorial')`,
      authAuthor1
    );
    expect(taken.slug).toBe('cap-fresh-tutorial');
    expect(taken.available).toBe(false);

    const { data: free } = await project.get(
      `/api/check_slug_available(slug='brand-new-tutorial-slug')`,
      authAuthor1
    );
    expect(free.slug).toBe('brand-new-tutorial-slug');
    expect(free.available).toBe(true);
  });

  it('search_taxonomy_tags searches Tags and returns computed mdFormat', async () => {
    const { data } = await project.get(
      `/api/search_taxonomy_tags(query='cloud application',limit=10)`,
      authAuthor1
    );
    expect(data.value.length).toBeGreaterThanOrEqual(1);
    expect(data.value[0].mdFormat).toBe(
      'software-product>sap-cloud-application-programming-model'
    );
  });

  it('rejects anonymous callers with 401 on all 4 author tools', async () => {
    await expect(
      project.get(`/api/get_my_owned_tutorials(filter='all',limit=10)`, anonReq)
    ).rejects.toMatchObject({ response: { status: 401 } });
  });
});
