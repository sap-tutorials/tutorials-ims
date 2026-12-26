import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runHealthCheckLoop, checkOne, toAbsoluteUrl } from '../../srv/lib/link-health-core.js';
import { _setLookupForTests } from '../../srv/lib/safe-fetch.js';

beforeEach(() => _setLookupForTests(async () => [{ address: '93.184.216.34', family: 4 }]));
afterEach(() => { _setLookupForTests(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('checkOne', () => {
  it('maps a fast 200 to OK', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    expect(await checkOne('https://x/y', 1500)).toBe('OK');
  });
  it('maps a thrown fetch to BROKEN', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ENOTFOUND'); }));
    expect(await checkOne('https://x/y', 1500)).toBe('BROKEN');
  });
  it.each(['https://127.0.0.1/', 'https://10.0.0.1/', 'http://169.254.169.254/', 'https://[::1]/'])('blocks private literal %s without fetching', async url => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne(url, 1500)).toBe('BROKEN');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('blocks a hostname with any private DNS answer', async () => {
    _setLookupForTests(async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.1', family: 4 }]);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne('https://external.example/', 1500)).toBe('BROKEN');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('revalidates redirects and cancels their unused bodies', async () => {
    const cancel = vi.fn(async () => {});
    const fetch = vi.fn(async () => ({ status: 302, headers: new Headers({ location: 'http://169.254.169.254/' }), body: { cancel } }));
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne('https://external.example/', 1500)).toBe('BROKEN');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].redirect).toBe('manual');
    expect(cancel).toHaveBeenCalled();
  });
  it('rejects redirects to hostnames resolving privately', async () => {
    _setLookupForTests(async host => [{ address: host === 'internal.example' ? '10.0.0.1' : '93.184.216.34', family: 4 }]);
    const fetch = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://internal.example/' } }));
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne('https://external.example/', 1500)).toBe('BROKEN');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('allows legitimate cross-host public redirects', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 302, headers: { location: 'https://another-public.example/path' } }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne('https://external.example/', 1500)).toBe('OK');
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['https://external.example/', 'https://another-public.example/path']);
  });
  it.each([403, 405, 501])('preserves guarded HEAD to GET fallback for %i and cancels bodies', async status => {
    const cancelHead = vi.fn(async () => {});
    const cancelGet = vi.fn(async () => {});
    const fetch = vi.fn().mockResolvedValueOnce({ ok: false, status, body: { cancel: cancelHead } })
      .mockResolvedValueOnce({ ok: true, status: 200, body: { cancel: cancelGet } });
    vi.stubGlobal('fetch', fetch);
    expect(await checkOne('https://legitimate-external.example/', 1500)).toBe('OK');
    expect(fetch.mock.calls.map(call => call[1].method)).toEqual(['HEAD', 'GET']);
    expect(cancelHead).toHaveBeenCalled();
    expect(cancelGet).toHaveBeenCalled();
  });
  it('resolves public-base root-relative links without replacing the host', async () => {
    const url = toAbsoluteUrl('/missions/', 'https://public.example/');
    expect(url).toBe('https://public.example/missions/');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    expect(await checkOne(url, 1500)).toBe('OK');
    expect(toAbsoluteUrl('//127.0.0.1/', 'https://public.example')).toBe('https://public.example//127.0.0.1/');
  });
});

describe('runHealthCheckLoop', () => {
  it('applies linkStatusOverride without fetching and reports counts', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const rows = [{ id: 1, linkStatusOverride: 'OK' }, { id: 2, linkStatusOverride: 'BROKEN' }];
    const updated = [];
    const counts = await runHealthCheckLoop(
      rows, (r) => `https://x/${r.id}`, (r, s) => { updated.push([r.id, s]); }, 1500);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(counts).toEqual({ ok: 1, slow: 0, broken: 1, skipped: 0 });
    expect(updated).toEqual([[1, 'OK'], [2, 'BROKEN']]);
  });
  it('skips rows whose resolveUrl returns null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    const counts = await runHealthCheckLoop(
      [{ id: 1 }], () => null, () => {}, 1500);
    expect(counts.skipped).toBe(1);
  });
});
