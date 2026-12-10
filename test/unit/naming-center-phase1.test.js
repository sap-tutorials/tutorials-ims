// test/unit/naming-center-phase1.test.js
//
// Phase 1 unit tests for SAP Naming Center integration (issue #3384):
//   - Workbook parsing (HYPERLINK requestId extraction, columns, encoding)
//   - Public definition sanitization (stripping internal brand.sap.com URLs)
//   - Rule extraction (DEPRECATED_NAME from Naming History, INCORRECT_TERM,
//     APPROVED_ABBR, TRANCHE_RENAME merge, collision confidence classification)
//   - Idempotent delta sync (dry-run, commit, contentHash skip, curated overlay
//     preservation, child NamingTermMappings rebuild, NamingImportRuns log)
//   - AdminService.importNamingWorkbook action

import { describe, it, expect, beforeEach } from 'vitest';
import cds from '@sap/cds';
import ExcelJS from 'exceljs';
import {
  parseNamingWorkbook,
  normalizeNamingRow,
  sanitizePublicDefinition,
  extractReplacedNames,
  classifyConfidence,
  indexTrancheEntries,
} from '../../srv/lib/naming/naming-workbook-parser.js';
import { syncNamingCatalog } from '../../srv/lib/naming/naming-sync.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { POST } = test('serve', 'all', '--in-memory');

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
    definition: 'This names a framework of tools, languages, and libraries designed to help developers rapidly build enterprise applications "https://brand.sap.com/naming-center/requests/10022".\n\nAvoid using this term for marketing purposes.',
    usageGuidance: 'After first mention, you can abbreviate to CAP.\nDo not precede abbreviation with SAP. Incorrect: SAP CAP.',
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
    usageNotes: 'Do not add "BTP" to the name. Incorrect: SAP BTP Integration Suite.\nDo not abbreviate. Incorrect: SAP IS; SIS.',
    definition: 'This names a suite of services that is available as four different priced editions.',
    usageGuidance: 'Do not omit the word "Suite".',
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

async function buildSampleWorkbookBuffer(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Naming Center');
  ws.addRow([
    'Status', 'Name', 'Link to the Name', 'PPMS object number', 'Descriptor',
    'Relationship', 'Usage Notes', 'Definition', 'Usage Guidance', 'Naming History',
    'Incorrect Terms', 'Approved Abbreviation', 'Trademark', 'Translatable',
    'Translation Note', 'On a Price List', 'Name Type', 'Product Category',
    'Industry / Line of Business / Technology and Innovation', 'Approved Date',
  ]);
  for (const r of rows) {
    ws.addRow([
      r.status,
      r.canonicalName,
      { formula: `HYPERLINK("${r.brandUrl}","${r.brandUrl}")`, result: 0 },
      r.ppmsNumber,
      r.descriptors,
      r.relationshipRaw,
      r.usageNotes,
      r.definition,
      r.usageGuidance,
      r.namingHistory,
      r.incorrectTermsRaw,
      r.approvedAbbreviation,
      r.trademark,
      r.translatable,
      r.translationNote,
      r.onPriceList,
      r.nameType,
      r.productCategory,
      r.industryLob,
      r.approvedDateRaw,
    ]);
  }
  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

function getNamingEntities() {
  const { NamingEntries, NamingTermMappings, NamingImportRuns } = cds.entities('com.sap.developers.ims');
  return { NamingEntries, NamingTermMappings, NamingImportRuns };
}

async function cleanNamingTables() {
  const { NamingEntries, NamingTermMappings, NamingImportRuns } = getNamingEntities();
  await DELETE.from(NamingTermMappings);
  await DELETE.from(NamingEntries);
  await DELETE.from(NamingImportRuns);
}

describe('SAP Naming Center Phase 1 (#3384)', () => {
  beforeEach(async () => {
    await cds.connect.to('db');
    await cleanNamingTables();
  });

  describe('Parser & Rule Extraction', () => {
    it('strips internal brand.sap.com URLs and marketing disclaimers from public definitions', () => {
      const raw = 'This names a platform "https://brand.sap.com/naming-center/requests/10022" (SAP BTP).\n\nAvoid using this term for marketing purposes or in any external communications.';
      const clean = sanitizePublicDefinition(raw);
      expect(clean).toBe('This names a platform (SAP BTP).');
      expect(clean).not.toContain('brand.sap.com');
      expect(clean).not.toContain('Avoid using this term');
    });

    it('extracts replaced product names from Naming History', () => {
      const h1 = 'This name fully replaced SAP Cloud Platform Integration Suite, effective January 27, 2021.';
      expect(extractReplacedNames(h1, 'SAP Integration Suite')).toEqual([
        'SAP Cloud Platform Integration Suite',
      ]);

      const h2 = 'This name fully replaced enhanced operations service for RISE with SAP S/4HANA "https://brand.sap.com/naming-center/requests/13229", Apr-2025.';
      expect(extractReplacedNames(h2, 'enhanced operations service for SAP Cloud ERP')).toEqual([
        'enhanced operations service for RISE with SAP S/4HANA',
      ]);
    });

    it('classifies plain-English words and short tokens as CONTEXTUAL and multi-word/acronyms as HIGH', () => {
      expect(classifyConfidence('graph', 'INCORRECT_TERM').confidence).toBe('CONTEXTUAL');
      expect(classifyConfidence('SIS', 'INCORRECT_TERM').confidence).toBe('CONTEXTUAL');
      expect(classifyConfidence('SBAIP', 'INCORRECT_TERM')).toEqual({
        confidence: 'HIGH',
        caseSensitive: true,
      });
      expect(classifyConfidence('SAP BTP Integration Suite', 'INCORRECT_TERM')).toEqual({
        confidence: 'HIGH',
        caseSensitive: false,
      });
    });

    it('normalizes CAP, Joule, and Tranche 1 alert notification rules accurately', () => {
      const trancheMap = indexTrancheEntries();
      const seenSlugs = new Set();

      const capNorm = normalizeNamingRow(SAMPLE_ROWS[0], { seenSlugs, trancheByNewNameLower: trancheMap });
      expect(capNorm.entry.canonicalName).toBe('SAP Cloud Application Programming Model');
      expect(capNorm.entry.approvedAbbreviation).toBe('CAP');
      expect(capNorm.entry.forbidSapPrefix).toBe(true);
      expect(capNorm.entry.isInLocalBundle).toBe(true);
      expect(capNorm.entry.definition).not.toContain('brand.sap.com');

      const sapCapRule = capNorm.mappings.find((m) => m.term === 'SAP CAP');
      expect(sapCapRule).toBeTruthy();
      expect(sapCapRule.kind).toBe('INCORRECT_TERM');
      // Because "SAP CAP" is "SAP <ApprovedAbbreviation>", replacement should suggest "CAP"
      expect(sapCapRule.replacementText).toBe('CAP');
      expect(sapCapRule.firstMentionText).toBe('SAP Cloud Application Programming Model (CAP)');

      const alertNorm = normalizeNamingRow(SAMPLE_ROWS[2], { seenSlugs, trancheByNewNameLower: trancheMap });
      expect(alertNorm.entry.requiresLowercase).toBe(true);
      const trancheRule = alertNorm.mappings.find((m) => m.kind === 'TRANCHE_RENAME');
      expect(trancheRule).toBeTruthy();
      expect(trancheRule.term).toBe('SAP Alert Notification service for SAP BTP');
      expect(trancheRule.replacementText).toBe('SAP alert notification service on SAP platform');
      expect(trancheRule.confidence).toBe('HIGH');
    });

    it('parses an Excel (.xlsx) buffer and extracts requestId from HYPERLINK formulas', async () => {
      const buf = await buildSampleWorkbookBuffer(SAMPLE_ROWS);
      const parsed = await parseNamingWorkbook(buf);
      expect(parsed.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(parsed.rows).toHaveLength(4);
      expect(parsed.rows[0].requestId).toBe('7815');
      expect(parsed.rows[2].requestId).toBe('10022#29152');
    });
  });

  describe('Idempotent Delta Sync (syncNamingCatalog)', () => {
    it('dry-run computes counts without writing to the database', async () => {
      const db = await cds.connect.to('db');
      const res = await syncNamingCatalog({
        db,
        entities: getNamingEntities(),
        rows: SAMPLE_ROWS,
        commit: false,
      });
      expect(res.dryRun).toBe(true);
      expect(res.insertedCount).toBe(4);
      const dbRows = await SELECT.from(getNamingEntities().NamingEntries);
      expect(dbRows).toHaveLength(0);
    });

    it('commits entries + mappings, skips unchanged rows on re-run, and preserves curated overlays on update', async () => {
      const db = await cds.connect.to('db');
      const entities = getNamingEntities();

      // 1) Initial commit
      const first = await syncNamingCatalog({
        db,
        entities,
        rows: SAMPLE_ROWS,
        sourceFilename: 'batch1.xlsx',
        sourceSha256: 'abc12345',
        commit: true,
      });
      expect(first.insertedCount).toBe(4);
      expect(first.updatedCount).toBe(0);
      expect(first.mappingsCount).toBeGreaterThanOrEqual(8);

      // 2) Second run with identical rows -> 100% skipped
      const second = await syncNamingCatalog({
        db,
        entities,
        rows: SAMPLE_ROWS,
        sourceFilename: 'batch1.xlsx',
        sourceSha256: 'abc12345',
        commit: true,
      });
      expect(second.insertedCount).toBe(0);
      expect(second.updatedCount).toBe(0);
      expect(second.unchangedCount).toBe(4);

      // 3) Admin curates overlay fields on Joule (requestId='12976')
      await UPDATE(entities.NamingEntries)
        .set({
          isGlossaryTerm: true,
          shortTooltip: 'Custom admin-curated Joule tooltip.',
          publicDocsUrl: 'https://help.sap.com/docs/joule',
        })
        .where({ requestId: '12976' });

      // 4) Upstream updates Joule's Usage Guidance in a new export
      const mutatedRows = structuredClone(SAMPLE_ROWS);
      const jouleRow = mutatedRows.find((r) => r.requestId === '12976');
      jouleRow.usageGuidance = 'Updated guidance: Use Joule in an SAP-managed environment.';
      jouleRow.incorrectTermsRaw = 'powered by Joule; SAP Joule; SAP-managed Joule';

      const third = await syncNamingCatalog({
        db,
        entities,
        rows: mutatedRows,
        sourceFilename: 'batch2.xlsx',
        sourceSha256: 'def67890',
        commit: true,
      });
      expect(third.insertedCount).toBe(0);
      expect(third.updatedCount).toBe(1);
      expect(third.unchangedCount).toBe(3);

      // Verify curated overlay fields survived while source fields + mappings updated
      const updatedJoule = await SELECT.one.from(entities.NamingEntries).where({ requestId: '12976' });
      expect(updatedJoule.usageGuidance).toContain('SAP-managed environment');
      expect(updatedJoule.isGlossaryTerm).toBe(true);
      expect(updatedJoule.shortTooltip).toBe('Custom admin-curated Joule tooltip.');
      expect(updatedJoule.publicDocsUrl).toBe('https://help.sap.com/docs/joule');

      const jouleMappings = await SELECT.from(entities.NamingTermMappings).where({ entry_ID: updatedJoule.ID });
      expect(jouleMappings.map((m) => m.term)).toContain('SAP-managed Joule');

      const runs = await SELECT.from(entities.NamingImportRuns);
      expect(runs).toHaveLength(3);
    });
  });

  describe('AdminService.importNamingWorkbook action', () => {
    it('supports dryRun preview and commit via OData action', async () => {
      const buf = await buildSampleWorkbookBuffer(SAMPLE_ROWS);
      const fileBase64 = buf.toString('base64');

      // 1) dryRun = true
      const dryRes = await POST(
        '/admin/importNamingWorkbook',
        { fileBase64, filename: 'test-export.xlsx', dryRun: true, force: false },
        { auth: { username: 'admin', password: 'admin' } },
      );
      expect(dryRes.status).toBe(200);
      expect(dryRes.data.dryRun).toBe(true);
      expect(dryRes.data.insertedCount).toBe(4);

      const countAfterDry = await SELECT.from(getNamingEntities().NamingEntries);
      expect(countAfterDry).toHaveLength(0);

      // 2) dryRun = false (commit)
      const commitRes = await POST(
        '/admin/importNamingWorkbook',
        { fileBase64, filename: 'test-export.xlsx', dryRun: false, force: false },
        { auth: { username: 'admin', password: 'admin' } },
      );
      expect(commitRes.status).toBe(200);
      expect(commitRes.data.dryRun).toBe(false);
      expect(commitRes.data.insertedCount).toBe(4);

      const countAfterCommit = await SELECT.from(getNamingEntities().NamingEntries);
      expect(countAfterCommit).toHaveLength(4);
    });
  });
});
