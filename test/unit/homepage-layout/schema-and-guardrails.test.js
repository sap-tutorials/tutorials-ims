import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BLOCK_REGISTRY,
  CARD_BADGES,
  CardOverrideSchema,
  CONTENT_KINDS,
  createAllDefaultWorkspaceDocuments,
  createDefaultSection,
  createDefaultWorkspaceDocument,
  DIAGNOSTIC_CODES,
  DynamicShelfRuleSchema,
  generateUuid,
  getAllowedBlocksForPage,
  getHeroPalette,
  HERO_PALETTE_LIST,
  HERO_THEME_TOKENS,
  HeroThemeTokenSchema,
  HomepageLayoutDocumentSchema,
  isApprovedHeroTheme,
  isLegacyDisallowedTheme,
  isSafeHref,
  KNOWN_PERSONA_TAGS,
  PAGE_SLUGS,
  PAGE_WORKSPACES,
  PROFILE_VOCAB as LAYOUT_PROFILE_VOCAB,
  SafeHrefSchema,
  SECTION_TYPES,
  validateHomepageLayoutDocument,
} from '../../../packages/homepage-layout/index.js';
import { IN_SCOPE_PAGES } from '../../../packages/core/page-key-map.js';
import { PROFILE_VOCAB as CANONICAL_PROFILE_VOCAB } from '../../../srv/lib/branch/profile-fields.js';
import { HOMEPAGE_SHELVES_DEFAULTS } from '../../../srv/lib/homepage/homepage-shelves-defaults.js';

describe('@tutorials/homepage-layout — schema, palettes, 8-workspace defaults & guardrails', () => {
  describe('Workspace metadata & PROFILE_VOCAB drift guards', () => {
    it('registers all 8 v1 workspaces (home + 7 verbs) matching packages/core/page-key-map.js', () => {
      expect(PAGE_SLUGS).toEqual([
        'home',
        'verb-learn',
        'verb-build',
        'verb-integrate',
        'verb-model',
        'verb-operate',
        'verb-ai',
        'verb-connect',
      ]);
      expect(PAGE_WORKSPACES).toHaveLength(8);

      const inScopeByKey = new Map(IN_SCOPE_PAGES.map((p) => [p.key, p.route]));
      for (const ws of PAGE_WORKSPACES) {
        expect(inScopeByKey.get(ws.pageKey)).toBe(ws.route);
      }
    });

    it('keeps PROFILE_VOCAB in strict sync with srv/lib/branch/profile-fields.js', () => {
      expect(LAYOUT_PROFILE_VOCAB).toEqual(CANONICAL_PROFILE_VOCAB);
      expect(KNOWN_PERSONA_TAGS).toContain('role:developer');
      expect(KNOWN_PERSONA_TAGS).toContain('deployment:cloud');
      expect(KNOWN_PERSONA_TAGS).toContain('preferredEventRegion:EMEA');
    });
  });

  describe('Approved SAP Blue & Joule Purple/Pink palette enforcement', () => {
    it('approves all 6 SAP Horizon / Blue / Joule Purple-Pink tokens', () => {
      expect(HERO_THEME_TOKENS).toEqual([
        'sap-horizon-default',
        'sap-blue-deep',
        'sap-sapphire-blue-pink',
        'joule-purple-gradient',
        'joule-magenta-aurora',
        'sap-slate-subtle',
      ]);
      expect(HERO_PALETTE_LIST).toHaveLength(6);
      for (const token of HERO_THEME_TOKENS) {
        expect(isApprovedHeroTheme(token)).toBe(true);
        expect(HeroThemeTokenSchema.safeParse(token).success).toBe(true);
        const pal = getHeroPalette(token);
        expect(pal.lightBackground).toBeTruthy();
        expect(pal.darkBackground).toBeTruthy();
      }
    });

    it('rejects freeform hex colors and legacy SAP gold/yellow/amber tokens', () => {
      const forbidden = [
        '#F0AB00',
        '#E38B16',
        '--sapAccentColor1',
        'sap-gold',
        'legacy-yellow',
        'amber-gradient',
        '#123456',
      ];
      for (const bad of forbidden) {
        expect(isApprovedHeroTheme(bad)).toBe(false);
        expect(HeroThemeTokenSchema.safeParse(bad).success).toBe(false);
      }
      expect(isLegacyDisallowedTheme('#F0AB00')).toBe(true);
      expect(isLegacyDisallowedTheme('#E38B16')).toBe(true);
      expect(isLegacyDisallowedTheme('--sapAccentColor1')).toBe(true);
      expect(isLegacyDisallowedTheme('sap-gold-banner')).toBe(true);
      expect(isLegacyDisallowedTheme('amber')).toBe(true);
    });
  });

  describe('SafeHrefSchema & CardOverrideSchema', () => {
    it('accepts root-relative and https:// URLs and rejects unsafe schemes or traversal', () => {
      expect(isSafeHref('/tutorial-navigator/')).toBe(true);
      expect(isSafeHref('/tutorials/cap-node-quickstart/?tab=1#step2')).toBe(true);
      expect(isSafeHref('https://help.sap.com/docs/joule-studio')).toBe(true);

      const unsafe = [
        'http://insecure.example.com',
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        '//evil.example.com/phish',
        '/../../etc/passwd',
        '/%2e%2e/etc/passwd',
        '/foo/%2e%2e/bar',
        '/%5cevil',
        '/foo\\bar',
        'https://user:pass@example.com/secret',
        'relative/path',
        '',
      ];
      for (const bad of unsafe) {
        expect(isSafeHref(bad)).toBe(false);
        expect(SafeHrefSchema.safeParse(bad).success).toBe(false);
      }
    });

    it('enforces non-empty imageAlt whenever thumbnailOverride is set', () => {
      const bad = CardOverrideSchema.safeParse({
        thumbnailOverride: 'https://developers.sap.com/img/card.png',
      });
      expect(bad.success).toBe(false);

      const blankAlt = CardOverrideSchema.safeParse({
        thumbnailOverride: '/img/card.png',
        imageAlt: '   ',
      });
      expect(blankAlt.success).toBe(false);

      const good = CardOverrideSchema.safeParse({
        titleOverride: 'Custom Campaign Title',
        badgeOverride: 'FEATURED',
        thumbnailOverride: '/img/card.png',
        imageAlt: 'SAP Joule Studio architecture diagram',
      });
      expect(good.success).toBe(true);
    });

    it('validates DynamicShelfRuleSchema bounds and defaults', () => {
      const parsed = DynamicShelfRuleSchema.parse({
        contentTypes: ['tutorial', 'mission'],
        kgConceptSlugs: ['sap-cap', 'sap-hana-cloud'],
      });
      expect(parsed.sortBy).toBe('pagerank');
      expect(parsed.maxAgeDays).toBe(730);
      expect(parsed.limit).toBe(6);
      expect(parsed.fallbackMode).toBe('relax_freshness');

      expect(
        DynamicShelfRuleSchema.safeParse({
          contentTypes: [],
        }).success,
      ).toBe(false);

      expect(
        DynamicShelfRuleSchema.safeParse({
          contentTypes: ['tutorial'],
          limit: 99,
        }).success,
      ).toBe(false);
    });
  });

  describe('14 Registered Block Types & 8 Default Workspace Documents', () => {
    it('registers all 14 block types in BLOCK_REGISTRY and creates valid defaults', () => {
      expect(SECTION_TYPES).toHaveLength(14);
      expect(Object.keys(BLOCK_REGISTRY)).toHaveLength(14);
      expect(CONTENT_KINDS).toHaveLength(10);
      expect(CARD_BADGES).toHaveLength(7);

      for (const type of SECTION_TYPES) {
        const sec = createDefaultSection(type);
        expect(sec.type).toBe(type);
        expect(sec.visible).toBe(true);
      }

      const homeBlocks = getAllowedBlocksForPage('home').map((b) => b.type);
      expect(homeBlocks).toContain('verb-spine');
      expect(homeBlocks).toContain('directory-footer');
      expect(homeBlocks).not.toContain('verb-canonical-shelf');

      const verbBlocks = getAllowedBlocksForPage('verb-ai').map((b) => b.type);
      expect(verbBlocks).toContain('verb-canonical-shelf');
      expect(verbBlocks).toContain('editorial-callout');
      expect(verbBlocks).not.toContain('verb-spine');
    });

    it('produces schema-valid and guardrail-clean default documents for all 8 workspaces', () => {
      const allDocs = createAllDefaultWorkspaceDocuments();
      expect(Object.keys(allDocs)).toEqual([...PAGE_SLUGS]);

      for (const slug of PAGE_SLUGS) {
        const doc = allDocs[slug];
        expect(HomepageLayoutDocumentSchema.safeParse(doc).success).toBe(true);
        const validation = validateHomepageLayoutDocument(doc);
        expect(validation.valid).toBe(true);
        expect(validation.canPublish).toBe(true);
        expect(validation.errorCount).toBe(0);
      }

      // Verify /ai/ has the structured Joule Studio editorial-callout (zero raw HTML)
      const aiDoc = allDocs['verb-ai'];
      const editorial = aiDoc.sections.find((s) => s.type === 'editorial-callout');
      expect(editorial).toBeDefined();
      expect(editorial.stepsOrPillars).toHaveLength(6);
      expect(editorial.comparisonRows).toHaveLength(4);
      expect(editorial.quickLinks.length).toBeGreaterThanOrEqual(4);

      // Verify specialized extra sections on /learn/, /operate/, /connect/
      expect(
        allDocs['verb-learn'].sections.some(
          (s) => s.type === 'verb-extra-section' && s.extraKind === 'curated-paths',
        ),
      ).toBe(true);
      expect(
        allDocs['verb-operate'].sections.some(
          (s) => s.type === 'verb-extra-section' && s.extraKind === 'btp-service-catalog',
        ),
      ).toBe(true);
      expect(
        allDocs['verb-connect'].sections.some(
          (s) => s.type === 'verb-extra-section' && s.extraKind === 'events-calendar',
        ),
      ).toBe(true);
    });

    it('hydrates verb canonical shelves cleanly from real HOMEPAGE_SHELVES_DEFAULTS rows', () => {
      const learnDoc = createDefaultWorkspaceDocument('verb-learn', {
        shelfRows: HOMEPAGE_SHELVES_DEFAULTS,
      });
      const totalItems = learnDoc.sections
        .filter((s) => s.type === 'verb-canonical-shelf')
        .reduce((sum, s) => sum + s.items.length, 0);
      const expectedLearnCount = HOMEPAGE_SHELVES_DEFAULTS.filter(
        (r) => r.verb === 'LEARN',
      ).length;
      expect(totalItems).toBe(expectedLearnCount);

      const res = validateHomepageLayoutDocument(learnDoc);
      expect(res.valid).toBe(true);
    });

    it('sanitizes and skips invalid legacy shelfRows without throwing during cold-start seed', () => {
      const skipped = [];
      const doc = createDefaultWorkspaceDocument('verb-build', {
        shelfRows: [
          {
            ID: 'bad-http',
            verb: 'BUILD',
            shelf: 'START_HERE',
            title: 'Legacy HTTP Link',
            url: 'http://legacy.example.com',
            isActive: true,
          },
          {
            ID: 'good-sanitized',
            verb: 'BUILD',
            shelf: 'START_HERE',
            title: 'T'.repeat(150),
            url: 'https://cap.cloud.sap',
            badge: 'UNKNOWN_LEGACY_BADGE',
            personaTags: ['role:developer', 'cloud:aws'],
            isActive: true,
          },
        ],
        onSkippedRow: (info) => skipped.push(info),
      });

      expect(skipped).toHaveLength(1);
      expect(skipped[0].reason).toContain('unsafe url');
      const startHere = doc.sections.find(
        (s) => s.type === 'verb-canonical-shelf' && s.shelfKey === 'START_HERE',
      );
      expect(startHere.items).toHaveLength(1);
      expect(startHere.items[0].title).toHaveLength(120);
      expect(startHere.items[0].personaTags).toEqual(['role:developer']);
      expect(startHere.items[0].badge).toBeUndefined();
      expect(validateHomepageLayoutDocument(doc).valid).toBe(true);
    });
  });

  describe('Validation Guardrails (Blocking Errors & Advisory Warnings)', () => {
    it('blocks disallowed hero/announcement themes (including legacy gold/yellow)', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      hero.theme = 'sap-gold-legacy';

      const res = validateHomepageLayoutDocument(doc);
      expect(res.canPublish).toBe(false);
      expect(res.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.HERO_THEME_DISALLOWED)).toBe(
        true,
      );
    });

    it('blocks missing alt text on heroVisual and card thumbnailOverride', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      hero.heroVisual = { src: '/images/hero.png', imageAlt: '' };

      const shelf = createDefaultSection('custom-shelf');
      shelf.manualItems[0].overrides = {
        thumbnailOverride: 'https://developers.sap.com/img/thumb.png',
        imageAlt: '',
      };
      doc.sections.push(shelf);

      const res = validateHomepageLayoutDocument(doc);
      const altErrors = res.diagnostics.filter(
        (d) => d.code === DIAGNOSTIC_CODES.MISSING_ALT_TEXT && d.severity === 'error',
      );
      expect(altErrors).toHaveLength(2);
      expect(res.canPublish).toBe(false);
    });

    it('blocks unsafe URL schemes across CTAs and shelf links', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      hero.primaryCta = { label: 'Click', href: 'javascript:alert(1)' };

      const res = validateHomepageLayoutDocument(doc);
      expect(res.canPublish).toBe(false);
      expect(res.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.UNSAFE_URL_SCHEME)).toBe(true);
    });

    it('blocks broken internal tutorial/mission/concept links when knownInternalSlugs is provided', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      hero.primaryCta = { label: 'Read', href: '/tutorials/non-existent-slug/' };

      const res = validateHomepageLayoutDocument(doc, {
        knownInternalSlugs: {
          tutorials: new Set(['cap-node-quickstart']),
        },
      });
      expect(res.canPublish).toBe(false);
      expect(res.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK)).toBe(
        true,
      );
    });

    it('blocks canonical verb links flagged BROKEN unless linkStatusOverride is set, and warns on SLOW', () => {
      const doc = createDefaultWorkspaceDocument('verb-build');
      const startHere = doc.sections.find(
        (s) => s.type === 'verb-canonical-shelf' && s.shelfKey === 'START_HERE',
      );
      startHere.items[0].linkStatus = 'BROKEN';
      startHere.items[1].linkStatus = 'SLOW';

      const res1 = validateHomepageLayoutDocument(doc);
      expect(res1.canPublish).toBe(false);
      expect(res1.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK)).toBe(
        true,
      );
      expect(
        res1.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.SLOW_EXTERNAL_LINK && d.severity === 'warning',
        ),
      ).toBe(true);

      // Admin sets linkStatusOverride = 'OK' -> unblocks publish while SLOW warning remains
      startHere.items[0].linkStatusOverride = 'OK';
      const res2 = validateHomepageLayoutDocument(doc);
      expect(res2.canPublish).toBe(true);
      expect(res2.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.SLOW_EXTERNAL_LINK)).toBe(
        true,
      );
    });

    it('blocks EMPTY_MANUAL_SHELF, EMPTY_DYNAMIC_SHELF, and VERB_CANONICAL_EMPTY', () => {
      const homeDoc = createDefaultWorkspaceDocument('home');
      const emptyManual = createDefaultSection('custom-shelf', {
        title: 'Empty Manual',
        dataMode: 'manual',
        manualItems: [],
      });
      const emptyDynamic = createDefaultSection('custom-shelf', {
        id: generateUuid(),
        title: 'Empty Dynamic',
        dataMode: 'dynamic',
        manualItems: [],
        dynamicRule: {
          contentTypes: ['tutorial'],
          kgConceptSlugs: ['rare-concept'],
          tags: [],
          sortBy: 'pagerank',
          maxAgeDays: 365,
          limit: 6,
          fallbackMode: 'pinned_items',
          fallbackItems: [],
        },
      });
      homeDoc.sections.push(emptyManual, emptyDynamic);

      const resHome = validateHomepageLayoutDocument(homeDoc, {
        dynamicShelfCounts: { [emptyDynamic.id]: 0 },
      });
      expect(resHome.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.EMPTY_MANUAL_SHELF)).toBe(
        true,
      );
      expect(resHome.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.EMPTY_DYNAMIC_SHELF)).toBe(
        true,
      );

      // Switching fallbackMode to 'hide_shelf' clears EMPTY_DYNAMIC_SHELF
      emptyDynamic.dynamicRule.fallbackMode = 'hide_shelf';
      const resHide = validateHomepageLayoutDocument(homeDoc, {
        dynamicShelfCounts: { [emptyDynamic.id]: 0 },
      });
      expect(resHide.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.EMPTY_DYNAMIC_SHELF)).toBe(
        false,
      );

      // Verb workspace with 0 active canonical links triggers VERB_CANONICAL_EMPTY
      const verbDoc = createDefaultWorkspaceDocument('verb-model');
      for (const sec of verbDoc.sections) {
        if (sec.type === 'verb-canonical-shelf') {
          sec.items = [];
        }
      }
      const resVerb = validateHomepageLayoutDocument(verbDoc);
      expect(resVerb.canPublish).toBe(false);
      expect(resVerb.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.VERB_CANONICAL_EMPTY)).toBe(
        true,
      );
    });

    it('blocks CHAR_OVERFLOW_HARD and INVALID_SCHEDULE_WINDOW, and emits CHAR_TRUNCATION_SOFT & UNDERFILLED_GRID warnings', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      // Soft warning (70 chars: >65, <=90)
      hero.headline = 'A'.repeat(70);

      const underfilled = createDefaultSection('custom-shelf', {
        variant: 'highlight-grid-3',
        title: 'Two Cards Only',
      });
      doc.sections.push(underfilled);

      const warnRes = validateHomepageLayoutDocument(doc);
      expect(warnRes.canPublish).toBe(true);
      expect(
        warnRes.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.CHAR_TRUNCATION_SOFT && d.severity === 'warning',
        ),
      ).toBe(true);
      expect(
        warnRes.diagnostics.some(
          (d) => d.code === DIAGNOSTIC_CODES.UNDERFILLED_GRID && d.severity === 'warning',
        ),
      ).toBe(true);

      // Hard overflow (>90 chars) + invalid schedule window
      hero.headline = 'A'.repeat(95);
      const errRes = validateHomepageLayoutDocument(doc, {
        scheduleWindow: {
          now: '2026-12-16T12:00:00Z',
          publishAt: '2026-12-17T12:00:00Z',
          unpublishAt: '2026-12-17T10:00:00Z',
        },
      });
      expect(errRes.canPublish).toBe(false);
      expect(errRes.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.CHAR_OVERFLOW_HARD)).toBe(
        true,
      );
      expect(
        errRes.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW),
      ).toBe(true);
    });

    it('applies Zod defaults before semantic checks when optional fields like dataMode/variant are omitted', () => {
      const doc = createDefaultWorkspaceDocument('home');
      doc.sections.push({
        id: generateUuid(),
        type: 'custom-shelf',
        title: 'Omitted Defaults Shelf',
      });

      const res = validateHomepageLayoutDocument(doc);
      expect(res.canPublish).toBe(false);
      expect(res.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.EMPTY_MANUAL_SHELF)).toBe(
        true,
      );

      // Omitting dynamicRule on a dynamic shelf also blocks with EMPTY_DYNAMIC_SHELF
      const doc2 = createDefaultWorkspaceDocument('home');
      doc2.sections.push({
        id: generateUuid(),
        type: 'custom-shelf',
        title: 'Missing Dynamic Rule',
        dataMode: 'dynamic',
      });
      const res2 = validateHomepageLayoutDocument(doc2);
      expect(res2.canPublish).toBe(false);
      expect(res2.diagnostics.some((d) => d.code === DIAGNOSTIC_CODES.EMPTY_DYNAMIC_SHELF)).toBe(
        true,
      );
    });

    it('rejects duplicate section IDs, duplicate slotIds, and BLOCK_REGISTRY allowedPages/singleton violations', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      const shelf1 = createDefaultSection('custom-shelf');
      const shelf2 = createDefaultSection('custom-shelf');
      // Duplicate slotId across two shelves
      shelf2.manualItems[0].slotId = shelf1.manualItems[0].slotId;
      // Duplicate section id
      const dupHero = { ...hero };
      // Second singleton verb-spine + verb-only block on home
      const secondSpine = createDefaultSection('verb-spine');
      const illegalVerbShelf = createDefaultSection('verb-canonical-shelf');

      doc.sections.push(shelf1, shelf2, dupHero, secondSpine, illegalVerbShelf);
      const res = validateHomepageLayoutDocument(doc);
      expect(res.canPublish).toBe(false);

      const schemaMsgs = res.diagnostics
        .filter((d) => d.code === DIAGNOSTIC_CODES.SCHEMA_INVALID)
        .map((d) => d.message);
      expect(schemaMsgs.some((m) => m.includes('Duplicate section id'))).toBe(true);
      expect(schemaMsgs.some((m) => m.includes('Duplicate card slotId'))).toBe(true);
      expect(schemaMsgs.some((m) => m.includes('Singleton section type "verb-spine"'))).toBe(true);
      expect(schemaMsgs.some((m) => m.includes('only allowed on verb-*'))).toBe(true);
    });

    it('validates internal links against plain arrays, mixed-case Sets, unknown static routes, campaignWindow, and invalid schedule clock', () => {
      const doc = createDefaultWorkspaceDocument('home');
      const hero = doc.sections.find((s) => s.type === 'hero-banner');
      hero.primaryCta = { label: 'OK', href: '/tutorials/CAP-Node-Quickstart/' };
      hero.secondaryCta = { label: 'Typo', href: '/typo-page/' };
      hero.campaignWindow = {
        startsAt: '2026-12-20T12:00:00Z',
        endsAt: '2026-12-19T12:00:00Z',
      };

      const res = validateHomepageLayoutDocument(doc, {
        knownInternalSlugs: {
          tutorials: new Set(['CAP-Node-Quickstart']),
          missions: ['intro-mission'],
        },
        scheduleWindow: {
          now: 'not-a-valid-date',
          publishAt: '2026-12-25T00:00:00Z',
        },
      });

      expect(res.canPublish).toBe(false);
      // Mixed-case tutorial slug matched case-insensitively (NOT flagged)
      expect(
        res.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK &&
            d.fieldPath.includes('primaryCta'),
        ),
      ).toBe(false);
      // Unknown static route /typo-page/ IS flagged
      expect(
        res.diagnostics.some(
          (d) =>
            d.code === DIAGNOSTIC_CODES.BROKEN_INTERNAL_LINK &&
            d.fieldPath.includes('secondaryCta'),
        ),
      ).toBe(true);
      // Both campaignWindow and invalid schedule clock emit INVALID_SCHEDULE_WINDOW
      const schedErrors = res.diagnostics.filter(
        (d) => d.code === DIAGNOSTIC_CODES.INVALID_SCHEDULE_WINDOW,
      );
      expect(schedErrors.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Shared bundle packaging (srv only)', () => {
    it('bundles @tutorials/homepage-layout into srv/lib/_shared/homepage-layout.bundle.mjs and excludes srv-qa/srv-mcp', async () => {
      execFileSync('node', ['scripts/bundle-shared.cjs'], { stdio: 'pipe' });
      const srvBundle = path.resolve('srv/lib/_shared/homepage-layout.bundle.mjs');
      expect(fs.existsSync(srvBundle)).toBe(true);
      expect(fs.existsSync(path.resolve('srv-qa/lib/_shared/homepage-layout.bundle.mjs'))).toBe(
        false,
      );
      expect(fs.existsSync(path.resolve('srv-mcp/lib/_shared/homepage-layout.bundle.mjs'))).toBe(
        false,
      );

      const mod = await import(pathToFileURL(srvBundle).href);
      expect(typeof mod.validateHomepageLayoutDocument).toBe('function');
      expect(typeof mod.createDefaultWorkspaceDocument).toBe('function');
      expect(mod.PAGE_SLUGS).toHaveLength(8);
    });
  });
});
