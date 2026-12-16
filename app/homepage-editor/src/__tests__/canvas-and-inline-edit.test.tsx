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
  type RenderHomepageLayoutOptions,
} from '@tutorials/homepage-layout';
import App from '../App';
import CanvasDocumentView from '../components/canvas/CanvasDocumentView';
import { useEditorStore } from '../store/useEditorStore';

/**
 * Recursively serializes a DOM tree into a canonical normalized HTML string
 * (sorted attributes, sorted class names, trimmed inter-tag whitespace) so we can
 * assert strict tag/attribute/class/text/structure parity between zero-React SSR
 * HTML and non-interactive React Canvas markup.
 */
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

describe('Same-Origin Preview Canvas, Block Chrome, Inline Editing & SSR Parity', () => {
  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
  });

  it('mounts React Canvas into same-origin sandboxed iframe portal, injects portal CSS, renders default preview context, and syncs viewport & Light/Dark theme', () => {
    render(<App />);

    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('/homepage-editor-ui/canvas-frame.html');
    expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin');

    const iframeDoc = iframe.contentDocument!;
    expect(iframeDoc).toBeTruthy();
    expect(iframeDoc.getElementById('hp-canvas-root')).toBeTruthy();

    // Portal stylesheets + top-clearance WYSIWYG chrome styles injected into iframe head
    expect(iframeDoc.head.querySelector('style[data-hp-injected-css="homepage"]')).toBeTruthy();
    expect(iframeDoc.head.querySelector('style[data-hp-injected-css="sap-theme-vars"]')).toBeTruthy();
    const chromeStyle = iframeDoc.head.querySelector('style[data-hp-injected-css="canvas-chrome"]');
    expect(chromeStyle?.textContent).toContain('.hp-canvas-wysiwyg');
    expect(chromeStyle?.textContent).toContain('padding-top:');

    // Canvas content mounted inside iframe with realistic default preview context
    // (Verb Spine previews & Directory Footer links populated from the 7 verb workspaces)
    expect(iframeDoc.querySelector('article.developer-homepage')).toBeTruthy();
    expect(iframeDoc.body.textContent).toContain('SAP Developers');
    expect(iframeDoc.querySelectorAll('.hp-verb__preview li').length).toBeGreaterThan(0);
    expect(iframeDoc.querySelectorAll('.hp-directory__item').length).toBeGreaterThan(0);

    // Interactive announcement CTA uses <span role="link"> (never <a href> wrapping contentEditable)
    const announcementCta = iframeDoc.querySelector('.hp-announcement__cta');
    expect(announcementCta?.tagName.toLowerCase()).toBe('span');
    expect(announcementCta?.getAttribute('role')).toBe('link');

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

  it('shows hidden sections with data-hidden="true" in WYSIWYG mode and drops them completely in Full SSR Preview mode', () => {
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    const firstSection = useEditorStore.getState().present.sections[0];
    act(() => {
      useEditorStore.getState().toggleSectionVisibility(firstSection.id);
    });

    // In WYSIWYG mode: hidden section stays rendered with dashed chrome + data-hidden="true"
    const chromeWrapper = iframeDoc.querySelector(`[data-chrome-section-id="${firstSection.id}"]`);
    expect(chromeWrapper?.classList.contains('hp-chrome-wrapper--hidden')).toBe(true);
    expect(
      iframeDoc.querySelector(`[data-section-id="${firstSection.id}"]`)?.getAttribute('data-hidden'),
    ).toBe('true');

    // Switch to Full SSR Preview: hidden section is omitted completely from public SSR HTML
    fireEvent.click(screen.getByTestId('btn-canvas-mode'));
    expect(screen.getByTestId('canvas-viewport-frame').getAttribute('data-canvas-mode')).toBe(
      'ssr-preview',
    );
    expect(iframeDoc.querySelector('[data-testid="canvas-ssr-preview"]')).toBeTruthy();
    expect(iframeDoc.querySelector('[data-testid="block-chrome-toolbar"]')).toBeNull();
    expect(iframeDoc.querySelector(`[data-section-id="${firstSection.id}"]`)).toBeNull();
    expect(iframeDoc.querySelector('article.developer-homepage')).toBeTruthy();
    expect(iframeDoc.querySelectorAll('.hp-directory__item').length).toBeGreaterThan(0);

    // Switch back to WYSIWYG restores block chrome and hidden section visibility
    fireEvent.click(screen.getByTestId('btn-canvas-mode'));
    expect(iframeDoc.querySelector('[data-testid="block-chrome-toolbar"]')).toBeTruthy();
    expect(iframeDoc.querySelector(`[data-section-id="${firstSection.id}"]`)).toBeTruthy();
  });

  it('supports BlockChromeOverlay toolbar actions & enforces singleton, 30-section cap, and last-section delete guards', () => {
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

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

    // Delete duplicated section
    fireEvent.click(iframeDoc.querySelector('[data-testid="chrome-delete"]')!);
    expect(useEditorStore.getState().present.sections.length).toBe(countBeforeDup);

    // Guard 1: Singleton system band (verb-spine) disables Duplicate
    const verbSpine = useEditorStore
      .getState()
      .present.sections.find((s) => s.type === 'verb-spine')!;
    act(() => {
      useEditorStore.getState().selectSection(verbSpine.id);
    });
    expect(
      (iframeDoc.querySelector('[data-testid="chrome-duplicate"]') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Guard 2: 30-section cap disables Duplicate even on non-singleton blocks
    act(() => {
      const store = useEditorStore.getState();
      while (useEditorStore.getState().present.sections.length < 30) {
        store.addSection('announcement-strip');
      }
      useEditorStore.getState().selectSection(firstId);
    });
    expect(useEditorStore.getState().present.sections.length).toBe(30);
    expect(
      (iframeDoc.querySelector('[data-testid="chrome-duplicate"]') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Guard 3: Last remaining section disables Delete
    act(() => {
      useEditorStore.getState().commitDocumentChange((doc) => ({
        ...doc,
        sections: [doc.sections[0]],
      }));
      useEditorStore.getState().selectSection(useEditorStore.getState().present.sections[0].id);
    });
    expect(useEditorStore.getState().present.sections.length).toBe(1);
    expect(
      (iframeDoc.querySelector('[data-testid="chrome-delete"]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('supports PlainTextEditable: Enter/blur commit, Esc revert, HTML paste stripping, Undo/Redo, and no-op/empty guards', () => {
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

    // 1. Clearing a required field & blurring restores DOM text with zero undo entries & clean isDirty
    expect(useEditorStore.getState().past.length).toBe(0);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);
    fireEvent.focus(headlineEl);
    headlineEl.textContent = '   ';
    fireEvent.blur(headlineEl);
    expect(headlineEl.textContent).toBe('SAP Developers');
    expect(useEditorStore.getState().past.length).toBe(0);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);

    // 2. Trailing-whitespace no-op edit pushes zero spurious undo steps
    fireEvent.focus(headlineEl);
    headlineEl.textContent = 'SAP Developers   ';
    fireEvent.blur(headlineEl);
    expect(headlineEl.textContent).toBe('SAP Developers');
    expect(useEditorStore.getState().past.length).toBe(0);
    expect(useEditorStore.getState().workspaceMetaBySlug.home.isDirty).toBe(false);

    // 3. Escape reverts unsaved text without committing to store
    fireEvent.focus(headlineEl);
    headlineEl.textContent = 'Temporary Draft Headline';
    fireEvent.keyDown(headlineEl, { key: 'Escape' });
    fireEvent.blur(headlineEl);
    expect(headlineEl.textContent).toBe('SAP Developers');
    expect(useEditorStore.getState().past.length).toBe(0);

    // 4. Enter commits single-line edit via Zustand updateSection
    fireEvent.focus(headlineEl);
    headlineEl.textContent = 'Build with SAP Joule';
    fireEvent.keyDown(headlineEl, { key: 'Enter' });
    fireEvent.blur(headlineEl);
    expect(
      (useEditorStore.getState().present.sections.find((s) => s.id === hero.id) as { headline: string })
        .headline,
    ).toBe('Build with SAP Joule');
    expect(useEditorStore.getState().past.length).toBe(1);

    // 5. Undo & Redo synchronize inline editable DOM text
    fireEvent.click(screen.getByTestId('btn-undo'));
    expect(headlineEl.textContent).toBe('SAP Developers');

    fireEvent.click(screen.getByTestId('btn-redo'));
    expect(headlineEl.textContent).toBe('Build with SAP Joule');

    // 6. Paste strips HTML formatting and inserts plain text only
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

  it('intercepts link clicks in Interactive WYSIWYG mode cleanly in a single handler without navigating', () => {
    useEditorStore.getState().resetStore('verb-build');
    render(<App />);
    const iframe = screen.getByTestId('canvas-iframe') as HTMLIFrameElement;
    const iframeDoc = iframe.contentDocument!;

    const firstCardLink = iframeDoc.querySelector(
      'li.verb-shelf__item a.hp-card__link',
    ) as HTMLAnchorElement;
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

  it('maintains 100% normalized outerHTML parity between zero-React SSR and React Canvas across all 8 defaults + rich fixture', () => {
    const allDefaults = createAllDefaultWorkspaceDocuments();

    // 1. All 8 default workspaces match normalized outerHTML identically
    for (const slug of PAGE_SLUGS) {
      const doc = allDefaults[slug];
      const ssrHtml = renderHomepageLayoutHtml(doc);
      const reactHtml = renderToStaticMarkup(
        <CanvasDocumentView document={doc} interactive={false} />,
      );

      expect(normalizeRootHtml(reactHtml)).toBe(normalizeRootHtml(ssrHtml));
    }

    // 2. Rich Home fixture covering all 4 hero variants, all 4 shelf variants, dynamic + fallback,
    //    editorial-callout, verbDefinitions, featuredTopics, topicClusters, and allShelfRows
    //    (including sortOrder: 0 and an unknown legacy badge that must be filtered identically!)
    const dynamicPopulatedId = generateUuid();
    const dynamicFallbackId = generateUuid();
    const richHomeDoc: HomepageLayoutDocument = {
      schemaVersion: 1,
      pageSlug: 'home',
      seoMeta: { title: 'Rich Showcase', description: 'All variants + dynamic + bands' },
      sections: [
        ...HERO_VARIANTS.map((variant, idx) =>
          createDefaultSection('hero-banner', {
            variant,
            theme: HERO_THEME_TOKENS[idx % HERO_THEME_TOKENS.length],
            badgeText: `V${idx + 1}`,
            headline: `Hero ${variant}`,
            subtitle: 'Hero subtitle',
            primaryCta: { label: 'Primary', href: '/browse/' },
            secondaryCta: { label: 'External', href: 'https://help.sap.com' },
            heroVisual: { src: '/images/hero.png', imageAlt: 'Hero alt' },
          }),
        ),
        createDefaultSection('announcement-strip', {
          theme: 'sap-sapphire-blue-pink',
          badgeText: 'LIVE',
          message: 'SAP TechEd live stream',
          ctaLabel: 'Watch',
          ctaHref: '/teched/',
          dismissible: true,
          liveStatusSource: 'teched',
        }),
        ...SHELF_VARIANTS.map((variant) =>
          createDefaultSection('custom-shelf', {
            variant,
            density: variant === 'compact-link-list' ? 'compact' : 'comfortable',
            title: `Shelf ${variant}`,
            subtitle: 'Curated picks',
            iconName: 'grid',
            viewAll: { label: 'View all', href: '/tutorial-navigator/' },
            manualItems: [
              {
                slotId: generateUuid(),
                kind: 'tutorial',
                refSlugOrId: 'cap-intro',
                requiresLogin: false,
                overrides: {
                  titleOverride: 'CAP Overridden',
                  summaryOverride: 'Overridden summary',
                  badgeOverride: 'HANDS_ON',
                  thumbnailOverride: '/images/cap.png',
                  imageAlt: 'CAP diagram',
                  ctaLabelOverride: 'Start lab',
                },
              },
              {
                slotId: generateUuid(),
                kind: 'mission',
                refSlugOrId: 'ai-path',
                requiresLogin: true,
                overrides: { badgeOverride: null },
              },
            ],
          }),
        ),
        createDefaultSection('custom-shelf', {
          id: dynamicPopulatedId,
          title: 'Dynamic KG Populated',
          dataMode: 'dynamic',
          dynamicRule: {
            contentTypes: ['tutorial'],
            kgConceptSlugs: ['sap-cap'],
            tags: [],
            sortBy: 'pagerank',
            maxAgeDays: 365,
            limit: 2,
            fallbackMode: 'pinned_items',
            fallbackItems: [],
          },
        }),
        createDefaultSection('custom-shelf', {
          id: dynamicFallbackId,
          title: 'Dynamic KG Fallback',
          dataMode: 'dynamic',
          dynamicRule: {
            contentTypes: ['tutorial'],
            kgConceptSlugs: ['rare-topic'],
            tags: [],
            sortBy: 'recent',
            maxAgeDays: 30,
            limit: 3,
            fallbackMode: 'pinned_items',
            fallbackItems: [
              {
                slotId: generateUuid(),
                kind: 'tutorial',
                refSlugOrId: 'cap-intro',
                requiresLogin: false,
                overrides: {},
              },
            ],
          },
        }),
        createDefaultSection('editorial-callout', {
          theme: 'joule-purple-gradient',
          heading: 'Editorial Parity Check',
          leadText: 'Zero raw HTML',
          stepsHeading: 'Phases',
          stepsOrPillars: [
            { stepNumber: '01', title: 'Intent', description: 'Define outcome', href: '/ai/' },
          ],
          comparisonHeading: 'Paths',
          comparisonRows: [
            {
              path: 'Path A',
              whenToChoose: 'Always',
              guideLabel: 'Read guide',
              guideHref: 'https://help.sap.com',
            },
          ],
          quickLinksHeading: 'Links',
          quickLinks: [{ groupLabel: 'Group 1', label: 'Learn', href: '/learn/' }],
          footerNote: 'Footer note',
        }),
        createDefaultSection('verb-spine'),
        createDefaultSection('featured-topics-carousel'),
        createDefaultSection('topic-clusters-band'),
        createDefaultSection('directory-footer', { showLoginLegend: true }),
      ],
    };

    const richOptions: RenderHomepageLayoutOptions = {
      dark: true,
      resolvedCardsMap: {
        'tutorial:cap-intro': {
          title: 'Canonical CAP Intro',
          summary: 'Build with CAP',
          href: '/tutorials/cap-intro/',
          badge: 'NEW',
        },
        'mission:ai-path': {
          title: 'Canonical AI Mission',
          summary: 'Build AI agents',
          href: '/missions/ai-path/',
          badge: 'FEATURED',
        },
      },
      dynamicShelfItems: {
        [dynamicPopulatedId]: [
          {
            slotId: generateUuid(),
            kind: 'tutorial',
            refSlugOrId: 'dyn-1',
            title: 'Dynamic Result 1',
            summary: 'Matched via KG PageRank',
            href: '/tutorials/dyn-1/',
            badge: 'LIVE',
          },
        ],
      },
      verbDefinitions: [
        {
          verbKey: 'LEARN',
          label: 'Learn SAP',
          iconName: 'learning-assistant',
          href: '/learn/',
          sortOrder: 0,
          tagline: 'Start here',
          whyItMatters: 'First paragraph.\n\nSecond paragraph.',
        },
        {
          verbKey: 'BUILD',
          label: 'Build',
          iconName: 'developer-settings',
          href: '/build/',
          sortOrder: 10,
        },
      ],
      shelfDefinitions: [
        {
          shelfKey: 'START_HERE',
          label: 'Start here custom',
          iconName: 'learning-assistant',
          tagline: 'First steps',
          whyItMatters: 'Curated entry points',
        },
      ],
      featuredTopics: {
        etag: '"etag-ft-1"',
        snapshot: [
          {
            conceptSlug: 'sap-cap',
            displayTitle: 'SAP CAP',
            missions: [
              {
                title: 'CAP Mission',
                description: 'Full-stack CAP',
                href: '/missions/cap-mission/',
              },
            ],
          },
        ],
      },
      topicClusters: {
        etag: '"etag-tc-1"',
        clusters: [
          {
            communityFingerprint: 'fp-1',
            label: 'Cloud & AI',
            rationale: 'Core CAP + Joule tutorials',
            items: [
              {
                kind: 'tutorial',
                slug: 'cap-intro',
                title: 'CAP Intro',
                href: '/tutorials/cap-intro/',
              },
            ],
          },
        ],
      },
      allShelfRows: [
        {
          ID: 'row-zero',
          verb: 'LEARN',
          shelf: 'START_HERE',
          title: 'Zero SortOrder First Item',
          url: '/tutorial-navigator/',
          isExternal: false,
          isActive: true,
          requiresLogin: false,
          sortOrder: 0,
          badge: 'LEGACY_GOLD',
          linkStatus: 'OK',
        },
        {
          ID: 'row-ten',
          verb: 'LEARN',
          shelf: 'START_HERE',
          title: 'Second Item With Login',
          url: 'https://learning.sap.com',
          isExternal: true,
          isActive: true,
          requiresLogin: true,
          sortOrder: 10,
          badge: 'NEW',
          linkStatus: 'OK',
        },
      ],
    };

    const ssrRichHome = renderHomepageLayoutHtml(richHomeDoc, richOptions);
    const reactRichHome = renderToStaticMarkup(
      <CanvasDocumentView document={richHomeDoc} interactive={false} dark renderOptions={richOptions} />,
    );
    expect(normalizeRootHtml(reactRichHome)).toBe(normalizeRootHtml(ssrRichHome));
    // Verify sortOrder: 0 placed first and LEGACY_GOLD badge was filtered in both
    expect(ssrRichHome.indexOf('Zero SortOrder First Item')).toBeLessThan(
      ssrRichHome.indexOf('Second Item With Login'),
    );
    expect(reactRichHome).not.toContain('LEGACY_GOLD');

    // 3. Rich Verb fixture with BROKEN + linkStatusOverride + verb-header whyItMatters + shelfDefinitions
    const richVerbDoc: HomepageLayoutDocument = {
      schemaVersion: 1,
      pageSlug: 'verb-learn',
      seoMeta: { title: 'Learn', description: 'Learn SAP' },
      sections: [
        createDefaultSection('hero-banner', {
          variant: 'verb-header',
          theme: 'sap-blue-deep',
          headline: 'Learn',
          subtitle: 'Start building on SAP',
          showVerbWhyItMatters: true,
        }),
        createDefaultSection('verb-canonical-shelf', {
          shelfKey: 'START_HERE',
          variant: 'split-feature-banner',
          items: [
            {
              slotId: generateUuid(),
              shelfEntryId: 'e-ok',
              title: 'Active Link',
              url: '/tutorial-navigator/',
              description: 'Browse tutorials',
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
              shelfEntryId: 'e-broken',
              title: 'Dropped Dead Link',
              url: 'https://dead.example.com',
              isExternal: true,
              isActive: true,
              requiresLogin: false,
              sortOrder: 20,
              linkStatus: 'BROKEN',
              personaTags: [],
              personaWeight: 0,
              personaHidden: [],
              overrides: {},
            },
            {
              slotId: generateUuid(),
              shelfEntryId: 'e-overridden',
              title: 'Recovered Link',
              url: 'https://recovered.example.com',
              isExternal: true,
              isActive: true,
              requiresLogin: true,
              sortOrder: 30,
              linkStatus: 'BROKEN',
              linkStatusOverride: 'OK',
              personaTags: [],
              personaWeight: 0,
              personaHidden: [],
              overrides: { titleOverride: 'Recovered Title Override' },
            },
          ],
        }),
      ],
    };

    const ssrRichVerb = renderHomepageLayoutHtml(richVerbDoc, richOptions);
    const reactRichVerb = renderToStaticMarkup(
      <CanvasDocumentView document={richVerbDoc} interactive={false} dark renderOptions={richOptions} />,
    );
    expect(normalizeRootHtml(reactRichVerb)).toBe(normalizeRootHtml(ssrRichVerb));
    expect(reactRichVerb).not.toContain('Dropped Dead Link');
    expect(reactRichVerb).toContain('Recovered Title Override');
    expect(reactRichVerb).toContain('First paragraph.');
  });
});
