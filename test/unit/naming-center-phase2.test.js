// test/unit/naming-center-phase2.test.js
//
// Phase 2 unit tests for SAP Naming Center Author & SAGE integration (#3384):
//   - Public vs. Author-only field boundary enforcement (`projectPublicNamingEntry`
//     vs. `projectAuthorNamingEntry`, `lookupNamingTerms({ audience: 'public' | 'author' })`)
//   - ETag-cached `getNamingBundle` (`buildNamingBundle` + HTTP `/author/getNamingBundle`)
//   - `lookupNaming` across canonical names, abbreviations, historical renames,
//     and forbidden terms (`POST /author/lookupNaming`)
//   - `auditMarkdownNaming` (fenced code / inline code / URL / frontmatter ID
//     immunity, HIGH-confidence renames & incorrect terms, first-mention
//     abbreviation expansion)
//   - Isolated `srv-sage` (`AuthorSageService`) parity check

import { describe, it, expect, beforeEach } from 'vitest';
import cds from '@sap/cds';
import { syncNamingCatalog } from '../../srv/lib/naming/naming-sync.js';
import {
  invalidateNamingBundleCache,
  lookupNamingTerms,
  projectPublicNamingEntry,
  projectAuthorNamingEntry,
} from '../../srv/lib/naming/naming-queries.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET, POST } = test('serve', 'all', '--in-memory');

const AUTHOR_AUTH = { auth: { username: 'author', password: 'author' } };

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
    translationNote: 'Do not translate.',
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

function getNamingEntities() {
  const { NamingEntries, NamingTermMappings, NamingImportRuns } = cds.entities('com.sap.developers.ims');
  return { NamingEntries, NamingTermMappings, NamingImportRuns };
}

describe('SAP Naming Center Phase 2 — Author & SAGE Endpoints (#3384)', () => {
  beforeEach(async () => {
    const db = await cds.connect.to('db');
    const entities = getNamingEntities();
    await DELETE.from(entities.NamingTermMappings);
    await DELETE.from(entities.NamingEntries);
    await DELETE.from(entities.NamingImportRuns);
    invalidateNamingBundleCache();

    await syncNamingCatalog({
      db,
      entities,
      rows: SAMPLE_ROWS,
      commit: true,
    });
  });

  describe('Public vs. Author-Only Visibility Split', () => {
    it('excludes brandUrl, usageGuidance, incorrectTermsRaw, ppmsNumber, and mappings when audience is public', async () => {
      const publicHits = await lookupNamingTerms({ query: 'CAP', audience: 'public' });
      expect(publicHits.length).toBeGreaterThan(0);
      const pub = publicHits[0];
      expect(pub.canonicalName).toBe('SAP Cloud Application Programming Model');
      expect(pub.approvedAbbreviation).toBe('CAP');
      expect(pub.definition).toContain('framework of tools');

      // Author-only fields MUST be absent on public projection
      expect(pub.brandUrl).toBeUndefined();
      expect(pub.ppmsNumber).toBeUndefined();
      expect(pub.usageGuidance).toBeUndefined();
      expect(pub.usageNotes).toBeUndefined();
      expect(pub.incorrectTermsRaw).toBeUndefined();
      expect(pub.namingHistory).toBeUndefined();
      expect(pub.translatable).toBeUndefined();
      expect(pub.translationNote).toBeUndefined();
      expect(pub.onPriceList).toBeUndefined();
      expect(pub.mappings).toBeUndefined();
    });

    it('includes full brand guidance, forbidden terms, PPMS, brandUrl, and mappings when audience is author', async () => {
      const authorHits = await lookupNamingTerms({ query: 'CAP', audience: 'author' });
      expect(authorHits.length).toBeGreaterThan(0);
      const authItem = authorHits[0];
      expect(authItem.canonicalName).toBe('SAP Cloud Application Programming Model');
      expect(authItem.brandUrl).toBe('https://brand.sap.com/naming-center/requests/7815');
      expect(authItem.ppmsNumber).toBe('73554900100800002658');
      expect(authItem.usageGuidance).toContain('Do not precede abbreviation with SAP');
      expect(authItem.incorrectTermsRaw).toBe('SAP Cloud APM; SAP CAP');
      expect(Array.isArray(authItem.mappings)).toBe(true);
      expect(authItem.mappings.some((m) => m.term === 'SAP CAP')).toBe(true);
    });
  });

  describe('GET /author/getNamingBundle', () => {
    it('returns the compact ruleset and entries on initial fetch, and notModified=true when etag matches', async () => {
      const res1 = await GET(`/author/getNamingBundle(etag='')`, AUTHOR_AUTH);
      expect(res1.status).toBe(200);
      expect(res1.data.notModified).toBe(false);
      expect(res1.data.etag).toMatch(/^W\/"naming-[a-f0-9]+"$/);
      expect(res1.data.entriesCount).toBe(4);
      expect(res1.data.rulesCount).toBeGreaterThan(5);
      expect(res1.data.entries.map((e) => e.canonicalName)).toContain('Joule');
      expect(res1.data.rules.map((r) => r.term)).toContain('SAP Alert Notification service for SAP BTP');

      // Conditional fetch with matching ETag -> notModified: true, empty arrays
      const etagEncoded = encodeURIComponent(res1.data.etag);
      const res2 = await GET(`/author/getNamingBundle(etag='${etagEncoded}')`, AUTHOR_AUTH);
      expect(res2.status).toBe(200);
      expect(res2.data.notModified).toBe(true);
      expect(res2.data.etag).toBe(res1.data.etag);
      expect(res2.data.rules).toEqual([]);
      expect(res2.data.entries).toEqual([]);
    });
  });

  describe('POST /author/lookupNaming', () => {
    it('resolves canonical names, abbreviations, deprecated names, and incorrect terms', async () => {
      // 1) Search by incorrect term "SAP Joule" -> resolves to canonical "Joule"
      const jouleRes = await POST(
        '/author/lookupNaming',
        { query: 'SAP Joule', limit: 5 },
        AUTHOR_AUTH,
      );
      expect(jouleRes.status).toBe(200);
      const jouleHits = jouleRes.data.value ?? jouleRes.data;
      expect(jouleHits.length).toBeGreaterThan(0);
      expect(jouleHits[0].canonicalName).toBe('Joule');
      expect(jouleHits[0].matchReason).toContain('MAPPED_INCORRECT_TERM');
      expect(jouleHits[0].usageGuidance).toContain('Do not refer to Joule as a copilot');

      // 2) Search by historical replaced name "SAP Cloud Platform Integration Suite" -> resolves to "SAP Integration Suite"
      const cpiRes = await POST(
        '/author/lookupNaming',
        { query: 'SAP Cloud Platform Integration Suite', limit: 5 },
        AUTHOR_AUTH,
      );
      expect(cpiRes.status).toBe(200);
      const cpiHits = cpiRes.data.value ?? cpiRes.data;
      expect(cpiHits[0].canonicalName).toBe('SAP Integration Suite');
      expect(cpiHits[0].formerlyKnownAs).toContain('SAP Cloud Platform Integration Suite');
    });
  });

  describe('POST /author/auditMarkdownNaming', () => {
    it('flags HIGH-confidence renames/incorrect terms and first-mention abbreviations while ignoring code blocks, inline code, URLs, and frontmatter IDs', async () => {
      const sampleMarkdown = [
        '---',
        'title: Build an App with SAP BTP Integration Suite',
        'primary_tag: software-product>sap-btp-integration-suite',
        '---',
        '',
        '## Step 1: Introduction',
        'In this tutorial, you will use CAP and SAP Joule to configure SAP Alert Notification service for SAP BTP.',
        '',
        ' Do not touch inline code like `SAP CAP` or URLs like https://example.com/SAP-Joule.',
        '',
        '```bash',
        '# Fenced code block should never be flagged:',
        'cf create-service "SAP Alert Notification service for SAP BTP" standard my-ans',
        'echo "SAP CAP and SAP Joule"',
        '```',
        '',
        'Later we also mention SAP CAP in prose.',
      ].join('\n');

      const res = await POST(
        '/author/auditMarkdownNaming',
        { markdown: sampleMarkdown },
        AUTHOR_AUTH,
      );
      expect(res.status).toBe(200);
      const diags = res.data.value ?? res.data;

      // Verify frontmatter title was checked, but primary_tag was protected
      const titleDiag = diags.find((d) => d.matchedText === 'SAP BTP Integration Suite');
      expect(titleDiag).toBeTruthy();
      expect(titleDiag.line).toBe(2);
      expect(titleDiag.replacementText).toBe('SAP Integration Suite');

      // Verify first-mention abbreviation check on "CAP" in Step 1 (line 7)
      const capFirstMention = diags.find((d) => d.matchedText === 'CAP' && d.kind === 'APPROVED_ABBR');
      expect(capFirstMention).toBeTruthy();
      expect(capFirstMention.line).toBe(7);
      expect(capFirstMention.replacementText).toBe('SAP Cloud Application Programming Model (CAP)');

      // Verify "SAP Joule" in Step 1 (line 7)
      const jouleDiag = diags.find((d) => d.matchedText === 'SAP Joule');
      expect(jouleDiag).toBeTruthy();
      expect(jouleDiag.line).toBe(7);
      expect(jouleDiag.replacementText).toBe('Joule');

      // Verify Tranche 1 rename "SAP Alert Notification service for SAP BTP" in Step 1 (line 7)
      const ansDiag = diags.find((d) => d.matchedText === 'SAP Alert Notification service for SAP BTP');
      expect(ansDiag).toBeTruthy();
      expect(ansDiag.line).toBe(7);
      expect(ansDiag.kind).toBe('TRANCHE_RENAME');
      expect(ansDiag.replacementText).toBe('SAP alert notification service on SAP platform');

      // Verify "SAP CAP" in prose on line 17 was flagged, but NOT inline code on line 9 or fenced code on lines 11-15
      const sapCapDiags = diags.filter((d) => d.matchedText === 'SAP CAP');
      expect(sapCapDiags).toHaveLength(1);
      expect(sapCapDiags[0].line).toBe(17);
      expect(sapCapDiags[0].replacementText).toBe('CAP');

      // Ensure zero diagnostics fired inside lines 9..15 (inline code + fenced code block)
      const codeLinesDiags = diags.filter((d) => d.line >= 9 && d.line <= 15);
      expect(codeLinesDiags).toEqual([]);
    });
  });
});
