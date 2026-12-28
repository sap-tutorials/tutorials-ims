// test/load/lib/slugs.js
// One-shot slug fetch used in each scenario's setup() function. k6 runs
// setup() ONCE before VUs start; its return value is passed to the
// default export and shared across VUs (immutable in workers).

import http from 'k6/http';
import { withAgentHeaders } from './http.js';
import { extractTutorialSlugs, extractAdvocateSlugs } from './slug-parsers.js';

export default function fetchSlugs(srvUrl) {
  const catalogUrl = `${srvUrl}/build/catalog`;
  const res = http.get(
    catalogUrl,
    withAgentHeaders(catalogUrl, 'GET', {
      tags: { endpoint: 'setup-catalog' },
      timeout: '30s',
    }),
  );
  if (res.status !== 200) {
    throw new Error(
      `setup: /build/catalog returned ${res.status} — cannot resolve slugs`,
    );
  }
  const body = res.json();

  // Intersect catalog tutorials against /content/hashes so unbaked DB rows
  // (which return 404 at /tutorials/<slug>/) don't trip the <1% error ceiling.
  // Fail-open to the raw catalog list if /content/hashes is unreachable.
  let hashesBody = null;
  const hashesUrl = `${srvUrl}/content/hashes`;
  const hashesRes = http.get(
    hashesUrl,
    withAgentHeaders(hashesUrl, 'GET', {
      tags: { endpoint: 'setup-hashes' },
      timeout: '30s',
    }),
  );
  if (hashesRes.status === 200) {
    hashesBody = hashesRes.json();
  } else {
    console.warn(
      `setup: /content/hashes returned ${hashesRes.status} — using unfiltered catalog slugs`,
    );
  }

  const tutorialSlugs = extractTutorialSlugs(body, hashesBody);
  if (tutorialSlugs.length === 0) {
    throw new Error(
      'setup: /build/catalog returned zero servable tutorial slugs — env misconfigured?',
    );
  }

  // Advocates list — separate endpoint, one lookup.
  const advUrl = `${srvUrl}/api/advocates`;
  const advRes = http.get(
    advUrl,
    withAgentHeaders(advUrl, 'GET', {
      tags: { endpoint: 'setup-advocates' },
      timeout: '30s',
    }),
  );
  const advocateSlugs =
    advRes.status === 200 ? extractAdvocateSlugs(advRes.json()) : [];
  // Advocates being empty is a warning, not fatal — the /api/advocates/:slug/photo
  // scenario step will simply skip if no slugs are available.
  return { tutorialSlugs, advocateSlugs };
}
