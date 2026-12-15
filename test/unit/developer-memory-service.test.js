import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import cds from '@sap/cds';
import { executeAnonymizationCascade, _resetPlanForTest } from '../../srv/lib/anonymization-cascade.js';
import { mergeAccounts } from '../../srv/lib/account-merge.js';

const previousKeyring = process.env.PRINCIPAL_FINGERPRINT_KEYRING;
process.env.PRINCIPAL_FINGERPRINT_KEYRING ??= JSON.stringify({
  active: 'fixture',
  keys: { fixture: randomBytes(32).toString('base64') },
});

const project = cds.test('serve', '--project', '.', '--in-memory');

describe('DeveloperService Joule Memory API, GDPR cascade & Account Merge (#3476)', () => {
  let devSrv;

  beforeAll(async () => {
    await project;
    devSrv = await cds.connect.to('DeveloperService');
  });

  afterAll(() => {
    if (previousKeyring === undefined) delete process.env.PRINCIPAL_FINGERPRINT_KEYRING;
    else process.env.PRINCIPAL_FINGERPRINT_KEYRING = previousKeyring;
  });

  beforeEach(async () => {
    _resetPlanForTest();
    const {
      Users, DeveloperMemories, DeveloperMemorySettings, ChatSettings,
      PrimaryAccounts, SecondaryAccounts, UserIdentities,
    } = cds.entities('com.sap.developers.ims');
    await DELETE.from(DeveloperMemories);
    await DELETE.from(DeveloperMemorySettings);
    await DELETE.from(SecondaryAccounts);
    await DELETE.from(PrimaryAccounts);
    await DELETE.from(UserIdentities);
    await DELETE.from(Users);

    const existingSettings = await SELECT.one.from(ChatSettings);
    if (!existingSettings) {
      await INSERT.into(ChatSettings).entries({
        ID: '00000000-0000-0000-0000-00000000c8a7',
        enabled: true,
        memoryEnabled: true,
        memoryImplicitCaptureEnabled: true,
        maxMemoriesPerUser: 100,
        memoryTokenBudget: 800,
      });
    } else {
      await UPDATE(ChatSettings)
        .where({ ID: existingSettings.ID })
        .set({ memoryEnabled: true, maxMemoriesPerUser: 100, memoryTokenBudget: 800 });
    }
  });

  function asSapUser(sapId, email) {
    return new cds.User({
      id: sapId,
      roles: ['authenticated-user'],
      attr: { email, given_name: sapId },
    });
  }

  function asSocialUser(sub, email) {
    return new cds.User({
      id: email,
      roles: ['authenticated-user'],
      attr: { email, given_name: sub },
      authInfo: { token: { payload: { iss: 'https://test-ias.ondemand.example', sub } } },
    });
  }

  const sendAs = (user, event, data) => devSrv.tx({ user }, (tx) => tx.send(event, data));
  const runAs = (user, query) => devSrv.tx({ user }, (tx) => tx.run(query));

  it('exposes memoryEnabled on public ChatConfig without leaking maxMemoriesPerUser', async () => {
    const res = await project.get('/api/ChatConfig', { validateStatus: () => true });
    expect(res.status).toBe(200);
    expect(res.data.memoryEnabled).toBe(true);
    expect(res.data).not.toHaveProperty('maxMemoriesPerUser');
    expect(res.data).not.toHaveProperty('memoryTokenBudget');
  });

  it('supports full CRUD, settings opt-in, 1-click Undo, export, and strict cross-user isolation', async () => {
    const alice = asSapUser('I900001', 'alice@example.test');
    const bob = asSapUser('I900002', 'bob@example.test');

    // Initial profile for unprovisioned user returns empty + autoCaptureEnabled=false
    const initial = await sendAs(alice, 'getDeveloperMemoryProfile');
    expect(initial.featureEnabled).toBe(true);
    expect(initial.memoryEnabled).toBe(true);
    expect(initial.autoCaptureEnabled).toBe(false);
    expect(initial.items).toEqual([]);

    // Add memory (auto-provisions Alice's Users row)
    const addRes = await sendAs(alice, 'addDeveloperMemory', {
      category: 'tech_stack',
      content: 'Builds CAP services with TypeScript and HANA Cloud',
    });
    expect(addRes.status).toBe('applied');
    expect(addRes.action).toBe('created');
    const memId = addRes.memory.ID;

    // Secret attempt is blocked gracefully
    const fakePat = ['pat_', 'a1b2c3d4_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef'].join('');
    const blocked = await sendAs(alice, 'addDeveloperMemory', {
      category: 'environment_tooling',
      content: `My token is ${fakePat}`,
    });
    expect(blocked.status).toBe('blocked');
    expect(blocked.reasonCode).toBe('secret_detected');
    expect(blocked.memory).toBeNull();

    // Row-scoped OData READ: Alice sees 1 row, Bob sees 0 rows
    const aliceRows = await runAs(alice, SELECT.from('DeveloperService.DeveloperMemories'));
    expect(aliceRows).toHaveLength(1);
    const bobRows = await runAs(bob, SELECT.from('DeveloperService.DeveloperMemories'));
    expect(bobRows).toHaveLength(0);

    // Cross-user IDOR attempts reject with 404
    await expect(
      sendAs(bob, 'updateDeveloperMemory', {
        memoryId: memId,
        content: 'Hijacked',
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      sendAs(bob, 'deleteDeveloperMemory', { memoryId: memId }),
    ).rejects.toThrow(/not found/i);
    await expect(
      sendAs(bob, 'undoDeveloperMemory', { memoryId: memId, expectedRevision: 1 }),
    ).rejects.toThrow(/not found/i);

    // Settings update (opt in to autoCapture + pause/resume)
    const settingsRes = await sendAs(alice, 'setDeveloperMemorySettings', {
      memoryEnabled: true,
      autoCaptureEnabled: true,
    });
    expect(settingsRes).toEqual({ memoryEnabled: true, autoCaptureEnabled: true });

    // Update + Undo
    const upd = await sendAs(alice, 'updateDeveloperMemory', {
      memoryId: memId,
      category: 'tech_stack',
      content: 'Builds ABAP Cloud services with RAP',
    });
    expect(upd.memory.revision).toBe(2);

    const undone = await sendAs(alice, 'undoDeveloperMemory', {
      memoryId: memId,
      expectedRevision: 2,
    });
    expect(undone.undone).toBe(true);
    expect(undone.revertedAction).toBe('updated');

    // Export JSON & Markdown
    const exp = await sendAs(alice, 'exportDeveloperMemories', { format: 'markdown' });
    expect(exp.mimeType).toContain('text/markdown');
    expect(exp.content).toContain('Builds CAP services with TypeScript and HANA Cloud');

    // Clear all
    const cleared = await sendAs(alice, 'clearAllDeveloperMemories');
    expect(cleared.deletedCount).toBe(1);
    const afterClear = await sendAs(alice, 'getDeveloperMemoryProfile');
    expect(afterClear.count).toBe(0);
  });

  it('persists and reads memories consistently for null-sapId IAS/social logins (#2730)', async () => {
    const social = asSocialUser('github-sub-98765', 'social-dev@example.test');
    const added = await sendAs(social, 'addDeveloperMemory', {
      category: 'environment_tooling',
      content: 'Uses SAP Business Application Studio and Linux',
    });
    expect(added.status).toBe('applied');

    const profile = await sendAs(social, 'getDeveloperMemoryProfile');
    expect(profile.count).toBe(1);
    expect(profile.items[0].content).toBe('Uses SAP Business Application Studio and Linux');
  });

  it('cascade-deletes DeveloperMemories & DeveloperMemorySettings on GDPR anonymization', async () => {
    const alice = asSapUser('I900003', 'alice-gdpr@example.test');
    const bob = asSapUser('I900004', 'bob-gdpr@example.test');

    await sendAs(alice, 'addDeveloperMemory', {
      category: 'learning_goals',
      content: 'Exploring SAP AI Core orchestration',
    });
    await sendAs(alice, 'setDeveloperMemorySettings', {
      memoryEnabled: true,
      autoCaptureEnabled: true,
    });
    await sendAs(bob, 'addDeveloperMemory', {
      category: 'learning_goals',
      content: 'Exploring SAP Build Apps',
    });

    const { Users, DeveloperMemories, DeveloperMemorySettings } = cds.entities('com.sap.developers.ims');
    const aliceRow = await SELECT.one.from(Users).where({ sapId: alice.id });
    const bobRow = await SELECT.one.from(Users).where({ sapId: bob.id });
    const db = await cds.connect.to('db');

    await executeAnonymizationCascade(aliceRow, db);

    expect(await SELECT.from(DeveloperMemories).where({ user_ID: aliceRow.ID })).toHaveLength(0);
    expect(await SELECT.from(DeveloperMemorySettings).where({ user_ID: aliceRow.ID })).toHaveLength(0);
    // Bob's memories remain untouched
    expect(await SELECT.from(DeveloperMemories).where({ user_ID: bobRow.ID })).toHaveLength(1);
  });

  it('merges DeveloperMemories (deduplicated) and DeveloperMemorySettings during account merge', async () => {
    const primary = asSapUser('I900005', 'primary@example.test');
    const secondary = asSapUser('I900006', 'secondary@example.test');

    await sendAs(primary, 'addDeveloperMemory', {
      category: 'tech_stack',
      content: 'Uses CAP with TypeScript',
    });
    await sendAs(primary, 'setDeveloperMemorySettings', {
      memoryEnabled: false,
      autoCaptureEnabled: false,
    });

    // Secondary has 1 duplicate + 1 unique memory + different settings
    await sendAs(secondary, 'addDeveloperMemory', {
      category: 'tech_stack',
      content: 'Uses CAP with TypeScript',
    });
    await sendAs(secondary, 'addDeveloperMemory', {
      category: 'environment_tooling',
      content: 'Uses macOS and VS Code',
    });
    await sendAs(secondary, 'setDeveloperMemorySettings', {
      memoryEnabled: true,
      autoCaptureEnabled: true,
    });

    const { Users } = cds.entities('com.sap.developers.ims');
    const primaryRow = await SELECT.one.from(Users).where({ sapId: primary.id });
    const secondaryRow = await SELECT.one.from(Users).where({ sapId: secondary.id });

    const result = await mergeAccounts(primaryRow.uuid, secondaryRow.uuid);
    expect(result.movedCounts.developerMemories).toBe(1);
    expect(result.movedCounts.developerMemorySettings).toBe(0); // primary settings win

    const mergedProfile = await sendAs(primary, 'getDeveloperMemoryProfile');
    expect(mergedProfile.count).toBe(2);
    expect(mergedProfile.memoryEnabled).toBe(false); // preserved primary setting
    expect(mergedProfile.autoCaptureEnabled).toBe(false);
  });
});
