import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import type { CustomShelfSection, ResolvedCardData } from '@tutorials/homepage-layout';
import App from '../App';
import {
  setCurationClientAdapter,
  type CurationClientAdapter,
} from '../lib/curation-client';
import { useEditorStore } from '../store/useEditorStore';

function fireUi5SelectChange(el: HTMLElement, value: string) {
  const opt = el.querySelector(`ui5-option[data-val="${value}"]`) as HTMLElement | null;
  expect(opt).toBeTruthy();
  el.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { selectedOption: opt } }));
}

function createDynamicShelfAndSelect(): string {
  const store = useEditorStore.getState();
  store.addSection('custom-shelf');
  const shelfId = useEditorStore.getState().selectedSectionId!;
  store.updateSection<CustomShelfSection>(shelfId, (sec) => ({
    ...sec,
    title: 'Dynamic KG Showcase',
    dataMode: 'dynamic',
    dynamicRule: {
      contentTypes: ['tutorial', 'mission'],
      kgConceptSlugs: [],
      tags: [],
      sortBy: 'pagerank',
      maxAgeDays: 730,
      limit: 6,
      fallbackMode: 'pinned_items',
      fallbackItems: [],
    },
  }));
  return shelfId;
}

describe('PR 3 — DynamicRuleBuilder, Live KG Query Preview & Fallback Guardrails', () => {
  beforeEach(() => {
    setCurationClientAdapter(null);
    useEditorStore.getState().resetStore('home');
  });

  it('configures KG concepts, communityId, contentTypes (min-1 guard), tags, verb, level, sortBy, coalesced numeric inputs, sample-data banner, and streams live preview to the canvas', async () => {
    const shelfId = createDynamicShelfAndSelect();
    render(<App />);

    expect(screen.getByTestId('dynamic-rule-builder')).toBeTruthy();
    expect(screen.getByTestId('dynamic-sample-catalog-banner').textContent).toContain(
      'Offline sample catalog',
    );

    // Add KG concept via suggestion chip
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-concept-suggest-sap-joule')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('dynamic-concept-suggest-sap-joule'));
    expect(screen.getByTestId('dynamic-concept-chip-sap-joule')).toBeTruthy();

    // Numeric inputs allow clearing/retyping cleanly and coalesce rapid keystrokes into 1 undo step
    const maxAgeInput = screen.getByTestId('input-dynamic-max-age');
    const pastBeforeTyping = useEditorStore.getState().past.length;
    fireEvent.input(maxAgeInput, { target: { value: '' } });
    fireEvent.input(maxAgeInput, { target: { value: '9' } });
    fireEvent.input(maxAgeInput, { target: { value: '90' } });
    expect(useEditorStore.getState().past.length).toBe(pastBeforeTyping + 1);

    // Set kgCommunityId, tags, verb, experienceLevel, sortBy, limit
    fireEvent.input(screen.getByTestId('input-dynamic-community-id'), {
      target: { value: '202' },
    });
    fireEvent.input(screen.getByTestId('dynamic-tag-input'), {
      target: { value: 'joule' },
    });
    fireEvent.click(screen.getByTestId('dynamic-tag-add'));
    fireUi5SelectChange(screen.getByTestId('select-dynamic-verb'), 'AI');
    fireUi5SelectChange(screen.getByTestId('select-dynamic-level'), 'intermediate');
    fireUi5SelectChange(screen.getByTestId('select-dynamic-sort'), 'velocity');
    fireEvent.input(screen.getByTestId('input-dynamic-limit'), {
      target: { value: '4' },
    });

    // Enforce min-1 contentTypes guard: uncheck 'mission' -> 'tutorial' becomes locked
    fireEvent.click(screen.getByTestId('dynamic-kind-mission'));
    const tutorialChip = screen.getByTestId('dynamic-kind-tutorial') as HTMLButtonElement;
    expect(tutorialChip.disabled).toBe(true);
    fireEvent.click(tutorialChip);

    const updatedShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(updatedShelf.dynamicRule).toMatchObject({
      kgConceptSlugs: ['sap-joule'],
      kgCommunityId: 202,
      contentTypes: ['tutorial'],
      tags: ['joule'],
      verb: 'AI',
      experienceLevel: 'intermediate',
      sortBy: 'velocity',
      maxAgeDays: 90,
      limit: 4,
    });

    // Live debounced preview runs against offline KG catalog and updates canvas + store
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-preview-count').textContent).toContain('1 matched');
    });
    expect(screen.getByTestId('dynamic-preview-items').textContent).toContain(
      'Build Your First Business AI Agent in Joule Studio',
    );

    const previewItems = (
      useEditorStore.getState().previewContextOverrides?.dynamicShelfItems as
        | Record<string, ResolvedCardData[]>
        | undefined
    )?.[shelfId];
    expect(previewItems).toHaveLength(1);

    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.contentDocument?.body.textContent).toContain(
      'Build Your First Business AI Agent in Joule Studio',
    );
  });

  it('triggers EMPTY_DYNAMIC_SHELF on 0 hits without fallback, avoids redundant KG queries when editing fallbackItems, and clears when pinned fallback or hide_shelf is set', async () => {
    const previewSpy = vi.fn().mockResolvedValue({
      items: [],
      totalMatched: 0,
      usedFallback: false,
      executionMs: 12,
    });

    const mockAdapter: CurationClientAdapter = {
      searchCuratableContent: vi.fn().mockResolvedValue([
        {
          kind: 'tutorial',
          refSlugOrId: 'fallback-cap-lab',
          title: 'Pinned Fallback CAP Lab',
          summary: 'Guaranteed evergreen fallback card',
          href: '/tutorials/fallback-cap-lab/',
          badge: 'FEATURED',
          kgConceptSlugs: ['sap-cap'],
          tags: ['cap'],
          pagerank: 0.9,
          completions: 1000,
          velocity: 50,
          publishedAt: new Date().toISOString(),
        },
      ]),
      previewDynamicShelf: previewSpy,
      listConceptSuggestions: vi.fn().mockResolvedValue([{ slug: 'sap-cap', title: 'SAP CAP' }]),
    };
    setCurationClientAdapter(mockAdapter);

    const shelfId = createDynamicShelfAndSelect();
    render(<App />);

    // Custom adapter hides offline sample-data banner
    expect(screen.queryByTestId('dynamic-sample-catalog-banner')).toBeNull();

    // Wait for debounced previewDynamicShelf to resolve with 0 hits
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('dynamic-preview-empty')).toBeTruthy();
    });

    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some(
          (d) => d.code === 'EMPTY_DYNAMIC_SHELF' && d.sectionId === shelfId,
        ),
    ).toBe(true);
    expect(useEditorStore.getState().validation.canPublish).toBe(false);

    // Pick a fallback card via CurationPickerDrawer -> stays in DynamicRuleBuilder, does NOT re-query KG!
    fireEvent.click(screen.getByTestId('btn-pick-fallback'));
    await waitFor(() => {
      expect(screen.getByTestId('curation-add-tutorial-fallback-cap-lab')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('curation-add-tutorial-fallback-cap-lab'));
    fireEvent.click(screen.getByTestId('btn-close-curation-picker'));

    expect(screen.getByTestId('dynamic-fallback-badge')).toBeTruthy();
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some(
          (d) => d.code === 'EMPTY_DYNAMIC_SHELF' && d.sectionId === shelfId,
        ),
    ).toBe(false);

    // Verify adding fallbackItems did NOT fire a redundant previewDynamicShelf call
    await new Promise((r) => setTimeout(r, 240));
    expect(previewSpy).toHaveBeenCalledTimes(1);

    // Canvas renders the pinned fallback card
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.contentDocument?.body.textContent).toContain('Pinned Fallback CAP Lab');

    // Remove fallback card and switch fallbackMode to 'hide_shelf'
    const fallbackSlotId = (
      useEditorStore.getState().present.sections.find((s) => s.id === shelfId) as CustomShelfSection
    ).dynamicRule!.fallbackItems[0].slotId;

    act(() => {
      useEditorStore.getState().removePinnedSlot(shelfId, fallbackSlotId, 'fallback');
    });
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'EMPTY_DYNAMIC_SHELF'),
    ).toBe(true);

    fireUi5SelectChange(screen.getByTestId('select-dynamic-fallback-mode'), 'hide_shelf');
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'EMPTY_DYNAMIC_SHELF'),
    ).toBe(false);
  });

  it('shows preview error banner without emitting false EMPTY_DYNAMIC_SHELF on adapter failure, and prunes stale previews on mode switch, delete, and undo/redo', async () => {
    const failingAdapter: CurationClientAdapter = {
      searchCuratableContent: vi.fn().mockResolvedValue([]),
      previewDynamicShelf: vi.fn().mockRejectedValue(new Error('KG service temporarily unavailable')),
      listConceptSuggestions: vi.fn().mockResolvedValue([]),
    };
    setCurationClientAdapter(failingAdapter);

    const shelfId = createDynamicShelfAndSelect();
    render(<App />);

    // Adapter failure surfaces error banner AND does NOT set dynamicShelfItems[shelfId] = [] or emit EMPTY_DYNAMIC_SHELF
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-preview-error').textContent).toContain(
        'KG service temporarily unavailable',
      );
    });
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'EMPTY_DYNAMIC_SHELF'),
    ).toBe(false);
    const dynMapAfterErr = useEditorStore.getState().previewContextOverrides?.dynamicShelfItems as
      | Record<string, ResolvedCardData[]>
      | undefined;
    expect(dynMapAfterErr?.[shelfId]).toBeUndefined();

    // Seed a 0-item preview count, then change rule and undo -> stale preview pruned!
    act(() => {
      useEditorStore.getState().setDynamicShelfPreview(shelfId, []);
    });
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'EMPTY_DYNAMIC_SHELF'),
    ).toBe(true);

    act(() => {
      useEditorStore.getState().updateSection<CustomShelfSection>(shelfId, (sec) => ({
        ...sec,
        dynamicRule: sec.dynamicRule ? { ...sec.dynamicRule, limit: 3 } : undefined,
      }));
      useEditorStore.getState().undo();
    });
    const dynMapAfterUndo = useEditorStore.getState().previewContextOverrides?.dynamicShelfItems as
      | Record<string, ResolvedCardData[]>
      | undefined;
    expect(dynMapAfterUndo?.[shelfId]).toBeUndefined();

    // Switching dataMode away from 'dynamic' prunes stale dynamic preview
    act(() => {
      useEditorStore.getState().setDynamicShelfPreview(shelfId, []);
      useEditorStore.getState().updateSection<CustomShelfSection>(shelfId, (sec) => ({
        ...sec,
        dataMode: 'manual',
      }));
    });
    expect(
      (
        useEditorStore.getState().previewContextOverrides?.dynamicShelfItems as
          | Record<string, ResolvedCardData[]>
          | undefined
      )?.[shelfId],
    ).toBeUndefined();

    // Deleting a dynamic section prunes its stale dynamic preview
    act(() => {
      useEditorStore.getState().updateSection<CustomShelfSection>(shelfId, (sec) => ({
        ...sec,
        dataMode: 'dynamic',
      }));
      useEditorStore.getState().setDynamicShelfPreview(shelfId, []);
      useEditorStore.getState().removeSection(shelfId);
    });
    expect(
      (
        useEditorStore.getState().previewContextOverrides?.dynamicShelfItems as
          | Record<string, ResolvedCardData[]>
          | undefined
      )?.[shelfId],
    ).toBeUndefined();
  });
});
