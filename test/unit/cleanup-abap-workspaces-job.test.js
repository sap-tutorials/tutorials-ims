// test/unit/cleanup-abap-workspaces-job.test.js
//
// Unit tests for the nightly two-phase ABAP Cloud Playground workspace
// cleanup job (#3664):
//   - Phase 1: pre-deletion warning emails (with idempotency, uncustomized
//              exclusion, feature-flag gating, invalid-email safety)
//   - Phase 2: purge expired workspaces + grace-period safeguard
//   - Dry-run mode (no emails, no DB mutations)
//   - Email template resolution sanity check

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import cds from '@sap/cds';
import { runCleanupAbapWorkspacesJob } from '../../srv/jobs/cleanup-abap-workspaces-job.js';
import { invalidateAbapWorkspaceConfigCache } from '../../srv/lib/abap-workspace-config.js';
import { loadTemplate, resolveTemplate } from '../../srv/lib/mail-client.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2027-01-10T03:34:00.000Z');
const NS = 'com.sap.developers.ims';

function isoOffsetDays(days) {
  return new Date(NOW.getTime() + days * DAY_MS).toISOString();
}

describe('cleanup-abap-workspaces-job (#3664)', () => {
  let prevVcap;

  beforeAll(async () => {
    prevVcap = process.env.VCAP_APPLICATION;
    delete process.env.VCAP_APPLICATION;
    await cds.deploy([
      path.join(process.cwd(), 'db', 'schema.cds'),
      path.join(process.cwd(), 'db', 'audit-logging.cds'),
    ]).to('sqlite::memory:');
  });

  afterAll(async () => {
    if (prevVcap === undefined) delete process.env.VCAP_APPLICATION;
    else process.env.VCAP_APPLICATION = prevVcap;
    await cds.emit('shutdown');
    await cds.db?.disconnect();
  });

  beforeEach(async () => {
    invalidateAbapWorkspaceConfigCache();
    const { AbapPlaygroundWorkspaces, ImsConfig, Users } = cds.entities(NS);
    await DELETE.from(AbapPlaygroundWorkspaces);
    await DELETE.from(ImsConfig).where({ key: { like: 'abap.workspace.%' } });
    await DELETE.from(Users);
  });

  async function setConfig(key, value) {
    const { ImsConfig } = cds.entities(NS);
    const existing = await SELECT.one.from(ImsConfig).where({ key });
    if (existing) {
      await UPDATE(ImsConfig).where({ ID: existing.ID }).set({ value: String(value) });
    } else {
      await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key, value: String(value) });
    }
    invalidateAbapWorkspaceConfigCache();
  }

  async function seedUser({ id = cds.utils.uuid(), email = 'dev@example.com', displayName = 'Ada Lovelace', firstName = 'Ada', lastName = 'Lovelace' } = {}) {
    const { Users } = cds.entities(NS);
    await INSERT.into(Users).entries({
      ID: id,
      uuid: cds.utils.uuid(),
      sapId: `S-${id.slice(0, 8)}`,
      email,
      displayName,
      firstName,
      lastName,
    });
    return id;
  }

  async function seedWorkspace({
    id = cds.utils.uuid(),
    userId,
    isCustomized = true,
    expiresAt,
    expiryWarningSentAt = null,
    fileCount = 4,
    rawBytes = 18842,
    compressedBytes = 4200,
  }) {
    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const bundleGzip = gzipSync(Buffer.from(JSON.stringify({ v: 1, files: [] }), 'utf8'));
    await INSERT.into(AbapPlaygroundWorkspaces).entries({
      ID: id,
      user_ID: userId,
      revision: 2,
      starterId: 'default',
      activeFile: 'zcl_demo_hello.clas.abap',
      fileCount,
      rawBytes,
      compressedBytes,
      objectSummaryJson: '[]',
      lastClient: 'web-ide',
      isCustomized,
      lastAccessedAt: isoOffsetDays(-26),
      expiresAt,
      expiryWarningSentAt,
      flushesToday: 1,
      flushDay: '2027-01-10',
      bundleGzip,
    });
    return id;
  }

  it('Phase 1 sends warning email once to customized workspace within 5-day window, sets expiryWarningSentAt, and does not re-send', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');
    await setConfig('abap.workspace.ttlDays', '30');

    const userId = await seedUser({ email: 'ada@example.com', displayName: 'Ada Lovelace' });
    const wsId = await seedWorkspace({
      userId,
      isCustomized: true,
      expiresAt: isoOffsetDays(3), // 3 days left (inside 5-day window)
      fileCount: 5,
      rawBytes: 18842,
    });

    // Also seed a customized workspace outside the warning window (12 days left)
    const farUserId = await seedUser({ email: 'far@example.com', displayName: 'Far User' });
    const farWsId = await seedWorkspace({
      userId: farUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(12),
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const first = await runCleanupAbapWorkspacesJob({
      now: NOW,
      sendEmail,
      baseUrl: 'https://developers.sap.com',
    });

    expect(first).toEqual({
      warningsSent: 1,
      warningsSkipped: 0,
      graceExtended: 0,
      deletedCount: 0,
      freedRawBytes: 0,
      freedCompressedBytes: 0,
      dryRun: false,
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const call = sendEmail.mock.calls[0][0];
    expect(call.to).toBe('ada@example.com');
    expect(call.template).toBe('abap-workspace-expiry-warning');
    expect(call.variables).toMatchObject({
      userName: 'Ada Lovelace',
      fileCount: '5',
      rawSizeFormatted: '18.4 KB',
      daysRemaining: '3',
      ttlDays: '30',
      deletionDateUtc: 'January 13, 2027 (UTC)',
      sandboxUrl: 'https://developers.sap.com/me/#abap-sandbox',
      playgroundUrl: 'https://developers.sap.com/abap-playground/',
    });

    // Verify the HTML template loads and resolves all placeholders cleanly
    const rendered = resolveTemplate(loadTemplate(call.template), call.variables);
    expect(rendered).not.toMatch(/\$\{\w+\}/);
    expect(rendered).toContain('Keep Sandbox Active');
    expect(rendered).toContain('Download abapGit .zip');
    expect(rendered).toContain('18.4 KB');

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const updated = await SELECT.one
      .from(AbapPlaygroundWorkspaces)
      .columns('ID', 'expiryWarningSentAt')
      .where({ ID: wsId });
    expect(updated.expiryWarningSentAt).toBe(NOW.toISOString());

    const untouchedFar = await SELECT.one
      .from(AbapPlaygroundWorkspaces)
      .columns('ID', 'expiryWarningSentAt')
      .where({ ID: farWsId });
    expect(untouchedFar.expiryWarningSentAt).toBeNull();

    // Second run on the same day must NOT re-send
    sendEmail.mockClear();
    const second = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });
    expect(second.warningsSent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('Phase 1 skips uncustomized (isCustomized = false) workspaces', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');

    const userId = await seedUser({ email: 'starter@example.com' });
    const wsId = await seedWorkspace({
      userId,
      isCustomized: false,
      expiresAt: isoOffsetDays(2),
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const result = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });

    expect(result.warningsSent).toBe(0);
    expect(result.warningsSkipped).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const row = await SELECT.one
      .from(AbapPlaygroundWorkspaces)
      .columns('ID', 'expiryWarningSentAt')
      .where({ ID: wsId });
    expect(row.expiryWarningSentAt).toBeNull();
  });

  it('Phase 1 skips when warningEmailEnabled = false or warningDaysBeforeDelete = 0', async () => {
    const userId = await seedUser({ email: 'disabled@example.com' });
    await seedWorkspace({
      userId,
      isCustomized: true,
      expiresAt: isoOffsetDays(2),
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });

    // Case A: warningEmailEnabled = false
    await setConfig('abap.workspace.warningEmailEnabled', 'false');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');
    const resDisabled = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });
    expect(resDisabled.warningsSent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();

    // Case B: warningEmailEnabled = true, warningDaysBeforeDelete = 0
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '0');
    const resZeroDays = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });
    expect(resZeroDays.warningsSent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('Phase 1 safely skips users with invalid/missing emails without crashing the batch', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');

    const badUserId = await seedUser({ email: 'not-an-email' });
    const goodUserId = await seedUser({ email: 'valid@example.com' });
    await seedWorkspace({ userId: badUserId, isCustomized: true, expiresAt: isoOffsetDays(2) });
    await seedWorkspace({ userId: goodUserId, isCustomized: true, expiresAt: isoOffsetDays(3) });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const result = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });

    expect(result.warningsSkipped).toBe(1);
    expect(result.warningsSent).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe('valid@example.com');
  });

  it('Phase 2 deletes expired warned workspace and expired uncustomized workspace with accurate freed bytes', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');

    const warnedUserId = await seedUser({ email: 'warned@example.com' });
    const uncustomUserId = await seedUser({ email: 'uncustom@example.com' });
    const activeUserId = await seedUser({ email: 'active@example.com' });

    await seedWorkspace({
      userId: warnedUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(-1),
      expiryWarningSentAt: isoOffsetDays(-6),
      rawBytes: 12_000,
      compressedBytes: 3_100,
    });
    await seedWorkspace({
      userId: uncustomUserId,
      isCustomized: false,
      expiresAt: isoOffsetDays(-2),
      expiryWarningSentAt: null,
      rawBytes: 4_500,
      compressedBytes: 1_400,
    });
    const activeWsId = await seedWorkspace({
      userId: activeUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(20),
      rawBytes: 9_000,
      compressedBytes: 2_500,
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const result = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });

    expect(result).toEqual({
      warningsSent: 0,
      warningsSkipped: 0,
      graceExtended: 0,
      deletedCount: 2,
      freedRawBytes: 16_500,
      freedCompressedBytes: 4_500,
      dryRun: false,
    });
    expect(sendEmail).not.toHaveBeenCalled();

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const remaining = await SELECT.from(AbapPlaygroundWorkspaces).columns('ID');
    expect(remaining.map((r) => r.ID)).toEqual([activeWsId]);
  });

  it('Phase 2 grace-period safeguard extends expired customized unwarned workspace instead of deleting', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');

    const userId = await seedUser({ email: 'grace@example.com', displayName: 'Grace Hopper' });
    const wsId = await seedWorkspace({
      userId,
      isCustomized: true,
      expiresAt: isoOffsetDays(-1), // already past expiry
      expiryWarningSentAt: null,    // never warned!
      rawBytes: 20_480,
      compressedBytes: 5_000,
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const result = await runCleanupAbapWorkspacesJob({ now: NOW, sendEmail });

    expect(result).toEqual({
      warningsSent: 0,
      warningsSkipped: 0,
      graceExtended: 1,
      deletedCount: 0,
      freedRawBytes: 0,
      freedCompressedBytes: 0,
      dryRun: false,
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe('grace@example.com');
    expect(sendEmail.mock.calls[0][0].variables.daysRemaining).toBe('5');
    expect(sendEmail.mock.calls[0][0].variables.deletionDateUtc).toBe('January 15, 2027 (UTC)');

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const row = await SELECT.one
      .from(AbapPlaygroundWorkspaces)
      .columns('ID', 'expiryWarningSentAt', 'expiresAt')
      .where({ ID: wsId });
    expect(row).toBeTruthy();
    expect(row.expiryWarningSentAt).toBe(NOW.toISOString());
    expect(row.expiresAt).toBe(isoOffsetDays(5));
  });

  it('Dry-run mode sends no emails, modifies no rows, and deletes no rows', async () => {
    await setConfig('abap.workspace.warningEmailEnabled', 'true');
    await setConfig('abap.workspace.warningDaysBeforeDelete', '5');

    const warnUserId = await seedUser({ email: 'dry-warn@example.com' });
    const graceUserId = await seedUser({ email: 'dry-grace@example.com' });
    const delUserId = await seedUser({ email: 'dry-del@example.com' });

    const warnWsId = await seedWorkspace({
      userId: warnUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(2),
    });
    const graceWsId = await seedWorkspace({
      userId: graceUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(-1),
      expiryWarningSentAt: null,
    });
    const delWsId = await seedWorkspace({
      userId: delUserId,
      isCustomized: true,
      expiresAt: isoOffsetDays(-1),
      expiryWarningSentAt: isoOffsetDays(-6),
      rawBytes: 5_000,
      compressedBytes: 1_200,
    });

    const sendEmail = vi.fn().mockResolvedValue({ success: true });
    const result = await runCleanupAbapWorkspacesJob({
      now: NOW,
      sendEmail,
      dryRun: true,
      batchSize: 1, // exercise multi-batch cursor pagination under dryRun
    });

    expect(result).toEqual({
      warningsSent: 1,
      warningsSkipped: 0,
      graceExtended: 1,
      deletedCount: 1,
      freedRawBytes: 5_000,
      freedCompressedBytes: 1_200,
      dryRun: true,
    });
    expect(sendEmail).not.toHaveBeenCalled();

    const { AbapPlaygroundWorkspaces } = cds.entities(NS);
    const rows = await SELECT.from(AbapPlaygroundWorkspaces).columns('ID', 'expiryWarningSentAt', 'expiresAt');
    expect(rows).toHaveLength(3);
    const byId = new Map(rows.map((r) => [r.ID, r]));
    expect(byId.get(warnWsId).expiryWarningSentAt).toBeNull();
    expect(byId.get(graceWsId).expiryWarningSentAt).toBeNull();
    expect(byId.get(graceWsId).expiresAt).toBe(isoOffsetDays(-1));
    expect(byId.get(delWsId)).toBeTruthy();
  });
});
