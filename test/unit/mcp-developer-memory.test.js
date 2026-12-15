import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import cds from '@sap/cds';
import * as mcpDev from '../../srv/lib/mcp-developer-tools.js';

const project = cds.test('serve', '--project', '.', '--in-memory');
const SETTINGS_ID = '00000000-0000-0000-0000-00000000c8a7';

describe('Dual-Surface Authenticated MCP Parity for Joule Memory (#3476, PR 2)', () => {
  let devSrv;
  let adminSrv;

  const ALICE_SAPID = 'I930001';
  const BOB_SAPID = 'I930002';

  const asUser = (sapId, roles = ['authenticated-user'], extra = {}) =>
    new cds.User({
      id: sapId,
      roles,
      attr: { email: `${sapId.toLowerCase()}@example.test`, given_name: sapId },
      ...extra,
    });

  const sendAs = (srv, user, event, data) => srv.tx({ user }, (tx) => tx.send(event, data));

  beforeAll(async () => {
    await project;
    devSrv = await cds.connect.to('DeveloperService');
    adminSrv = await cds.connect.to('AdminService');
  });

  beforeEach(async () => {
    const { Users, DeveloperMemories, DeveloperMemorySettings, ChatSettings } = cds.entities('com.sap.developers.ims');
    await DELETE.from(DeveloperMemories);
    await DELETE.from(DeveloperMemorySettings);
    await DELETE.from(Users);

    await INSERT.into(Users).entries([
      { ID: 'mcp-alice-id', uuid: cds.utils.uuid(), sapId: ALICE_SAPID, email: 'i930001@example.test', firstName: 'Alice' },
      { ID: 'mcp-bob-id', uuid: cds.utils.uuid(), sapId: BOB_SAPID, email: 'i930002@example.test', firstName: 'Bob' },
    ]);

    const existing = await SELECT.one.from(ChatSettings);
    const cfg = {
      ID: existing?.ID || SETTINGS_ID,
      enabled: true,
      memoryEnabled: true,
      memoryImplicitCaptureEnabled: true,
      maxMemoriesPerUser: 100,
      memoryTokenBudget: 800,
    };
    if (existing) {
      await UPDATE(ChatSettings).where({ ID: existing.ID }).set(cfg);
    } else {
      await INSERT.into(ChatSettings).entries(cfg);
    }
  });

  describe('/mcp-pat/api (DeveloperService) — get_my_memories & manage_my_memories', () => {
    it('supports full create/read/filter/update/delete/clear_all lifecycle with source=mcp and cross-user isolation', async () => {
      const alice = asUser(ALICE_SAPID);
      const bob = asUser(BOB_SAPID);

      // Create via MCP
      const created = await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'create',
        category: 'tech_stack',
        content: 'Develops CAP TypeScript microservices on BTP',
      });
      expect(created.status).toBe('applied');
      expect(created.action).toBe('created');
      expect(created.memory.source).toBe('mcp');
      const memId = created.memory.ID;

      // Second item in another category
      await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'create',
        category: 'environment_tooling',
        content: 'Uses VS Code and Dev Containers on macOS',
      });

      // Read all + category filter
      const all = await sendAs(devSrv, alice, 'get_my_memories', {});
      expect(all.featureEnabled).toBe(true);
      expect(all.count).toBe(2);
      expect(all.items.map((i) => i.source)).toEqual(['mcp', 'mcp']);

      const filtered = await sendAs(devSrv, alice, 'get_my_memories', { category: 'tech_stack' });
      expect(filtered.count).toBe(1);
      expect(filtered.items[0].ID).toBe(memId);

      // Invalid category rejects with 400
      await expect(
        sendAs(devSrv, alice, 'get_my_memories', { category: 'bogus_cat' }),
      ).rejects.toThrow(/category/i);

      // Bob sees 0 memories & cannot update/delete Alice's row
      const bobProfile = await sendAs(devSrv, bob, 'get_my_memories', {});
      expect(bobProfile.count).toBe(0);
      await expect(
        sendAs(devSrv, bob, 'manage_my_memories', { action: 'update', memoryId: memId, content: 'Hijacked' }),
      ).rejects.toThrow(/not found/i);
      await expect(
        sendAs(devSrv, bob, 'manage_my_memories', { action: 'delete', memoryId: memId }),
      ).rejects.toThrow(/not found/i);

      // Guardrails block synthetic secrets
      const fakeGhToken = ['ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join('');
      const blocked = await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'create',
        category: 'environment_tooling',
        content: `My token is ${fakeGhToken}`,
      });
      expect(blocked.status).toBe('blocked');
      expect(blocked.reasonCode).toBe('secret_detected');
      expect(blocked.memory).toBeNull();

      // Update + Delete + Clear All
      const updated = await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'update',
        memoryId: memId,
        content: 'Develops CAP Node.js and HANA Cloud services',
      });
      expect(updated.status).toBe('applied');
      expect(updated.memory.revision).toBe(2);

      const deleted = await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'delete',
        memoryId: memId,
      });
      expect(deleted.status).toBe('applied');
      expect(deleted.action).toBe('deleted');

      const cleared = await sendAs(devSrv, alice, 'manage_my_memories', { action: 'clear_all' });
      expect(cleared.status).toBe('applied');
      expect(cleared.deletedCount).toBe(2); // 1 active + 1 soft-deleted
    });

    it('rejects create/update/delete with 503 when ChatSettings.memoryEnabled is false while allowing reads and clear_all erasure', async () => {
      const alice = asUser(ALICE_SAPID);
      // Seed a memory while enabled
      const seeded = await sendAs(devSrv, alice, 'manage_my_memories', {
        action: 'create',
        category: 'tech_stack',
        content: 'Uses CAP and HANA Cloud',
      });
      expect(seeded.status).toBe('applied');

      const { ChatSettings } = cds.entities('com.sap.developers.ims');
      await UPDATE(ChatSettings).set({ memoryEnabled: false });

      const profile = await sendAs(devSrv, alice, 'get_my_memories', {});
      expect(profile.featureEnabled).toBe(false);
      expect(profile.count).toBe(1);

      await expect(
        sendAs(devSrv, alice, 'manage_my_memories', {
          action: 'create',
          category: 'tech_stack',
          content: 'Uses CAP',
        }),
      ).rejects.toMatchObject({ code: 503 });

      await expect(
        sendAs(devSrv, alice, 'manage_my_memories', {
          action: 'update',
          memoryId: seeded.memory.ID,
          content: 'Updated content',
        }),
      ).rejects.toMatchObject({ code: 503 });

      await expect(
        sendAs(devSrv, alice, 'manage_my_memories', {
          action: 'delete',
          memoryId: seeded.memory.ID,
        }),
      ).rejects.toMatchObject({ code: 503 });

      // clear_all stays open when memoryEnabled === false (data-erasure right)
      const cleared = await sendAs(devSrv, alice, 'manage_my_memories', { action: 'clear_all' });
      expect(cleared.status).toBe('applied');
      expect(cleared.action).toBe('cleared_all');
      expect(cleared.deletedCount).toBe(1);

      const afterClear = await sendAs(devSrv, alice, 'get_my_memories', {});
      expect(afterClear.count).toBe(0);
    });

    it('getMyMemories fails loudly when DeveloperMemories entity is missing from CDS model', async () => {
      const { getMyMemories } = await import('../../packages/mcp/mcp-progress-store.js');
      const strippedIms = { ...cds.entities('com.sap.developers.ims') };
      delete strippedIms.DeveloperMemories;
      const origDesc = Object.getOwnPropertyDescriptor(cds, 'entities');
      Object.defineProperty(cds, 'entities', {
        configurable: true,
        writable: true,
        value: () => strippedIms,
      });
      try {
        await expect(getMyMemories(asUser(ALICE_SAPID))).rejects.toThrow(/DeveloperMemories entity is not available/);
      } finally {
        if (origDesc) Object.defineProperty(cds, 'entities', origDesc);
        else delete cds.entities;
      }
    });

    it('enforces PAT write scope (assertPatWriteScope): read-only PAT -> 403, write PAT -> allowed', async () => {
      const readOnlyPat = {
        id: ALICE_SAPID,
        tokenSource: 'pat',
        is: (role) => role === 'authenticated-user' || role === 'pat-read',
        attr: {},
      };
      let rejected = null;
      const mockReq = {
        data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
        user: readOnlyPat,
        reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        _: { service: devSrv },
      };
      await mcpDev.handleManageMyMemories(mockReq);
      expect(rejected).toEqual({ code: 403, msg: 'this token lacks write scope' });

      const writePat = {
        id: ALICE_SAPID,
        tokenSource: 'pat',
        is: (role) => role === 'authenticated-user' || role === 'pat-write',
        attr: {},
      };
      let writeRejected = null;
      const executor = vi.fn(async () => ({ status: 'applied', action: 'created' }));
      const writeReq = {
        data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
        user: writePat,
        reject: (code, msg) => { writeRejected = { code, msg }; return undefined; },
      };
      const out = await mcpDev.handleManageMyMemories(writeReq, executor);
      expect(writeRejected).toBeNull();
      expect(executor).toHaveBeenCalledTimes(1);
      expect(out.status).toBe('applied');
    });

    it('rejects anonymous HTTP callers with 401 on both get_my_memories and manage_my_memories', async () => {
      await expect(project.get('/api/get_my_memories()')).rejects.toMatchObject({ response: { status: 401 } });
      await expect(
        project.post('/api/manage_my_memories', { action: 'create', category: 'tech_stack', content: 'Uses CAP' }),
      ).rejects.toMatchObject({ response: { status: 401 } });
    });
  });

  describe('InternalWrite write-forward contract (manageDeveloperMemoryFor & srv-mcp)', () => {
    it('blocks non-InternalWrite callers with 403 and executes attributed writes for InternalWrite CC callers', async () => {
      const regularUser = asUser(ALICE_SAPID, ['authenticated-user']);
      await expect(
        sendAs(devSrv, regularUser, 'manageDeveloperMemoryFor', {
          actingSapId: ALICE_SAPID,
          action: 'create',
          category: 'tech_stack',
          content: 'Forged write attempt',
        }),
      ).rejects.toMatchObject({ code: 403 });

      const ccCaller = new cds.User({ id: 'srv-mcp-cc', roles: ['InternalWrite'] });
      const res = await sendAs(devSrv, ccCaller, 'manageDeveloperMemoryFor', {
        actingSapId: ALICE_SAPID,
        action: 'create',
        category: 'learning_goals',
        content: 'Building SAP AI Core RAG agents',
      });
      expect(res.status).toBe('applied');
      expect(res.memory.source).toBe('mcp');

      // Attributed to Alice, NOT Bob
      const aliceMem = await sendAs(devSrv, asUser(ALICE_SAPID), 'get_my_memories', {});
      expect(aliceMem.count).toBe(1);
      expect(aliceMem.items[0].content).toBe('Building SAP AI Core RAG agents');
      const bobMem = await sendAs(devSrv, asUser(BOB_SAPID), 'get_my_memories', {});
      expect(bobMem.count).toBe(0);
    });

    it('srv-mcp CDS model declares get_my_memories, manage_my_memories, and MainDeveloperService.manageDeveloperMemoryFor', async () => {
      const mcpCsn = await cds.load(['srv-mcp/developer-service-mcp.cds', 'srv-mcp/main-developer-service.cds']);
      expect(mcpCsn.definitions['DeveloperService.get_my_memories']).toBeDefined();
      expect(mcpCsn.definitions['DeveloperService.manage_my_memories']).toBeDefined();
      expect(mcpCsn.definitions['MainDeveloperService.manageDeveloperMemoryFor']).toBeDefined();
      expect(mcpCsn.definitions['MainDeveloperService.manageDeveloperMemoryFor']['@requires']).toBe('InternalWrite');
    });

    it('srv-mcp manage_my_memories handler forwards to MainDeveloperService.manageDeveloperMemoryFor and degrades gracefully to 503', async () => {
      const { default: McpDeveloperService } = await import('../../srv-mcp/developer-service.js');
      const handlers = {};
      const fakeSvc = Object.create(McpDeveloperService.prototype);
      fakeSvc.before = () => {};
      fakeSvc.on = (ev, fn) => { handlers[ev] = fn; };
      const origSuperInit = cds.ApplicationService.prototype.init;
      cds.ApplicationService.prototype.init = async () => {};
      try {
        await fakeSvc.init();
      } finally {
        cds.ApplicationService.prototype.init = origSuperInit;
      }

      expect(typeof handlers.get_my_memories).toBe('function');
      expect(typeof handlers.manage_my_memories).toBe('function');

      const mockSend = vi.fn().mockResolvedValue({
        status: 'applied',
        action: 'created',
        undoable: true,
        memory: { ID: 'mem-1', category: 'tech_stack', content: 'Uses CAP', source: 'mcp', revision: 1 },
      });
      const connectSpy = vi.spyOn(cds.connect, 'to').mockResolvedValueOnce({ send: mockSend });
      try {
        let rejected = null;
        const req = {
          data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
          user: asUser(ALICE_SAPID),
          reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        };
        const out = await handlers.manage_my_memories(req);
        expect(rejected).toBeNull();
        expect(out.status).toBe('applied');
        expect(mockSend).toHaveBeenCalledWith('manageDeveloperMemoryFor', expect.objectContaining({
          actingSapId: ALICE_SAPID,
          action: 'create',
          category: 'tech_stack',
          content: 'Uses CAP',
        }));
      } finally {
        connectSpy.mockRestore();
      }

      // Remote unreachable -> graceful 503
      const failSpy = vi.spyOn(cds.connect, 'to').mockRejectedValueOnce(new Error('ECONNREFUSED'));
      try {
        let rejected = null;
        const req = {
          data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
          user: asUser(ALICE_SAPID),
          reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        };
        await handlers.manage_my_memories(req);
        expect(rejected).toEqual({ code: 503, msg: 'memory service temporarily unavailable' });
      } finally {
        failSpy.mockRestore();
      }

      // Structured OData JSON 404 application error -> relayed as 404
      const app404 = Object.assign(new Error('Request failed'), {
        status: 404,
        reason: {
          response: {
            status: 404,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            data: { error: { code: '404', message: 'Memory not found' } },
          },
        },
      });
      const app404Spy = vi.spyOn(cds.connect, 'to').mockResolvedValueOnce({ send: vi.fn().mockRejectedValue(app404) });
      try {
        let rejected = null;
        const req = {
          data: { action: 'delete', memoryId: '00000000-0000-0000-0000-000000000001' },
          user: asUser(ALICE_SAPID),
          reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        };
        await handlers.manage_my_memories(req);
        expect(rejected).toEqual({ code: 404, msg: 'Memory not found' });
      } finally {
        app404Spy.mockRestore();
      }

      // Raw transport / destination HTML 404 -> degraded to graceful 503 (never leaked as app 404)
      const html404 = Object.assign(new Error('404 Not Found'), {
        status: 404,
        reason: {
          response: {
            status: 404,
            headers: { 'content-type': 'text/html' },
            data: '<html><body>404 Not Found</body></html>',
          },
        },
      });
      const html404Spy = vi.spyOn(cds.connect, 'to').mockResolvedValueOnce({ send: vi.fn().mockRejectedValue(html404) });
      try {
        let rejected = null;
        const req = {
          data: { action: 'delete', memoryId: '00000000-0000-0000-0000-000000000001' },
          user: asUser(ALICE_SAPID),
          reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        };
        await handlers.manage_my_memories(req);
        expect(rejected).toEqual({ code: 503, msg: 'memory service temporarily unavailable' });
      } finally {
        html404Spy.mockRestore();
      }

      // clear_all bypasses srv-mcp ChatSettings.memoryEnabled=false pre-check
      const { ChatSettings } = cds.entities('com.sap.developers.ims');
      await UPDATE(ChatSettings).set({ memoryEnabled: false });
      const clearSend = vi.fn().mockResolvedValue({ status: 'applied', action: 'cleared_all', deletedCount: 2 });
      const clearSpy = vi.spyOn(cds.connect, 'to').mockResolvedValueOnce({ send: clearSend });
      try {
        let rejected = null;
        const req = {
          data: { action: 'clear_all' },
          user: asUser(ALICE_SAPID),
          reject: (code, msg) => { rejected = { code, msg }; return undefined; },
        };
        const out = await handlers.manage_my_memories(req);
        expect(rejected).toBeNull();
        expect(out.deletedCount).toBe(2);
        expect(clearSend).toHaveBeenCalledWith('manageDeveloperMemoryFor', expect.objectContaining({
          actingSapId: ALICE_SAPID,
          action: 'clear_all',
        }));
      } finally {
        clearSpy.mockRestore();
        await UPDATE(ChatSettings).set({ memoryEnabled: true });
      }

      // PROVIDER_PRINCIPAL_MODE = capture | strict forwards actingOwnerId + actorToken (and 403s when absent)
      const prevMode = process.env.PROVIDER_PRINCIPAL_MODE;
      for (const mode of ['capture', 'strict']) {
        process.env.PROVIDER_PRINCIPAL_MODE = mode;
        const syntheticJwt = ['header', 'payload', 'sig'].join('.');
        const fwdSend = vi.fn().mockResolvedValue({ status: 'applied', action: 'created' });
        const fwdSpy = vi.spyOn(cds.connect, 'to').mockResolvedValueOnce({ send: fwdSend });
        try {
          let rejected = null;
          const verifiedUser = asUser(ALICE_SAPID, ['authenticated-user'], {
            attr: { email: 'i930001@example.test', dbUserId: 'mcp-alice-id' },
            authInfo: { token: { jwt: syntheticJwt } },
          });
          const req = {
            data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
            user: verifiedUser,
            reject: (code, msg) => { rejected = { code, msg }; return undefined; },
          };
          const out = await handlers.manage_my_memories(req);
          expect(rejected).toBeNull();
          expect(out.status).toBe('applied');
          expect(fwdSend).toHaveBeenCalledWith('manageDeveloperMemoryFor', expect.objectContaining({
            actingOwnerId: 'mcp-alice-id',
            actorToken: syntheticJwt,
            action: 'create',
          }));

          // Missing actorToken -> 403
          let missingRejected = null;
          const missingReq = {
            data: { action: 'create', category: 'tech_stack', content: 'Uses CAP' },
            user: asUser(ALICE_SAPID, ['authenticated-user'], { attr: { dbUserId: 'mcp-alice-id' } }),
            reject: (code, msg) => { missingRejected = { code, msg }; return undefined; },
          };
          await handlers.manage_my_memories(missingReq);
          expect(missingRejected).toEqual({ code: 403, msg: 'Verified actor required.' });
        } finally {
          fwdSpy.mockRestore();
        }
      }
      if (prevMode === undefined) delete process.env.PROVIDER_PRINCIPAL_MODE;
      else process.env.PROVIDER_PRINCIPAL_MODE = prevMode;
    });

    it('AdminService.ChatSettings persists Joule Memory settings and validates numeric bounds', async () => {
      const admin = new cds.User.Privileged();
      await adminSrv.tx({ user: admin }, (tx) =>
        tx.run(
          UPDATE('AdminService.ChatSettings')
            .set({
              memoryEnabled: true,
              memoryImplicitCaptureEnabled: false,
              maxMemoriesPerUser: 150,
              memoryTokenBudget: 1200,
            })
            .where({ ID: SETTINGS_ID }),
        ),
      );
      const row = await adminSrv.tx({ user: admin }, (tx) =>
        tx.run(SELECT.one.from('AdminService.ChatSettings').where({ ID: SETTINGS_ID })),
      );
      expect(row.memoryEnabled).toBe(true);
      expect(row.memoryImplicitCaptureEnabled).toBe(false);
      expect(row.maxMemoriesPerUser).toBe(150);
      expect(row.memoryTokenBudget).toBe(1200);

      await expect(
        adminSrv.tx({ user: admin }, (tx) =>
          tx.run(UPDATE('AdminService.ChatSettings').set({ maxMemoriesPerUser: 5 }).where({ ID: SETTINGS_ID })),
        ),
      ).rejects.toThrow(/maxMemoriesPerUser/i);

      await expect(
        adminSrv.tx({ user: admin }, (tx) =>
          tx.run(UPDATE('AdminService.ChatSettings').set({ memoryTokenBudget: 5000 }).where({ ID: SETTINGS_ID })),
        ),
      ).rejects.toThrow(/memoryTokenBudget/i);
    });
  });
});
