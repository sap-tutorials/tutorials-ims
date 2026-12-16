import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createAllDefaultWorkspaceDocuments,
  createDefaultSection,
  generateUuid,
  HERO_THEME_TOKENS,
  HERO_VARIANTS,
  PAGE_SLUGS,
  renderHomepageLayoutHtml,
  SHELF_VARIANTS,
  type HomepageLayoutDocument,
} from '@tutorials/homepage-layout';
import App from '../App';
import CanvasDocumentView from '../components/canvas/CanvasDocumentView';
import { useEditorStore } from '../store/useEditorStore';

/**
 * Extracts a normalized structural DOM signature (tag, sorted classes, key data-* hooks)
 * so we can assert strict structural & CSS class parity between zero-React SSR HTML
 * and the React Canvas markup across all 8 portal page types.
 */
function extractStructuralSignature(html: string) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const article = doc.body.firstElementChild;
  if (!article) return null;

  const sections = Array.from(article.querySelectorAll('[data-section-id]')).map((el) => ({
    tag: el.tagName.toLowerCase(),
    sectionId: el.getAttribute('data-section-id'),
    sectionType: el.getAttribute('data-section-type'),
    classes: Array.from(el.classList).sort(),
    hpTheme: el.getAttribute('data-hp-theme'),
    heroVariant: el.getAttribute('data-hero-variant'),
    shelfVariant: el.getAttribute('data-shelf-variant'),
    shelfDensity: el.getAttribute('data-shelf-density'),
    liveSource: el.getAttribute('data-live-source'),
    app: el.getAttribute('data-app'),
    personalize: el.getAttribute('data-personalize'),
    islands: Array.from(el.querySelectorAll('[data-island]')).map((n) =>
      n.getAttribute('data-island'),
    ),
    cardCount: el.querySelectorAll('li.hp-card').length,
    featuredCards: el.querySelectorAll('li.hp-card--featured').length,
  }));

  return {
    rootTag: article.tagName.toLowerCase(),
    rootClasses: Array.from(article.classList).sort(),
    pageSlug: article.getAttribute('data-page-slug'),
    verb: article.getAttribute('data-verb'),
    sections,
  };
}

describe('Same-Origin Preview Canvas, Block Chrome, Inline Editing & SSR Parity', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('mounts React Canvas into same-origin iframe portal, injects portal CSS, and syncs viewport & Light/Dark theme', () => {
    render(<App />);

    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('/homepage-editor-ui/canvas-frame.html');

    const iframeDoc = iframe.contentDocument!;
    expect(iframeDoc).toBeTruthy();
    expect(iframeDoc.getElementById('hp-canvas-root')).toBeTruthy();

    // Portal stylesheets injected into iframe head
    expect(iframeDoc.head.querySelector('style[data-hp-injected-css="homepage"]')).toBeTruthy();
    expect(iframeDoc.head.querySelector('style[data-hp-injected-css="sap-theme-vars"]')).toBeTruthy();
    expect(iframeDoc.head.querySelector('style[data-hp-injected-css="canvas-chrome"]')).toBeTruthy();

    // Canvas content mounted inside iframe
    expect(iframeDoc.querySelector('article.developer-homepage')).toBeTruthy();
    expect(iframeDoc.body.textContent).toContain('SAP Developers');

    // Viewport width transitions (1440 / 768 / 375)
    const frame = screen.getByTestId('canvas-viewport-frame');
    expect(frame.style.maxWidth).toBe('1440px');
    fireEvent.click(screen.getByTestId('viewport-tablet'));
    expect(frame.style.maxWidth).toBe('768px');
    fireEvent.click(screen.getByTestId('viewport-mobile'));
    expect(frame.style.maxWidth).toBe('375px');

    // Light -> Dark syncs data-theme, data-dark, and .dark onto iframe documentElement
    expect(iframeDoc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(iframeDoc.documentElement.hasAttribute('data-dark')).toBe(false);

    fireEvent.click(screen.getByTestId('btn-canvas-theme'));
    expect(iframeDoc.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(iframeDoc.documentElement.hasAttribute('data-dark')).toBe(true);
    expect(iframeDoc.documentElement.classList.contains('dark')).toBe(true);

    // Toggle back to light removes data-dark
    fireEvent.click(screen.getByTestId('btn-canvas-theme'));
    expect(iframeDoc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(iframeDoc.documentElement.hasAttribute('data-dark')).toBe(false);
  });

  it('switches cleanly between Interactive WYSIWYG and Full SSR Preview mode', () => {
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    // Default mode: Interactive WYSIWYG (has BlockChromeOverlay & inline editables)
    expect(iframeDoc.querySelector('[data-testid="block-chrome-toolbar"]')).toBeTruthy();
    expect(iframeDoc.querySelector('[data-testid="canvas-ssr-preview"]')).toBeNull();

    // Switch to Full SSR Preview
    fireEvent.click(screen.getByTestId('btn-canvas-mode'));
    expect(screen.getByTestId('canvas-viewport-frame').getAttribute('data-canvas-mode')).toBe(
      'ssr-preview',
    );
    expect(iframeDoc.querySelector('[data-testid="canvas-ssr-preview"]')).toBeTruthy();
    expect(iframeDoc.querySelector('[data-testid="block-chrome-toolbar"]')).toBeNull();
    expect(iframeDoc.querySelector('article.developer-homepage')).toBeTruthy();
    expect(iframeDoc.body.textContent).toContain('SAP Developers');

    // Switch back to WYSIWYG
    fireEvent.click(screen.getByTestId('btn-canvas-mode'));
    expect(iframeDoc.querySelector('[data-testid="block-chrome-toolbar"]')).toBeTruthy();
  });

  it('supports BlockChromeOverlay toolbar actions: Move Up/Down, Duplicate, Hide/Show, Delete', () => {
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    // Select the first section (announcement-strip)
    const initialSections = useEditorStore.getState().present.sections;
    const firstId = initialSections[0].id;
    const secondId = initialSections[1].id;

    // Move Up disabled on index 0; Move Down moves it to index 1
    const moveUpBtn = iframeDoc.querySelector('[data-testid="chrome-move-up"]') as HTMLButtonElement;
    const moveDownBtn = iframeDoc.querySelector('[data-testid="chrome-move-down"]') as HTMLButtonElement;
    expect(moveUpBtn.disabled).toBe(true);
    expect(moveDownBtn.disabled).toBe(false);

    fireEvent.click(moveDownBtn);
    expect(useEditorStore.getState().present.sections[0].id).toBe(secondId);
    expect(useEditorStore.getState().present.sections[1].id).toBe(firstId);

    // Move Up returns it to index 0
    fireEvent.click(iframeDoc.querySelector('[data-testid="chrome-move-up"]')!);
    expect(useEditorStore.getState().present.sections[0].id).toBe(firstId);

    // Duplicate non-singleton announcement-strip
    const countBeforeDup = useEditorStore.getState().present.sections.length;
    fireEvent.click(iframeDoc.querySelector('[data-testid="chrome-duplicate"]')!);
    expect(useEditorStore.getState().present.sections.length).toBe(countBeforeDup + 1);

    // Hide / Show toggle
    const duplicatedId = useEditorStore.getState().selectedSectionId!;
    fireEvent.click(iframeDoc.querySelector('[data-testid="chrome-toggle-visibility"]')!);
    expect(
      useEditorStore.getState().present.sections.find((s) => s.id === duplicatedId)?.visible,
    ).toBe(false);
    expect(iframeDoc.querySelector(`[data-chrome-section-id="${duplicatedId}"]`)?.classList.contains('hp-chrome-wrapper--hidden')).toBe(true);

    // Delete duplicated section
    fireEvent.click(iframeDoc.querySelector('[data-testid="chrome-delete"]')!);
    expect(useEditorStore.getState().present.sections.length).toBe(countBeforeDup);

    // Singleton system band (verb-spine) has Duplicate disabled
    const verbSpine = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'verb-spine')!;
    act(() => {
      useEditorStore.getState().selectSection(verbSpine.id);
    });
    const dupSingletonBtn = iframeDoc.querySelector(
      '[data-testid="chrome-duplicate"]',
    ) as HTMLButtonElement;
    expect(dupSingletonBtn.disabled).toBe(true);
  });

  it('supports PlainTextEditable: Enter/blur commit, Esc revert, HTML paste stripping, and Undo/Redo', () => {
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    const hero = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'hero-banner')!;
    const headlineEl = iframeDoc.querySelector(
      `[data-testid="inline-hero-headline-${hero.id}"]`,
    ) as HTMLElement;
    expect(headlineEl).toBeTruthy();

    // 1. Escape reverts unsaved text without committing to store
    fireEvent.focus(headlineEl);
    headlineEl.textContent = 'Temporary Draft Headline';
    fireEvent.keyDown(headlineEl, { key: 'Escape' });
    fireEvent.blur(headlineEl);
    expect(headlineEl.textContent).toBe('SAP Developers');
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as { headline: string })
        .headline,
    ).toBe('SAP Developers');

    // 2. Enter commits single-line edit via Zustand updateSection
    fireEvent.focus(headlineEl);
    headlineEl.textContent = 'Build with SAP Joule';
    fireEvent.keyDown(headlineEl, { key: 'Enter' });
    fireEvent.blur(headlineEl);
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as { headline: string })
        .headline,
    ).toBe('Build with SAP Joule');

    // 3. Undo & Redo synchronize inline editable DOM text
    fireEvent.click(screen.getByTestId('btn-undo'));
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as { headline: string })
        .headline,
    ).toBe('SAP Developers');
    expect(headlineEl.textContent).toBe('SAP Developers');

    fireEvent.click(screen.getByTestId('btn-redo'));
    expect(headlineEl.textContent).toBe('Build with SAP Joule');

    // 4. Paste strips HTML formatting and inserts plain text only
    fireEvent.focus(headlineEl);
    headlineEl.textContent = '';
    fireEvent.paste(headlineEl, {
      clipboardData: {
        getData: (type: string) =>
          type === 'text/html'
            ? '<b>Bold</b> <i>SAP</i> <script>alert(1)</script>Devs'
            : '',
      },
    });
    fireEvent.blur(headlineEl);
    const afterPaste = (
      useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as {
        headline: string;
      }
    ).headline;
    expect(afterPaste).not.toContain('<b>');
    expect(afterPaste).not.toContain('<script>');
    expect(afterPaste).toContain('Bold');
    expect(afterPaste).toContain('SAP');
  });

  it('intercepts link clicks in Interactive WYSIWYG mode to select the clicked card/section instead of navigating', () => {
    useEditorStore.getState().resetStore('verb-build');
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    const firstCardLink = iframeDoc.querySelector('li.verb-shelf__item a.hp-card__link') as HTMLAnchorElement;
    expect(firstCardLink).toBeTruthy();

    const li = firstCardLink.closest('li')!;
    const expectedSlotId = li.getAttribute('data-slot-id')!;
    const expectedSectionId = li.closest('[data-section-id]')!.getAttribute('data-section-id')!;

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    firstCardLink.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(useEditorStore.getState().selectedSectionId).toBe(expectedSectionId);
    expect(useEditorStore.getState().selectedSlotId).toBe(expectedSlotId);
  });

  it('maintains 100% structural DOM & CSS class parity between zero-React SSR and React Canvas across all 8 page types + all variants', () => {
    const allDefaults = createAllDefaultWorkspaceDocuments();

    for (const slug of PAGE_SLUGS) {
      const doc = allDefaults[slug];
      const ssrHtml = renderHomepageLayoutHtml(doc);
      const reactHtml = renderToStaticMarkup(
        <CanvasDocumentView document={doc} interactive={false} />,
      );

      expect(extractStructuralSignature(reactHtml)).toEqual(extractStructuralSignature(ssrHtml));
    }

    // Custom showcase document exercising all 4 hero variants, all 4 shelf variants,
    // all 6 palettes, and editorial-callout
    const showcaseDoc: HomepageLayoutDocument = {
      schemaVersion: 1,
      pageSlug: 'home',
      seoMeta: { title: 'Showcase', description: 'All variants' },
      sections: [
        ...HERO_VARIANTS.map((variant, idx) =>
          createDefaultSection('hero-banner', {
            variant,
            theme: HERO_THEME_TOKENS[idx % HERO_THEME_TOKENS.length],
            badgeText: `V${idx + 1}`,
            headline: `Hero ${variant}`,
            subtitle: 'Subtitle',
            primaryCta: { label: 'Go', href: '/browse/' },
          }),
        ),
        ...SHELF_VARIANTS.map((variant) =>
          createDefaultSection('custom-shelf', {
            variant,
            density: variant === 'compact-link-list' ? 'compact' : 'comfortable',
            title: `Shelf ${variant}`,
            manualItems: [
              {
                slotId: generateUuid(),
                kind: 'tutorial',
                refSlugOrId: 'cap-intro',
                customUrl: '/tutorials/cap-intro/',
                requiresLogin: false,
                overrides: { titleOverride: 'CAP Intro', badgeOverride: 'HANDS_ON' },
              },
              {
                slotId: generateUuid(),
                kind: 'mission',
                refSlugOrId: 'ai-path',
                customUrl: '/missions/ai-path/',
                requiresLogin: true,
                overrides: { titleOverride: 'AI Path', badgeOverride: 'LIVE' },
              },
            ],
          }),
        ),
        createDefaultSection('editorial-callout', {
          theme: 'joule-purple-gradient',
          heading: 'Editorial Parity Check',
          leadText: 'Zero raw HTML',
          stepsOrPillars: [{ stepNumber: '01', title: 'Step 1', description: 'Desc' }],
          comparisonRows: [
            {
              path: 'Path A',
              whenToChoose: 'Always',
              guideLabel: 'Read',
              guideHref: '/browse/',
            },
          ],
          quickLinks: [{ groupLabel: 'Group', label: 'Link', href: '/learn/' }],
        }),
      ],
    };

    const ssrShowcase = renderHomepageLayoutHtml(showcaseDoc, { dark: true });
    const reactShowcase = renderToStaticMarkup(
      <CanvasDocumentView document={showcaseDoc} interactive={false} dark />,
    );
    expect(extractStructuralSignature(reactShowcase)).toEqual(
      extractStructuralSignature(ssrShowcase),
    );
  });
});
