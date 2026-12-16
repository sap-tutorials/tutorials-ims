import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { analyzePrompt, optimizePrompt } from '../api/prompt-optimizer-api';
import { _resetCsrfTokenCacheForTests, _seedCsrfTokenForTests } from '../api/csrf-fetch';

describe('prompt-optimizer-api transport auth/CSRF contract', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    _resetCsrfTokenCacheForTests();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('analyzePrompt() posts directly with plain fetch() and NEVER triggers GET /auth/user CSRF handshake (anonymous-safe)', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ synthesisMode: 'blueprint', optimizedPromptMarkdown: '# OK' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const res = await analyzePrompt({
      prompt: 'Build a CAP app',
      targetRuntime: 'coding-agent',
      domains: [],
      pillars: ['cap-node'],
      guardrails: ['clean-core-tier1'],
    });

    expect(res.synthesisMode).toBe('blueprint');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/prompt-optimizer-api/analyze');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    // Explicitly verify /auth/user was never called
    expect(fetchSpy.mock.calls.some((args: unknown[]) => String(args[0]).includes('/auth/user'))).toBe(false);
  });

  it('optimizePrompt() uses csrfFetch() and sends x-csrf-token header', async () => {
    _seedCsrfTokenForTests('tok-xyz-123');
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ synthesisMode: 'ai', optimizedPromptMarkdown: '# AI' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const res = await optimizePrompt({
      prompt: 'Build a CAP app',
      targetRuntime: 'coding-agent',
      domains: [],
      pillars: ['cap-node'],
      guardrails: ['clean-core-tier1'],
      includeDeveloperMemory: false,
    });

    expect(res.synthesisMode).toBe('ai');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/prompt-optimizer-api/optimize');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-csrf-token')).toBe('tok-xyz-123');
  });
});
