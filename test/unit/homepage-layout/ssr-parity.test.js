import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import {
  CARD_BADGES,
  createAllDefaultWorkspaceDocuments,
  createDefaultSection,
  createDefaultWorkspaceDocument,
  escapeHtml,
  generateUuid,
  HERO_THEME_TOKENS,
  HERO_VARIANTS,
  isSectionActiveInWindow,
  PAGE_SLUGS,
  renderHomepageLayoutHtml,
  renderSectionHtml,
  resolveCardDisplay,
  SHELF_DENSITIES,
  SHELF_VARIANTS,
} from '../../../packages/homepage-layout/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('@tutorials/homepage-layout — isomorphic zero-React SSR renderer & parity', () => {
  describe('All 8 default portal workspaces', () => {
    it('renders home as <article class="developer-homepage"> with all portal island hooks intact', () => {
      const homeDoc = createDefaultWorkspaceDocument('home');
      const html = renderHomepageLayoutHtml(homeDoc);
      const $ = cheerio.load(html);

      const root = $('article.developer-homepage');
      expect(root.length).toBe(1);
      expect(root.attr('data-page-slug')).toBe('home');
      expect(root.find('.personalized-badge-slot[data-testid="personalized-badge-slot"]').length).toBe(1);

      // Announcement strips with live event island hooks
      expect(root.find('aside.hp-announcement.hp-dtf-banner[data-app="devtoberfest-banner"][data-live-source="devtoberfest"]').length).toBe(1);
      expect(root.find('aside.hp-announcement.hp-te-banner[data-app="teched-banner"][data-live-source="teched"]').length).toBe(1);

      // Hero
      expect(root.find('section.hp-hero.hp-hero-block--compact-gateway[data-hp-theme="sap-horizon-default"]').length).toBe(1);
      expect(root.find('h1.hp-hero-block__headline').text()).toBe('SAP Developers');

      // Native system bands & Vue island mount points
      expect(root.find('nav.verb-spine[data-personalize="verb-order"]').length).toBe(1);
      expect(root.find('[data-island="verb-flip-tile"]').length).toBe(7);
      expect(root.find('section.for-you-row[data-personalize="for-you"]').length).toBe(1);
      expect(root.find('section.homepage-events-band[data-app="homepage-events-band"]').length).toBe(1);
      expect(root.find('#hp-videos [data-island="videos"]').length).toBe(1);
      expect(root.find('section.hp-featured-carousel[data-app="featured-topics-carousel"]').length).toBe(1);
      expect(root.find('#hp-community [data-island="community"]').length).toBe(1);
      expect(root.find('section.hp-topic-clusters[data-app="topic-clusters-band"]').length).toBe(1);
      expect(root.find('footer.hp-directory .hp-directory__col').length).toBe(7);
    });

    it('renders all 7 verb-* workspaces as <article class="verb-page" data-verb="..."> with canonical shelves', () => {
      const allDocs = createAllDefaultWorkspaceDocuments();
      const verbSlugs = PAGE_SLUGS.filter((s) => s !== 'home');
      expect(verbSlugs).toHaveLength(7);

      for (const slug of verbSlugs) {
        const html = renderHomepageLayoutHtml(allDocs[slug]);
        const $ = cheerio.load(html);
        const expectedVerb = slug.replace(/^verb-/, '');

        const root = $('article.verb-page');
        expect(root.length).toBe(1);
        expect(root.attr('data-verb')).toBe(expectedVerb);
        expect(root.attr('data-page-slug')).toBe(slug);

        // Hero header
        expect(root.find('header.verb-page__hero.hp-hero-block--verb-header').length).toBe(1);

        // 4 canonical verb shelves with personalization + explainer hooks
        const shelves = root.find('section.verb-shelf[data-personalize="shelf-rerank"]');
        expect(shelves.length).toBe(4);
        expect(root.find('[data-island="shelf-header-popover"]').length).toBe(4);
        expect(root.find('[data-island="link-explainer-popover"]').length).toBeGreaterThanOrEqual(4);
      }

      // Verify /ai/ structured editorial callout (zero raw HTML)
      const aiHtml = renderHomepageLayoutHtml(allDocs['verb-ai']);
      const $ai = cheerio.load(aiHtml);
      expect($ai('section.hp-editorial-callout[data-hp-theme="joule-purple-gradient"]').length).toBe(1);
      expect($ai('.hp-editorial-callout__step').length).toBe(6);
      expect($ai('.hp-editorial-callout__table tbody tr').length).toBe(4);
      expect($ai('.hp-editorial-callout__ql-chip').length).toBe(5);
      expect($ai('.hp-editorial-callout__footer').text()).toContain('SAP RPT-1');

      // Verify specialized verb-extra-section hubs
      const learnHtml = renderHomepageLayoutHtml(allDocs['verb-learn']);
      expect(cheerio.load(learnHtml)('section.verb-extra--curated-paths').length).toBe(1);

      const operateHtml = renderHomepageLayoutHtml(allDocs['verb-operate']);
      expect(cheerio.load(operateHtml)('section.verb-extra--btp-catalog').length).toBe(1);

      const connectHtml = renderHomepageLayoutHtml(allDocs['verb-connect']);
      expect(cheerio.load(connectHtml)('section.verb-extra--events [data-island="events"][data-mode="full-calendar"]').length).toBe(1);
    });
  });

  describe('Hero variants, Shelf variants, Approved Palettes & CardOverride overlays', () => {
    it('renders all 4 hero variants and all 6 approved [data-hp-theme] palettes cleanly', () => {
      for (const variant of HERO_VARIANTS) {
        const hero = createDefaultSection('hero-banner', {
          variant,
          theme: 'joule-magenta-aurora',
          badgeText: 'LAUNCH',
          headline: `Hero ${variant}`,
          subtitle: 'Subtitle text',
          primaryCta: { label: 'Start now', href: '/tutorial-navigator/' },
          secondaryCta: { label: 'Docs', href: 'https://help.sap.com' },
          heroVisual: { src: '/images/hero.png', imageAlt: 'Developer dashboard' },
        });
        const html = renderSectionHtml(hero);
        const $ = cheerio.load(html);
        const el = $(`[data-section-type="hero-banner"]`);
        expect(el.attr('data-hero-variant')).toBe(variant);
        expect(el.attr('data-hp-theme')).toBe('joule-magenta-aurora');
        expect(el.hasClass(`hp-hero-block--${variant}`)).toBe(true);
        expect(el.find('.hp-hero-block__badge').text()).toBe('LAUNCH');
        expect(el.find('.hp-hero-block__cta--primary').attr('href')).toBe('/tutorial-navigator/');
        expect(el.find('.hp-hero-block__cta--secondary').attr('href')).toBe('https://help.sap.com');
        expect(el.find('.hp-hero-block__visual img').attr('alt')).toBe('Developer dashboard');
      }

      for (const token of HERO_THEME_TOKENS) {
        const strip = createDefaultSection('announcement-strip', {
          theme: token,
          badgeText: 'INFO',
          message: `Theme ${token}`,
          ctaLabel: 'Open',
          ctaHref: '/browse/',
          dismissible: true,
          liveStatusSource: 'manual',
        });
        const html = renderSectionHtml(strip, { dark: true });
        const $ = cheerio.load(html);
        const el = $('aside.hp-announcement');
        expect(el.attr('data-hp-theme')).toBe(token);
        expect(el.attr('data-dark')).toBe('');
        expect(el.find('.hp-announcement__dismiss').length).toBe(1);
      }
    });

    it('renders all 4 shelf variants, comfortable/compact density, and non-destructive CardOverride overlays', () => {
      const resolvedCardsMap = {
        'tutorial:cap-quickstart': {
          title: 'Canonical CAP Title',
          summary: 'Canonical CAP summary',
          href: '/tutorials/cap-quickstart/',
          badge: 'NEW',
        },
        'mission:ai-agents': {
          title: 'Canonical Mission Title',
          summary: 'Canonical mission summary',
          href: '/missions/ai-agents/',
          badge: 'UPDATED',
        },
      };

      for (const variant of SHELF_VARIANTS) {
        for (const density of SHELF_DENSITIES) {
          const shelf = createDefaultSection('custom-shelf', {
            variant,
            density,
            title: `Shelf ${variant}`,
            subtitle: 'Curated subtitle',
            viewAll: { label: 'See all', href: '/tutorial-navigator/' },
            dataMode: 'manual',
            manualItems: [
              {
                slotId: generateUuid(),
                kind: 'tutorial',
                refSlugOrId: 'cap-quickstart',
                requiresLogin: true,
                overrides: {
                  titleOverride: 'Overridden CAP Title',
                  summaryOverride: 'Overridden CAP summary',
                  badgeOverride: 'HANDS_ON',
                  thumbnailOverride: '/images/cap.png',
                  imageAlt: 'CAP architecture diagram',
                  ctaLabelOverride: 'Start lab',
                },
              },
              {
                slotId: generateUuid(),
                kind: 'mission',
                refSlugOrId: 'ai-agents',
                requiresLogin: false,
                overrides: {
                  // Explicit null clears canonical badge
                  badgeOverride: null,
                },
              },
            ],
          });

          const html = renderSectionHtml(shelf, { resolvedCardsMap });
          const $ = cheerio.load(html);
          const sec = $('section.hp-shelf');

          expect(sec.hasClass(`hp-shelf--${variant}`)).toBe(true);
          expect(sec.hasClass(`hp-shelf--density-${density}`)).toBe(true);
          expect(sec.attr('data-shelf-variant')).toBe(variant);
          expect(sec.attr('data-shelf-density')).toBe(density);
          expect(sec.find(`ul.hp-shelf__items--${variant}`).length).toBe(1);

          const cards = sec.find('li.hp-card');
          expect(cards.length).toBe(2);

          // Card 1: overrides applied
          expect(cards.eq(0).find('.hp-card__title').text()).toBe('Overridden CAP Title');
          expect(cards.eq(0).find('.hp-card__summary').text()).toBe('Overridden CAP summary');
          expect(cards.eq(0).find('.badge--hands_on').text()).toBe('HANDS ON');
          expect(cards.eq(0).find('.hp-card__media img').attr('alt')).toBe('CAP architecture diagram');
          expect(cards.eq(0).find('.hp-login-lock').length).toBe(1);
          expect(cards.eq(0).find('.hp-card__cta').text()).toContain('Start lab');
          if (variant === 'split-feature-banner') {
            expect(cards.eq(0).hasClass('hp-card--featured')).toBe(true);
          }

          // Card 2: canonical fields preserved, badge explicitly cleared by badgeOverride: null
          expect(cards.eq(1).find('.hp-card__title').text()).toBe('Canonical Mission Title');
          expect(cards.eq(1).find('.badge').length).toBe(0);
        }
      }
    });

    it('drops active BROKEN links on verb-canonical-shelf unless overridden by linkStatusOverride', () => {
      const shelf = createDefaultSection('verb-canonical-shelf', {
        shelfKey: 'START_HERE',
        variant: 'highlight-grid-3',
        items: [
          {
            slotId: generateUuid(),
            title: 'Healthy Link',
            url: '/tutorial-navigator/',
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
            title: 'Dead Link',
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
            title: 'Overridden Healthy Link',
            url: 'https://recovered.example.com',
            isExternal: true,
            isActive: true,
            requiresLogin: false,
            sortOrder: 30,
            linkStatus: 'BROKEN',
            linkStatusOverride: 'OK',
            personaTags: [],
            personaWeight: 0,
            personaHidden: [],
            overrides: {},
          },
        ],
      });

      const html = renderSectionHtml(shelf, { verbKey: 'BUILD' });
      const $ = cheerio.load(html);
      const titles = $('li.verb-shelf__item .hp-card__title')
        .map((_, el) => $(el).text())
        .get();
      expect(titles).toEqual(['Healthy Link', 'Overridden Healthy Link']);
    });

    it('handles dynamic shelf items, fallback items, and fallbackMode=hide_shelf', () => {
      const dynShelf = createDefaultSection('custom-shelf', {
        title: 'KG Dynamic',
        dataMode: 'dynamic',
        dynamicRule: {
          contentTypes: ['tutorial'],
          kgConceptSlugs: ['sap-cap'],
          tags: [],
          sortBy: 'pagerank',
          maxAgeDays: 365,
          limit: 3,
          fallbackMode: 'hide_shelf',
          fallbackItems: [],
        },
      });

      // Empty dynamic shelf with fallbackMode='hide_shelf' omits in public SSR
      expect(renderSectionHtml(dynShelf, { dynamicShelfItems: {} })).toBe('');

      // Populated dynamic shelf renders resolved cards
      const populatedHtml = renderSectionHtml(dynShelf, {
        dynamicShelfItems: {
          [dynShelf.id]: [
            {
              slotId: generateUuid(),
              kind: 'tutorial',
              refSlugOrId: 'cap-1',
              title: 'Dynamic CAP Guide',
              href: '/tutorials/cap-1/',
              badge: 'FEATURED',
            },
          ],
        },
      });
      const $ = cheerio.load(populatedHtml);
      expect($('.hp-card__title').text()).toBe('Dynamic CAP Guide');
      expect($('.badge--featured').length).toBe(1);
    });
  });

  describe('Visibility, Campaign Window filtering & XSS sanitization', () => {
    it('filters hidden sections and inactive campaignWindow sections in public SSR mode', () => {
      const now = new Date('2026-10-15T12:00:00Z');
      const hiddenSec = createDefaultSection('announcement-strip', {
        visible: false,
        message: 'Should be hidden',
      });
      const futureSec = createDefaultSection('announcement-strip', {
        message: 'Future launch',
        campaignWindow: { startsAt: '2026-11-01T00:00:00Z', endsAt: '2026-11-15T00:00:00Z' },
      });
      const expiredSec = createDefaultSection('announcement-strip', {
        message: 'Expired launch',
        campaignWindow: { startsAt: '2026-09-01T00:00:00Z', endsAt: '2026-09-30T00:00:00Z' },
      });
      const activeSec = createDefaultSection('announcement-strip', {
        message: 'Active TechEd Banner',
        campaignWindow: { startsAt: '2026-10-01T00:00:00Z', endsAt: '2026-10-31T00:00:00Z' },
      });

      expect(isSectionActiveInWindow(futureSec, now)).toBe(false);
      expect(isSectionActiveInWindow(expiredSec, now)).toBe(false);
      expect(isSectionActiveInWindow(activeSec, now)).toBe(true);

      const doc = {
        schemaVersion: 1,
        pageSlug: 'home',
        seoMeta: { title: 'Test', description: 'Test' },
        sections: [hiddenSec, futureSec, expiredSec, activeSec],
      };

      const publicHtml = renderHomepageLayoutHtml(doc, { now });
      expect(publicHtml).not.toContain('Should be hidden');
      expect(publicHtml).not.toContain('Future launch');
      expect(publicHtml).not.toContain('Expired launch');
      expect(publicHtml).toContain('Active TechEd Banner');

      const editorHtml = renderHomepageLayoutHtml(doc, { now, includeHidden: true });
      expect(editorHtml).toContain('Should be hidden');
      expect(editorHtml).toContain('data-hidden="true"');
    });

    it('strictly escapes XSS payloads and strips unsafe URL schemes and unapproved themes', () => {
      expect(escapeHtml(`<script>alert("x")</script>'&`)).toBe(
        '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39;&amp;',
      );

      // Unvalidated hostile raw object passed straight to SSR renderer
      const hostileDoc = {
        schemaVersion: 1,
        pageSlug: 'home',
        seoMeta: { title: 'Hostile', description: 'Hostile' },
        sections: [
          {
            id: 'sec-" onclick="alert(1)',
            type: 'hero-banner',
            visible: true,
            variant: 'centered-spotlight" onmouseover="alert(1)',
            theme: 'legacy-gold" onclick="alert(1)',
            badgeText: '<img src=x onerror=alert(1)>',
            headline: '<script>alert("xss")</script>',
            subtitle: '" onerror="alert(2)',
            primaryCta: { label: '<b>Click</b>', href: 'javascript:alert(1)' },
            secondaryCta: { label: 'Safe', href: '/tutorial-navigator/' },
            heroVisual: { src: 'data:text/html,<script>alert(1)</script>', imageAlt: 'alt' },
          },
          {
            id: generateUuid(),
            type: 'editorial-callout',
            visible: true,
            theme: 'sap-blue-deep',
            heading: '<svg onload=alert(1)>Heading',
            leadText: 'Lead <script>bad()</script>',
            stepsOrPillars: [
              {
                stepNumber: '<b>1</b>',
                title: '<img onerror=alert(1)>',
                description: 'Desc',
                href: 'javascript:void(0)',
              },
            ],
            comparisonRows: [
              {
                path: '<script>p</script>',
                whenToChoose: 'Choose',
                guideLabel: 'Guide',
                guideHref: 'http://insecure.example.com',
              },
            ],
            quickLinks: [
              {
                groupLabel: '<script>g</script>',
                label: 'Evil link',
                href: 'vbscript:msgbox(1)',
              },
            ],
          },
        ],
      };

      const html = renderHomepageLayoutHtml(hostileDoc);
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<svg onload');
      expect(html).not.toContain('javascript:');
      expect(html).not.toContain('vbscript:');
      expect(html).not.toContain('data:text/html');
      expect(html).not.toContain('http://insecure.example.com');
      // Unapproved theme & variant fall back safely
      expect(html).toContain('data-hp-theme="sap-horizon-default"');
      expect(html).toContain('data-hero-variant="compact-gateway"');
      // Safe CTA still renders
      expect(html).toContain('href="/tutorial-navigator/"');
    });

    it('resolveCardDisplay re-validates unsafe URLs and preserves non-destructive overrides', () => {
      const card = resolveCardDisplay(
        {
          slotId: generateUuid(),
          kind: 'external_link',
          refSlugOrId: 'evil',
          customUrl: 'javascript:alert(1)',
          requiresLogin: false,
          overrides: {
            titleOverride: 'Safe Title',
            thumbnailOverride: 'data:image/svg+xml,<svg/>',
            imageAlt: 'Alt',
          },
        },
        {},
      );
      expect(card.title).toBe('Safe Title');
      expect(card.safeHref).toBeNull();
      expect(card.thumbnail).toBeNull();
    });
  });

  describe('CSS layer coverage, React Canvas parity contract & CF bundle', () => {
    it('defines all 6 [data-hp-theme] light+dark palettes, hero/shelf variants, editorial callout, and 7 badges in hugo/assets/css/homepage.css', () => {
      const css = fs.readFileSync(
        path.join(REPO_ROOT, 'hugo', 'assets', 'css', 'homepage.css'),
        'utf8',
      );
      // Zero raw @import statements outside CSS comments (Hugo pipeline rule)
      const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(cssWithoutComments).not.toMatch(/^\s*@import\b/m);

      for (const token of HERO_THEME_TOKENS) {
        expect(css).toContain(`[data-hp-theme="${token}"]`);
        expect(css).toContain(`[data-hp-theme="${token}"][data-dark]`);
      }
      for (const variant of HERO_VARIANTS) {
        expect(css).toContain(`.hp-hero-block--${variant}`);
      }
      for (const variant of SHELF_VARIANTS) {
        expect(css).toContain(`.hp-shelf__items--${variant}`);
      }
      for (const badge of CARD_BADGES) {
        expect(css).toContain(`.badge--${badge.toLowerCase()}`);
      }
      expect(css).toContain('.hp-announcement');
      expect(css).toContain('.hp-editorial-callout__steps-grid');
      expect(css).toContain('.hp-editorial-callout__table');
      expect(css).toContain('.hp-shelf--density-compact');
    });

    it('keeps React Canvas components aligned with SSR structural class & island contracts', () => {
      const canvasDir = path.join(REPO_ROOT, 'app', 'homepage-editor', 'src', 'components', 'canvas');
      const canvasSources = fs
        .readdirSync(canvasDir)
        .filter((f) => f.endsWith('.tsx'))
        .map((f) => fs.readFileSync(path.join(canvasDir, f), 'utf8'))
        .join('\n');

      const requiredContracts = [
        'developer-homepage',
        'verb-page',
        'hp-hero-block',
        'data-hp-theme',
        'hp-announcement',
        'devtoberfest-banner',
        'teched-banner',
        'hp-shelf__items--',
        'hp-card--featured',
        'shelf-rerank',
        'shelf-header-popover',
        'link-explainer-popover',
        'hp-editorial-callout',
        'verb-flip-tile',
        'homepage-events-band',
        'featured-topics-carousel',
        'topic-clusters-band',
        'hp-directory',
      ];

      for (const token of requiredContracts) {
        expect(canvasSources).toContain(token);
      }
    });

    it('bundles renderHomepageLayoutHtml cleanly into srv/lib/_shared/homepage-layout.bundle.mjs (srv only)', async () => {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'bundle-shared.cjs')], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
      });

      const bundlePath = path.join(REPO_ROOT, 'srv', 'lib', '_shared', 'homepage-layout.bundle.mjs');
      expect(fs.existsSync(bundlePath)).toBe(true);
      // Must NOT leak into srv-qa / srv-mcp / srv-sage
      expect(fs.existsSync(path.join(REPO_ROOT, 'srv-qa', 'lib', '_shared', 'homepage-layout.bundle.mjs'))).toBe(false);
      expect(fs.existsSync(path.join(REPO_ROOT, 'srv-mcp', 'lib', '_shared', 'homepage-layout.bundle.mjs'))).toBe(false);
      expect(fs.existsSync(path.join(REPO_ROOT, 'srv-sage', 'lib', '_shared', 'homepage-layout.bundle.mjs'))).toBe(false);

      const mod = await import(`${pathToFileURL(bundlePath).href}?t=${Date.now()}`);
      expect(typeof mod.renderHomepageLayoutHtml).toBe('function');
      expect(typeof mod.renderSectionHtml).toBe('function');
      expect(typeof mod.resolveCardDisplay).toBe('function');

      const rendered = mod.renderHomepageLayoutHtml(mod.createDefaultWorkspaceDocument('home'));
      expect(rendered).toContain('<article class="developer-homepage"');
      expect(rendered).toContain('SAP Developers');
    });
  });
});
