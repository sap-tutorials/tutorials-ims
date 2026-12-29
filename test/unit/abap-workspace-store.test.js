import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import cds from '@sap/cds';
import {
  ABAP_WORKSPACE_CONFIG_KEYS,
  getAbapWorkspaceConfig,
  invalidateAbapWorkspaceConfigCache,
  validateAbapWorkspaceConfigValue,
} from '../../srv/lib/abap-workspace-config.js';
import {
  DEFAULT_STARTER_FILES,
  SUPPORTED_AFF_EXTENSIONS,
  validateWorkspaceFiles,
  buildObjectSummary,
  computeIsCustomized,
  getWorkspaceStats,
  getWorkspace,
  saveWorkspace,
  keepAliveWorkspace,
  resetWorkspace,
} from '../../srv/lib/abap-workspace-store.js';
import { signServiceRequest, verifyServiceRequest } from '../../srv/lib/abap-workspace-hmac.js';
import { _primeForTests, _resetForTests } from '../../srv/lib/secret-resolver.js';
import { rotationRequired, managesCredstorePresence } from '../../srv/lib/credential-policy.js';

const previousKeyring = process.env.PRINCIPAL_FINGERPRINT_KEYRING;
process.env.PRINCIPAL_FINGERPRINT_KEYRING ??= JSON.stringify({
  active: 'fixture',
  keys: { fixture: randomBytes(32).toString('base64') },
});

const project = cds.test('serve', '--project', '.', '--in-memory');

const TEST_API_KEY = 'unit-test-abap-workspace-api-key-0123456789';

describe('ABAP Cloud Persistent Workspaces CAP backend (#3664)', () => {
  let devSrv;
  let adminSrv;
  let prevVcap;
  let prevAbapMcpUrl;
  let prevApiKeyEnv;

  beforeAll(async () => {
    await project;
    devSrv = await cds.connect.to('DeveloperService');
    adminSrv = await cds.connect.to('AdminService');
  });

  afterAll(() => {
    if (previousKeyring === undefined) delete process.env.PRINCIPAL_FINGERPRINT_KEYRING;
    else process.env.PRINCIPAL_FINGERPRINT_KEYRING = previousKeyring;
  });

  beforeEach(async () => {
    prevVcap = process.env.VCAP_APPLICATION;
    prevAbapMcpUrl = process.env.ABAP_MCP_URL;
    prevApiKeyEnv = process.env.ABAP_WORKSPACE_API_KEY;
    delete process.env.VCAP_APPLICATION;
    delete process.env.ABAP_MCP_URL;
    delete process.env.ABAP_WORKSPACE_API_KEY;
    _resetForTests();
    invalidateAbapWorkspaceConfigCache();

    const {
      AbapPlaygroundWorkspaces,
      ImsConfig,
      UserIdentities,
      Users,
    } = cds.entities('com.sap.developers.ims');
    await DELETE.from(AbapPlaygroundWorkspaces);
    await DELETE.from(ImsConfig).where({ key: { like: 'abap.workspace.%' } });
    await DELETE.from(UserIdentities);
    await DELETE.from(Users);
  });

  afterAll(() => {
    if (prevVcap === undefined) delete process.env.VCAP_APPLICATION;
    else process.env.VCAP_APPLICATION = prevVcap;
    if (prevAbapMcpUrl === undefined) delete process.env.ABAP_MCP_URL;
    else process.env.ABAP_MCP_URL = prevAbapMcpUrl;
    if (prevApiKeyEnv === undefined) delete process.env.ABAP_WORKSPACE_API_KEY;
    else process.env.ABAP_WORKSPACE_API_KEY = prevApiKeyEnv;
  });

  async function seedUser(sapId, email = `${sapId.toLowerCase()}@example.com`) {
    const { Users } = cds.entities('com.sap.developers.ims');
    const ID = cds.utils.uuid();
    await INSERT.into(Users).entries({ ID, sapId, email, displayName: sapId });
    return ID;
  }

  async function setImsConfig(key, value) {
    const { ImsConfig } = cds.entities('com.sap.developers.ims');
    const existing = await SELECT.one.from(ImsConfig).where({ key });
    if (existing) {
      await UPDATE(ImsConfig, existing.ID).set({ value: String(value) });
    } else {
      await INSERT.into(ImsConfig).entries({ ID: cds.utils.uuid(), key, value: String(value) });
    }
    invalidateAbapWorkspaceConfigCache();
  }

  function asSapUser(sapId, email = `${sapId.toLowerCase()}@example.com`) {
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

  function asAdmin() {
    return new cds.User({
      id: 'admin-user',
      roles: ['authenticated-user', 'Admin'],
    });
  }

  describe('validation, object summary, starter customization & credential policy', () => {
    it('classifies ABAP_WORKSPACE_API_KEY as a rotating Credential Store secret', () => {
      expect(rotationRequired({ key: 'ABAP_WORKSPACE_API_KEY' })).toBe(true);
      expect(managesCredstorePresence('ABAP_WORKSPACE_API_KEY')).toBe(true);
    });

    it('detects default starter files as uncustomized (even with CRLF) and edits as customized', () => {
      expect(DEFAULT_STARTER_FILES).toHaveLength(3);
      expect(SUPPORTED_AFF_EXTENSIONS).toContain('.clas.abap');
      expect(SUPPORTED_AFF_EXTENSIONS).toContain('.ddls.asddls');
      expect(computeIsCustomized(DEFAULT_STARTER_FILES)).toBe(false);

      const crlfCopy = DEFAULT_STARTER_FILES.map((f) => ({
        name: f.name.toUpperCase(),
        content: f.content.replace(/\n/g, '\r\n'),
      }));
      expect(computeIsCustomized(crlfCopy)).toBe(false);

      const modified = DEFAULT_STARTER_FILES.map((f, i) =>
        i === 0 ? { ...f, content: `${f.content}\n" edited` } : f
      );
      expect(computeIsCustomized(modified)).toBe(true);
      expect(computeIsCustomized(DEFAULT_STARTER_FILES.slice(0, 2))).toBe(true);
    });

    it('rejects path traversal, invalid extensions, duplicates, and quota overflows', () => {
      const cfg = { maxFiles: 2, maxRawBytes: 100 };

      expect(validateWorkspaceFiles([{ name: '../evil.clas.abap', content: 'x' }], cfg)).toMatchObject({
        ok: false,
        status: 400,
        errorCode: 'invalid_filename',
      });
      expect(validateWorkspaceFiles([{ name: 'sub/zcl_a.clas.abap', content: 'x' }], cfg)).toMatchObject({
        ok: false,
        status: 400,
        errorCode: 'invalid_filename',
      });
      expect(validateWorkspaceFiles([{ name: 'zcl_a.exe', content: 'x' }], cfg)).toMatchObject({
        ok: false,
        status: 400,
        errorCode: 'unsupported_extension',
      });
      expect(
        validateWorkspaceFiles(
          [
            { name: 'zcl_a.clas.abap', content: 'a' },
            { name: 'ZCL_A.CLAS.ABAP', content: 'b' },
          ],
          cfg
        )
      ).toMatchObject({ ok: false, status: 400, errorCode: 'duplicate_filename' });

      expect(
        validateWorkspaceFiles(
          [
            { name: 'zcl_1.clas.abap', content: 'a' },
            { name: 'zcl_2.clas.abap', content: 'b' },
            { name: 'zcl_3.clas.abap', content: 'c' },
          ],
          cfg
        )
      ).toMatchObject({ ok: false, status: 413, errorCode: 'quota_exceeded' });

      expect(
        validateWorkspaceFiles([{ name: 'zcl_big.clas.abap', content: 'a'.repeat(101) }], cfg)
      ).toMatchObject({ ok: false, status: 413, errorCode: 'quota_exceeded' });
    });

    it('builds object inventory summaries with AFF type, uppercase name, active flag, and byte count', () => {
      const summary = buildObjectSummary([
        { name: 'zcl_demo_hello.clas.abap', content: 'hello' },
        { name: 'zi_demo_flight.ddls.asddls', content: 'cds', active: false },
      ]);
      expect(summary).toEqual([
        { type: 'CLAS', name: 'ZCL_DEMO_HELLO', file: 'zcl_demo_hello.clas.abap', active: true, bytes: 5 },
        { type: 'DDLS', name: 'ZI_DEMO_FLIGHT', file: 'zi_demo_flight.ddls.asddls', active: false, bytes: 3 },
      ]);
    });
  });

  describe('ImsConfig validation, clamping & AdminService.AbapWorkspaceConfig', () => {
    it('validates bounds and clamps direct DB overrides to Rust hard ceilings', async () => {
      expect(ABAP_WORKSPACE_CONFIG_KEYS).toHaveLength(10);
      expect(validateAbapWorkspaceConfigValue('abap.workspace.maxFiles', '21').ok).toBe(false);
      expect(validateAbapWorkspaceConfigValue('abap.workspace.maxFiles', '20')).toMatchObject({
        ok: true,
        normalized: '20',
        parsed: 20,
      });
      expect(validateAbapWorkspaceConfigValue('abap.workspace.maxRawBytes', '300000').ok).toBe(false);
      expect(validateAbapWorkspaceConfigValue('abap.workspace.enabled', 'maybe').ok).toBe(false);
      expect(validateAbapWorkspaceConfigValue('abap.workspace.enabled', 'FALSE')).toMatchObject({
        ok: true,
        normalized: 'false',
        parsed: false,
      });

      // Simulate direct DB edit exceeding Rust hard ceilings
      await setImsConfig('abap.workspace.maxFiles', '999');
      await setImsConfig('abap.workspace.maxRawBytes', '9999999');
      await setImsConfig('abap.workspace.ttlDays', '0');

      const cfg = await getAbapWorkspaceConfig();
      expect(cfg.maxFiles).toBe(20);
      expect(cfg.maxRawBytes).toBe(262144);
      expect(cfg.ttlDays).toBe(1);
    });

    it('defaults warningEmailEnabled to false outside PROD and true in PROD space', async () => {
      const localCfg = await getAbapWorkspaceConfig();
      expect(localCfg.warningEmailEnabled).toBe(false);

      process.env.VCAP_APPLICATION = JSON.stringify({ space_name: 'prod' });
      invalidateAbapWorkspaceConfigCache();
      const prodCfg = await getAbapWorkspaceConfig();
      expect(prodCfg.warningEmailEnabled).toBe(true);
    });

    it('exposes READ, setValue, and resetToDefault on AdminService.AbapWorkspaceConfig', async () => {
      const rows = await adminSrv.tx({ user: asAdmin() }, (tx) => tx.run(SELECT.from('AbapWorkspaceConfig')));
      expect(rows).toHaveLength(10);
      const ttlRow = rows.find((r) => r.key === 'abap.workspace.ttlDays');
      expect(ttlRow).toMatchObject({ defaultValue: '30', effectiveValue: '30', isDefault: true });

      const updated = await adminSrv.tx({ user: asAdmin() }, (tx) =>
        tx.send({
          event: 'setValue',
          entity: 'AbapWorkspaceConfig',
          params: [{ key: 'abap.workspace.ttlDays' }],
          data: { value: '45' },
        })
      );
      expect(updated).toMatchObject({ effectiveValue: '45', rawDbValue: '45', isDefault: false });
      expect((await getAbapWorkspaceConfig()).ttlDays).toBe(45);

      await expect(
        adminSrv.tx({ user: asAdmin() }, (tx) =>
          tx.send({
            event: 'setValue',
            entity: 'AbapWorkspaceConfig',
            params: [{ key: 'abap.workspace.maxFiles' }],
            data: { value: '50' },
          })
        )
      ).rejects.toThrow(/between 1 and 20/);

      const reset = await adminSrv.tx({ user: asAdmin() }, (tx) =>
        tx.send({
          event: 'resetToDefault',
          entity: 'AbapWorkspaceConfig',
          params: [{ key: 'abap.workspace.ttlDays' }],
        })
      );
      expect(reset).toMatchObject({ effectiveValue: '30', rawDbValue: null, isDefault: true });
      expect((await getAbapWorkspaceConfig()).ttlDays).toBe(30);
    });
  });

  describe('workspace store lifecycle, quotas, concurrency & circuit breakers', () => {
    it('saves, loads, reports metadata-only stats, and tracks isCustomized', async () => {
      const userId = await seedUser('I800001');
      const t0 = new Date('2026-12-01T10:00:00.000Z');

      const saveDefault = await saveWorkspace(
        userId,
        { files: [...DEFAULT_STARTER_FILES], client: 'web-ide' },
        { now: t0 }
      );
      expect(saveDefault).toMatchObject({
        ok: true,
        status: 200,
        revision: 1,
        fileCount: 3,
        isCustomized: false,
      });

      // Verify getWorkspaceStats never selects bundleGzip
      const statsDb = {
        run: vi.fn((q) => cds.db.run(q)),
      };
      const stats = await getWorkspaceStats(userId, { db: statsDb, now: t0 });
      expect(statsDb.run).toHaveBeenCalledTimes(2); // ImsConfig + AbapPlaygroundWorkspaces
      const wsQuery = statsDb.run.mock.calls[1][0];
      const selectedCols = (wsQuery.SELECT?.columns || []).map((c) => c.ref?.[0]);
      expect(selectedCols).not.toContain('bundleGzip');
      expect(stats).toMatchObject({
        enabled: true,
        exists: true,
        revision: 1,
        fileCount: 3,
        isCustomized: false,
        inWarningWindow: false,
      });
      expect(JSON.parse(stats.objectsJson)).toHaveLength(3);

      // Save customized file with expectedRevision = 1
      const customFiles = [
        { name: 'zcl_custom.clas.abap', content: 'CLASS zcl_custom DEFINITION PUBLIC FINAL. ENDCLASS.' },
      ];
      const saveCustom = await saveWorkspace(
        userId,
        { files: customFiles, expectedRevision: 1, client: 'vscode-adt', activeFile: 'zcl_custom.clas.abap' },
        { now: t0 }
      );
      expect(saveCustom).toMatchObject({
        ok: true,
        revision: 2,
        fileCount: 1,
        isCustomized: true,
      });

      const loaded = await getWorkspace(userId, { now: new Date('2026-12-01T10:30:00.000Z') });
      expect(loaded).toMatchObject({
        exists: true,
        revision: 2,
        activeFile: 'zcl_custom.clas.abap',
        lastClient: 'vscode-adt',
        isCustomized: true,
      });
      expect(loaded.files).toEqual(customFiles);

      // Throttled: 30 min after save should NOT update lastAccessedAt
      const statsAt30m = await getWorkspaceStats(userId, { now: new Date('2026-12-01T10:30:00.000Z') });
      expect(statsAt30m.lastAccessedAt).toBe(t0.toISOString());

      // After >1 hour, getWorkspace refreshes lastAccessedAt and extends expiresAt
      const tLater = new Date('2026-12-01T11:05:00.000Z');
      await getWorkspace(userId, { now: tLater });
      const statsAt65m = await getWorkspaceStats(userId, { now: tLater });
      expect(statsAt65m.lastAccessedAt).toBe(tLater.toISOString());
    });

    it('rejects stale expectedRevision with 409 Conflict including currentRevision and lastClient', async () => {
      const userId = await seedUser('I800002');
      await saveWorkspace(userId, {
        files: [{ name: 'zcl_a.clas.abap', content: 'v1' }],
        client: 'vscode-adt',
      });

      const conflict = await saveWorkspace(userId, {
        files: [{ name: 'zcl_a.clas.abap', content: 'v2' }],
        expectedRevision: 99,
        client: 'web-ide',
      });
      expect(conflict).toMatchObject({
        ok: false,
        status: 409,
        conflict: true,
        errorCode: 'revision_conflict',
        currentRevision: 1,
        lastClient: 'vscode-adt',
      });
    });

    it('enforces per-user file and byte quotas (413)', async () => {
      const userId = await seedUser('I800003');
      await setImsConfig('abap.workspace.maxFiles', '2');
      await setImsConfig('abap.workspace.maxRawBytes', '4096');

      const tooManyFiles = await saveWorkspace(userId, {
        files: [
          { name: 'zcl_1.clas.abap', content: 'a' },
          { name: 'zcl_2.clas.abap', content: 'b' },
          { name: 'zcl_3.clas.abap', content: 'c' },
        ],
      });
      expect(tooManyFiles).toMatchObject({ ok: false, status: 413, errorCode: 'quota_exceeded' });

      const tooLarge = await saveWorkspace(userId, {
        files: [{ name: 'zcl_big.clas.abap', content: 'x'.repeat(4097) }],
      });
      expect(tooLarge).toMatchObject({ ok: false, status: 413, errorCode: 'quota_exceeded' });
    });

    it('enforces daily flush limit (429) and resets on the next UTC day', async () => {
      const userId = await seedUser('I800004');
      await setImsConfig('abap.workspace.maxFlushesPerDay', '10');
      const day1 = new Date('2026-12-10T12:00:00.000Z');

      for (let i = 0; i < 10; i++) {
        const res = await saveWorkspace(
          userId,
          { files: [{ name: 'zcl_a.clas.abap', content: `v${i}` }] },
          { now: day1 }
        );
        expect(res.ok).toBe(true);
      }

      const blocked = await saveWorkspace(
        userId,
        { files: [{ name: 'zcl_a.clas.abap', content: 'v10' }] },
        { now: day1 }
      );
      expect(blocked).toMatchObject({ ok: false, status: 429, errorCode: 'daily_flush_limit' });

      const day2 = new Date('2026-12-11T00:01:00.000Z');
      const allowedNextDay = await saveWorkspace(
        userId,
        { files: [{ name: 'zcl_a.clas.abap', content: 'v11' }] },
        { now: day2 }
      );
      expect(allowedNextDay).toMatchObject({ ok: true, revision: 11 });
    });

    it('triggers global capacity circuit breaker (503 fail-open) for new users', async () => {
      await setImsConfig('abap.workspace.globalMaxWorkspaces', '10');

      const userIds = [];
      for (let i = 0; i < 10; i++) {
        const uid = await seedUser(`I81000${i}`);
        userIds.push(uid);
        const res = await saveWorkspace(uid, {
          files: [{ name: 'zcl_a.clas.abap', content: `user ${i}` }],
        });
        expect(res.ok).toBe(true);
      }

      // 11th user hits global circuit breaker and gets fail-open ephemeralFallback
      const eleventh = await seedUser('I810099');
      const blocked = await saveWorkspace(eleventh, {
        files: [{ name: 'zcl_a.clas.abap', content: 'blocked' }],
      });
      expect(blocked).toMatchObject({
        ok: false,
        status: 503,
        errorCode: 'capacity_exceeded',
        ephemeralFallback: true,
      });

      // Existing user can still update their workspace
      const existingUpdate = await saveWorkspace(userIds[0], {
        files: [{ name: 'zcl_a.clas.abap', content: 'updated' }],
      });
      expect(existingUpdate.ok).toBe(true);
    });

    it('honors master kill-switch (abap.workspace.enabled = false)', async () => {
      const userId = await seedUser('I800005');
      await setImsConfig('abap.workspace.enabled', 'false');

      const res = await saveWorkspace(userId, {
        files: [{ name: 'zcl_a.clas.abap', content: 'x' }],
      });
      expect(res).toMatchObject({
        ok: false,
        status: 503,
        errorCode: 'disabled',
        ephemeralFallback: true,
      });
    });

    it('clears expiryWarningSentAt and extends expiresAt on keepAliveWorkspace', async () => {
      const userId = await seedUser('I800006');
      const t0 = new Date('2026-12-01T00:00:00.000Z');
      await saveWorkspace(userId, { files: [{ name: 'zcl_a.clas.abap', content: 'custom' }] }, { now: t0 });

      const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
      const warningAt = '2026-12-27T03:23:00.000Z';
      await UPDATE(AbapPlaygroundWorkspaces)
        .where({ user_ID: userId })
        .set({ expiryWarningSentAt: warningAt, expiresAt: '2026-12-31T00:00:00.000Z' });

      const statsBefore = await getWorkspaceStats(userId, { now: new Date('2026-12-28T00:00:00.000Z') });
      expect(statsBefore.inWarningWindow).toBe(true);
      expect(statsBefore.expiryWarningSentAt).toBe(warningAt);

      const tKeep = new Date('2026-12-28T12:00:00.000Z');
      const kept = await keepAliveWorkspace(userId, { now: tKeep });
      expect(kept.ok).toBe(true);
      expect(kept.expiryWarningSentAt).toBeNull();
      expect(kept.expiresAt).toBe(new Date(tKeep.getTime() + 30 * 86_400_000).toISOString());

      const statsAfter = await getWorkspaceStats(userId, { now: tKeep });
      expect(statsAfter.inWarningWindow).toBe(false);
      expect(statsAfter.expiryWarningSentAt).toBeNull();
    });

    it('resets workspace to DEFAULT_STARTER_FILES and sends HMAC-signed ADT eviction call', async () => {
      const userId = await seedUser('I800007');
      await saveWorkspace(userId, {
        files: [{ name: 'zcl_custom.clas.abap', content: 'custom' }],
      });

      process.env.ABAP_MCP_URL = 'https://abap-mcp.example.internal/';
      _primeForTests('ABAP_WORKSPACE_API_KEY', TEST_API_KEY);

      const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
      const resetRes = await resetWorkspace(userId, { notifyAdt: true, fetchImpl: fetchMock });

      expect(resetRes).toMatchObject({
        ok: true,
        revision: 2,
        fileCount: 3,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://abap-mcp.example.internal/internal/adt/evict-user');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({ userId });
      expect(
        verifyServiceRequest(TEST_API_KEY, {
          method: 'POST',
          pathname: '/internal/adt/evict-user',
          rawBody: init.body,
          ts: init.headers['X-Abap-Auth-Ts'],
          sig: init.headers['X-Abap-Auth-Sig'],
        })
      ).toBe(true);

      const stats = await getWorkspaceStats(userId);
      expect(stats).toMatchObject({ revision: 2, fileCount: 3, isCustomized: false, lastClient: 'reset' });

      // Never throws even when ADT eviction endpoint is unreachable
      const failingFetch = vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      });
      const resetAgain = await resetWorkspace(userId, { notifyAdt: true, fetchImpl: failingFetch });
      expect(resetAgain).toMatchObject({ ok: true, revision: 3 });
    });
  });

  describe('DeveloperService endpoints & canonical user resolution', () => {
    it('resolves canonical Users.ID (not req.user.id) across all 6 DeveloperService handlers', async () => {
      const socialUser = asSocialUser('sub-abap-42', 'dev42@example.com');

      const identity = await devSrv.tx({ user: socialUser }, (tx) => tx.send('getAbapWorkspaceIdentity'));
      expect(identity.enabled).toBe(true);
      expect(identity.dbUserId).toBeTruthy();
      expect(identity.dbUserId).not.toBe('dev42@example.com');

      const emptyStats = await devSrv.tx({ user: socialUser }, (tx) => tx.send('getMyAbapWorkspaceStats'));
      expect(emptyStats).toMatchObject({ enabled: true, exists: false, fileCount: 0 });

      const saveRes = await devSrv.tx({ user: socialUser }, (tx) =>
        tx.send('saveMyAbapWorkspace', {
          filesJson: JSON.stringify([{ name: 'zcl_dev42.clas.abap', content: 'CLASS zcl_dev42 DEFINITION. ENDCLASS.' }]),
          expectedRevision: null,
          starterId: 'hello',
          activeFile: 'zcl_dev42.clas.abap',
        })
      );
      expect(saveRes).toMatchObject({ ok: true, revision: 1, fileCount: 1, isCustomized: true });

      const fetched = await devSrv.tx({ user: socialUser }, (tx) => tx.send('getMyAbapWorkspace'));
      expect(fetched).toMatchObject({ exists: true, revision: 1, starterId: 'hello', activeFile: 'zcl_dev42.clas.abap' });
      expect(JSON.parse(fetched.filesJson)).toHaveLength(1);

      const kept = await devSrv.tx({ user: socialUser }, (tx) => tx.send('keepAliveMyAbapWorkspace'));
      expect(kept.ok).toBe(true);

      const reset = await devSrv.tx({ user: socialUser }, (tx) => tx.send('resetMyAbapWorkspace'));
      expect(reset).toMatchObject({ ok: true, revision: 2, fileCount: 3 });
      expect(JSON.parse(reset.filesJson)).toHaveLength(3);
    });
  });

  describe('Internal Express routes (/internal/abap-workspace/:userId)', () => {
    it('returns 503 when ABAP_WORKSPACE_API_KEY is unconfigured and 401 on invalid HMAC', async () => {
      const userId = await seedUser('I800010');

      const noKeyRes = await project.get(`/internal/abap-workspace/${userId}`, { validateStatus: () => true });
      expect(noKeyRes.status).toBe(503);
      expect(noKeyRes.data.ephemeralFallback).toBe(true);

      _primeForTests('ABAP_WORKSPACE_API_KEY', TEST_API_KEY);

      const noSigRes = await project.get(`/internal/abap-workspace/${userId}`, { validateStatus: () => true });
      expect(noSigRes.status).toBe(401);

      const badSigRes = await project.get(`/internal/abap-workspace/${userId}`, {
        headers: { 'X-Abap-Auth-Ts': String(Math.floor(Date.now() / 1000)), 'X-Abap-Auth-Sig': 'a'.repeat(64) },
        validateStatus: () => true,
      });
      expect(badSigRes.status).toBe(401);
    });

    it('roundtrips HMAC-signed PUT and GET and returns 409/413/429/503 contracts', async () => {
      const userId = await seedUser('I800011');
      _primeForTests('ABAP_WORKSPACE_API_KEY', TEST_API_KEY);
      const pathname = `/internal/abap-workspace/${userId}`;

      const payload1 = JSON.stringify({
        files: [{ name: 'zcl_adt.clas.abap', content: 'CLASS zcl_adt DEFINITION PUBLIC FINAL. ENDCLASS.' }],
        client: 'vscode-adt',
        activeFile: 'zcl_adt.clas.abap',
      });
      const sigPut1 = signServiceRequest(TEST_API_KEY, 'PUT', pathname, payload1);
      const put1 = await project.put(pathname, payload1, {
        headers: {
          'Content-Type': 'application/json',
          'X-Abap-Auth-Ts': sigPut1.ts,
          'X-Abap-Auth-Sig': sigPut1.sig,
        },
        validateStatus: () => true,
      });
      expect(put1.status).toBe(200);
      expect(put1.data).toMatchObject({ ok: true, revision: 1, fileCount: 1, isCustomized: true });

      const sigGet = signServiceRequest(TEST_API_KEY, 'GET', pathname, '');
      const get1 = await project.get(pathname, {
        headers: { 'X-Abap-Auth-Ts': sigGet.ts, 'X-Abap-Auth-Sig': sigGet.sig },
        validateStatus: () => true,
      });
      expect(get1.status).toBe(200);
      expect(get1.data).toMatchObject({ ok: true, exists: true, revision: 1, lastClient: 'vscode-adt' });
      expect(get1.data.files).toEqual([
        { name: 'zcl_adt.clas.abap', content: 'CLASS zcl_adt DEFINITION PUBLIC FINAL. ENDCLASS.' },
      ]);

      // 409 Conflict
      const conflictPayload = JSON.stringify({
        files: [{ name: 'zcl_adt.clas.abap', content: 'stale' }],
        expectedRevision: 99,
      });
      const sigConflict = signServiceRequest(TEST_API_KEY, 'PUT', pathname, conflictPayload);
      const conflictRes = await project.put(pathname, conflictPayload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Abap-Auth-Ts': sigConflict.ts,
          'X-Abap-Auth-Sig': sigConflict.sig,
        },
        validateStatus: () => true,
      });
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.data).toMatchObject({ ok: false, conflict: true, currentRevision: 1 });

      // 413 Quota exceeded
      await setImsConfig('abap.workspace.maxFiles', '1');
      const quotaPayload = JSON.stringify({
        files: [
          { name: 'zcl_1.clas.abap', content: 'a' },
          { name: 'zcl_2.clas.abap', content: 'b' },
        ],
      });
      const sigQuota = signServiceRequest(TEST_API_KEY, 'PUT', pathname, quotaPayload);
      const quotaRes = await project.put(pathname, quotaPayload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Abap-Auth-Ts': sigQuota.ts,
          'X-Abap-Auth-Sig': sigQuota.sig,
        },
        validateStatus: () => true,
      });
      expect(quotaRes.status).toBe(413);
      expect(quotaRes.data.errorCode).toBe('quota_exceeded');

      // 429 Daily flush limit
      await setImsConfig('abap.workspace.maxFiles', '20');
      await setImsConfig('abap.workspace.maxFlushesPerDay', '10');
      const { AbapPlaygroundWorkspaces } = cds.entities('com.sap.developers.ims');
      await UPDATE(AbapPlaygroundWorkspaces)
        .where({ user_ID: userId })
        .set({ flushesToday: 10, flushDay: new Date().toISOString().slice(0, 10) });
      const rlPayload = JSON.stringify({ files: [{ name: 'zcl_adt.clas.abap', content: 'rl' }] });
      const sigRl = signServiceRequest(TEST_API_KEY, 'PUT', pathname, rlPayload);
      const rlRes = await project.put(pathname, rlPayload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Abap-Auth-Ts': sigRl.ts,
          'X-Abap-Auth-Sig': sigRl.sig,
        },
        validateStatus: () => true,
      });
      expect(rlRes.status).toBe(429);
      expect(rlRes.data.errorCode).toBe('daily_flush_limit');

      // 503 Kill-switch disabled
      await setImsConfig('abap.workspace.enabled', 'false');
      const sigGetDisabled = signServiceRequest(TEST_API_KEY, 'GET', pathname, '');
      const disabledRes = await project.get(pathname, {
        headers: { 'X-Abap-Auth-Ts': sigGetDisabled.ts, 'X-Abap-Auth-Sig': sigGetDisabled.sig },
        validateStatus: () => true,
      });
      expect(disabledRes.status).toBe(503);
      expect(disabledRes.data).toMatchObject({ ok: false, errorCode: 'disabled', ephemeralFallback: true });
    });
  });
});
