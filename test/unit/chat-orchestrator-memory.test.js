import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import cds from '@sap/cds';

const streamMock = vi.fn();
vi.mock('@sap-ai-sdk/orchestration', () => ({
  OrchestrationClient: class {
    stream(...args) { return streamMock(...args); }
  },
}));

const {
  buildToolRegistry,
  toolsForContext,
  dispatchTool,
  streamChat,
  buildManageDeveloperMemoryTool,
} = await import('../../srv/lib/chat-orchestrator.js');
const { reconcileCreateMemory } = await import('../../srv/lib/memory/memory-reconciler.js');
const { saveUserMemorySettings, listActiveMemories } = await import('../../srv/lib/memory/memory-store.js');

const project = cds.test('serve', '--project', '.', '--in-memory');
const SETTINGS_ID = '00000000-0000-0000-0000-00000000c8a7';

function fakeRes() {
  const chunks = [];
  return {
    chunks,
    write(s) { chunks.push(String(s)); },
    end() { this.ended = true; },
    parseEvents() {
      return chunks
        .join('')
        .split('\n\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6)));
    },
  };
}

function makeResponse(chunks, toolCalls = null) {
  return {
    stream: (async function* () {
      for (const c of chunks) yield c;
    })(),
    getToolCalls: () => toolCalls,
  };
}

describe('Joule Memory Tool & Orchestrator SSE Protocol (#3476, PR 2)', () => {
  let aliceDbId;
  const alice = new cds.User({
    id: 'I920001',
    roles: ['authenticated-user'],
    attr: { email: 'alice-orch@example.test', given_name: 'Alice', family_name: 'Orch' },
  });

  beforeAll(async () => {
    await project;
  });

  beforeEach(async () => {
    streamMock.mockReset();
    const { Users, DeveloperMemories, DeveloperMemorySettings, ChatSettings } = cds.entities('com.sap.developers.ims');
    await DELETE.from(DeveloperMemories);
    await DELETE.from(DeveloperMemorySettings);
    await DELETE.from(Users);

    aliceDbId = cds.utils.uuid();
    await INSERT.into(Users).entries({
      ID: aliceDbId,
      uuid: cds.utils.uuid(),
      sapId: 'I920001',
      email: 'alice-orch@example.test',
      firstName: 'Alice',
      lastName: 'Orch',
    });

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

  describe('buildToolRegistry gating & dynamic mode schema', () => {
    const findMemTool = (tools) => tools.find((t) => t.function?.name === 'manage_developer_memory');

    it('registers manage_developer_memory ONLY on learner surfaces with memoryEnabled=true and authenticated user', () => {
      // Missing user (backward-compatible default) -> NOT registered
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true } }))).toBeUndefined();

      // Anonymous user -> NOT registered
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, user: { id: 'anonymous' } }))).toBeUndefined();

      // Flag off -> NOT registered
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: false }, user: alice }))).toBeUndefined();

      // Admin page surface -> NOT registered (whether isAdmin role is true or false)
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, pageContext: { kind: 'admin' }, isAdmin: true, user: alice }))).toBeUndefined();
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, pageContext: { kind: 'admin' }, isAdmin: false, user: alice }))).toBeUndefined();

      // Admin-role user on a learner page (#3501) -> IS registered (surface-gated, not role-gated)
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, pageContext: { kind: 'tutorial' }, isAdmin: true, user: alice }))).toBeDefined();
      expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, pageContext: { kind: 'generic' }, isAdmin: true, user: alice }))).toBeDefined();

      // Excluded pageKinds -> NOT registered
      for (const kind of ['devtoberfest', 'advocates', 'puzzle']) {
        expect(findMemTool(buildToolRegistry({ settings: { memoryEnabled: true }, pageContext: { kind }, user: alice }))).toBeUndefined();
      }

      // Standard learner surface + authenticated user -> registered with explicit-only mode by default
      const learnerTools = buildToolRegistry({
        settings: { memoryEnabled: true, memoryImplicitCaptureEnabled: true },
        pageContext: { kind: 'tutorial' },
        isAdmin: false,
        user: alice,
        userMemoryState: { memoryEnabled: true, autoCaptureEnabled: false },
      });
      const tool = findMemTool(learnerTools);
      expect(tool).toBeDefined();
      expect(tool.function.parameters.properties.operations.items.properties.mode.enum).toEqual(['explicit']);
    });

    it('exposes implicit mode in schema ONLY when BOTH platform and user opt-in are enabled', () => {
      const optedIn = buildToolRegistry({
        settings: { memoryEnabled: true, memoryImplicitCaptureEnabled: true },
        pageContext: { kind: 'generic' },
        user: alice,
        userMemoryState: { memoryEnabled: true, autoCaptureEnabled: true },
      });
      expect(findMemTool(optedIn).function.parameters.properties.operations.items.properties.mode.enum)
        .toEqual(['explicit', 'implicit']);

      const killed = buildToolRegistry({
        settings: { memoryEnabled: true, memoryImplicitCaptureEnabled: false },
        pageContext: { kind: 'generic' },
        user: alice,
        userMemoryState: { memoryEnabled: true, autoCaptureEnabled: true },
      });
      expect(findMemTool(killed).function.parameters.properties.operations.items.properties.mode.enum)
        .toEqual(['explicit']);
    });

    it('toolsForContext loads userMemoryState and registers manage_developer_memory for Admin-role users on learner pages (#3501)', async () => {
      await saveUserMemorySettings(aliceDbId, { memoryEnabled: true, autoCaptureEnabled: true });

      const learnerTools = await toolsForContext({
        pageContext: { kind: 'tutorial', slug: 'cap-basics' },
        isAdmin: true,
        user: alice,
      });
      const learnerMemTool = findMemTool(learnerTools);
      expect(learnerMemTool).toBeDefined();
      expect(learnerMemTool.function.parameters.properties.operations.items.properties.mode.enum)
        .toEqual(['explicit', 'implicit']);

      const adminPageTools = await toolsForContext({
        pageContext: { kind: 'admin' },
        isAdmin: true,
        user: alice,
      });
      expect(findMemTool(adminPageTools)).toBeUndefined();
    });
  });

  describe('dispatchTool(manage_developer_memory) enforcement', () => {
    it('rejects mode=implicit with implicit_opt_in_required unless user opted in', async () => {
      const res = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'create', category: 'tech_stack', content: 'Uses CAP with Node.js', mode: 'implicit' }],
      }, alice);

      expect(res.status).toBe('implicit_opt_in_required');
      expect(res.applied).toEqual([]);
      expect(await listActiveMemories(aliceDbId)).toHaveLength(0);

      // Opt-in enables implicit capture with source='chat_implicit'
      await saveUserMemorySettings(aliceDbId, { memoryEnabled: true, autoCaptureEnabled: true });
      const ok = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'create', category: 'tech_stack', content: 'Uses CAP with Node.js', mode: 'implicit' }],
      }, alice);
      expect(ok.status).toBe('applied');
      expect(ok.applied).toHaveLength(1);
      const rows = await listActiveMemories(aliceDbId);
      expect(rows).toHaveLength(1);
      expect(rows[0].source).toBe('chat_implicit');
    });

    it('rejects omitted or invalid mode on create, update, and delete with invalid_args while keeping list working without mode', async () => {
      const existing = await reconcileCreateMemory({
        userId: aliceDbId,
        category: 'tech_stack',
        content: 'Uses CAP with Node.js',
        source: 'chat_explicit',
      });
      const memoryRefMap = new Map([['m1', existing.memory.ID]]);

      const createMissing = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'create', category: 'tech_stack', content: 'Uses ABAP Cloud' }],
      }, alice);
      expect(createMissing.status).toBe('invalid_args');
      expect(createMissing.applied).toEqual([]);

      const updateMissing = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'update', memoryRef: 'm1', content: 'Uses CAP with Java' }],
      }, alice, { memoryRefMap });
      expect(updateMissing.status).toBe('invalid_args');
      expect(updateMissing.applied).toEqual([]);

      const deleteMissing = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'delete', memoryRef: 'm1' }],
      }, alice, { memoryRefMap });
      expect(deleteMissing.status).toBe('invalid_args');
      expect(deleteMissing.applied).toEqual([]);

      const badMode = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'create', category: 'tech_stack', content: 'Uses ABAP Cloud', mode: 'auto' }],
      }, alice);
      expect(badMode.status).toBe('invalid_args');

      // Storage was untouched (still only the original 1 item)
      const listed = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'list' }],
      }, alice);
      expect(listed.status).toBe('ok');
      expect(listed.results[0].items).toHaveLength(1);
      expect(listed.results[0].items[0].content).toBe('Uses CAP with Node.js');
    });

    it('returns paused_by_user on writes AND list without disclosing or mutating memories when user paused memory', async () => {
      await reconcileCreateMemory({
        userId: aliceDbId,
        category: 'tech_stack',
        content: 'Existing private preference',
        source: 'chat_explicit',
      });
      await saveUserMemorySettings(aliceDbId, { memoryEnabled: false, autoCaptureEnabled: true });

      const writeRes = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'create', category: 'tech_stack', content: 'Uses ABAP Cloud', mode: 'explicit' }],
      }, alice);
      expect(writeRes.status).toBe('paused_by_user');
      expect(writeRes.applied).toEqual([]);

      const listRes = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'list' }],
      }, alice);
      expect(listRes.status).toBe('paused_by_user');
      expect(listRes.results[0].items).toBeUndefined();
      expect(JSON.stringify(listRes)).not.toContain('Existing private preference');

      // Existing row untouched, no new row created
      expect(await listActiveMemories(aliceDbId)).toHaveLength(1);
    });

    it('resolves short refs (m1) for single-turn update and delete', async () => {
      const created = await reconcileCreateMemory({
        userId: aliceDbId,
        category: 'environment_tooling',
        content: 'Uses VS Code on Windows',
        source: 'chat_explicit',
      });
      const memoryRefMap = new Map([['m1', created.memory.ID]]);

      const upd = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'update', memoryRef: 'm1', content: 'Uses VS Code on macOS', mode: 'explicit' }],
      }, alice, { memoryRefMap });
      expect(upd.status).toBe('applied');
      expect(upd.applied).toEqual([{
        memoryId: created.memory.ID,
        revision: 2,
        action: 'updated',
        category: 'environment_tooling',
        content: 'Uses VS Code on macOS',
      }]);

      const del = await dispatchTool('manage_developer_memory', {
        operations: [{ action: 'delete', memoryRef: 'm1', mode: 'explicit' }],
      }, alice, { memoryRefMap });
      expect(del.status).toBe('applied');
      expect(del.applied[0]).toMatchObject({
        memoryId: created.memory.ID,
        revision: 3,
        action: 'deleted',
      });
      expect(await listActiveMemories(aliceDbId)).toHaveLength(0);
    });
  });

  describe('streamChat SSE protocol', () => {
    it('suppresses generic tool chip and emits memory-event for undoable mutations using memoryRefMap', async () => {
      const existing = await reconcileCreateMemory({
        userId: aliceDbId,
        category: 'tech_stack',
        content: 'Uses CAP with JavaScript',
        source: 'chat_explicit',
      });
      const memoryRefMap = new Map([['m1', existing.memory.ID]]);
      const tools = [buildManageDeveloperMemoryTool({ allowImplicit: false })];

      streamMock.mockReturnValueOnce(makeResponse(
        [],
        [{
          id: 'tc-mem-1',
          function: {
            name: 'manage_developer_memory',
            arguments: JSON.stringify({
              operations: [
                { action: 'update', memoryRef: 'm1', content: 'Uses CAP with TypeScript', mode: 'explicit' },
              ],
            }),
          },
        }],
      ));
      streamMock.mockReturnValueOnce(makeResponse([{ getDeltaContent: () => 'Got it, updated!' }]));

      const res = fakeRes();
      await streamChat({
        res,
        system: 'sys',
        messages: [{ role: 'user', content: 'Switch my CAP language to TypeScript' }],
        deploymentId: 'd1',
        tools,
        user: alice,
        memoryRefMap,
      });

      const events = res.parseEvents();
      // Must NOT emit a generic { type: 'tool' } chip for manage_developer_memory
      expect(events.some((e) => e.type === 'tool' && e.name === 'manage_developer_memory')).toBe(false);
      // Must emit { type: 'memory-event', events: [...] }
      const memEvt = events.find((e) => e.type === 'memory-event');
      expect(memEvt).toBeDefined();
      expect(memEvt.events).toEqual([{
        memoryId: existing.memory.ID,
        revision: 2,
        action: 'updated',
        category: 'tech_stack',
        content: 'Uses CAP with TypeScript',
      }]);
      expect(events.some((e) => e.type === 'done')).toBe(true);
    });

    it('does NOT emit memory-event for skipped duplicates or non-undoable collision merges', async () => {
      const mA = await reconcileCreateMemory({ userId: aliceDbId, category: 'tech_stack', content: 'Uses SAP HANA Cloud', source: 'chat_explicit' });
      const mB = await reconcileCreateMemory({ userId: aliceDbId, category: 'tech_stack', content: 'Uses PostgreSQL locally', source: 'chat_explicit' });
      const memoryRefMap = new Map([['m1', mA.memory.ID], ['m2', mB.memory.ID]]);
      const tools = [buildManageDeveloperMemoryTool({ allowImplicit: false })];

      streamMock.mockReturnValueOnce(makeResponse(
        [],
        [{
          id: 'tc-mem-2',
          function: {
            name: 'manage_developer_memory',
            arguments: JSON.stringify({
              operations: [
                // Duplicate create -> skipped (undoable: false)
                { action: 'create', category: 'tech_stack', content: 'Uses SAP HANA Cloud', mode: 'explicit' },
                // Collision merge update (m2 -> exact hash of m1) -> undoable: false
                { action: 'update', memoryRef: 'm2', content: 'Uses SAP HANA Cloud', mode: 'explicit' },
              ],
            }),
          },
        }],
      ));
      streamMock.mockReturnValueOnce(makeResponse([{ getDeltaContent: () => 'Already noted!' }]));

      const res = fakeRes();
      await streamChat({
        res,
        system: 'sys',
        messages: [{ role: 'user', content: 'Remember HANA Cloud' }],
        deploymentId: 'd1',
        tools,
        user: alice,
        memoryRefMap,
      });

      const events = res.parseEvents();
      expect(events.some((e) => e.type === 'memory-event')).toBe(false);
      expect(events.some((e) => e.type === 'tool')).toBe(false);
    });

    it('emits zero-leak memory-blocked SSE frame when guardrails reject a secret', async () => {
      const syntheticPat = ['pat_', 'deadbeef_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd'].join('');
      const tools = [buildManageDeveloperMemoryTool({ allowImplicit: false })];

      streamMock.mockReturnValueOnce(makeResponse(
        [],
        [{
          id: 'tc-mem-block',
          function: {
            name: 'manage_developer_memory',
            arguments: JSON.stringify({
              operations: [
                { action: 'create', category: 'environment_tooling', content: `Uses token ${syntheticPat}`, mode: 'explicit' },
              ],
            }),
          },
        }],
      ));
      streamMock.mockReturnValueOnce(makeResponse([{ getDeltaContent: () => 'I cannot store credentials.' }]));

      const res = fakeRes();
      await streamChat({
        res,
        system: 'sys',
        messages: [{ role: 'user', content: 'Remember my token' }],
        deploymentId: 'd1',
        tools,
        user: alice,
      });

      const rawOutput = res.chunks.join('');
      expect(rawOutput).not.toContain(syntheticPat);

      const events = res.parseEvents();
      expect(events.some((e) => e.type === 'memory-event')).toBe(false);
      const blockedEvt = events.find((e) => e.type === 'memory-blocked');
      expect(blockedEvt).toBeDefined();
      expect(blockedEvt.items).toHaveLength(1);
      expect(blockedEvt.items[0].reasonCode).toBe('secret_detected');
      expect(blockedEvt.items[0].message).toMatch(/credential|secret|token/i);
    });
  });
});
