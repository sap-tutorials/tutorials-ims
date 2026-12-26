import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import cds from '@sap/cds';

vi.mock('../../srv/lib/devtoberfest-transcript.js', () => ({ fetchTranscript: vi.fn() }));
vi.mock('../../srv/lib/teched-devtoberfest-crosslink.js', () => ({ computeRelatedTechEdByDtfSession: vi.fn() }));
import { fetchTranscript } from '../../srv/lib/devtoberfest-transcript.js';

const VIDEO = '5u2Z6hR7-28';
let handler, rows, metadata, blobRead, writes;

function query(entity, one = false) {
  const q = {
    columns: () => q, where: () => q, limit: () => q,
    then: (resolve, reject) => Promise.resolve().then(() => {
      if (entity === 'Transcript') return metadata;
      if (!rows[entity]) throw new Error('Missing facade');
      return one ? rows[entity][0] : rows[entity];
    }).then(resolve, reject),
  };
  return q;
}

async function call(video = VIDEO) {
  const res = { setHeader: vi.fn(), status: vi.fn(function (status) { this.statusCode = status; return this; }),
    json: vi.fn(function (body) { this.body = body; return this; }) };
  await handler({ query: { video } }, res);
  return res;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  rows = { Edition: [{ ID: 'edition' }], Track: [{ ID: 'track', EDITION_ID: 'edition' }],
    Session: [{ TRACK_ID: 'track', STATUS: 'Confirmed', YOUTUBEURL: `https://youtube.com/watch?v=${VIDEO}` }] };
  metadata = null;
  blobRead = vi.fn();
  writes = vi.fn(async () => {});
  vi.spyOn(cds.connect, 'to').mockResolvedValue({});
  vi.spyOn(cds, 'entities', 'get').mockReturnValue(namespace => namespace === 'external.devtoberfest'
    ? { Session: 'Session', Edition: 'Edition', Track: 'Track' } : { Transcript: 'Transcript' });
  vi.stubGlobal('SELECT', { from: entity => query(entity), one: { from: entity => query(entity, true) } });
  vi.stubGlobal('UPSERT', { into: () => ({ entries: writes }) });
  vi.spyOn(cds, 'db', 'get').mockReturnValue({ run: blobRead });
  fetchTranscript.mockResolvedValue({ source: 'none', lang: '', segments: [] });
  ({ transcriptHandler: handler } = await import('../../srv/routes/devtoberfest-schedule.js'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('anonymous transcript resource bounds', () => {
  it.each(['../video', 'x'.repeat(200), ['5u2Z6hR7-28'], 'invalid'])('rejects noncanonical IDs before DB/network access: %j', async video => {
    expect((await call(video)).statusCode).toBe(400);
    expect(cds.connect.to).not.toHaveBeenCalled();
    expect(fetchTranscript).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it('fails closed for an unavailable planner facade', async () => {
    rows = {};
    expect((await call()).statusCode).toBe(503);
    expect(fetchTranscript).not.toHaveBeenCalled();
  });

  it.each(['Draft', 'Cancelled', ''])('does not allow hidden sessions (%s), even with a cached transcript', async status => {
    rows.Session[0].STATUS = status;
    metadata = { videoId: VIDEO, source: 'uploaded', fetchedAt: new Date().toISOString() };
    expect((await call()).statusCode).toBe(404);
    expect(fetchTranscript).not.toHaveBeenCalled();
    expect(blobRead).not.toHaveBeenCalled();
  });

  it('rejects unknown canonical IDs without caching or fetching them', async () => {
    expect((await call('abcdefghijk')).statusCode).toBe(404);
    expect(fetchTranscript).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it('preserves valid cached transcripts and the existing response shape', async () => {
    const segments = [{ start: 1, text: 'Hello' }];
    metadata = { videoId: VIDEO, source: 'uploaded', lang: 'en', fetchedAt: new Date().toISOString() };
    blobRead.mockResolvedValue([{ SEGMENTS: gzipSync(JSON.stringify(segments)) }]);
    const res = await call();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ videoId: VIDEO, source: 'uploaded', lang: 'en', segments });
    expect(fetchTranscript).not.toHaveBeenCalled();
  });

  it('coalesces identical misses and never persists negative results', async () => {
    await Promise.all([call(), call(), call()]);
    await call();
    expect(fetchTranscript).toHaveBeenCalledTimes(1);
    expect(writes).not.toHaveBeenCalled();
  });

  it('expires negative cache after 15 minutes', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await call();
    now += 15 * 60 * 1000 + 1;
    await call();
    expect(fetchTranscript).toHaveBeenCalledTimes(2);
    expect(writes).not.toHaveBeenCalled();
  });

  it('persists successful transcripts only for published videos', async () => {
    fetchTranscript.mockResolvedValue({ source: 'auto', lang: 'en', segments: [{ start: 0, text: 'Hello' }] });
    expect((await call()).statusCode).toBe(200);
    expect(writes).toHaveBeenCalledWith(expect.objectContaining({ videoId: VIDEO, source: 'auto', segments: expect.any(Buffer) }));
  });

  it('evicts old negative entries at the 256-entry cardinality bound', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const ids = Array.from({ length: 256 }, (_, i) => String(i).padStart(11, '0'));
    rows.Session.push(...ids.map(id => ({ TRACK_ID: 'track', STATUS: 'Completed', YOUTUBEURL: `https://youtu.be/${id}` })));
    await call();
    for (const id of ids) { now += 1000; await call(id); }
    await call();
    expect(fetchTranscript).toHaveBeenCalledTimes(258);
    expect(writes).not.toHaveBeenCalled();
  });

  it('bounds distinct in-flight endpoint requests without an unbounded queue', async () => {
    let release;
    cds.connect.to.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const pending = Array.from({ length: 8 }, (_, i) => call(String(i).padStart(11, '0')));
    expect((await call('abcdefghijk')).statusCode).toBe(429);
    release({});
    await Promise.all(pending);
  });

  it('does not overwrite an expired successful cache entry on a transient miss', async () => {
    metadata = { videoId: VIDEO, source: 'uploaded', lang: 'en', fetchedAt: '2020-01-01T00:00:00Z' };
    expect((await call()).statusCode).toBe(200);
    expect(writes).not.toHaveBeenCalled();
  });

  it('enforces the endpoint limit even for invalid keys with no deployment flag', async () => {
    for (let i = 0; i < 120; i++) expect((await call('invalid')).statusCode).toBe(400);
    const res = await call('invalid');
    expect(res.statusCode).toBe(429);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });
});
