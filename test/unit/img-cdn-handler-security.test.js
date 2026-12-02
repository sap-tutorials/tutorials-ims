import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const { createImgCdnHandler } = createRequire(import.meta.url)('../../approuter/lib/img-cdn-handler.js');

function response() { return { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } }; }
function harness() {
  const cache = { get: vi.fn(), set: vi.fn() };
  const authorizePublic = vi.fn().mockResolvedValue(200);
  const loadProcessedImage = vi.fn().mockResolvedValue({ buffer: Buffer.from('svg'), contentType: 'image/svg+xml', xImgCdn: 'test' });
  return { cache, authorizePublic, loadProcessedImage, handler: createImgCdnHandler({ cache, authorizePublic, loadProcessedImage }) };
}
const raw = 'https://raw.githubusercontent.com/sap-tutorials/Tutorials/main/tutorials/sample/image.svg';
function request(path = '/img-cdn', u = raw) { return { method: 'GET', url: `${path}?u=${encodeURIComponent(u)}`, headers: {} }; }

describe('Image proxy security boundary', () => {
  it('has assignable preview roles in both DEV and PROD security descriptors', () => {
    for (const [file, suffix] of [['xs-security.json', ''], ['xs-security-prod.json', ' (Prod)']]) {
      const security = JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
      for (const [scope, template, collection] of [
        ['Tutorial.Author', 'TutorialAuthor', 'Tutorials Author'],
        ['Tutorial.PreRelease', 'TutorialPreRelease', 'Tutorials PreRelease'],
      ]) {
        expect(security.scopes.some(entry => entry.name === `$XSAPPNAME.${scope}`)).toBe(true);
        expect(security['role-templates'].find(entry => entry.name === template)?.['scope-references'])
          .toContain(`$XSAPPNAME.${scope}`);
        expect(security['role-collections'].find(entry => entry.name === collection + suffix)?.['role-template-references'])
          .toContain(`$XSAPPNAME.${template}`);
      }
    }
  });
  it('has protected AppRouter routes for every legacy private-media redirect', () => {
    const { routes } = JSON.parse(readFileSync(new URL('../../approuter/xs-app.json', import.meta.url), 'utf8'));
    for (const [channel, role] of [['qa', 'Tutorial.Author'], ['prerelease', 'Tutorial.PreRelease']]) {
      for (const path of [`/media-${channel}/img-cdn?u=synthetic`, `/content/media-${channel}/image-source?u=synthetic`, `/content/media-${channel}/attachment-source?u=synthetic&dl=1`]) {
        const route = routes.find(candidate => new RegExp(candidate.source).test(path));
        expect(route).toMatchObject({ authenticationType: 'xsuaa', scope: `$XSAPPNAME.${role}`, destination: 'srv-api' });
      }
    }
  });
  it('does not serve a cached image after public policy denies it', async () => {
    const h = harness();
    h.cache.get.mockReturnValue({ buffer: Buffer.from('private'), contentType: 'image/png' });
    h.authorizePublic.mockResolvedValue(403);
    const res = response();
    await h.handler(request(), res, vi.fn());
    expect(res.status).toBe(403);
    expect(h.cache.get).not.toHaveBeenCalled();
    expect(h.loadProcessedImage).not.toHaveBeenCalled();
  });
  it('makes an SVG cache hit inert', async () => {
    const h = harness();
    h.cache.get.mockReturnValue({ buffer: Buffer.from('svg'), contentType: 'image/svg+xml' });
    const res = response();
    await h.handler(request(), res, vi.fn());
    expect(res.status).toBe(200);
    expect(res.headers['Content-Security-Policy']).toContain("script-src 'none'");
    expect(res.headers['Content-Security-Policy']).toContain('sandbox');
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(h.authorizePublic).toHaveBeenCalledWith(raw);
  });
  it('redirects legacy QA image URLs before inspecting the public cache', async () => {
    const h = harness();
    const res = response();
    await h.handler(request('/img-cdn', raw.replace('Tutorials/', 'Tutorials-Contribution/')), res, vi.fn());
    expect(res.status).toBe(307);
    expect(res.headers.Location).toMatch(/^\/media-qa\/img-cdn/);
    expect(h.cache.get).not.toHaveBeenCalled();
    expect(h.loadProcessedImage).not.toHaveBeenCalled();
  });
  it('never serves private images from or writes them to the public cache', async () => {
    const h = harness();
    const req = request('/media-qa/img-cdn', raw.replace('Tutorials/', 'Tutorials-Contribution/'));
    req.session = { user: { token: { accessToken: 'synthetic-verified-jwt' } } };
    const res = response();
    await h.handler(req, res, vi.fn());
    expect(res.status).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(h.cache.get).not.toHaveBeenCalled();
    expect(h.cache.set).not.toHaveBeenCalled();
    expect(h.loadProcessedImage.mock.calls[0][4]).toEqual({ channel: 'qa', authorization: 'Bearer synthetic-verified-jwt' });
  });
  it('rejects a private request without authentication before loading bytes', async () => {
    const h = harness();
    const res = response();
    await h.handler(request('/media-qa/img-cdn'), res, vi.fn());
    expect(res.status).toBe(401);
    expect(h.loadProcessedImage).not.toHaveBeenCalled();
  });
  it('skips cached historical bytes and healing when publication is unverified', async () => {
    const h = harness();
    h.authorizePublic.mockResolvedValue({ status: 200, mayPersist: false, cacheable: false });
    const res = response();
    await h.handler(request(), res, vi.fn());
    expect(res.status).toBe(200);
    expect(h.cache.get).not.toHaveBeenCalled();
    expect(h.cache.set).not.toHaveBeenCalled();
    expect(h.loadProcessedImage.mock.calls[0][4]).toEqual({ mayPersist: false });
  });
  it('bounds simultaneous private fetches and image processing', async () => {
    let release;
    const h = harness();
    h.loadProcessedImage.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const handler = createImgCdnHandler({ ...h, maxConcurrent: 1 });
    const req = request('/media-qa/img-cdn');
    req.headers.authorization = 'Bearer synthetic';
    const first = handler(req, response(), vi.fn());
    const busy = response();
    await handler(req, busy, vi.fn());
    expect(busy.status).toBe(503);
    release({ buffer: Buffer.from('svg'), contentType: 'image/svg+xml', xImgCdn: 'test' });
    await first;
  });
});
