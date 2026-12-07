import cds from '@sap/cds';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveHandler, markdownServeHandler, preReleaseNavHandler } from '../lib/content-store.js';

const NS = 'com.sap.developers.ims';

cds.test('serve', '--project', '.', '--in-memory');

function mockReq(url, params = {}, headers = {}) {
  return {
    url,
    originalUrl: url,
    params,
    headers,
    get(k) { return this.headers[k.toLowerCase()]; },
  };
}

function mockRes() {
  const r = {
    _status: 200,
    headers: {},
    body: null,
    status(c) { r._status = c; return r; },
    setHeader(k, v) { r.headers[k] = v; r.headers[k.toLowerCase()] = v; },
    getHeader(k) { return r.headers[k] ?? r.headers[k.toLowerCase()]; },
    json(b) { r.body = b; return r; },
    send(b) { r.body = b; return r; },
    end(b) { if (b != null) r.body = b; return r; },
  };
  return r;
}

describe('#3168 Phase 5: Pre-release Navigator & Tutorial Page UX', () => {
  let ContentFiles, ContentCurrent, ContentManifest, Tutorials;

  beforeAll(async () => {
    await cds.connect.to('db');
    ({ ContentFiles, ContentCurrent, ContentManifest, Tutorials } = cds.entities(NS));
  });

  beforeEach(async () => {
    await DELETE.from(Tutorials);
    await DELETE.from(ContentFiles);
    await DELETE.from(ContentCurrent);
    await DELETE.from(ContentManifest);

    await INSERT.into(ContentManifest).entries({
      version: 1, status: 'ACTIVE', activatedAt: new Date().toISOString(),
    });
  });

  it('5.1: TutorialNavigator.vue skips /build/navigator when running on /tutorials-prerelease', () => {
    const vueSrc = readFileSync(
      join(process.cwd(), 'hugo-apps', 'src', 'navigator', 'TutorialNavigator.vue'),
      'utf-8',
    );
    expect(vueSrc).toContain("const isPrereleaseChannel = navBase === '/tutorials-prerelease' || hrefBase === '/tutorials-prerelease'");
    expect(vueSrc).toContain("isPrereleaseChannel ? Promise.resolve(null) : fetch('/build/navigator')");
  });

  it('5.2a: gated HTML, Markdown, and _nav responses set X-Robots-Tag: noindex, nofollow and rewrite internal /tutorial-navigator/ and /tutorials/* links to /tutorials-prerelease/*', async () => {
    const slug = 'ux-gated-tut';
    const html = [
      '<html><body>',
      '<nav class="tutorial-breadcrumbs"><ul class="fd-breadcrumb">',
      '<li class="fd-breadcrumb__item"><a class="fd-breadcrumb__link" href="/tutorial-navigator/">Tutorial Navigator</a></li>',
      '</ul></nav>',
      '<main><h1>Pre-release UX</h1></main>',
      '<div class="tutorial-nav-bottom">',
      '<a href="/tutorials/prev-gated-slug" class="nav-pill">Previous</a>',
      '<a href="/tutorials/next-gated-slug?from=g1" class="nav-pill nav-pill--primary">Next</a>',
      '</div>',
      '</body></html>',
    ].join('');
    const md = '---\ntitle: Pre-release UX\n---\n\n### Step 1\nHello\n';

    await INSERT.into(Tutorials).entries({
      ID: cds.utils.uuid(), slug, title: 'Pre-release UX', status: 'ACTIVE', visibility: 'ROLE_GATED',
    });
    await INSERT.into(ContentFiles).entries({
      slug, version: 1,
      content: gzipSync(Buffer.from(html)),
      sourceContent: gzipSync(Buffer.from(md)),
      contentHash: `h-${slug}`, sourceHash: `s-${slug}`,
      mimeType: 'text/html', sizeBytes: html.length,
    });

    // HTML gated serve
    const htmlRes = mockRes();
    await serveHandler(
      mockReq(`/content/tutorials-prerelease/${slug}`, { slug: [slug] }),
      htmlRes,
      { gated: true },
    );
    expect(htmlRes._status).toBe(200);
    expect(htmlRes.headers['Cache-Control']).toBe('private, no-store');
    expect(htmlRes.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    const servedHtml = Buffer.from(htmlRes.body).toString('utf-8');
    expect(servedHtml).toContain('href="/tutorials-prerelease/"');
    expect(servedHtml).not.toContain('href="/tutorial-navigator/"');
    expect(servedHtml).toContain('href="/tutorials-prerelease/prev-gated-slug"');
    expect(servedHtml).toContain('href="/tutorials-prerelease/next-gated-slug?from=g1"');

    // Markdown gated serve
    const mdRes = mockRes();
    await markdownServeHandler(
      mockReq(`/content/tutorials-prerelease/${slug}.md`, { slug }),
      mdRes,
      { gated: true },
    );
    expect(mdRes._status).toBe(200);
    expect(mdRes.headers['Cache-Control']).toBe('private, no-store');
    expect(mdRes.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    // Gated _nav serve
    const navRes = mockRes();
    await preReleaseNavHandler(mockReq('/content/tutorials-prerelease/_nav'), navRes, { gated: true });
    expect(navRes._status).toBe(200);
    expect(navRes.headers['Cache-Control']).toBe('private, no-store');
    expect(navRes.headers['X-Robots-Tag']).toBe('noindex, nofollow');
  });

  it('5.2b: Hugo partials parameterize tutorial links for prerelease and qa channels and emit robots noindex for .Params.private', () => {
    const breadcrumbs = readFileSync(join(process.cwd(), 'hugo', 'layouts', 'partials', 'breadcrumbs.html'), 'utf-8');
    expect(breadcrumbs).toContain('"/tutorials-prerelease/"');
    expect(breadcrumbs).toContain('"/tutorials-prerelease"');

    const navBottom = readFileSync(join(process.cwd(), 'hugo', 'layouts', 'partials', 'tutorial-nav-bottom.html'), 'utf-8');
    expect(navBottom).toContain('"/tutorials-prerelease"');

    const feedbackShare = readFileSync(join(process.cwd(), 'hugo', 'layouts', 'partials', 'feedback-share.html'), 'utf-8');
    expect(feedbackShare).toContain('"/tutorials-prerelease"');

    const missionSideNav = readFileSync(join(process.cwd(), 'hugo', 'layouts', 'partials', 'mission-side-nav.html'), 'utf-8');
    expect(missionSideNav).toContain('"/tutorials-prerelease"');

    const headMeta = readFileSync(join(process.cwd(), 'hugo', 'layouts', 'partials', 'head-meta.html'), 'utf-8');
    expect(headMeta).toContain('or .Params.robotsNoIndex .Params.private');
  });
});
