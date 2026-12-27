import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from 'vitest';
import cds from '@sap/cds';
import { mediaAccess } from '../../packages/content/media-access.js';

describe('Media access against the catalog and tutorial lifecycle', () => {
  let db, Tutorials;
  const url = 'https://raw.githubusercontent.com/sap-tutorials/r/main/tutorials/sample/asset.png';
  const store = metadata => ({ head: vi.fn().mockResolvedValue(metadata) });
  const user = role => { cds.context = { user: new cds.User({ id: 'fixture', roles: [role] }) }; };

  beforeAll(async () => {
    const model = await cds.load('db/schema.cds');
    db = await cds.deploy(model).to('sqlite::memory:');
    cds.model = db.model;
    ({ Tutorials } = cds.entities('com.sap.developers.ims'));
    await INSERT.into(Tutorials).entries({ ID: cds.utils.uuid(), slug: 'sample', title: 'Fixture',
      status: 'ACTIVE', visibility: 'LISTED', mdFileUrl: null });
    await INSERT.into('com.sap.developers.ims.RepoCatalog').entries({ slug: 'sample', repo: 'r', branch: 'main', visibility: 'PRIVATE' });
  });
  beforeEach(async () => {
    cds.context = undefined;
    await UPDATE(Tutorials).set({ status: 'ACTIVE', visibility: 'LISTED' }).where({ slug: 'sample' });
  });
  afterAll(async () => { cds.context = undefined; await db?.disconnect(); });

  it('uses catalog source and tutorial visibility with no mdFileUrl or catalog owner', async () => {
    expect(await mediaAccess(url, 'image', store({ exists: true, channel: 'prod', slug: 'sample' })))
      .toMatchObject({ status: 200, stored: true, allowPrivate: false, cacheable: true });
  });
  it.each([url.replace('/main/', '/other-ref/'), url.replace('/sap-tutorials/', '/attacker/')])
    ('never opens stored bytes for a source outside the published catalog: %s', async source => {
      expect(await mediaAccess(source, 'image', store({ exists: true, channel: 'prod', slug: 'sample' })))
        .toMatchObject({ status: 404 });
    });
  it('does not overwrite historical stored metadata on a public cold fetch', async () => {
    expect(await mediaAccess(url, 'image', store({ exists: true, channel: 'qa', slug: '' })))
      .toMatchObject({ stored: false, mayPersist: false, allowPrivate: false });
  });
  it('allows a new published public asset to be persisted without private credentials', async () => {
    expect(await mediaAccess(url, 'image', store({ exists: false })))
      .toMatchObject({ stored: false, mayPersist: true, allowPrivate: false });
  });
  it('does not serve a stored asset from an inactive tutorial', async () => {
    await UPDATE(Tutorials).set({ status: 'INACTIVE' }).where({ slug: 'sample' });
    expect(await mediaAccess(url, 'image', store({ exists: true, channel: 'prod', slug: 'sample' })))
      .toMatchObject({ status: 404 });
  });
  it('does not proxy arbitrary public GitHub repositories or uncatalogued paths', async () => {
    for (const source of [
      'https://raw.githubusercontent.com/any-attacker/any-repo/main/x/big.zip',
      'https://raw.githubusercontent.com/sap-tutorials/r/main/x/big.zip',
    ]) {
      expect(await mediaAccess(source, 'attachment', store({ exists: false }))).toMatchObject({ status: 404 });
    }
  });
  it('recognizes GitHub owner/repo casing without weakening ref or lifecycle checks', async () => {
    expect(await mediaAccess(url.replace('/sap-tutorials/r/', '/SAP-TUTORIALS/R/'), 'image', store({ exists: false })))
      .toMatchObject({ status: 200, mayPersist: true, allowPrivate: false });
  });
  it('rejects oversized stored media before opening its BLOB', async () => {
    expect(await mediaAccess(url, 'image', store({ exists: true, channel: 'prod', slug: 'sample', byteSize: 26 * 1024 * 1024 })))
      .toMatchObject({ status: 413 });
  });
  it('requires the author role and an approved QA branch before allowing a token fetch', async () => {
    const qa = url.replace('/r/', '/r-Contribution/');
    expect(await mediaAccess(qa, 'image', store({ exists: false }), { privateChannel: 'qa' })).toMatchObject({ status: 403 });
    user('Tutorial.Author');
    expect(await mediaAccess(qa, 'image', store({ exists: false }), { privateChannel: 'qa' }))
      .toMatchObject({ status: 200, allowPrivate: true });
    expect(await mediaAccess(qa.replace('/main/', '/arbitrary/'), 'image', store({ exists: false }), { privateChannel: 'qa' }))
      .toMatchObject({ status: 403 });
  });
  it('allows a declared stored QA commit without granting a token for other refs', async () => {
    user('Tutorial.Author');
    const qa = url.replace('/r/main/', '/r-Contribution/abcdef/');
    expect(await mediaAccess(qa, 'image', store({ exists: true, channel: 'qa', slug: 'sample' }), { privateChannel: 'qa' }))
      .toMatchObject({ status: 200, stored: true, allowPrivate: false });
    expect(await mediaAccess(qa, 'image', store({ exists: true, channel: 'qa', slug: '' }), { privateChannel: 'qa' }))
      .toMatchObject({ status: 403 });
  });
  it('permits prerelease readers only declared active gated assets, without token fetches', async () => {
    await UPDATE(Tutorials).set({ visibility: 'ROLE_GATED' }).where({ slug: 'sample' });
    const declared = store({ exists: true, channel: 'prod', slug: 'sample' });
    expect(await mediaAccess(url, 'image', declared)).toMatchObject({ status: 403, privateChannel: 'prerelease' });
    user('Tutorial.PreRelease');
    expect(await mediaAccess(url, 'image', declared, { privateChannel: 'prerelease' }))
      .toMatchObject({ status: 200, stored: true, allowPrivate: false, mayPersist: false });
    expect(await mediaAccess(url, 'image', store({ exists: false }), { privateChannel: 'prerelease' })).toMatchObject({ status: 403 });
  });
});
