// #977 — Smoke: /dpp/information and /dpp/retention behind approuter Admin gate.
// Runs against a live deployment. Requires SMOKE_BASE_URL (approuter) and
// SMOKE_ADMIN_TOKEN (Admin JWT) env vars. Skipped if SMOKE_BASE_URL not set.

import { describe, it, expect } from 'vitest';

const BASE = process.env.SMOKE_BASE_URL;
const SRV  = process.env.SMOKE_SRV_URL;
const TOKEN = process.env.SMOKE_ADMIN_TOKEN;

const skip = !BASE;
const describeMaybe = skip ? describe.skip : describe;

if (skip) {
  console.warn('[smoke/dpp-endpoints] SMOKE_BASE_URL not set — suite skipped');
}

async function assertApprouterAuthGate(res) {
  // Approuter responds to anonymous GETs on XSUAA-gated routes with either:
  //   - 302 / 401 / 403, or
  //   - 200 HTML containing the JS-redirect shim to /oauth2?/authorize
  //     (see test/smoke/admin-exports.smoke.test.js).
  if (res.status === 200) {
    const body = await res.text();
    expect(body).toMatch(/\/oauth2?\/authorize/);
  } else {
    expect([302, 401, 403]).toContain(res.status);
  }
}

describeMaybe('#977 /dpp/* smoke', () => {
  it('/dpp/information without auth is gated by approuter (401/302/403 or XSUAA JS-redirect)', async () => {
    const res = await fetch(`${BASE}/dpp/information`, { redirect: 'manual' });
    await assertApprouterAuthGate(res);
    if (SRV) {
      const srvRes = await fetch(`${SRV}/dpp/information`, { redirect: 'manual' });
      expect([401, 403]).toContain(srvRes.status);
    }
  });

  it('/dpp/retention without auth is gated by approuter (401/302/403 or XSUAA JS-redirect)', async () => {
    const res = await fetch(`${BASE}/dpp/retention`, { redirect: 'manual' });
    await assertApprouterAuthGate(res);
    if (SRV) {
      const srvRes = await fetch(`${SRV}/dpp/retention`, { redirect: 'manual' });
      expect([401, 403]).toContain(srvRes.status);
    }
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
