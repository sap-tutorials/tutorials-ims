// test/smoke/img-cdn.smoke.test.js
//
// Post-deploy smoke for the approuter `/img-cdn` proxy (both Node and native
// Rust `approuter-rs` Phase 2b). Guards the trailing-slash parity bug where
// Hugo tutorial pages emit `/img-cdn/?u=...&w=...` (trailing slash) and an
// Axum route mounted only on `/img-cdn` returned 404 for every screenshot.

import { describe, it, expect } from 'vitest';
import { BASE_URL, SRV_URL, fetchWithRetry } from './smoke.config.js';

const describeIf = process.env.SMOKE_BASE_URL ? describe : describe.skip;

describeIf('/img-cdn image proxy (#3533)', () => {
  let sampleImgQuery = null;

  it('rejects non-allowlisted hosts on both /img-cdn and /img-cdn/ with 403 no-store', async () => {
    for (const prefix of ['/img-cdn', '/img-cdn/']) {
      const res = await fetchWithRetry(
        `${BASE_URL}${prefix}?u=${encodeURIComponent('https://evil.example.com/x.png')}`,
      );
      expect(res.status, `${prefix} bad host status`).toBe(403);
      expect(res.headers.get('cache-control') || '').toContain('no-store');
    }
  });

  it('serves live tutorial /img-cdn/?u=... (trailing slash) and /img-cdn?u=... as 200 image/*', async () => {
    // Prefer a known screenshot-rich tutorial, falling back to the first
    // published tutorial from /content/hashes that embeds an /img-cdn/ URL.
    const candidateSlugs = ['abap-cloud-ui-from-interface'];
    try {
      const hashesRes = await fetchWithRetry(`${SRV_URL}/content/hashes`);
      if (hashesRes.status === 200) {
        const hashes = await hashesRes.json();
        for (const slug of Object.keys(hashes)) {
          if (!candidateSlugs.includes(slug)) candidateSlugs.push(slug);
          if (candidateSlugs.length >= 10) break;
        }
      }
    } catch {
      // Fall back to the static candidate list
    }

    for (const slug of candidateSlugs) {
      const pageRes = await fetchWithRetry(`${BASE_URL}/tutorials/${slug}/`, { redirect: 'follow' });
      if (pageRes.status !== 200) continue;
      const html = await pageRes.text();
      const match = html.match(/src=["']?\/img-cdn\/?(\?u=[^"'\s>]+)/);
      if (match) {
        sampleImgQuery = match[1].replace(/&amp;/g, '&');
        break;
      }
    }

    expect(sampleImgQuery, 'expected to find a live /img-cdn/?u=... image URL on a served tutorial').toBeTruthy();

    for (const prefix of ['/img-cdn/', '/img-cdn']) {
      const res = await fetchWithRetry(`${BASE_URL}${prefix}${sampleImgQuery}`, {
        headers: { Accept: 'image/webp,*/*' },
      });
      expect(res.status, `${prefix}${sampleImgQuery} status`).toBe(200);
      expect(res.headers.get('content-type') || '').toMatch(/^image\//);
      const buf = await res.arrayBuffer();
      expect(buf.byteLength).toBeGreaterThan(100);
    }
  });
});
