import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { ATTACHMENT_EXTENSIONS } from '../../scripts/parsers/attachment-links.ts';
const require = createRequire(import.meta.url);

describe.each([
  ['AppRouter', require('../../approuter/lib/media-policy.js'), require('../../approuter/lib/img-cdn-fetch.js')],
  ['shared content', require('../../packages/content/media-policy.cjs'), require('../../packages/content/img-cdn-fetch.cjs')],
])('%s media policy', (_name, policy, fetcher) => {
  const source = 'https://raw.githubusercontent.com/sap-tutorials/Tutorials/main/tutorials/sample/image.svg';
  it('requires HTTPS, a raw GitHub host, and an image extension', () => {
    expect(policy.parseMediaUrl(source)?.slug).toBe('sample');
    for (const url of [source.replace('https:', 'http:'), source.replace('raw.githubusercontent.com', 'evil.invalid'),
      source.replace('image.svg', 'private.md'), source.replace('https://', 'https://user:pass@'),
      source + '?channel=qa', source.replace('sample', 'sample%2fother')]) {
      expect(policy.parseMediaUrl(url)).toBeNull();
    }
  });
  it('rejects non-image MIME and makes SVG documents inert', () => {
    expect(policy.safeImageType('text/html')).toBe(false);
    expect(policy.safeImageType('text/plain')).toBe(false);
    expect(policy.safeImageType('image/svg+xml')).toBe(true);
    expect(policy.MEDIA_CSP).toContain('sandbox');
    expect(policy.MEDIA_CSP).toContain("script-src 'none'");
  });
  it('serves only the parser-supported attachment extensions', () => {
    expect(policy.ATTACHMENT_EXTENSIONS).toEqual(ATTACHMENT_EXTENSIONS);
    expect(policy.parseMediaUrl(source.replace('image.svg', 'sample.html'), 'attachment')).not.toBeNull();
    for (const extension of ['exe', 'js', 'vr', 'svg', 'bat']) {
      expect(policy.parseMediaUrl(source.replace('image.svg', `sample.${extension}`), 'attachment')).toBeNull();
    }
  });
  it('stops reading and cancels a chunked upstream at the byte limit', async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { cancelled = true; },
    }));
    await expect(policy.readMediaBody(response, 6)).rejects.toMatchObject({ upstreamStatus: 413 });
    expect(cancelled).toBe(true);
  });
  it('never borrows a private token for an anonymous 404', async () => {
    const safeFetch = vi.fn().mockResolvedValue({ status: 404 });
    const resolveImageGithubToken = vi.fn().mockResolvedValue('synthetic-private-token');
    const response = await fetcher.fetchImageResponse(source, {
      safeFetch, resolveImageGithubToken, host: 'raw.githubusercontent.com',
      allowedHosts: new Set(['raw.githubusercontent.com']), timeoutMs: 1000, maxRetries: 0,
    });
    expect(response.status).toBe(404);
    expect(resolveImageGithubToken).not.toHaveBeenCalled();
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect(safeFetch.mock.calls[0][1].allowedProtocols).toEqual(['https:']);
  });
});
