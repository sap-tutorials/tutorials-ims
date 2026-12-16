import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDefaultSection, type CustomShelfSection, type VerbCanonicalShelfSection } from '@tutorials/homepage-layout';
import App from '../App';
import CanvasDocumentView from '../components/canvas/CanvasDocumentView';
import { useEditorStore } from '../store/useEditorStore';

describe('PR 3 — SectionOutlineTree, @dnd-kit Sorting & Add Section Catalog', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('renders vertical @dnd-kit sortable drag handles and commits section reorder as a single undo checkpoint', () => {
    render(<App />);

    const sections = useEditorStore.getState().present.sections;
    expect(sections.length).toBeGreaterThanOrEqual(3);
    const firstId = sections[0].id;
    const thirdId = sections[2].id;

    const firstHandle = screen.getByTestId(`drag-handle-${firstId}`);
    expect(firstHandle.getAttribute('aria-roledescription')).toBe('sortable');

    // Single-commit onDragEnd store action moves index 0 -> index 2 in one undo step
    expect(useEditorStore.getState().past).toHaveLength(0);
    act(() => {
      useEditorStore.getState().reorderSections(firstId, thirdId);
    });

    const afterIds = useEditorStore.getState().present.sections.map((s) => s.id);
    expect(afterIds[2]).toBe(firstId);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(true);

    // No-op reorder (same id or unknown id) adds zero undo entries
    act(() => {
      useEditorStore.getState().reorderSections(firstId, firstId);
      useEditorStore.getState().reorderSections(firstId, '00000000-0000-4000-8000-000000000000');
    });
    expect(useEditorStore.getState().past).toHaveLength(1);

    // Single Undo restores exact initial order and clears isDirty
    act(() => {
      useEditorStore.getState().undo();
    });
    expect(useEditorStore.getState().present.sections[0].id).toBe(firstId);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);

    // Redo re-applies the move
    act(() => {
      useEditorStore.getState().redo();
    });
    expect(useEditorStore.getState().present.sections[2].id).toBe(firstId);
  });

  it('expands child card slots on canonical verb shelves, selects a slot into CardOverridePanel, reorders with sortOrder sync, and removes slots', () => {
    useEditorStore.getState().resetStore('verb-learn');
    render(<App />);

    const startHere = useEditorStore
      .getState()
      .present.sections.find(
        (s): s is VerbCanonicalShelfSection =>
          s.type === 'verb-canonical-shelf' && s.shelfKey === 'START_HERE',
      )!;
    expect(startHere.items.length).toBeGreaterThanOrEqual(2);

    const firstSlotId = startHere.items[0].slotId;
    const secondSlotId = startHere.items[1].slotId;

    // Expand child card slots in SectionOutlineTree
    expect(screen.queryByTestId(`outline-slots-${startHere.id}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`expand-slots-${startHere.id}`));
    expect(screen.getByTestId(`outline-slots-${startHere.id}`)).toBeTruthy();
    expect(screen.getByTestId(`slot-drag-handle-${firstSlotId}`).getAttribute('aria-roledescription')).toBe(
      'sortable',
    );

    // Clicking a child slot selects it and switches Right Inspector to CardOverridePanel
    fireEvent.click(screen.getByTestId(`outline-slot-select-${firstSlotId}`));
    expect(useEditorStore.getState().selectedSectionId).toBe(startHere.id);
    expect(useEditorStore.getState().selectedSlotId).toBe(firstSlotId);
    expect(screen.getByTestId('card-override-panel')).toBeTruthy();

    // Move first card down via child tree button -> recomputes sortOrder as 10, 20, 30...
    const pastBefore = useEditorStore.getState().past.length;
    fireEvent.click(screen.getByTestId(`slot-move-down-${firstSlotId}`));
    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1);

    const updatedShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === startHere.id) as VerbCanonicalShelfSection;
    expect(updatedShelf.items[0].slotId).toBe(secondSlotId);
    expect(updatedShelf.items[0].sortOrder).toBe(10);
    expect(updatedShelf.items[1].slotId).toBe(firstSlotId);
    expect(updatedShelf.items[1].sortOrder).toBe(20);

    // Remove the selected child slot from the tree -> clears selectedSlotId
    const countBeforeRemove = updatedShelf.items.length;
    fireEvent.click(screen.getByTestId(`slot-remove-${firstSlotId}`));
    const afterRemove = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === startHere.id) as VerbCanonicalShelfSection;
    expect(afterRemove.items.length).toBe(countBeforeRemove - 1);
    expect(useEditorStore.getState().selectedSlotId).toBeNull();
  });

  it('toggles section visibility and enforces singleton duplicate + last-section delete guards in outline', () => {
    render(<App />);

    const sections = useEditorStore.getState().present.sections;
    const hero = sections.find((s) => s.type === 'hero-banner')!;
    const verbSpine = sections.find((s) => s.type === 'verb-spine')!;

    // Visibility toggle
    fireEvent.click(screen.getByTestId(`toggle-vis-${hero.id}`));
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id)?.visible,
    ).toBe(false);

    // Singleton band duplicate button is disabled
    const dupSpineBtn = screen.getByTestId(`outline-duplicate-${verbSpine.id}`) as HTMLButtonElement;
    expect(Boolean(dupSpineBtn.disabled)).toBe(true);

    // Non-singleton hero duplicate button is enabled and adds a section
    const countBefore = useEditorStore.getState().present.sections.length;
    fireEvent.click(screen.getByTestId(`outline-duplicate-${hero.id}`));
    expect(useEditorStore.getState().present.sections.length).toBe(countBefore + 1);

    // Last remaining section disables delete
    act(() => {
      useEditorStore.getState().commitDocumentChange((doc) => ({
        ...doc,
        sections: [doc.sections[0]],
      }));
    });
    const soleId = useEditorStore.getState().present.sections[0].id;
    expect(
      Boolean((screen.getByTestId(`outline-delete-${soleId}`) as HTMLButtonElement).disabled),
    ).toBe(true);
  });

  it('opens + Add Section / Shelf catalog dialog, filters by pageSlug, disables existing singletons, and inserts after selectedSectionId', () => {
    render(<App />);

    const firstId = useEditorStore.getState().present.sections[0].id;
    act(() => {
      useEditorStore.getState().selectSection(firstId);
    });

    // Open catalog dialog on 'home'
    fireEvent.click(screen.getByTestId('btn-open-add-section'));
    expect(screen.getByTestId('add-section-dialog')).toBeTruthy();
    expect(screen.getByTestId('catalog-group-merchandising')).toBeTruthy();
    expect(screen.getByTestId('catalog-group-system')).toBeTruthy();

    // Home allows verb-spine (already added -> disabled), disallows verb-canonical-shelf
    expect(screen.getByTestId('catalog-already-added-verb-spine')).toBeTruthy();
    expect(
      Boolean((screen.getByTestId('catalog-insert-verb-spine') as HTMLButtonElement).disabled),
    ).toBe(true);
    expect(screen.queryByTestId('catalog-block-verb-canonical-shelf')).toBeNull();

    // Insert editorial-callout -> inserted at index 1 (immediately after selectedSectionId = index 0)
    fireEvent.click(screen.getByTestId('catalog-insert-editorial-callout'));
    expect(screen.queryByTestId('add-section-dialog')).toBeNull();
    const afterInsert = useEditorStore.getState().present.sections;
    expect(afterInsert[1].type).toBe('editorial-callout');
    expect(useEditorStore.getState().selectedSectionId).toBe(afterInsert[1].id);

    // Switch to verb-build -> catalog includes verb-canonical-shelf & excludes verb-spine
    act(() => {
      useEditorStore.getState().selectWorkspace('verb-build');
    });
    fireEvent.click(screen.getByTestId('btn-open-add-section'));
    expect(screen.getByTestId('catalog-block-verb-canonical-shelf')).toBeTruthy();
    expect(screen.queryByTestId('catalog-block-verb-spine')).toBeNull();
  });

  it('wires horizontal/rect @dnd-kit card sorting inside shelves ONLY when interactive=true and leaves interactive=false 100% clean', () => {
    // Add a custom shelf with 2 cards on home
    act(() => {
      const store = useEditorStore.getState();
      store.addSection('custom-shelf');
      const shelfId = useEditorStore.getState().selectedSectionId!;
      store.addPinnedSlot(shelfId, {
        kind: 'tutorial',
        refSlugOrId: 'cap-service-deploy',
        customUrl: '/tutorials/cap-service-deploy/',
        overrides: { titleOverride: 'Card Two' },
      });
      store.updateSection<CustomShelfSection>(shelfId, (sec) => ({
        ...sec,
        variant: 'horizontal-carousel',
      }));
    });

    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    const shelf = useEditorStore
      .getState()
      .present.sections.find((s): s is CustomShelfSection => s.type === 'custom-shelf')!;
    const [slotA, slotB] = shelf.manualItems;

    // Interactive mode renders horizontal strategy + sortable drag handles inside iframe
    const listEl = iframeDoc.querySelector(`[data-section-id="${shelf.id}"] ul.hp-shelf__items`);
    expect(listEl?.getAttribute('data-dnd-strategy')).toBe('horizontal');
    const cardHandle = iframeDoc.querySelector(
      `[data-testid="canvas-card-drag-${slotA.slotId}"]`,
    );
    expect(cardHandle).toBeTruthy();
    expect(cardHandle?.getAttribute('aria-roledescription')).toBe('sortable');

    // Single-commit card reorder on manual shelf
    const pastBefore = useEditorStore.getState().past.length;
    act(() => {
      useEditorStore.getState().reorderShelfSlots(shelf.id, slotA.slotId, slotB.slotId);
    });
    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1);
    const reordered = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelf.id) as CustomShelfSection;
    expect(reordered.manualItems.map((m) => m.slotId)).toEqual([slotB.slotId, slotA.slotId]);

    // Switching variant to highlight-grid-3 switches strategy to 'rect'
    act(() => {
      useEditorStore.getState().updateSection<CustomShelfSection>(shelf.id, (sec) => ({
        ...sec,
        variant: 'highlight-grid-3',
      }));
    });
    expect(
      iframeDoc
        .querySelector(`[data-section-id="${shelf.id}"] ul.hp-shelf__items`)
        ?.getAttribute('data-dnd-strategy'),
    ).toBe('rect');

    // Strict Parity Guard: interactive=false renders ZERO drag handles or dnd attributes
    const staticDoc = {
      ...useEditorStore.getState().present,
      sections: [
        createDefaultSection('custom-shelf', {
          variant: 'horizontal-carousel',
          manualItems: reordered.manualItems,
        }),
      ],
    };
    const staticHtml = renderToStaticMarkup(
      <CanvasDocumentView document={staticDoc} interactive={false} />,
    );
    expect(staticHtml).not.toContain('hp-card-drag-handle');
    expect(staticHtml).not.toContain('data-dnd-strategy');
    expect(staticHtml).not.toContain('hp-card--sortable');
  });
});
