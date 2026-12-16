// test/unit/prompt-optimizer-naming.test.js
// Verifies SAP Naming Center + Tranches 1 & 2 registry grounding,
// strict #3384 / #3480 EXCLUDED_NAMING_COLUMNS stripping, and input redaction.

import { describe, it, expect, beforeEach } from 'vitest';
import cds from '@sap/cds';
import {
  EXCLUDED_NAMING_COLUMNS,
} from '../../srv/lib/prompt-optimizer/constants.js';
import {
  auditPromptNaming,
  applyNamingFixes,
  projectPublicNamingDiagnostic,
} from '../../srv/lib/prompt-optimizer/naming-grounder.js';
import { guardPromptInput } from '../../srv/lib/prompt-optimizer/input-guard.js';

const { test } = cds;
test.in(__dirname, '..', '..');
test('serve', 'all', '--in-memory');

describe('Prompt Optimizer — Naming Grounder & Visibility Invariant (#3384 / #3480)', () => {
  beforeEach(async () => {
    const { NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');
    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);

    const entryId = cds.utils.uuid();
    await INSERT.into(NamingEntries).entries({
      ID: entryId,
      requestId: '999001',
      slug: 'sap-integration-suite-test',
      canonicalName: 'SAP Integration Suite',
      status: 'Approved',
      nameType: 'Product',
      productCategory: 'Integration',
      approvedAbbreviation: 'IS',
      definition: 'Enterprise integration platform on SAP BTP.',
      brandUrl: 'https://brand.internal.sap/secret-brand-guideline',
      ppmsNumber: '73554900100900004321',
      usageGuidance: 'INTERNAL ONLY: do not leak this guidance publicly',
      usageNotes: 'INTERNAL NOTE: confidential pricing tie-in',
      namingHistory: 'Internal rename committee memo 2024',
      incorrectTermsRaw: 'SAP CPI; SCI; HCI',
      translatable: false,
      translationNote: 'Internal translation rule',
      onPriceList: true,
    });
    await INSERT.into(NamingTermMappings).entries({
      ID: cds.utils.uuid(),
      entry_ID: entryId,
      term: 'SAP Legacy Process Orchestrator Cloud',
      termLower: 'sap legacy process orchestrator cloud',
      kind: 'DEPRECATED_NAME',
      replacementText: 'SAP Integration Suite',
      firstMentionText: 'SAP Integration Suite',
      confidence: 'HIGH',
      caseSensitive: false,
      ruleSummary: 'INTERNAL RULE SUMMARY: replace old name',
    });
  });

  it('projectPublicNamingDiagnostic strips EVERY EXCLUDED_NAMING_COLUMNS key', () => {
    const poisoned = {
      kind: 'DEPRECATED_NAME',
      confidence: 'HIGH',
      matchedText: 'SAP CPI',
      replacementText: 'SAP Integration Suite',
      canonicalName: 'SAP Integration Suite',
      requestId: '999001',
      line: 1,
      column: 1,
      endLine: 1,
      endColumn: 8,
      startOffset: 0,
      endOffset: 7,
      brandUrl: 'https://brand.internal.sap/leak',
      ppmsNumber: '73554900100900004321',
      usageGuidance: 'INTERNAL GUIDANCE',
      usageNotes: 'INTERNAL NOTES',
      namingHistory: 'INTERNAL HISTORY',
      incorrectTermsRaw: 'CPI, HCI',
      translatable: false,
      translationNote: 'INTERNAL TRANSLATION',
      onPriceList: true,
      embedding: Buffer.from([1, 2, 3, 4]),
      embeddingVec: [0.1, 0.2],
      contentHash: 'abc123',
      ingestBatch: 'batch-1',
      ruleSummary: 'INTERNAL SUMMARY',
    };

    const pub = projectPublicNamingDiagnostic(poisoned);
    expect(pub.matchedText).toBe('SAP CPI');
    expect(pub.replacementText).toBe('SAP Integration Suite');

    for (const excluded of EXCLUDED_NAMING_COLUMNS) {
      expect(pub).not.toHaveProperty(excluded);
    }
    expect(pub).not.toHaveProperty('ruleSummary');
  });

  it('detects DB NamingTermMappings, Tranches 1 & 2 registry renames, and legacy SAP terms with zero excluded fields', async () => {
    const prompt =
      'Build an app on SAP Cloud Platform using SAP Web IDE, Open SQL, Redis on SAP BTP, and SAP Legacy Process Orchestrator Cloud.';
    const diags = await auditPromptNaming(prompt);

    const matched = diags.map((d) => d.matchedText);
    expect(matched).toContain('SAP Cloud Platform');
    expect(matched).toContain('SAP Web IDE');
    expect(matched).toContain('Open SQL');
    expect(matched).toContain('Redis on SAP BTP');
    expect(matched).toContain('SAP Legacy Process Orchestrator Cloud');

    const serialized = JSON.stringify(diags);
    for (const excluded of EXCLUDED_NAMING_COLUMNS) {
      expect(serialized).not.toContain(`"${excluded}"`);
    }
    expect(serialized).not.toContain('brand.internal.sap');
    expect(serialized).not.toContain('INTERNAL ONLY');
    expect(serialized).not.toContain('73554900100900004321');

    const { text: fixed } = applyNamingFixes(prompt, diags);
    expect(fixed).toContain('SAP Business Technology Platform (SAP BTP)');
    expect(fixed).toContain('SAP Business Application Studio');
    expect(fixed).toContain('ABAP SQL');
    expect(fixed).toContain('Redis service on SAP platform');
    expect(fixed).toContain('SAP Integration Suite');
    expect(fixed).not.toContain('SAP Cloud Platform');
    expect(fixed).not.toContain('SAP Web IDE');
  });

  it('does not flag deprecated terms inside fenced code blocks or inline code spans', async () => {
    const prompt = 'Use `SAP Cloud Platform` as a legacy variable name and:\n```\nSAP Web IDE\n```';
    const diags = await auditPromptNaming(prompt);
    expect(diags.length).toBe(0);
  });

  it('redacts secrets/credentials while preserving technical prompt structure', () => {
    const raw =
      'Connect to https://user:supersecret@api.example.com with api_key=sk_test_1234567890abcdef and host mybox.wdf.sap.corp';
    const res = guardPromptInput(raw);
    expect(res.ok).toBe(true);
    expect(res.sanitizedPrompt).not.toContain('supersecret');
    expect(res.sanitizedPrompt).not.toContain('sk_test_1234567890abcdef');
    expect(res.sanitizedPrompt).not.toContain('mybox.wdf.sap.corp');
    expect(res.sanitizedPrompt).toContain('{{SAP_SYSTEM_HOST}}');
    expect(res.redactions.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects empty or >8000 character prompts', () => {
    expect(guardPromptInput('   ').ok).toBe(false);
    expect(guardPromptInput('a'.repeat(8001)).ok).toBe(false);
  });
});
