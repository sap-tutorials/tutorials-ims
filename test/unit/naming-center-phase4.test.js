// test/unit/naming-center-phase4.test.js
//
// Phase 4 unit tests for SAP Naming Center ecosystem integrations (#3384):
//   - Knowledge Graph `Concepts` <-> `NamingEntries` linking, description
//     seeding, and `ConceptAliases` (`source: 'NAMING_CENTER'`) + `aliasSearchBlob`
//     materialization (`linkConceptsToNaming` + `POST /admin/linkNamingToConcepts`)
//   - Public `/build/glossary` feed (`buildGlossaryFeed` + `GET /build/glossary`)
//     enforcing the public-safe visibility boundary
//   - Public MCP/OData `lookup_sap_term` on `SearchService` (`GET /search/lookup_sap_term`)
//     enforcing the public-safe visibility boundary
//   - Joule RAG & search query expansion (`expandQueryWithNaming`)
//   - Tutorial Freshness Detector deterministic naming pre-pass (`scanProductNaming`)

import { describe, it, expect, beforeEach } from 'vitest';
import cds from '@sap/cds';
import { syncNamingCatalog } from '../../srv/lib/naming/naming-sync.js';
import { invalidateNamingBundleCache, expandQueryWithNaming } from '../../srv/lib/naming/naming-queries.js';
import { linkConceptsToNaming, buildGlossaryFeed } from '../../srv/lib/naming/link-concepts-to-naming.js';
import { scanProductNaming } from '../../srv/lib/freshness-detector.js';
import { buildMcpManifest } from '../../srv/mcp/mcp-manifest.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET, POST } = test('serve', 'all', '--in-memory');

const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };

const SAMPLE_ROWS = [
  {
    status: 'Approved',
    canonicalName: 'SAP Cloud Application Programming Model',
    requestId: '7815',
    brandUrl: 'https://brand.sap.com/naming-center/requests/7815',
    ppmsNumber: '73554900100800002658',
    descriptors: '(none); model; framework',
    relationshipRaw: 'SAP BTP; cloud solutions from SAP',
    usageNotes: 'After first mention, you can abbreviate to CAP.\nDo not precede abbreviation with SAP. Incorrect: SAP CAP.',
    definition: 'This names a framework of tools, languages, and libraries designed to help developers rapidly build enterprise applications.',
    usageGuidance: 'After first mention, you can abbreviate to CAP. Do not precede abbreviation with SAP. Incorrect: SAP CAP.',
    namingHistory: '',
    incorrectTermsRaw: 'SAP Cloud APM; SAP CAP',
    approvedAbbreviation: 'CAP',
    trademark: '',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'No',
    nameType: 'Technology',
    productCategory: 'Technology Platform',
    industryLob: 'Enterprise Technology',
    approvedDateRaw: 'Nov. 08, 2018 05:14 PM',
  },
  {
    status: 'Approved',
    canonicalName: 'SAP Integration Suite',
    requestId: '19758',
    brandUrl: 'https://brand.sap.com/naming-center/requests/19758',
    ppmsNumber: '73554900100800003241',
    descriptors: '(none); services; suite',
    relationshipRaw: 'SAP technology; SAP HANA',
    usageNotes: 'Do not add "BTP" to the name. Incorrect: SAP BTP Integration Suite.',
    definition: 'This names a suite of services that is available as four different priced editions.',
    usageGuidance: 'Do not omit the word "Suite". Do not add "BTP" to the name.',
    namingHistory: 'This name fully replaced SAP Cloud Platform Integration Suite, effective January 27, 2021.',
    incorrectTermsRaw: 'SAP BTP Integration Suite; SIS',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'Yes',
    nameType: 'Service',
    productCategory: 'Technology Platform',
    industryLob: 'Application Development and Integration',
    approvedDateRaw: 'Sep. 08, 2026 06:54 AM',
  },
  {
    status: 'Approved',
    canonicalName: 'SAP alert notification service on SAP platform',
    requestId: '10022#29152',
    brandUrl: 'https://brand.sap.com/naming-center/requests/10022#29152',
    ppmsNumber: '',
    descriptors: 'service',
    relationshipRaw: 'SAP Business AI Platform',
    usageNotes: 'Unbranded lowercase service name.',
    definition: 'This names a service that delivers real-time notifications.',
    usageGuidance: 'Use lowercase for alert notification service.',
    namingHistory: 'This name fully replaced SAP Alert Notification Service on SAP BTP "https://brand.sap.com/naming-center/requests/19632", Nov-2026',
    incorrectTermsRaw: 'SAP DevOps alert notification; SAP ANS',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'Yes',
    translationNote: '',
    onPriceList: 'No',
    nameType: 'Service',
    productCategory: 'Technology Platform',
    industryLob: 'Cross Line Of Business',
    approvedDateRaw: 'Nov. 12, 2026 10:00 AM',
  },
  {
    status: 'Approved',
    canonicalName: 'Joule',
    requestId: '12976',
    brandUrl: 'https://brand.sap.com/naming-center/requests/12976',
    ppmsNumber: '',
    descriptors: 'solution',
    relationshipRaw: 'SAP Business AI',
    usageNotes: 'Do not precede with the "SAP" brand.',
    definition: 'This names an AI solution that is integrated across both SAP and non-SAP systems.',
    usageGuidance: 'Do not refer to Joule as a copilot. Do not precede with "SAP".',
    namingHistory: '',
    incorrectTermsRaw: 'powered by Joule; SAP Joule',
    approvedAbbreviation: '',
    trademark: 'Joule™',
    translatable: 'No',
    translationNote: '',
    onPriceList: 'No',
    nameType: 'Technology',
    productCategory: 'Technology Platform',
    industryLob: 'Intelligent Technologies',
    approvedDateRaw: 'Sep. 26, 2023 05:53 AM',
  },
];

const CONCEPT_IDS = [
  '11111111-3384-4000-8000-000000000001',
  '11111111-3384-4000-8000-000000000002',
];

describe('SAP Naming Center Phase 4 — KG, Glossary, MCP, Joule & Freshness (#3384)', () => {
  beforeEach(async () => {
    const db = await cds.connect.to('db');
    const {
      NamingEntries,
      NamingTermMappings,
      NamingImportRuns,
      Concepts,
      ConceptAliases,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);
    await DELETE.from(NamingImportRuns);
    await DELETE.from(ConceptAliases).where({ concept_ID: { in: CONCEPT_IDS } });
    await DELETE.from(Concepts).where({ ID: { in: CONCEPT_IDS } });
    invalidateNamingBundleCache();

    await syncNamingCatalog({
      db,
      entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
      rows: SAMPLE_ROWS,
      commit: true,
    });
  });

  describe('Knowledge Graph Concepts & ConceptAliases Linking', () => {
    it('links Concepts to NamingEntries, seeds blank descriptions as DRAFT, and populates ConceptAliases + aliasSearchBlob', async () => {
      const { Concepts, ConceptAliases, NamingEntries } = cds.entities('com.sap.developers.ims');

      await INSERT.into(Concepts).entries([
        {
          ID: CONCEPT_IDS[0],
          slug: 'sap-integration-suite',
          name: 'sap integration suite', // non-canonical casing, no description
          status: 'ACTIVE',
          publishedAt: new Date().toISOString(),
        },
        {
          ID: CONCEPT_IDS[1],
          slug: 'sap-cap',
          name: 'CAP', // matched via approvedAbbreviation, already has APPROVED description
          description: 'Curated approved description for CAP.',
          descriptionStatus: 'APPROVED',
          status: 'ACTIVE',
          publishedAt: new Date().toISOString(),
        },
      ]);

      const res = await POST('/admin/linkNamingToConcepts', { dryRun: false }, ADMIN_AUTH);
      expect(res.status).toBe(200);
      expect(res.data.linkedCount).toBeGreaterThanOrEqual(2);
      expect(res.data.descriptionsSeeded).toBe(1);
      expect(res.data.aliasesInserted).toBeGreaterThanOrEqual(3);

      // Concept 1: casing aligned, description seeded as DRAFT, aliases + aliasSearchBlob populated
      const c1 = await SELECT.one.from(Concepts).where({ ID: CONCEPT_IDS[0] });
      expect(c1.name).toBe('SAP Integration Suite');
      expect(c1.descriptionStatus).toBe('DRAFT');
      expect(c1.description).toContain('suite of services');
      expect(c1.aliasSearchBlob).toContain('sap cloud platform integration suite');
      expect(c1.aliasSearchBlob).toContain('sap btp integration suite');

      const c1Aliases = await SELECT.from(ConceptAliases).where({ concept_ID: CONCEPT_IDS[0] });
      expect(c1Aliases.map((a) => a.alias)).toContain('SAP Cloud Platform Integration Suite');
      expect(c1Aliases.every((a) => a.source === 'NAMING_CENTER')).toBe(true);

      // Concept 2: APPROVED description preserved untouched
      const c2 = await SELECT.one.from(Concepts).where({ ID: CONCEPT_IDS[1] });
      expect(c2.description).toBe('Curated approved description for CAP.');
      expect(c2.descriptionStatus).toBe('APPROVED');

      // NamingEntry linked back to Concept
      const isNaming = await SELECT.one.from(NamingEntries).where({ requestId: '19758' });
      expect(isNaming.concept_ID).toBe(CONCEPT_IDS[0]);
    });
  });

  describe('Public Glossary Feed (/build/glossary)', () => {
    it('merges static glossary terms with public-safe NamingEntries and never leaks author-only fields', async () => {
      const { NamingEntries } = cds.entities('com.sap.developers.ims');
      await UPDATE(NamingEntries)
        .set({ isGlossaryTerm: true, publicDocsUrl: 'https://help.sap.com/docs/joule' })
        .where({ requestId: '12976' });

      const res = await GET('/build/glossary');
      expect(res.status).toBe(200);
      expect(res.data.count).toBeGreaterThan(10);
      expect(res.data.terms.Joule).toBeTruthy();
      expect(res.data.terms.Joule.term).toBe('Joule');
      expect(res.data.terms.Joule.link).toBe('https://help.sap.com/docs/joule');
      expect(res.data.terms.Joule.definition).toContain('AI solution');

      // Author-only fields must never appear in the public glossary feed
      expect(res.data.terms.Joule.usageGuidance).toBeUndefined();
      expect(res.data.terms.Joule.incorrectTermsRaw).toBeUndefined();
      expect(res.data.terms.Joule.brandUrl).toBeUndefined();
    });
  });

  describe('Public MCP Tool (lookup_sap_term on SearchService)', () => {
    it('resolves legacy and unapproved terms anonymously while strictly omitting author-only guidance', async () => {
      const res = await GET(`/search/lookup_sap_term(query='SAP%20Joule',limit=5)`);
      expect(res.status).toBe(200);
      const items = res.data.value ?? res.data;
      expect(items.length).toBeGreaterThan(0);
      expect(items[0].canonicalName).toBe('Joule');
      expect(items[0].definition).toContain('AI solution');

      // Strictly public-safe: no usageGuidance, brandUrl, or incorrectTermsRaw
      expect(items[0].usageGuidance).toBeUndefined();
      expect(items[0].brandUrl).toBeUndefined();
      expect(items[0].incorrectTermsRaw).toBeUndefined();

      // Verify MCP discovery manifest lists lookup_sap_term
      const manifest = buildMcpManifest({ baseUrl: 'https://developers.sap.com' });
      const searchServer = manifest.servers.find((s) => s.name === 'search');
      expect(searchServer.tools.map((t) => t.name)).toContain('lookup_sap_term');
    });
  });

  describe('Joule RAG & Search Query Expansion (expandQueryWithNaming)', () => {
    it('expands queries containing deprecated or unapproved product names to include the canonical name', async () => {
      const exp1 = await expandQueryWithNaming('How do I set up SAP Cloud Platform Integration Suite?');
      expect(exp1.expandedQuery).toContain('SAP Integration Suite');
      expect(exp1.replacements).toHaveLength(1);
      expect(exp1.replacements[0].canonicalName).toBe('SAP Integration Suite');
      expect(exp1.namingNote).toContain('"SAP Cloud Platform Integration Suite" is now officially "SAP Integration Suite"');

      const exp2 = await expandQueryWithNaming('Configure SAP Alert Notification service for SAP BTP');
      expect(exp2.expandedQuery).toContain('SAP alert notification service on SAP platform');
    });
  });

  describe('Tutorial Freshness Detector Naming Pass (scanProductNaming)', () => {
    it('produces deterministic product-naming FreshnessFindings grounded with the Naming Center URL', async () => {
      const md = [
        '---',
        'title: Connect SAP BTP Integration Suite',
        '---',
        '',
        'In Step 1 we configure SAP Alert Notification service for SAP BTP and SAP Joule.',
        '',
        '```bash',
        'cf create-service "SAP Alert Notification service for SAP BTP" standard my-ans',
        '```',
      ].join('\n');

      const findings = await scanProductNaming(md);
      expect(findings.length).toBeGreaterThanOrEqual(3);
      expect(findings.every((f) => f.category === 'product-naming')).toBe(true);
      expect(findings.every((f) => f.confidence === 'High')).toBe(true);

      const ansFinding = findings.find((f) => f.evidence.includes('SAP Alert Notification service for SAP BTP'));
      expect(ansFinding).toBeTruthy();
      expect(ansFinding.severity).toBe('Medium');
      expect(ansFinding.suggestedFix).toContain('SAP alert notification service on SAP platform');
      expect(ansFinding.groundingSource).toBe('https://brand.sap.com/naming-center/requests/10022#29152');
    });
  });
});
