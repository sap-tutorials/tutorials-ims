import { describe, it, expect, beforeEach } from 'vitest';
import { PAGE_SLUGS } from '@tutorials/homepage-layout';
import {
  COALESCE_WINDOW_MS,
  MAX_UNDO_HISTORY,
  useEditorStore,
} from '../store/useEditorStore';

describe('useEditorStore — 8 workspaces, 100-step undo/redo & 500ms coalescing', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('initializes all 8 portal workspaces with valid documents', () => {
    const state = useEditorStore.getState();
    expect(state.activePageSlug).toBe('home');
    expect(Object.keys(state.documentsBySlug)).toEqual([...PAGE_SLUGS]);
    expect(state.validation.valid).toBe(true);
    expect(state.capabilities.canPublish).toBe(false);
    expect(state.capabilities.canSaveDraft).toBe(true);
    expect(state.capabilities.canSharePreview).toBe(true);
  });

  it('switches cleanly across all 8 workspaces and resets undo/redo stacks per switch', () => {
    const store = useEditorStore.getState();
    const firstId = store.present.sections[0].id;
    store.toggleSectionVisibility(firstId);
    expect(useEditorStore.getState().past).toHaveLength(1);

    useEditorStore.getState().selectWorkspace('verb-ai');
    const aiState = useEditorStore.getState();
    expect(aiState.activePageSlug).toBe('verb-ai');
    expect(aiState.present.pageSlug).toBe('verb-ai');
    expect(aiState.past).toHaveLength(0);
    expect(aiState.present.sections.some((s) => s.type === 'editorial-callout')).toBe(true);

    // Returning to 'home' retains the in-session draft edit
    useEditorStore.getState().selectWorkspace('home');
    const homeAgain = useEditorStore.getState();
    expect(homeAgain.present.sections[0].visible).toBe(false);
    expect(homeAgain.workspaceMetaBySlug.home.isDirty).toBe(true);
  });

  it('coalesces consecutive keystroke edits within 500ms into a single undo entry', () => {
    const hero = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'hero-banner')!;
    const originalHeadline = hero.headline;

    const t0 = 10_000;
    useEditorStore.getState().updateSection(
      hero.id,
      (sec) => (sec.type === 'hero-banner' ? { ...sec, headline: 'SAP Dev' } : sec),
      { coalesceKey: `hero:${hero.id}:headline`, now: t0 },
    );
    useEditorStore.getState().updateSection(
      hero.id,
      (sec) => (sec.type === 'hero-banner' ? { ...sec, headline: 'SAP Devel' } : sec),
      { coalesceKey: `hero:${hero.id}:headline`, now: t0 + 150 },
    );
    useEditorStore.getState().updateSection(
      hero.id,
      (sec) => (sec.type === 'hero-banner' ? { ...sec, headline: 'SAP Developer Hub' } : sec),
      { coalesceKey: `hero:${hero.id}:headline`, now: t0 + 350 },
    );

    // All three rapid keystrokes coalesced into 1 undo step
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id),
    ).toMatchObject({ headline: 'SAP Developer Hub' });

    // Edit after >= 500ms creates a second checkpoint
    useEditorStore.getState().updateSection(
      hero.id,
      (sec) => (sec.type === 'hero-banner' ? { ...sec, headline: 'SAP Developer Hub 2026' } : sec),
      { coalesceKey: `hero:${hero.id}:headline`, now: t0 + 350 + COALESCE_WINDOW_MS + 10 },
    );
    expect(useEditorStore.getState().past).toHaveLength(2);

    // Undo once -> 'SAP Developer Hub'; undo twice -> originalHeadline
    useEditorStore.getState().undo();
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id),
    ).toMatchObject({ headline: 'SAP Developer Hub' });

    useEditorStore.getState().undo();
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id),
    ).toMatchObject({ headline: originalHeadline });

    // Redo restores forward
    useEditorStore.getState().redo();
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id),
    ).toMatchObject({ headline: 'SAP Developer Hub' });
  });

  it('caps undo history at 100 steps', () => {
    for (let i = 1; i <= MAX_UNDO_HISTORY + 15; i++) {
      useEditorStore.getState().updateSeoMeta({ title: `Title ${i}` });
    }
    const state = useEditorStore.getState();
    expect(state.past).toHaveLength(MAX_UNDO_HISTORY);
    expect(state.present.seoMeta.title).toBe(`Title ${MAX_UNDO_HISTORY + 15}`);
  });

  it('enforces SuperAdmin guard on editorAllowAdminPublish toggle', () => {
    // Non-SuperAdmin cannot self-elevate
    useEditorStore.getState().setEditorAllowAdminPublish(true);
    expect(useEditorStore.getState().capabilities.editorAllowAdminPublish).toBe(false);
    expect(useEditorStore.getState().capabilities.canPublish).toBe(false);

    // SuperAdmin can toggle the policy on/off
    useEditorStore.getState().setCapabilities({ isSuperAdmin: true });
    expect(useEditorStore.getState().capabilities.canPublish).toBe(true);

    useEditorStore.getState().setEditorAllowAdminPublish(true);
    expect(useEditorStore.getState().capabilities.editorAllowAdminPublish).toBe(true);

    // When a regular Admin loads with editorAllowAdminPublish=true, canPublish is true
    useEditorStore.getState().setCapabilities({
      isSuperAdmin: false,
      editorAllowAdminPublish: true,
    });
    expect(useEditorStore.getState().capabilities.canPublish).toBe(true);
  });

  it('re-evaluates live guardrail diagnostics when a section becomes invalid', () => {
    const hero = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'hero-banner')!;
    useEditorStore.getState().updateSection(hero.id, (sec) =>
      sec.type === 'hero-banner' ? { ...sec, headline: 'X'.repeat(95) } : sec,
    );
    const val = useEditorStore.getState().validation;
    expect(val.canPublish).toBe(false);
    expect(val.errorCount).toBeGreaterThan(0);
    expect(val.diagnostics.some((d) => d.code === 'CHAR_OVERFLOW_HARD')).toBe(true);
  });

  it('tracks isDirty accurately across save, undo, redo, and keeps isDirty armed on local-only save', () => {
    useEditorStore.getState().updateSeoMeta({ title: 'Edited Title' });
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(true);

    // PR 1 local-only saveDraftLocal does NOT falsely disarm isDirty
    useEditorStore.getState().saveDraftLocal();
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(true);

    // Undoing back to initial saved snapshot clears isDirty
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);

    // Redoing makes it dirty again, then persisted save clears isDirty
    useEditorStore.getState().redo();
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(true);
    useEditorStore.getState().markDraftPersisted(2);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);

    // Undoing past a persisted save marks isDirty = true again
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(true);

    // Redoing back to the persisted snapshot clears isDirty
    useEditorStore.getState().redo();
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);
  });

  it('re-keys nested slotIds on duplicateSection and guards unknown IDs, singletons, 30-cap, and last section delete', () => {
    useEditorStore.getState().addSection('custom-shelf');
    const addedId = useEditorStore.getState().selectedSectionId!;
    const origShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === addedId)!;
    expect(origShelf.type).toBe('custom-shelf');

    // Duplicate creates fresh section id AND fresh nested slotId (guardrails stay valid!)
    useEditorStore.getState().duplicateSection(addedId);
    const dupId = useEditorStore.getState().selectedSectionId!;
    expect(dupId).not.toBe(addedId);
    const dupShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === dupId)!;
    if (origShelf.type === 'custom-shelf' && dupShelf.type === 'custom-shelf') {
      expect(dupShelf.manualItems[0].slotId).not.toBe(origShelf.manualItems[0].slotId);
    }
    expect(useEditorStore.getState().validation.valid).toBe(true);

    // Unknown section ID does not alter selection
    useEditorStore.getState().duplicateSection('00000000-0000-4000-8000-000000000000');
    expect(useEditorStore.getState().selectedSectionId).toBe(dupId);

    // Singleton system band (verb-spine) cannot be duplicated or re-added
    const spine = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'verb-spine')!;
    const countBefore = useEditorStore.getState().present.sections.length;
    useEditorStore.getState().duplicateSection(spine.id);
    useEditorStore.getState().addSection('verb-spine');
    useEditorStore.getState().addSection('verb-canonical-shelf'); // verb-only on home
    expect(useEditorStore.getState().present.sections.length).toBe(countBefore);

    // Cap at 30 sections: duplicateSection at cap is a no-op and preserves selection
    while (useEditorStore.getState().present.sections.length < 30) {
      useEditorStore.getState().addSection('announcement-strip');
    }
    const selAtCap = useEditorStore.getState().selectedSectionId;
    useEditorStore.getState().duplicateSection(addedId);
    expect(useEditorStore.getState().present.sections.length).toBe(30);
    expect(useEditorStore.getState().selectedSectionId).toBe(selAtCap);

    // Truncates redo stack on new commit after undo
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().future.length).toBe(1);
    useEditorStore.getState().updateSeoMeta({ title: 'New Branch' });
    expect(useEditorStore.getState().future.length).toBe(0);

    // Refuses to remove the last remaining section
    while (useEditorStore.getState().present.sections.length > 1) {
      useEditorStore.getState().removeSection(useEditorStore.getState().present.sections[0].id);
    }
    const soleId = useEditorStore.getState().present.sections[0].id;
    useEditorStore.getState().removeSection(soleId);
    expect(useEditorStore.getState().present.sections).toHaveLength(1);
  });
});
