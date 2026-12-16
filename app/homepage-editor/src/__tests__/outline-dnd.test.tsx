import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createDefaultSection,
  generateUuid,
  renderHomepageLayoutHtml,
  type CustomShelfSection,
  type HomepageLayoutDocument,
  type VerbCanonicalShelfSection,
} from '@tutorials/homepage-layout';
import App from '../App';
import CanvasDocumentView from '../components/canvas/CanvasDocumentView';
import {
  MAX_CANONICAL_SLOTS,
  MAX_FALLBACK_SLOTS,
  MAX_MANUAL_SLOTS,
  useEditorStore,
} from '../store/useEditorStore';

function normalizeNodeHtml(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? '').replace(/\s+/g, ' ');
    return text.trim() === '' ? '' : text;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const attrs = Array.from(el.attributes)
    .map((a) => {
      const name = a.name.toLowerCase();
      const val =
        name === 'class'
          ? a.value
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .sort()
              .join(' ')
          : a.value;
      return `${name}="${val}"`;
    })
    .sort()
    .join(' ');

  const children = Array.from(el.childNodes)
    .map(normalizeNodeHtml)
    .filter(Boolean)
    .join('');

  return `<${tag}${attrs ? ` ${attrs}` : ''}>${children}</${tag}>`;
}

function normalizeRootHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const root = doc.body.querySelector('article') ?? doc.body.firstElementChild;
  if (!root) return '';
  return normalizeNodeHtml(root);
}

function mockElementRect(el: Element, rect: { top: number; left: number; width: number; height: number }) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: rect.left,
      y: rect.top,
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({}),
    }),
  });
}

describe('PR 3 — SectionOutlineTree, @dnd-kit Sorting & Add Section Catalog', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('exercises real @dnd-kit KeyboardSensor drag-and-drop on SectionOutlineTree as a single undo checkpoint', async () => {
    render(<App />);

    const sections = useEditorStore.getState().present.sections;
    expect(sections.length).toBeGreaterThanOrEqual(3);
    const firstId = sections[0].id;
    const secondId = sections[1].id;

    // Provide deterministic bounding boxes on scroll container + sortable items for @dnd-kit closestCenter
    const listEl = screen.getByTestId('section-outline-list');
    if (listEl.parentElement) {
      mockElementRect(listEl.parentElement, { top: 0, left: 0, width: 280, height: 800 });
    }
    mockElementRect(listEl, { top: 0, left: 0, width: 260, height: sections.length * 60 });
    sections.forEach((sec, idx) => {
      const li = screen.getByTestId(`outline-item-${sec.id}`);
      mockElementRect(li, { top: idx * 60, left: 0, width: 240, height: 50 });
    });

    const firstHandle = screen.getByTestId(`drag-handle-${firstId}`);
    mockElementRect(firstHandle, { top: 10, left: 4, width: 20, height: 20 });
    expect(firstHandle.getAttribute('aria-roledescription')).toBe('sortable');

    // Real KeyboardSensor drag: focus handle -> Space (pick up) -> wait for sensor setTimeout/rAF -> ArrowDown -> Space (drop)
    await act(async () => {
      firstHandle.focus();
      fireEvent.keyDown(firstHandle, { key: ' ', code: 'Space' });
      await new Promise((r) => setTimeout(r, 30));
    });
    await act(async () => {
      fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
      await new Promise((r) => setTimeout(r, 30));
    });
    await act(async () => {
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(useEditorStore.getState().present.sections[0].id).toBe(secondId);
    expect(useEditorStore.getState().present.sections[1].id).toBe(firstId);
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
    expect(useEditorStore.getState().present.sections[1].id).toBe(firstId);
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
    expect(
      screen.getByTestId(`slot-drag-handle-${firstSlotId}`).getAttribute('aria-roledescription'),
    ).toBe('sortable');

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

    fireEvent.click(screen.getByTestId(`toggle-vis-${hero.id}`));
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id)?.visible,
    ).toBe(false);

    const dupSpineBtn = screen.getByTestId(`outline-duplicate-${verbSpine.id}`) as HTMLButtonElement;
    expect(Boolean(dupSpineBtn.disabled)).toBe(true);

    const countBefore = useEditorStore.getState().present.sections.length;
    fireEvent.click(screen.getByTestId(`outline-duplicate-${hero.id}`));
    expect(useEditorStore.getState().present.sections.length).toBe(countBefore + 1);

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

    fireEvent.click(screen.getByTestId('btn-open-add-section'));
    expect(screen.getByTestId('add-section-dialog')).toBeTruthy();
    expect(screen.getByTestId('catalog-group-merchandising')).toBeTruthy();
    expect(screen.getByTestId('catalog-group-system')).toBeTruthy();

    expect(screen.getByTestId('catalog-already-added-verb-spine')).toBeTruthy();
    expect(
      Boolean((screen.getByTestId('catalog-insert-verb-spine') as HTMLButtonElement).disabled),
    ).toBe(true);
    expect(screen.queryByTestId('catalog-block-verb-canonical-shelf')).toBeNull();

    fireEvent.click(screen.getByTestId('catalog-insert-editorial-callout'));
    expect(screen.queryByTestId('add-section-dialog')).toBeNull();
    const afterInsert = useEditorStore.getState().present.sections;
    expect(afterInsert[1].type).toBe('editorial-callout');
    expect(useEditorStore.getState().selectedSectionId).toBe(afterInsert[1].id);

    act(() => {
      useEditorStore.getState().selectWorkspace('verb-build');
    });
    fireEvent.click(screen.getByTestId('btn-open-add-section'));
    expect(screen.getByTestId('catalog-block-verb-canonical-shelf')).toBeTruthy();
    expect(screen.queryByTestId('catalog-block-verb-spine')).toBeNull();
  });

  it('exercises real @dnd-kit horizontal card drag inside iframe shelf, mounts live-region in iframe, and preserves exact normalized outerHTML SSR parity when interactive=false', async () => {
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
    const listEl = iframeDoc.querySelector(`[data-section-id="${shelf.id}"] ul.hp-shelf__items`)!;
    expect(listEl.getAttribute('data-dnd-strategy')).toBe('horizontal');

    // Mock horizontal bounding boxes for cards inside iframe
    const cardEls = listEl.querySelectorAll('li[data-slot-id]');
    cardEls.forEach((li, idx) => {
      mockElementRect(li, { top: 0, left: idx * 280, width: 260, height: 180 });
    });

    // Real KeyboardSensor horizontal card drag inside iframe
    const cardHandle = iframeDoc.querySelector(
      `[data-testid="canvas-card-drag-${slotA.slotId}"]`,
    ) as HTMLElement;
    expect(cardHandle).toBeTruthy();
    expect(cardHandle.getAttribute('aria-roledescription')).toBe('sortable');

    const pastBefore = useEditorStore.getState().past.length;
    await act(async () => {
      cardHandle.focus();
      fireEvent.keyDown(cardHandle, { key: ' ', code: 'Space' });
      await new Promise((r) => setTimeout(r, 30));
    });
    await act(async () => {
      fireEvent.keyDown(iframeDoc, { key: 'ArrowRight', code: 'ArrowRight' });
      await new Promise((r) => setTimeout(r, 30));
    });
    await act(async () => {
      fireEvent.keyDown(iframeDoc, { key: ' ', code: 'Space' });
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1);
    const reordered = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelf.id) as CustomShelfSection;
    expect(reordered.manualItems.map((m) => m.slotId)).toEqual([slotB.slotId, slotA.slotId]);

    // Live-region accessibility node mounts inside the iframe document body
    expect(iframeDoc.body.querySelector('[role="status"][aria-live="assertive"]')).toBeTruthy();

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

    // Strict SSR Parity Guard: exact normalized outerHTML equality with ssr-renderer.js for
    // (a) populated horizontal-carousel custom-shelf, (b) empty custom-shelf branch, (c) verb-canonical-shelf
    const customShelfParityDoc: HomepageLayoutDocument = {
      schemaVersion: 1,
      pageSlug: 'home',
      seoMeta: { title: 'Parity Home', description: 'Exact SSR parity check' },
      sections: [
        createDefaultSection('custom-shelf', {
          variant: 'horizontal-carousel',
          title: 'Populated Carousel',
          manualItems: reordered.manualItems,
        }),
        createDefaultSection('custom-shelf', {
          variant: 'horizontal-carousel',
          title: 'Empty Carousel',
          manualItems: [],
        }),
      ],
    };
    expect(
      normalizeRootHtml(
        renderToStaticMarkup(
          <CanvasDocumentView document={customShelfParityDoc} interactive={false} />,
        ),
      ),
    ).toBe(normalizeRootHtml(renderHomepageLayoutHtml(customShelfParityDoc)));

    const verbParityDoc: HomepageLayoutDocument = {
      schemaVersion: 1,
      pageSlug: 'verb-build',
      seoMeta: { title: 'Parity Verb', description: 'Exact canonical SSR parity' },
      sections: [
        createDefaultSection('verb-canonical-shelf', {
          shelfKey: 'START_HERE',
          variant: 'horizontal-carousel',
          items: [
            {
              slotId: generateUuid(),
              shelfEntryId: 'e-1',
              title: 'First Canonical',
              url: '/tutorial-navigator/',
              description: 'First desc',
              badge: 'NEW',
              isExternal: false,
              isActive: true,
              requiresLogin: false,
              sortOrder: 10,
              linkStatus: 'OK',
              personaTags: [],
              personaWeight: 0,
              personaHidden: [],
              overrides: {},
            },
            {
              slotId: generateUuid(),
              shelfEntryId: 'e-2',
              title: 'Second Canonical',
              url: 'https://help.sap.com',
              description: 'Second desc',
              isExternal: true,
              isActive: true,
              requiresLogin: true,
              sortOrder: 20,
              linkStatus: 'OK',
              personaTags: [],
              personaWeight: 0,
              personaHidden: [],
              overrides: { titleOverride: 'Overridden Second' },
            },
          ],
        }),
      ],
    };
    expect(
      normalizeRootHtml(
        renderToStaticMarkup(<CanvasDocumentView document={verbParityDoc} interactive={false} />),
      ),
    ).toBe(normalizeRootHtml(renderHomepageLayoutHtml(verbParityDoc)));
  });

  it('guards store reorder/cap edge cases: undefined dynamicRule fallback, equal/missing sortOrder, and max slot caps (24 / 6 / 50)', () => {
    const store = useEditorStore.getState();

    // 1. reorderShelfSlots with target='fallback' when dynamicRule is undefined is a safe no-op
    store.addSection('custom-shelf');
    const shelfId = useEditorStore.getState().selectedSectionId!;
    const pastBeforeFallbackNoop = useEditorStore.getState().past.length;
    store.reorderShelfSlots(shelfId, 'slot-a', 'slot-b', 'fallback');
    expect(useEditorStore.getState().past.length).toBe(pastBeforeFallbackNoop);

    // 2. MAX_MANUAL_SLOTS = 24 cap
    for (let i = 0; i < MAX_MANUAL_SLOTS + 5; i++) {
      useEditorStore.getState().addPinnedSlot(
        shelfId,
        {
          kind: 'tutorial',
          refSlugOrId: `tut-${i}`,
          customUrl: `/tutorials/tut-${i}/`,
        },
        'manual',
        undefined,
        { selectAfterAdd: false },
      );
    }
    const cappedManual = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(cappedManual.manualItems).toHaveLength(MAX_MANUAL_SLOTS);
    expect(
      useEditorStore.getState().addPinnedSlot(shelfId, {
        kind: 'tutorial',
        refSlugOrId: 'overflow-manual',
      }),
    ).toBeNull();

    // 3. MAX_FALLBACK_SLOTS = 6 cap
    useEditorStore.getState().updateSection<CustomShelfSection>(shelfId, (sec) => ({
      ...sec,
      dataMode: 'dynamic',
      dynamicRule: {
        contentTypes: ['tutorial'],
        kgConceptSlugs: [],
        tags: [],
        sortBy: 'pagerank',
        maxAgeDays: 730,
        limit: 6,
        fallbackMode: 'pinned_items',
        fallbackItems: [],
      },
    }));
    for (let i = 0; i < MAX_FALLBACK_SLOTS + 3; i++) {
      useEditorStore.getState().addPinnedSlot(
        shelfId,
        {
          kind: 'tutorial',
          refSlugOrId: `fb-${i}`,
        },
        'fallback',
        undefined,
        { selectAfterAdd: false },
      );
    }
    const cappedFallback = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(cappedFallback.dynamicRule?.fallbackItems).toHaveLength(MAX_FALLBACK_SLOTS);
    expect(
      useEditorStore.getState().addPinnedSlot(
        shelfId,
        { kind: 'tutorial', refSlugOrId: 'overflow-fb' },
        'fallback',
      ),
    ).toBeNull();

    // 4. Canonical reorder with equal/missing sortOrder + MAX_CANONICAL_SLOTS = 50 cap
    useEditorStore.getState().selectWorkspace('verb-build');
    const canonicalShelf = useEditorStore
      .getState()
      .present.sections.find(
        (s): s is VerbCanonicalShelfSection => s.type === 'verb-canonical-shelf',
      )!;

    // Force equal sortOrder (100) and missing sortOrder on items
    useEditorStore.getState().updateSection<VerbCanonicalShelfSection>(canonicalShelf.id, (sec) => ({
      ...sec,
      items: sec.items.map((item, idx) => ({
        ...item,
        sortOrder: idx === 0 ? (undefined as unknown as number) : 100,
      })),
    }));
    const beforeCanonical = (
      useEditorStore
        .getState()
        .present.sections.find((s) => s.id === canonicalShelf.id) as VerbCanonicalShelfSection
    ).items;
    expect(beforeCanonical.length).toBeGreaterThanOrEqual(2);
    const id0 = beforeCanonical[0].slotId;
    const id1 = beforeCanonical[1].slotId;

    useEditorStore.getState().reorderShelfSlots(canonicalShelf.id, id0, id1);
    const afterCanonical = (
      useEditorStore
        .getState()
        .present.sections.find((s) => s.id === canonicalShelf.id) as VerbCanonicalShelfSection
    ).items;
    expect(afterCanonical[0].slotId).toBe(id1);
    expect(afterCanonical[0].sortOrder).toBe(10);
    expect(afterCanonical[1].slotId).toBe(id0);
    expect(afterCanonical[1].sortOrder).toBe(20);

    // Fill to MAX_CANONICAL_SLOTS = 50 and verify 51st is rejected
    for (let i = 0; i < MAX_CANONICAL_SLOTS + 5; i++) {
      useEditorStore.getState().addCanonicalSlot(
        canonicalShelf.id,
        {
          title: `Cap Link ${i}`,
          url: `/tutorials/cap-link-${i}/`,
        },
        { selectAfterAdd: false },
      );
    }
    const cappedCanonical = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === canonicalShelf.id) as VerbCanonicalShelfSection;
    expect(cappedCanonical.items).toHaveLength(MAX_CANONICAL_SLOTS);
    expect(
      useEditorStore.getState().addCanonicalSlot(canonicalShelf.id, {
        title: 'Overflow Link',
        url: '/tutorial-navigator/',
      }),
    ).toBeNull();
  });
});
