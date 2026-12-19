import { describe, it, expect, vi, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import {
  BINARY_BATCH_CONTENT_TYPE,
  appendBatch,
  buildAppendBody,
  encodeTpb1Batch,
  resolvePublishSessionUrl,
  resolveRustPublisherOptions,
} from '../../scripts/lib/publish-client.ts';

describe('Rust publisher client integration (#3528)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolveRustPublisherOptions', () => {
    it('defaults off and does NOT implicitly enable when only --publisher-url or PUBLISHER_URL is set', () => {
      expect(resolveRustPublisherOptions([], {})).toEqual({
        publisherUrl: '',
        useRustPublisher: false,
        binaryBatch: false,
      });

      expect(
        resolveRustPublisherOptions(['--publisher-url', 'https://pub.example.com'], {})
      ).toEqual({
        publisherUrl: 'https://pub.example.com',
        useRustPublisher: false,
        binaryBatch: false,
      });

      expect(
        resolveRustPublisherOptions([], { PUBLISHER_URL: 'https://pub.example.com' })
      ).toEqual({
        publisherUrl: 'https://pub.example.com',
        useRustPublisher: false,
        binaryBatch: false,
      });
    });

    it('enables routing + binaryBatch by default when USE_RUST_PUBLISHER=true or --use-rust-publisher', () => {
      expect(
        resolveRustPublisherOptions([], {
          USE_RUST_PUBLISHER: 'true',
          PUBLISHER_URL: 'https://pub.example.com',
        })
      ).toEqual({
        publisherUrl: 'https://pub.example.com',
        useRustPublisher: true,
        binaryBatch: true,
      });

      expect(
        resolveRustPublisherOptions(['--use-rust-publisher', '--publisher-url', 'https://cli.example.com'], {
          PUBLISHER_URL: 'https://env.example.com',
          PUBLISH_BINARY_BATCH: 'false',
        })
      ).toEqual({
        publisherUrl: 'https://cli.example.com',
        useRustPublisher: true,
        binaryBatch: false,
      });
    });
  });

  describe('resolvePublishSessionUrl', () => {
    it('routes to publisherUrl when useRustPublisher is true on prod channel', () => {
      expect(
        resolvePublishSessionUrl({
          baseUrl: 'https://srv.example.com/',
          publisherUrl: 'https://publisher-rs.example.com///',
          useRustPublisher: true,
          channel: 'prod',
        })
      ).toEqual({
        sessionBaseUrl: 'https://publisher-rs.example.com',
        usingRustPublisher: true,
      });
    });

    it('returns CAP baseUrl when kill-switch is false (including on QA channel)', () => {
      expect(
        resolvePublishSessionUrl({
          baseUrl: 'https://srv-qa.example.com/',
          publisherUrl: 'https://publisher-rs.example.com',
          useRustPublisher: false,
          channel: 'qa',
        })
      ).toEqual({
        sessionBaseUrl: 'https://srv-qa.example.com',
        usingRustPublisher: false,
      });
    });

    it('throws loudly when useRustPublisher is true but publisherUrl is missing or invalid', () => {
      expect(() =>
        resolvePublishSessionUrl({
          baseUrl: 'https://srv.example.com',
          publisherUrl: '   ',
          useRustPublisher: true,
          channel: 'prod',
        })
      ).toThrow(/PUBLISHER_URL is missing or invalid/);

      expect(() =>
        resolvePublishSessionUrl({
          baseUrl: 'https://srv.example.com',
          publisherUrl: 'not-a-url',
          useRustPublisher: true,
          channel: 'prod',
        })
      ).toThrow(/PUBLISHER_URL is missing or invalid/);
    });

    it('throws loudly when useRustPublisher is true on the QA channel', () => {
      expect(() =>
        resolvePublishSessionUrl({
          baseUrl: 'https://srv-qa.example.com',
          publisherUrl: 'https://publisher-rs.example.com',
          useRustPublisher: true,
          channel: 'qa',
        })
      ).toThrow(/not supported for channel=qa/);
    });
  });

  describe('buildAppendBody default CAP parity', () => {
    it('keeps default CAP JSON body free of sourceRepos so USE_RUST_PUBLISHER=false is 100% unchanged', () => {
      const body = buildAppendBody({
        sessionId: 'sid-1',
        files: { a: 'x' },
        sourceRepos: { a: 'sap-tutorials/btp-foundation-Contribution' },
      });
      expect(body.sourceRepos).toBeUndefined();
    });
  });

  describe('encodeTpb1Batch wire format parity with tutorials-publisher-rs', () => {
    it('encodes TPB1 magic, u32 LE UTF-8 byte header length, JSON header, and raw gzipped payloads', () => {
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
          __shell__: '', // empty source string → sourceLen: 0
          'orphan-not-in-files': srcA.toString('base64'), // ignored since not in files
        },
        sourceCommits: { 'tut-a': 'deadbeef' },
        sourceRepos: { 'tut-a': 'sap-tutorials/btp-foundation' },
        // Non-ASCII UTF-8 characters verify headerLen is byte length, not UTF-16 code units
        metadata: { 'tut-a': { title: 'Tutorial Über — 日本語 🚀' } },
        bodyTexts: { 'tut-a': 'Über body' },
        branchSpecs: { 'tut-a': { branchPoints: [] } },
      });

      expect(frame.subarray(0, 4).toString('ascii')).toBe('TPB1');
      const headerLen = frame.readUInt32LE(4);
      const headerEnd = 8 + headerLen;
      const headerRaw = frame.subarray(8, headerEnd).toString('utf-8');
      expect(Buffer.byteLength(headerRaw, 'utf-8')).toBe(headerLen);
      expect(headerLen).toBeGreaterThan(headerRaw.length); // multi-byte UTF-8 verified

      const header = JSON.parse(headerRaw);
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
      expect(header.metadata).toEqual({ 'tut-a': { title: 'Tutorial Über — 日本語 🚀' } });
      expect(header.bodyTexts).toEqual({ 'tut-a': 'Über body' });
      expect(header.branchSpecs).toEqual({ 'tut-a': { branchPoints: [] } });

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

  describe('appendBatch framing dispatch and error propagation', () => {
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

    it('propagates err.status and err.responseBody on non-2xx binaryBatch responses for withRetry', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('{"error":"Append payload exceeds limit"}', {
          status: 413,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const gz = gzipSync(Buffer.from('<main>big</main>')).toString('base64');
      await expect(
        appendBatch({
          baseUrl: 'https://publisher.example.com',
          apiKey: 'secret-key',
          sessionId: 's1',
          files: { 'slug-1': gz },
          binaryBatch: true,
        })
      ).rejects.toMatchObject({
        status: 413,
        responseBody: '{"error":"Append payload exceeds limit"}',
      });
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
