// test/admin-channels.test.js
import cds from '@sap/cds';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const project = cds.test('serve', '--project', '.', '--in-memory');
const adminAuth = { auth: { username: 'admin', password: 'admin' } };
const NS = 'com.sap.developers.ims';
const linked = () => cds.linked(cds.model).entities(NS);

describe('AdminService.Channels', () => {
  beforeAll(async () => {
    await INSERT.into(linked().Channels).entries({
      ID: cds.utils.uuid(), sourceId: 'admin-001', name: 'Admin Test', url: 'https://admin-test', isPublished: true,
    });
  });
  afterAll(async () => { await DELETE.from(linked().Channels).where({ sourceId: 'admin-001' }); });

  it('is exposed at /admin/Channels and requires admin auth', async () => {
    await expect(project.get('/admin/Channels')).rejects.toMatchObject({ response: { status: 401 } });
    const { status, data } = await project.get('/admin/Channels', adminAuth);
    expect(status).toBe(200);
    expect(data.value.some((c) => c.sourceId === 'admin-001')).toBe(true);
  });

  describe('#3613 URL validation on direct Channels CREATE and UPDATE', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.com/path',
      'https://user:pass@evil.com/path',
    ];

    it.each(unsafeUrls)('rejects active CREATE with unsafe url (%s)', async (badUrl) => {
      await expect(
        project.post(
          '/admin/Channels',
          { sourceId: `bad-${Date.now()}`, name: 'Bad', url: badUrl, IsActiveEntity: true },
          adminAuth,
        ),
      ).rejects.toMatchObject({ response: { status: 400 } });
    });

    it('rejects active CREATE with unsafe feedUrl or relatedUrls', async () => {
      await expect(
        project.post(
          '/admin/Channels',
          {
            sourceId: `bad-feed-${Date.now()}`,
            name: 'Bad Feed',
            url: 'https://valid.example',
            feedUrl: 'javascript:alert(1)',
            IsActiveEntity: true,
          },
          adminAuth,
        ),
      ).rejects.toMatchObject({ response: { status: 400 } });

      await expect(
        project.post(
          '/admin/Channels',
          {
            sourceId: `bad-rel-${Date.now()}`,
            name: 'Bad Rel',
            url: 'https://valid.example',
            relatedUrls: ['https://valid.example/a', '//evil.com'],
            IsActiveEntity: true,
          },
          adminAuth,
        ),
      ).rejects.toMatchObject({ response: { status: 400 } });
    });

    it('accepts valid https CREATE and rejects unsafe UPDATE on url, feedUrl, and relatedUrls', async () => {
      const sourceId = `valid-${Date.now()}`;
      const { status, data } = await project.post(
        '/admin/Channels',
        {
          sourceId,
          name: 'Valid Admin Channel',
          url: 'https://developers.sap.com',
          feedUrl: 'https://developers.sap.com/rss.xml',
          relatedUrls: ['https://community.sap.com'],
          IsActiveEntity: true,
        },
        adminAuth,
      );
      expect(status).toBe(201);
      const id = data.ID;

      try {
        await expect(
          project.patch(
            `/admin/Channels(ID=${id},IsActiveEntity=true)`,
            { url: 'javascript:alert(1)' },
            adminAuth,
          ),
        ).rejects.toMatchObject({ response: { status: 400 } });

        await expect(
          project.patch(
            `/admin/Channels(ID=${id},IsActiveEntity=true)`,
            { feedUrl: 'data:text/html,<h1>x</h1>' },
            adminAuth,
          ),
        ).rejects.toMatchObject({ response: { status: 400 } });

        await expect(
          project.patch(
            `/admin/Channels(ID=${id},IsActiveEntity=true)`,
            { relatedUrls: ['https://user:pw@evil.com'] },
            adminAuth,
          ),
        ).rejects.toMatchObject({ response: { status: 400 } });

        // Non-URL metadata patch continues to succeed
        const patchRes = await project.patch(
          `/admin/Channels(ID=${id},IsActiveEntity=true)`,
          { isPublished: false },
          adminAuth,
        );
        expect(patchRes.status).toBe(200);
      } finally {
        await DELETE.from(linked().Channels).where({ ID: id });
      }
    });
  });
});
