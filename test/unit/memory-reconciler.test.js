import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import cds from '@sap/cds';
import {
  reconcileCreateMemory,
  reconcileUpdateMemory,
  deleteDeveloperMemoryRecord,
  undoDeveloperMemoryChange,
  _resetMemoryReconcilerCacheForTest,
} from '../../srv/lib/memory/memory-reconciler.js';
import {
  getUserMemorySettings,
  saveUserMemorySettings,
  listActiveMemories,
  clearAllMemoriesForUser,
  buildMemoriesExport,
} from '../../srv/lib/memory/memory-store.js';
import { _resetKgLinkerCacheForTest } from '../../srv/lib/memory/memory-kg-linker.js';

describe('memory-reconciler & memory-store (#3476)', () => {
  let userAId;
  let userBId;
  let capConceptId;
  let abapConceptId;

  beforeAll(async () => {
    await cds.deploy(['db/schema.cds', 'db/knowledge-graph.cds', 'db/developer-memory.cds', 'db/naming.cds']).to('sqlite::memory:');
  });

  beforeEach(async () => {
    _resetKgLinkerCacheForTest();
    _resetMemoryReconcilerCacheForTest();
    const {
      Users, DeveloperMemories, DeveloperMemorySettings,
      Concepts, ConceptAliases, NamingEntries, NamingTermMappings,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(DeveloperMemories);
    await DELETE.from(DeveloperMemorySettings);
    await DELETE.from(ConceptAliases);
    await DELETE.from(Concepts);
    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);
    await DELETE.from(Users);

    userAId = cds.utils.uuid();
    userBId = cds.utils.uuid();
    await INSERT.into(Users).entries([
      { ID: userAId, uuid: userAId, sapId: 'user-a', email: 'a@example.test', displayName: 'Alice' },
      { ID: userBId, uuid: userBId, sapId: 'user-b', email: 'b@example.test', displayName: 'Bob' },
    ]);

    capConceptId = cds.utils.uuid();
    abapConceptId = cds.utils.uuid();
    await INSERT.into(Concepts).entries([
      { ID: capConceptId, slug: 'cap', name: 'SAP Cloud Application Programming Model', status: 'ACTIVE' },
      { ID: abapConceptId, slug: 'abap-cloud', name: 'ABAP Cloud', status: 'ACTIVE' },
    ]);
    await INSERT.into(ConceptAliases).entries([
      { ID: cds.utils.uuid(), concept_ID: capConceptId, alias: 'CAP', aliasLower: 'cap', source: 'SEED' },
    ]);

    const namingEntryId = cds.utils.uuid();
    await INSERT.into(NamingEntries).entries({
      ID: namingEntryId,
      requestId: '99999',
      slug: 'sap-integration-suite',
      canonicalName: 'SAP Integration Suite',
      nameType: 'Product',
    });
    await INSERT.into(NamingTermMappings).entries({
      ID: cds.utils.uuid(),
      entry_ID: namingEntryId,
      term: 'SAP CPI',
      termLower: 'sap cpi',
      kind: 'DEPRECATED_NAME',
      replacementText: 'SAP Integration Suite',
      confidence: 'HIGH',
    });
  });

  it('creates atomic memory, links KG concept via alias, and skips exact/near/naming duplicates', async () => {
    const first = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Primarily develops with CAP in TypeScript',
      source: 'chat_explicit',
    });
    expect(first.ok).toBe(true);
    expect(first.action).toBe('created');
    expect(first.memory.revision).toBe(1);
    expect(first.memory.conceptSlug).toBe('cap');

    // Exact duplicate (reordered words) -> SKIP
    const exactDup = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Develops primarily with TypeScript and CAP',
      source: 'manual',
    });
    expect(exactDup.ok).toBe(true);
    expect(exactDup.action).toBe('skipped');
    expect(exactDup.reason).toBe('duplicate');

    // SAP Naming Center canonical dedupe: "SAP CPI" vs "SAP Integration Suite"
    const cpi = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Builds flows with SAP CPI',
      source: 'manual',
    });
    expect(cpi.action).toBe('created');

    const intSuite = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Builds flows with SAP Integration Suite',
      source: 'chat_explicit',
    });
    expect(intSuite.ok).toBe(true);
    expect(intSuite.action).toBe('skipped');
  });

  it('enforces maxMemories cap per user without affecting other users', async () => {
    for (let i = 1; i <= 3; i++) {
      const res = await reconcileCreateMemory({
        userId: userAId,
        category: 'learning_goals',
        content: `Learning goal number ${i} on BTP`,
        maxMemories: 3,
      });
      expect(res.ok).toBe(true);
    }
    const overCap = await reconcileCreateMemory({
      userId: userAId,
      category: 'learning_goals',
      content: 'Fourth learning goal exceeds cap',
      maxMemories: 3,
    });
    expect(overCap.ok).toBe(false);
    expect(overCap.status).toBe('limit_reached');

    // User B is unaffected
    const userBCreate = await reconcileCreateMemory({
      userId: userBId,
      category: 'learning_goals',
      content: 'User B goal on ABAP Cloud',
      maxMemories: 3,
    });
    expect(userBCreate.ok).toBe(true);
  });

  it('updates memory with previousContent snapshot, blocks cross-user IDOR, and supports 1-click Undo', async () => {
    const created = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Uses CAP with JavaScript',
      source: 'chat_explicit',
    });
    const memId = created.memory.ID;

    // Cross-user update attempt must fail with not_found
    const idor = await reconcileUpdateMemory({
      userId: userBId,
      memoryId: memId,
      content: 'Tampered content',
    });
    expect(idor.ok).toBe(false);
    expect(idor.status).toBe('not_found');

    // Owner updates fact (JS -> TS + ABAP Cloud)
    const updated = await reconcileUpdateMemory({
      userId: userAId,
      memoryId: memId,
      content: 'Uses ABAP Cloud with RAP',
      source: 'chat_explicit',
    });
    expect(updated.ok).toBe(true);
    expect(updated.memory.revision).toBe(2);
    expect(updated.memory.conceptSlug).toBe('abap-cloud');

    // Stale revision rejected
    const staleUndo = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: memId,
      expectedRevision: 1,
    });
    expect(staleUndo.ok).toBe(false);
    expect(staleUndo.status).toBe('revision_conflict');

    // Valid Undo restores original content & concept
    const undo = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: memId,
      expectedRevision: 2,
    });
    expect(undo.ok).toBe(true);
    expect(undo.revertedAction).toBe('updated');

    const active = await listActiveMemories(userAId);
    expect(active).toHaveLength(1);
    expect(active[0].content).toBe('Uses CAP with JavaScript');
    expect(active[0].conceptSlug).toBe('cap');
  });

  it('supports soft-delete + re-add without unique collision, and Undo of soft-delete & initial create', async () => {
    const c1 = await reconcileCreateMemory({
      userId: userAId,
      category: 'environment_tooling',
      content: 'Uses VS Code on macOS',
    });
    // Undo initial create -> deletes row
    const undoCreate = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: c1.memory.ID,
      expectedRevision: 1,
    });
    expect(undoCreate.ok).toBe(true);
    expect(undoCreate.revertedAction).toBe('created');
    expect(await listActiveMemories(userAId)).toHaveLength(0);

    // Re-create, soft-delete, undo soft-delete
    const c2 = await reconcileCreateMemory({
      userId: userAId,
      category: 'environment_tooling',
      content: 'Uses VS Code on macOS',
    });
    const del = await deleteDeveloperMemoryRecord({
      userId: userAId,
      memoryId: c2.memory.ID,
      hard: false,
    });
    expect(del.ok).toBe(true);
    expect(await listActiveMemories(userAId)).toHaveLength(0);

    const undoDel = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: c2.memory.ID,
      expectedRevision: del.memory.revision,
    });
    expect(undoDel.ok).toBe(true);
    expect(undoDel.revertedAction).toBe('deleted');
    expect(await listActiveMemories(userAId)).toHaveLength(1);

    // Soft-delete again, then re-add identical fact -> must NOT hit unique constraint
    await deleteDeveloperMemoryRecord({ userId: userAId, memoryId: c2.memory.ID, hard: false });
    const reAdd = await reconcileCreateMemory({
      userId: userAId,
      category: 'environment_tooling',
      content: 'Uses VS Code on macOS',
    });
    expect(reAdd.ok).toBe(true);
    expect(reAdd.action).toBe('created');
  });

  it('defaults user settings to memoryEnabled=true and autoCaptureEnabled=false (strict opt-in)', async () => {
    const defaults = await getUserMemorySettings(userAId);
    expect(defaults).toEqual({ memoryEnabled: true, autoCaptureEnabled: false });

    const paused = await saveUserMemorySettings(userAId, { memoryEnabled: false });
    expect(paused).toEqual({ memoryEnabled: false, autoCaptureEnabled: false });

    const optedIn = await saveUserMemorySettings(userAId, { autoCaptureEnabled: true });
    expect(optedIn).toEqual({ memoryEnabled: false, autoCaptureEnabled: true });
  });

  it('exports JSON & Markdown cleanly and clears all memories for a single user only', async () => {
    await reconcileCreateMemory({ userId: userAId, category: 'tech_stack', content: 'Uses CAP in TypeScript' });
    await reconcileCreateMemory({ userId: userBId, category: 'tech_stack', content: 'Uses ABAP Cloud' });

    const items = await listActiveMemories(userAId);
    const profile = { memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, items };
    const jsonExp = buildMemoriesExport(profile, 'json');
    expect(jsonExp.mimeType).toContain('application/json');
    expect(JSON.parse(jsonExp.content).memories).toHaveLength(1);

    const mdExp = buildMemoriesExport(profile, 'markdown');
    expect(mdExp.mimeType).toContain('text/markdown');
    expect(mdExp.content).toContain('## Tech Stack');
    expect(mdExp.content).toContain('Uses CAP in TypeScript');

    const cleared = await clearAllMemoriesForUser(userAId);
    expect(cleared.deletedCount).toBe(1);
    expect(await listActiveMemories(userAId)).toHaveLength(0);
    expect(await listActiveMemories(userBId)).toHaveLength(1);
  });
});
