import { describe, it, expect, vi, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import {
  BINARY_BATCH_CONTENT_TYPE,
  appendBatch,
  buildAppendBody,
  encodeTpb1Batch,
  resolvePublishSessionUrl,
} from '../../scripts/lib/publish-client.ts';

describe('Rust publisher client integration (#3528)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolvePublishSessionUrl', () => {
    it('routes to publisherUrl when useRustPublisher is true and URL is valid', () => {
      const res = resolvePublishSessionUrl({
        baseUrl: 'https://srv.example.com/',
        publisherUrl: 'https://publisher-rs.example.com///',
        useRustPublisher: true,
      });
      expect(res).toEqual({
        sessionBaseUrl: 'https://publisher-rs.example.com',
        usingRustPublisher: true,
      });
    });

    it('falls back to CAP baseUrl when kill-switch is false or publisherUrl is blank', () => {
      expect(
        resolvePublishSessionUrl({
          baseUrl: 'https://srv.example.com/',
          publisherUrl: 'https://publisher-rs.example.com',
          useRustPublisher: false,
        })
      ).toEqual({
        sessionBaseUrl: 'https://srv.example.com',
        usingRustPublisher: false,
      });

      expect(
        resolvePublishSessionUrl({
          baseUrl: 'https://srv.example.com/',
          publisherUrl: '   ',
          useRustPublisher: true,
        })
      ).toEqual({
        sessionBaseUrl: 'https://srv.example.com',
        usingRustPublisher: false,
      });
    });
  });

  describe('buildAppendBody sourceRepos forwarding', () => {
    it('includes sourceRepos when provided and omits when absent', () => {
      const withRepos = buildAppendBody({
        sessionId: 'sid-1',
        files: { a: 'x' },
        sourceRepos: { a: 'sap-tutorials/btp-foundation' },
      });
      expect(withRepos.sourceRepos).toEqual({ a: 'sap-tutorials/btp-foundation' });

      const withoutRepos = buildAppendBody({ sessionId: 'sid-1', files: { a: 'x' } });
      expect(withoutRepos.sourceRepos).toBeUndefined();
    });
  });

  describe('encodeTpb1Batch wire format parity with tutorials-publisher-rs', () => {
    it('encodes TPB1 magic, u32 LE header length, JSON header, and raw gzipped payloads', () => {
      const htmlA = gzipSync(Buffer.from('<main><h1>A</h1></main>', 'utf-8'));
      const srcA = gzipSync(Buffer.from('# A', 'utf-8'));
      const htmlShell = gzipSync(Buffer.from('<html><!-- MAIN --></html>', 'utf-8'));

      const frame = encodeTpb1Batch({
        sessionId: 'session-42',
        files: {
          'tut-a': htmlA.toString('base64'),
          __shell__: htmlShell.toString('base64'),
        },
        sources: {
          'tut-a': srcA.toString('base64'),
        },
        sourceCommits: { 'tut-a': 'deadbeef' },
        sourceRepos: { 'tut-a': 'sap-tutorials/btp-foundation' },
        metadata: { 'tut-a': { title: 'Tutorial A' } },
        bodyTexts: { 'tut-a': 'A' },
        branchSpecs: { 'tut-a': { branchPoints: [] } },
      });

      expect(frame.subarray(0, 4).toString('ascii')).toBe('TPB1');
      const headerLen = frame.readUInt32LE(4);
      const headerEnd = 8 + headerLen;
      const header = JSON.parse(frame.subarray(8, headerEnd).toString('utf-8'));

      expect(header.sessionId).toBe('session-42');
      expect(header.entries).toEqual([
        {
          slug: 'tut-a',
          htmlLen: htmlA.length,
          sourceLen: srcA.length,
          sourceCommit: 'deadbeef',
          sourceRepo: 'sap-tutorials/btp-foundation',
        },
        {
          slug: '__shell__',
          htmlLen: htmlShell.length,
          sourceLen: 0,
        },
      ]);
      expect(header.metadata).toEqual({ 'tut-a': { title: 'Tutorial A' } });
      expect(header.bodyTexts).toEqual({ 'tut-a': 'A' });
      expect(header.branchSpecs).toEqual({ 'tut-a': { branchPoints: [] } });

      // Verify exact raw byte slices following the header
      let cursor = headerEnd;
      expect(frame.subarray(cursor, cursor + htmlA.length).equals(htmlA)).toBe(true);
      cursor += htmlA.length;
      expect(frame.subarray(cursor, cursor + srcA.length).equals(srcA)).toBe(true);
      cursor += srcA.length;
      expect(frame.subarray(cursor, cursor + htmlShell.length).equals(htmlShell)).toBe(true);
      cursor += htmlShell.length;
      expect(cursor).toBe(frame.length);
    });
  });

  describe('appendBatch framing dispatch', () => {
    it('sends application/x-tutorials-batch-bin when binaryBatch is true', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ slugsAccepted: 1, batchHash: 'abc', totalSizeBytes: 10 }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const gz = gzipSync(Buffer.from('<main>ok</main>')).toString('base64');
      const res = await appendBatch({
        baseUrl: 'https://publisher.example.com',
        apiKey: 'secret-key',
        sessionId: 's1',
        files: { 'slug-1': gz },
        binaryBatch: true,
      });

      expect(res.slugsAccepted).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://publisher.example.com/content/publish/append');
      expect(init?.headers['Content-Type']).toBe(BINARY_BATCH_CONTENT_TYPE);
      expect(init?.headers.Authorization).toBe('Bearer secret-key');
      expect(Buffer.isBuffer(init?.body)).toBe(true);
      expect(init?.body.subarray(0, 4).toString('ascii')).toBe('TPB1');
    });

    it('defaults to application/json when binaryBatch is omitted', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ slugsAccepted: 1, batchHash: 'abc', totalSizeBytes: 10 }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      await appendBatch({
        baseUrl: 'https://srv.example.com',
        apiKey: 'secret-key',
        sessionId: 's1',
        files: { 'slug-1': 'abc' },
      });

      const [, init] = fetchSpy.mock.calls[0];
      expect(init?.headers['Content-Type']).toBe('application/json');
      expect(typeof init?.body).toBe('string');
    });
  });
});
