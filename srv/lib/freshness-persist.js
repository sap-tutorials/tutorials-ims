// srv/lib/freshness-persist.js
import cds from '@sap/cds';
import { createHash } from 'node:crypto';

// [#3614] Allowed enums & CDS column bounds (db/tutorial-freshness.cds).
export const ALLOWED_FINDING_CATEGORIES = new Set([
  'obsolete-dep',
  'deprecated-api',
  'dated-style',
  'hardcoded-secret',
  'broken-flow',
  'product-naming',
]);

const TIER_CANONICAL = new Map([
  ['high', 'High'],
  ['medium', 'Medium'],
  ['low', 'Low'],
]);

const MAX_MODEL_LEN = 100;
const MAX_LANG_LEN = 40;
const MAX_SUMMARY_LEN = 500;
const MAX_GROUNDING_SOURCE_LEN = 500;
const MAX_EVIDENCE_LEN = 4_000;
const MAX_SUGGESTED_FIX_LEN = 4_000;
const MAX_STEP_REF = 10_000;

function normalizeTier(raw) {
  if (typeof raw !== 'string') return 'Low';
  return TIER_CANONICAL.get(raw.trim().toLowerCase()) || 'Low';
}

function clampString(val, maxLen) {
  if (val == null) return '';
  const s = String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/**
 * Validate and clamp an untrusted LLM/scanner finding before DB persistence (#3614).
 * Returns null when `category` is outside the allowed enum so invalid findings
 * are dropped cleanly rather than failing HANA column constraints or polluting UI.
 */
export function sanitizeFinding(f) {
  if (!f || typeof f !== 'object') return null;
  const category = typeof f.category === 'string' ? f.category.trim() : '';
  if (!ALLOWED_FINDING_CATEGORIES.has(category)) return null;

  return {
    category,
    severity: normalizeTier(f.severity),
    confidence: normalizeTier(f.confidence),
    stepRef: clampInt(f.stepRef, 0, MAX_STEP_REF, 0),
    codeBlockIndex: clampInt(f.codeBlockIndex, -1, MAX_STEP_REF, -1),
    lang: f.lang == null ? null : clampString(f.lang, MAX_LANG_LEN),
    evidence: clampString(f.evidence, MAX_EVIDENCE_LEN),
    summary: clampString(f.summary, MAX_SUMMARY_LEN),
    suggestedFix: clampString(f.suggestedFix, MAX_SUGGESTED_FIX_LEN),
    groundingSource: clampString(f.groundingSource, MAX_GROUNDING_SOURCE_LEN),
  };
}

export function fingerprintFinding(f) {
  return createHash('sha256')
    .update(`${f.category}|${f.stepRef}|${f.codeBlockIndex}|${(f.evidence || '').trim()}`)
    .digest('hex').slice(0, 64);
}

export async function persistReport({ db, tutorialId, model, costCents, findings }) {
  db = db || (await cds.connect.to('db'));
  const { FreshnessReport, FreshnessFinding } = cds.entities('com.sap.developers.ims');
  const { centsToUsdString } = await import('./_token-cost.js');

  // prior dispositions keyed by fingerprint (for carry-forward)
  const prior = await SELECT.from(FreshnessFinding)
    .columns('fingerprint', 'disposition', 'dispositionBy', 'dispositionAt', 'dispositionNote')
    .where({ tutorial_ID: tutorialId });
  const priorByFp = new Map(prior.map(p => [p.fingerprint, p]));

  const RANK = { High: 3, Medium: 2, Low: 1 };
  const stamped = (findings || [])
    .map(sanitizeFinding)
    .filter(Boolean)
    .map(f => {
      const fp = fingerprintFinding(f);
      const carry = priorByFp.get(fp);
      return {
        ID: cds.utils.uuid(), tutorial_ID: tutorialId, fingerprint: fp,
        category: f.category, severity: f.severity, confidence: f.confidence,
        confidenceRank: RANK[f.confidence] ?? 0, severityRank: RANK[f.severity] ?? 0,
        stepRef: f.stepRef, codeBlockIndex: f.codeBlockIndex, lang: f.lang,
        evidence: f.evidence, summary: f.summary, suggestedFix: f.suggestedFix, groundingSource: f.groundingSource,
        disposition: carry?.disposition || 'OPEN',
        dispositionBy: carry?.dispositionBy || null,
        dispositionAt: carry?.dispositionAt || null,
        dispositionNote: carry?.dispositionNote || null,
      };
    });

  const openHighCount = stamped.filter(f => f.confidence === 'High' && f.disposition === 'OPEN').length;
  const reportId = cds.utils.uuid();
  const safeModel = model == null ? null : clampString(model, MAX_MODEL_LEN);

  // Use global CQL (current-context writes) rather than db.tx() so that when
  // persistReport is called from inside an HTTP request handler the writes join
  // the handler's bounded transaction instead of trying to start a second one.
  // db.tx() on SQLite's single-connection in-memory pool deadlocks in that case
  // because the pool is already held by the request's implicit transaction.
  // When called directly from tests (no request context) each statement auto-commits.
  await DELETE.from(FreshnessFinding).where({ tutorial_ID: tutorialId });
  await DELETE.from(FreshnessReport).where({ tutorial_ID: tutorialId });
  await INSERT.into(FreshnessReport).entries({
    ID: reportId, tutorial_ID: tutorialId, status: 'DONE', model: safeModel,
    cost: centsToUsdString(costCents || 0), openHighCount, runAt: new Date().toISOString(),
  });
  if (stamped.length) await INSERT.into(FreshnessFinding).entries(stamped.map(s => ({ ...s, report_ID: reportId })));

  return { reportId, openHighCount };
}
