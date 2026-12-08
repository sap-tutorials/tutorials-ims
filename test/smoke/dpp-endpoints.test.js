// #977 — Smoke: /dpp/information and /dpp/retention behind approuter Admin gate.
// Runs against a live deployment. Requires SMOKE_BASE_URL (approuter) and
// SMOKE_ADMIN_TOKEN (Admin JWT) env vars. Skipped if SMOKE_BASE_URL not set.

import { describe, it, expect } from 'vitest';

const BASE = process.env.SMOKE_BASE_URL;
const TOKEN = process.env.SMOKE_ADMIN_TOKEN;

const skip = !BASE;
const describeMaybe = skip ? describe.skip : describe;

if (skip) {
  console.warn('[smoke/dpp-endpoints] SMOKE_BASE_URL not set — suite skipped');
}

describeMaybe('#977 /dpp/* smoke', () => {
  it('/dpp/information without auth → 401', async () => {
    const res = await fetch(`${BASE}/dpp/information`, { redirect: 'manual' });
    expect([302, 401, 403]).toContain(res.status);
  });

  it('/dpp/retention without auth → 401', async () => {
    const res = await fetch(`${BASE}/dpp/retention`, { redirect: 'manual' });
    expect([302, 401, 403]).toContain(res.status);
  });

  if (TOKEN) {
    it('/dpp/information/$metadata with Admin bearer → 200 and lists ≥ 10 personal-data entities', async () => {
      const res = await fetch(`${BASE}/dpp/information/$metadata`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      const body = await res.text();
      const baseline = [
        'Users',
        'UserMetaData',
        'UserLearningPreferences',
        'TaskRecords',
        'AuthorAiRequests',
        'CodeCheckSubmissions',
        'ValidateAnswerSubmissions',
        'PrizeRecords',
        'AccomplishmentRecords',
        'DeveloperEnvironmentTabs',
        'DeveloperEnvironmentLinks',
        'SessionFavorites',
      ];
      const hits = baseline.filter((n) => body.includes(n));
      expect(hits.length).toBeGreaterThanOrEqual(10);
    });

    it('/dpp/retention/iLMObjects with Admin bearer → 200', async () => {
      const res = await fetch(`${BASE}/dpp/retention/iLMObjects`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      const names = body.map((o) => o.iLMObjectName);
      expect(names).toContain('TaskRecords');
      expect(names).toContain('AuthorAiRequests');
      expect(names).toContain('AnalyticsQueryHistory');
    });
  } else {
    console.warn('[smoke/dpp-endpoints] SMOKE_ADMIN_TOKEN not set — bearer cases skipped');
  }
});
