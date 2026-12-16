// test/unit/search-navigator-recall.test.js
//
// Issue #3517: Unit tests for Tutorial Navigator search recall improvements:
//   1. Separator parity between _padCol() and tokenizeSearchPhrase()
//      (S/4HANA, Node.js, fiori-elements, SAP BTP, ABAP environment)
//   2. Safe word-start prefix matching for tokens >= 5 chars (author -> Authoring)
//      while keeping 2–4 char tokens strict whole-word (CAP != Capture, Java != JavaScript)
//      and ranking exact matches ahead of prefix matches
//   3. SAP Naming Center search expansion for CONTEXTUAL codenames ("Steampunk"),
//      unambiguous approved abbreviations ("BTP"), comma-optional reverse names,
//      and stopword guardrails
//   4. Knowledge Graph deterministic CONTEXTUAL naming seeds + KG recall in
//      SearchableItems, getFacets, and search_tutorials (with taskType isolation)
//   5. Semantic Embedding recall (TutorialEmbedding) in SearchableItems,
//      getFacets, and search_tutorials with min-score noise rejection & HANA-safe SQL

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import cds from '@sap/cds';
import { syncNamingCatalog } from '../../srv/lib/naming/naming-sync.js';
import {
  invalidateNamingBundleCache,
  expandQueryWithNaming,
} from '../../srv/lib/naming/naming-queries.js';
import { resolveNamingConceptSeeds } from '../../srv/lib/kg/_search-fetches.js';
import { _resetForTest as resetKgSignal } from '../../srv/lib/search-kg-signal.js';
import {
  _setTestEmbedClient as setSemanticEmbed,
  _resetForTest as resetSemantic,
} from '../../srv/lib/semantic-search.js';
import {
  _resetForTest as resetSearchService,
  _setSemanticRecallTimeoutForTest,
  tokenizeSearchPhrase,
  buildSemanticRankFragment,
} from '../../srv/search-service.js';
import { _resetCacheForTests as resetSearchSettings } from '../../srv/lib/runtime-config/search-settings.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET } = test('serve', 'all', '--in-memory');

const DIMS = 1536;
function unitVec(dim) {
  const v = new Float32Array(DIMS);
  v[dim] = 1;
  return v;
}
function encodeVec(vec) {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

const NAMING_FIXTURE_ROWS = [
  {
    status: 'Approved',
    canonicalName: 'SAP S/4HANA Cloud ABAP environment',
    requestId: '5896#26383',
    brandUrl: 'https://brand.sap.com/naming-center/requests/5896#26383',
    ppmsNumber: '',
    descriptors: '(none); environment',
    relationshipRaw: 'SAP S/4HANA Cloud',
    usageNotes: '',
    definition: 'An environment using the programming language ABAP available for SAP S/4HANA Cloud.',
    usageGuidance: '',
    namingHistory: 'This name fully replaced SAP S/4HANA Cloud, ABAP environment.',
    incorrectTermsRaw: 'Steampunk; SAP S/4 Cloud ABAP environment',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'Yes',
    nameType: 'Software',
    productCategory: 'Enterprise Management',
    industryLob: '',
    approvedDateRaw: 'Jan. 10, 2025 10:00 AM',
  },
  {
    status: 'Approved',
    canonicalName: 'SAP Business AI Platform, ABAP environment',
    requestId: '10022#28788',
    brandUrl: 'https://brand.sap.com/naming-center/requests/10022#28788',
    ppmsNumber: '',
    descriptors: '(none); environment',
    relationshipRaw: 'SAP Business AI Platform',
    usageNotes: '',
    definition: 'Platform-as-a-service for ABAP developers.',
    usageGuidance: '',
    namingHistory: 'This name fully replaced SAP BTP ABAP environment.',
    incorrectTermsRaw: '',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'Yes',
    nameType: 'Software',
    productCategory: 'Technology Platform',
    industryLob: '',
    approvedDateRaw: 'Nov. 01, 2026 10:00 AM',
  },
  {
    status: 'Approved',
    canonicalName: 'SAP Business Technology Platform',
    requestId: '10022',
    brandUrl: 'https://brand.sap.com/naming-center/requests/10022',
    ppmsNumber: '',
    descriptors: 'platform',
    relationshipRaw: 'SAP technology',
    usageNotes: '',
    definition: 'Unified cloud platform for application development, data, and AI.',
    usageGuidance: '',
    namingHistory: 'This name fully replaced SAP Cloud Platform.',
    incorrectTermsRaw: 'Cloud; Build',
    approvedAbbreviation: 'BTP',
    trademark: '',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'Yes',
    nameType: 'Platform',
    productCategory: 'Technology Platform',
    industryLob: '',
    approvedDateRaw: 'Jan. 01, 2021 10:00 AM',
  },
];

const TUTORIAL_IDS = [
  't-3517-s4-abap',
  't-3517-nodejs',
  't-3517-fiori',
  't-3517-btp-abap',
  't-3517-capture',
  't-3517-cap-real',
  't-3517-js',
  't-3517-java',
  't-3517-author-exact',
  't-3517-author-prefix',
  't-3517-kg-only',
  't-3517-sem-only',
  't-3517-btp-full',
];

const TUTORIAL_SLUGS = [
  'abap-s4-cloud-env',
  'node-js-express-app',
  'fiori-elements-travel',
  'btp-abap-console-app',
  'capture-business-events',
  'cap-service-intro',
  'javascript-basics',
  'java-spring-service',
  'author-tutorials-sage',
  'authoring-starter-template',
  'abap-environment-taster',
  'abap-environment-gcts-byog',
  'btp-platform-overview',
];

const MISSION_IDS = ['m-3517-authoring', 'm-3517-authz'];
const CONCEPT_IDS = [
  'c-3517-steampunk',
  'c-3517-btp',
  'c-3517-ambig-1',
  'c-3517-ambig-2',
  'c-3517-ambig-3',
];

describe('Tutorial Navigator search recall & Naming/KG/Semantic integration (#3517)', () => {
  beforeEach(async () => {
    const db = await cds.connect.to('db');
    const {
      NamingEntries,
      NamingTermMappings,
      NamingImportRuns,
      Tutorials,
      Missions,
      Concepts,
      ConceptAliases,
      TutorialConceptLinks,
      TutorialEmbedding,
      ContentCurrent,
      ChatSettings,
      SearchSettings,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(TutorialConceptLinks).where({ concept_ID: { in: CONCEPT_IDS } });
    await DELETE.from(ConceptAliases).where({ concept_ID: { in: CONCEPT_IDS } });
    await DELETE.from(Concepts).where({ ID: { in: CONCEPT_IDS } });
    await DELETE.from(TutorialEmbedding).where({ tutorial_ID: { in: TUTORIAL_IDS } });
    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);
    await DELETE.from(NamingImportRuns);
    await DELETE.from(Tutorials).where({ ID: { in: TUTORIAL_IDS } });
    await DELETE.from(Missions).where({ ID: { in: MISSION_IDS } });
    await DELETE.from(ContentCurrent).where({ slug: { in: TUTORIAL_SLUGS } });
    await DELETE.from(ChatSettings);
    if (SearchSettings) await DELETE.from(SearchSettings);

    invalidateNamingBundleCache();
    resetSearchService();
    resetSearchSettings();
    resetKgSignal();
    await resetSemantic();

    await syncNamingCatalog({
      db,
      entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
      rows: NAMING_FIXTURE_ROWS,
      commit: true,
    });

    await INSERT.into(Tutorials).entries([
      {
        ID: 't-3517-s4-abap',
        legacyId: 95101,
        slug: 'abap-s4-cloud-env',
        title: 'Log into SAP S/4HANA Cloud ABAP environment',
        description: 'Connect ADT to your SAP S/4HANA Cloud ABAP environment instance.',
        primaryTag: 'software-product>sap-s-4hana-cloud-abap-environment',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-nodejs',
        legacyId: 95102,
        slug: 'node-js-express-app',
        title: 'Create a Basic Node.js Application with Express',
        description: 'Build and run a local Node.js web service.',
        primaryTag: 'programming-tool>node-js',
        experienceTag: 'beginner',
        averageTimeToComplete: 20,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-fiori',
        legacyId: 95103,
        slug: 'fiori-elements-travel',
        title: 'Build an SAP Fiori Elements Travel App',
        description: 'Generate a list report with SAP Fiori elements.',
        primaryTag: 'software-product>sap-fiori-elements',
        experienceTag: 'intermediate',
        averageTimeToComplete: 30,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-btp-abap',
        legacyId: 95104,
        slug: 'btp-abap-console-app',
        title: 'Create an ABAP Console App in SAP BTP, ABAP environment',
        description: 'Run your first class in SAP BTP ABAP environment.',
        primaryTag: 'software-product>sap-btp--abap-environment',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-capture',
        legacyId: 95105,
        slug: 'capture-business-events',
        title: 'Capture Business Events with Capability Monitoring',
        description: 'Monitor capacity and capture event payloads.',
        primaryTag: 'topic>events',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-cap-real',
        legacyId: 95106,
        slug: 'cap-service-intro',
        title: 'Build Your First CAP Service',
        description: 'Define CDS entities and expose OData endpoints.',
        primaryTag: 'software-product>sap-cloud-application-programming-model',
        experienceTag: 'beginner',
        averageTimeToComplete: 25,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-js',
        legacyId: 95107,
        slug: 'javascript-basics',
        title: 'JavaScript Fundamentals for UI5 Developers',
        description: 'Modern JavaScript patterns for frontend development.',
        primaryTag: 'programming-tool>javascript',
        experienceTag: 'beginner',
        averageTimeToComplete: 20,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-java',
        legacyId: 95108,
        slug: 'java-spring-service',
        title: 'Build a Java Microservice with Spring Boot',
        description: 'Create and deploy a Java backend service.',
        primaryTag: 'programming-tool>java',
        experienceTag: 'intermediate',
        averageTimeToComplete: 30,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-author-exact',
        legacyId: 95109,
        slug: 'author-tutorials-sage',
        title: 'Author Tutorials with SAGE',
        description: 'Write and validate content using the SAGE extension.',
        primaryTag: 'topic>tutorial-authoring',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-author-prefix',
        legacyId: 95110,
        slug: 'authoring-starter-template',
        title: 'Authoring Starter Template and Syntax Cheat Sheet',
        description: 'Quick-start template for new contributors.',
        primaryTag: 'topic>tutorial-authoring',
        experienceTag: 'beginner',
        averageTimeToComplete: 10,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-kg-only',
        legacyId: 95111,
        slug: 'abap-environment-taster',
        title: 'Get to Know Cloud ABAP Runtime',
        description: 'Explore cloud-optimized developer tooling for modern enterprise extensions.',
        primaryTag: 'programming-tool>abap-development',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-sem-only',
        legacyId: 95112,
        slug: 'abap-environment-gcts-byog',
        title: 'Transport a Software Component Using Any Git Repository',
        description: 'Bring your own Git repository for remote lifecycle management.',
        primaryTag: 'programming-tool>abap-development',
        experienceTag: 'intermediate',
        averageTimeToComplete: 25,
        status: 'ACTIVE',
      },
      {
        ID: 't-3517-btp-full',
        legacyId: 95113,
        slug: 'btp-platform-overview',
        title: 'Explore SAP Business Technology Platform Services',
        description: 'Overview of enterprise cloud capabilities.',
        primaryTag: 'software-product>sap-business-technology-platform',
        experienceTag: 'beginner',
        averageTimeToComplete: 15,
        status: 'ACTIVE',
      },
    ]);

    await INSERT.into(Missions).entries([
      {
        ID: 'm-3517-authoring',
        legacyId: 95201,
        slug: 'tutorial-authoring',
        title: 'Tutorial Authoring',
        description: 'Master single-repo PR authoring, SAGE, and v2 directives.',
        primaryTag: null,
        experienceTag: 'beginner',
        averageTimeToComplete: 120,
        status: 'ACTIVE',
        published: true,
      },
      {
        ID: 'm-3517-authz',
        legacyId: 95202,
        slug: 'kyma-authorization-mission',
        title: 'Multitenant App in Kyma',
        description: 'Consume the Authorization and Trust Management Service.',
        primaryTag: 'SAP Business Technology Platform',
        experienceTag: 'intermediate',
        averageTimeToComplete: 90,
        status: 'ACTIVE',
        published: true,
      },
    ]);

    await INSERT.into(ContentCurrent).entries(TUTORIAL_SLUGS.map((slug) => ({ slug })));
  });

  afterEach(async () => {
    invalidateNamingBundleCache();
    resetSearchService();
    resetSearchSettings();
    resetKgSignal();
    await resetSemantic();
  });

  describe('1. Separator parity between _padCol() and tokenizeSearchPhrase()', () => {
    it('tokenizes punctuated SAP names identically to _padCol() and deduplicates repeated tokens', () => {
      expect(tokenizeSearchPhrase('S/4HANA')).toEqual(['4hana']);
      expect(tokenizeSearchPhrase('S/4')).toEqual(['s 4']);
      expect(tokenizeSearchPhrase('x/y')).toEqual(['x y']);
      expect(tokenizeSearchPhrase('in')).toEqual([]);
      expect(tokenizeSearchPhrase('Node.js')).toEqual(['node', 'js']);
      expect(tokenizeSearchPhrase('fiori-elements')).toEqual(['fiori', 'elements']);
      expect(tokenizeSearchPhrase('SAP BTP, ABAP environment')).toEqual(['sap', 'btp', 'abap', 'environment']);
      expect(tokenizeSearchPhrase('SAP alert notification service on SAP platform')).toEqual([
        'sap', 'alert', 'notification', 'service', 'platform',
      ]);
    });

    it('handles separator-only 1-char queries like S/4 and x/y without returning the entire catalog', async () => {
      const s4Partial = await GET("/search/SearchableItems?$search=S/4&$filter=taskType eq 'TUTORIAL'");
      const s4Slugs = s4Partial.data.value.map((r) => r.slug);
      expect(s4Slugs).toContain('abap-s4-cloud-env');
      expect(s4Slugs).not.toContain('node-js-express-app');

      const xy = await GET("/search/SearchableItems?$search=x/y&$filter=taskType eq 'TUTORIAL'");
      expect(xy.data.value).toEqual([]);
    });

    it('matches S/4HANA, Node.js, fiori-elements, and comma-containing product queries in SearchableItems', async () => {
      const s4 = await GET("/search/SearchableItems?$search=S/4HANA&$filter=taskType eq 'TUTORIAL'");
      expect(s4.data.value.map((r) => r.slug)).toContain('abap-s4-cloud-env');

      const s4Full = await GET(
        "/search/SearchableItems?$search=SAP%20S/4HANA%20Cloud%20ABAP%20environment&$filter=taskType eq 'TUTORIAL'",
      );
      expect(s4Full.data.value.map((r) => r.slug)).toContain('abap-s4-cloud-env');

      const node = await GET("/search/SearchableItems?$search=Node.js&$filter=taskType eq 'TUTORIAL'");
      expect(node.data.value.map((r) => r.slug)).toContain('node-js-express-app');

      const fiori = await GET("/search/SearchableItems?$search=fiori-elements&$filter=taskType eq 'TUTORIAL'");
      expect(fiori.data.value.map((r) => r.slug)).toContain('fiori-elements-travel');

      const btpComma = await GET(
        "/search/SearchableItems?$search=SAP%20BTP,%20ABAP%20environment&$filter=taskType eq 'TUTORIAL'",
      );
      expect(btpComma.data.value.map((r) => r.slug)).toContain('btp-abap-console-app');
    });
  });

  describe('2. Safe prefix matching & exact-vs-prefix ranking', () => {
    it('finds "Tutorial Authoring" mission when searching ?q=author&type=mission and matches facets', async () => {
      const res = await GET(
        "/search/SearchableItems?$search=author&$count=true&$filter=taskType eq 'MISSION'",
      );
      const slugs = res.data.value.map((r) => r.slug);
      expect(slugs).toContain('tutorial-authoring');
      expect(res.data['@odata.count']).toBe(slugs.length);
      // Title prefix match ("Tutorial Authoring", 2.5 + 2 mission boost = 4.5) outranks
      // description-only prefix match ("Authorization", 1.5 + 2 = 3.5).
      expect(slugs[0]).toBe('tutorial-authoring');

      const srv = await cds.connect.to('SearchService');
      const facets = await srv.send({
        event: 'getFacets',
        data: { search: 'author', taskTypes: ['MISSION'] },
      });
      expect(facets.totalCount).toBe(res.data['@odata.count']);
    });

    it('ranks exact whole-word title matches ahead of prefix-only title matches', async () => {
      const res = await GET(
        "/search/SearchableItems?$search=author&$filter=taskType eq 'TUTORIAL'&$select=slug,title,searchScore",
      );
      const exactRow = res.data.value.find((r) => r.slug === 'author-tutorials-sage');
      const prefixRow = res.data.value.find((r) => r.slug === 'authoring-starter-template');
      expect(exactRow).toBeDefined();
      expect(prefixRow).toBeDefined();
      expect(exactRow.searchScore).toBeGreaterThan(prefixRow.searchScore);
    });

    it('keeps 2–4 char tokens strict whole-word (CAP != Capture/Capability, Java != JavaScript)', async () => {
      const cap = await GET("/search/SearchableItems?$search=CAP&$filter=taskType eq 'TUTORIAL'");
      const capSlugs = cap.data.value.map((r) => r.slug);
      expect(capSlugs).toContain('cap-service-intro');
      expect(capSlugs).not.toContain('capture-business-events');

      const java = await GET("/search/SearchableItems?$search=Java&$filter=taskType eq 'TUTORIAL'");
      const javaSlugs = java.data.value.map((r) => r.slug);
      expect(javaSlugs).toContain('java-spring-service');
      expect(javaSlugs).not.toContain('javascript-basics');
    });
  });

  describe('3. Naming Center contextual codenames, abbreviations & comma-tolerant expansion', () => {
    it('expands lowercase "steampunk" (CONTEXTUAL INCORRECT_TERM) to SAP S/4HANA Cloud ABAP environment', async () => {
      const exp = await expandQueryWithNaming('steampunk');
      expect(exp.queryVariants).toContain('SAP S/4HANA Cloud ABAP environment');
      expect(exp.expandedQuery).toContain('SAP S/4HANA Cloud ABAP environment');

      const res = await GET(
        "/search/SearchableItems?$search=steampunk&$count=true&$filter=taskType eq 'TUTORIAL'&$select=slug,title,searchScore",
      );
      const s4Hit = res.data.value.find((r) => r.slug === 'abap-s4-cloud-env');
      expect(s4Hit).toBeDefined();
      // Variant-only match gets positive variant rank instead of 0
      expect(s4Hit.searchScore).toBeGreaterThan(0);

      // MCP search_tutorials shares the exact same expansion
      const srv = await cds.connect.to('SearchService');
      const mcpHits = await srv.send({ event: 'search_tutorials', data: { query: 'steampunk', limit: 10 } });
      expect(mcpHits.map((h) => h.slug)).toContain('abap-s4-cloud-env');
    });

    it('expands unambiguous approved abbreviations ("btp") while ignoring plain-English stopwords ("cloud", "build")', async () => {
      const btp = await expandQueryWithNaming('btp');
      expect(btp.queryVariants).toContain('SAP Business Technology Platform');

      const res = await GET("/search/SearchableItems?$search=btp&$filter=taskType eq 'TUTORIAL'");
      expect(res.data.value.map((r) => r.slug)).toContain('btp-platform-overview');

      // Plain-English stopwords listed in incorrectTermsRaw must NEVER hijack search
      const cloud = await expandQueryWithNaming('cloud');
      expect(cloud.replacements).toEqual([]);
      const build = await expandQueryWithNaming('build');
      expect(build.replacements).toEqual([]);
    });

    it('matches comma-tolerant rules bidirectionally (with or without comma in rule or query)', async () => {
      // Rule has comma ("SAP Business AI Platform, ABAP environment"), query omits comma
      const expNoComma = await expandQueryWithNaming('SAP Business AI Platform ABAP environment');
      expect(expNoComma.queryVariants).toContain('SAP BTP ABAP environment');

      // Rule omits comma ("SAP BTP ABAP environment"), query includes comma
      const expWithComma = await expandQueryWithNaming('SAP BTP, ABAP environment');
      expect(expWithComma.queryVariants).toContain('SAP Business AI Platform, ABAP environment');

      const res = await GET(
        "/search/SearchableItems?$search=SAP%20Business%20AI%20Platform%20ABAP%20environment&$filter=taskType eq 'TUTORIAL'",
      );
      expect(res.data.value.map((r) => r.slug)).toContain('btp-abap-console-app');
    });

    it('preserves HIGH-confidence rules (no stopword regression) and honors HIGH caseSensitive: true', async () => {
      const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
      const [btpEntry] = await SELECT.from(NamingEntries).columns('ID').where({ requestId: '10022' });

      await INSERT.into(NamingTermMappings).entries([
        {
          ID: cds.utils.uuid(),
          entry_ID: btpEntry.ID,
          term: 'workflow',
          termLower: 'workflow',
          kind: 'DEPRECATED_NAME',
          replacementText: 'SAP Build Process Automation',
          confidence: 'HIGH',
          caseSensitive: false,
        },
        {
          ID: cds.utils.uuid(),
          entry_ID: btpEntry.ID,
          term: 'FAST',
          termLower: 'fast',
          kind: 'INCORRECT_TERM',
          replacementText: 'SAP Fast Analytics Engine',
          confidence: 'HIGH',
          caseSensitive: true,
        },
      ]);
      invalidateNamingBundleCache();

      // HIGH rule whose term is in SEARCH_EXPANSION_STOPWORDS still expands
      const wf = await expandQueryWithNaming('workflow tutorial');
      expect(wf.queryVariants).toContain('SAP Build Process Automation tutorial');

      // HIGH caseSensitive: true all-caps acronym does NOT hijack lowercase prose,
      // but DOES expand when typed in uppercase
      const lowerFast = await expandQueryWithNaming('how to build a fast app');
      expect(lowerFast.replacements).toEqual([]);
      const upperFast = await expandQueryWithNaming('configure FAST integration');
      expect(upperFast.queryVariants).toContain('configure SAP Fast Analytics Engine integration');
    });
  });

  describe('4. Knowledge Graph deterministic CONTEXTUAL naming seeds & KG recall', () => {
    it('rejects CONTEXTUAL stopwords and ambiguous 3-char abbreviations in resolveNamingConceptSeeds', async () => {
      const db = await cds.connect.to('db');
      const { Concepts, NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
      const now = new Date().toISOString();

      await INSERT.into(Concepts).entries([
        { ID: 'c-3517-btp', slug: 'sap-btp', name: 'SAP Business Technology Platform', status: 'ACTIVE', publishedAt: now, mergedInto_ID: null },
        { ID: 'c-3517-ambig-1', slug: 'ambig-one', name: 'Ambiguous One', status: 'ACTIVE', publishedAt: now, mergedInto_ID: null },
        { ID: 'c-3517-ambig-2', slug: 'ambig-two', name: 'Ambiguous Two', status: 'ACTIVE', publishedAt: now, mergedInto_ID: null },
        { ID: 'c-3517-ambig-3', slug: 'ambig-three', name: 'Ambiguous Three', status: 'ACTIVE', publishedAt: now, mergedInto_ID: null },
      ]);
      // Link BTP NamingEntry (which has CONTEXTUAL INCORRECT_TERM "Cloud; Build") to c-3517-btp
      await UPDATE(NamingEntries).set({ concept_ID: 'c-3517-btp' }).where({ requestId: '10022' });

      // Insert 3 distinct NamingEntries sharing the ambiguous 3-char CONTEXTUAL abbreviation "XYZ"
      for (let i = 1; i <= 3; i++) {
        const nid = `n-3517-ambig-${i}`;
        await INSERT.into(NamingEntries).entries([{
          ID: nid,
          requestId: `AMBIG-${i}`,
          slug: `ambig-entry-${i}`,
          canonicalName: `Ambiguous Product ${i}`,
          status: 'Approved',
          approvedAbbreviation: 'XYZ',
          concept_ID: `c-3517-ambig-${i}`,
        }]);
        await INSERT.into(NamingTermMappings).entries([{
          ID: cds.utils.uuid(),
          entry_ID: nid,
          term: 'XYZ',
          termLower: 'xyz',
          kind: 'APPROVED_ABBR',
          replacementText: 'XYZ',
          confidence: 'CONTEXTUAL',
          caseSensitive: true,
        }]);
      }

      // Plain-English stopwords ("cloud", "build") must NOT seed via CONTEXTUAL INCORRECT_TERM
      expect(await resolveNamingConceptSeeds(db, 'cloud', 5)).toEqual([]);
      expect(await resolveNamingConceptSeeds(db, 'build a service', 5)).toEqual([]);

      // Ambiguous 3-char abbreviation shared across 3 concepts must NOT seed
      expect(await resolveNamingConceptSeeds(db, 'XYZ', 5)).toEqual([]);

      // Unambiguous approved abbreviation ("BTP") DOES seed
      const btpSeeds = await resolveNamingConceptSeeds(db, 'BTP', 5);
      expect(btpSeeds.some((s) => s.slug === 'sap-btp')).toBe(true);
    });
    it('recalls KG-linked tutorials for "steampunk", keeps getFacets in lock-step, and isolates MISSION filters', async () => {
      const db = await cds.connect.to('db');
      const {
        Concepts,
        NamingEntries,
        TutorialConceptLinks,
        ChatSettings,
      } = cds.entities('com.sap.developers.ims');

      await INSERT.into(Concepts).entries([
        {
          ID: 'c-3517-steampunk',
          slug: 'sap-btp-abap-environment',
          name: 'SAP BTP ABAP Environment (Steampunk)',
          status: 'ACTIVE',
          publishedAt: new Date().toISOString(),
          mergedInto_ID: null,
        },
      ]);
      // Link NamingEntry 5896#26383 (whose CONTEXTUAL INCORRECT_TERM is "Steampunk") to the Concept
      await UPDATE(NamingEntries)
        .set({ concept_ID: 'c-3517-steampunk' })
        .where({ requestId: '5896#26383' });

      await INSERT.into(TutorialConceptLinks).entries([
        {
          ID: cds.utils.uuid(),
          tutorial_ID: 't-3517-kg-only',
          concept_ID: 'c-3517-steampunk',
          predicate: 'teaches',
          confidence: 0.9,
        },
      ]);

      // Verify resolveNamingConceptSeeds resolves CONTEXTUAL INCORRECT_TERM ("steampunk")
      const seeds = await resolveNamingConceptSeeds(db, 'steampunk', 5);
      expect(seeds.some((s) => s.slug === 'sap-btp-abap-environment')).toBe(true);

      // Enable KG rerank/recall in ChatSettings
      await INSERT.into(ChatSettings).entries([
        { ID: 'default', searchKgRerankEnabled: true, semanticSearchEnabled: false },
      ]);
      resetSearchService();
      resetKgSignal();

      const res = await GET(
        "/search/SearchableItems?$search=steampunk&$count=true&$filter=taskType eq 'TUTORIAL'&$select=slug,title,searchScore",
      );
      const slugs = res.data.value.map((r) => r.slug);
      // Recalled purely via KG concept link even though title/description lack "steampunk" & "S/4HANA"!
      expect(slugs).toContain('abap-environment-taster');
      // Also still includes the Naming Center lexical expansion hit!
      expect(slugs).toContain('abap-s4-cloud-env');
      const kgHit = res.data.value.find((r) => r.slug === 'abap-environment-taster');
      expect(kgHit.searchScore).toBeGreaterThan(0);

      // getFacets stays in lock-step with SearchableItems count
      const srv = await cds.connect.to('SearchService');
      const facets = await srv.send({
        event: 'getFacets',
        data: { search: 'steampunk', taskTypes: ['TUTORIAL'] },
      });
      expect(facets.totalCount).toBe(res.data['@odata.count']);

      // Filtering to MISSION must NEVER leak KG-recalled TUTORIAL rows
      const missionRes = await GET(
        "/search/SearchableItems?$search=steampunk&$count=true&$filter=taskType eq 'MISSION'",
      );
      expect(missionRes.data.value).toEqual([]);
      expect(missionRes.data['@odata.count']).toBe(0);
    });
  });

  describe('5. Semantic Embedding recall (TutorialEmbedding)', () => {
    it('recalls high-similarity step embeddings into SearchableItems, getFacets & search_tutorials, while rejecting gibberish', async () => {
      const { TutorialEmbedding, ChatSettings } = cds.entities('com.sap.developers.ims');

      await INSERT.into(TutorialEmbedding).entries([
        {
          ID: cds.utils.uuid(),
          tutorial_ID: 't-3517-sem-only',
          stepNumber: 1,
          stepText: 'Step 1 Introduction — ABAP repositories in Steampunk can use Bring Your Own Git.',
          embeddingModel: 'text-embedding-3-small',
          embedding: encodeVec(unitVec(7)),
        },
      ]);

      await INSERT.into(ChatSettings).entries([
        {
          ID: 'default',
          searchKgRerankEnabled: false,
          semanticSearchEnabled: true,
          embeddingModel: 'text-embedding-3-small',
          embeddingMinScore: 0.25,
        },
      ]);
      resetSearchService();

      // Inject deterministic embedder: queries mentioning "steampunk" align with dim 7 (cosine = 1.0);
      // gibberish queries align with orthogonal dim 99 (cosine = 0.0).
      setSemanticEmbed(async (inputs) =>
        inputs.map((text) => (/steampunk/i.test(text) ? unitVec(7) : unitVec(99))),
      );

      const res = await GET(
        "/search/SearchableItems?$search=steampunk&$count=true&$filter=taskType eq 'TUTORIAL'&$select=slug,title,searchScore",
      );
      const slugs = res.data.value.map((r) => r.slug);
      expect(slugs).toContain('abap-environment-gcts-byog');
      const semHit = res.data.value.find((r) => r.slug === 'abap-environment-gcts-byog');
      expect(semHit.searchScore).toBeGreaterThan(0);

      // Facets count matches SearchableItems count
      const srv = await cds.connect.to('SearchService');
      const facets = await srv.send({
        event: 'getFacets',
        data: { search: 'steampunk', taskTypes: ['TUTORIAL'] },
      });
      expect(facets.totalCount).toBe(res.data['@odata.count']);

      // MCP search_tutorials also surfaces the semantically recalled tutorial
      const mcpHits = await srv.send({ event: 'search_tutorials', data: { query: 'steampunk', limit: 10 } });
      expect(mcpHits.map((h) => h.slug)).toContain('abap-environment-gcts-byog');

      // Gibberish query with orthogonal vector returns 0 results
      const noise = await GET(
        "/search/SearchableItems?$search=xyznonexistent999&$count=true&$filter=taskType eq 'TUTORIAL'",
      );
      expect(noise.data.value).toEqual([]);
      expect(noise.data['@odata.count']).toBe(0);
    });

    it('skips semantic recall for 2-char queries, fails open on rate limit, timeout (no cache poison), and embed errors', async () => {
      const { TutorialEmbedding, ChatSettings, SearchSettings } = cds.entities('com.sap.developers.ims');

      await INSERT.into(TutorialEmbedding).entries([
        {
          ID: cds.utils.uuid(),
          tutorial_ID: 't-3517-sem-only',
          stepNumber: 1,
          stepText: 'Step 1 — Steampunk Git repository transport.',
          embeddingModel: 'text-embedding-3-small',
          embedding: encodeVec(unitVec(7)),
        },
      ]);

      await INSERT.into(ChatSettings).entries([
        {
          ID: 'default',
          searchKgRerankEnabled: false,
          semanticSearchEnabled: true,
          embeddingModel: 'text-embedding-3-small',
          embeddingMinScore: 0.25,
        },
      ]);
      resetSearchService();

      // 1) 2-char query ("ab") must NOT invoke embedder at all
      const embedSpy = vi.fn(async (inputs) => inputs.map(() => unitVec(7)));
      setSemanticEmbed(embedSpy);
      await GET("/search/SearchableItems?$search=ab&$filter=taskType eq 'TUTORIAL'");
      expect(embedSpy).not.toHaveBeenCalled();

      // 2) Timeout fails open AND does NOT poison cache — next fast call succeeds
      resetSearchService();
      _setSemanticRecallTimeoutForTest(25);
      let shouldHang = true;
      setSemanticEmbed(async (inputs) => {
        if (shouldHang) {
          await new Promise((r) => setTimeout(r, 120));
        }
        return inputs.map(() => unitVec(7));
      });
      const timedOut = await GET(
        "/search/SearchableItems?$search=steampunk&$filter=taskType eq 'TUTORIAL'",
      );
      expect(timedOut.data.value.map((r) => r.slug)).not.toContain('abap-environment-gcts-byog');
      // Now make embedder fast again — must NOT be stuck on a cached empty Map
      shouldHang = false;
      _setSemanticRecallTimeoutForTest(null);
      const recovered = await GET(
        "/search/SearchableItems?$search=steampunk&$filter=taskType eq 'TUTORIAL'",
      );
      expect(recovered.data.value.map((r) => r.slug)).toContain('abap-environment-gcts-byog');

      // 3) Embed error fails open to lexical search (no 500)
      resetSearchService();
      await resetSemantic();
      setSemanticEmbed(async () => { throw new Error('AI Core transient 503'); });
      const onError = await GET(
        "/search/SearchableItems?$search=steampunk&$filter=taskType eq 'TUTORIAL'",
      );
      expect(onError.status).toBe(200);
      expect(onError.data.value.map((r) => r.slug)).toContain('abap-s4-cloud-env');

      // 4) Per-IP rate limit exhaustion fails open to lexical search (never 429s Navigator)
      if (SearchSettings) {
        await INSERT.into(SearchSettings).entries([
          { ID: 'default', rateLimitMax: 1, rateLimitWindowMs: 60_000 },
        ]);
      }
      resetSearchSettings();
      resetSearchService();
      await resetSemantic();
      const limSpy = vi.fn(async (inputs) => inputs.map(() => unitVec(7)));
      setSemanticEmbed(limSpy);

      // 1st distinct phrase consumes the single IP token
      const first = await GET("/search/SearchableItems?$search=firstphrase&$filter=taskType eq 'TUTORIAL'");
      expect(first.status).toBe(200);
      expect(first.data.value.map((r) => r.slug)).toContain('abap-environment-gcts-byog');

      // 2nd distinct phrase hits rate limit -> still 200 OK (gracefully skips semantic recall)
      const second = await GET("/search/SearchableItems?$search=secondphrase&$filter=taskType eq 'TUTORIAL'");
      expect(second.status).toBe(200);
      expect(second.data.value.map((r) => r.slug)).not.toContain('abap-environment-gcts-byog');
      expect(limSpy).toHaveBeenCalledTimes(1);
    });

    it('buildSemanticRankFragment emits HANA-safe searched-CASE SQL and strips unsafe slugs', () => {
      const frag = buildSemanticRankFragment(new Map([
        ['valid-slug-1', 0.6817],
        ["bad'slug", 0.99],
        ['zero-score', 0],
      ]));
      expect(frag).toBe("+ 1.50 * (case when slug = 'valid-slug-1' then 0.6817 else 0 end)");
      expect(buildSemanticRankFragment(new Map())).toBe('');
    });
  });
});
