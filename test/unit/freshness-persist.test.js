// test/unit/freshness-persist.test.js
import { describe, it, expect, beforeAll } from 'vitest';
import cds from '@sap/cds';

cds.test('serve', '--project', '.', '--in-memory');

describe('persistReport', () => {
  let db;
  beforeAll(async () => { db = await cds.connect.to('db'); });

  const finding = (over = {}) => ({ category: 'obsolete-dep', severity: 'High', confidence: 'High',
    stepRef: 1, codeBlockIndex: 0, lang: 'js', evidence: 'require("node-fetch")',
    summary: 's', suggestedFix: 'f', groundingSource: 'https://x', ...over });

  it('persists findings, computes openHighCount, and replaces on re-run', async () => {
    const { Tutorials } = cds.entities('com.sap.developers.ims');
    const tid = cds.utils.uuid();
    await INSERT.into(Tutorials).entries({ ID: tid, slug: 'p', title: 'P', legacyId: 9 });
    const { persistReport } = await import('../../srv/lib/freshness-persist.js');

    const r1 = await persistReport({ db, tutorialId: tid, model: 'm', costCents: 5, findings: [finding(), finding({ codeBlockIndex: 1, confidence: 'Low' })] });
    expect(r1.openHighCount).toBe(1);

    const { FreshnessFinding } = cds.entities('com.sap.developers.ims');
    const persisted = await SELECT.from(FreshnessFinding).where({ tutorial_ID: tid });
    expect(persisted).toHaveLength(2);
    // I1: numeric sort ranks stamped (High=3, Medium=2, Low=1, unknown=0).
    const high = persisted.find(f => f.confidence === 'High');
    const low = persisted.find(f => f.confidence === 'Low');
    expect(high.confidenceRank).toBe(3);
    expect(high.severityRank).toBe(3);   // finding() severity is High
    expect(low.confidenceRank).toBe(1);
  });

  it('carries forward disposition on a fingerprint match across re-runs', async () => {
    const { Tutorials, FreshnessFinding } = cds.entities('com.sap.developers.ims');
    const tid = cds.utils.uuid();
    await INSERT.into(Tutorials).entries({ ID: tid, slug: 'p2', title: 'P2', legacyId: 10 });
    const { persistReport } = await import('../../srv/lib/freshness-persist.js');

    await persistReport({ db, tutorialId: tid, model: 'm', costCents: 1, findings: [finding()] });
    const f1 = await SELECT.one.from(FreshnessFinding).where({ tutorial_ID: tid });
    await UPDATE(FreshnessFinding).set({ disposition: 'DISMISSED', dispositionBy: 'tom' }).where({ ID: f1.ID });

    // re-run with the SAME finding + a NEW one
    await persistReport({ db, tutorialId: tid, model: 'm', costCents: 1, findings: [finding(), finding({ stepRef: 2 })] });
    const rows = await SELECT.from(FreshnessFinding).where({ tutorial_ID: tid });
    const same = rows.find(r => r.stepRef === 1);
    const fresh = rows.find(r => r.stepRef === 2);
    expect(same.disposition).toBe('DISMISSED');   // carried forward
    expect(fresh.disposition).toBe('OPEN');        // new finding
  });

  it('validates enums and clamps string/integer fields before DB persistence (#3614)', async () => {
    const { Tutorials, FreshnessFinding, FreshnessReport } = cds.entities('com.sap.developers.ims');
    const tid = cds.utils.uuid();
    await INSERT.into(Tutorials).entries({ ID: tid, slug: 'p-sec-3614', title: 'P3', legacyId: 11 });
    const { persistReport } = await import('../../srv/lib/freshness-persist.js');

    const res = await persistReport({
      db,
      tutorialId: tid,
      model: 'm'.repeat(250),
      costCents: 2,
      findings: [
        // Invalid category -> must be dropped
        finding({ category: 'hallucinated-category', confidence: 'High' }),
        // Valid product-naming category + invalid severity/confidence + oversized strings/ints
        finding({
          category: 'product-naming',
          severity: 'CRITICAL_INJECTED',
          confidence: 'DEFINITELY_HIGH',
          stepRef: 999_999,
          codeBlockIndex: -999,
          lang: 'javascript-'.repeat(10),
          summary: 'S'.repeat(800),
          groundingSource: 'https://brand.sap.com/' + 'u'.repeat(800),
          evidence: 'E'.repeat(6_000),
          suggestedFix: 'F'.repeat(6_000),
        }),
      ],
    });

    // Invalid confidence normalized to Low -> openHighCount must be 0
    expect(res.openHighCount).toBe(0);

    const report = await SELECT.one.from(FreshnessReport).where({ ID: res.reportId });
    expect(report.model).toHaveLength(100);

    const rows = await SELECT.from(FreshnessFinding).where({ tutorial_ID: tid });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.category).toBe('product-naming');
    expect(row.severity).toBe('Low');
    expect(row.severityRank).toBe(1);
    expect(row.confidence).toBe('Low');
    expect(row.confidenceRank).toBe(1);
    expect(row.stepRef).toBe(10_000);
    expect(row.codeBlockIndex).toBe(-1);
    expect(row.lang).toHaveLength(40);
    expect(row.summary).toHaveLength(500);
    expect(row.groundingSource).toHaveLength(500);
    expect(row.evidence).toHaveLength(4_000);
    expect(row.suggestedFix).toHaveLength(4_000);
  });
});
