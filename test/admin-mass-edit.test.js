// test/admin-mass-edit.test.js
//
// #3297 — Fiori Elements "Mass Edit" on the admin Missions/Groups list
// reports. Mass edit bypasses drafts (cds.fiori.bypass_draft, default true in
// CAP 10) and sends a flat PATCH against the ACTIVE row carrying ONLY the
// changed fields. CAP maps `before('SAVE', X)` onto UPDATE of the active
// entity, so SAVE-time validators see that partial payload too.
//
// Regression target: the "At least one Tag is required" check read
// `req.data.tags` and rejected every mass-edit PATCH (tags never present).
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import cds from '@sap/cds';

const project = cds.test('serve', '--project', '.', '--in-memory');

const superAuth = { auth: { username: 'superadmin', password: 'superadmin' } };

const TAG_ID = 'aaaaaaaa-3333-0000-0000-000000003297';

describe('AdminService: mass edit on active Missions/Groups (#3297)', () => {
  const cleanup = [];

  beforeAll(async () => {
    const { Tags } = cds.entities('com.sap.developers.ims');
    await INSERT.into(Tags).entries({ ID: TAG_ID, legacyId: 93297, name: '__TEST__ Mass Edit Tag' });
  });

  afterAll(async () => {
    for (const url of cleanup) await project.delete(url, superAuth).catch(() => {});
  });

  // Create + activate via the draft flow, optionally with a tag.
  const createActive = async (set, title, { withTag = true, published = true } = {}) => {
    const created = await project.post(`/admin/${set}`, {
      title, description: 'initial', experienceTag: 'beginner', primaryTagRef_ID: TAG_ID,
      published, status: 'ACTIVE',
    }, { ...superAuth, headers: { Prefer: 'handling=lenient' } });
    expect(created.status).toBe(201);
    const ID = created.data.ID;
    if (withTag) {
      await project.post(`/admin/${set}(ID=${ID},IsActiveEntity=false)/tags`, { tag_ID: TAG_ID }, superAuth);
    }
    const activated = await project.post(
      `/admin/${set}(ID=${ID},IsActiveEntity=false)/AdminService.draftActivate`, {}, superAuth);
    expect([200, 201]).toContain(activated.status);
    cleanup.push(`/admin/${set}(ID=${ID},IsActiveEntity=true)`);
    return ID;
  };

  const massPatch = (set, ID, data) =>
    project.patch(`/admin/${set}(ID=${ID},IsActiveEntity=true)`, data, superAuth);

  for (const set of ['Missions', 'Groups']) {
    describe(set, () => {
      it('accepts a partial PATCH of status on an active, tagged row', async () => {
        const ID = await createActive(set, `__TEST__ Mass Edit ${set} status`);
        const res = await massPatch(set, ID, { status: 'INACTIVE' });
        expect(res.status).toBe(200);
        const { data } = await project.get(`/admin/${set}(ID=${ID},IsActiveEntity=true)`, superAuth);
        expect(data.status).toBe('INACTIVE');
        expect(data.title).toBe(`__TEST__ Mass Edit ${set} status`); // untouched
      });

      it('accepts a partial PATCH unpublishing an active row', async () => {
        const ID = await createActive(set, `__TEST__ Mass Edit ${set} unpublish`);
        const res = await massPatch(set, ID, { published: false });
        expect(res.status).toBe(200);
        const { data } = await project.get(`/admin/${set}(ID=${ID},IsActiveEntity=true)`, superAuth);
        expect(data.published).toBe(false);
      });

      it('still rejects a partial PATCH when the stored row has no tags', async () => {
        // Seed an untagged active row directly (draft activation would refuse it).
        const ID = cds.utils.uuid();
        const entity = cds.entities('com.sap.developers.ims')[set];
        await INSERT.into(entity).entries({
          ID, title: `__TEST__ Mass Edit ${set} untagged`, description: 'x',
          experienceTag: 'beginner', primaryTagRef_ID: TAG_ID, status: 'ACTIVE',
        });
        cleanup.push(`/admin/${set}(ID=${ID},IsActiveEntity=true)`);
        const res = await massPatch(set, ID, { status: 'INACTIVE' }).catch((e) => e.response);
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.data)).toMatch(/At least one Tag is required/);
      });

      it('still rejects draft activation with the tags removed', async () => {
        const ID = await createActive(set, `__TEST__ Mass Edit ${set} activation`, { withTag: false })
          .catch((e) => e);
        // createActive asserts activation succeeded; untagged activation must fail.
        expect(ID).toBeInstanceOf(Error);
      });
    });
  }
});
