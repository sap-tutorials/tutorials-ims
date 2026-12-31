// test/unit/sage-rust-preview.test.js
// Verifies Item #6 (#3530 Track 1C): zero-Hugo preview delegation from srv-sage
// to tutorials-publisher-rs via RUST_PREVIEW_URL with fail-open fallback to
// local Hugo renderPreview, plus MTA descriptor parity.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { load as parseYaml } from 'js-yaml';

// Mock preview-renderer so unit tests run cleanly in fresh checkouts before
// `npm run prebuild:parsers-bundle` generates gitignored srv-sage/lib/parsers.bundle.mjs.
vi.mock('../../srv-sage/preview-renderer.js', () => ({
  renderPreview: vi.fn(),
  errorHtml: (title, detail) => `<html><body><h1>${title}</h1><pre>${detail}</pre></body></html>`,
}));

import { createPreviewRenderHandler } from '../../srv-sage/server.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function makeMockRes() {
  const headers = {};
  const res = {
    statusCode: null,
    body: null,
    headers,
    set(k, v) {
      headers[k.toLowerCase()] = v;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function makeSemaphore() {
  let released = 0;
  return {
    get released() { return released; },
    async acquire() {
      return {
        release() { released += 1; },
      };
    },
  };
}

describe('srv-sage RUST_PREVIEW_URL delegation (#3530 Track 1C)', () => {
  const origRustUrl = process.env.RUST_PREVIEW_URL;
  let warnSpy;
  let logSpy;

  beforeEach(() => {
    delete process.env.RUST_PREVIEW_URL;
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
    if (origRustUrl === undefined) delete process.env.RUST_PREVIEW_URL;
    else process.env.RUST_PREVIEW_URL = origRustUrl;
  });

  it('(a) delegates POST /preview/render to tutorials-publisher-rs when RUST_PREVIEW_URL is set', async () => {
    process.env.RUST_PREVIEW_URL = 'https://publisher.example.invalid///';

    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '<html><body>Rust rendered</body></html>',
    });
    const resolveSecretFn = vi.fn().mockResolvedValue('secret-content-key');
    const renderPreviewFn = vi.fn();
    const sem = makeSemaphore();

    const handler = createPreviewRenderHandler({
      fetchFn,
      resolveSecretFn,
      renderPreviewFn,
      semaphore: sem,
    });

    const res = makeMockRes();
    await handler(
      { body: { markdown: '# Hello\n\n### Step 1', rulesVr: '[VALIDATE_1]\n###Rule' } },
      res,
    );

    expect(resolveSecretFn).toHaveBeenCalledWith('CONTENT_API_KEY', { logTag: '[srv-sage][preview]' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://publisher.example.invalid/content/preview/render');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers.Authorization).toBe('Bearer secret-content-key');
    expect(JSON.parse(init.body)).toEqual({
      markdown: '# Hello\n\n### Step 1',
      rulesVr: '[VALIDATE_1]\n###Rule',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);

    expect(renderPreviewFn).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['x-render-engine']).toBe('tutorials-renderer-rs');
    expect(res.body).toBe('<html><body>Rust rendered</body></html>');
    expect(sem.released).toBe(1);
  });

  it('(a2) omits rulesVr and Authorization header when not provided / secret absent', async () => {
    process.env.RUST_PREVIEW_URL = 'https://publisher.example.invalid';

    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '<html><body>Rust minimal</body></html>',
    });
    const resolveSecretFn = vi.fn().mockResolvedValue(null);
    const renderPreviewFn = vi.fn();

    const handler = createPreviewRenderHandler({
      fetchFn,
      resolveSecretFn,
      renderPreviewFn,
      semaphore: makeSemaphore(),
    });

    const res = makeMockRes();
    await handler({ body: { markdown: '# Only markdown' } }, res);

    const [, init] = fetchFn.mock.calls[0];
    expect(init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({ markdown: '# Only markdown' });
    expect(res.headers['x-render-engine']).toBe('tutorials-renderer-rs');
    expect(renderPreviewFn).not.toHaveBeenCalled();
  });

  it('(b1) fails open to local Hugo renderPreview on non-2xx response from Rust preview', async () => {
    process.env.RUST_PREVIEW_URL = 'https://publisher.example.invalid';

    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      text: async () => 'Bad Gateway',
    });
    const resolveSecretFn = vi.fn().mockResolvedValue('secret-key');
    const renderPreviewFn = vi.fn().mockResolvedValue({
      html: '<html><body>Hugo fallback</body></html>',
      status: 'ok',
      durationMs: 42,
      bytes: 39,
    });
    const sem = makeSemaphore();

    const handler = createPreviewRenderHandler({
      fetchFn,
      resolveSecretFn,
      renderPreviewFn,
      semaphore: sem,
    });

    const res = makeMockRes();
    await handler({ body: { markdown: '# Tutorial', rulesVr: '[VALIDATE_1]' } }, res);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const warnPayload = JSON.parse(warnSpy.mock.calls[0][0]);
    expect(warnPayload.status).toBe('fallback_to_hugo');
    expect(warnPayload.error).toContain('HTTP 502');

    expect(renderPreviewFn).toHaveBeenCalledWith('# Tutorial', '[VALIDATE_1]');
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-render-engine']).toBe('hugo');
    expect(res.body).toBe('<html><body>Hugo fallback</body></html>');
    expect(sem.released).toBe(1);
  });

  it('(b2) fails open to local Hugo renderPreview on network error or timeout', async () => {
    process.env.RUST_PREVIEW_URL = 'https://publisher.example.invalid';

    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    const fetchFn = vi.fn().mockRejectedValue(timeoutErr);
    const resolveSecretFn = vi.fn().mockResolvedValue('secret-key');
    const renderPreviewFn = vi.fn().mockResolvedValue({
      html: '<html><body>Hugo after timeout</body></html>',
      status: 'ok',
      durationMs: 55,
      bytes: 44,
    });

    const handler = createPreviewRenderHandler({
      fetchFn,
      resolveSecretFn,
      renderPreviewFn,
      semaphore: makeSemaphore(),
    });

    const res = makeMockRes();
    await handler({ body: { markdown: '# Timeout case' } }, res);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const warnPayload = JSON.parse(warnSpy.mock.calls[0][0]);
    expect(warnPayload.status).toBe('fallback_to_hugo');
    expect(warnPayload.error).toContain('timeout');

    expect(renderPreviewFn).toHaveBeenCalledWith('# Timeout case', undefined);
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-render-engine']).toBe('hugo');
    expect(res.body).toBe('<html><body>Hugo after timeout</body></html>');
  });

  it('(c) renders locally via Hugo without calling fetch when RUST_PREVIEW_URL is unset or blank', async () => {
    for (const val of [undefined, '', '   ']) {
      if (val === undefined) delete process.env.RUST_PREVIEW_URL;
      else process.env.RUST_PREVIEW_URL = val;

      const fetchFn = vi.fn();
      const resolveSecretFn = vi.fn();
      const renderPreviewFn = vi.fn().mockResolvedValue({
        html: '<html><body>Direct Hugo</body></html>',
        status: 'ok',
        durationMs: 30,
        bytes: 37,
      });

      const handler = createPreviewRenderHandler({
        fetchFn,
        resolveSecretFn,
        renderPreviewFn,
        semaphore: makeSemaphore(),
      });

      const res = makeMockRes();
      await handler({ body: { markdown: '# Local render' } }, res);

      expect(fetchFn).not.toHaveBeenCalled();
      expect(resolveSecretFn).not.toHaveBeenCalled();
      expect(renderPreviewFn).toHaveBeenCalledWith('# Local render', undefined);
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-render-engine']).toBe('hugo');
      expect(res.body).toBe('<html><body>Direct Hugo</body></html>');
    }
  });

  it('keeps mta-sage.yaml kill-switch default and mta-sage-{dev,prod}.mtaext RUST_PREVIEW_URL in parity with dev/prod mtaext', () => {
    const loadYaml = (rel) => parseYaml(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const findMod = (doc, name) => (doc?.modules || []).find((m) => m.name === name);

    const mtaSage = loadYaml('mta-sage.yaml');
    const sageDev = loadYaml('deploy/mta-sage-dev.mtaext');
    const sageProd = loadYaml('deploy/mta-sage-prod.mtaext');
    const mainDev = loadYaml('deploy/dev.mtaext');
    const mainProd = loadYaml('deploy/prod.mtaext');

    expect(findMod(mtaSage, 'tutorials-srv-sage')?.properties?.RUST_PREVIEW_URL).toBe('');
    expect(findMod(sageDev, 'tutorials-srv-sage')?.properties?.RUST_PREVIEW_URL).toBe(
      findMod(mainDev, 'tutorials-srv-qa')?.properties?.RUST_PREVIEW_URL,
    );
    expect(findMod(sageProd, 'tutorials-srv-sage')?.properties?.RUST_PREVIEW_URL).toBe(
      findMod(mainProd, 'tutorials-srv-qa')?.properties?.RUST_PREVIEW_URL,
    );
  });
});
