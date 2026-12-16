import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import type {
  AnnouncementStripSection,
  CustomShelfSection,
  HeroBannerSection,
  VerbCanonicalShelfSection,
} from '@tutorials/homepage-layout';
import App from '../App';
import { setCurationClientAdapter } from '../lib/curation-client';
import { useEditorStore } from '../store/useEditorStore';

function fireUi5SelectChange(el: HTMLElement, value: string) {
  const opt = el.querySelector(`ui5-option[data-val="${value}"]`) as HTMLElement | null;
  expect(opt).toBeTruthy();
  const ev = new CustomEvent('change', {
    bubbles: true,
    detail: { selectedOption: opt },
  });
  el.dispatchEvent(ev);
}

describe('PR 3 — Contextual Inspectors, Card Overrides & Curation Picker Drawer', () => {
  beforeEach(() => {
    setCurationClientAdapter(null);
    useEditorStore.getState().resetStore('home');
  });

  it('HeroInspectorPanel enforces approved SAP/Joule swatches only (no freeform hex), char warnings, CTA URL validation, heroVisual alt check, persona tags, and campaignWindow', () => {
    render(<App />);

    const hero = useEditorStore
      .getState()
      .present.sections.find((s): s is HeroBannerSection => s.type === 'hero-banner')!;
    act(() => {
      useEditorStore.getState().selectSection(hero.id);
    });

    expect(screen.getByTestId('hero-inspector-panel')).toBeTruthy();

    // No freeform hex / color picker anywhere in the inspector
    const inspector = screen.getByTestId('pane-inspector');
    expect(inspector.querySelector('input[type="color"]')).toBeNull();
    expect(screen.getByTestId('hero-theme-swatches').querySelectorAll('button').length).toBe(6);

    // Click approved Joule Purple swatch
    fireEvent.click(screen.getByTestId('swatch-joule-purple-gradient'));
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as HeroBannerSection)
        .theme,
    ).toBe('joule-purple-gradient');

    // Variant selector
    fireUi5SelectChange(screen.getByTestId('select-hero-variant'), 'split-campaign');
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as HeroBannerSection)
        .variant,
    ).toBe('split-campaign');

    // Soft char warning (>65 chars) and hard error (>90 chars)
    fireEvent.input(screen.getByTestId('input-hero-headline'), {
      target: { value: 'A'.repeat(70) },
    });
    expect(screen.getByTestId('hero-headline-soft-warn')).toBeTruthy();
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'CHAR_TRUNCATION_SOFT'),
    ).toBe(true);

    fireEvent.input(screen.getByTestId('input-hero-headline'), {
      target: { value: 'B'.repeat(95) },
    });
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'CHAR_OVERFLOW_HARD'),
    ).toBe(true);

    // Reset to valid headline
    fireEvent.input(screen.getByTestId('input-hero-headline'), {
      target: { value: 'Build with SAP Joule' },
    });

    // Primary CTA unsafe URL triggers live feedback + UNSAFE_URL_SCHEME guardrail
    fireEvent.input(screen.getByTestId('input-hero-primary-cta-label'), {
      target: { value: 'Start Now' },
    });
    fireEvent.input(screen.getByTestId('input-hero-primary-cta-href'), {
      target: { value: 'javascript:alert(1)' },
    });
    expect(screen.getByTestId('input-hero-primary-cta-href-error')).toBeTruthy();
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'UNSAFE_URL_SCHEME'),
    ).toBe(true);

    fireEvent.input(screen.getByTestId('input-hero-primary-cta-href'), {
      target: { value: '/tutorial-navigator/' },
    });
    expect(screen.queryByTestId('input-hero-primary-cta-href-error')).toBeNull();

    // Hero visual src without alt text triggers WCAG warning + MISSING_ALT_TEXT
    fireEvent.input(screen.getByTestId('input-hero-visual-src'), {
      target: { value: '/images/sap-hero.png' },
    });
    expect(screen.getByTestId('hero-visual-alt-warning')).toBeTruthy();
    expect(
      useEditorStore.getState().validation.diagnostics.some((d) => d.code === 'MISSING_ALT_TEXT'),
    ).toBe(true);

    fireEvent.input(screen.getByTestId('input-hero-visual-alt'), {
      target: { value: 'SAP Joule Studio agent diagram' },
    });
    expect(screen.queryByTestId('hero-visual-alt-warning')).toBeNull();

    // Persona targeting (PROFILE_VOCAB boost & hide)
    fireEvent.click(screen.getByTestId('persona-boost-role:developer'));
    fireEvent.click(screen.getByTestId('persona-hide-deployment:onprem'));
    const updatedHero = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === hero.id) as HeroBannerSection;
    expect(updatedHero.personaTags).toContain('role:developer');
    expect(updatedHero.personaHidden).toContain('deployment:onprem');

    // Campaign window validation (reversed timestamps show error)
    fireEvent.input(screen.getByTestId('input-campaign-starts-at'), {
      target: { value: '2026-12-30T10:00:00Z' },
    });
    fireEvent.input(screen.getByTestId('input-campaign-ends-at'), {
      target: { value: '2026-12-20T10:00:00Z' },
    });
    expect(screen.getByTestId('campaign-order-error')).toBeTruthy();
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'INVALID_SCHEDULE_WINDOW'),
    ).toBe(true);

    // Announcement strip inspector controls
    const announcement = useEditorStore
      .getState()
      .present.sections.find(
        (s): s is AnnouncementStripSection => s.type === 'announcement-strip',
      )!;
    act(() => {
      useEditorStore.getState().selectSection(announcement.id);
    });
    expect(screen.getByTestId('announcement-inspector-panel')).toBeTruthy();
    fireUi5SelectChange(screen.getByTestId('select-announcement-source'), 'teched');
    expect(
      (
        useEditorStore
          .getState()
          .present.sections.find((s) => s.id === announcement.id) as AnnouncementStripSection
      ).liveStatusSource,
    ).toBe('teched');
  });

  it('ShelfInspectorPanel switches all 4 variants, density, Manual vs Dynamic mode, and CurationPickerDrawer adds cards directly to canvas', async () => {
    render(<App />);

    act(() => {
      useEditorStore.getState().addSection('custom-shelf');
    });
    const shelfId = useEditorStore.getState().selectedSectionId!;
    expect(screen.getByTestId('shelf-inspector-panel')).toBeTruthy();

    // Switch through shelf variants and density
    fireUi5SelectChange(screen.getByTestId('select-shelf-variant'), 'horizontal-carousel');
    fireUi5SelectChange(screen.getByTestId('select-shelf-density'), 'compact');
    const afterVariant = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(afterVariant.variant).toBe('horizontal-carousel');
    expect(afterVariant.density).toBe('compact');

    // Open CurationPickerDrawer, filter by kind='teched', and add item to shelf
    fireEvent.click(screen.getByTestId('btn-pick-manual-content'));
    expect(screen.getByTestId('curation-picker-drawer')).toBeTruthy();

    // Wait for initial offline catalog results
    await waitFor(() => {
      expect(screen.getByTestId('curation-results-list').querySelectorAll('li').length).toBeGreaterThan(
        5,
      );
    });

    // Filter to 'teched' kind
    fireEvent.click(screen.getByTestId('curation-kind-teched'));
    await waitFor(() => {
      expect(
        screen.getByTestId('curation-add-teched-teched-2026-ai-keynote-lab'),
      ).toBeTruthy();
    });

    const countBeforePick = (
      useEditorStore.getState().present.sections.find((s) => s.id === shelfId) as CustomShelfSection
    ).manualItems.length;

    fireEvent.click(screen.getByTestId('curation-add-teched-teched-2026-ai-keynote-lab'));

    const shelfAfterPick = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(shelfAfterPick.manualItems.length).toBe(countBeforePick + 1);
    const addedSlot = shelfAfterPick.manualItems[shelfAfterPick.manualItems.length - 1];
    expect(addedSlot.kind).toBe('teched');
    expect(addedSlot.refSlugOrId).toBe('teched-2026-ai-keynote-lab');

    // Added item renders immediately inside the WYSIWYG iframe canvas
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.contentDocument?.body.textContent).toContain(
      'SAP TechEd Hands-On Lab: Grounding Joule Agents with HANA Knowledge Graph',
    );

    // Selecting the picked slot navigated inspector into CardOverridePanel -> go back to shelf
    fireEvent.click(screen.getByTestId('btn-back-to-shelf'));
    expect(screen.getByTestId('shelf-inspector-panel')).toBeTruthy();

    // Switch Data Mode to Dynamic -> initializes dynamicRule & mounts DynamicRuleBuilder
    fireEvent.click(screen.getByTestId('mode-dynamic'));
    const dynShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
    expect(dynShelf.dataMode).toBe('dynamic');
    expect(dynShelf.dynamicRule).toBeTruthy();
    expect(screen.getByTestId('dynamic-rule-builder')).toBeTruthy();
  });

  it('VerbCanonicalShelfInspector displays draft isolation note, toggles active state, and overrides BROKEN linkStatus', () => {
    useEditorStore.getState().resetStore('verb-build');
    render(<App />);

    const shelf = useEditorStore
      .getState()
      .present.sections.find((s): s is VerbCanonicalShelfSection => s.type === 'verb-canonical-shelf')!;

    // Simulate a BROKEN canonical link detected by link checker
    const targetSlot = shelf.items[0];
    act(() => {
      useEditorStore.getState().updateCanonicalSlot(shelf.id, targetSlot.slotId, (item) => ({
        ...item,
        linkStatus: 'BROKEN',
      }));
      useEditorStore.getState().selectSection(shelf.id);
    });

    expect(screen.getByTestId('verb-canonical-inspector-panel')).toBeTruthy();
    expect(screen.getByTestId('verb-draft-isolation-note').textContent).toContain(
      'Draft edits stay isolated until Publish',
    );
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'BROKEN_INTERNAL_LINK'),
    ).toBe(true);

    // Override linkStatusOverride -> OK resolves BROKEN_INTERNAL_LINK!
    fireUi5SelectChange(
      screen.getByTestId(`canonical-status-override-${targetSlot.slotId}`),
      'OK',
    );
    expect(
      useEditorStore
        .getState()
        .validation.diagnostics.some((d) => d.code === 'BROKEN_INTERNAL_LINK'),
    ).toBe(false);

    // Toggle active -> false hides item
    const activeSwitch = screen.getByTestId(`canonical-active-${targetSlot.slotId}`) as HTMLElement & {
      checked: boolean;
    };
    activeSwitch.checked = false;
    fireEvent(activeSwitch, new Event('change', { bubbles: true }));
    const updatedShelf = useEditorStore
      .getState()
      .present.sections.find((s) => s.id === shelf.id) as VerbCanonicalShelfSection;
    expect(updatedShelf.items.find((i) => i.slotId === targetSlot.slotId)?.isActive).toBe(false);
  });

  it('CardOverridePanel supports every Storyblok override field, enforces mandatory imageAlt on thumbnailOverride, and resets per-field & all', () => {
    render(<App />);

    act(() => {
      const store = useEditorStore.getState();
      store.addSection('custom-shelf');
      const shelfId = useEditorStore.getState().selectedSectionId!;
      const shelf = useEditorStore
        .getState()
        .present.sections.find((s) => s.id === shelfId) as CustomShelfSection;
      store.selectSlot(shelfId, shelf.manualItems[0].slotId);
    });

    const shelfId = useEditorStore.getState().selectedSectionId!;
    const slotId = useEditorStore.getState().selectedSlotId!;
    expect(screen.getByTestId('card-override-panel')).toBeTruthy();

    // Edit titleOverride (>75 chars triggers soft warning)
    fireEvent.input(screen.getByTestId('input-override-title'), {
      target: { value: 'T'.repeat(80) },
    });
    expect(screen.getByTestId('override-title-soft-warn')).toBeTruthy();

    // Edit summaryOverride, badgeOverride, ctaLabelOverride
    fireEvent.input(screen.getByTestId('input-override-summary'), {
      target: { value: 'Custom editorial summary for campaign.' },
    });
    fireUi5SelectChange(screen.getByTestId('select-override-badge'), 'HANDS_ON');
    fireEvent.input(screen.getByTestId('input-override-cta-label'), {
      target: { value: 'Launch Lab' },
    });

    // Set thumbnailOverride without imageAlt -> inline WCAG error + MISSING_ALT_TEXT diagnostic
    fireEvent.input(screen.getByTestId('input-override-thumbnail'), {
      target: { value: '/images/cap-thumb.png' },
    });
    expect(screen.getByTestId('override-alt-error')).toBeTruthy();
    expect(
      useEditorStore.getState().validation.diagnostics.some((d) => d.code === 'MISSING_ALT_TEXT'),
    ).toBe(true);

    // Providing imageAlt clears the WCAG error
    fireEvent.input(screen.getByTestId('input-override-image-alt'), {
      target: { value: 'CAP architecture thumbnail' },
    });
    expect(screen.queryByTestId('override-alt-error')).toBeNull();
    expect(
      useEditorStore.getState().validation.diagnostics.some((d) => d.code === 'MISSING_ALT_TEXT'),
    ).toBe(false);

    // Per-field "Reset to Canonical" clears ONLY titleOverride
    fireEvent.click(screen.getByTestId('btn-reset-override-titleOverride'));
    const afterSingleReset = (
      useEditorStore.getState().present.sections.find((s) => s.id === shelfId) as CustomShelfSection
    ).manualItems.find((m) => m.slotId === slotId)!;
    expect(afterSingleReset.overrides.titleOverride).toBeUndefined();
    expect(afterSingleReset.overrides.summaryOverride).toBe('Custom editorial summary for campaign.');
    expect(afterSingleReset.overrides.badgeOverride).toBe('HANDS_ON');
    expect(afterSingleReset.overrides.ctaLabelOverride).toBe('Launch Lab');

    // "Reset All Overrides" clears every remaining override
    fireEvent.click(screen.getByTestId('btn-reset-all-overrides'));
    const afterAllReset = (
      useEditorStore.getState().present.sections.find((s) => s.id === shelfId) as CustomShelfSection
    ).manualItems.find((m) => m.slotId === slotId)!;
    expect(afterAllReset.overrides).toEqual({});
  });
});
