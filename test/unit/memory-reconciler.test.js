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
  purgeExpiredDeletedMemories,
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
    const draftConceptId = cds.utils.uuid();
    const publishedAt = new Date().toISOString();
    await INSERT.into(Concepts).entries([
      { ID: capConceptId, slug: 'cap', name: 'SAP Cloud Application Programming Model', status: 'ACTIVE', publishedAt },
      { ID: abapConceptId, slug: 'abap-cloud', name: 'ABAP Cloud', status: 'ACTIVE', publishedAt },
      { ID: draftConceptId, slug: 'unpublished-draft-topic', name: 'Unpublished Draft Topic', status: 'ACTIVE', publishedAt: null },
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
    expect(first.undoable).toBe(true);
    expect(first.memory.revision).toBe(1);
    expect(first.memory.conceptSlug).toBe('cap');

    // Unpublished KG concept must NOT be linked
    const unpub = await reconcileCreateMemory({
      userId: userAId,
      category: 'learning_goals',
      content: 'Exploring Unpublished Draft Topic this quarter',
      source: 'manual',
    });
    expect(unpub.ok).toBe(true);
    expect(unpub.memory.conceptSlug).toBeNull();

    // Exact duplicate (reordered words) -> SKIP & undoable=false
    const exactDup = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Develops primarily with TypeScript and CAP',
      source: 'manual',
    });
    expect(exactDup.ok).toBe(true);
    expect(exactDup.action).toBe('skipped');
    expect(exactDup.reason).toBe('duplicate');
    expect(exactDup.undoable).toBe(false);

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

  it('enforces maxMemories cap on Undo of soft-delete, enforces 24h Undo expiry, clears stale previousContent, and purges expired rows', async () => {
    const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
    // Create 2 memories with cap=2
    const m1 = await reconcileCreateMemory({ userId: userAId, category: 'tech_stack', content: 'Uses CAP v10', maxMemories: 2 });
    await reconcileCreateMemory({ userId: userAId, category: 'tech_stack', content: 'Uses HANA Cloud', maxMemories: 2 });

    // Edit m1 (sets previousContent), then soft-delete m1 -> clears previousContent
    const edited = await reconcileUpdateMemory({ userId: userAId, memoryId: m1.memory.ID, content: 'Uses CAP v10 with TypeScript' });
    expect(edited.undoable).toBe(true);
    const del = await deleteDeveloperMemoryRecord({ userId: userAId, memoryId: m1.memory.ID, hard: false });
    expect(del.undoable).toBe(true);

    // Fill slot with a new memory so user is back at cap=2
    const m3 = await reconcileCreateMemory({ userId: userAId, category: 'learning_goals', content: 'Exploring SAP Build', maxMemories: 2 });
    expect(m3.ok).toBe(true);

    // Undo of soft-delete at cap=2 MUST fail with limit_reached
    const overCapUndo = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: m1.memory.ID,
      expectedRevision: del.memory.revision,
      maxMemories: 2,
    });
    expect(overCapUndo.ok).toBe(false);
    expect(overCapUndo.status).toBe('limit_reached');

    // Free a slot, restore m1, and verify a second Undo reports nothing_to_undo (stale previousContent was cleared!)
    await deleteDeveloperMemoryRecord({ userId: userAId, memoryId: m3.memory.ID, hard: true });
    const restored = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: m1.memory.ID,
      expectedRevision: del.memory.revision,
      maxMemories: 2,
    });
    expect(restored.ok).toBe(true);
    const secondUndo = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: m1.memory.ID,
    });
    expect(secondUndo.ok).toBe(false);
    expect(secondUndo.status).toBe('nothing_to_undo');

    // Expired soft-delete (>24h old): Undo rejects with undo_expired, and purgeExpiredDeletedMemories deletes it
    const del2 = await deleteDeveloperMemoryRecord({ userId: userAId, memoryId: m1.memory.ID, hard: false });
    const oldTimestamp = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await UPDATE(DeveloperMemories).where({ ID: m1.memory.ID }).set({ deletedAt: oldTimestamp });

    const expiredUndo = await undoDeveloperMemoryChange({
      userId: userAId,
      memoryId: m1.memory.ID,
      expectedRevision: del2.memory.revision,
      maxMemories: 2,
    });
    expect(expiredUndo.ok).toBe(false);
    expect(expiredUndo.status).toBe('undo_expired');

    const purged = await purgeExpiredDeletedMemories(24);
    expect(purged).toBe(1);
    expect(await SELECT.one.from(DeveloperMemories).where({ ID: m1.memory.ID })).toBeFalsy();
  });

  it('keeps unchanged edits skipped even when NamingTermMappings change, and handles concurrent duplicate inserts cleanly', async () => {
    const { DeveloperMemories } = cds.entities('com.sap.developers.ims');
    const created = await reconcileCreateMemory({
      userId: userAId,
      category: 'tech_stack',
      content: 'Uses SAP Integration Suite',
    });
    // Simulate a legacy stored hash from before a NamingTermMappings update
    await UPDATE(DeveloperMemories).where({ ID: created.memory.ID }).set({ normalizedHash: 'legacy-old-hash-value' });

    const unchanged = await reconcileUpdateMemory({
      userId: userAId,
      memoryId: created.memory.ID,
      category: 'tech_stack',
      content: 'Uses SAP Integration Suite',
    });
    expect(unchanged.ok).toBe(true);
    expect(unchanged.status).toBe('skipped');
    expect(unchanged.undoable).toBe(false);
    expect(unchanged.memory.revision).toBe(1);

    // Concurrent duplicate inserts race: both succeed, one created and one skipped (no 500)
    const [r1, r2] = await Promise.all([
      reconcileCreateMemory({ userId: userBId, category: 'response_preferences', content: 'Prefers TypeScript snippets over JS' }),
      reconcileCreateMemory({ userId: userBId, category: 'response_preferences', content: 'Prefers TypeScript snippets over JS' }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect([r1.action, r2.action].sort()).toEqual(['created', 'skipped']);
  });
});
