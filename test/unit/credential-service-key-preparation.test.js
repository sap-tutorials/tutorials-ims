import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createServiceKeyPreparationClient } from '../../scripts/lib/service-key-preparation.mjs';
import { serviceKeyCfFixture as harness } from '../fixtures/service-key-cf.mjs';

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External HTTP disabled')); vi.stubEnv('DEBUG', ''); vi.stubEnv('NODE_DEBUG', ''); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('native managed-key preparation', () => {
  it('reserves before POST, persists accepted job before reads and verifies independent original/replacement identities', async () => {
    const h = harness(); const result = await h.client.prepare(h.ID, h.journal);
    expect(result).toMatchObject({ creationJobGuid: h.jobGuid, replacementKeyGuid: h.newGuid });
    expect(h.posts).toBe(1); expect(h.keys.has(h.target.oldKeyGuid)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private'); expect(h.fetcher.mock.calls.some(([, options]) => options.method === 'DELETE')).toBe(false);
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'CREATION_UNCERTAIN' }); expect(h.posts).toBe(1);
  });
  it('blocks missing quota capacity and failed original authentication before any reservation', async () => {
    const h = harness(); h.limit = 1; await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'QUOTA_UNVERIFIED' });
    expect(h.reserved).toBe(false); expect(h.posts).toBe(0);
    const bad = harness(); bad.oldAuth = false; await expect(bad.client.prepare(bad.ID, bad.journal)).rejects.toMatchObject({ code: 'ORIGINAL_UNVERIFIED' });
    expect(bad.posts).toBe(0);
  });
  it('preserves unknown creation after a lost reply and forbids retry/adoption from a new client', async () => {
    const h = harness(); h.losePost = true;
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'CREATION_UNCERTAIN' }); expect(h.reserved).toBe(true); expect(h.accepted).toEqual([]);
    const restarted = createServiceKeyPreparationClient(h.options);
    await expect(restarted.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'CREATION_UNCERTAIN' }); expect(h.posts).toBe(1);
  });
  it('does not dispatch after an ambiguously acknowledged reservation', async () => {
    const h = harness(); h.journal.reserveCreation = async () => { h.reserved = true; throw new Error('fixture-private-reservation-reply-lost'); };
    const error = await h.client.prepare(h.ID, h.journal).catch(error => error);
    expect(error.code).toBe('CREATION_UNCERTAIN'); expect(error.message).not.toContain('private'); expect(h.posts).toBe(0);
  });
  it('does not call shared provider credentials independent rotation or remove either key', async () => {
    const h = harness(); h.shared = true;
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'REPLACEMENT_UNVERIFIED' });
    expect(h.keys.size).toBe(2); expect(h.posts).toBe(1);
  });
  it('rejects scope drift before accessing material or creating a key', async () => {
    const h = harness(); h.options.assertAccess.mockResolvedValue(false);
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'SCOPE_NOT_ADMITTED' }); expect(h.posts).toBe(0);
  });
  it('rejects a DEV-labelled target whose native space is actually PROD', async () => {
    const h = harness(); h.space.name = 'prod';
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(h.reserved).toBe(false); expect(h.posts).toBe(0);
    expect(h.fetcher.mock.calls.some(([url]) => String(url).endsWith('/details'))).toBe(false);
  });
  it('counts other assigned spaces against a shared space quota', async () => {
    const h = harness(); h.sharedQuota = true;
    await expect(h.client.prepare(h.ID, h.journal)).rejects.toMatchObject({ code: 'QUOTA_UNVERIFIED' });
    expect(h.reserved).toBe(false); expect(h.posts).toBe(0);
  });
});
