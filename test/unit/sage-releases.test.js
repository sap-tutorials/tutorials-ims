// test/unit/sage-releases.test.js
//
// Issue #3344: Unit + integration test for SageReleases model, AdminService CRUD,
// .vsix upload to attachment-store, and Tutorial.Author-gated release listing +
// binary download.

import { describe, it, expect, beforeEach } from 'vitest';
import cds from '@sap/cds';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const attachmentStore = require('../../srv/lib/attachment-store.cjs');

const project = cds.test('serve', '--project', '.', '--in-memory');

const adminAuth = { Authorization: 'Basic ' + Buffer.from('admin:admin').toString('base64') };
const authorAuth = { Authorization: 'Basic ' + Buffer.from('developer:developer').toString('base64') };
const nonAuthorAuth = { Authorization: 'Basic ' + Buffer.from('apiuser:apikey').toString('base64') };

describe('SAGE Releases (#3344)', () => {
  beforeEach(async () => {
    const { SageReleases, TutorialAssets } = cds.entities('com.sap.developers.ims');
    await DELETE.from(SageReleases);
    await DELETE.from(TutorialAssets).where({ slug: 'sage-getting-started' });
  });

  it('normalizes version on CREATE, defaults first release to isLatest=true, and flips previous isLatest when a new latest is created', async () => {
    const r1 = await fetch(`${project.url}/admin/SageReleases`, {
      method: 'POST',
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 'v2.0.6',
        title: 'Version 2.0.6',
        releaseNotes: 'Initial release notes',
      }),
    });
    expect(r1.status).toBe(201);
    const body1 = await r1.json();
    expect(body1.version).toBe('2.0.6');
    expect(body1.isLatest).toBe(true);

    const r2 = await fetch(`${project.url}/admin/SageReleases`, {
      method: 'POST',
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: '2.0.8',
        title: 'SAGE 2.0.8: SAP-default author sign-in',
        releaseNotes: 'Security updates',
        isLatest: true,
      }),
    });
    expect(r2.status).toBe(201);
    const body2 = await r2.json();
    expect(body2.version).toBe('2.0.8');
    expect(body2.isLatest).toBe(true);

    // Verify 2.0.6 was flipped to isLatest=false
    const check1 = await fetch(`${project.url}/admin/SageReleases(${body1.ID})`, {
      headers: adminAuth,
    });
    expect((await check1.json()).isLatest).toBe(false);

    // Bound action setAsLatest flips 2.0.6 back to latest
    const setRes = await fetch(`${project.url}/admin/SageReleases(${body1.ID})/AdminService.setAsLatest`, {
      method: 'POST',
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(setRes.status).toBe(200);
    expect((await setRes.json()).isLatest).toBe(true);

    const check2 = await fetch(`${project.url}/admin/SageReleases(${body2.ID})`, {
      headers: adminAuth,
    });
    expect((await check2.json()).isLatest).toBe(false);
  });

  it('uploads .vsix into attachment-store, gates /api/sage/releases and download to Tutorial.Author or Admin, and cleans up asset on DELETE', async () => {
    // 1. Create release metadata
    const createRes = await fetch(`${project.url}/admin/SageReleases`, {
      method: 'POST',
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: '2.0.8',
        title: 'SAGE 2.0.8',
        releaseNotes: '**Highlights**\n- Added `OAuth` sign-in\n- See [docs](https://developers.sap.com/api-docs/sage/)',
        isLatest: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();

    // 2. Upload .vsix bytes via POST /admin/sage-releases/:id/upload
    const fakeVsixBytes = Buffer.from('PK\x03\x04FAKE-VSIX-ARCHIVE-2.0.8', 'utf8');
    const uploadRes = await fetch(`${project.url}/admin/sage-releases/${created.ID}/upload`, {
      method: 'POST',
      headers: { ...adminAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'sage-tutorial-extension-2.0.8.vsix',
        fileBase64: fakeVsixBytes.toString('base64'),
      }),
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = await uploadRes.json();
    expect(uploaded.hasAsset).toBe(true);
    expect(uploaded.byteSize).toBe(fakeVsixBytes.length);
    expect(uploaded.filename).toBe('sage-tutorial-extension-2.0.8.vsix');

    // Verify attachmentStore has the asset
    const head = await attachmentStore.head(uploaded.sourceUrl);
    expect(head.exists).toBe(true);

    // 3. Anonymous and non-author requests are rejected on /api/sage/releases and download
    const anonList = await fetch(`${project.url}/api/sage/releases`);
    expect(anonList.status).toBe(401);

    const nonAuthorList = await fetch(`${project.url}/api/sage/releases`, { headers: nonAuthorAuth });
    expect(nonAuthorList.status).toBe(403);

    const nonAuthorDl = await fetch(`${project.url}/api/sage/releases/2.0.8/download`, { headers: nonAuthorAuth });
    expect(nonAuthorDl.status).toBe(403);

    // 4. Author can list releases and download both by version and via /latest/download
    const authorList = await fetch(`${project.url}/api/sage/releases`, { headers: authorAuth });
    expect(authorList.status).toBe(200);
    const listBody = await authorList.json();
    expect(listBody.releases).toHaveLength(1);
    expect(listBody.releases[0].version).toBe('2.0.8');
    expect(listBody.releases[0].downloadUrl).toBe('/api/sage/releases/2.0.8/download');
    expect(listBody.releases[0].releaseNotesHtml).toContain('<strong>Highlights</strong>');
    expect(listBody.releases[0].releaseNotesHtml).toContain('<code>OAuth</code>');
    expect(listBody.releases[0].releaseNotesHtml).toContain('<a href="https://developers.sap.com/api-docs/sage/">docs</a>');

    const dlRes = await fetch(`${project.url}/api/sage/releases/latest/download`, { headers: authorAuth });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('sage-tutorial-extension-2.0.8.vsix');
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(dlBuf.equals(fakeVsixBytes)).toBe(true);

    // 5. Deleting the release removes the binary from attachmentStore
    const delRes = await fetch(`${project.url}/admin/SageReleases(${created.ID})`, {
      method: 'DELETE',
      headers: adminAuth,
    });
    expect(delRes.status).toBe(204);
    const headAfter = await attachmentStore.head(uploaded.sourceUrl);
    expect(headAfter.exists).toBe(false);
  });

  it('renders releaseNotes as formatted Markdown in /api-docs/sage/ template (#3402)', () => {
    const layoutPath = resolve(process.cwd(), 'hugo/layouts/api-docs/list.html');
    const layoutHtml = readFileSync(layoutPath, 'utf8');
    expect(layoutHtml).toContain('renderReleaseNotes(notes, latest.releaseNotes, latest.releaseNotesHtml)');
    expect(layoutHtml).not.toContain('notes.textContent = latest.releaseNotes');
  });

  it('serves anonymous GET /api/sage/version with required/recommended policy, transitive minRequiredVersion, and changesSince (#3448)', async () => {
    // Empty DB returns hasRelease=false without requiring auth
    const emptyRes = await fetch(`${project.url}/api/sage/version?current=2.1.0`);
    expect(emptyRes.status).toBe(200);
    const emptyBody = await emptyRes.json();
    expect(emptyBody.hasRelease).toBe(false);
    expect(emptyBody.updateAvailable).toBe(false);
    expect(emptyBody.updateRequired).toBe(false);
    expect(emptyBody.updateLevel).toBe('none');

    // Helper to create + upload a release
    const publishRelease = async ({ version, title, releaseNotes, isLatest = false, isRequired = false, withAsset = true }) => {
      const r = await fetch(`${project.url}/admin/SageReleases`, {
        method: 'POST',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, title, releaseNotes, isLatest, isRequired }),
      });
      expect(r.status).toBe(201);
      const created = await r.json();
      if (withAsset) {
        const bytes = Buffer.from(`PK\x03\x04FAKE-VSIX-${version}`, 'utf8');
        const up = await fetch(`${project.url}/admin/sage-releases/${created.ID}/upload`, {
          method: 'POST',
          headers: { ...adminAuth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: `sage-tutorial-extension-${version}.vsix`,
            fileBase64: bytes.toString('base64'),
          }),
        });
        expect(up.status).toBe(200);
      }
      return created;
    };

    await publishRelease({ version: '2.1.1', title: 'SAGE 2.1.1', releaseNotes: 'AI grading uploads', isRequired: false });
    await publishRelease({ version: '2.2.0', title: 'SAGE 2.2.0: Single-Repo Migration', releaseNotes: '**Mandatory** single-repo workflow', isRequired: true });
    await publishRelease({ version: '2.2.1', title: 'SAGE 2.2.1: Polish', releaseNotes: '- Minor UI fix', isLatest: true, isRequired: false });
    // Draft required release without .vsix asset must NOT lock out users
    await publishRelease({ version: '3.0.0', title: 'SAGE 3.0.0 Draft', releaseNotes: 'Draft', isRequired: true, withAsset: false });

    // 1. Client on 2.1.1 skipped required 2.2.0 -> MUST see updateRequired=true even though latest (2.2.1) is recommended
    const behindReq = await (await fetch(`${project.url}/api/sage/version?current=2.1.1`)).json();
    expect(behindReq.hasRelease).toBe(true);
    expect(behindReq.latestVersion).toBe('2.2.1');
    expect(behindReq.minRequiredVersion).toBe('2.2.0');
    expect(behindReq.isRequired).toBe(false);
    expect(behindReq.updateAvailable).toBe(true);
    expect(behindReq.updateRequired).toBe(true);
    expect(behindReq.updateLevel).toBe('required');
    expect(behindReq.downloadUrl).toBe('/api/sage/releases/2.2.1/download');
    expect(behindReq.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(behindReq.changesSince.map((c) => c.version)).toEqual(['2.2.1', '2.2.0']);
    expect(behindReq.changesSince[1].isRequired).toBe(true);
    expect(behindReq.changesSince[1].releaseNotesHtml).toContain('<strong>Mandatory</strong>');

    // 2. Client on 2.2.0 already satisfied minRequiredVersion -> 2.2.1 is recommended only
    const recOnly = await (await fetch(`${project.url}/api/sage/version?current=2.2.0`)).json();
    expect(recOnly.updateAvailable).toBe(true);
    expect(recOnly.updateRequired).toBe(false);
    expect(recOnly.updateLevel).toBe('recommended');
    expect(recOnly.changesSince.map((c) => c.version)).toEqual(['2.2.1']);

    // 3. Client on 2.2.1 is up to date
    const upToDate = await (await fetch(`${project.url}/api/sage/version?current=2.2.1`)).json();
    expect(upToDate.updateAvailable).toBe(false);
    expect(upToDate.updateRequired).toBe(false);
    expect(upToDate.updateLevel).toBe('none');
    expect(upToDate.changesSince).toEqual([]);

    // 4. Download header carries X-Sage-Content-Hash for client SHA-256 verification
    const dlRes = await fetch(`${project.url}/api/sage/releases/2.2.1/download`, { headers: authorAuth });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('x-sage-content-hash')).toBe(behindReq.contentHash);

    // 5. /api/sage/releases includes isRequired on each row
    const relList = await (await fetch(`${project.url}/api/sage/releases`, { headers: authorAuth })).json();
    const byVer = Object.fromEntries(relList.releases.map((r) => [r.version, r]));
    expect(byVer['2.2.0'].isRequired).toBe(true);
    expect(byVer['2.2.1'].isRequired).toBe(false);
  });
});
