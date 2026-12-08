// srv/__tests__/khoros-discussions.test.js
//
// #3149 Phase 3 — Deeper SAP Community Integration (Tutorial & Mission Level).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import cds from '@sap/cds';
import {
  _setMockKhorosDiscussionsTransport,
  _clearKhorosDiscussionsCache,
  buildDiscussionsLiql,
  isValidCommunityUrl,
  getTutorialCommunityDiscussions,
  getMissionCommunityDiscussions,
} from '../lib/khoros-discussions.js';

const test = cds.test('serve', '--project', '.', '--in-memory');
const { GET, POST } = test;

const NS = 'com.sap.developers.ims';

const MISSION_ID = 'aaaa1111-1111-1111-1111-111111111111';
const PATH_ID    = 'bbbb2222-2222-2222-2222-222222222222';
const TUT1_ID    = 'cccc3333-3333-3333-3333-333333333333';
const TUT2_ID    = 'dddd4444-4444-4444-4444-444444444444';

describe('Khoros community discussions & mission rollup (#3149 Phase 3)', () => {
  beforeEach(async () => {
    _clearKhorosDiscussionsCache();
    const {
      CommunityThreadLinks,
      CompletionPathItems,
      CompletionPaths,
      Missions,
      Tutorials,
    } = cds.entities(NS);

    await DELETE.from(CommunityThreadLinks);
    await DELETE.from(CompletionPathItems).where({ path_ID: PATH_ID });
    await DELETE.from(CompletionPaths).where({ ID: PATH_ID });
    await DELETE.from(Missions).where({ ID: MISSION_ID });
    await DELETE.from(Tutorials).where({ ID: { in: [TUT1_ID, TUT2_ID] } });

    await INSERT.into(Tutorials).entries([
      {
        ID: TUT1_ID,
        slug: 'phase3-tut-one',
        title: 'Build Your First CAP Service',
        legacyId: 88101,
        status: 'ACTIVE',
      },
      {
        ID: TUT2_ID,
        slug: 'phase3-tut-two',
        title: 'Deploy CAP to Cloud Foundry',
        legacyId: 88102,
        status: 'ACTIVE',
      },
    ]);

    await INSERT.into(Missions).entries({
      ID: MISSION_ID,
      slug: 'phase3-cap-mission',
      title: 'Get Started with CAP on BTP',
      legacyId: 88201,
      status: 'ACTIVE',
      published: true,
    });

    await INSERT.into(CompletionPaths).entries({
      ID: PATH_ID,
      mission_ID: MISSION_ID,
      name: 'Default Path',
      slug: 'default-path',
      pathOrder: 1,
    });

    await INSERT.into(CompletionPathItems).entries([
      {
        ID: cds.utils.uuid(),
        path_ID: PATH_ID,
        taskType: 'TUTORIAL',
        tutorial_ID: TUT1_ID,
        itemOrder: 1,
      },
      {
        ID: cds.utils.uuid(),
        path_ID: PATH_ID,
        taskType: 'TUTORIAL',
        tutorial_ID: TUT2_ID,
        itemOrder: 2,
      },
    ]);
  });

  afterEach(() => {
    _setMockKhorosDiscussionsTransport(null);
    _clearKhorosDiscussionsCache();
  });

  it('builds injection-safe LiQL queries and validates community.sap.com URLs', () => {
    expect(isValidCommunityUrl('https://community.sap.com/t5/technology-q-a/thread/qaq-p/1')).toBe(true);
    expect(isValidCommunityUrl('https://pages.community.sap.com/topics/abap')).toBe(true);
    expect(isValidCommunityUrl('http://community.sap.com/insecure')).toBe(false);
    expect(isValidCommunityUrl('https://evil.example.com/t5')).toBe(false);

    const liql = buildDiscussionsLiql({
      slug: 'phase3-tut-one',
      title: "Build Your First 'CAP' Service",
      limit: 5,
    });
    expect(liql).toContain("body MATCHES 'phase3-tut-one'");
    expect(liql).toContain("subject MATCHES 'Build Your First CAP Service'");
    expect(liql).toContain('WHERE depth = 0');
  });

  it('resolves tutorial discussions + canonical thread via GET /feedback/community-threads', async () => {
    const { CommunityThreadLinks } = cds.entities(NS);
    await INSERT.into(CommunityThreadLinks).entries({
      targetKind: 'tutorial',
      targetSlug: 'phase3-tut-one',
      communityThreadUrl: 'https://community.sap.com/t5/technology-q-a/official-cap-thread/qaq-p/777',
      title: 'Official CAP Thread',
    });

    _setMockKhorosDiscussionsTransport(async () => [
      {
        id: '9001',
        subject: 'Error running cds watch in Build Your First CAP Service',
        view_href: 'https://community.sap.com/t5/technology-q-a/error-cds-watch/qaq-p/9001',
        post_time: '2026-11-10T08:30:00.000Z',
        conversation: { messages_count: 3 },
        author: { login: 'dev_jane' },
      },
      {
        id: '9002',
        subject: 'Off-domain link should be filtered out',
        view_href: 'https://evil.example.com/bad',
        post_time: '2026-11-11T08:30:00.000Z',
      },
    ]);

    const res = await GET('/feedback/community-threads?kind=tutorial&slug=phase3-tut-one');
    expect(res.status).toBe(200);
    expect(res.data.kind).toBe('tutorial');
    expect(res.data.title).toBe('Build Your First CAP Service');
    expect(res.data.canonicalThreadUrl).toBe(
      'https://community.sap.com/t5/technology-q-a/official-cap-thread/qaq-p/777'
    );
    expect(res.data.threads).toHaveLength(1);
    expect(res.data.threads[0]).toMatchObject({
      id: '9001',
      subject: 'Error running cds watch in Build Your First CAP Service',
      authorLogin: 'dev_jane',
      replyCount: 2,
      tutorialSlug: 'phase3-tut-one',
    });
  });

  it('rolls up mission-level discussions across all member tutorials and deduplicates threads', async () => {
    const { CommunityThreadLinks } = cds.entities(NS);
    await INSERT.into(CommunityThreadLinks).entries([
      {
        targetKind: 'mission',
        targetSlug: 'phase3-cap-mission',
        communityThreadUrl: 'https://community.sap.com/t5/technology-q-a/cap-mission-hub/qaq-p/1000',
        title: 'CAP Mission Hub',
      },
      {
        targetKind: 'tutorial',
        targetSlug: 'phase3-tut-two',
        communityThreadUrl: 'https://community.sap.com/t5/technology-q-a/deploy-cap-thread/qaq-p/2000',
        title: 'Deploy CAP Thread',
      },
    ]);

    _setMockKhorosDiscussionsTransport(async (_liql, { slug }) => {
      if (slug === 'phase3-cap-mission') {
        return [
          {
            id: 'm-1',
            subject: 'Best order to complete Get Started with CAP on BTP?',
            view_href: 'https://community.sap.com/t5/technology-q-a/cap-mission-order/qaq-p/3001',
            post_time: '2026-11-18T10:00:00.000Z',
            conversation: { messages_count: 2 },
            author: { login: 'mission_learner' },
          },
        ];
      }
      if (slug === 'phase3-tut-one') {
        return [
          {
            id: 't-1',
            subject: 'Question on Step 2 of Build Your First CAP Service',
            view_href: 'https://community.sap.com/t5/technology-q-a/step-2-cap/qaq-p/3002',
            post_time: '2026-11-19T12:00:00.000Z',
            conversation: { messages_count: 5 },
            author: { login: 'tut1_learner' },
          },
        ];
      }
      if (slug === 'phase3-tut-two') {
        // Return a duplicate of t-1 plus a unique thread t-2
        return [
          {
            id: 't-1',
            subject: 'Question on Step 2 of Build Your First CAP Service',
            view_href: 'https://community.sap.com/t5/technology-q-a/step-2-cap/qaq-p/3002',
            post_time: '2026-11-19T12:00:00.000Z',
            conversation: { messages_count: 5 },
            author: { login: 'tut1_learner' },
          },
          {
            id: 't-2',
            subject: 'CF push memory quota in Deploy CAP to Cloud Foundry',
            view_href: 'https://community.sap.com/t5/technology-q-a/cf-push-quota/qaq-p/3003',
            post_time: '2026-11-20T15:00:00.000Z',
            conversation: { messages_count: 1 },
            author: { login: 'tut2_learner' },
          },
        ];
      }
      return [];
    });

    const res = await GET('/feedback/community-threads?kind=mission&slug=phase3-cap-mission');
    expect(res.status).toBe(200);
    expect(res.data.kind).toBe('mission');
    expect(res.data.title).toBe('Get Started with CAP on BTP');
    expect(res.data.canonicalThreadUrl).toBe(
      'https://community.sap.com/t5/technology-q-a/cap-mission-hub/qaq-p/1000'
    );
    expect(res.data.tutorialCanonicalThreads).toEqual([
      {
        tutorialSlug: 'phase3-tut-two',
        tutorialTitle: 'Deploy CAP Thread',
        url: 'https://community.sap.com/t5/technology-q-a/deploy-cap-thread/qaq-p/2000',
      },
    ]);

    // 3 unique threads sorted newest first (t-2, t-1, m-1)
    expect(res.data.threads.map(t => t.id)).toEqual(['t-2', 't-1', 'm-1']);
    expect(res.data.threads[0].tutorialSlug).toBe('phase3-tut-two');
    expect(res.data.threads[1].tutorialSlug).toBe('phase3-tut-one');
  });

  it('validates CommunityThreadLinks writes in AdminService against non-community hosts', async () => {
    await expect(
      POST(
        '/admin/CommunityThreadLinks',
        {
          targetKind: 'tutorial',
          targetSlug: 'phase3-tut-one',
          communityThreadUrl: 'https://evil.example.com/thread',
        },
        { auth: { username: 'admin', password: 'admin' } }
      )
    ).rejects.toMatchObject({ response: { status: 400 } });

    const validRes = await POST(
      '/admin/CommunityThreadLinks',
      {
        targetKind: 'TUTORIAL',
        targetSlug: 'Phase3-Tut-One',
        communityThreadUrl: 'https://community.sap.com/t5/technology-q-a/valid/qaq-p/123',
      },
      { auth: { username: 'admin', password: 'admin' } }
    );
    expect(validRes.status).toBe(201);
    expect(validRes.data.targetKind).toBe('tutorial');
    expect(validRes.data.targetSlug).toBe('phase3-tut-one');
  });
});
