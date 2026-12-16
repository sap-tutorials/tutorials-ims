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

  it('configures KG concepts, communityId, contentTypes (min-1 guard), tags, verb, level, sortBy, maxAgeDays, limit, and streams live preview to the canvas', async () => {
    const shelfId = createDynamicShelfAndSelect();
    render(<App />);

    expect(screen.getByTestId('dynamic-rule-builder')).toBeTruthy();

    // Add KG concept via suggestion chip + custom input
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-concept-suggest-sap-joule')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('dynamic-concept-suggest-sap-joule'));
    expect(screen.getByTestId('dynamic-concept-chip-sap-joule')).toBeTruthy();

    // Set kgCommunityId, tags, verb, experienceLevel, sortBy, maxAgeDays, limit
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
    fireEvent.input(screen.getByTestId('input-dynamic-max-age'), {
      target: { value: '90' },
    });
    fireEvent.input(screen.getByTestId('input-dynamic-limit'), {
      target: { value: '4' },
    });

    // Enforce min-1 contentTypes guard: uncheck 'mission' -> 'tutorial' becomes locked
    fireEvent.click(screen.getByTestId('dynamic-kind-mission'));
    const tutorialChip = screen.getByTestId('dynamic-kind-tutorial') as HTMLButtonElement;
    expect(tutorialChip.disabled).toBe(true);
    fireEvent.click(tutorialChip); // should remain selected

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

  it('triggers EMPTY_DYNAMIC_SHELF when live KG preview returns 0 hits without fallback, then clears when pinned fallback or hide_shelf is configured', async () => {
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
      listConceptSuggestions: vi.fn().mockResolvedValue([
        { slug: 'sap-cap', title: 'SAP CAP' },
      ]),
    };
    setCurationClientAdapter(mockAdapter);

    const shelfId = createDynamicShelfAndSelect();
    render(<App />);

    // Wait for debounced previewDynamicShelf to resolve with 0 hits
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalled();
      expect(screen.getByTestId('dynamic-preview-empty')).toBeTruthy();
    });

    // Guardrail validator now flags EMPTY_DYNAMIC_SHELF blocking error!
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some(
          (d) => d.code === 'EMPTY_DYNAMIC_SHELF' && d.sectionId === shelfId,
        ),
    ).toBe(true);
    expect(useEditorStore.getState().validation.canPublish).toBe(false);

    // Pick a fallback card via CurationPickerDrawer -> clears EMPTY_DYNAMIC_SHELF and shows fallback badge
    fireEvent.click(screen.getByTestId('btn-pick-fallback'));
    await waitFor(() => {
      expect(screen.getByTestId('curation-add-tutorial-fallback-cap-lab')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('curation-add-tutorial-fallback-cap-lab'));

    // Return from CardOverridePanel back to shelf inspector
    fireEvent.click(screen.getByTestId('btn-back-to-shelf'));

    await waitFor(() => {
      expect(screen.getByTestId('dynamic-fallback-badge')).toBeTruthy();
    });

    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some(
          (d) => d.code === 'EMPTY_DYNAMIC_SHELF' && d.sectionId === shelfId,
        ),
    ).toBe(false);

    // Canvas renders the pinned fallback card
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.contentDocument?.body.textContent).toContain('Pinned Fallback CAP Lab');

    // Remove fallback card and switch fallbackMode to 'hide_shelf' -> EMPTY_DYNAMIC_SHELF also stays clear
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
});
